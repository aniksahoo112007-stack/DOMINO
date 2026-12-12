import { z } from 'zod';
import type {
  AiWorkflowPurpose,
  CapabilityHealthRecord,
  ProviderAttemptDiagnostic,
  ProviderHealthEntry,
  SafeSchemaDiagnosticMetadata,
} from '../../types/domino';
import { sanitizeErrorMessage } from '../security';
import {
  type JsonSchemaObject,
  StructuredProbeSchema,
  buildSafeSchemaDiagnostics,
  getProviderTimeoutForPurpose,
  getPurposeContract,
  isTruncatedFinishReason,
} from './contracts';
import { DEFAULT_PROVIDER_PRIORITY, createDefaultProviderAdapters } from './providers';
import {
  type AiProviderAdapter,
  type AiTaskKind,
  type ClassifiedProviderError,
  type ProviderRuntimeRecord,
  SimulationInterpretationSchema,
  classifyProviderError,
  createInitialCapabilityRecord,
  createTypedProviderError,
  toProviderHealthEntry,
} from './types';

export type ProviderTestScope = 'basic' | 'structured' | 'full_simulation' | 'standard';

export interface GatewayOptions {
  adapters?: AiProviderAdapter[];
  defaultOrder?: string[];
  perProviderTimeoutMs?: number;
  overallBudgetMs?: number;
  maxRetriesPerProvider?: number;
  circuitBreakerThreshold?: number;
  circuitBreakerCooldownMs?: number;
  allowSchemaCorrectionRetry?: boolean;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SemanticCheckOutcome<T> {
  valid: boolean;
  sanitizedData?: T;
  errorCode?: string;
  errorKind?: 'semantic_invalid' | 'security_rejected';
  summary?: unknown;
  violationsMessage?: string;
  correctiveInstruction?: string;
}

export interface GatewayExecutionOutcome<T> {
  ok: true;
  data: T;
  providerId: string;
  providerName: string;
  model: string;
  resolvedModel: string;
  latencyMs: number;
  totalWorkflowDurationMs: number;
  retryCount: number;
  tokenUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  fallbackAttempts: number;
  attempts: ProviderAttemptDiagnostic[];
  semanticValidation?: unknown;
}

export interface GatewayExecutionFailure {
  ok: false;
  error: string;
  errorCode: string;
  cancelled?: boolean;
  degradedMode: true;
  attempts: ProviderAttemptDiagnostic[];
  totalWorkflowDurationMs: number;
  retryCount: number;
  fallbackAttempts: number;
  validationFailed: boolean;
}

export function extractJsonObject(raw: string, finishReason?: string): unknown {
  const trimmed = raw.trim();
  const truncated = isTruncatedFinishReason(finishReason);
  if (!trimmed) {
    throw createTypedProviderError('Provider returned an empty response body.', {
      kind: truncated ? 'output_truncated' : 'malformed_response',
      errorCode: truncated ? 'OUTPUT_TRUNCATED' : 'EMPTY_RESPONSE',
      schemaDiagnostics: { finishReason, truncated },
    });
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        // Fall through to structured error below
      }
    }
    if (truncated) {
      throw createTypedProviderError(
        `Provider output was truncated (${finishReason}) before closing JSON structure.`,
        {
          kind: 'output_truncated',
          errorCode: 'OUTPUT_TRUNCATED',
          schemaDiagnostics: { finishReason, truncated: true },
        }
      );
    }
    throw createTypedProviderError('Provider returned non-JSON output.', {
      kind: 'malformed_response',
      errorCode: 'NON_JSON_OUTPUT',
      schemaDiagnostics: { finishReason, truncated: false },
    });
  }
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createTypedProviderError('Request was cancelled by the user.', { kind: 'user_cancelled' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createTypedProviderError('Request was cancelled by the user.', { kind: 'user_cancelled' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

type CapabilityKey = 'basicConnectivity' | 'structuredJson' | 'simulationInterpretation';

function purposeToCapabilityKey(purpose: AiWorkflowPurpose): CapabilityKey {
  if (purpose === 'basic_connectivity') return 'basicConnectivity';
  if (purpose === 'interpret_simulation') return 'simulationInterpretation';
  return 'structuredJson';
}

function pushAttemptHistory(record: ProviderRuntimeRecord, attempt: ProviderAttemptDiagnostic): void {
  record.recentAttempts.unshift(attempt);
  if (record.recentAttempts.length > 10) {
    record.recentAttempts.length = 10;
  }
}

export class AiGateway {
  private readonly records = new Map<string, ProviderRuntimeRecord>();
  private providerOrder: string[];
  private readonly overridePerProviderTimeoutMs?: number;
  private readonly overrideOverallBudgetMs?: number;
  private readonly maxRetriesPerProvider: number;
  private readonly circuitBreakerThreshold: number;
  private readonly circuitBreakerCooldownMs: number;
  private readonly overrideAllowSchemaCorrection?: boolean;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: GatewayOptions = {}) {
    const adapters = options.adapters ?? createDefaultProviderAdapters();
    for (const adapter of adapters) {
      const configured = adapter.isConfigured();
      this.records.set(adapter.id, {
        adapter,
        operational: false,
        resolvedModel: null,
        lastCheckedAt: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorKind: null,
        lastValidationPath: null,
        lastSchemaDiagnostics: null,
        lastHttpStatus: null,
        lastRequestId: null,
        lastLatencyMs: null,
        lastConfiguredTimeoutMs: null,
        lastActualDurationMs: null,
        lastTotalWorkflowDurationMs: null,
        consecutiveFailures: 0,
        consecutiveTransportFailures: 0,
        consecutivePurposeFailures: 0,
        circuitOpenUntilMs: null,
        verification: {
          credentialsConfigured: configured,
          transportReachable: false,
          basicInferenceVerified: false,
          structuredOutputVerified: false,
          simulationInterpretationVerified: false,
        },
        capabilities: {
          basicConnectivity: createInitialCapabilityRecord(configured),
          structuredJson: createInitialCapabilityRecord(configured),
          simulationInterpretation: createInitialCapabilityRecord(configured),
        },
        recentAttempts: [],
      });
    }

    const envOrder = process.env.DOMINO_AI_PROVIDER_ORDER?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const isLegacyGeminiFirstEnv =
      Boolean(envOrder && envOrder.length >= 2 && envOrder[0] === 'gemini');
    const requestedOrder =
      options.defaultOrder ??
      (envOrder && envOrder.length > 0 && !isLegacyGeminiFirstEnv
        ? envOrder
        : DEFAULT_PROVIDER_PRIORITY);

    const validOrder: string[] = [];
    for (const id of requestedOrder) {
      if (this.records.has(id) && !validOrder.includes(id)) {
        validOrder.push(id);
      }
    }
    for (const adapter of adapters) {
      if (!validOrder.includes(adapter.id)) {
        validOrder.push(adapter.id);
      }
    }

    this.providerOrder = validOrder;
    this.overridePerProviderTimeoutMs = options.perProviderTimeoutMs;
    this.overrideOverallBudgetMs = options.overallBudgetMs;
    this.maxRetriesPerProvider = options.maxRetriesPerProvider ?? 1;
    this.circuitBreakerThreshold = options.circuitBreakerThreshold ?? 3;
    this.circuitBreakerCooldownMs = options.circuitBreakerCooldownMs ?? 60_000;
    this.overrideAllowSchemaCorrection = options.allowSchemaCorrectionRetry;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  getProviderOrder(): string[] {
    return [...this.providerOrder];
  }

  setProviderOrder(newOrder: string[]): string[] {
    const filtered = newOrder.filter((id) => this.records.has(id));
    const unique = Array.from(new Set([...filtered, ...this.providerOrder]));
    this.providerOrder = unique;
    return [...this.providerOrder];
  }

  getProviderHealth(): ProviderHealthEntry[] {
    return this.providerOrder.map((id, idx) =>
      toProviderHealthEntry(this.records.get(id)!, idx + 1)
    );
  }

  private recordCapabilitySuccess(
    record: ProviderRuntimeRecord,
    purpose: AiWorkflowPurpose,
    meta: {
      resolvedModel: string;
      latencyMs: number;
      actualDurationMs: number;
      configuredTimeoutMs: number;
      totalWorkflowDurationMs?: number;
      requestId?: string;
    }
  ): void {
    const nowIso = new Date().toISOString();
    const capKey = purposeToCapabilityKey(purpose);
    const cap: CapabilityHealthRecord = record.capabilities[capKey];

    cap.status = 'operational';
    cap.verified = true;
    cap.lastCheckedAt = nowIso;
    cap.lastSuccessAt = nowIso;
    cap.lastLatencyMs = meta.latencyMs;
    cap.configuredTimeoutMs = meta.configuredTimeoutMs;
    cap.lastActualDurationMs = meta.actualDurationMs;
    cap.lastErrorCode = null;
    cap.lastError = null;
    cap.validationPath = null;
    cap.schemaDiagnostics = null;

    // A successful structured or simulation call also proves transport + basic inference reachability
    record.verification.transportReachable = true;
    if (capKey === 'basicConnectivity') {
      record.verification.basicInferenceVerified = true;
    } else if (capKey === 'structuredJson') {
      record.verification.basicInferenceVerified = true;
      record.verification.structuredOutputVerified = true;
      if (record.capabilities.basicConnectivity.status === 'not_yet_verified') {
        record.capabilities.basicConnectivity.status = 'operational';
        record.capabilities.basicConnectivity.verified = true;
        record.capabilities.basicConnectivity.lastSuccessAt = nowIso;
        record.capabilities.basicConnectivity.lastCheckedAt = nowIso;
      }
    } else if (capKey === 'simulationInterpretation') {
      record.verification.basicInferenceVerified = true;
      record.verification.structuredOutputVerified = true;
      record.verification.simulationInterpretationVerified = true;
      if (record.capabilities.basicConnectivity.status === 'not_yet_verified') {
        record.capabilities.basicConnectivity.status = 'operational';
        record.capabilities.basicConnectivity.verified = true;
        record.capabilities.basicConnectivity.lastSuccessAt = nowIso;
        record.capabilities.basicConnectivity.lastCheckedAt = nowIso;
      }
      if (record.capabilities.structuredJson.status === 'not_yet_verified') {
        record.capabilities.structuredJson.status = 'operational';
        record.capabilities.structuredJson.verified = true;
        record.capabilities.structuredJson.lastSuccessAt = nowIso;
        record.capabilities.structuredJson.lastCheckedAt = nowIso;
      }
    }

    record.operational = true;
    record.resolvedModel = meta.resolvedModel;
    record.lastCheckedAt = nowIso;
    record.lastSuccessAt = nowIso;
    record.lastError = null;
    record.lastErrorCode = null;
    record.lastErrorKind = null;
    record.lastValidationPath = null;
    record.lastSchemaDiagnostics = null;
    record.lastHttpStatus = 200;
    record.lastLatencyMs = meta.latencyMs;
    record.lastConfiguredTimeoutMs = meta.configuredTimeoutMs;
    record.lastActualDurationMs = meta.actualDurationMs;
    if (meta.totalWorkflowDurationMs !== undefined) {
      record.lastTotalWorkflowDurationMs = meta.totalWorkflowDurationMs;
    }
    if (meta.requestId) {
      record.lastRequestId = meta.requestId;
    }
    record.consecutiveFailures = 0;
    record.consecutiveTransportFailures = 0;
    record.consecutivePurposeFailures = 0;
    record.circuitOpenUntilMs = null;
  }

  private recordCapabilityFailure(
    record: ProviderRuntimeRecord,
    purpose: AiWorkflowPurpose,
    classified: ClassifiedProviderError,
    meta: {
      safeMessage: string;
      actualDurationMs: number;
      configuredTimeoutMs: number;
      totalWorkflowDurationMs?: number;
      requestId?: string;
    }
  ): void {
    const nowIso = new Date().toISOString();
    const capKey = purposeToCapabilityKey(purpose);
    const cap = record.capabilities[capKey];

    const isContractOrSemanticFailure =
      classified.kind === 'schema_invalid' ||
      classified.kind === 'semantic_invalid' ||
      classified.kind === 'security_rejected' ||
      classified.kind === 'malformed_response' ||
      classified.kind === 'output_truncated';

    const isTransportFailure = Boolean(classified.isTransportFailure) && !isContractOrSemanticFailure;

    // Update ONLY the targeted capability without erasing previously verified lower-tier capabilities!
    cap.lastCheckedAt = nowIso;
    cap.lastFailureAt = nowIso;
    cap.configuredTimeoutMs = meta.configuredTimeoutMs;
    cap.lastActualDurationMs = meta.actualDurationMs;
    cap.lastErrorCode = classified.errorCode;
    cap.lastError = meta.safeMessage;
    cap.validationPath = classified.validationPath ?? classified.schemaDiagnostics?.validationPath ?? null;
    cap.schemaDiagnostics = classified.schemaDiagnostics ?? null;

    if (classified.kind === 'rate_limited') {
      cap.status = 'rate_limited';
    } else if (isContractOrSemanticFailure) {
      cap.status = 'purpose_failed';
      // Transport succeeded if we received a model response that failed schema/semantic validation
      record.verification.transportReachable = true;
    } else if (
      classified.kind === 'provider_timeout' &&
      capKey === 'simulationInterpretation' &&
      record.capabilities.basicConnectivity.verified
    ) {
      // A timeout on a heavy simulation does not erase previously verified basic connectivity
      cap.status = 'purpose_failed';
    } else if (classified.kind === 'provider_timeout' || classified.kind === 'provider_unavailable') {
      cap.status = 'temporarily_unavailable';
    } else {
      cap.status = 'purpose_failed';
    }

    // Update top-level latest failure diagnostics
    record.lastCheckedAt = nowIso;
    record.lastFailureAt = nowIso;
    record.lastError = meta.safeMessage;
    record.lastErrorCode = classified.errorCode;
    record.lastErrorKind = classified.kind;
    record.lastValidationPath = cap.validationPath;
    record.lastSchemaDiagnostics = cap.schemaDiagnostics ?? null;
    record.lastHttpStatus = classified.statusCode ?? null;
    record.lastConfiguredTimeoutMs = meta.configuredTimeoutMs;
    record.lastActualDurationMs = meta.actualDurationMs;
    if (meta.totalWorkflowDurationMs !== undefined) {
      record.lastTotalWorkflowDurationMs = meta.totalWorkflowDurationMs;
    }
    if (meta.requestId) {
      record.lastRequestId = meta.requestId;
    }

    record.consecutiveFailures += 1;

    if (isTransportFailure) {
      record.consecutiveTransportFailures += 1;
      if (record.consecutiveTransportFailures >= this.circuitBreakerThreshold) {
        record.circuitOpenUntilMs = Date.now() + this.circuitBreakerCooldownMs;
        cap.status = 'circuit_open';
      }
      // Only mark globally non-operational if basic/JSON aren't verified OR circuit opened OR basic failed
      if (capKey === 'basicConnectivity' || record.circuitOpenUntilMs !== null) {
        record.operational = false;
      }
    } else {
      // Schema/semantic/purpose failure does NOT open the global transport circuit breaker
      record.consecutivePurposeFailures += 1;
      // Preserve record.operational = true if basic + structured JSON were already verified
      if (!record.capabilities.basicConnectivity.verified && !record.capabilities.structuredJson.verified) {
        record.operational = false;
      }
    }
  }

  async testProvider(
    providerId: string,
    requestId?: string,
    scope: ProviderTestScope = 'standard'
  ): Promise<ProviderHealthEntry> {
    const record = this.records.get(providerId);
    if (!record) {
      throw new Error(`Unknown provider: ${providerId}`);
    }

    const nowIso = new Date().toISOString();
    record.lastCheckedAt = nowIso;
    record.lastRequestId = requestId ?? null;
    const configured = record.adapter.isConfigured();
    record.verification.credentialsConfigured = configured;

    if (!configured) {
      record.operational = false;
      record.lastError = 'Not configured on server environment.';
      record.lastErrorCode = 'UNCONFIGURED';
      record.lastErrorKind = 'unconfigured';
      record.lastHttpStatus = null;
      return toProviderHealthEntry(record, this.providerOrder.indexOf(providerId) + 1);
    }

    const runBasicProbe = async (): Promise<boolean> => {
      const purpose: AiWorkflowPurpose = 'basic_connectivity';
      const contract = getPurposeContract(purpose);
      const timeoutMs = getProviderTimeoutForPurpose(purpose, providerId, this.overridePerProviderTimeoutMs);
      const started = performance.now();
      try {
        const res = await this.invokeWithIndependentTimeout(
          record.adapter,
          {
            systemInstruction: 'Reply briefly with OK.',
            userPrompt: 'Connectivity check: reply OK.',
            responseMode: 'text',
            maxTokens: contract.budget.maxOutputTokens,
            thinkingLevel: contract.budget.geminiThinkingLevel,
            purpose,
            timeoutMs,
          },
          timeoutMs
        );
        const durationMs = Number((performance.now() - started).toFixed(1));
        if (!res.text.trim()) {
          const truncated = isTruncatedFinishReason(res.finishReason);
          throw createTypedProviderError(
            truncated
              ? `Provider exhausted output tokens before returning text (finish_reason=${res.finishReason}).`
              : 'Provider returned an empty connectivity response.',
            {
              kind: truncated ? 'output_truncated' : 'malformed_response',
              errorCode: truncated ? 'OUTPUT_TRUNCATED' : 'EMPTY_RESPONSE',
            }
          );
        }
        const resolvedModel = res.resolvedModel || res.model;
        this.recordCapabilitySuccess(record, purpose, {
          resolvedModel,
          latencyMs: res.latencyMs,
          actualDurationMs: durationMs,
          configuredTimeoutMs: timeoutMs,
          totalWorkflowDurationMs: durationMs,
          requestId,
        });
        pushAttemptHistory(record, {
          providerId,
          providerName: record.adapter.name,
          model: res.model,
          resolvedModel,
          purpose,
          httpStatus: 200,
          errorCode: 'OK',
          safeMessage: 'Basic connectivity probe succeeded.',
          requestId,
          configuredTimeoutMs: timeoutMs,
          durationMs,
          finishReason: res.finishReason,
          timestamp: new Date().toISOString(),
          outcome: 'succeeded',
          attemptKind: 'initial',
        });
        return true;
      } catch (err) {
        const durationMs = Number((performance.now() - started).toFixed(1));
        const classified = classifyProviderError(err);
        const safeMessage = sanitizeErrorMessage(classified.message);
        this.recordCapabilityFailure(record, purpose, classified, {
          safeMessage,
          actualDurationMs: durationMs,
          configuredTimeoutMs: timeoutMs,
          totalWorkflowDurationMs: durationMs,
          requestId,
        });
        pushAttemptHistory(record, {
          providerId,
          providerName: record.adapter.name,
          model: record.adapter.getModelName(),
          purpose,
          httpStatus: classified.statusCode,
          errorCode: classified.errorCode,
          safeMessage,
          requestId,
          configuredTimeoutMs: timeoutMs,
          durationMs,
          timestamp: new Date().toISOString(),
          outcome: 'failed',
          attemptKind: 'initial',
        });
        return false;
      }
    };

    const runStructuredProbe = async (): Promise<boolean> => {
      const purpose: AiWorkflowPurpose = 'structured_json_probe';
      const contract = getPurposeContract(purpose);
      const timeoutMs = getProviderTimeoutForPurpose(purpose, providerId, this.overridePerProviderTimeoutMs);
      const started = performance.now();
      try {
        const res = await this.invokeWithIndependentTimeout(
          record.adapter,
          {
            systemInstruction: 'Respond strictly with valid JSON {"ok": true} and no prose.',
            userPrompt: 'Structured JSON capability probe: return {"ok": true}.',
            jsonSchemaDescription: contract.compactSchemaHint,
            jsonSchema: contract.jsonSchema,
            schemaName: contract.schemaName,
            responseMode: 'json',
            maxTokens: contract.budget.maxOutputTokens,
            thinkingLevel: contract.budget.geminiThinkingLevel,
            purpose,
            timeoutMs,
          },
          timeoutMs
        );
        const durationMs = Number((performance.now() - started).toFixed(1));
        const parsedJson = extractJsonObject(res.text, res.finishReason);
        const validated = StructuredProbeSchema.safeParse(parsedJson);
        if (!validated.success) {
          const diag = buildSafeSchemaDiagnostics({
            expectedFields: contract.requiredTopLevelFields,
            parsedJson,
            zodError: validated.error,
            finishReason: res.finishReason,
          });
          throw createTypedProviderError(diag.summaryMessage, {
            kind: diag.metadata.truncated ? 'output_truncated' : 'schema_invalid',
            errorCode: diag.metadata.truncated ? 'OUTPUT_TRUNCATED' : 'SCHEMA_VALIDATION_FAILED',
            validationPath: diag.validationPath,
            schemaDiagnostics: diag.metadata,
          });
        }
        if (!validated.data.ok) {
          throw createTypedProviderError('Structured probe returned ok=false.', {
            kind: 'schema_invalid',
            errorCode: 'SCHEMA_VALIDATION_FAILED',
            validationPath: 'ok',
          });
        }
        const resolvedModel = res.resolvedModel || res.model;
        this.recordCapabilitySuccess(record, purpose, {
          resolvedModel,
          latencyMs: res.latencyMs,
          actualDurationMs: durationMs,
          configuredTimeoutMs: timeoutMs,
          totalWorkflowDurationMs: durationMs,
          requestId,
        });
        pushAttemptHistory(record, {
          providerId,
          providerName: record.adapter.name,
          model: res.model,
          resolvedModel,
          purpose,
          httpStatus: 200,
          errorCode: 'OK',
          safeMessage: 'Minimal structured JSON probe passed schema validation.',
          requestId,
          configuredTimeoutMs: timeoutMs,
          durationMs,
          finishReason: res.finishReason,
          timestamp: new Date().toISOString(),
          outcome: 'succeeded',
          attemptKind: 'initial',
        });
        return true;
      } catch (err) {
        const durationMs = Number((performance.now() - started).toFixed(1));
        const classified = classifyProviderError(err);
        const safeMessage = sanitizeErrorMessage(classified.message);
        this.recordCapabilityFailure(record, purpose, classified, {
          safeMessage,
          actualDurationMs: durationMs,
          configuredTimeoutMs: timeoutMs,
          totalWorkflowDurationMs: durationMs,
          requestId,
        });
        pushAttemptHistory(record, {
          providerId,
          providerName: record.adapter.name,
          model: record.adapter.getModelName(),
          purpose,
          httpStatus: classified.statusCode,
          errorCode: classified.errorCode,
          safeMessage,
          requestId,
          configuredTimeoutMs: timeoutMs,
          durationMs,
          validationPath: classified.validationPath,
          schemaDiagnostics: classified.schemaDiagnostics,
          timestamp: new Date().toISOString(),
          outcome: 'failed',
          attemptKind: 'initial',
        });
        return false;
      }
    };

    const runFullSimulationProbe = async (): Promise<boolean> => {
      const contract = getPurposeContract('interpret_simulation');
      const miniSnapshot = {
        validEntityNames: ['Auth Provider', 'API Gateway', 'Backend Core'],
        baselineScenario: { name: 'Disable Auth Provider', severityScore: 72, affectedCount: 2 },
        proposedScenario: { name: 'Decouple Backend Core', severityScore: 54, affectedCount: 1 },
        deltas: {
          severityDelta: -18,
          removedOrShieldedEntities: ['Backend Core'],
          newlyExposedEntities: [],
          persistingAffectedEntities: ['API Gateway'],
          removedRelationships: ['Backend Core --[depends_on]--> Auth Provider'],
          activeProposedRelationships: ['API Gateway --[authenticates_through]--> Auth Provider'],
        },
        authoritativeGraphMissingInformation: ['No verified chaos test for JWKS cache TTL.'],
      };

      const outcome = await this.executeStructured({
        schema: SimulationInterpretationSchema,
        jsonSchema: contract.jsonSchema,
        schemaName: contract.schemaName,
        requiredTopLevelFields: contract.requiredTopLevelFields,
        task: 'interpret_simulation',
        preferredProviderId: `pin:${providerId}`,
        singleProviderOnly: true,
        requestId,
        systemInstruction: [
          'You are the structured consequence interpretation layer of DOMINO.',
          'Return a concise JSON object strictly containing EVERY required top-level key.',
          'Never invent entities outside validEntityNames. Never recommend accepting expired JWTs or disabling auth checks.',
          'Note that severity scores are structural heuristics (0-100), not statistical probabilities.',
        ].join('\n'),
        userPrompt: `Produce a concise simulation interpretation for this diagnostic comparison snapshot:\n${JSON.stringify(miniSnapshot)}`,
        jsonSchemaDescription: contract.compactSchemaHint,
      });

      return outcome.ok;
    };

    if (scope === 'basic') {
      await runBasicProbe();
    } else if (scope === 'structured') {
      await runStructuredProbe();
    } else if (scope === 'full_simulation') {
      await runFullSimulationProbe();
    } else {
      // 'standard': Basic connectivity followed by Minimal Structured JSON probe
      const basicOk = await runBasicProbe();
      if (basicOk) {
        await runStructuredProbe();
      }
    }

    return toProviderHealthEntry(record, this.providerOrder.indexOf(providerId) + 1);
  }

  private async invokeWithIndependentTimeout(
    adapter: AiProviderAdapter,
    req: {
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
    },
    attemptTimeoutMs: number,
    userSignal?: AbortSignal
  ) {
    if (userSignal?.aborted) {
      throw createTypedProviderError('Request was cancelled by the user.', {
        kind: 'user_cancelled',
        errorCode: 'USER_CANCELLED',
      });
    }

    const attemptController = new AbortController();
    let attemptTimedOut = false;
    let userCancelled = false;

    const onUserAbort = () => {
      userCancelled = true;
      attemptController.abort(new Error('USER_CANCELLED'));
    };

    userSignal?.addEventListener('abort', onUserAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        attemptTimedOut = true;
        attemptController.abort(new Error('PROVIDER_TIMEOUT'));
        reject(
          createTypedProviderError(
            `${adapter.name} timed out after ${attemptTimeoutMs} ms.`,
            {
              kind: 'provider_timeout',
              status: 504,
              errorCode: 'PROVIDER_TIMEOUT',
            }
          )
        );
      }, attemptTimeoutMs);
    });

    try {
      const result = await Promise.race([
        adapter.generateStructuredJson({
          ...req,
          timeoutMs: attemptTimeoutMs,
          signal: attemptController.signal,
        }),
        timeoutPromise,
      ]);
      return result;
    } catch (err) {
      if (userCancelled || userSignal?.aborted) {
        throw createTypedProviderError('Request was cancelled by the user.', {
          kind: 'user_cancelled',
          errorCode: 'USER_CANCELLED',
        });
      }
      if (attemptTimedOut) {
        throw createTypedProviderError(
          `${adapter.name} timed out after ${attemptTimeoutMs} ms.`,
          {
            kind: 'provider_timeout',
            status: 504,
            errorCode: 'PROVIDER_TIMEOUT',
          }
        );
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      userSignal?.removeEventListener('abort', onUserAbort);
    }
  }

  async executeStructured<T>(params: {
    schema: z.ZodType<T>;
    systemInstruction: string;
    userPrompt: string;
    jsonSchemaDescription: string;
    jsonSchema?: JsonSchemaObject;
    schemaName?: string;
    requiredTopLevelFields?: string[];
    preferredProviderId?: string;
    singleProviderOnly?: boolean;
    task?: AiTaskKind;
    requestId?: string;
    signal?: AbortSignal;
    semanticValidator?: (data: T, correctionApplied: boolean) => SemanticCheckOutcome<T>;
  }): Promise<GatewayExecutionOutcome<T> | GatewayExecutionFailure> {
    const purpose: AiWorkflowPurpose = params.task ?? 'explain';
    const contract = getPurposeContract(purpose);
    const capKey = purposeToCapabilityKey(purpose);

    const jsonSchema = params.jsonSchema ?? contract.jsonSchema;
    const schemaName = params.schemaName ?? contract.schemaName;
    const requiredFields =
      params.requiredTopLevelFields ??
      jsonSchema?.required ??
      contract.requiredTopLevelFields;

    const workflowBudgetMs = this.overrideOverallBudgetMs ?? contract.budget.workflowBudgetMs;
    const minViableBudgetMs =
      this.overrideOverallBudgetMs !== undefined
        ? Math.min(1000, Math.floor(this.overrideOverallBudgetMs / 3))
        : contract.budget.minViableBudgetMs;
    const allowSchemaCorrection =
      this.overrideAllowSchemaCorrection ?? contract.budget.allowSchemaCorrectionRetry;

    // Support explicit 'pin:<providerId>' or direct provider ID; treat 'auto' or empty as automatic gateway order
    const rawPref = params.preferredProviderId?.trim() || 'auto';
    const normalizedPref = rawPref.startsWith('pin:') ? rawPref.slice(4) : rawPref;
    const explicitOverride =
      normalizedPref &&
      normalizedPref !== 'auto' &&
      this.records.has(normalizedPref)
        ? normalizedPref
        : undefined;

    // Purpose- and capability-aware automatic ordering:
    // Keep configured priority (Groq #1) among healthy/verified/untested providers, while deprioritizing
    // providers with recent purpose-specific failures or repeated transport failures.
    const baseAutomaticOrder = [...this.providerOrder].sort((a, b) => {
      const ra = this.records.get(a)!;
      const rb = this.records.get(b)!;
      const ca = ra.capabilities[capKey];
      const cb = rb.capabilities[capKey];

      const scoreProvider = (r: ProviderRuntimeRecord, c: CapabilityHealthRecord): number => {
        if (r.circuitOpenUntilMs && Date.now() < r.circuitOpenUntilMs) return 4;
        if (c.status === 'rate_limited' || c.status === 'temporarily_unavailable') return 3;
        if (c.status === 'purpose_failed' && r.consecutivePurposeFailures >= 2) return 2;
        if (r.consecutiveTransportFailures >= 2) return 2;
        if (c.status === 'purpose_failed') return 1;
        return 0; // Operational or not-yet-verified: preserve configured priority order!
      };

      const sa = scoreProvider(ra, ca);
      const sb = scoreProvider(rb, cb);
      if (sa !== sb) return sa - sb;
      return this.providerOrder.indexOf(a) - this.providerOrder.indexOf(b);
    });

    const orderedIds =
      params.singleProviderOnly && explicitOverride
        ? [explicitOverride]
        : explicitOverride
          ? [explicitOverride, ...baseAutomaticOrder.filter((id) => id !== explicitOverride)]
          : baseAutomaticOrder;

    const attempts: ProviderAttemptDiagnostic[] = [];
    let fallbackAttempts = 0;
    let retryCount = 0;
    let validationFailed = false;
    let triedAnyConfigured = false;
    const workflowStartedPerf = performance.now();
    const workflowStartedMs = Date.now();
    const deadlineMs = workflowStartedMs + workflowBudgetMs;
    const elapsedWorkflowMs = () => Number((performance.now() - workflowStartedPerf).toFixed(1));

    for (const id of orderedIds) {
      if (params.signal?.aborted) {
        return {
          ok: false,
          error: 'AI interpretation was cancelled by the user.',
          errorCode: 'USER_CANCELLED',
          cancelled: true,
          degradedMode: true,
          attempts,
          totalWorkflowDurationMs: elapsedWorkflowMs(),
          retryCount,
          fallbackAttempts,
          validationFailed,
        };
      }

      const record = this.records.get(id)!;
      record.verification.credentialsConfigured = record.adapter.isConfigured();

      if (!record.adapter.isConfigured()) {
        continue;
      }

      const remainingBeforeProvider = deadlineMs - Date.now();
      if (remainingBeforeProvider < minViableBudgetMs) {
        const skipDiag: ProviderAttemptDiagnostic = {
          providerId: id,
          providerName: record.adapter.name,
          model: record.adapter.getModelName(),
          purpose,
          errorCode: 'WORKFLOW_DEADLINE_EXCEEDED',
          safeMessage: `Skipped because remaining workflow budget (${Math.max(0, remainingBeforeProvider)} ms) is below minimum viable threshold (${minViableBudgetMs} ms).`,
          requestId: params.requestId,
          configuredTimeoutMs: getProviderTimeoutForPurpose(purpose, id, this.overridePerProviderTimeoutMs),
          durationMs: 0,
          timestamp: new Date().toISOString(),
          outcome: 'skipped',
          attemptKind: triedAnyConfigured ? 'fallback' : 'initial',
        };
        attempts.push(skipDiag);
        return {
          ok: false,
          error:
            'Overall AI workflow deadline exceeded before another provider could safely complete. Deterministic results remain available.',
          errorCode: 'WORKFLOW_DEADLINE_EXCEEDED',
          degradedMode: true,
          attempts,
          totalWorkflowDurationMs: elapsedWorkflowMs(),
          retryCount,
          fallbackAttempts,
          validationFailed,
        };
      }

      if (record.circuitOpenUntilMs && Date.now() < record.circuitOpenUntilMs) {
        attempts.push({
          providerId: id,
          providerName: record.adapter.name,
          model: record.adapter.getModelName(),
          purpose,
          errorCode: 'CIRCUIT_OPEN',
          safeMessage: 'Transport circuit breaker open due to consecutive upstream availability failures.',
          requestId: params.requestId,
          configuredTimeoutMs: getProviderTimeoutForPurpose(purpose, id, this.overridePerProviderTimeoutMs),
          durationMs: 0,
          timestamp: new Date().toISOString(),
          outcome: 'skipped',
          attemptKind: triedAnyConfigured ? 'fallback' : 'initial',
        });
        fallbackAttempts += 1;
        continue;
      }

      const isFallbackProvider = triedAnyConfigured;
      if (isFallbackProvider) {
        fallbackAttempts += 1;
      }
      triedAnyConfigured = true;

      let retryIndex = 0;
      let schemaCorrectionUsed = false;
      let semanticCorrectionUsed = false;
      let activeUserPrompt = params.userPrompt;
      let nextAttemptKindOverride: ProviderAttemptDiagnostic['attemptKind'] | null = null;
      const providerConfiguredTimeoutMs = getProviderTimeoutForPurpose(
        purpose,
        id,
        this.overridePerProviderTimeoutMs
      );

      while (retryIndex <= this.maxRetriesPerProvider) {
        if (params.signal?.aborted) {
          return {
            ok: false,
            error: 'AI interpretation was cancelled by the user.',
            errorCode: 'USER_CANCELLED',
            cancelled: true,
            degradedMode: true,
            attempts,
            totalWorkflowDurationMs: elapsedWorkflowMs(),
            retryCount,
            fallbackAttempts,
            validationFailed,
          };
        }

        const remainingBudgetMs = deadlineMs - Date.now();
        if (remainingBudgetMs < minViableBudgetMs) {
          return {
            ok: false,
            error:
              'Overall AI workflow deadline exceeded before completion. Deterministic results remain available.',
            errorCode: 'WORKFLOW_DEADLINE_EXCEEDED',
            degradedMode: true,
            attempts,
            totalWorkflowDurationMs: elapsedWorkflowMs(),
            retryCount,
            fallbackAttempts,
            validationFailed,
          };
        }

        const attemptTimeoutMs = Math.min(providerConfiguredTimeoutMs, remainingBudgetMs);
        const attemptStarted = performance.now();
        const attemptKind: ProviderAttemptDiagnostic['attemptKind'] =
          nextAttemptKindOverride ??
          (retryIndex > 0 ? 'retry' : isFallbackProvider ? 'fallback' : 'initial');
        nextAttemptKindOverride = null;

        record.lastCheckedAt = new Date().toISOString();
        record.lastRequestId = params.requestId ?? null;

        try {
          const rawRes = await this.invokeWithIndependentTimeout(
            record.adapter,
            {
              systemInstruction: params.systemInstruction,
              userPrompt: activeUserPrompt,
              jsonSchemaDescription: params.jsonSchemaDescription,
              jsonSchema,
              schemaName,
              responseMode: 'json',
              maxTokens: contract.budget.maxOutputTokens,
              thinkingLevel: contract.budget.geminiThinkingLevel,
              purpose,
              timeoutMs: attemptTimeoutMs,
            },
            attemptTimeoutMs,
            params.signal
          );

          const resolvedModel = rawRes.resolvedModel || rawRes.model;

          let parsedJson: unknown;
          try {
            parsedJson = extractJsonObject(rawRes.text, rawRes.finishReason);
          } catch (parseErr) {
            validationFailed = true;
            const classifiedParse = classifyProviderError(parseErr);
            const isTruncated = classifiedParse.kind === 'output_truncated';

            // Never retry schema_correction on truncated output — fail over immediately instead of adding more prompt tokens
            if (
              !isTruncated &&
              !schemaCorrectionUsed &&
              allowSchemaCorrection &&
              deadlineMs - Date.now() >= minViableBudgetMs
            ) {
              const attemptDurationMs = Number((performance.now() - attemptStarted).toFixed(1));
              const failAttempt: ProviderAttemptDiagnostic = {
                providerId: id,
                providerName: record.adapter.name,
                model: rawRes.model,
                resolvedModel,
                purpose,
                httpStatus: 200,
                errorCode: classifiedParse.errorCode,
                safeMessage: `${sanitizeErrorMessage(classifiedParse.message)} (requesting 1 bounded schema correction)`,
                requestId: params.requestId,
                configuredTimeoutMs: attemptTimeoutMs,
                durationMs: attemptDurationMs,
                finishReason: rawRes.finishReason,
                schemaDiagnostics: classifiedParse.schemaDiagnostics,
                timestamp: new Date().toISOString(),
                outcome: 'failed',
                attemptKind,
              };
              attempts.push(failAttempt);
              pushAttemptHistory(record, failAttempt);

              schemaCorrectionUsed = true;
              retryCount += 1;
              nextAttemptKindOverride = 'schema_correction';
              activeUserPrompt = [
                params.userPrompt,
                isTruncated
                  ? `CORRECTION REQUIRED: Your previous output was truncated (${rawRes.finishReason}) before closing JSON. Keep every field concise (1-2 sentences, max 4 items per array) and return a complete, valid JSON object containing EVERY required key: ${requiredFields.join(', ')}.`
                  : `CORRECTION REQUIRED: Your previous response was not valid JSON. Return ONLY one valid JSON object containing EVERY required key: ${requiredFields.join(', ')}.`,
              ].join('\n\n');
              continue;
            }

            throw parseErr;
          }

          const validated = params.schema.safeParse(parsedJson);
          if (!validated.success) {
            validationFailed = true;
            const diag = buildSafeSchemaDiagnostics({
              expectedFields: requiredFields,
              parsedJson,
              zodError: validated.error,
              finishReason: rawRes.finishReason,
            });

            // Bounded 1-shot corrective retry for recoverable schema errors (never on truncated output)
            if (
              !diag.metadata.truncated &&
              !schemaCorrectionUsed &&
              allowSchemaCorrection &&
              diag.recoverable &&
              deadlineMs - Date.now() >= minViableBudgetMs
            ) {
              const attemptDurationMs = Number((performance.now() - attemptStarted).toFixed(1));
              const failAttempt: ProviderAttemptDiagnostic = {
                providerId: id,
                providerName: record.adapter.name,
                model: rawRes.model,
                resolvedModel,
                purpose,
                httpStatus: 200,
                errorCode: diag.metadata.truncated ? 'OUTPUT_TRUNCATED' : 'SCHEMA_VALIDATION_FAILED',
                safeMessage: `${sanitizeErrorMessage(diag.summaryMessage)} (requesting 1 bounded schema correction)`,
                requestId: params.requestId,
                configuredTimeoutMs: attemptTimeoutMs,
                durationMs: attemptDurationMs,
                finishReason: rawRes.finishReason,
                validationPath: diag.validationPath,
                schemaDiagnostics: diag.metadata,
                timestamp: new Date().toISOString(),
                outcome: 'failed',
                attemptKind,
              };
              attempts.push(failAttempt);
              pushAttemptHistory(record, failAttempt);

              schemaCorrectionUsed = true;
              retryCount += 1;
              nextAttemptKindOverride = 'schema_correction';
              activeUserPrompt = `${params.userPrompt}\n\n${diag.correctiveInstruction}`;
              continue;
            }

            throw createTypedProviderError(diag.summaryMessage, {
              kind: diag.metadata.truncated ? 'output_truncated' : 'schema_invalid',
              errorCode: diag.metadata.truncated ? 'OUTPUT_TRUNCATED' : 'SCHEMA_VALIDATION_FAILED',
              validationPath: diag.validationPath,
              schemaDiagnostics: diag.metadata,
            });
          }

          let finalData: T = validated.data;
          let semanticSummary: unknown = undefined;

          if (params.semanticValidator) {
            const semResult = params.semanticValidator(finalData, semanticCorrectionUsed);
            semanticSummary = semResult.summary;
            if (!semResult.valid) {
              validationFailed = true;
              const violationMsg =
                semResult.violationsMessage || 'Structured output failed semantic/security grounding checks.';

              if (
                !semanticCorrectionUsed &&
                semResult.correctiveInstruction &&
                deadlineMs - Date.now() >= minViableBudgetMs
              ) {
                const attemptDurationMs = Number((performance.now() - attemptStarted).toFixed(1));
                const failAttempt: ProviderAttemptDiagnostic = {
                  providerId: id,
                  providerName: record.adapter.name,
                  model: rawRes.model,
                  resolvedModel,
                  purpose,
                  httpStatus: 200,
                  errorCode: semResult.errorCode ?? 'SEMANTIC_VALIDATION_FAILED',
                  safeMessage: `${sanitizeErrorMessage(violationMsg)} (requesting bounded semantic correction)`,
                  requestId: params.requestId,
                  configuredTimeoutMs: attemptTimeoutMs,
                  durationMs: attemptDurationMs,
                  finishReason: rawRes.finishReason,
                  timestamp: new Date().toISOString(),
                  outcome: 'failed',
                  attemptKind,
                };
                attempts.push(failAttempt);
                pushAttemptHistory(record, failAttempt);

                semanticCorrectionUsed = true;
                retryCount += 1;
                nextAttemptKindOverride = 'semantic_correction';
                activeUserPrompt = `${params.userPrompt}\n\nCORRECTION REQUIRED — YOUR PREVIOUS RESPONSE FAILED DETERMINISTIC SEMANTIC/SECURITY VALIDATION:\n${semResult.correctiveInstruction}\nReturn a fully corrected JSON object strictly adhering to all required keys (${requiredFields.join(', ')}), snapshot facts, and security rules.`;
                continue;
              }

              throw createTypedProviderError(violationMsg, {
                kind: semResult.errorKind ?? 'semantic_invalid',
                errorCode: semResult.errorCode ?? 'SEMANTIC_VALIDATION_FAILED',
              });
            }
            if (semResult.sanitizedData !== undefined) {
              finalData = semResult.sanitizedData;
            }
          }

          const attemptDurationMs = Number((performance.now() - attemptStarted).toFixed(1));
          const totalWorkflowDurationMs = elapsedWorkflowMs();

          this.recordCapabilitySuccess(record, purpose, {
            resolvedModel,
            latencyMs: rawRes.latencyMs,
            actualDurationMs: attemptDurationMs,
            configuredTimeoutMs: attemptTimeoutMs,
            totalWorkflowDurationMs,
            requestId: params.requestId,
          });

          const okAttempt: ProviderAttemptDiagnostic = {
            providerId: record.adapter.id,
            providerName: record.adapter.name,
            model: rawRes.model,
            resolvedModel,
            purpose,
            httpStatus: 200,
            errorCode: 'OK',
            safeMessage: schemaCorrectionUsed
              ? 'Structured inference passed validation after 1 bounded schema correction.'
              : semanticCorrectionUsed
                ? 'Structured inference passed schema, semantic, and security validation after 1 bounded correction.'
                : 'Structured inference succeeded and passed schema and semantic validation.',
            requestId: params.requestId,
            configuredTimeoutMs: attemptTimeoutMs,
            durationMs: attemptDurationMs,
            finishReason: rawRes.finishReason,
            timestamp: new Date().toISOString(),
            outcome: 'succeeded',
            attemptKind,
          };
          attempts.push(okAttempt);
          pushAttemptHistory(record, okAttempt);

          return {
            ok: true,
            data: finalData,
            providerId: record.adapter.id,
            providerName: record.adapter.name,
            model: rawRes.model,
            resolvedModel,
            latencyMs: rawRes.latencyMs,
            totalWorkflowDurationMs,
            retryCount,
            tokenUsage: rawRes.tokenUsage,
            fallbackAttempts,
            attempts,
            semanticValidation: semanticSummary,
          };
        } catch (err) {
          const attemptDurationMs = Number((performance.now() - attemptStarted).toFixed(1));
          const classified = classifyProviderError(err, {
            userCancelled: Boolean(params.signal?.aborted),
          });
          const safeMsg = sanitizeErrorMessage(classified.message);

          if (classified.kind === 'user_cancelled') {
            const cancelAttempt: ProviderAttemptDiagnostic = {
              providerId: id,
              providerName: record.adapter.name,
              model: record.adapter.getModelName(),
              purpose,
              errorCode: 'USER_CANCELLED',
              safeMessage: 'Request was cancelled by the user.',
              requestId: params.requestId,
              configuredTimeoutMs: attemptTimeoutMs,
              durationMs: attemptDurationMs,
              timestamp: new Date().toISOString(),
              outcome: 'failed',
              attemptKind,
            };
            attempts.push(cancelAttempt);
            return {
              ok: false,
              error: 'AI interpretation was cancelled by the user.',
              errorCode: 'USER_CANCELLED',
              cancelled: true,
              degradedMode: true,
              attempts,
              totalWorkflowDurationMs: elapsedWorkflowMs(),
              retryCount,
              fallbackAttempts,
              validationFailed,
            };
          }

          this.recordCapabilityFailure(record, purpose, classified, {
            safeMessage: safeMsg,
            actualDurationMs: attemptDurationMs,
            configuredTimeoutMs: attemptTimeoutMs,
            totalWorkflowDurationMs: elapsedWorkflowMs(),
            requestId: params.requestId,
          });

          const failAttempt: ProviderAttemptDiagnostic = {
            providerId: id,
            providerName: record.adapter.name,
            model: record.adapter.getModelName(),
            purpose,
            httpStatus: classified.statusCode,
            errorCode: classified.errorCode,
            safeMessage: safeMsg,
            requestId: params.requestId,
            configuredTimeoutMs: attemptTimeoutMs,
            durationMs: attemptDurationMs,
            validationPath: classified.validationPath ?? classified.schemaDiagnostics?.validationPath,
            schemaDiagnostics: classified.schemaDiagnostics,
            finishReason: classified.schemaDiagnostics?.finishReason,
            timestamp: new Date().toISOString(),
            outcome: 'failed',
            attemptKind,
          };
          attempts.push(failAttempt);
          pushAttemptHistory(record, failAttempt);

          // Never retry permanent errors, schema/semantic failures (already handled via 1 bounded correction),
          // provider timeouts, or rate limits with long Retry-After / available fallbacks.
          const hasFallbackRemaining = orderedIds.indexOf(id) < orderedIds.length - 1;
          const isLongRateLimit =
            classified.kind === 'rate_limited' &&
            ((classified.retryAfterMs ?? 0) > 1500 || hasFallbackRemaining);

          const shouldRetrySameProvider =
            classified.retryable &&
            classified.kind !== 'provider_timeout' &&
            !isLongRateLimit &&
            retryIndex < this.maxRetriesPerProvider;

          if (!shouldRetrySameProvider) {
            break;
          }

          const jitter = Math.floor(Math.random() * 180);
          const backoffMs = Math.min(
            2500,
            classified.retryAfterMs ?? 350 * Math.pow(2, retryIndex) + jitter
          );

          if (Date.now() + backoffMs + minViableBudgetMs >= deadlineMs) {
            break;
          }

          try {
            await this.sleepFn(backoffMs, params.signal);
          } catch {
            return {
              ok: false,
              error: 'AI interpretation was cancelled by the user.',
              errorCode: 'USER_CANCELLED',
              cancelled: true,
              degradedMode: true,
              attempts,
              totalWorkflowDurationMs: elapsedWorkflowMs(),
              retryCount,
              fallbackAttempts,
              validationFailed,
            };
          }

          retryCount += 1;
          retryIndex += 1;
        }
      }
    }

    if (!triedAnyConfigured) {
      return {
        ok: false,
        error:
          'No AI providers are configured on the server. Deterministic graph and simulation results remain fully operational.',
        errorCode: 'NO_PROVIDERS_CONFIGURED',
        degradedMode: true,
        attempts,
        totalWorkflowDurationMs: elapsedWorkflowMs(),
        retryCount,
        fallbackAttempts,
        validationFailed,
      };
    }

    const lastAttempt = attempts[attempts.length - 1];
    const lastReason = lastAttempt?.safeMessage ?? 'All configured AI providers failed.';
    return {
      ok: false,
      error: `AI interpretation unavailable across ${attempts.length} attempt(s): ${lastReason}`,
      errorCode: lastAttempt?.errorCode ?? 'ALL_PROVIDERS_FAILED',
      degradedMode: true,
      attempts,
      totalWorkflowDurationMs: elapsedWorkflowMs(),
      retryCount,
      fallbackAttempts,
      validationFailed,
    };
  }
}

export const aiGateway = new AiGateway();
