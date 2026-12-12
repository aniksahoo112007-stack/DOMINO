import {
  DEFAULT_SYMBOL_ANALYSIS_LIMITS,
  type SymbolAnalysisLimits,
} from '../../../types/repository';

export function clampSymbolAnalysisLimits(
  override?: Partial<SymbolAnalysisLimits>
): SymbolAnalysisLimits {
  const d = DEFAULT_SYMBOL_ANALYSIS_LIMITS;
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(val)));
  };

  return {
    maxSymbolsPerFile: clamp(override?.maxSymbolsPerFile, 10, 400, d.maxSymbolsPerFile),
    maxSymbolsPerScan: clamp(override?.maxSymbolsPerScan, 25, 3000, d.maxSymbolsPerScan),
    maxReferencesPerScan: clamp(override?.maxReferencesPerScan, 50, 6000, d.maxReferencesPerScan),
    maxCallSitesPerScan: clamp(override?.maxCallSitesPerScan, 25, 4000, d.maxCallSitesPerScan),
    maxSymbolGraphNodes: clamp(override?.maxSymbolGraphNodes, 20, 1000, d.maxSymbolGraphNodes),
    maxSymbolGraphEdges: clamp(override?.maxSymbolGraphEdges, 40, 2400, d.maxSymbolGraphEdges),
    maxResolutionDepth: clamp(override?.maxResolutionDepth, 2, 16, d.maxResolutionDepth),
    maxReexportDepth: clamp(override?.maxReexportDepth, 2, 16, d.maxReexportDepth),
    maxAnalysisDurationMs: clamp(
      override?.maxAnalysisDurationMs,
      500,
      30_000,
      d.maxAnalysisDurationMs
    ),
    maxVisibleGraphNodes: clamp(override?.maxVisibleGraphNodes, 10, 120, d.maxVisibleGraphNodes),
    maxExcerptChars: clamp(override?.maxExcerptChars, 60, 260, d.maxExcerptChars),
  };
}

/**
 * Deterministic 64-bit-ish (two 32-bit FNV-1a lanes) hex hash so symbol IDs remain
 * stable across identical scans and distinguish identical names across files and scopes.
 * Pure JS (no node:crypto) so helpers stay portable.
 */
export function stableSymbolHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`.slice(0, 12);
}

export function buildStableSymbolId(params: {
  repositoryFullName: string;
  filePath: string;
  scopeId: string;
  kind: string;
  name: string;
  startOffset: number;
}): string {
  const key = [
    params.repositoryFullName.toLowerCase(),
    params.filePath,
    params.scopeId,
    params.kind,
    params.name,
    String(params.startOffset),
  ].join('|');
  return `sym_${stableSymbolHash(key)}`;
}

export function buildSafeCodeExcerpt(
  lines: string[],
  startLine: number,
  maxChars: number
): string {
  const idx = Math.min(Math.max(0, startLine - 1), Math.max(0, lines.length - 1));
  const raw = lines[idx] ?? '';
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '[REDACTED]')
    .replace(/(?:sk|pk|AIza|xox[baprs]-)[A-Za-z0-9_\-]{12,}/g, '[REDACTED]')
    .slice(0, maxChars);
}

export function buildCommitPinnedPermalink(
  repositoryFullName: string,
  commitSha: string,
  filePath: string,
  startLine: number,
  endLine?: number
): string {
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const safeStart = Math.max(1, Math.floor(startLine));
  const safeEnd = endLine && endLine > safeStart ? Math.floor(endLine) : safeStart;
  const anchor = safeEnd > safeStart ? `#L${safeStart}-L${safeEnd}` : `#L${safeStart}`;
  return `https://github.com/${repositoryFullName}/blob/${encodeURIComponent(commitSha)}/${encodedPath}${anchor}`;
}
