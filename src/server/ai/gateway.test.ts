import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { AiGateway } from './gateway';
import {
  DEFAULT_PROVIDER_PRIORITY,
  extractCloudflareResponseText,
  isAllowedOpenRouterFreeModel,
  parseCloudflareErrorEnvelope,
} from './providers';
import {
  type AiProviderAdapter,
  type ProviderGenerationRequest,
  type ProviderGenerationResponse,
  SimulationInterpretationSchema,
  classifyProviderError,
  parseRetryAfterMs,
} from './types';

const SampleSchema = z.object({
  summary: z.string().min(5),
  items: z.array(z.string()).max(5),
});

class StubProvider implements AiProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly isLocalAdapter: boolean;
  calls = 0;
  private readonly configured: boolean;
  private readonly handler: (req: ProviderGenerationRequest, callIndex: number) => Promise<ProviderGenerationResponse>;

  constructor(
    id: string,
    configured: boolean,
    handler: (req: ProviderGenerationRequest, callIndex: number) => Promise<ProviderGenerationResponse>,
    isLocalAdapter = false
  ) {
    this.id = id;
    this.name = `Stub ${id}`;
    this.configured = configured;
    this.handler = handler;
    this.isLocalAdapter = isLocalAdapter;
  }

  isConfigured(): boolean {
    return this.configured;
  }

  getModelName(): string {
    return `${this.id}-model`;
  }

  async generateStructuredJson(req: ProviderGenerationRequest): Promise<ProviderGenerationResponse> {
    this.calls += 1;
    return this.handler(req, this.calls);
  }
}

test('default provider priority matches Groq -> OpenRouter -> Cloudflare -> Gemini', () => {
  assert.deepEqual(DEFAULT_PROVIDER_PRIORITY.slice(0, 4), [
    'groq',
    'openrouter',
    'cloudflare',
    'gemini',
  ]);
});

test('classifies permanent auth errors as non-retryable and HTTP 429 as retryable', () => {
  const authErr = classifyProviderError(Object.assign(new Error('API_KEY_INVALID'), { status: 401 }));
  assert.equal(authErr.kind, 'auth_invalid');
  assert.equal(authErr.retryable, false);
  assert.equal(authErr.fallbackEligible, true);

  const rateErr = classifyProviderError(
    Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429, retryAfterMs: 1200 })
  );
  assert.equal(rateErr.kind, 'rate_limited');
  assert.equal(rateErr.retryable, true);
  assert.equal(rateErr.retryAfterMs, 1200);

  assert.equal(parseRetryAfterMs('3'), 3000);
});

test('Cloudflare adapter safely serializes JSON object responses and extracts error envelopes without [object Object]', () => {
  const objPayload = {
    success: true,
    result: { response: { ok: true, summary: 'Structured object directly from CF' } },
  };
  const extracted = extractCloudflareResponseText(objPayload);
  assert.equal(extracted.includes('[object Object]'), false);
  assert.deepEqual(JSON.parse(extracted), { ok: true, summary: 'Structured object directly from CF' });

  const errorEnvelope = {
    success: false,
    errors: [{ code: 7003, message: 'Could not route to model endpoint' }],
    messages: [],
  };
  const parsedErr = parseCloudflareErrorEnvelope(errorEnvelope, 400);
  assert.equal(parsedErr.code, 'CF_7003');
  assert.equal(parsedErr.message, 'Could not route to model endpoint');
  assert.equal(parsedErr.message.includes('[object Object]'), false);
});

test('OpenRouter free-model guard permits openrouter/free and :free suffix and rejects paid models', () => {
  assert.equal(isAllowedOpenRouterFreeModel('openrouter/free'), true);
  assert.equal(isAllowedOpenRouterFreeModel('meta-llama/llama-3.3-70b-instruct:free'), true);
  assert.equal(isAllowedOpenRouterFreeModel('openai/gpt-4o'), false);
  assert.equal(isAllowedOpenRouterFreeModel('anthropic/claude-3.5-sonnet'), false);
});

test('eligible Groq failure triggers controlled OpenRouter fallback and records resolvedModel', async () => {
  const groq = new StubProvider('groq', true, async () => {
    throw Object.assign(new Error('Groq upstream 503 overloaded'), { status: 503 });
  });
  const openrouter = new StubProvider('openrouter', true, async () => ({
    text: JSON.stringify({ summary: 'Valid OpenRouter fallback summary', items: ['shielded'] }),
    model: 'openrouter/free',
    resolvedModel: 'meta-llama/llama-3.3-70b-instruct:free',
    latencyMs: 42,
  }));
  const unconfiguredLocal = new StubProvider('ollama', false, async () => {
    throw new Error('Should never be called');
  }, true);

  const gateway = new AiGateway({
    adapters: [groq, openrouter, unconfiguredLocal],
    defaultOrder: ['groq', 'openrouter', 'ollama'],
    maxRetriesPerProvider: 1,
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    requestId: 'req_test_fallback',
  });

  assert.equal(outcome.ok, true);
  assert.equal(unconfiguredLocal.calls, 0);
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'openrouter');
    assert.equal(outcome.resolvedModel, 'meta-llama/llama-3.3-70b-instruct:free');
    assert.equal(outcome.fallbackAttempts, 1);
    assert.ok(outcome.attempts.some((a) => a.providerId === 'groq' && a.outcome === 'failed'));
    assert.ok(outcome.attempts.some((a) => a.providerId === 'openrouter' && a.outcome === 'succeeded'));
  }
});

test('provider-specific timeout falls back to next provider without cancelling subsequent attempts', async () => {
  const slowPrimary = new StubProvider('groq', true, async (req) => {
    return new Promise((_resolve, reject) => {
      req.signal?.addEventListener('abort', () => {
        const abortErr = new Error('This operation was aborted');
        abortErr.name = 'AbortError';
        reject(abortErr);
      });
    });
  });

  let backupSignalAbortedAtStart = true;
  const fastBackup = new StubProvider('openrouter', true, async (req) => {
    backupSignalAbortedAtStart = Boolean(req.signal?.aborted);
    return {
      text: JSON.stringify({ summary: 'Completed after primary timeout', items: ['ok'] }),
      model: 'openrouter/free',
      resolvedModel: 'qwen/qwen3-32b:free',
      latencyMs: 15,
    };
  });

  const gateway = new AiGateway({
    adapters: [slowPrimary, fastBackup],
    defaultOrder: ['groq', 'openrouter'],
    perProviderTimeoutMs: 60,
    overallBudgetMs: 5000,
    maxRetriesPerProvider: 1,
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(backupSignalAbortedAtStart, false, 'Backup provider must receive a fresh non-aborted signal');
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'openrouter');
    assert.equal(outcome.fallbackAttempts, 1);
    assert.equal(outcome.attempts[0]?.errorCode, 'PROVIDER_TIMEOUT');
  }
});

test('explicit user cancellation terminates entire workflow immediately without fallback', async () => {
  const userController = new AbortController();
  const primary = new StubProvider('groq', true, async (req) => {
    return new Promise((_resolve, reject) => {
      setTimeout(() => userController.abort(), 20);
      req.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });
  const backup = new StubProvider('openrouter', true, async () => ({
    text: JSON.stringify({ summary: 'Should not run', items: [] }),
    model: 'openrouter/free',
    latencyMs: 10,
  }));

  const gateway = new AiGateway({
    adapters: [primary, backup],
    defaultOrder: ['groq', 'openrouter'],
    perProviderTimeoutMs: 5000,
    overallBudgetMs: 10000,
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    signal: userController.signal,
  });

  assert.equal(outcome.ok, false);
  assert.equal(backup.calls, 0, 'Backup provider must NOT run after explicit user cancellation');
  if (!outcome.ok) {
    assert.equal(outcome.cancelled, true);
    assert.equal(outcome.errorCode, 'USER_CANCELLED');
  }
});

test('invalid structured output is rejected safely and triggers failover after bounded schema correction', async () => {
  const badSchemaProvider = new StubProvider('groq', true, async () => ({
    text: JSON.stringify({ summary: 'Valid length summary', wrongField: true }),
    model: 'groq-bad',
    latencyMs: 12,
  }));
  const goodProvider = new StubProvider('openrouter', true, async () => ({
    text: JSON.stringify({ summary: 'Schema validated response', items: ['a', 'b'] }),
    model: 'openrouter/free',
    resolvedModel: 'deepseek/deepseek-r1:free',
    latencyMs: 18,
  }));

  const gateway = new AiGateway({
    adapters: [badSchemaProvider, goodProvider],
    defaultOrder: ['groq', 'openrouter'],
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    requiredTopLevelFields: ['summary', 'items'],
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(badSchemaProvider.calls, 2, 'Primary provider gets initial + at most 1 bounded schema correction');
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'openrouter');
    assert.equal(outcome.attempts[0]?.errorCode, 'SCHEMA_VALIDATION_FAILED');
    assert.equal(outcome.attempts[1]?.attemptKind, 'schema_correction');
    assert.equal(outcome.attempts[2]?.attemptKind, 'fallback');
  }
});

test('opens transport circuit breaker after consecutive transient failures and enters degraded mode cleanly', async () => {
  const flaky = new StubProvider('flaky', true, async () => {
    throw Object.assign(new Error('Service unavailable'), { status: 503 });
  });

  const gateway = new AiGateway({
    adapters: [flaky],
    maxRetriesPerProvider: 1,
    circuitBreakerThreshold: 2,
    circuitBreakerCooldownMs: 30_000,
    sleepFn: async () => {},
  });

  const first = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });
  assert.equal(first.ok, false);
  assert.equal(flaky.calls, 2);

  const second = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });
  assert.equal(second.ok, false);
  assert.equal(flaky.calls, 2);
  if (!second.ok) {
    assert.equal(second.degradedMode, true);
    assert.ok(second.attempts.some((a) => a.errorCode === 'CIRCUIT_OPEN'));
  }
});

test('SimulationInterpretationSchema validates complete simulation interpretation and records verification stage', async () => {
  let receivedJsonSchema = false;
  const groqSim = new StubProvider('groq', true, async (req) => {
    receivedJsonSchema = Boolean(req.jsonSchema?.required?.includes('missingInformation'));
    return {
      text: JSON.stringify({
        executiveSummary:
          'Decoupling Backend Core from Authentication Provider shields two critical services and drops the heuristic severity score from 75 to 65.',
        severityDeltaExplanation:
          'Removing the synchronous Backend Core dependency eliminates one direct propagation path and reduces Gateway edge criticality. This 10-point drop is a structural heuristic delta, not a statistical outage probability.',
        entityConsequences: [
          {
            entityName: 'Backend Core Service',
            changeCategory: 'shielded',
            impactSummary: 'No longer directly impacted by synchronous identity provider failures.',
            dependencyBasis: 'Removed edge Backend Core Service -> Authentication Provider',
          },
          {
            entityName: 'Web Frontend',
            changeCategory: 'persisting',
            impactSummary: 'Still relies directly on Authentication Provider for user login.',
            dependencyBasis: 'Web Frontend --authenticates_through--> Authentication Provider',
          },
        ],
        remainingRisks: ['Web Frontend login remains exposed during IdP outages.'],
        mitigationRecommendations: [
          {
            title: 'Extend JWKS Cache Grace Window',
            action: 'Configure stale-while-revalidate signing key verification at API Gateway.',
            targetEntityNames: ['API Gateway', 'Web Frontend'],
            expectedEffect: 'Preserves active user sessions during short identity provider disruptions.',
          },
        ],
        missingInformation: ['No chaos test verifying 15-minute JWKS TTL behavior.'],
        assumptions: ['Existing user JWTs remain accepted while signing keys stay cached.'],
        uncertaintyAndLimitations:
          'Heuristic structural scores reflect modeled topology only and cannot predict runtime traffic spikes or external IdP SLA incidents.',
      }),
      model: 'openai/gpt-oss-20b',
      resolvedModel: 'openai/gpt-oss-20b',
      finishReason: 'stop',
      latencyMs: 310,
    };
  });

  const gateway = new AiGateway({
    adapters: [groqSim],
    defaultOrder: ['groq'],
  });

  const outcome = await gateway.executeStructured({
    schema: SimulationInterpretationSchema,
    task: 'interpret_simulation',
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(receivedJsonSchema, true, 'Native jsonSchema requiring missingInformation must be forwarded to adapter');
  const health = gateway.getProviderHealth()[0];
  assert.equal(health.verification.credentialsConfigured, true);
  assert.equal(health.verification.basicInferenceVerified, true);
  assert.equal(health.verification.structuredOutputVerified, true);
  assert.equal(health.verification.simulationInterpretationVerified, true);
  assert.equal(health.capabilities.simulationInterpretation.status, 'operational');
});

test('HTTP 504 DEADLINE_EXCEEDED fails over immediately without retrying slow provider', async () => {
  const slowGemini = new StubProvider('gemini', true, async () => {
    throw Object.assign(new Error('HTTP 504 DEADLINE_EXCEEDED'), { status: 504 });
  });
  const fastGroq = new StubProvider('groq', true, async () => ({
    text: JSON.stringify({ summary: 'Fast Groq response after 504', items: ['ok'] }),
    model: 'openai/gpt-oss-20b',
    latencyMs: 85,
  }));

  const gateway = new AiGateway({
    adapters: [slowGemini, fastGroq],
    defaultOrder: ['gemini', 'groq'],
    maxRetriesPerProvider: 2,
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(slowGemini.calls, 1, 'HTTP 504 must NOT retry the same slow provider');
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'groq');
    assert.equal(outcome.fallbackAttempts, 1);
    assert.equal(outcome.attempts[0]?.attemptKind, 'initial');
    assert.equal(outcome.attempts[1]?.attemptKind, 'fallback');
  }
});

test('bounded semantic correction retries once with feedback and succeeds when repaired', async () => {
  const groq = new StubProvider('groq', true, async (_req, callIndex) => {
    if (callIndex === 1) {
      return {
        text: JSON.stringify({ summary: 'Unsafe draft mentioning ghost node', items: ['ghost'] }),
        model: 'openai/gpt-oss-20b',
        latencyMs: 40,
      };
    }
    return {
      text: JSON.stringify({ summary: 'Grounded safe repaired summary', items: ['real-node'] }),
      model: 'openai/gpt-oss-20b',
      latencyMs: 45,
    };
  });

  const gateway = new AiGateway({
    adapters: [groq],
    defaultOrder: ['groq'],
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    semanticValidator: (data, correctionApplied) => {
      if (data.items.includes('ghost')) {
        return {
          valid: false,
          errorKind: 'semantic_invalid',
          errorCode: 'SEMANTIC_VALIDATION_FAILED',
          violationsMessage: 'Entity ghost does not exist.',
          correctiveInstruction: 'Remove ghost and only reference real-node.',
          summary: { passed: false, correctionApplied },
        };
      }
      return { valid: true, summary: { passed: true, correctionApplied } };
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(groq.calls, 2);
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'groq');
    assert.equal(outcome.fallbackAttempts, 0);
    assert.equal(outcome.attempts.length, 2);
    assert.equal(outcome.attempts[0]?.outcome, 'failed');
    assert.equal(outcome.attempts[0]?.errorCode, 'SEMANTIC_VALIDATION_FAILED');
    assert.equal(outcome.attempts[1]?.attemptKind, 'semantic_correction');
    assert.equal(outcome.attempts[1]?.outcome, 'succeeded');
    const summary = outcome.semanticValidation as { correctionApplied?: boolean; passed?: boolean } | undefined;
    assert.equal(summary?.correctionApplied, true);
    assert.equal(summary?.passed, true);
  }
});

test('repeated security rejection falls back cleanly to next provider without infinite loop', async () => {
  const unsafeGroq = new StubProvider('groq', true, async () => ({
    text: JSON.stringify({ summary: 'Accept expired JWTs for 15 minutes', items: ['unsafe'] }),
    model: 'openai/gpt-oss-20b',
    latencyMs: 30,
  }));
  const safeCloudflare = new StubProvider('cloudflare', true, async () => ({
    text: JSON.stringify({ summary: 'Use bounded JWKS cache for valid non-expired tokens', items: ['safe'] }),
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    latencyMs: 60,
  }));

  const gateway = new AiGateway({
    adapters: [unsafeGroq, safeCloudflare],
    defaultOrder: ['groq', 'cloudflare'],
    sleepFn: async () => {},
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    semanticValidator: (data, correctionApplied) => {
      if (data.items.includes('unsafe')) {
        return {
          valid: false,
          errorKind: 'security_rejected',
          errorCode: 'SECURITY_VALIDATION_REJECTED',
          violationsMessage: 'Recommending expired JWT acceptance is unsafe.',
          correctiveInstruction: 'Never recommend accepting expired JWTs.',
          summary: { passed: false, correctionApplied },
        };
      }
      return { valid: true, summary: { passed: true, correctionApplied } };
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(unsafeGroq.calls, 2, 'Primary provider gets initial + at most 1 bounded semantic correction');
  assert.equal(safeCloudflare.calls, 1);
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'cloudflare');
    assert.equal(outcome.fallbackAttempts, 1);
    assert.equal(outcome.attempts[0]?.errorCode, 'SECURITY_VALIDATION_REJECTED');
    assert.equal(outcome.attempts[1]?.attemptKind, 'semantic_correction');
    assert.equal(outcome.attempts[2]?.attemptKind, 'fallback');
    assert.equal(outcome.attempts[2]?.outcome, 'succeeded');
  }
});

test('explicit pin:<providerId> places pinned provider first while auto uses default order', async () => {
  const groq = new StubProvider('groq', true, async () => ({
    text: JSON.stringify({ summary: 'Groq auto winner', items: ['g'] }),
    model: 'groq-m',
    latencyMs: 20,
  }));
  const cloudflare = new StubProvider('cloudflare', true, async () => ({
    text: JSON.stringify({ summary: 'Cloudflare pinned winner', items: ['c'] }),
    model: 'cf-m',
    latencyMs: 25,
  }));

  const gateway = new AiGateway({
    adapters: [groq, cloudflare],
    defaultOrder: ['groq', 'cloudflare'],
  });

  const autoRes = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    preferredProviderId: 'auto',
  });
  assert.equal(autoRes.ok, true);
  if (autoRes.ok) assert.equal(autoRes.providerId, 'groq');

  const pinnedRes = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
    preferredProviderId: 'pin:cloudflare',
  });
  assert.equal(pinnedRes.ok, true);
  if (pinnedRes.ok) assert.equal(pinnedRes.providerId, 'cloudflare');
});

test('bounded schema correction repairs omitted missingInformation on attempt 2 with explicit field feedback', async () => {
  let secondPromptSawMissingField = false;
  const groq = new StubProvider('groq', true, async (req, callIndex) => {
    const base = {
      executiveSummary: 'Decoupling reduces heuristic severity from 75 to 65 while preserving core gateway checks.',
      severityDeltaExplanation: 'Structural heuristic severity drops by 10 points (not statistical probability).',
      entityConsequences: [
        {
          entityName: 'Backend Core Service',
          changeCategory: 'shielded',
          impactSummary: 'Shielded from Auth Provider failure.',
          dependencyBasis: 'Removed edge Backend Core Service -> Auth Provider',
        },
      ],
      remainingRisks: ['Web Frontend still authenticates directly through Auth Provider.'],
      mitigationRecommendations: [
        {
          title: 'Cache Public JWKS Keys',
          action: 'Cache public JWKS keys for validating valid unexpired tokens.',
          targetEntityNames: ['API Gateway'],
          expectedEffect: 'Reduces IdP load during brief spikes.',
        },
      ],
      assumptions: ['Strict signature and exp verification remains enabled.'],
      uncertaintyAndLimitations: 'Heuristic topology analysis does not model runtime latency spikes.',
    };

    if (callIndex === 1) {
      // Omit missingInformation on first attempt
      return {
        text: JSON.stringify(base),
        model: 'openai/gpt-oss-20b',
        finishReason: 'stop',
        latencyMs: 40,
      };
    }

    secondPromptSawMissingField = req.userPrompt.includes('missingInformation');
    return {
      text: JSON.stringify({ ...base, missingInformation: [] }),
      model: 'openai/gpt-oss-20b',
      finishReason: 'stop',
      latencyMs: 42,
    };
  });

  const gateway = new AiGateway({
    adapters: [groq],
    defaultOrder: ['groq'],
  });

  const outcome = await gateway.executeStructured({
    schema: SimulationInterpretationSchema,
    task: 'interpret_simulation',
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(groq.calls, 2);
  assert.equal(secondPromptSawMissingField, true);
  if (outcome.ok) {
    assert.equal(outcome.attempts[0]?.errorCode, 'SCHEMA_VALIDATION_FAILED');
    assert.equal(outcome.attempts[0]?.validationPath, 'missingInformation');
    assert.deepEqual(outcome.attempts[0]?.schemaDiagnostics?.missingFields, ['missingInformation']);
    assert.equal(outcome.attempts[1]?.attemptKind, 'schema_correction');
    assert.equal(outcome.attempts[1]?.outcome, 'succeeded');
    assert.deepEqual(outcome.data.missingInformation, []);
  }
});

test('output truncation (finishReason=length) is explicitly classified as OUTPUT_TRUNCATED and triggers fallback', async () => {
  const truncatedPrimary = new StubProvider('groq', true, async () => ({
    text: '{"summary": "Truncated mid JSON...',
    model: 'openai/gpt-oss-20b',
    finishReason: 'length',
    latencyMs: 35,
  }));
  const healthyBackup = new StubProvider('openrouter', true, async () => ({
    text: JSON.stringify({ summary: 'Complete concise fallback response', items: ['ok'] }),
    model: 'openrouter/free',
    resolvedModel: 'qwen/qwen3-32b:free',
    finishReason: 'stop',
    latencyMs: 48,
  }));

  const gateway = new AiGateway({
    adapters: [truncatedPrimary, healthyBackup],
    defaultOrder: ['groq', 'openrouter'],
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    requiredTopLevelFields: ['summary', 'items'],
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, true);
  assert.equal(truncatedPrimary.calls, 1);
  if (outcome.ok) {
    assert.equal(outcome.providerId, 'openrouter');
    assert.equal(outcome.attempts[0]?.errorCode, 'OUTPUT_TRUNCATED');
    assert.equal(outcome.attempts[0]?.schemaDiagnostics?.truncated, true);
    assert.equal(outcome.attempts[1]?.attemptKind, 'fallback');
  }
});

test('diagnostic probes isolate basic and structured schemas and failed simulation never erases basic/JSON health', async () => {
  const groq = new StubProvider('groq', true, async (req) => {
    if (req.purpose === 'basic_connectivity') {
      return { text: 'OK', model: 'openai/gpt-oss-20b', finishReason: 'stop', latencyMs: 18 };
    }
    if (req.purpose === 'structured_json_probe') {
      return { text: '{"ok": true}', model: 'openai/gpt-oss-20b', finishReason: 'stop', latencyMs: 24 };
    }
    // Fail complex simulation with missing field
    return { text: '{"executiveSummary": "Incomplete simulation object only"}', model: 'openai/gpt-oss-20b', finishReason: 'stop', latencyMs: 30 };
  });

  const gateway = new AiGateway({
    adapters: [groq],
    defaultOrder: ['groq'],
    circuitBreakerThreshold: 2,
  });

  // 1. Run basic connectivity probe
  const basicHealth = await gateway.testProvider('groq', 'req_basic', 'basic');
  assert.equal(basicHealth.capabilities.basicConnectivity.status, 'operational');
  assert.equal(basicHealth.capabilities.structuredJson.status, 'not_yet_verified');
  assert.equal(basicHealth.capabilities.simulationInterpretation.status, 'not_yet_verified');

  // 2. Run structured JSON probe
  const structHealth = await gateway.testProvider('groq', 'req_struct', 'structured');
  assert.equal(structHealth.capabilities.basicConnectivity.status, 'operational');
  assert.equal(structHealth.capabilities.structuredJson.status, 'operational');
  assert.equal(structHealth.capabilities.simulationInterpretation.status, 'not_yet_verified');

  // 3. Fail full simulation twice -> must NOT erase verified basic/JSON capabilities or open transport circuit breaker
  await gateway.testProvider('groq', 'req_sim_1', 'full_simulation');
  const afterSimFail = await gateway.testProvider('groq', 'req_sim_2', 'full_simulation');

  assert.equal(afterSimFail.capabilities.basicConnectivity.status, 'operational');
  assert.equal(afterSimFail.capabilities.basicConnectivity.verified, true);
  assert.equal(afterSimFail.capabilities.structuredJson.status, 'operational');
  assert.equal(afterSimFail.capabilities.structuredJson.verified, true);
  assert.equal(afterSimFail.capabilities.simulationInterpretation.status, 'purpose_failed');
  assert.equal(afterSimFail.status, 'purpose_failed');
  assert.equal(afterSimFail.circuitBreakerState, 'degraded_purpose');
  assert.equal(afterSimFail.circuitOpenUntil, null, 'Schema failures must NOT open the global transport circuit breaker');
});

test('overall workflow budget enforcement stops cleanly without starving fallback provider and preserves degradedMode', async () => {
  const slowPrimary = new StubProvider('groq', true, async (req) => {
    return new Promise((_resolve, reject) => {
      req.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted by timeout');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });
  const backup = new StubProvider('gemini', true, async () => ({
    text: JSON.stringify({ summary: 'Should be skipped because workflow budget expired', items: [] }),
    model: 'gemini-4-hydrogen',
    latencyMs: 10,
  }));

  const gateway = new AiGateway({
    adapters: [slowPrimary, backup],
    defaultOrder: ['groq', 'gemini'],
    perProviderTimeoutMs: 120,
    overallBudgetMs: 140,
  });

  const outcome = await gateway.executeStructured({
    schema: SampleSchema,
    systemInstruction: 'sys',
    userPrompt: 'prompt',
    jsonSchemaDescription: '{}',
  });

  assert.equal(outcome.ok, false);
  assert.equal(backup.calls, 0, 'Must not starve fallback provider when remaining budget < minViableBudgetMs');
  if (!outcome.ok) {
    assert.equal(outcome.degradedMode, true);
    assert.equal(outcome.errorCode, 'WORKFLOW_DEADLINE_EXCEEDED');
    assert.ok(outcome.attempts.some((a) => a.providerId === 'gemini' && a.outcome === 'skipped'));
  }
});


