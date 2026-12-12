export type RepositoryScanStage =
  | 'queued'
  | 'resolving_repository'
  | 'resolving_commit'
  | 'indexing_tree'
  | 'filtering_files'
  | 'fetching_source'
  | 'parsing_source'
  | 'extracting_dependencies'
  | 'building_graph'
  | 'validating_results'
  | 'persisting_snapshot'
  | 'completed'
  | 'completed_partial'
  | 'failed'
  | 'cancelled';

export interface RepositoryScanLimits {
  maxIndexedFiles: number;
  maxFetchedSourceFiles: number;
  maxFileSizeBytes: number;
  maxTotalSourceBytes: number;
  maxConcurrentRequests: number;
  maxParseDurationMs: number;
  maxOverallScanDurationMs: number;
  maxPersistedGraphNodes: number;
  maxPersistedGraphEdges: number;
  maxRetryAttempts: number;
}

export const DEFAULT_REPOSITORY_SCAN_LIMITS: RepositoryScanLimits = {
  maxIndexedFiles: 4000,
  maxFetchedSourceFiles: 120,
  maxFileSizeBytes: 256 * 1024,
  maxTotalSourceBytes: 3 * 1024 * 1024,
  maxConcurrentRequests: 4,
  maxParseDurationMs: 25_000,
  maxOverallScanDurationMs: 75_000,
  maxPersistedGraphNodes: 240,
  maxPersistedGraphEdges: 480,
  maxRetryAttempts: 2,
};

export interface GitHubRateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  authenticated: boolean;
}

export interface RepositoryBranchInfo {
  name: string;
  commitSha: string;
  protected: boolean;
}

export interface RepositoryMetadata {
  owner: string;
  name: string;
  fullName: string;
  canonicalUrl: string;
  description: string;
  defaultBranch: string;
  visibility: 'public';
  primaryLanguage: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  sizeKb: number;
  archived: boolean;
  license: string | null;
  pushedAt: string | null;
  updatedAt: string | null;
}

export type SourceFileSkipReason =
  | 'secret_or_env_file'
  | 'private_key_or_cert'
  | 'excluded_directory'
  | 'binary_or_media'
  | 'minified_or_generated'
  | 'lockfile_excluded'
  | 'symlink_excluded'
  | 'submodule_excluded'
  | 'file_too_large'
  | 'unsupported_language'
  | 'fetch_limit_reached'
  | 'byte_budget_reached'
  | 'time_budget_reached'
  | 'fetch_failed';

export type SourceFileParseStatus =
  | 'parsed'
  | 'parsed_with_warnings'
  | 'parse_failed'
  | 'fetched_config'
  | 'skipped'
  | 'unsupported'
  | 'not_fetched';

export interface IndexedSourceFile {
  id: string;
  repoId: string;
  commitSha: string;
  path: string;
  name: string;
  directory: string;
  extension: string;
  language: string;
  sizeBytes: number;
  blobSha: string;
  eligibleForAnalysis: boolean;
  isConfigFile: boolean;
  fetched: boolean;
  parseStatus: SourceFileParseStatus;
  skipReason?: SourceFileSkipReason;
  diagnostics: string[];
  exportedSymbols: string[];
  functions: string[];
  classes: string[];
  envVarReferences: string[];
}

export type TechnologyEvidenceKind =
  | 'declared_dependency'
  | 'observed_source_usage'
  | 'configuration_evidence'
  | 'file_extension_evidence';

export interface DetectedTechnology {
  id: string;
  name: string;
  category:
    | 'language'
    | 'runtime'
    | 'framework'
    | 'build_tool'
    | 'platform'
    | 'package_manager'
    | 'monorepo'
    | 'unsupported_language';
  evidenceKind: TechnologyEvidenceKind;
  evidencePaths: string[];
  staticallyAnalysed: boolean;
  note: string;
}

export type ImportKind =
  | 'esm_import'
  | 'esm_reexport'
  | 'commonjs_require'
  | 'dynamic_import'
  | 'type_import'
  | 'type_reexport';

export type DependencyResolutionStatus =
  | 'resolved_local'
  | 'external_package'
  | 'node_builtin'
  | 'unresolved'
  | 'ambiguous'
  | 'unsupported_dynamic';

export type RepositoryEvidenceProvenance =
  | 'statically_observed'
  | 'declared_not_observed'
  | 'ambiguous'
  | 'unresolved'
  | 'unsupported'
  | 'user_reviewed';

export interface ExtractedImportRecord {
  id: string;
  sourceFilePath: string;
  specifier: string | null;
  rawExpression?: string;
  importKind: ImportKind;
  isTypeOnly: boolean;
  isDynamic: boolean;
  importedSymbols: string[];
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
  resolutionStatus: DependencyResolutionStatus;
  resolvedTargetPath?: string;
  resolvedPackageName?: string;
  candidatePaths?: string[];
  resolutionNote?: string;
}

export type RepositoryNodeKind =
  | 'repository'
  | 'package'
  | 'directory'
  | 'file'
  | 'external_package'
  | 'symbol';

export type RepositoryEdgeType =
  | 'contains'
  | 'imports'
  | 're_exports'
  | 'requires'
  | 'dynamically_imports'
  | 'uses_type'
  | 'declares_dependency';

export interface RepositoryGraphNode {
  id: string;
  kind: RepositoryNodeKind;
  label: string;
  path: string;
  language?: string;
  packageName?: string;
  directory?: string;
  exportedSymbolsCount: number;
  inDegree: number;
  outDegree: number;
}

export interface RepositoryGraphEdge {
  id: string;
  sourceId: string;
  targetId: string | null;
  targetLabel: string;
  type: RepositoryEdgeType;
  commitSha: string;
  evidenceFilePath: string;
  evidenceStartLine: number;
  evidenceEndLine: number;
  specifier: string;
  resolutionStatus: DependencyResolutionStatus;
  provenance: RepositoryEvidenceProvenance;
  isTypeOnly: boolean;
  isDynamic: boolean;
  evidenceCount: number;
  limitations: string;
  githubPermalink: string;
}

export interface RepositoryEvidenceItem {
  id: string;
  repositoryFullName: string;
  commitSha: string;
  edgeId: string;
  sourceFilePath: string;
  startLine: number;
  endLine: number;
  excerpt: string;
  relationshipType: RepositoryEdgeType;
  specifier: string;
  resolvedTarget: string | null;
  resolutionStatus: DependencyResolutionStatus;
  provenance: RepositoryEvidenceProvenance;
  limitations: string;
  githubPermalink: string;
}

export interface CircularDependencyCycle {
  id: string;
  nodeIds: string[];
  filePaths: string[];
  length: number;
}

export interface RepositoryCoverageSummary {
  treeTruncatedByGitHub: boolean;
  partial: boolean;
  indexedFileCount: number;
  eligibleSourceFileCount: number;
  fetchedFileCount: number;
  parsedFileCount: number;
  parseFailedFileCount: number;
  skippedFileCount: number;
  unsupportedLanguageFileCount: number;
  downloadedBytes: number;
  resolvedLocalDependencies: number;
  externalDependencies: number;
  nodeBuiltinDependencies: number;
  unresolvedImports: number;
  ambiguousImports: number;
  unsupportedDynamicImports: number;
  typeOnlyDependencies: number;
  circularDependenciesCount: number;
  graphNodesCount: number;
  graphEdgesCount: number;
  omittedNodesCount: number;
  omittedEdgesCount: number;
  skipBreakdown: Partial<Record<SourceFileSkipReason, number>>;
  limitations: string[];
}

export interface RepositoryScanProgress {
  jobId: string;
  repoId: string;
  repositoryFullName: string;
  canonicalUrl: string;
  branch: string;
  commitSha: string | null;
  stage: RepositoryScanStage;
  stageLabel: string;
  indeterminate: boolean;
  indexedFiles: number;
  eligibleSourceFiles: number;
  downloadedFiles: number;
  parsedFiles: number;
  skippedFiles: number;
  unresolvedDependencies: number;
  downloadedBytes: number;
  warnings: string[];
  error: string | null;
  errorCode: string | null;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  elapsedMs: number;
  rateLimit: GitHubRateLimitInfo | null;
  limits: RepositoryScanLimits;
  snapshotId: string | null;
}

export interface RepositoryAnalysisSnapshot {
  id: string;
  connectionId: string;
  ownerId: string | null;
  schemaVersion?: number;
  repository: RepositoryMetadata;
  branch: string;
  commitSha: string;
  scanStatus: 'completed' | 'completed_partial';
  scannedAt: string;
  durationMs: number;
  limits: RepositoryScanLimits;
  coverage: RepositoryCoverageSummary;
  warnings: string[];
  technologies: DetectedTechnology[];
  files: IndexedSourceFile[];
  imports: ExtractedImportRecord[];
  nodes: RepositoryGraphNode[];
  edges: RepositoryGraphEdge[];
  evidence: RepositoryEvidenceItem[];
  cycles: CircularDependencyCycle[];
  envVarNames: string[];
  storageKind: 'firestore' | 'session_sandbox' | 'unsaved_memory';
  linkedWorkspaceIds: string[];
  symbolAnalysis?: SymbolAnalysisPayload;
}

export interface RepositoryConnectionSummary {
  id: string;
  ownerId: string | null;
  fullName: string;
  owner: string;
  name: string;
  canonicalUrl: string;
  description: string;
  defaultBranch: string;
  selectedBranch: string;
  latestCommitSha: string;
  latestSnapshotId: string;
  latestScanStatus: 'completed' | 'completed_partial';
  latestScannedAt: string;
  primaryLanguage: string | null;
  indexedFileCount: number;
  parsedFileCount: number;
  resolvedLocalDependencies: number;
  externalDependencies: number;
  unresolvedImports: number;
  circularDependenciesCount: number;
  linkedWorkspaceIds: string[];
  storageKind: 'firestore' | 'session_sandbox' | 'unsaved_memory';
}

export interface WorkspaceImportOptions {
  targetMode: 'new_workspace' | 'existing_workspace';
  targetWorkspaceId?: string;
  newWorkspaceName?: string;
  includeExternalPackages: boolean;
  includeTypeOnlyDependencies: boolean;
  granularity: 'module_groups' | 'files';
  maxEntities: number;
}

export interface WorkspaceImportPreview {
  entitiesToAdd: number;
  relationshipsToAdd: number;
  evidenceToAdd: number;
  assumptionsToAdd: number;
  excludedContainmentEdges: number;
  excludedTypeOnlyEdges: number;
  excludedExternalNodes: number;
  truncatedByWorkspaceLimit: boolean;
  notes: string[];
}

// ---------------------------------------------------------------------------
// Phase 02.2 — Deep Static Symbol Intelligence, Call Graph & Symbol Impact
// ---------------------------------------------------------------------------

export interface SymbolAnalysisLimits {
  maxSymbolsPerFile: number;
  maxSymbolsPerScan: number;
  maxReferencesPerScan: number;
  maxCallSitesPerScan: number;
  maxSymbolGraphNodes: number;
  maxSymbolGraphEdges: number;
  maxResolutionDepth: number;
  maxReexportDepth: number;
  maxAnalysisDurationMs: number;
  maxVisibleGraphNodes: number;
  maxExcerptChars: number;
}

export const DEFAULT_SYMBOL_ANALYSIS_LIMITS: SymbolAnalysisLimits = {
  maxSymbolsPerFile: 160,
  maxSymbolsPerScan: 1500,
  maxReferencesPerScan: 3000,
  maxCallSitesPerScan: 2000,
  maxSymbolGraphNodes: 500,
  maxSymbolGraphEdges: 1200,
  maxResolutionDepth: 8,
  maxReexportDepth: 8,
  maxAnalysisDurationMs: 12_000,
  maxVisibleGraphNodes: 60,
  maxExcerptChars: 180,
};

export type SymbolKind =
  | 'function'
  | 'arrow_function'
  | 'function_expression'
  | 'class'
  | 'constructor'
  | 'method'
  | 'static_method'
  | 'object_method'
  | 'variable'
  | 'constant'
  | 'interface'
  | 'type_alias'
  | 'enum'
  | 'namespace'
  | 'imported_binding';

export type LexicalScopeKind = 'module' | 'function' | 'block' | 'class';

export type SymbolResolutionStatus =
  | 'resolved_local'
  | 'resolved_cross_file'
  | 'external_package'
  | 'node_builtin'
  | 'unresolved_module'
  | 'unresolved_symbol'
  | 'ambiguous_export'
  | 'dynamic_or_computed'
  | 'unresolved_receiver';

export type SymbolRelationshipType =
  | 'declares'
  | 'contains'
  | 'imports_symbol'
  | 'exports_symbol'
  | 're_exports_symbol'
  | 'references'
  | 'calls'
  | 'constructs'
  | 'extends'
  | 'implements'
  | 'uses_type';

export type SymbolRelationshipCategory =
  | 'structural'
  | 'declaration'
  | 'runtime_reference'
  | 'call'
  | 'type_system'
  | 'unresolved';

export type CallSiteKind =
  | 'direct_local'
  | 'imported'
  | 'aliased_import'
  | 'namespace_member'
  | 'static_method'
  | 'constructor'
  | 'instance_method'
  | 'this_method'
  | 'super_call'
  | 'dynamic_or_unknown';

export interface SymbolRecord {
  id: string;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  filePath: string;
  scopeId: string;
  scopeKind: LexicalScopeKind;
  parentSymbolId: string | null;
  isExported: boolean;
  isDefaultExport: boolean;
  exportNames: string[];
  isAnonymous: boolean;
  isAsync: boolean;
  isGenerator: boolean;
  isTypeOnly: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
  startOffset: number;
  declarationExcerpt: string;
  signatureSummary: string;
  githubPermalink: string;
  incomingCallsCount: number;
  outgoingCallsCount: number;
  incomingReferencesCount: number;
  outgoingReferencesCount: number;
  recursiveGroupId: string | null;
}

export interface SymbolReferenceRecord {
  id: string;
  sourceFilePath: string;
  sourceSymbolId: string | null;
  targetSymbolId: string | null;
  targetName: string;
  targetFilePath?: string;
  relationshipType: SymbolRelationshipType;
  category: SymbolRelationshipCategory;
  isTypeOnly: boolean;
  resolutionStatus: SymbolResolutionStatus;
  resolutionNote?: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
  githubPermalink: string;
}

export interface CallSiteRecord {
  id: string;
  sourceFilePath: string;
  callerSymbolId: string | null;
  calleeSymbolId: string | null;
  calleeName: string;
  calleeExpression: string;
  targetFilePath?: string;
  callKind: CallSiteKind;
  isOptional: boolean;
  isAwaited: boolean;
  isConditional: boolean;
  isConstructor: boolean;
  resolutionStatus: SymbolResolutionStatus;
  resolutionNote?: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
  githubPermalink: string;
}

export interface SymbolEdgeSiteEvidence {
  filePath: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
  githubPermalink: string;
  isAwaited?: boolean;
  isConditional?: boolean;
  isOptional?: boolean;
  callKind?: CallSiteKind;
}

export interface SymbolGraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  relationshipType: SymbolRelationshipType;
  category: SymbolRelationshipCategory;
  isTypeOnly: boolean;
  resolutionStatus: SymbolResolutionStatus;
  siteCount: number;
  sites: SymbolEdgeSiteEvidence[];
}

export interface SymbolRecursiveGroup {
  id: string;
  kind: 'self_recursion' | 'mutual_recursion';
  symbolIds: string[];
  qualifiedNames: string[];
  filePaths: string[];
}

export interface SymbolAnalysisCoverage {
  partial: boolean;
  durationMs: number;
  analyzedFileCount: number;
  totalSymbols: number;
  symbolsByKind: Partial<Record<SymbolKind, number>>;
  exportedSymbolsCount: number;
  totalReferences: number;
  resolvedReferencesCount: number;
  unresolvedReferencesCount: number;
  totalCallSites: number;
  resolvedCallSitesCount: number;
  unresolvedCallSitesCount: number;
  dynamicCallSitesCount: number;
  unresolvedModuleCount: number;
  unresolvedSymbolCount: number;
  ambiguousExportCount: number;
  symbolGraphNodesCount: number;
  symbolGraphEdgesCount: number;
  recursiveGroupsCount: number;
  omittedSymbolsCount: number;
  omittedReferencesCount: number;
  omittedCallSitesCount: number;
  omittedEdgesCount: number;
  limitHitReasons: string[];
  limitations: string[];
}

export interface SymbolAnalysisPayload {
  schemaVersion: 2;
  limits: SymbolAnalysisLimits;
  coverage: SymbolAnalysisCoverage;
  symbols: SymbolRecord[];
  references: SymbolReferenceRecord[];
  callSites: CallSiteRecord[];
  edges: SymbolGraphEdge[];
  recursiveGroups: SymbolRecursiveGroup[];
}

export type SymbolImpactFilter = 'calls_only' | 'references' | 'runtime' | 'type_only' | 'all';
export type SymbolImpactDirection = 'incoming' | 'outgoing' | 'both';

export interface SymbolImpactNodeEntry {
  symbolId: string;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  filePath: string;
  moduleGroup: string;
  depth: number;
  isExported: boolean;
  relationshipTypes: SymbolRelationshipType[];
  isCallPath: boolean;
  paths: string[][];
}

export interface SymbolImpactUnresolvedBoundary {
  id: string;
  filePath: string;
  startLine: number;
  expression: string;
  resolutionStatus: SymbolResolutionStatus;
  note: string;
  githubPermalink: string;
}

export interface SymbolImpactResult {
  targetSymbolId: string;
  targetName: string;
  targetQualifiedName: string;
  targetFilePath: string;
  maxDepth: number;
  filter: SymbolImpactFilter;
  direction: SymbolImpactDirection;
  directCallers: SymbolImpactNodeEntry[];
  indirectCallers: SymbolImpactNodeEntry[];
  referencingSymbols: SymbolImpactNodeEntry[];
  outgoingDependencies: SymbolImpactNodeEntry[];
  affectedFiles: string[];
  affectedModuleGroups: string[];
  exportedInterfacesToReview: SymbolImpactNodeEntry[];
  recursiveGroups: SymbolRecursiveGroup[];
  unresolvedBoundaries: SymbolImpactUnresolvedBoundary[];
  disclaimer: string;
}

