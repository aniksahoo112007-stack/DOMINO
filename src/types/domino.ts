export type EntityType =
  | 'service'
  | 'database'
  | 'application'
  | 'api'
  | 'person_role'
  | 'department'
  | 'resource'
  | 'business_process'
  | 'infrastructure'
  | 'external_provider'
  | 'policy'
  | 'custom';

export type RelationshipType =
  | 'depends_on'
  | 'provides_service_to'
  | 'authenticates_through'
  | 'communicates_with'
  | 'supplies_data_to'
  | 'consumes_resources_from'
  | 'governs'
  | 'blocks'
  | 'triggers'
  | 'custom';

export type PropagationDirection =
  | 'source_to_target'
  | 'target_to_source'
  | 'bidirectional';

export type CriticalityLevel = 'low' | 'medium' | 'high' | 'critical';

export type InformationOrigin =
  | 'user_fact'
  | 'imported_evidence'
  | 'deterministic_graph'
  | 'ai_inference'
  | 'user_assumption'
  | 'unknown';

export type WorkspaceDomain =
  | 'software_infrastructure'
  | 'business_operations'
  | 'supply_chain'
  | 'education'
  | 'project_management'
  | 'general_organization';

export type WorkspaceStorageKind = 'firestore' | 'demo_sandbox';

export interface EntityNode {
  id: string;
  name: string;
  type: EntityType;
  customTypeLabel?: string;
  description: string;
  criticality: CriticalityLevel;
  status: 'active' | 'degraded' | 'disabled' | 'proposed';
  owner?: string;
  tags: string[];
  origin: InformationOrigin;
  position: { x: number; y: number };
  metadata?: Record<string, string>;
  updatedAt: string;
}

export interface RelationshipEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  customTypeLabel?: string;
  propagationDirection?: PropagationDirection;
  strength: number; // 0.1 to 1.0
  criticality: CriticalityLevel;
  condition?: string;
  evidenceIds: string[];
  origin: InformationOrigin;
  description?: string;
  updatedAt: string;
}

export interface EvidenceRecord {
  id: string;
  title: string;
  summary: string;
  sourceReference: string;
  origin: InformationOrigin;
  confidence: 'verified' | 'partial' | 'unverified';
  linkedEntityIds: string[];
  linkedRelationshipIds: string[];
  createdAt: string;
}

export interface AssumptionRecord {
  id: string;
  statement: string;
  rationale: string;
  origin: InformationOrigin;
  verified: boolean;
  linkedEntityIds: string[];
  createdAt: string;
}

export interface ConstraintRecord {
  id: string;
  title: string;
  description: string;
  severity: CriticalityLevel;
  origin: InformationOrigin;
  linkedEntityIds: string[];
  createdAt: string;
}

export type ScenarioOperationType =
  | 'remove_dependency'
  | 'disable_service'
  | 'replace_provider'
  | 'change_resource_availability'
  | 'modify_constraint'
  | 'introduce_component'
  | 'change_relationship_criticality';

export interface ScenarioOperation {
  id: string;
  type: ScenarioOperationType;
  label: string;
  targetEntityId?: string;
  targetRelationshipId?: string;
  replacementName?: string;
  newCriticality?: CriticalityLevel;
  availabilityFactor?: number; // 0 to 1
  constraintText?: string;
  newEntity?: Omit<EntityNode, 'updatedAt'>;
  newRelationships?: Omit<RelationshipEdge, 'updatedAt'>[];
}

export interface Scenario {
  id: string;
  name: string;
  description: string;
  decisionPrompt: string;
  baseGraphVersion: number;
  operations: ScenarioOperation[];
  createdAt: string;
  updatedAt: string;
  origin: InformationOrigin;
}

export interface PropagationPathStep {
  fromEntityId: string;
  toEntityId: string;
  relationshipId: string;
  relationshipType: RelationshipType;
  criticality: CriticalityLevel;
  strength: number;
  evidenceIds: string[];
  condition?: string;
}

export interface DependencyPath {
  id: string;
  targetEntityId: string;
  entityIds: string[];
  steps: PropagationPathStep[];
  depth: number;
  pathWeight: number;
  evidenceIds: string[];
}

export interface AffectedEntityResult {
  entityId: string;
  entityName: string;
  entityType: EntityType;
  impactKind: 'changed' | 'direct' | 'indirect';
  minDepth: number;
  paths: DependencyPath[];
  severityScore: number; // 0-100 structural heuristic
  evidenceQualityScore: number; // 0-100 evidence coverage
  uncertaintyScore: number; // 0-100 uncertainty indicator
  criticality: CriticalityLevel;
  origin: 'deterministic_graph';
  explanation: string;
  evidenceIds: string[];
  constraintIds: string[];
  assumptionIds: string[];
}

export interface MissingInfoItem {
  id: string;
  entityId?: string;
  relationshipId?: string;
  category: 'missing_evidence' | 'unverified_assumption' | 'cycle_ambiguity' | 'missing_owner' | 'isolated_component';
  message: string;
  impactOnAnalysis: string;
  origin: 'unknown';
}

export interface MitigationOption {
  id: string;
  title: string;
  description: string;
  targetEntityIds: string[];
  estimatedRiskReduction: 'low' | 'moderate' | 'high';
  origin: InformationOrigin;
  rationale: string;
}

export interface CriticalDependencyMetric {
  entityId: string;
  entityName: string;
  dependentCount: number;
  criticality: CriticalityLevel;
  isSinglePointOfFailure: boolean;
  structuralScore: number;
}

export interface HeuristicRiskSummary {
  overallSeverityScore: number; // 0-100 structural heuristic
  evidenceQualityScore: number; // 0-100
  uncertaintyScore: number; // 0-100
  methodology: string;
  inputsUsed: {
    changedCount: number;
    directImpactCount: number;
    indirectImpactCount: number;
    cycleCount: number;
    missingInfoCount: number;
    maxDepthReached: number;
  };
}

export interface DeterministicAnalysisResult {
  runId: string;
  decisionTitle: string;
  traversalMode: 'bfs' | 'dfs';
  maxDepthConfigured: number;
  maxDepthReached: number;
  changedEntityIds: string[];
  directlyAffected: AffectedEntityResult[];
  indirectlyAffected: AffectedEntityResult[];
  allAffectedMap: Record<string, AffectedEntityResult>;
  dependencyPaths: DependencyPath[];
  cycles: string[][];
  criticalDependencies: CriticalDependencyMetric[];
  triggeredConstraints: ConstraintRecord[];
  missingInformation: MissingInfoItem[];
  mitigationOptions: MitigationOption[];
  riskSummary: HeuristicRiskSummary;
  aborted: boolean;
  stepLimitReached: boolean;
  executionDurationMs: number;
  graphSize: { entities: number; relationships: number };
  executedAt: string;
  origin: 'deterministic_graph';
}

export interface ScenarioComparisonResult {
  baselineScenarioName: string;
  proposedScenarioName: string;
  baselineAnalysis: DeterministicAnalysisResult;
  proposedAnalysis: DeterministicAnalysisResult;
  newlyAffectedEntityIds: string[];
  resolvedEntityIds: string[];
  persistingEntityIds: string[];
  severityDelta: number;
  evidenceQualityDelta: number;
  uncertaintyDelta: number;
  addedDependencies: string[];
  removedDependencies: string[];
  modifiedCriticalities: Array<{ relationshipId: string; from: CriticalityLevel; to: CriticalityLevel }>;
  mitigationEffectivenessNote: string;
  origin: 'deterministic_graph';
}

export interface SimulationInterpretationData {
  executiveSummary: string;
  severityDeltaExplanation: string;
  entityConsequences: Array<{
    entityName: string;
    changeCategory: 'shielded' | 'newly_exposed' | 'persisting';
    impactSummary: string;
    dependencyBasis: string;
    evidenceStatus?: 'grounded' | 'assumption_based' | 'hypothesis';
  }>;
  remainingRisks: string[];
  mitigationRecommendations: Array<{
    title: string;
    action: string;
    targetEntityNames: string[];
    expectedEffect: string;
    securityReviewRequired?: boolean;
    securityNote?: string;
  }>;
  missingInformation: string[];
  assumptions: string[];
  uncertaintyAndLimitations: string;
}

export interface SemanticValidationSummary {
  passed: boolean;
  warnings: string[];
  securityNotices: string[];
  correctionApplied: boolean;
  checkedEntityReferences: number;
  checkedMitigations: number;
}

export type AiWorkflowPurpose =
  | 'basic_connectivity'
  | 'structured_json_probe'
  | 'interpret_simulation'
  | 'explain'
  | 'extract'
  | 'mitigate'
  | 'translate_decision'
  | 'architecture_extraction';

export type CapabilityStatus =
  | 'not_yet_verified'
  | 'operational'
  | 'purpose_failed'
  | 'rate_limited'
  | 'temporarily_unavailable'
  | 'circuit_open'
  | 'unconfigured';

export type ProviderOverallStatus =
  | 'operational'
  | 'configured_untested'
  | 'unconfigured'
  | 'degraded'
  | 'purpose_failed'
  | 'rate_limited'
  | 'temporarily_unavailable'
  | 'circuit_open';

export interface SafeSchemaDiagnosticMetadata {
  expectedFields?: string[];
  returnedFields?: string[];
  missingFields?: string[];
  validationPath?: string;
  finishReason?: string;
  truncated?: boolean;
}

export interface CapabilityHealthRecord {
  status: CapabilityStatus;
  verified: boolean;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastLatencyMs: number | null;
  configuredTimeoutMs: number | null;
  lastActualDurationMs: number | null;
  lastErrorCode: string | null;
  lastError: string | null;
  validationPath: string | null;
  schemaDiagnostics?: SafeSchemaDiagnosticMetadata | null;
}

export interface ProviderCapabilitiesHealth {
  basicConnectivity: CapabilityHealthRecord;
  structuredJson: CapabilityHealthRecord;
  simulationInterpretation: CapabilityHealthRecord;
}

export interface ProviderAttemptDiagnostic {
  providerId: string;
  providerName: string;
  model: string;
  resolvedModel?: string;
  purpose?: AiWorkflowPurpose;
  httpStatus?: number;
  errorCode: string;
  safeMessage: string;
  requestId?: string;
  configuredTimeoutMs?: number;
  durationMs: number;
  finishReason?: string;
  validationPath?: string;
  schemaDiagnostics?: SafeSchemaDiagnosticMetadata;
  timestamp: string;
  outcome: 'succeeded' | 'failed' | 'skipped';
  attemptKind?: 'initial' | 'retry' | 'fallback' | 'schema_correction' | 'semantic_correction';
}

export interface ProviderVerificationStages {
  credentialsConfigured: boolean;
  transportReachable?: boolean;
  basicInferenceVerified: boolean;
  structuredOutputVerified: boolean;
  simulationInterpretationVerified: boolean;
}

export interface AiAnalysisArtifact {
  id: string;
  requestId: string;
  task: 'explain' | 'extract' | 'mitigate' | 'translate_decision' | 'interpret_simulation';
  provider: string;
  providerId?: string;
  model: string;
  resolvedModel?: string;
  summary: string;
  plausibleConsequences?: Array<{
    title: string;
    detail: string;
    uncertaintyNote: string;
    affectedEntityNames: string[];
  }>;
  missingAssumptions?: string[];
  deterministicMissingInformation?: string[];
  deterministicAssumptions?: string[];
  mitigations?: MitigationOption[];
  proposedEntities?: Array<{
    name: string;
    type: EntityType;
    criticality: CriticalityLevel;
    description: string;
  }>;
  proposedRelationships?: Array<{
    sourceName: string;
    targetName: string;
    type: RelationshipType;
    criticality: CriticalityLevel;
    rationale: string;
  }>;
  proposedOperations?: Array<{
    type: ScenarioOperationType;
    label: string;
    targetEntityName?: string;
    replacementName?: string;
    rationale: string;
  }>;
  simulationInterpretation?: SimulationInterpretationData;
  semanticValidation?: SemanticValidationSummary;
  attempts?: ProviderAttemptDiagnostic[];
  tokenUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  latencyMs: number;
  totalWorkflowDurationMs?: number;
  retryCount?: number;
  fallbackAttempts: number;
  createdAt: string;
  origin: 'ai_inference';
}

export interface AnalysisRunRecord {
  id: string;
  workspaceId: string;
  scenarioId?: string;
  scenarioName: string;
  graphVersion: number;
  status: 'completed' | 'degraded_no_ai' | 'failed' | 'cancelled';
  deterministicResult: DeterministicAnalysisResult;
  aiArtifact?: AiAnalysisArtifact;
  aiError?: string;
  createdAt: string;
}

export interface AuditEventRecord {
  id: string;
  action: string;
  actor: string;
  targetType: 'workspace' | 'entity' | 'relationship' | 'scenario' | 'analysis' | 'ai_review' | 'settings';
  targetLabel: string;
  timestamp: string;
}

export interface WorkspaceDocument {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  domain: WorkspaceDomain;
  isDemo: boolean;
  storageKind: WorkspaceStorageKind;
  archived: boolean;
  graphVersion: number;
  entities: EntityNode[];
  relationships: RelationshipEdge[];
  evidence: EvidenceRecord[];
  assumptions: AssumptionRecord[];
  constraints: ConstraintRecord[];
  scenarios: Scenario[];
  analysisRuns: AnalysisRunRecord[];
  auditEvents: AuditEventRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ProviderHealthEntry {
  id: string;
  name: string;
  configured: boolean;
  operational: boolean;
  status: ProviderOverallStatus;
  model: string;
  resolvedModel: string | null;
  priority: number;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastValidationPath: string | null;
  lastSchemaDiagnostics: SafeSchemaDiagnosticMetadata | null;
  lastHttpStatus: number | null;
  lastRequestId: string | null;
  lastLatencyMs: number | null;
  lastConfiguredTimeoutMs: number | null;
  lastActualDurationMs: number | null;
  lastTotalWorkflowDurationMs: number | null;
  circuitBreakerState: 'closed' | 'open_transport' | 'degraded_purpose';
  circuitOpenUntil: string | null;
  consecutiveFailures: number;
  consecutiveTransportFailures: number;
  consecutivePurposeFailures: number;
  isLocalAdapter: boolean;
  verification: ProviderVerificationStages;
  capabilities: ProviderCapabilitiesHealth;
  recentAttempts: ProviderAttemptDiagnostic[];
}

export interface RequestTraceEntry {
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  timestamp: string;
  provider?: string;
  outcome?: string;
  fallbackAttempts?: number;
  validationFailed?: boolean;
}

export interface DiagnosticsSnapshot {
  serverHealthy: boolean;
  uptimeSeconds: number;
  startedAt: string;
  nodeVersion: string;
  memoryRssMb: number;
  totalRequests: number;
  failedRequests: number;
  averageLatencyMs: number | null;
  lastAnalysisDurationMs: number | null;
  lastGraphSize: { entities: number; relationships: number } | null;
  providers: ProviderHealthEntry[];
  recentTraces: RequestTraceEntry[];
  providerOrder: string[];
}

export type ThemeMode = 'light' | 'dark' | 'system';

export type NavDestination =
  | 'overview'
  | 'workspaces'
  | 'repositories'
  | 'graph'
  | 'simulation'
  | 'knowledge'
  | 'intelligence'
  | 'history'
  | 'diagnostics'
  | 'settings';
