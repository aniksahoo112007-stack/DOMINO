import crypto from 'node:crypto';
import type {
  ExtractedImportRecord,
  GitHubRateLimitInfo,
  IndexedSourceFile,
  RepositoryAnalysisSnapshot,
  RepositoryBranchInfo,
  RepositoryCoverageSummary,
  RepositoryMetadata,
  RepositoryScanLimits,
  RepositoryScanProgress,
  RepositoryScanStage,
  SourceFileSkipReason,
} from '../../types/repository';
import { DEFAULT_REPOSITORY_SCAN_LIMITS } from '../../types/repository';
import {
  extractEnvVarNamesFromExample,
  indexAndFilterRepositoryTree,
  isPrivateKeyOrCredentialFile,
  isSecretEnvFile,
  normalizeRepoRelativePath,
} from './fileFilter';
import { GitHubClient, GitHubClientError } from './githubClient';
import { defaultJsTsParser } from './parsers/jsTsParser';
import type { LanguageParserAdapter } from './parsers/types';
import { buildRepositoryGraph } from './repositoryGraph';
import { parsePublicGitHubRepositoryUrl } from './repositoryUrl';
import {
  extractPackageManifest,
  extractTsConfigAliasConfig,
  StaticModuleResolver,
  type TsConfigAliasConfig,
  type WorkspacePackageManifest,
} from './resolution/moduleResolver';
import { analyzeRepositorySymbols } from './symbols';
import { detectRepositoryTechnologies } from './technologyDetector';

const STAGE_LABELS: Record<RepositoryScanStage, string> = {
  queued: 'Queued for bounded execution',
  resolving_repository: 'Resolving GitHub repository metadata',
  resolving_commit: 'Pinning branch to immutable commit SHA',
  indexing_tree: 'Indexing commit-pinned repository tree',
  filtering_files: 'Filtering untrusted, secret, and excluded files',
  fetching_source: 'Fetching eligible source and configuration files',
  parsing_source: 'Statically parsing JavaScript/TypeScript ASTs',
  extracting_dependencies: 'Resolving local and external module dependencies',
  building_graph: 'Constructing repository dependency graph',
  validating_results: 'Validating graph integrity and source evidence',
  persisting_snapshot: 'Finalizing commit-pinned analysis snapshot',
  completed: 'Scan completed',
  completed_partial: 'Scan completed (partial coverage)',
  failed: 'Scan failed',
  cancelled: 'Scan cancelled by user',
};

interface ActiveScanJob {
  progress: RepositoryScanProgress;
  dedupeKey: string;
  controller: AbortController;
  snapshot: RepositoryAnalysisSnapshot | null;
}

export interface InspectRepositoryResponse {
  metadata: RepositoryMetadata;
  branches: RepositoryBranchInfo[];
  branchesTruncated: boolean;
  rateLimit: GitHubRateLimitInfo;
  defaultLimits: RepositoryScanLimits;
}

export interface StartScanInput {
  repositoryUrl: string;
  branch?: string;
  limits?: Partial<RepositoryScanLimits>;
  ownerId?: string | null;
}

function clampLimits(override?: Partial<RepositoryScanLimits>): RepositoryScanLimits {
  const d = DEFAULT_REPOSITORY_SCAN_LIMITS;
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(val)));
  };

  return {
    maxIndexedFiles: clamp(override?.maxIndexedFiles, 100, 8000, d.maxIndexedFiles),
    maxFetchedSourceFiles: clamp(override?.maxFetchedSourceFiles, 5, 250, d.maxFetchedSourceFiles),
    maxFileSizeBytes: clamp(override?.maxFileSizeBytes, 8 * 1024, 512 * 1024, d.maxFileSizeBytes),
    maxTotalSourceBytes: clamp(
      override?.maxTotalSourceBytes,
      128 * 1024,
      8 * 1024 * 1024,
      d.maxTotalSourceBytes
    ),
    maxConcurrentRequests: clamp(override?.maxConcurrentRequests, 1, 6, d.maxConcurrentRequests),
    maxParseDurationMs: clamp(override?.maxParseDurationMs, 2_000, 45_000, d.maxParseDurationMs),
    maxOverallScanDurationMs: clamp(
      override?.maxOverallScanDurationMs,
      10_000,
      120_000,
      d.maxOverallScanDurationMs
    ),
    maxPersistedGraphNodes: clamp(override?.maxPersistedGraphNodes, 20, 350, d.maxPersistedGraphNodes),
    maxPersistedGraphEdges: clamp(override?.maxPersistedGraphEdges, 40, 700, d.maxPersistedGraphEdges),
    maxRetryAttempts: clamp(override?.maxRetryAttempts, 0, 3, d.maxRetryAttempts),
  };
}

/**
 * Pure static analysis pipeline that can run both on fetched GitHub files AND on deterministic
 * in-memory fixture repositories during automated accuracy testing.
 */
export function analyzeIndexedRepositoryFiles(params: {
  connectionId: string;
  snapshotId: string;
  ownerId: string | null;
  repository: RepositoryMetadata;
  branch: string;
  commitSha: string;
  files: IndexedSourceFile[];
  contentsByPath: Map<string, string>;
  treeTruncatedByGitHub: boolean;
  indexedTruncated: boolean;
  initialSkipBreakdown: Partial<Record<SourceFileSkipReason, number>>;
  downloadedBytes: number;
  limits: RepositoryScanLimits;
  warnings: string[];
  startedAtMs: number;
  parsers?: LanguageParserAdapter[];
  onStage?: (stage: RepositoryScanStage, parsedCount?: number, unresolvedCount?: number) => void;
  signal?: AbortSignal;
}): RepositoryAnalysisSnapshot {
  const parsers = params.parsers ?? [defaultJsTsParser];
  const warnings = [...params.warnings];
  const skipBreakdown: Partial<Record<SourceFileSkipReason, number>> = {
    ...params.initialSkipBreakdown,
  };
  const addSkip = (reason: SourceFileSkipReason) => {
    skipBreakdown[reason] = (skipBreakdown[reason] ?? 0) + 1;
  };

  // 1. Parse configuration manifests (package.json, tsconfig.json, jsconfig.json, .env.example)
  const manifests: WorkspacePackageManifest[] = [];
  const tsConfigs: TsConfigAliasConfig[] = [];
  const envVarNames = new Set<string>();

  for (const file of params.files) {
    const content = params.contentsByPath.get(file.path);
    if (content === undefined) continue;

    const baseLower = file.name.toLowerCase();
    if (baseLower === 'package.json') {
      const m = extractPackageManifest(file.path, content);
      if (m) manifests.push(m);
      if (!file.eligibleForAnalysis) file.parseStatus = 'fetched_config';
    } else if (/^(ts|js)config(\.[a-z0-9_-]+)?\.json$/i.test(baseLower)) {
      const cfg = extractTsConfigAliasConfig(file.path, content);
      if (cfg) tsConfigs.push(cfg);
      if (!file.eligibleForAnalysis) file.parseStatus = 'fetched_config';
    } else if (
      baseLower === '.env.example' ||
      baseLower === '.env.sample' ||
      baseLower === '.env.template'
    ) {
      for (const envName of extractEnvVarNamesFromExample(content)) {
        envVarNames.add(envName);
      }
      file.parseStatus = 'fetched_config';
    } else if (file.isConfigFile && !file.eligibleForAnalysis) {
      file.parseStatus = 'fetched_config';
    }
  }

  // 2. AST Static Parsing with bounded parse duration
  params.onStage?.('parsing_source', 0, 0);
  const parseStartedMs = Date.now();
  let parsedFileCount = 0;
  let parseFailedFileCount = 0;
  let parseTimeBudgetHit = false;
  const rawImportsByFile = new Map<string, ReturnType<LanguageParserAdapter['parse']>['imports']>();
  const parsedAstFiles: Array<{ filePath: string; sourceCode: string; astProgram: unknown }> = [];

  for (const file of params.files) {
    if (params.signal?.aborted) {
      throw new GitHubClientError('Repository scan was cancelled during parsing.', { code: 'CANCELLED' });
    }
    if (!file.eligibleForAnalysis || !file.fetched) continue;

    if (Date.now() - parseStartedMs > params.limits.maxParseDurationMs) {
      parseTimeBudgetHit = true;
      file.parseStatus = 'skipped';
      file.skipReason = 'time_budget_reached';
      addSkip('time_budget_reached');
      continue;
    }

    const content = params.contentsByPath.get(file.path);
    if (content === undefined) continue;

    const parser = parsers.find((p) => p.supports(file.path, file.extension));
    if (!parser) {
      file.parseStatus = 'unsupported';
      file.skipReason = 'unsupported_language';
      addSkip('unsupported_language');
      continue;
    }

    const parsed = parser.parse(file.path, content);
    file.parseStatus = parsed.status;
    file.diagnostics = parsed.diagnostics;
    file.exportedSymbols = parsed.exportedSymbols;
    file.functions = parsed.functions;
    file.classes = parsed.classes;
    file.envVarReferences = parsed.envVarReferences;
    for (const envName of parsed.envVarReferences) {
      envVarNames.add(envName);
    }

    if (parsed.status === 'parse_failed') {
      parseFailedFileCount += 1;
    } else {
      parsedFileCount += 1;
      rawImportsByFile.set(file.path, parsed.imports);
      if (parsed.astProgram) {
        parsedAstFiles.push({
          filePath: file.path,
          sourceCode: content,
          astProgram: parsed.astProgram,
        });
      }
    }
  }

  if (parseTimeBudgetHit) {
    warnings.push(
      `Static parse time limit (${params.limits.maxParseDurationMs} ms) reached; remaining files were marked skipped.`
    );
  }

  // 3. Static Module Resolution
  params.onStage?.('extracting_dependencies', parsedFileCount, 0);
  const resolver = new StaticModuleResolver({
    indexedFilePaths: params.files.map((f) => f.path),
    tsConfigs,
    workspacePackages: manifests,
  });

  const extractedImports: ExtractedImportRecord[] = [];
  let resolvedLocalCount = 0;
  let externalCount = 0;
  let nodeBuiltinCount = 0;
  let unresolvedCount = 0;
  let ambiguousCount = 0;
  let unsupportedDynamicCount = 0;
  let typeOnlyCount = 0;
  let impSeq = 0;

  for (const [sourceFilePath, rawImports] of rawImportsByFile.entries()) {
    for (const raw of rawImports) {
      impSeq += 1;
      const resolution = resolver.resolve(sourceFilePath, raw.specifier, raw.rawExpression);
      if (raw.isTypeOnly) typeOnlyCount += 1;

      switch (resolution.resolutionStatus) {
        case 'resolved_local':
          resolvedLocalCount += 1;
          break;
        case 'external_package':
          externalCount += 1;
          break;
        case 'node_builtin':
          nodeBuiltinCount += 1;
          break;
        case 'ambiguous':
          ambiguousCount += 1;
          break;
        case 'unsupported_dynamic':
          unsupportedDynamicCount += 1;
          break;
        default:
          unresolvedCount += 1;
          break;
      }

      extractedImports.push({
        id: `imp_${impSeq}`,
        sourceFilePath,
        specifier: raw.specifier,
        rawExpression: raw.rawExpression,
        importKind: raw.importKind,
        isTypeOnly: raw.isTypeOnly,
        isDynamic: raw.isDynamic,
        importedSymbols: raw.importedSymbols,
        startLine: raw.startLine,
        endLine: raw.endLine,
        startColumn: raw.startColumn,
        excerpt: raw.excerpt,
        resolutionStatus: resolution.resolutionStatus,
        resolvedTargetPath: resolution.resolvedTargetPath,
        resolvedPackageName: resolution.resolvedPackageName,
        candidatePaths: resolution.candidatePaths,
        resolutionNote: resolution.resolutionNote,
      });
    }
  }

  // 4. Technology Detection & Intermediate Graph Construction
  params.onStage?.('building_graph', parsedFileCount, unresolvedCount + ambiguousCount);
  const technologies = detectRepositoryTechnologies({
    files: params.files,
    imports: extractedImports,
    manifests,
  });

  const graph = buildRepositoryGraph({
    repository: params.repository,
    commitSha: params.commitSha,
    files: params.files,
    imports: extractedImports,
    manifests,
    limits: params.limits,
  });

  // 4b. Phase 02.2: Single-pass Deep Static Symbol Resolution & Call Graph Analysis
  const symbolAnalysis = analyzeRepositorySymbols({
    repositoryFullName: params.repository.fullName,
    commitSha: params.commitSha,
    parsedFiles: parsedAstFiles,
    moduleResolver: resolver,
    signal: params.signal,
  });

  params.onStage?.('validating_results', parsedFileCount, unresolvedCount + ambiguousCount);
  if (graph.validationWarnings.length > 0) {
    warnings.push(...graph.validationWarnings.slice(0, 8));
  }
  if (symbolAnalysis.coverage.limitHitReasons.length > 0) {
    warnings.push(...symbolAnalysis.coverage.limitHitReasons.slice(0, 4));
  }

  const eligibleSourceFileCount = params.files.filter((f) => f.eligibleForAnalysis).length;
  const fetchedFileCount = params.files.filter((f) => f.fetched).length;
  const skippedFileCount = params.files.filter(
    (f) => f.parseStatus === 'skipped' || f.parseStatus === 'not_fetched'
  ).length;
  const unsupportedLanguageFileCount = params.files.filter(
    (f) => f.parseStatus === 'unsupported'
  ).length;

  const limitations: string[] = [
    'Static AST analysis covers JavaScript, TypeScript, JSX, and TSX only; it cannot observe runtime reflection, dynamic routing, environment-injected bindings, or external infrastructure dependencies.',
    'Static import reachability and symbol call graphs indicate potential code-change impact, not confirmed runtime service outage.',
  ];

  const partialReasons: string[] = [];
  if (params.treeTruncatedByGitHub) {
    partialReasons.push('GitHub truncated the recursive repository tree due to repository size.');
  }
  if (params.indexedTruncated) {
    partialReasons.push(`Indexed file limit (${params.limits.maxIndexedFiles}) was reached.`);
  }
  if ((skipBreakdown.fetch_limit_reached ?? 0) > 0) {
    partialReasons.push(
      `${skipBreakdown.fetch_limit_reached} eligible source file(s) omitted due to maxFetchedSourceFiles (${params.limits.maxFetchedSourceFiles}).`
    );
  }
  if ((skipBreakdown.byte_budget_reached ?? 0) > 0) {
    partialReasons.push(
      `${skipBreakdown.byte_budget_reached} file(s) omitted due to total downloaded source byte limit (${Math.round(
        params.limits.maxTotalSourceBytes / 1024
      )} KB).`
    );
  }
  if ((skipBreakdown.time_budget_reached ?? 0) > 0) {
    partialReasons.push(
      `${skipBreakdown.time_budget_reached} file(s) omitted due to scan/parse time budget.`
    );
  }
  if ((skipBreakdown.fetch_failed ?? 0) > 0) {
    partialReasons.push(`${skipBreakdown.fetch_failed} file(s) failed to download from GitHub.`);
  }
  if (graph.omittedNodesCount > 0 || graph.omittedEdgesCount > 0) {
    partialReasons.push(
      `Graph bounded to ${graph.nodes.length} nodes / ${graph.edges.length} edges (${graph.omittedNodesCount} nodes, ${graph.omittedEdgesCount} edges omitted).`
    );
  }
  if (symbolAnalysis.coverage.partial) {
    for (const reason of symbolAnalysis.coverage.limitHitReasons) {
      partialReasons.push(`Symbol analysis bound: ${reason}`);
    }
  }
  if (unsupportedLanguageFileCount > 0) {
    limitations.push(
      `${unsupportedLanguageFileCount} non-JS/TS source file(s) were indexed as detected-unsupported and not statically parsed.`
    );
  }

  for (const r of partialReasons) {
    limitations.push(r);
  }

  const partial = partialReasons.length > 0;
  const coverage: RepositoryCoverageSummary = {
    treeTruncatedByGitHub: params.treeTruncatedByGitHub,
    partial,
    indexedFileCount: params.files.length,
    eligibleSourceFileCount,
    fetchedFileCount,
    parsedFileCount,
    parseFailedFileCount,
    skippedFileCount,
    unsupportedLanguageFileCount,
    downloadedBytes: params.downloadedBytes,
    resolvedLocalDependencies: resolvedLocalCount,
    externalDependencies: externalCount,
    nodeBuiltinDependencies: nodeBuiltinCount,
    unresolvedImports: unresolvedCount,
    ambiguousImports: ambiguousCount,
    unsupportedDynamicImports: unsupportedDynamicCount,
    typeOnlyDependencies: typeOnlyCount,
    circularDependenciesCount: graph.cycles.length,
    graphNodesCount: graph.nodes.length,
    graphEdgesCount: graph.edges.length,
    omittedNodesCount: graph.omittedNodesCount,
    omittedEdgesCount: graph.omittedEdgesCount,
    skipBreakdown,
    limitations,
  };

  return {
    id: params.snapshotId,
    connectionId: params.connectionId,
    ownerId: params.ownerId,
    schemaVersion: 2,
    repository: params.repository,
    branch: params.branch,
    commitSha: params.commitSha,
    scanStatus: partial ? 'completed_partial' : 'completed',
    scannedAt: new Date().toISOString(),
    durationMs: Math.max(1, Date.now() - params.startedAtMs),
    limits: params.limits,
    coverage,
    warnings,
    technologies,
    files: params.files,
    imports: extractedImports,
    nodes: graph.nodes,
    edges: graph.edges,
    evidence: graph.evidence,
    cycles: graph.cycles,
    envVarNames: Array.from(envVarNames).sort().slice(0, 80),
    storageKind: 'session_sandbox',
    linkedWorkspaceIds: [],
    symbolAnalysis,
  };
}

/**
 * Bounded, server-side repository scan coordinator.
 * Maintains an explicit scan state machine, duplicate concurrent scan guard, and real cancellation.
 * Note: In-memory job tracking is explicitly ephemeral across server restarts; completed snapshots
 * are persisted to owner-scoped Firestore for authenticated users.
 */
export class RepositoryScanCoordinator {
  private readonly github: GitHubClient;
  private readonly jobs = new Map<string, ActiveScanJob>();
  private readonly snapshots = new Map<string, RepositoryAnalysisSnapshot>();
  private readonly activeByDedupeKey = new Map<string, string>();
  private readonly maxRetainedJobs = 25;

  constructor(githubClient?: GitHubClient) {
    this.github = githubClient ?? new GitHubClient();
  }

  async inspectRepository(
    rawUrl: string,
    signal?: AbortSignal
  ): Promise<InspectRepositoryResponse> {
    const parsed = parsePublicGitHubRepositoryUrl(rawUrl);
    if (!parsed.ok) {
      throw new GitHubClientError(parsed.message, { code: 'INVALID_RESPONSE', status: 400 });
    }

    const { metadata, rateLimit: metaRate } = await this.github.getRepositoryMetadata(
      parsed.owner,
      parsed.repo,
      signal
    );
    const { branches, truncated, rateLimit: branchRate } = await this.github.listBranches(
      metadata.owner,
      metadata.name,
      { maxPages: 3, perPage: 100, signal }
    );

    // Ensure default branch appears first
    branches.sort((a, b) => {
      if (a.name === metadata.defaultBranch) return -1;
      if (b.name === metadata.defaultBranch) return 1;
      return a.name.localeCompare(b.name);
    });

    return {
      metadata,
      branches,
      branchesTruncated: truncated,
      rateLimit: branchRate.limit !== null ? branchRate : metaRate,
      defaultLimits: DEFAULT_REPOSITORY_SCAN_LIMITS,
    };
  }

  startScan(input: StartScanInput): { job: RepositoryScanProgress; deduplicated: boolean } {
    const parsed = parsePublicGitHubRepositoryUrl(input.repositoryUrl);
    if (!parsed.ok) {
      throw new GitHubClientError(parsed.message, { code: 'INVALID_RESPONSE', status: 400 });
    }

    const limits = clampLimits(input.limits);
    const requestedBranch = (input.branch ?? '').trim();
    const dedupeKey = `${parsed.repoKey}::${requestedBranch || 'DEFAULT'}::${limits.maxFetchedSourceFiles}::${limits.maxFileSizeBytes}`;

    const existingJobId = this.activeByDedupeKey.get(dedupeKey);
    if (existingJobId) {
      const existing = this.jobs.get(existingJobId);
      if (
        existing &&
        existing.progress.stage !== 'completed' &&
        existing.progress.stage !== 'completed_partial' &&
        existing.progress.stage !== 'failed' &&
        existing.progress.stage !== 'cancelled'
      ) {
        return { job: this.cloneProgress(existing.progress), deduplicated: true };
      }
    }

    const jobId = `scan_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const controller = new AbortController();

    const progress: RepositoryScanProgress = {
      jobId,
      repoId: `repo_${parsed.repoKey}`.slice(0, 120),
      repositoryFullName: parsed.fullName,
      canonicalUrl: parsed.canonicalUrl,
      branch: requestedBranch || '(default)',
      commitSha: null,
      stage: 'queued',
      stageLabel: STAGE_LABELS.queued,
      indeterminate: true,
      indexedFiles: 0,
      eligibleSourceFiles: 0,
      downloadedFiles: 0,
      parsedFiles: 0,
      skippedFiles: 0,
      unresolvedDependencies: 0,
      downloadedBytes: 0,
      warnings: [],
      error: null,
      errorCode: null,
      startedAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      elapsedMs: 0,
      rateLimit: this.github.getLastRateLimit(),
      limits,
      snapshotId: null,
    };

    const jobRecord: ActiveScanJob = {
      progress,
      dedupeKey,
      controller,
      snapshot: null,
    };

    this.jobs.set(jobId, jobRecord);
    this.activeByDedupeKey.set(dedupeKey, jobId);
    this.pruneOldJobs();

    // Launch bounded async execution
    void this.executeScanJob(jobRecord, parsed.owner, parsed.repo, requestedBranch, input.ownerId ?? null);

    return { job: this.cloneProgress(progress), deduplicated: false };
  }

  getScan(jobId: string): { job: RepositoryScanProgress; snapshot: RepositoryAnalysisSnapshot | null } | null {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    return {
      job: this.cloneProgress(rec.progress),
      snapshot: rec.snapshot,
    };
  }

  listScans(): RepositoryScanProgress[] {
    return Array.from(this.jobs.values())
      .map((j) => this.cloneProgress(j.progress))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getSnapshot(snapshotId: string): RepositoryAnalysisSnapshot | null {
    return this.snapshots.get(snapshotId) ?? null;
  }

  cancelScan(jobId: string): RepositoryScanProgress | null {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;

    const terminal = new Set<RepositoryScanStage>([
      'completed',
      'completed_partial',
      'failed',
      'cancelled',
    ]);
    if (!terminal.has(rec.progress.stage)) {
      rec.controller.abort('user_cancelled');
      rec.progress.stage = 'cancelled';
      rec.progress.stageLabel = STAGE_LABELS.cancelled;
      rec.progress.indeterminate = false;
      rec.progress.error = 'Scan cancelled by user. Partial results were not persisted as complete.';
      rec.progress.errorCode = 'USER_CANCELLED';
      rec.progress.completedAt = new Date().toISOString();
      rec.progress.updatedAt = rec.progress.completedAt;
      rec.progress.elapsedMs = Math.max(
        1,
        Date.now() - Date.parse(rec.progress.startedAt)
      );
      this.activeByDedupeKey.delete(rec.dedupeKey);
    }

    return this.cloneProgress(rec.progress);
  }

  /**
   * Safe commit-pinned single-file preview endpoint.
   * Refuses secret files, private keys, and paths outside repo boundaries.
   */
  async previewFileAtCommit(params: {
    repositoryUrl: string;
    commitSha: string;
    filePath: string;
    blobSha?: string;
    signal?: AbortSignal;
  }): Promise<{ path: string; commitSha: string; content: string; truncated: boolean; byteLength: number }> {
    const parsed = parsePublicGitHubRepositoryUrl(params.repositoryUrl);
    if (!parsed.ok) {
      throw new GitHubClientError(parsed.message, { code: 'INVALID_RESPONSE', status: 400 });
    }
    if (!/^[a-f0-9]{7,40}$/i.test(params.commitSha)) {
      throw new GitHubClientError('Invalid commit SHA for file preview.', {
        code: 'INVALID_RESPONSE',
        status: 400,
      });
    }
    const cleanPath = normalizeRepoRelativePath(params.filePath);
    if (!cleanPath) {
      throw new GitHubClientError('Invalid repository file path.', {
        code: 'INVALID_RESPONSE',
        status: 400,
      });
    }
    const baseLower = cleanPath.split('/').pop()?.toLowerCase() ?? '';
    if (isSecretEnvFile(baseLower) || isPrivateKeyOrCredentialFile(cleanPath)) {
      throw new GitHubClientError(
        'Preview blocked: sensitive environment or credential files are excluded by DOMINO security policy.',
        { code: 'ACCESS_DENIED', status: 403 }
      );
    }

    const { content, byteLength } = await this.github.fetchFileContentAtCommit({
      owner: parsed.owner,
      repo: parsed.repo,
      commitSha: params.commitSha,
      path: cleanPath,
      blobSha: params.blobSha,
      maxBytes: 180 * 1024,
      signal: params.signal,
    });

    const maxChars = 40_000;
    const truncated = content.length > maxChars;
    return {
      path: cleanPath,
      commitSha: params.commitSha,
      content: truncated ? content.slice(0, maxChars) : content,
      truncated,
      byteLength,
    };
  }

  private cloneProgress(p: RepositoryScanProgress): RepositoryScanProgress {
    return {
      ...p,
      elapsedMs: p.completedAt
        ? p.elapsedMs
        : Math.max(1, Date.now() - Date.parse(p.startedAt)),
      warnings: [...p.warnings],
      rateLimit: p.rateLimit ? { ...p.rateLimit } : null,
      limits: { ...p.limits },
    };
  }

  private pruneOldJobs(): void {
    if (this.jobs.size <= this.maxRetainedJobs) return;
    const entries = Array.from(this.jobs.entries()).sort((a, b) =>
      a[1].progress.startedAt.localeCompare(b[1].progress.startedAt)
    );
    const excess = this.jobs.size - this.maxRetainedJobs;
    for (let i = 0; i < excess; i += 1) {
      const [id, rec] = entries[i];
      if (
        rec.progress.stage === 'completed' ||
        rec.progress.stage === 'completed_partial' ||
        rec.progress.stage === 'failed' ||
        rec.progress.stage === 'cancelled'
      ) {
        this.jobs.delete(id);
        if (rec.progress.snapshotId) {
          this.snapshots.delete(rec.progress.snapshotId);
        }
      }
    }
  }

  private async executeScanJob(
    job: ActiveScanJob,
    owner: string,
    repo: string,
    requestedBranch: string,
    ownerId: string | null
  ): Promise<void> {
    const startedMs = Date.now();
    const { limits } = job.progress;
    const deadlineMs = startedMs + limits.maxOverallScanDurationMs;

    const updateStage = (stage: RepositoryScanStage, indeterminate: boolean) => {
      job.progress.stage = stage;
      job.progress.stageLabel = STAGE_LABELS[stage];
      job.progress.indeterminate = indeterminate;
      job.progress.updatedAt = new Date().toISOString();
      job.progress.elapsedMs = Math.max(1, Date.now() - startedMs);
    };

    const ensureNotCancelled = () => {
      if (job.controller.signal.aborted) {
        throw new GitHubClientError('Scan cancelled by user.', { code: 'CANCELLED' });
      }
    };

    try {
      // Stage 1: Resolve repository metadata
      updateStage('resolving_repository', true);
      const { metadata, rateLimit: metaRate } = await this.github.getRepositoryMetadata(
        owner,
        repo,
        job.controller.signal
      );
      job.progress.repositoryFullName = metadata.fullName;
      job.progress.canonicalUrl = metadata.canonicalUrl;
      job.progress.rateLimit = metaRate;
      const targetBranch = requestedBranch || metadata.defaultBranch;
      job.progress.branch = targetBranch;
      ensureNotCancelled();

      // Stage 2: Resolve branch to immutable commit SHA
      updateStage('resolving_commit', true);
      const { commitSha, treeSha, rateLimit: commitRate } = await this.github.resolveBranchCommitSha(
        metadata.owner,
        metadata.name,
        targetBranch,
        job.controller.signal
      );
      job.progress.commitSha = commitSha;
      job.progress.rateLimit = commitRate;
      ensureNotCancelled();

      // Stage 3: Index recursive repository tree at pinned treeSha
      updateStage('indexing_tree', true);
      const treeRes = await this.github.getRepositoryTree(
        metadata.owner,
        metadata.name,
        commitSha,
        treeSha,
        job.controller.signal
      );
      job.progress.rateLimit = treeRes.rateLimit;
      if (treeRes.truncated) {
        job.progress.warnings.push(
          'GitHub reported a truncated recursive tree response; repository exceeds single-tree API limit.'
        );
      }
      ensureNotCancelled();

      // Stage 4: Filter untrusted, secret, excluded, binary, and oversized files
      updateStage('filtering_files', true);
      const filtered = indexAndFilterRepositoryTree({
        repoId: job.progress.repoId,
        commitSha,
        entries: treeRes.entries,
        limits,
      });

      job.progress.indexedFiles = filtered.files.length;
      job.progress.eligibleSourceFiles = filtered.sourceFilesToFetch.length;
      job.progress.skippedFiles = filtered.files.filter(
        (f) => f.parseStatus === 'skipped' || f.parseStatus === 'unsupported'
      ).length;
      if (filtered.indexedTruncated) {
        job.progress.warnings.push(
          `Repository exceeded maxIndexedFiles (${limits.maxIndexedFiles}); remaining paths were omitted.`
        );
      }
      ensureNotCancelled();

      // Stage 5: Bounded selective source & config fetching (strictly pinned to commitSha!)
      updateStage('fetching_source', false);

      // Deduplicate fetch queue: config files first (capped at 25), then prioritized eligible JS/TS source files
      const fetchQueue: IndexedSourceFile[] = [];
      const queuedPaths = new Set<string>();
      for (const cfg of filtered.configFilesToFetch.slice(0, 25)) {
        if (!queuedPaths.has(cfg.path)) {
          queuedPaths.add(cfg.path);
          fetchQueue.push(cfg);
        }
      }

      let sourceQueued = 0;
      for (const src of filtered.sourceFilesToFetch) {
        if (queuedPaths.has(src.path)) {
          sourceQueued += 1;
          continue;
        }
        if (sourceQueued >= limits.maxFetchedSourceFiles) {
          src.parseStatus = 'skipped';
          src.skipReason = 'fetch_limit_reached';
          filtered.skipBreakdown.fetch_limit_reached =
            (filtered.skipBreakdown.fetch_limit_reached ?? 0) + 1;
          job.progress.skippedFiles += 1;
          continue;
        }
        queuedPaths.add(src.path);
        fetchQueue.push(src);
        sourceQueued += 1;
      }

      const contentsByPath = new Map<string, string>();
      let downloadedBytes = 0;
      let cursor = 0;
      let byteBudgetExceeded = false;
      let timeBudgetExceeded = false;

      const worker = async () => {
        while (true) {
          if (job.controller.signal.aborted) return;
          const myIndex = cursor;
          cursor += 1;
          if (myIndex >= fetchQueue.length) return;

          const file = fetchQueue[myIndex];

          if (Date.now() >= deadlineMs - 6_000) {
            timeBudgetExceeded = true;
            file.parseStatus = 'skipped';
            file.skipReason = 'time_budget_reached';
            filtered.skipBreakdown.time_budget_reached =
              (filtered.skipBreakdown.time_budget_reached ?? 0) + 1;
            job.progress.skippedFiles += 1;
            continue;
          }

          if (downloadedBytes + file.sizeBytes > limits.maxTotalSourceBytes) {
            byteBudgetExceeded = true;
            file.parseStatus = 'skipped';
            file.skipReason = 'byte_budget_reached';
            filtered.skipBreakdown.byte_budget_reached =
              (filtered.skipBreakdown.byte_budget_reached ?? 0) + 1;
            job.progress.skippedFiles += 1;
            continue;
          }

          try {
            const fetched = await this.github.fetchFileContentAtCommit({
              owner: metadata.owner,
              repo: metadata.name,
              commitSha,
              path: file.path,
              blobSha: file.blobSha,
              maxBytes: limits.maxFileSizeBytes,
              signal: job.controller.signal,
            });
            if (downloadedBytes + fetched.byteLength > limits.maxTotalSourceBytes) {
              byteBudgetExceeded = true;
              file.parseStatus = 'skipped';
              file.skipReason = 'byte_budget_reached';
              filtered.skipBreakdown.byte_budget_reached =
                (filtered.skipBreakdown.byte_budget_reached ?? 0) + 1;
              job.progress.skippedFiles += 1;
              continue;
            }
            downloadedBytes += fetched.byteLength;
            file.fetched = true;
            contentsByPath.set(file.path, fetched.content);
            job.progress.downloadedFiles += 1;
            job.progress.downloadedBytes = downloadedBytes;
            job.progress.updatedAt = new Date().toISOString();
          } catch (fetchErr) {
            if (fetchErr instanceof GitHubClientError && fetchErr.code === 'CANCELLED') {
              return;
            }
            file.parseStatus = 'skipped';
            file.skipReason = 'fetch_failed';
            file.diagnostics.push(
              fetchErr instanceof Error ? fetchErr.message.slice(0, 140) : 'Download failed'
            );
            filtered.skipBreakdown.fetch_failed =
              (filtered.skipBreakdown.fetch_failed ?? 0) + 1;
            job.progress.skippedFiles += 1;
          }
        }
      };

      const concurrency = Math.min(limits.maxConcurrentRequests, Math.max(1, fetchQueue.length));
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      ensureNotCancelled();

      if (byteBudgetExceeded) {
        job.progress.warnings.push(
          `Downloaded source byte budget (${Math.round(
            limits.maxTotalSourceBytes / 1024
          )} KB) reached; remaining files were omitted.`
        );
      }
      if (timeBudgetExceeded) {
        job.progress.warnings.push(
          `Scan time budget (${Math.round(
            limits.maxOverallScanDurationMs / 1000
          )}s) reached during source retrieval; preserving completed work as partial.`
        );
      }

      // Stages 6-9: AST Parse, Resolve, Graph Construction, Validation
      const snapshotId = `snap_${commitSha.slice(0, 10)}_${Date.now().toString(36)}`;
      const snapshot = analyzeIndexedRepositoryFiles({
        connectionId: job.progress.repoId,
        snapshotId,
        ownerId,
        repository: metadata,
        branch: targetBranch,
        commitSha,
        files: filtered.files,
        contentsByPath,
        treeTruncatedByGitHub: treeRes.truncated,
        indexedTruncated: filtered.indexedTruncated,
        initialSkipBreakdown: filtered.skipBreakdown,
        downloadedBytes,
        limits,
        warnings: job.progress.warnings,
        startedAtMs: startedMs,
        signal: job.controller.signal,
        onStage: (stage, parsedCount, unresolvedCount) => {
          updateStage(stage, false);
          if (typeof parsedCount === 'number') job.progress.parsedFiles = parsedCount;
          if (typeof unresolvedCount === 'number') {
            job.progress.unresolvedDependencies = unresolvedCount;
          }
        },
      });

      updateStage('persisting_snapshot', false);
      job.snapshot = snapshot;
      this.snapshots.set(snapshot.id, snapshot);

      const finalStage: RepositoryScanStage =
        snapshot.scanStatus === 'completed_partial' ? 'completed_partial' : 'completed';
      job.progress.stage = finalStage;
      job.progress.stageLabel = STAGE_LABELS[finalStage];
      job.progress.indeterminate = false;
      job.progress.parsedFiles = snapshot.coverage.parsedFileCount;
      job.progress.skippedFiles = snapshot.coverage.skippedFileCount;
      job.progress.unresolvedDependencies =
        snapshot.coverage.unresolvedImports + snapshot.coverage.ambiguousImports;
      job.progress.warnings = snapshot.warnings;
      job.progress.snapshotId = snapshot.id;
      job.progress.completedAt = new Date().toISOString();
      job.progress.updatedAt = job.progress.completedAt;
      job.progress.elapsedMs = Math.max(1, Date.now() - startedMs);
    } catch (err) {
      if (job.controller.signal.aborted || (err instanceof GitHubClientError && err.code === 'CANCELLED')) {
        job.progress.stage = 'cancelled';
        job.progress.stageLabel = STAGE_LABELS.cancelled;
        job.progress.indeterminate = false;
        job.progress.error = 'Scan cancelled by user. Partial results were discarded.';
        job.progress.errorCode = 'USER_CANCELLED';
      } else {
        job.progress.stage = 'failed';
        job.progress.stageLabel = STAGE_LABELS.failed;
        job.progress.indeterminate = false;
        job.progress.error =
          err instanceof Error ? err.message.slice(0, 260) : 'Repository scan failed unexpectedly.';
        job.progress.errorCode =
          err instanceof GitHubClientError ? err.code : 'SCAN_FAILED';
        if (err instanceof GitHubClientError && err.rateLimit) {
          job.progress.rateLimit = err.rateLimit;
        }
      }
      job.progress.completedAt = new Date().toISOString();
      job.progress.updatedAt = job.progress.completedAt;
      job.progress.elapsedMs = Math.max(1, Date.now() - startedMs);
    } finally {
      this.activeByDedupeKey.delete(job.dedupeKey);
    }
  }
}

export const repositoryScanCoordinator = new RepositoryScanCoordinator();
