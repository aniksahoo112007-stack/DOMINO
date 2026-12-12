import type {
  SymbolAnalysisLimits,
  SymbolAnalysisPayload,
} from '../../../types/repository';
import type { StaticModuleResolver } from '../resolution/moduleResolver';
import { clampSymbolAnalysisLimits } from './limits';
import {
  extractFileSymbolsAndScopes,
  type FileSymbolExtractionResult,
} from './scopeAndSymbolExtractor';
import { buildSymbolAnalysisPayload } from './symbolGraphBuilder';
import { resolveRepositorySymbols } from './symbolResolver';

export { analyzeSymbolImpact, SYMBOL_IMPACT_DISCLAIMER } from './symbolImpactAnalyzer';
export { clampSymbolAnalysisLimits } from './limits';

export interface AnalyzeRepositorySymbolsInput {
  repositoryFullName: string;
  commitSha: string;
  parsedFiles: Array<{
    filePath: string;
    sourceCode: string;
    astProgram: unknown;
  }>;
  moduleResolver: StaticModuleResolver;
  limits?: Partial<SymbolAnalysisLimits>;
  signal?: AbortSignal;
}

/**
 * Deterministic Phase 02.2 static symbol intelligence orchestrator.
 * Reuses already-parsed Babel ASTs in a single pass with strict resource and duration bounds.
 */
export function analyzeRepositorySymbols(
  input: AnalyzeRepositorySymbolsInput
): SymbolAnalysisPayload {
  const startedAtMs = Date.now();
  const limits = clampSymbolAnalysisLimits(input.limits);

  const extractions: FileSymbolExtractionResult[] = [];
  let totalExtracted = 0;

  for (const pf of input.parsedFiles) {
    if (input.signal?.aborted) break;
    if (Date.now() - startedAtMs > limits.maxAnalysisDurationMs) break;
    if (!pf.astProgram) continue;
    if (totalExtracted >= limits.maxSymbolsPerScan) break;

    const ex = extractFileSymbolsAndScopes({
      repositoryFullName: input.repositoryFullName,
      commitSha: input.commitSha,
      filePath: pf.filePath,
      sourceCode: pf.sourceCode,
      astProgram: pf.astProgram,
      limits,
    });
    extractions.push(ex);
    totalExtracted += ex.symbols.length;
  }

  const resolved = resolveRepositorySymbols({
    repositoryFullName: input.repositoryFullName,
    commitSha: input.commitSha,
    extractions,
    moduleResolver: input.moduleResolver,
    limits,
    startedAtMs,
    signal: input.signal,
  });

  const durationMs = Math.max(1, Date.now() - startedAtMs);
  return buildSymbolAnalysisPayload({
    extractions,
    resolved,
    limits,
    durationMs,
  });
}
