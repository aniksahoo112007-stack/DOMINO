const GITHUB_OWNER_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const GITHUB_REPO_REGEX = /^[a-zA-Z0-9._-]{1,100}$/;

export const ALLOWED_GITHUB_HOSTS = new Set<string>([
  'github.com',
  'www.github.com',
  'api.github.com',
  'raw.githubusercontent.com',
]);

export interface ParsedGitHubRepositoryUrl {
  ok: true;
  owner: string;
  repo: string;
  fullName: string;
  canonicalUrl: string;
  repoKey: string;
}

export interface InvalidGitHubRepositoryUrl {
  ok: false;
  errorCode:
    | 'EMPTY_URL'
    | 'INVALID_URL_FORMAT'
    | 'UNSUPPORTED_PROTOCOL'
    | 'EMBEDDED_CREDENTIALS_BLOCKED'
    | 'UNTRUSTED_HOST'
    | 'PRIVATE_NETWORK_BLOCKED'
    | 'MALFORMED_REPOSITORY_PATH';
  message: string;
}

export type GitHubRepositoryUrlResult = ParsedGitHubRepositoryUrl | InvalidGitHubRepositoryUrl;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv4 literals
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 private/link-local
  if (host.includes(':') && (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))) {
    return true;
  }

  return false;
}

/**
 * Validates and normalizes a public GitHub repository URL of the form:
 * https://github.com/<owner>/<repository> (optional trailing slash or .git suffix).
 */
export function parsePublicGitHubRepositoryUrl(rawInput: string): GitHubRepositoryUrlResult {
  const trimmed = (rawInput ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      errorCode: 'EMPTY_URL',
      message: 'Please enter a public GitHub repository URL (e.g. https://github.com/owner/repository).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      errorCode: 'INVALID_URL_FORMAT',
      message: 'Invalid URL format. Expected https://github.com/owner/repository.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED_PROTOCOL',
      message: `Unsupported URL scheme "${parsed.protocol}". Only HTTPS GitHub repository URLs are permitted.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: 'EMBEDDED_CREDENTIALS_BLOCKED',
      message: 'URLs containing embedded credentials are rejected for security.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHostname(host)) {
    return {
      ok: false,
      errorCode: 'PRIVATE_NETWORK_BLOCKED',
      message: 'Local and private network addresses are blocked.',
    };
  }

  if (host !== 'github.com' && host !== 'www.github.com') {
    return {
      ok: false,
      errorCode: 'UNTRUSTED_HOST',
      message: `Unsupported host "${parsed.hostname}". Only public https://github.com repositories are supported.`,
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      ok: false,
      errorCode: 'UNTRUSTED_HOST',
      message: 'Non-standard ports are not allowed for GitHub repository URLs.',
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      errorCode: 'MALFORMED_REPOSITORY_PATH',
      message: 'Repository URLs must not contain query strings or URL fragments.',
    };
  }

  const segments = parsed.pathname
    .replace(/\/+$/, '')
    .split('/')
    .filter((s) => s.length > 0);

  if (segments.length !== 2) {
    return {
      ok: false,
      errorCode: 'MALFORMED_REPOSITORY_PATH',
      message: 'Expected exactly https://github.com/<owner>/<repository> without extra path segments.',
    };
  }

  const owner = segments[0];
  let repo = segments[1];
  if (repo.toLowerCase().endsWith('.git')) {
    repo = repo.slice(0, -4);
  }

  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.includes('..') ||
    repo.includes('..') ||
    !GITHUB_OWNER_REGEX.test(owner) ||
    !GITHUB_REPO_REGEX.test(repo)
  ) {
    return {
      ok: false,
      errorCode: 'MALFORMED_REPOSITORY_PATH',
      message: 'Malformed GitHub owner or repository identifier.',
    };
  }

  const fullName = `${owner}/${repo}`;
  const repoKey = `${owner.toLowerCase()}__${repo.toLowerCase()}`.replace(/[^a-z0-9_-]/g, '_');

  return {
    ok: true,
    owner,
    repo,
    fullName,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
    repoKey,
  };
}

/**
 * Validates outbound fetch URLs and redirect locations against an explicit GitHub host allowlist.
 */
export function validateGitHubApiOrRawUrl(
  rawUrl: string,
  allowedHosts: ReadonlySet<string> = ALLOWED_GITHUB_HOSTS
): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Malformed outbound GitHub URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `Blocked non-HTTPS redirect or URL (${parsed.protocol}).` };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Blocked URL containing embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHostname(host)) {
    return { ok: false, reason: 'Blocked private or loopback network redirect.' };
  }

  if (!allowedHosts.has(host)) {
    return { ok: false, reason: `Blocked untrusted host "${parsed.hostname}".` };
  }

  if (parsed.port && parsed.port !== '443') {
    return { ok: false, reason: 'Blocked non-standard port on GitHub request.' };
  }

  return { ok: true, url: parsed };
}

export function buildGitHubBlobPermalink(
  owner: string,
  repo: string,
  commitSha: string,
  repoPath: string,
  startLine?: number,
  endLine?: number
): string {
  const cleanPath = repoPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(commitSha)}/${cleanPath}`;
  if (typeof startLine === 'number' && startLine > 0) {
    if (typeof endLine === 'number' && endLine > startLine) {
      return `${base}#L${startLine}-L${endLine}`;
    }
    return `${base}#L${startLine}`;
  }
  return base;
}
