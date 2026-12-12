import type {
  AiAnalysisArtifact,
  AssumptionRecord,
  ConstraintRecord,
  DeterministicAnalysisResult,
  DiagnosticsSnapshot,
  EntityNode,
  EvidenceRecord,
  ProviderAttemptDiagnostic,
  ProviderHealthEntry,
  RelationshipEdge,
  Scenario,
  ScenarioComparisonResult,
} from '../types/domino';

export class ApiClientError extends Error {
  status: number;
  requestId?: string;
  errorCode?: string;
  cancelled?: boolean;
  degradedMode?: boolean;
  attempts?: ProviderAttemptDiagnostic[];

  constructor(
    message: string,
    status: number,
    meta?: {
      requestId?: string;
      errorCode?: string;
      cancelled?: boolean;
      degradedMode?: boolean;
      attempts?: ProviderAttemptDiagnostic[];
    }
  ) {
    super(message);
    this.status = status;
    this.requestId = meta?.requestId;
    this.errorCode = meta?.errorCode;
    this.cancelled = meta?.cancelled;
    this.degradedMode = meta?.degradedMode;
    this.attempts = meta?.attempts;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiClientError(data.error || `Request failed with HTTP ${res.status}`, res.status, {
      requestId: data.requestId,
      errorCode: data.errorCode,
      cancelled: data.cancelled,
      degradedMode: data.degradedMode,
      attempts: data.attempts,
    });
  }
  return data as T;
}

export const apiClient = {
  async getDiagnostics(): Promise<DiagnosticsSnapshot> {
    return fetchJson<DiagnosticsSnapshot>('/api/diagnostics');
  },

  async getProviderStatus(): Promise<{ providers: ProviderHealthEntry[]; order: string[] }> {
    return fetchJson('/api/providers/status');
  },

  async updateProviderOrder(order: string[]): Promise<{ providers: ProviderHealthEntry[]; order: string[] }> {
    return fetchJson('/api/providers/order', {
      method: 'POST',
      body: JSON.stringify({ order }),
    });
  },

  async testProvider(
    providerId: string,
    scope: 'basic' | 'structured' | 'full_simulation' | 'standard' = 'standard'
  ): Promise<{ provider: ProviderHealthEntry; scope?: string; requestId?: string }> {
    return fetchJson('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify({ providerId, scope }),
    });
  },

  async runDeterministicAnalysis(
    payload: {
      decisionTitle: string;
      changedEntityIds: string[];
      traversalMode: 'bfs' | 'dfs';
      maxDepth: number;
      entities: EntityNode[];
      relationships: RelationshipEdge[];
      evidence: EvidenceRecord[];
      assumptions: AssumptionRecord[];
      constraints: ConstraintRecord[];
    },
    signal?: AbortSignal
  ): Promise<{ result: DeterministicAnalysisResult; requestId: string }> {
    return fetchJson('/api/analysis/deterministic', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  async compareScenarios(payload: {
    entities: EntityNode[];
    relationships: RelationshipEdge[];
    evidence: EvidenceRecord[];
    assumptions: AssumptionRecord[];
    constraints: ConstraintRecord[];
    scenarioA: Scenario;
    scenarioB: Scenario;
    traversalMode?: 'bfs' | 'dfs';
    maxDepth?: number;
  }): Promise<{ comparison: ScenarioComparisonResult; requestId: string }> {
    return fetchJson('/api/simulation/compare', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async interpretSimulation(
    payload: {
      workspaceName: string;
      graphVersion: number;
      preferredProviderId?: string;
      baselineScenario: Scenario;
      proposedScenario: Scenario;
      comparison: ScenarioComparisonResult;
      entities: EntityNode[];
      relationships?: RelationshipEdge[];
      evidence?: EvidenceRecord[];
      constraints: ConstraintRecord[];
      assumptions: AssumptionRecord[];
    },
    signal?: AbortSignal
  ): Promise<{ artifact: AiAnalysisArtifact; requestId: string }> {
    return fetchJson('/api/ai/interpret-simulation', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  async explainWithAi(
    payload: {
      decisionPrompt: string;
      preferredProviderId?: string;
      deterministicResult: DeterministicAnalysisResult;
      entities: EntityNode[];
    },
    signal?: AbortSignal
  ): Promise<{ artifact: AiAnalysisArtifact; requestId: string }> {
    return fetchJson('/api/ai/explain', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  async extractFromDescription(payload: {
    description: string;
    domain: string;
    preferredProviderId?: string;
  }): Promise<{ artifact: AiAnalysisArtifact; requestId: string }> {
    return fetchJson('/api/ai/extract', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async proposeMitigations(payload: {
    decisionPrompt: string;
    preferredProviderId?: string;
    deterministicResult: DeterministicAnalysisResult;
  }): Promise<{ artifact: AiAnalysisArtifact; requestId: string }> {
    return fetchJson('/api/ai/mitigate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async translateDecision(payload: {
    decisionPrompt: string;
    preferredProviderId?: string;
    entities: Array<{ id: string; name: string; type: string }>;
  }): Promise<{ artifact: AiAnalysisArtifact; requestId: string }> {
    return fetchJson('/api/ai/translate-decision', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async inspectRepository(
    repositoryUrl: string,
    signal?: AbortSignal
  ): Promise<{
    metadata: import('../types/repository').RepositoryMetadata;
    branches: import('../types/repository').RepositoryBranchInfo[];
    branchesTruncated: boolean;
    rateLimit: import('../types/repository').GitHubRateLimitInfo;
    defaultLimits: import('../types/repository').RepositoryScanLimits;
    requestId: string;
  }> {
    return fetchJson('/api/repositories/inspect', {
      method: 'POST',
      body: JSON.stringify({ repositoryUrl }),
      signal,
    });
  },

  async startRepositoryScan(
    payload: {
      repositoryUrl: string;
      branch?: string;
      ownerId?: string | null;
      limits?: Partial<import('../types/repository').RepositoryScanLimits>;
    },
    signal?: AbortSignal
  ): Promise<{
    job: import('../types/repository').RepositoryScanProgress;
    deduplicated: boolean;
    ephemeralNotice: string;
    requestId: string;
  }> {
    return fetchJson('/api/repositories/scans', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  async getRepositoryScan(
    jobId: string,
    signal?: AbortSignal
  ): Promise<{
    job: import('../types/repository').RepositoryScanProgress;
    snapshot: import('../types/repository').RepositoryAnalysisSnapshot | null;
    requestId: string;
  }> {
    return fetchJson(`/api/repositories/scans/${encodeURIComponent(jobId)}`, { signal });
  },

  async cancelRepositoryScan(
    jobId: string
  ): Promise<{ job: import('../types/repository').RepositoryScanProgress; requestId: string }> {
    return fetchJson(`/api/repositories/scans/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  },

  async previewRepositoryFile(
    payload: {
      repositoryUrl: string;
      commitSha: string;
      filePath: string;
      blobSha?: string;
    },
    signal?: AbortSignal
  ): Promise<{
    path: string;
    commitSha: string;
    content: string;
    truncated: boolean;
    byteLength: number;
    requestId: string;
  }> {
    return fetchJson('/api/repositories/file-preview', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },
};
