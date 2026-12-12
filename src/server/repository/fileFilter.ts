import path from 'node:path';
import type {
  IndexedSourceFile,
  RepositoryScanLimits,
  SourceFileSkipReason,
} from '../../types/repository';
import type { GitTreeEntry } from './githubClient';

const EXCLUDED_DIR_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.vercel',
  '.output',
  'vendor',
  'third_party',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.idea',
  '.vscode',
]);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
]);

const BINARY_OR_MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.avif', '.svg',
  '.mp4', '.webm', '.mov', '.avi', '.mp3', '.wav', '.ogg', '.flac',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.jar', '.war',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.pyc', '.class', '.o', '.a',
  '.sqlite', '.sqlite3', '.db', '.parquet', '.arrow', '.map',
]);

const PRIVATE_KEY_OR_CERT_EXTENSIONS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ppk', '.der',
]);

const PRIVATE_KEY_FILENAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'credentials.json',
  'service-account.json',
  'serviceaccount.json',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);

export const JS_TS_ANALYSABLE_EXTENSIONS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts',
]);

const CONFIG_FILENAMES = new Set([
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
  'pnpm-workspace.yaml',
  'lerna.json',
  'turbo.json',
  'nx.json',
  'firebase.json',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  '.env.example',
  '.env.sample',
  '.env.template',
]);

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TSX',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JSX',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.json': 'JSON',
  '.yaml': 'YAML',
  '.yml': 'YAML',
  '.toml': 'TOML',
  '.md': 'Markdown',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.html': 'HTML',
  '.py': 'Python',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.cpp': 'C++',
  '.c': 'C',
  '.swift': 'Swift',
  '.sql': 'SQL',
  '.sh': 'Shell',
  '.dockerfile': 'Docker',
};

const UNSUPPORTED_CODE_LANGUAGES = new Set([
  'Python', 'Go', 'Rust', 'Java', 'Kotlin', 'Ruby', 'PHP', 'C#', 'C++', 'C', 'Swift',
]);

export function detectLanguageFromPath(repoPath: string): { extension: string; language: string } {
  const base = path.posix.basename(repoPath).toLowerCase();
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) {
    return { extension: '.dockerfile', language: 'Docker' };
  }
  const ext = path.posix.extname(base).toLowerCase();
  return {
    extension: ext,
    language: EXTENSION_LANGUAGE_MAP[ext] ?? (ext ? ext.slice(1).toUpperCase() : 'Plain Text'),
  };
}

export function isSecretEnvFile(filenameLower: string): boolean {
  if (
    filenameLower === '.env.example' ||
    filenameLower === '.env.sample' ||
    filenameLower === '.env.template'
  ) {
    return false;
  }
  return filenameLower === '.env' || filenameLower.startsWith('.env.');
}

export function isPrivateKeyOrCredentialFile(repoPath: string): boolean {
  const lower = repoPath.toLowerCase();
  const base = path.posix.basename(lower);
  const ext = path.posix.extname(base);
  if (PRIVATE_KEY_OR_CERT_EXTENSIONS.has(ext)) return true;
  if (PRIVATE_KEY_FILENAMES.has(base)) return true;
  if (/firebase-adminsdk.*\.json$/i.test(base)) return true;
  if (/(^|[._-])(private[_-]?key|secret[_-]?key|credentials)([._-]|$)/i.test(base) && ext !== '.ts' && ext !== '.js') {
    return true;
  }
  return false;
}

export function isSafeConfigFile(repoPath: string): boolean {
  const base = path.posix.basename(repoPath).toLowerCase();
  if (CONFIG_FILENAMES.has(base)) return true;
  if (/^tsconfig\.[a-z0-9_-]+\.json$/i.test(base)) return true;
  return false;
}

export function normalizeRepoRelativePath(rawPath: string): string | null {
  const replaced = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const normalized = path.posix.normalize(replaced);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

export function makeStableFileId(repoId: string, repoPath: string): string {
  const safe = repoPath.replace(/[^a-zA-Z0-9_-]/g, '_');
  const shortHash = Array.from(repoPath).reduce((acc, ch) => ((acc * 31) ^ ch.charCodeAt(0)) >>> 0, 7).toString(36);
  const trimmed = safe.length > 64 ? safe.slice(-64) : safe;
  return `file_${repoId.slice(0, 20)}_${trimmed}_${shortHash}`.slice(0, 120);
}

export interface FileFilterResult {
  files: IndexedSourceFile[];
  totalTreeEntries: number;
  indexedTruncated: boolean;
  skipBreakdown: Partial<Record<SourceFileSkipReason, number>>;
  configFilesToFetch: IndexedSourceFile[];
  sourceFilesToFetch: IndexedSourceFile[];
}

export function indexAndFilterRepositoryTree(params: {
  repoId: string;
  commitSha: string;
  entries: GitTreeEntry[];
  limits: RepositoryScanLimits;
}): FileFilterResult {
  const skipBreakdown: Partial<Record<SourceFileSkipReason, number>> = {};
  const addSkip = (reason: SourceFileSkipReason) => {
    skipBreakdown[reason] = (skipBreakdown[reason] ?? 0) + 1;
  };

  const files: IndexedSourceFile[] = [];
  const configFilesToFetch: IndexedSourceFile[] = [];
  const sourceFilesToFetch: IndexedSourceFile[] = [];
  let indexedTruncated = false;

  for (const entry of params.entries) {
    // Only index files, symlinks, or submodules (skip directory tree entries)
    if (entry.type === 'tree') continue;

    const normalizedPath = normalizeRepoRelativePath(entry.path);
    if (!normalizedPath) continue;

    if (files.length >= params.limits.maxIndexedFiles) {
      indexedTruncated = true;
      break;
    }

    const name = path.posix.basename(normalizedPath);
    const nameLower = name.toLowerCase();
    const directory = path.posix.dirname(normalizedPath) === '.' ? '' : path.posix.dirname(normalizedPath);
    const segments = normalizedPath.split('/');
    const { extension, language } = detectLanguageFromPath(normalizedPath);
    const sizeBytes = Number(entry.size ?? 0);

    let skipReason: SourceFileSkipReason | undefined;
    let eligibleForAnalysis = false;
    let isConfigFile = false;

    if (entry.mode === '120000') {
      skipReason = 'symlink_excluded';
    } else if (entry.mode === '160000' || entry.type === 'commit') {
      skipReason = 'submodule_excluded';
    } else if (segments.slice(0, -1).some((seg) => EXCLUDED_DIR_SEGMENTS.has(seg.toLowerCase()))) {
      skipReason = 'excluded_directory';
    } else if (isSecretEnvFile(nameLower)) {
      skipReason = 'secret_or_env_file';
    } else if (isPrivateKeyOrCredentialFile(normalizedPath)) {
      skipReason = 'private_key_or_cert';
    } else if (LOCKFILE_NAMES.has(nameLower)) {
      skipReason = 'lockfile_excluded';
    } else if (BINARY_OR_MEDIA_EXTENSIONS.has(extension)) {
      skipReason = 'binary_or_media';
    } else if (/\.(min|bundle)\.(js|mjs|cjs|css)$/i.test(nameLower) || nameLower.endsWith('.d.ts.map')) {
      skipReason = 'minified_or_generated';
    } else if (sizeBytes > params.limits.maxFileSizeBytes) {
      skipReason = 'file_too_large';
    } else if (isSafeConfigFile(normalizedPath)) {
      isConfigFile = true;
      // Config files that are also JS/TS (like vite.config.ts) are eligible for AST analysis too
      eligibleForAnalysis = JS_TS_ANALYSABLE_EXTENSIONS.has(extension);
    } else if (JS_TS_ANALYSABLE_EXTENSIONS.has(extension)) {
      eligibleForAnalysis = true;
    } else if (UNSUPPORTED_CODE_LANGUAGES.has(language)) {
      skipReason = 'unsupported_language';
    }

    if (skipReason) {
      addSkip(skipReason);
    }

    const record: IndexedSourceFile = {
      id: makeStableFileId(params.repoId, normalizedPath),
      repoId: params.repoId,
      commitSha: params.commitSha,
      path: normalizedPath,
      name,
      directory,
      extension,
      language,
      sizeBytes,
      blobSha: entry.sha,
      eligibleForAnalysis,
      isConfigFile,
      fetched: false,
      parseStatus: skipReason === 'unsupported_language'
        ? 'unsupported'
        : skipReason
          ? 'skipped'
          : eligibleForAnalysis || isConfigFile
            ? 'not_fetched'
            : 'skipped',
      skipReason,
      diagnostics: [],
      exportedSymbols: [],
      functions: [],
      classes: [],
      envVarReferences: [],
    };

    files.push(record);
    if (isConfigFile && !skipReason) {
      configFilesToFetch.push(record);
    }
    if (eligibleForAnalysis && !skipReason) {
      sourceFilesToFetch.push(record);
    }
  }

  // Prioritize root/src/app/lib files deterministically before test/docs/examples if we hit maxFetchedSourceFiles
  const priorityScore = (filePath: string): number => {
    const lower = filePath.toLowerCase();
    if (/^(src|app|lib|packages|server|client|pages|components)\//.test(lower)) return 0;
    if (!lower.includes('/')) return 1;
    if (/(^|\/)(test|tests|__tests__|spec|specs|examples|demo|fixtures)\//.test(lower) || /\.(test|spec)\.[jt]sx?$/.test(lower)) {
      return 3;
    }
    return 2;
  };

  sourceFilesToFetch.sort((a, b) => {
    const pa = priorityScore(a.path);
    const pb = priorityScore(b.path);
    if (pa !== pb) return pa - pb;
    return a.path.localeCompare(b.path);
  });

  // Prioritize root configs first
  configFilesToFetch.sort((a, b) => {
    const da = a.path.split('/').length;
    const db = b.path.split('/').length;
    if (da !== db) return da - db;
    return a.path.localeCompare(b.path);
  });

  return {
    files,
    totalTreeEntries: params.entries.length,
    indexedTruncated,
    skipBreakdown,
    configFilesToFetch,
    sourceFilesToFetch,
  };
}

/**
 * Extracts only variable NAMES (never values) from sanitized .env.example / .env.sample files.
 */
export function extractEnvVarNamesFromExample(content: string): string[] {
  const names = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=/);
    if (match?.[1]) {
      names.add(match[1]);
    }
  }
  return Array.from(names).sort();
}
