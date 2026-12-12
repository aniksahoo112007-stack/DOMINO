import { z } from 'zod';
import type {
  AiWorkflowPurpose,
  CapabilityHealthRecord,
  ProviderAttemptDiagnostic,
  ProviderCapabilitiesHealth,
  ProviderHealthEntry,
  ProviderOverallStatus,
  ProviderVerificationStages,
  SafeSchemaDiagnosticMetadata,
} from '../../types/domino';
import type { JsonSchemaObject } from './contracts';

export type AiTaskKind =
  | 'explain'
  | 'extract'
  | 'mitigate'
  | 'translate_decision'
  | 'interpret_simulation'
  | 'architecture_extraction';

export type ProviderErrorKind =
  | 'unconfigured'
  | 'auth_invalid'
  | 'invalid_model'
  | 'malformed_request'
  | 'rate_limited'
  | 'provider_timeout'
  | 'workflow_deadline'
  | 'provider_unavailable'
  | 'malformed_response'
  | 'output_truncated'
  | 'schema_invalid'
  | 'semantic_invalid'
  | 'security_rejected'
  | 'user_cancelled'
  | 'circuit_open'
  | 'unknown';

export interface ClassifiedProviderError {
  kind: ProviderErrorKind;
  errorCode: string;
  retryable: boolean;
  fallbackEligible: boolean;
  isTransportFailure?: boolean;
  statusCode?: number;
  retryAfterMs?: number;
  validationPath?: string;
  schemaDiagnostics?: SafeSchemaDiagnosticMetadata;
  message: string;
}

export interface ProviderGenerationRequest {
  systemInstruction: string;
  userPrompt: string;
  jsonSchemaDescription?: string;
  jsonSchema?: JsonSchemaObject;
  schemaName?: string;
  responseMode?: 'json' | 'text';
  maxTokens?: number;
  thinkingLevel?: 'LOW' | 'MEDIUM';
  purpose?: AiWorkflowPurpose;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ProviderGenerationResponse {
  text: string;
  model: string;
  resolvedModel?: string;
  finishReason?: string;
  tokenUsage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  latencyMs: number;
}

export interface AiProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly isLocalAdapter: boolean;
  isConfigured(): boolean;
  getModelName(): string;
  generateStructuredJson(req: ProviderGenerationRequest): Promise<ProviderGenerationResponse>;
}

export interface ProviderRuntimeRecord {
  adapter: AiProviderAdapter;
  operational: boolean;
  resolvedModel: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastErrorKind: ProviderErrorKind | null;
  lastValidationPath: string | null;
  lastSchemaDiagnostics: SafeSchemaDiagnosticMetadata | null;
  lastHttpStatus: number | null;
  lastRequestId: string | null;
  lastLatencyMs: number | null;
  lastConfiguredTimeoutMs: number | null;
  lastActualDurationMs: number | null;
  lastTotalWorkflowDurationMs: number | null;
  consecutiveFailures: number;
  consecutiveTransportFailures: number;
  consecutivePurposeFailures: number;
  circuitOpenUntilMs: number | null;
  verification: ProviderVerificationStages;
  capabilities: ProviderCapabilitiesHealth;
  recentAttempts: ProviderAttemptDiagnostic[];
}

export function createInitialCapabilityRecord(configured: boolean): CapabilityHealthRecord {
  return {
    status: configured ? 'not_yet_verified' : 'unconfigured',
    verified: false,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastLatencyMs: null,
    configuredTimeoutMs: null,
    lastActualDurationMs: null,
    lastErrorCode: null,
    lastError: null,
    validationPath: null,
    schemaDiagnostics: null,
  };
}

export function extractSafeErrorString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value instanceof Error) return value.message.trim();
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    if (obj.error && typeof obj.error === 'object') {
      const nested = extractSafeErrorString(obj.error);
      if (nested) return nested;
    }
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      const parts = obj.errors
        .slice(0, 3)
        .map((entry) => {
          if (typeof entry === 'string') return entry;
          if (entry && typeof entry === 'object') {
            const e = entry as { code?: unknown; message?: unknown };
            const codePrefix = e.code !== undefined ? `[${String(e.code)}] ` : '';
            const msg = typeof e.message === 'string' ? e.message : '';
            return `${codePrefix}${msg}`.trim();
          }
          return '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join('; ');
    }
    try {
      const serialized = JSON.stringify(value);
      if (serialized && serialized !== '{}' && serialized !== '[]') {
        return serialized.slice(0, 260);
      }
    } catch {
      // Fallback below
    }
  }
  return 'Unexpected provider error.';
}

export function createTypedProviderError(
  message: string,
  meta: {
    kind?: ProviderErrorKind;
    status?: number;
    errorCode?: string;
    retryAfterMs?: number;
    validationPath?: string;
    schemaDiagnostics?: SafeSchemaDiagnosticMetadata;
  }
): Error {
  const err = new Error(message);
  Object.assign(err, meta);
  return err;
}

export function classifyProviderError(
  err: unknown,
  context?: { userCancelled?: boolean; attemptTimedOut?: boolean; workflowDeadlineExceeded?: boolean }
): ClassifiedProviderError {
  if (context?.userCancelled) {
    return {
      kind: 'user_cancelled',
      errorCode: 'USER_CANCELLED',
      retryable: false,
      fallbackEligible: false,
      isTransportFailure: false,
      message: 'Request was cancelled by the user.',
    };
  }

  if (context?.workflowDeadlineExceeded) {
    return {
      kind: 'workflow_deadline',
      errorCode: 'WORKFLOW_DEADLINE_EXCEEDED',
      retryable: false,
      fallbackEligible: false,
      isTransportFailure: false,
      message: 'Overall AI workflow time budget was exceeded.',
    };
  }

  if (context?.attemptTimedOut) {
    return {
      kind: 'provider_timeout',
      errorCode: 'PROVIDER_TIMEOUT',
      retryable: false,
      fallbackEligible: true,
      isTransportFailure: true,
      statusCode: 504,
      message: 'Provider attempt timed out before returning a response.',
    };
  }

  if (err && typeof err === 'object') {
    const anyErr = err as {
      name?: string;
      kind?: ProviderErrorKind;
      errorCode?: string;
      status?: number;
      statusCode?: number;
      message?: unknown;
      retryAfterMs?: number;
      validationPath?: string;
      schemaDiagnostics?: SafeSchemaDiagnosticMetadata;
      code?: string;
    };

    const msg = extractSafeErrorString(anyErr.message ?? err);
    const lower = msg.toLowerCase();
    const status = anyErr.status ?? anyErr.statusCode;

    if (anyErr.kind === 'user_cancelled') {
      return {
        kind: 'user_cancelled',
        errorCode: anyErr.errorCode ?? 'USER_CANCELLED',
        retryable: false,
        fallbackEligible: false,
        isTransportFailure: false,
        message: msg || 'Request was cancelled by the user.',
      };
    }

    if (anyErr.kind === 'provider_timeout') {
      return {
        kind: 'provider_timeout',
        errorCode: anyErr.errorCode ?? 'PROVIDER_TIMEOUT',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: true,
        statusCode: status ?? 504,
        message: msg || 'Provider request timed out.',
      };
    }

    if (anyErr.kind === 'workflow_deadline') {
      return {
        kind: 'workflow_deadline',
        errorCode: anyErr.errorCode ?? 'WORKFLOW_DEADLINE_EXCEEDED',
        retryable: false,
        fallbackEligible: false,
        isTransportFailure: false,
        message: msg || 'Overall AI workflow deadline exceeded.',
      };
    }

    if (anyErr.kind === 'invalid_model') {
      return {
        kind: 'invalid_model',
        errorCode: anyErr.errorCode ?? 'INVALID_MODEL',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status ?? 400,
        message: msg,
      };
    }

    if (anyErr.kind === 'output_truncated') {
      return {
        kind: 'output_truncated',
        errorCode: anyErr.errorCode ?? 'OUTPUT_TRUNCATED',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status,
        validationPath: anyErr.validationPath,
        schemaDiagnostics: anyErr.schemaDiagnostics,
        message: msg,
      };
    }

    if (anyErr.kind === 'malformed_response') {
      return {
        kind: 'malformed_response',
        errorCode: anyErr.errorCode ?? 'MALFORMED_RESPONSE',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status,
        schemaDiagnostics: anyErr.schemaDiagnostics,
        message: msg,
      };
    }

    if (anyErr.kind === 'schema_invalid') {
      return {
        kind: 'schema_invalid',
        errorCode: anyErr.errorCode ?? 'SCHEMA_VALIDATION_FAILED',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        validationPath: anyErr.validationPath,
        schemaDiagnostics: anyErr.schemaDiagnostics,
        message: msg,
      };
    }

    if (anyErr.kind === 'semantic_invalid') {
      return {
        kind: 'semantic_invalid',
        errorCode: anyErr.errorCode ?? 'SEMANTIC_VALIDATION_FAILED',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        validationPath: anyErr.validationPath,
        message: msg,
      };
    }

    if (anyErr.kind === 'security_rejected') {
      return {
        kind: 'security_rejected',
        errorCode: anyErr.errorCode ?? 'UNSAFE_SECURITY_ADVICE',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        validationPath: anyErr.validationPath,
        message: msg,
      };
    }

    if (
      status === 504 ||
      anyErr.name === 'TimeoutError' ||
      lower.includes('timed out') ||
      lower.includes('timeout') ||
      msg.includes('DEADLINE_EXCEEDED') ||
      lower.includes('deadline expired')
    ) {
      return {
        kind: 'provider_timeout',
        errorCode: status === 504 ? 'HTTP_504_TIMEOUT' : 'PROVIDER_TIMEOUT',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: true,
        statusCode: 504,
        message: msg || 'Provider request timed out.',
      };
    }

    if (anyErr.name === 'AbortError' || lower.includes('aborted') || lower.includes('cancelled')) {
      // If the user signal did NOT fire, treat an internal SDK abort as a provider timeout/transport abort
      return {
        kind: 'provider_timeout',
        errorCode: 'PROVIDER_ABORTED',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: true,
        statusCode: 504,
        message: 'Provider transport aborted or timed out before completing.',
      };
    }

    if (
      status === 401 ||
      status === 403 ||
      msg.includes('API_KEY_INVALID') ||
      msg.includes('PERMISSION_DENIED') ||
      lower.includes('unauthorized') ||
      lower.includes('invalid api key')
    ) {
      return {
        kind: 'auth_invalid',
        errorCode: anyErr.errorCode ?? 'AUTH_INVALID',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status ?? 401,
        message: msg || 'Provider credentials are invalid or unauthorized.',
      };
    }

    if (
      status === 404 ||
      msg.includes('NOT_FOUND') ||
      lower.includes('model not found') ||
      lower.includes('does not exist') ||
      lower.includes('not a valid model')
    ) {
      return {
        kind: 'invalid_model',
        errorCode: anyErr.errorCode ?? 'INVALID_MODEL',
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status ?? 404,
        message: msg || 'Configured model is unavailable or unsupported by this provider.',
      };
    }

    if (status === 400 || status === 422) {
      return {
        kind: 'malformed_request',
        errorCode: anyErr.errorCode ?? `HTTP_${status}`,
        retryable: false,
        fallbackEligible: true,
        isTransportFailure: false,
        statusCode: status,
        message: msg || `Provider rejected the request payload (HTTP ${status}).`,
      };
    }

    if (
      status === 429 ||
      msg.includes('RESOURCE_EXHAUSTED') ||
      lower.includes('rate limit') ||
      lower.includes('quota')
    ) {
      return {
        kind: 'rate_limited',
        errorCode: anyErr.errorCode ?? 'RATE_LIMITED',
        retryable: true,
        fallbackEligible: true,
        isTransportFailure: true,
        statusCode: 429,
        retryAfterMs: anyErr.retryAfterMs,
        message: msg || 'Provider rate limit or quota exceeded (HTTP 429).',
      };
    }

    if (
      (status !== undefined && status >= 500) ||
      msg.includes('ECONNREFUSED') ||
      msg.includes('ETIMEDOUT') ||
      lower.includes('fetch failed') ||
      msg.includes('UNAVAILABLE') ||
      lower.includes('overloaded')
    ) {
      return {
        kind: 'provider_unavailable',
        errorCode: anyErr.errorCode ?? (status ? `HTTP_${status}` : 'PROVIDER_UNAVAILABLE'),
        retryable: true,
        fallbackEligible: true,
        isTransportFailure: true,
        statusCode: status ?? 503,
        message: msg || 'Provider upstream temporarily unavailable.',
      };
    }

    return {
      kind: 'unknown',
      errorCode: anyErr.errorCode ?? (status ? `HTTP_${status}` : 'PROVIDER_ERROR'),
      retryable: false,
      fallbackEligible: true,
      statusCode: status,
      message: msg.slice(0, 260),
    };
  }

  return {
    kind: 'unknown',
    errorCode: 'PROVIDER_ERROR',
    retryable: false,
    fallbackEligible: true,
    message: extractSafeErrorString(err).slice(0, 260),
  };
}

export function parseRetryAfterMs(headerVal: string | null | undefined): number | undefined {
  if (!headerVal) return undefined;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? Math.min(30_000, diff) : undefined;
  }
  return undefined;
}

export const EntityTypeSchema = z.enum([
  'service',
  'database',
  'application',
  'api',
  'person_role',
  'department',
  'resource',
  'business_process',
  'infrastructure',
  'external_provider',
  'policy',
  'custom',
]);

export const RelationshipTypeSchema = z.enum([
  'depends_on',
  'provides_service_to',
  'authenticates_through',
  'communicates_with',
  'supplies_data_to',
  'consumes_resources_from',
  'governs',
  'blocks',
  'triggers',
  'custom',
]);

export const CriticalitySchema = z.enum(['low', 'medium', 'high', 'critical']);

export const ExplainResponseSchema = z.object({
  summary: z.string().min(10).max(2000),
  plausibleConsequences: z
    .array(
      z.object({
        title: z.string().min(3).max(160),
        detail: z.string().min(5).max(800),
        uncertaintyNote: z.string().min(5).max(400),
        affectedEntityNames: z.array(z.string().max(120)).max(12),
      })
    )
    .max(8),
  missingAssumptions: z.array(z.string().min(4).max(300)).max(8),
});

export const SimulationInterpretationSchema = z.object({
  executiveSummary: z.string().min(15).max(2400),
  severityDeltaExplanation: z.string().min(10).max(1800),
  entityConsequences: z
    .array(
      z.object({
        entityName: z.string().min(1).max(160),
        changeCategory: z.enum(['shielded', 'newly_exposed', 'persisting']),
        impactSummary: z.string().min(5).max(700),
        dependencyBasis: z.string().min(3).max(500),
        evidenceStatus: z.enum(['grounded', 'assumption_based', 'hypothesis']).optional(),
      })
    )
    .max(20),
  remainingRisks: z.array(z.string().min(4).max(450)).max(16),
  mitigationRecommendations: z
    .array(
      z.object({
        title: z.string().min(3).max(160),
        action: z.string().min(5).max(700),
        targetEntityNames: z.array(z.string().max(120)).max(12),
        expectedEffect: z.string().min(5).max(450),
        securityReviewRequired: z.boolean().optional(),
        securityNote: z.string().max(400).optional(),
      })
    )
    .max(10),
  missingInformation: z.array(z.string().min(4).max(450)).max(20),
  assumptions: z.array(z.string().min(4).max(450)).max(16),
  uncertaintyAndLimitations: z.string().min(10).max(1400),
});

export const ExtractResponseSchema = z.object({
  summary: z.string().min(5).max(1200),
  proposedEntities: z
    .array(
      z.object({
        name: z.string().min(2).max(120),
        type: EntityTypeSchema,
        criticality: CriticalitySchema,
        description: z.string().min(4).max(500),
      })
    )
    .max(20),
  proposedRelationships: z
    .array(
      z.object({
        sourceName: z.string().min(2).max(120),
        targetName: z.string().min(2).max(120),
        type: RelationshipTypeSchema,
        criticality: CriticalitySchema,
        rationale: z.string().min(4).max(400),
      })
    )
    .max(30),
});

export const MitigateResponseSchema = z.object({
  summary: z.string().min(10).max(1500),
  mitigations: z
    .array(
      z.object({
        title: z.string().min(4).max(160),
        description: z.string().min(8).max(700),
        targetEntityNames: z.array(z.string().max(120)).max(8),
        estimatedRiskReduction: z.enum(['low', 'moderate', 'high']),
        rationale: z.string().min(5).max(500),
      })
    )
    .max(8),
});

export const TranslateDecisionResponseSchema = z.object({
  summary: z.string().min(5).max(1200),
  proposedOperations: z
    .array(
      z.object({
        type: z.enum([
          'remove_dependency',
          'disable_service',
          'replace_provider',
          'change_resource_availability',
          'modify_constraint',
          'introduce_component',
          'change_relationship_criticality',
        ]),
        label: z.string().min(4).max(180),
        targetEntityName: z.string().max(120).optional(),
        replacementName: z.string().max(120).optional(),
        rationale: z.string().min(5).max(400),
      })
    )
    .max(10),
});

export function buildUntrustedDataBlock(label: string, payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return [
    `<untrusted_data label="${label}">`,
    serialized.slice(0, 14000),
    `</untrusted_data>`,
  ].join('\n');
}

export function toProviderHealthEntry(record: ProviderRuntimeRecord, priority: number): ProviderHealthEntry {
  const configured = record.adapter.isConfigured();
  const now = Date.now();
  const isCircuitOpen = record.circuitOpenUntilMs !== null && record.circuitOpenUntilMs > now;

  const basicOk = record.capabilities.basicConnectivity.status === 'operational';
  const jsonOk = record.capabilities.structuredJson.status === 'operational';
  const simOk = record.capabilities.simulationInterpretation.status === 'operational';
  const simFailed = record.capabilities.simulationInterpretation.status === 'purpose_failed';
  const jsonFailed = record.capabilities.structuredJson.status === 'purpose_failed';

  let status: ProviderOverallStatus = 'unconfigured';
  if (configured) {
    if (isCircuitOpen) {
      status = 'circuit_open';
    } else if (record.lastErrorKind === 'rate_limited' && !record.operational) {
      status = 'rate_limited';
    } else if (
      (record.lastErrorKind === 'provider_unavailable' || record.lastErrorKind === 'provider_timeout') &&
      !basicOk &&
      !jsonOk
    ) {
      status = 'temporarily_unavailable';
    } else if (basicOk && jsonOk && simFailed) {
      // Preserves verified basic + structured capability while honestly surfacing simulation failure
      status = 'purpose_failed';
    } else if (basicOk && jsonFailed) {
      status = 'purpose_failed';
    } else if (record.operational || (basicOk && jsonOk) || simOk) {
      status = 'operational';
    } else if (record.lastError) {
      status = 'degraded';
    } else {
      status = 'configured_untested';
    }
  }

  const circuitBreakerState: ProviderHealthEntry['circuitBreakerState'] = isCircuitOpen
    ? 'open_transport'
    : record.consecutivePurposeFailures > 0
      ? 'degraded_purpose'
      : 'closed';

  return {
    id: record.adapter.id,
    name: record.adapter.name,
    configured,
    operational: configured && !isCircuitOpen && (record.operational || (basicOk && jsonOk) || simOk),
    status,
    model: record.adapter.getModelName(),
    resolvedModel: record.resolvedModel,
    priority,
    lastCheckedAt: record.lastCheckedAt,
    lastSuccessAt: record.lastSuccessAt,
    lastFailureAt: record.lastFailureAt,
    lastError: record.lastError,
    lastErrorCode: record.lastErrorCode,
    lastValidationPath: record.lastValidationPath,
    lastSchemaDiagnostics: record.lastSchemaDiagnostics,
    lastHttpStatus: record.lastHttpStatus,
    lastRequestId: record.lastRequestId,
    lastLatencyMs: record.lastLatencyMs,
    lastConfiguredTimeoutMs: record.lastConfiguredTimeoutMs,
    lastActualDurationMs: record.lastActualDurationMs,
    lastTotalWorkflowDurationMs: record.lastTotalWorkflowDurationMs,
    circuitBreakerState,
    circuitOpenUntil:
      isCircuitOpen && record.circuitOpenUntilMs ? new Date(record.circuitOpenUntilMs).toISOString() : null,
    consecutiveFailures: record.consecutiveFailures,
    consecutiveTransportFailures: record.consecutiveTransportFailures,
    consecutivePurposeFailures: record.consecutivePurposeFailures,
    isLocalAdapter: record.adapter.isLocalAdapter,
    verification: {
      ...record.verification,
      credentialsConfigured: configured,
      transportReachable: basicOk || jsonOk || simOk || Boolean(record.verification.transportReachable),
    },
    capabilities: {
      basicConnectivity: { ...record.capabilities.basicConnectivity },
      structuredJson: { ...record.capabilities.structuredJson },
      simulationInterpretation: { ...record.capabilities.simulationInterpretation },
    },
    recentAttempts: record.recentAttempts.slice(0, 6),
  };
}
