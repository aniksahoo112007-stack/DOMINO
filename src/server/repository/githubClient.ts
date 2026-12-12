import type {
  GitHubRateLimitInfo,
  RepositoryBranchInfo,
  RepositoryMetadata,
} from '../../types/repository';
import { ALLOWED_GITHUB_HOSTS, validateGitHubApiOrRawUrl } from './repositoryUrl';

export interface GitTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit' | string;
  sha: string;
  size?: number;
}

export interface GitTreeResponse {
  commitSha: string;
  treeSha: string;
  truncated: boolean;
  entries: GitTreeEntry[];
  rateLimit: GitHubRateLimitInfo;
}

export class GitHubClientError extends Error {
  readonly code:
    | 'REPO_NOT_FOUND'
    | 'ACCESS_DENIED'
    | 'RATE_LIMITED'
    | 'UNTRUSTED_REDIRECT'
    | 'NETWORK_ERROR'
    | 'TIMEOUT'
    | 'CANCELLED'
    | 'INVALID_RESPONSE'
    | 'BRANCH_NOT_FOUND';
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly rateLimit?: GitHubRateLimitInfo;

  constructor(
    message: string,
    opts: {
      code: GitHubClientError['code'];
      status?: number;
      retryable?: boolean;
      retryAfterMs?: number;
      rateLimit?: GitHubRateLimitInfo;
    }
  ) {
    super(message);
    this.name = 'GitHubClientError';
    this.code = opts.code;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs;
    this.rateLimit = opts.rateLimit;
  }
}

export interface GitHubClientOptions {
  token?: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  maxRetries?: number;
}

const API_HOST_ONLY = new Set(['api.github.com']);
const RAW_AND_API_HOSTS = new Set(['raw.githubusercontent.com', 'api.github.com']);
const MAX_REDIRECTS = 3;

function parseRateLimitHeaders(headers: Headers, authenticated: boolean): GitHubRateLimitInfo {
  const rawLimit = headers.get('x-ratelimit-limit');
  const rawRemaining = headers.get('x-ratelimit-remaining');
  const rawReset = headers.get('x-ratelimit-reset');
  const limit = rawLimit !== null && !Number.isNaN(Number(rawLimit)) ? Number(rawLimit) : null;
  const remaining =
    rawRemaining !== null && !Number.isNaN(Number(rawRemaining)) ? Number(rawRemaining) : null;
  const resetEpoch = rawReset !== null && !Number.isNaN(Number(rawReset)) ? Number(rawReset) : null;

  return {
    limit,
    remaining,
    resetAt: resetEpoch ? new Date(resetEpoch * 1000).toISOString() : null,
    authenticated,
  };
}

function parseRetryAfter(headers: Headers): number | undefined {
  const retryAfter = headers.get('retry-after');
  if (!retryAfter) return undefined;
  const sec = Number(retryAfter);
  if (!Number.isNaN(sec) && sec >= 0) {
    return Math.min(sec * 1000, 30_000);
  }
  const ts = Date.parse(retryAfter);
  if (!Number.isNaN(ts)) {
    return Math.min(Math.max(0, ts - Date.now()), 30_000);
  }
  return undefined;
}

function sanitizeGitHubErrorText(raw: string): string {
  return raw
    .replace(/gh[pousr]_[A-Za-z0-9_]{12,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 260);
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GitHubClientError('Repository operation was cancelled.', { code: 'CANCELLED' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GitHubClientError('Repository operation was cancelled.', { code: 'CANCELLED' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Read-only GitHub REST API v3 & commit-pinned raw content client.
 * Never mutates repositories, never exposes tokens, validates all redirect targets.
 */
export class GitHubClient {
  private readonly getToken: () => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private lastRateLimit: GitHubRateLimitInfo = {
    limit: null,
    remaining: null,
    resetAt: null,
    authenticated: false,
  };

  constructor(options: GitHubClientOptions = {}) {
    this.getToken = () => (options.token ?? process.env.GITHUB_TOKEN ?? '').trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 12_000;
    this.maxRetries = Math.min(Math.max(0, options.maxRetries ?? 2), 3);
  }

  getLastRateLimit(): GitHubRateLimitInfo {
    return { ...this.lastRateLimit };
  }

  private buildHeaders(accept: string, includeAuth: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'DOMINO-Repository-Intelligence/0.2.1 (read-only)',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const token = includeAuth ? this.getToken() : undefined;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private async safeFetch(
    initialUrl: string,
    opts: {
      accept: string;
      allowedHosts: ReadonlySet<string>;
      includeAuth: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    }
  ): Promise<{ response: Response; rateLimit: GitHubRateLimitInfo }> {
    const authenticated = Boolean(opts.includeAuth && this.getToken());
    const timeoutMs = opts.timeoutMs ?? this.requestTimeoutMs;
    let attempt = 0;

    while (true) {
      if (opts.signal?.aborted) {
        throw new GitHubClientError('Repository scan was cancelled.', { code: 'CANCELLED' });
      }

      let currentUrl = initialUrl;
      let redirects = 0;

      const attemptController = new AbortController();
      const timeoutHandle = setTimeout(() => attemptController.abort('timeout'), timeoutMs);
      const onParentAbort = () => attemptController.abort('user_cancelled');
      opts.signal?.addEventListener('abort', onParentAbort, { once: true });

      try {
        while (true) {
          const valid = validateGitHubApiOrRawUrl(currentUrl, opts.allowedHosts);
          if (!valid.ok) {
            throw new GitHubClientError(valid.reason, { code: 'UNTRUSTED_REDIRECT' });
          }

          const isApiHost = valid.url.hostname.toLowerCase() === 'api.github.com';
          const res = await this.fetchImpl(valid.url.toString(), {
            method: 'GET',
            headers: this.buildHeaders(opts.accept, opts.includeAuth && isApiHost),
            redirect: 'manual',
            signal: attemptController.signal,
          });

          // Handle explicit redirects safely against host allowlist
          if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get('location');
            if (!location) {
              throw new GitHubClientError('GitHub returned redirect without Location header.', {
                code: 'UNTRUSTED_REDIRECT',
                status: res.status,
              });
            }
            if (redirects >= MAX_REDIRECTS) {
              throw new GitHubClientError('Too many redirects while contacting GitHub.', {
                code: 'UNTRUSTED_REDIRECT',
                status: res.status,
              });
            }
            const resolved = new URL(location, valid.url).toString();
            const redirectCheck = validateGitHubApiOrRawUrl(resolved, ALLOWED_GITHUB_HOSTS);
            if (!redirectCheck.ok) {
              throw new GitHubClientError(
                `Blocked redirect to untrusted host: ${redirectCheck.reason}`,
                { code: 'UNTRUSTED_REDIRECT', status: res.status }
              );
            }
            currentUrl = redirectCheck.url.toString();
            redirects += 1;
            continue;
          }

          const rateLimit = parseRateLimitHeaders(res.headers, authenticated);
          if (rateLimit.limit !== null) {
            this.lastRateLimit = rateLimit;
          }

          if (res.status >= 500 && attempt < this.maxRetries) {
            attempt += 1;
            clearTimeout(timeoutHandle);
            opts.signal?.removeEventListener('abort', onParentAbort);
            await sleepWithSignal(400 * attempt, opts.signal);
            break; // retry outer loop
          }

          return { response: res, rateLimit };
        }
      } catch (err) {
        clearTimeout(timeoutHandle);
        opts.signal?.removeEventListener('abort', onParentAbort);

        if (err instanceof GitHubClientError) {
          throw err;
        }
        if (opts.signal?.aborted) {
          throw new GitHubClientError('Repository scan was cancelled.', { code: 'CANCELLED' });
        }
        if (attemptController.signal.aborted) {
          if (attempt < this.maxRetries) {
            attempt += 1;
            await sleepWithSignal(350 * attempt, opts.signal);
            continue;
          }
          throw new GitHubClientError(`GitHub request timed out after ${timeoutMs} ms.`, {
            code: 'TIMEOUT',
            retryable: true,
          });
        }

        if (attempt < this.maxRetries) {
          attempt += 1;
          await sleepWithSignal(350 * attempt, opts.signal);
          continue;
        }

        throw new GitHubClientError(
          `Network error contacting GitHub: ${sanitizeGitHubErrorText(
            err instanceof Error ? err.message : String(err)
          )}`,
          { code: 'NETWORK_ERROR', retryable: true }
        );
      } finally {
        clearTimeout(timeoutHandle);
        opts.signal?.removeEventListener('abort', onParentAbort);
      }
    }
  }

  private async throwForErrorStatus(
    res: Response,
    rateLimit: GitHubRateLimitInfo,
    contextLabel: string
  ): Promise<never> {
    const rawText = await res.text().catch(() => '');
    let apiMessage = rawText;
    try {
      const parsed = JSON.parse(rawText) as { message?: string };
      if (parsed?.message) apiMessage = parsed.message;
    } catch {
      // plain text body
    }
    const cleanMsg = sanitizeGitHubErrorText(apiMessage);
    const retryAfterMs = parseRetryAfter(res.headers);

    if (res.status === 404) {
      throw new GitHubClientError(
        `${contextLabel} was not found or is private. Phase 02.1 supports public GitHub repositories only.`,
        { code: 'REPO_NOT_FOUND', status: 404, rateLimit }
      );
    }

    if (
      res.status === 429 ||
      (res.status === 403 &&
        (rateLimit.remaining === 0 || /rate limit/i.test(cleanMsg) || retryAfterMs !== undefined))
    ) {
      const resetNote = rateLimit.resetAt
        ? ` Rate limit resets at ${rateLimit.resetAt}.`
        : '';
      throw new GitHubClientError(
        `GitHub API rate limit reached.${resetNote} Configure an optional read-only server-side GITHUB_TOKEN for higher limits.`,
        {
          code: 'RATE_LIMITED',
          status: res.status,
          retryable: false,
          retryAfterMs,
          rateLimit,
        }
      );
    }

    if (res.status === 401 || res.status === 403) {
      throw new GitHubClientError(
        `Access denied by GitHub for ${contextLabel}: ${cleanMsg || 'Forbidden'}.`,
        { code: 'ACCESS_DENIED', status: res.status, rateLimit }
      );
    }

    throw new GitHubClientError(
      `GitHub API returned HTTP ${res.status} for ${contextLabel}: ${cleanMsg || res.statusText}`,
      { code: 'INVALID_RESPONSE', status: res.status, rateLimit }
    );
  }

  async getRepositoryMetadata(
    owner: string,
    repo: string,
    signal?: AbortSignal
  ): Promise<{ metadata: RepositoryMetadata; rateLimit: GitHubRateLimitInfo }> {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const { response, rateLimit } = await this.safeFetch(url, {
      accept: 'application/vnd.github+json',
      allowedHosts: API_HOST_ONLY,
      includeAuth: true,
      signal,
    });

    if (!response.ok) {
      await this.throwForErrorStatus(response, rateLimit, `${owner}/${repo}`);
    }

    const data = (await response.json()) as {
      owner?: { login?: string };
      name?: string;
      full_name?: string;
      html_url?: string;
      description?: string | null;
      default_branch?: string;
      private?: boolean;
      language?: string | null;
      stargazers_count?: number;
      forks_count?: number;
      open_issues_count?: number;
      size?: number;
      archived?: boolean;
      license?: { spdx_id?: string | null; name?: string | null } | null;
      pushed_at?: string | null;
      updated_at?: string | null;
    };

    if (data.private) {
      throw new GitHubClientError(
        'Private repositories are outside Phase 02.1 scope. Provide a public GitHub repository.',
        { code: 'ACCESS_DENIED', status: 403, rateLimit }
      );
    }

    const resolvedOwner = data.owner?.login || owner;
    const resolvedName = data.name || repo;
    const metadata: RepositoryMetadata = {
      owner: resolvedOwner,
      name: resolvedName,
      fullName: data.full_name || `${resolvedOwner}/${resolvedName}`,
      canonicalUrl: `https://github.com/${resolvedOwner}/${resolvedName}`,
      description: (data.description ?? '').slice(0, 600),
      defaultBranch: data.default_branch || 'main',
      visibility: 'public',
      primaryLanguage: data.language ?? null,
      stars: Number(data.stargazers_count ?? 0),
      forks: Number(data.forks_count ?? 0),
      openIssues: Number(data.open_issues_count ?? 0),
      sizeKb: Number(data.size ?? 0),
      archived: Boolean(data.archived),
      license: data.license?.spdx_id || data.license?.name || null,
      pushedAt: data.pushed_at ?? null,
      updatedAt: data.updated_at ?? null,
    };

    return { metadata, rateLimit };
  }

  async listBranches(
    owner: string,
    repo: string,
    options: { maxPages?: number; perPage?: number; signal?: AbortSignal } = {}
  ): Promise<{ branches: RepositoryBranchInfo[]; truncated: boolean; rateLimit: GitHubRateLimitInfo }> {
    const perPage = Math.min(Math.max(10, options.perPage ?? 100), 100);
    const maxPages = Math.min(Math.max(1, options.maxPages ?? 3), 5);
    const branches: RepositoryBranchInfo[] = [];
    let lastRateLimit = this.getLastRateLimit();
    let truncated = false;

    for (let page = 1; page <= maxPages; page += 1) {
      const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=${perPage}&page=${page}`;
      const { response, rateLimit } = await this.safeFetch(url, {
        accept: 'application/vnd.github+json',
        allowedHosts: API_HOST_ONLY,
        includeAuth: true,
        signal: options.signal,
      });
      lastRateLimit = rateLimit;

      if (!response.ok) {
        await this.throwForErrorStatus(response, rateLimit, `branches for ${owner}/${repo}`);
      }

      const items = (await response.json()) as Array<{
        name?: string;
        commit?: { sha?: string };
        protected?: boolean;
      }>;

      if (!Array.isArray(items)) break;

      for (const item of items) {
        if (item.name && item.commit?.sha) {
          branches.push({
            name: item.name,
            commitSha: item.commit.sha,
            protected: Boolean(item.protected),
          });
        }
      }

      const linkHeader = response.headers.get('link') || '';
      const hasNext = linkHeader.includes('rel="next"');
      if (!hasNext || items.length < perPage) {
        break;
      }
      if (page === maxPages && hasNext) {
        truncated = true;
      }
    }

    return { branches, truncated, rateLimit: lastRateLimit };
  }

  async resolveBranchCommitSha(
    owner: string,
    repo: string,
    branch: string,
    signal?: AbortSignal
  ): Promise<{ commitSha: string; treeSha: string; rateLimit: GitHubRateLimitInfo }> {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(branch)}`;
    const { response, rateLimit } = await this.safeFetch(url, {
      accept: 'application/vnd.github+json',
      allowedHosts: API_HOST_ONLY,
      includeAuth: true,
      signal,
    });

    if (response.status === 404 || response.status === 422) {
      throw new GitHubClientError(
        `Branch or ref "${branch}" could not be resolved in ${owner}/${repo}.`,
        { code: 'BRANCH_NOT_FOUND', status: response.status, rateLimit }
      );
    }

    if (!response.ok) {
      await this.throwForErrorStatus(response, rateLimit, `branch "${branch}"`);
    }

    const data = (await response.json()) as {
      sha?: string;
      commit?: { tree?: { sha?: string } };
    };

    if (!data.sha) {
      throw new GitHubClientError('GitHub returned commit response without SHA.', {
        code: 'INVALID_RESPONSE',
        rateLimit,
      });
    }

    return {
      commitSha: data.sha,
      treeSha: data.commit?.tree?.sha || data.sha,
      rateLimit,
    };
  }

  async getRepositoryTree(
    owner: string,
    repo: string,
    commitSha: string,
    treeSha: string,
    signal?: AbortSignal
  ): Promise<GitTreeResponse> {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`;
    const { response, rateLimit } = await this.safeFetch(url, {
      accept: 'application/vnd.github+json',
      allowedHosts: API_HOST_ONLY,
      includeAuth: true,
      signal,
      timeoutMs: 16_000,
    });

    if (!response.ok) {
      await this.throwForErrorStatus(response, rateLimit, `git tree ${treeSha.slice(0, 7)}`);
    }

    const data = (await response.json()) as {
      sha?: string;
      truncated?: boolean;
      tree?: GitTreeEntry[];
    };

    return {
      commitSha,
      treeSha: data.sha || treeSha,
      truncated: Boolean(data.truncated),
      entries: Array.isArray(data.tree) ? data.tree : [],
      rateLimit,
    };
  }

  /**
   * Fetches source file text strictly pinned to an immutable commit SHA.
   * Uses raw.githubusercontent.com/{owner}/{repo}/{commitSha}/{path} first to avoid exhausting
   * the 60 req/hr unauthenticated GitHub REST API quota, with bounded byte enforcement and
   * fallback to the commit-pinned Git Blob API when needed.
   */
  async fetchFileContentAtCommit(params: {
    owner: string;
    repo: string;
    commitSha: string;
    path: string;
    blobSha?: string;
    maxBytes: number;
    signal?: AbortSignal;
  }): Promise<{ content: string; byteLength: number }> {
    const encodedPath = params.path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/${encodeURIComponent(params.commitSha)}/${encodedPath}`;

    const tryReadBoundedText = async (res: Response): Promise<{ content: string; byteLength: number }> => {
      const contentLenHeader = res.headers.get('content-length');
      if (contentLenHeader && Number(contentLenHeader) > params.maxBytes) {
        throw new GitHubClientError(
          `File "${params.path}" exceeds maximum file size (${params.maxBytes} bytes).`,
          { code: 'INVALID_RESPONSE' }
        );
      }

      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > params.maxBytes) {
        throw new GitHubClientError(
          `File "${params.path}" exceeds maximum file size (${params.maxBytes} bytes).`,
          { code: 'INVALID_RESPONSE' }
        );
      }
      // Reject binary content containing null bytes
      const sampleLen = Math.min(buf.byteLength, 2048);
      for (let i = 0; i < sampleLen; i += 1) {
        if (buf[i] === 0) {
          throw new GitHubClientError(`File "${params.path}" appears to be binary.`, {
            code: 'INVALID_RESPONSE',
          });
        }
      }
      const decoder = new TextDecoder('utf-8', { fatal: false });
      return {
        content: decoder.decode(buf),
        byteLength: buf.byteLength,
      };
    };

    try {
      const { response } = await this.safeFetch(rawUrl, {
        accept: 'text/plain; charset=utf-8',
        allowedHosts: RAW_AND_API_HOSTS,
        includeAuth: false,
        signal: params.signal,
        timeoutMs: 10_000,
      });

      if (response.ok) {
        return await tryReadBoundedText(response);
      }

      if (!params.blobSha || response.status === 404) {
        throw new GitHubClientError(
          `Unable to fetch "${params.path}" at commit ${params.commitSha.slice(0, 7)} (HTTP ${response.status}).`,
          { code: response.status === 404 ? 'REPO_NOT_FOUND' : 'INVALID_RESPONSE', status: response.status }
        );
      }
    } catch (err) {
      if (
        err instanceof GitHubClientError &&
        (err.code === 'CANCELLED' || err.code === 'UNTRUSTED_REDIRECT')
      ) {
        throw err;
      }
      if (!params.blobSha) throw err;
    }

    // Fallback to Git Blob API pinned by blob SHA
    const blobUrl = `https://api.github.com/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/blobs/${encodeURIComponent(params.blobSha!)}`;
    const { response, rateLimit } = await this.safeFetch(blobUrl, {
      accept: 'application/vnd.github.raw+json',
      allowedHosts: API_HOST_ONLY,
      includeAuth: true,
      signal: params.signal,
      timeoutMs: 10_000,
    });

    if (!response.ok) {
      await this.throwForErrorStatus(response, rateLimit, `blob ${params.path}`);
    }

    return await tryReadBoundedText(response);
  }
}
