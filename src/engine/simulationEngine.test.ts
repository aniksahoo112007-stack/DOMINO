import test from 'node:test';
import assert from 'node:assert/strict';
import { applyScenarioToSnapshot, compareScenarios } from './simulationEngine';
import { createDemoWorkspace } from '../data/demoWorkspace';
import type { Scenario } from '../types/domino';

test('scenario simulation isolates mutations from the original workspace graph', () => {
  const demo = createDemoWorkspace();
  const originalAuthStatus = demo.entities.find((e) => e.id === 'ent-auth-provider')!.status;
  const originalRelCount = demo.relationships.length;

  const scenario: Scenario = {
    id: 'scen-test-isolation',
    name: 'Test Isolation Scenario',
    description: 'Removes dependency and disables auth provider',
    decisionPrompt: 'Disable auth and remove backend auth dependency',
    baseGraphVersion: 1,
    operations: [
      {
        id: 'op-1',
        type: 'disable_service',
        label: 'Disable auth',
        targetEntityId: 'ent-auth-provider',
      },
      {
        id: 'op-2',
        type: 'remove_dependency',
        label: 'Remove backend->auth',
        targetRelationshipId: 'rel-backend-auth',
      },
    ],
    createdAt: '2026-12-11T08:00:00.000Z',
    updatedAt: '2026-12-11T08:00:00.000Z',
    origin: 'user_assumption',
  };

  const materialized = applyScenarioToSnapshot(
    {
      entities: demo.entities,
      relationships: demo.relationships,
      evidence: demo.evidence,
      assumptions: demo.assumptions,
      constraints: demo.constraints,
    },
    scenario
  );

  // Original workspace graph remains completely untouched
  assert.equal(demo.entities.find((e) => e.id === 'ent-auth-provider')!.status, originalAuthStatus);
  assert.equal(demo.relationships.length, originalRelCount);

  // Materialized snapshot reflects the operations
  assert.equal(materialized.graph.entities.find((e) => e.id === 'ent-auth-provider')!.status, 'disabled');
  assert.equal(materialized.graph.relationships.length, originalRelCount - 1);
  assert.deepEqual(materialized.removedDependencies, ['rel-backend-auth']);
});

test('comparing baseline auth outage vs decoupled migration detects structural deltas', () => {
  const demo = createDemoWorkspace();
  const [scenarioA, scenarioB] = demo.scenarios;

  const comparison = compareScenarios(
    {
      entities: demo.entities,
      relationships: demo.relationships,
      evidence: demo.evidence,
      assumptions: demo.assumptions,
      constraints: demo.constraints,
    },
    scenarioA,
    scenarioB
  );

  assert.equal(comparison.baselineScenarioName, scenarioA.name);
  assert.equal(comparison.proposedScenarioName, scenarioB.name);
  assert.equal(comparison.origin, 'deterministic_graph');
  assert.ok(comparison.removedDependencies.includes('rel-backend-auth'));
  assert.equal(comparison.modifiedCriticalities.length, 1);
  assert.equal(comparison.modifiedCriticalities[0].to, 'medium');
});
