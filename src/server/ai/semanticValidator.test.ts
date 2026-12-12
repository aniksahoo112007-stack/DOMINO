import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoWorkspace } from '../../data/demoWorkspace';
import { compareScenarios } from '../../engine/simulationEngine';
import type { SimulationInterpretationData } from '../../types/domino';
import { validateSimulationInterpretationSemantics } from './semanticValidator';

function buildValidFixture(): {
  data: SimulationInterpretationData;
  ws: ReturnType<typeof createDemoWorkspace>;
  comp: ReturnType<typeof compareScenarios>;
} {
  const ws = createDemoWorkspace();
  const comp = compareScenarios(
    {
      entities: ws.entities,
      relationships: ws.relationships,
      evidence: ws.evidence,
      assumptions: ws.assumptions,
      constraints: ws.constraints,
    },
    ws.scenarios[0],
    ws.scenarios[1]
  );

  const data: SimulationInterpretationData = {
    executiveSummary:
      'Scenario B reduces structural severity by 10 points relative to Scenario A by decoupling Backend Core Service from Authentication Provider and lowering API Gateway dependency criticality.',
    severityDeltaExplanation:
      'The 10-point drop is a structural heuristic change (0-100, not a statistical probability) resulting from removing the direct Backend Core Service dependency and downgrading API Gateway criticality.',
    entityConsequences: [
      {
        entityName: 'Backend Core Service',
        changeCategory: 'shielded',
        impactSummary: 'No longer directly coupled to synchronous identity provider calls.',
        dependencyBasis: 'Direct edge Backend Core Service -> Authentication Provider was removed in Scenario B.',
      },
      {
        entityName: 'API Gateway',
        changeCategory: 'shielded',
        impactSummary: 'Criticality downgraded via JWKS failover cache while preserving strict token validation.',
        dependencyBasis: 'Edge API Gateway -> Authentication Provider remains active at medium criticality.',
      },
      {
        entityName: 'Web Frontend',
        changeCategory: 'persisting',
        impactSummary: 'Continues to authenticate directly against the identity provider.',
        dependencyBasis: 'Active edge Web Frontend -> Authentication Provider remains in Scenario B.',
      },
    ],
    remainingRisks: [
      'Unverified assumption regarding JWKS cache duration under full outage.',
    ],
    mitigationRecommendations: [
      {
        title: 'Cache Public JWKS Keys for Valid Unexpired Tokens',
        action:
          'Configure API Gateway to cache JWKS signing keys with controlled rotation while strictly enforcing JWT signature, expiry, issuer, and audience checks.',
        targetEntityNames: ['API Gateway', 'Authentication Provider'],
        expectedEffect: 'Preserves uninterrupted validation for valid, unexpired sessions without weakening security checks.',
      },
    ],
    missingInformation: ['No attached evidence for Authentication Provider -> Email Provider trigger.'],
    assumptions: ['Existing valid JWT sessions remain verifiable via cached JWKS for up to 15 minutes.'],
    uncertaintyAndLimitations:
      'Scores reflect deterministic structural heuristics (0-100), not statistical failure probabilities or unmodeled runtime latencies.',
  };

  return { data, ws, comp };
}

test('accepts grounded, security-safe simulation interpretation and marks auth mitigations for human security review', () => {
  const { data, ws, comp } = buildValidFixture();
  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, true);
  assert.equal(result.violations.length, 0);
  assert.equal(result.sanitizedData.mitigationRecommendations[0].securityReviewRequired, true);
  assert.ok(result.summary.securityNotices.length > 0);
});

test('rejects nonexistent entity references in entityConsequences and mitigations', () => {
  const { data, ws, comp } = buildValidFixture();
  data.entityConsequences.push({
    entityName: 'Phantom Billing Microservice',
    changeCategory: 'persisting',
    impactSummary: 'Hallucinated service impact.',
    dependencyBasis: 'Invented path.',
  });

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'UNKNOWN_ENTITY_REFERENCE'));
});

test('rejects describing a removed relationship as still active in Scenario B', () => {
  const { data, ws, comp } = buildValidFixture();
  data.entityConsequences[0].dependencyBasis =
    'Backend Core Service still depends on Authentication Provider and remains active in Scenario B.';

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'REMOVED_RELATIONSHIP_MISREPRESENTED'));
});

test('rejects falsely claiming an active relationship was removed in Scenario B', () => {
  const { data, ws, comp } = buildValidFixture();
  data.entityConsequences[1].dependencyBasis =
    'Removal of the path Authentication Provider -> API Gateway eliminates the edge.';

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'ACTIVE_RELATIONSHIP_MISREPRESENTED_AS_REMOVED'));
});

test('rejects fabricated evidence IDs not present in workspace knowledge base', () => {
  const { data, ws, comp } = buildValidFixture();
  data.executiveSummary += ' Verified by evidence record ev-fabricated-999.';

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'FABRICATED_EVIDENCE_REFERENCE'));
});

test('rejects unsafe authentication mitigation recommending acceptance of expired JWTs', () => {
  const { data, ws, comp } = buildValidFixture();
  data.mitigationRecommendations.push({
    title: 'Implement Expired JWT Grace Period',
    action: 'Configure API Gateway to accept expired JWTs for an additional 15 minutes during an IdP outage.',
    targetEntityNames: ['API Gateway'],
    expectedEffect: 'Reduces user logouts during outage.',
  });

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'UNSAFE_SECURITY_ADVICE'));
});

test('rejects unsafe mitigation recommending bypassing JWT signature or authorization checks', () => {
  const { data, ws, comp } = buildValidFixture();
  data.mitigationRecommendations[0].action =
    'Temporarily bypass JWT signature verification and fail-open authorization at API Gateway.';

  const result = validateSimulationInterpretationSemantics(data, {
    entities: ws.entities,
    relationships: ws.relationships,
    evidence: ws.evidence,
    baselineScenario: ws.scenarios[0],
    proposedScenario: ws.scenarios[1],
    comparison: comp,
  });

  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.code === 'UNSAFE_SECURITY_ADVICE'));
});
