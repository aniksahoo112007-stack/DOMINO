import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  '169.254.170.2',
]);

const PRIVATE_IPV4_PREFIXES = ['10.', '192.168.', '169.254.', '0.'];

function isPrivate172(host: string): boolean {
  if (!host.startsWith('172.')) return false;
  const second = Number(host.split('.')[1]);
  return Number.isInteger(second) && second >= 16 && second <= 31;
}

/**
 * Validates external endpoint URLs configured via environment variables to mitigate SSRF.
 * Cloud metadata hosts are unconditionally blocked.
 * Local loopback hosts are allowed only when allowLocal is explicitly true (e.g., Ollama / LM Studio).
 */
export function validateSafeEndpointUrl(rawUrl: string, allowLocal: boolean): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http: and https: protocols are permitted.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostname)) {
    return { ok: false, reason: 'Cloud metadata addresses are blocked.' };
  }

  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  if (isLoopback && !allowLocal) {
    return { ok: false, reason: 'Loopback endpoints are not permitted for remote cloud providers.' };
  }

  if (!allowLocal && (PRIVATE_IPV4_PREFIXES.some((p) => hostname.startsWith(p)) || isPrivate172(hostname))) {
    return { ok: false, reason: 'Private network ranges are blocked for remote cloud providers.' };
  }

  if (!allowLocal && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Remote AI provider endpoints must use HTTPS.' };
  }

  return { ok: true, url: parsed };
}

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const incomingId = req.header('x-request-id');
  const safeId =
    incomingId && /^[a-zA-Z0-9_-]{8,64}$/.test(incomingId)
      ? incomingId
      : `req_${crypto.randomBytes(8).toString('hex')}`;
  res.locals.requestId = safeId;
  res.setHeader('X-Request-Id', safeId);
  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: { windowMs: number; maxRequests: number }) {
  const buckets = new Map<string, RateBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = buckets.get(ip);

    if (!existing || now > existing.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs });
      // Bound map growth
      if (buckets.size > 2000) {
        for (const [k, v] of buckets.entries()) {
          if (now > v.resetAt) buckets.delete(k);
        }
      }
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before retrying.',
        code: 'RATE_LIMITED',
        retryAfterSeconds: retryAfterSec,
        requestId: res.locals.requestId,
      });
      return;
    }

    existing.count += 1;
    next();
  };
}

export function sanitizeErrorMessage(err: unknown): string {
  let raw: string;
  if (err instanceof Error) {
    raw = err.message;
  } else if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object') {
    try {
      raw = JSON.stringify(err);
    } catch {
      raw = 'Unexpected error object';
    }
  } else {
    raw = String(err);
  }
  // Redact anything resembling an API key or bearer token
  return raw
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/sk-or-[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 320);
}
