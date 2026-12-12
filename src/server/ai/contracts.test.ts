import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArchitectureExtractionSchema,
  PURPOSE_CONTRACTS,
  StructuredProbeSchema,
  buildSafeSchemaDiagnostics,
  getProviderTimeoutForPurpose,
  getPurposeContract,
  isTruncatedFinishReason,
} from './contracts';
import { toGeminiResponseSchema } from './providers';
import { SimulationInterpretationSchema } from './types';

function makeValidSimulationPayload() {
  return {
    executiveSummary:
      'Decoupling Backend Core from Authentication Provider reduces heuristic severity from 75 to 65 while keeping Web Frontend exposed.',
    severityDeltaExplanation:
      'Removing one direct edge drops structural heuristic severity by 10 points. Heuristic scores are not statistical failure probabilities.',
    entityConsequences: [
      {
        entityName: 'Backend Core Service',
        changeCategory: 'shielded' as const,
        impactSummary: 'Shielded from synchronous authentication dependency failures.',
        dependencyBasis: 'Removed edge Backend Core Service -> Authentication Provider',
      },
    ],
    remainingRisks: ['Web Frontend login still depends directly on Authentication Provider.'],
    mitigationRecommendations: [
      {
        title: 'Cache Public JWKS Keys',
        action: 'Cache public JWKS keys for validating unexpired JWT signatures with strict exp/iss/aud checks.',
        targetEntityNames: ['API Gateway'],
        expectedEffect: 'Reduces synchronous calls during short IdP latency spikes.',
      },
    ],
    missingInformation: ['No verified failover drill for JWKS rotation under load.'],
    assumptions: ['API Gateway enforces strict JWT expiration and signature verification.'],
    uncertaintyAndLimitations:
      'Structural topology scores do not model runtime traffic spikes or external provider SLAs.',
  };
}

test('purpose-specific contracts separate basic probe, structured JSON probe, simulation, and architecture extraction', () => {
  const basic = getPurposeContract('basic_connectivity');
  const structured = getPurposeContract('structured_json_probe');
  const sim = getPurposeContract('interpret_simulation');
  const arch = getPurposeContract('architecture_extraction');

  assert.equal(basic.responseMode, 'text');
  assert.equal(basic.requiredTopLevelFields.length, 0);

  assert.equal(structured.responseMode, 'json');
  assert.deepEqual(structured.requiredTopLevelFields, ['ok']);
  assert.ok(structured.budget.defaultTimeoutMs < sim.budget.defaultTimeoutMs);
  assert.ok(structured.budget.maxOutputTokens < sim.budget.maxOutputTokens);

  assert.ok(sim.requiredTopLevelFields.includes('missingInformation'));
  assert.ok(sim.requiredTopLevelFields.includes('assumptions'));
  assert.ok(sim.budget.workflowBudgetMs >= 40_000);
  assert.equal(sim.budget.allowSchemaCorrectionRetry, true);

  assert.ok(arch.requiredTopLevelFields.includes('components'));
  assert.ok(arch.requiredTopLevelFields.includes('dependencies'));
  assert.ok(ArchitectureExtractionSchema.safeParse({
    summary: 'Modular Express + React full-stack web application architecture.',
    repositoryDomain: 'software_infrastructure',
    components: [
      { name: 'Express API Server', type: 'service', criticality: 'critical', sourcePath: 'server.ts', description: 'Main API server.' },
    ],
    dependencies: [
      { sourceName: 'React SPA', targetName: 'Express API Server', type: 'communicates_with', criticality: 'high', evidenceHint: 'fetch /api/*' },
    ],
    unverifiedAssumptions: ['Production reverse proxy terminates TLS.'],
  }).success);

  // Provider-specific timeout isolation across purposes
  assert.ok(getProviderTimeoutForPurpose('basic_connectivity', 'groq') < getProviderTimeoutForPurpose('interpret_simulation', 'groq'));
  assert.ok(getProviderTimeoutForPurpose('interpret_simulation', 'openrouter') > getProviderTimeoutForPurpose('interpret_simulation', 'groq'));
});

test('missing missingInformation field fails strict validation and yields safe diagnostic metadata without inserting empty arrays', () => {
  const payload = makeValidSimulationPayload() as Record<string, unknown>;
  delete payload.missingInformation;

  const parsed = SimulationInterpretationSchema.safeParse(payload);
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    const diag = buildSafeSchemaDiagnostics({
      expectedFields: PURPOSE_CONTRACTS.interpret_simulation.requiredTopLevelFields,
      parsedJson: payload,
      zodError: parsed.error,
      finishReason: 'stop',
    });
    assert.equal(diag.validationPath, 'missingInformation');
    assert.deepEqual(diag.metadata.missingFields, ['missingInformation']);
    assert.equal(diag.metadata.truncated, false);
    assert.ok(diag.metadata.returnedFields?.includes('executiveSummary'));
    assert.ok(diag.correctiveInstruction.includes('missingInformation'));
  }
});

test('incorrect field type for missingInformation fails strict validation cleanly', () => {
  const payload = {
    ...makeValidSimulationPayload(),
    missingInformation: 'No missing information found',
  };

  const parsed = SimulationInterpretationSchema.safeParse(payload);
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    const diag = buildSafeSchemaDiagnostics({
      expectedFields: PURPOSE_CONTRACTS.interpret_simulation.requiredTopLevelFields,
      parsedJson: payload,
      zodError: parsed.error,
      finishReason: 'stop',
    });
    assert.equal(diag.validationPath, 'missingInformation');
    assert.equal(diag.metadata.missingFields?.length, 0);
    assert.ok(diag.summaryMessage.includes('missingInformation'));
  }
});

test('valid empty arrays for missingInformation and assumptions are accepted when explicitly returned', () => {
  const payload = {
    ...makeValidSimulationPayload(),
    missingInformation: [],
    assumptions: [],
  };

  const parsed = SimulationInterpretationSchema.safeParse(payload);
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.deepEqual(parsed.data.missingInformation, []);
    assert.deepEqual(parsed.data.assumptions, []);
  }
});

test('truncation detection identifies length and MAX_TOKENS finish reasons and converts JSON schema for Gemini', () => {
  assert.equal(isTruncatedFinishReason('length'), true);
  assert.equal(isTruncatedFinishReason('MAX_TOKENS'), true);
  assert.equal(isTruncatedFinishReason('stop'), false);

  assert.equal(StructuredProbeSchema.safeParse({ ok: true }).success, true);
  assert.equal(StructuredProbeSchema.safeParse({ ok: 'yes' }).success, false);

  const geminiSchema = toGeminiResponseSchema(PURPOSE_CONTRACTS.interpret_simulation.jsonSchema!);
  assert.equal(geminiSchema.type, 'OBJECT');
  assert.ok(Array.isArray(geminiSchema.required));
  assert.ok(geminiSchema.required?.includes('missingInformation'));
});
