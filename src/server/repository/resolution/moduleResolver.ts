import { builtinModules } from 'node:module';
import path from 'node:path';
import type { DependencyResolutionStatus } from '../../../types/repository';

const NODE_BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m.slice(5) : `node:${m}`)),
]);

const RESOLVABLE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
];

const ESM_JS_TO_TS_MAP: Record<string, string[]> = {
  '.js': ['.ts', '.tsx', '.js', '.jsx'],
  '.jsx': ['.tsx', '.jsx'],
  '.mjs': ['.mts', '.mjs'],
  '.cjs': ['.cts', '.cjs'],
};

export interface TsConfigAliasConfig {
  configDir: string;
  baseUrl?: string;
  paths: Record<string, string[]>;
}

export interface WorkspacePackageManifest {
  packageName: string;
  packageDir: string;
  packageJsonPath: string;
  entryCandidates: string[];
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  workspacesPatterns: string[];
}

export interface ModuleResolutionResult {
  resolutionStatus: DependencyResolutionStatus;
  resolvedTargetPath?: string;
  resolvedPackageName?: string;
  candidatePaths?: string[];
  resolutionNote?: string;
}

/**
 * Safely strips // and /* comments and trailing commas from tsconfig.json / jsconfig.json
 * without executing any code.
 */
export function parseJsoncSafely(rawText: string): Record<string, unknown> | null {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i];
    const next = rawText[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    out += ch;
  }

  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, '$1');
  try {
    const parsed = JSON.parse(withoutTrailingCommas);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function extractTsConfigAliasConfig(
  configPath: string,
  rawText: string
): TsConfigAliasConfig | null {
  const parsed = parseJsoncSafely(rawText);
  if (!parsed) return null;
  const compilerOptions = parsed.compilerOptions as Record<string, unknown> | undefined;
  if (!compilerOptions || typeof compilerOptions !== 'object') return null;

  const configDir = path.posix.dirname(configPath) === '.' ? '' : path.posix.dirname(configPath);
  const baseUrl =
    typeof compilerOptions.baseUrl === 'string' && compilerOptions.baseUrl.trim()
      ? compilerOptions.baseUrl.trim()
      : undefined;

  const paths: Record<string, string[]> = {};
  if (compilerOptions.paths && typeof compilerOptions.paths === 'object') {
    for (const [pattern, targets] of Object.entries(compilerOptions.paths as Record<string, unknown>)) {
      if (Array.isArray(targets)) {
        const cleanTargets = targets.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
        if (cleanTargets.length > 0) {
          paths[pattern] = cleanTargets;
        }
      }
    }
  }

  if (!baseUrl && Object.keys(paths).length === 0) {
    return null;
  }
  return { configDir, baseUrl, paths };
}

export function extractPackageManifest(
  packageJsonPath: string,
  rawText: string
): WorkspacePackageManifest | null {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const packageDir =
      path.posix.dirname(packageJsonPath) === '.' ? '' : path.posix.dirname(packageJsonPath);
    const packageName =
      typeof parsed.name === 'string' && parsed.name.trim()
        ? parsed.name.trim()
        : packageDir || 'root-package';

    const toRecord = (val: unknown): Record<string, string> => {
      if (!val || typeof val !== 'object') return {};
      const res: Record<string, string> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (typeof v === 'string') res[k] = v;
      }
      return res;
    };

    const entryCandidates: string[] = [];
    for (const field of ['main', 'module', 'types', 'source']) {
      const val = parsed[field];
      if (typeof val === 'string' && val.trim()) {
        entryCandidates.push(val.trim());
      }
    }
    if (parsed.exports && typeof parsed.exports === 'string') {
      entryCandidates.push(parsed.exports);
    } else if (parsed.exports && typeof parsed.exports === 'object') {
      const rootExp = (parsed.exports as Record<string, unknown>)['.'];
      if (typeof rootExp === 'string') {
        entryCandidates.push(rootExp);
      } else if (rootExp && typeof rootExp === 'object') {
        for (const cond of ['import', 'default', 'require', 'types']) {
          const cval = (rootExp as Record<string, unknown>)[cond];
          if (typeof cval === 'string') entryCandidates.push(cval);
        }
      }
    }
    entryCandidates.push('src/index', 'index');

    const workspacesPatterns: string[] = [];
    if (Array.isArray(parsed.workspaces)) {
      for (const p of parsed.workspaces) {
        if (typeof p === 'string') workspacesPatterns.push(p);
      }
    } else if (
      parsed.workspaces &&
      typeof parsed.workspaces === 'object' &&
      Array.isArray((parsed.workspaces as { packages?: unknown[] }).packages)
    ) {
      for (const p of (parsed.workspaces as { packages: unknown[] }).packages) {
        if (typeof p === 'string') workspacesPatterns.push(p);
      }
    }

    return {
      packageName,
      packageDir,
      packageJsonPath,
      entryCandidates,
      dependencies: toRecord(parsed.dependencies),
      devDependencies: toRecord(parsed.devDependencies),
      peerDependencies: toRecord(parsed.peerDependencies),
      workspacesPatterns,
    };
  } catch {
    return null;
  }
}

export function extractExternalPackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0];
}

function confineToRepoRoot(candidate: string): string | null {
  const normalized = path.posix.normalize(candidate.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

export class StaticModuleResolver {
  private readonly fileSet: ReadonlySet<string>;
  private readonly tsConfigs: TsConfigAliasConfig[];
  private readonly packagesByName: Map<string, WorkspacePackageManifest>;

  constructor(params: {
    indexedFilePaths: Iterable<string>;
    tsConfigs?: TsConfigAliasConfig[];
    workspacePackages?: WorkspacePackageManifest[];
  }) {
    this.fileSet = new Set(params.indexedFilePaths);
    this.tsConfigs = [...(params.tsConfigs ?? [])].sort(
      (a, b) => b.configDir.length - a.configDir.length
    );
    this.packagesByName = new Map();
    for (const pkg of params.workspacePackages ?? []) {
      if (pkg.packageName && pkg.packageName !== 'root-package') {
        this.packagesByName.set(pkg.packageName, pkg);
      }
    }
  }

  private resolveCandidatePath(rawCandidate: string): string[] {
    const confined = confineToRepoRoot(rawCandidate);
    if (!confined) return [];

    const matches = new Set<string>();

    // 1. Exact path match
    if (this.fileSet.has(confined)) {
      matches.add(confined);
      return Array.from(matches);
    }

    // 2. TypeScript ESM extension rewrite (e.g. ./foo.js -> ./foo.ts or ./foo.tsx)
    const ext = path.posix.extname(confined).toLowerCase();
    if (ext && ESM_JS_TO_TS_MAP[ext]) {
      const stem = confined.slice(0, -ext.length);
      for (const altExt of ESM_JS_TO_TS_MAP[ext]) {
        const altPath = `${stem}${altExt}`;
        if (this.fileSet.has(altPath)) {
          matches.add(altPath);
          return Array.from(matches);
        }
      }
    }

    // 3. Extensionless file resolution
    for (const candidateExt of RESOLVABLE_EXTENSIONS) {
      const withExt = `${confined}${candidateExt}`;
      if (this.fileSet.has(withExt)) {
        matches.add(withExt);
      }
    }
    if (matches.size > 0) {
      return Array.from(matches);
    }

    // 4. Directory index module resolution
    for (const candidateExt of RESOLVABLE_EXTENSIONS) {
      const indexPath = path.posix.join(confined, `index${candidateExt}`);
      if (this.fileSet.has(indexPath)) {
        matches.add(indexPath);
      }
    }

    return Array.from(matches);
  }

  private findApplicableTsConfigs(sourceFilePath: string): TsConfigAliasConfig[] {
    return this.tsConfigs.filter(
      (cfg) => !cfg.configDir || sourceFilePath.startsWith(`${cfg.configDir}/`)
    );
  }

  resolve(sourceFilePath: string, specifier: string | null, rawExpression?: string): ModuleResolutionResult {
    if (specifier === null || !specifier.trim()) {
      return {
        resolutionStatus: 'unsupported_dynamic',
        resolutionNote: `Dynamic non-literal import expression (${rawExpression ?? 'computed'}) cannot be statically resolved.`,
      };
    }

    const cleanSpec = specifier.trim();

    // Reject URL / data / virtual scheme specifiers cleanly
    if (/^(https?:|data:|file:|virtual:|vite:)/i.test(cleanSpec)) {
      return {
        resolutionStatus: 'unresolved',
        resolutionNote: `Non-filesystem or virtual module specifier "${cleanSpec}" is not resolved statically.`,
      };
    }

    // Strip query/hash suffixes (e.g. ./styles.css?raw)
    const specWithoutQuery = cleanSpec.split(/[?#]/)[0];

    // 1. Node.js built-ins
    if (NODE_BUILTINS.has(specWithoutQuery)) {
      return {
        resolutionStatus: 'node_builtin',
        resolvedPackageName: specWithoutQuery.startsWith('node:')
          ? specWithoutQuery
          : `node:${specWithoutQuery}`,
      };
    }

    // 2. Relative imports (./ or ../)
    if (specWithoutQuery.startsWith('./') || specWithoutQuery.startsWith('../') || specWithoutQuery === '.' || specWithoutQuery === '..') {
      const sourceDir = path.posix.dirname(sourceFilePath) === '.' ? '' : path.posix.dirname(sourceFilePath);
      const joined = sourceDir ? path.posix.join(sourceDir, specWithoutQuery) : specWithoutQuery;
      const confined = confineToRepoRoot(joined);
      if (!confined) {
        return {
          resolutionStatus: 'unresolved',
          resolutionNote: `Relative import "${specWithoutQuery}" traverses outside the repository boundary.`,
        };
      }

      const matches = this.resolveCandidatePath(confined);
      if (matches.length === 1) {
        return { resolutionStatus: 'resolved_local', resolvedTargetPath: matches[0] };
      }
      if (matches.length > 1) {
        // Prefer .ts/.tsx over .d.ts or .json when unambiguous code file exists
        const codeMatches = matches.filter((m) => !m.endsWith('.d.ts') && !m.endsWith('.json'));
        if (codeMatches.length === 1) {
          return { resolutionStatus: 'resolved_local', resolvedTargetPath: codeMatches[0] };
        }
        return {
          resolutionStatus: 'ambiguous',
          candidatePaths: matches,
          resolutionNote: `Multiple candidate files matched "${specWithoutQuery}": ${matches.join(', ')}.`,
        };
      }

      return {
        resolutionStatus: 'unresolved',
        resolutionNote: `No indexed local module matched relative specifier "${specWithoutQuery}" from "${sourceFilePath}".`,
      };
    }

    // 3. TypeScript/JSConfig paths aliases and baseUrl
    const applicableConfigs = this.findApplicableTsConfigs(sourceFilePath);
    for (const cfg of applicableConfigs) {
      const baseDir = cfg.baseUrl
        ? confineToRepoRoot(path.posix.join(cfg.configDir, cfg.baseUrl)) ?? cfg.configDir
        : cfg.configDir;

      for (const [pattern, targets] of Object.entries(cfg.paths)) {
        const starIndex = pattern.indexOf('*');
        if (starIndex >= 0) {
          const prefix = pattern.slice(0, starIndex);
          const suffix = pattern.slice(starIndex + 1);
          if (specWithoutQuery.startsWith(prefix) && specWithoutQuery.endsWith(suffix)) {
            const matchedWildcard = specWithoutQuery.slice(
              prefix.length,
              suffix.length ? specWithoutQuery.length - suffix.length : undefined
            );
            const allMatches = new Set<string>();
            for (const targetPattern of targets) {
              const expanded = targetPattern.replace('*', matchedWildcard);
              const candidate = baseDir ? path.posix.join(baseDir, expanded) : expanded;
              for (const m of this.resolveCandidatePath(candidate)) {
                allMatches.add(m);
              }
            }
            const arr = Array.from(allMatches);
            if (arr.length === 1) {
              return {
                resolutionStatus: 'resolved_local',
                resolvedTargetPath: arr[0],
                resolutionNote: `Resolved via tsconfig paths alias "${pattern}".`,
              };
            }
            if (arr.length > 1) {
              return {
                resolutionStatus: 'ambiguous',
                candidatePaths: arr,
                resolutionNote: `Alias "${pattern}" matched multiple candidates: ${arr.join(', ')}.`,
              };
            }
            return {
              resolutionStatus: 'unresolved',
              resolutionNote: `Matched tsconfig alias "${pattern}" but no indexed file existed for "${specWithoutQuery}".`,
            };
          }
        } else if (pattern === specWithoutQuery) {
          for (const target of targets) {
            const candidate = baseDir ? path.posix.join(baseDir, target) : target;
            const matches = this.resolveCandidatePath(candidate);
            if (matches.length === 1) {
              return {
                resolutionStatus: 'resolved_local',
                resolvedTargetPath: matches[0],
                resolutionNote: `Resolved via exact tsconfig alias "${pattern}".`,
              };
            }
          }
        }
      }

      if (cfg.baseUrl) {
        const candidate = baseDir ? path.posix.join(baseDir, specWithoutQuery) : specWithoutQuery;
        const matches = this.resolveCandidatePath(candidate);
        if (matches.length === 1) {
          return {
            resolutionStatus: 'resolved_local',
            resolvedTargetPath: matches[0],
            resolutionNote: `Resolved via tsconfig baseUrl "${cfg.baseUrl}".`,
          };
        }
      }
    }

    // 4. Local workspace package references (monorepo)
    const pkgName = extractExternalPackageName(specWithoutQuery);
    const localPkg = this.packagesByName.get(pkgName);
    if (localPkg) {
      const subpath = specWithoutQuery.slice(pkgName.length).replace(/^\/+/, '');
      const candidates = subpath
        ? [path.posix.join(localPkg.packageDir, subpath), path.posix.join(localPkg.packageDir, 'src', subpath)]
        : localPkg.entryCandidates.map((entry) => path.posix.join(localPkg.packageDir, entry));

      for (const candidate of candidates) {
        const matches = this.resolveCandidatePath(candidate);
        if (matches.length === 1) {
          return {
            resolutionStatus: 'resolved_local',
            resolvedTargetPath: matches[0],
            resolvedPackageName: pkgName,
            resolutionNote: `Resolved local workspace package "${pkgName}".`,
          };
        }
      }
      return {
        resolutionStatus: 'unresolved',
        resolvedPackageName: pkgName,
        resolutionNote: `Matched local workspace package "${pkgName}" but could not resolve entry point statically.`,
      };
    }

    // 5. Common unconfigured bundler aliases like @/ or ~/
    if (specWithoutQuery.startsWith('@/') || specWithoutQuery.startsWith('~/')) {
      return {
        resolutionStatus: 'unresolved',
        resolutionNote: `Path alias "${specWithoutQuery}" requires bundler or tsconfig paths configuration not resolved in repository configs.`,
      };
    }

    // 6. Standard external package specifier
    if (/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:\/.*)?$/i.test(specWithoutQuery)) {
      return {
        resolutionStatus: 'external_package',
        resolvedPackageName: pkgName,
      };
    }

    return {
      resolutionStatus: 'unresolved',
      resolutionNote: `Specifier "${specWithoutQuery}" could not be matched to a local module or valid package identifier.`,
    };
  }
}
