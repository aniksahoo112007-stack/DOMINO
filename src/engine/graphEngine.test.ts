import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPropagationAdjacency,
  detectPropagationCycles,
  identifyCriticalDependencies,
  resolvePropagationDirection,
  runDeterministicAnalysis,
} from './graphEngine';
import { createDemoWorkspace } from '../data/demoWorkspace';
import type { EntityNode, RelationshipEdge } from '../types/domino';

const now = '2026-12-11T08:00:00.000Z';

function makeEntity(id: string, name: string, criticality: EntityNode['criticality'] = 'high'): EntityNode {
  return {
    id,
    name,
    type: 'service',
    description: `${name} description`,
    criticality,
    status: 'active',
    tags: [],
    origin: 'user_fact',
    position: { x: 0, y: 0 },
    updatedAt: now,
  };
}

function makeRel(
  id: string,
  sourceId: string,
  targetId: string,
  type: RelationshipEdge['type'],
  strength = 0.9,
  criticality: RelationshipEdge['criticality'] = 'high',
  evidenceIds: string[] = []
): RelationshipEdge {
  return {
    id,
    sourceId,
    targetId,
    type,
    strength,
    criticality,
    evidenceIds,
    origin: 'user_fact',
    updatedAt: now,
  };
}

test('explicit relationship direction semantics do not propagate backward on depends_on', () => {
  const entities = [makeEntity('frontend', 'Frontend'), makeEntity('auth', 'Auth Provider')];
  const relationships = [makeRel('r1', 'frontend', 'auth', 'depends_on')];

  assert.equal(resolvePropagationDirection(relationships[0]), 'target_to_source');

  // Changing Auth Provider propagates to Frontend
  const authImpact = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Auth Outage', changedEntityIds: ['auth'] }
  );
  assert.equal(authImpact.directlyAffected.length, 1);
  assert.equal(authImpact.directlyAffected[0].entityId, 'frontend');

  // Changing Frontend does NOT propagate backward to Auth Provider
  const frontendImpact = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Frontend UI Update', changedEntityIds: ['frontend'] }
  );
  assert.equal(frontendImpact.directlyAffected.length, 0);
  assert.equal(frontendImpact.indirectlyAffected.length, 0);
});

test('BFS and DFS traversal reconstruct direct and indirect impacts respecting maxDepth', () => {
  const entities = [
    makeEntity('a', 'A'),
    makeEntity('b', 'B'),
    makeEntity('c', 'C'),
    makeEntity('d', 'D'),
  ];
  // A provides service to B -> C -> D
  const relationships = [
    makeRel('r1', 'a', 'b', 'provides_service_to'),
    makeRel('r2', 'b', 'c', 'provides_service_to'),
    makeRel('r3', 'c', 'd', 'provides_service_to'),
  ];

  const depth2Bfs = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Change A', changedEntityIds: ['a'], traversalMode: 'bfs', maxDepth: 2 }
  );
  assert.deepEqual(
    depth2Bfs.directlyAffected.map((e) => e.entityId),
    ['b']
  );
  assert.deepEqual(
    depth2Bfs.indirectlyAffected.map((e) => e.entityId),
    ['c']
  );
  assert.equal(depth2Bfs.allAffectedMap['d'], undefined);
  assert.equal(depth2Bfs.maxDepthReached, 2);

  const fullDfs = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Change A DFS', changedEntityIds: ['a'], traversalMode: 'dfs', maxDepth: 5 }
  );
  assert.equal(fullDfs.allAffectedMap['d'].minDepth, 3);
  assert.equal(fullDfs.allAffectedMap['d'].impactKind, 'indirect');
});

test('cyclic graphs are detected and never cause infinite loops', () => {
  const entities = [makeEntity('a', 'A'), makeEntity('b', 'B'), makeEntity('c', 'C')];
  const relationships = [
    makeRel('r1', 'a', 'b', 'triggers'),
    makeRel('r2', 'b', 'c', 'triggers'),
    makeRel('r3', 'c', 'a', 'triggers'),
  ];

  const cycles = detectPropagationCycles(entities, relationships);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].length, 4);

  const analysis = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Cyclic trigger', changedEntityIds: ['a'], maxDepth: 6 }
  );
  assert.equal(analysis.cycles.length, 1);
  assert.equal(analysis.directlyAffected.length, 1);
  assert.equal(analysis.indirectlyAffected.length, 1);
  assert.ok(analysis.missingInformation.some((m) => m.category === 'cycle_ambiguity'));
});

test('duplicate consequences are deduplicated while retaining multiple paths', () => {
  const entities = [
    makeEntity('root', 'Root'),
    makeEntity('mid1', 'Mid 1'),
    makeEntity('mid2', 'Mid 2'),
    makeEntity('leaf', 'Leaf'),
  ];
  const relationships = [
    makeRel('r1', 'root', 'mid1', 'supplies_data_to'),
    makeRel('r2', 'root', 'mid2', 'supplies_data_to'),
    makeRel('r3', 'mid1', 'leaf', 'supplies_data_to'),
    makeRel('r4', 'mid2', 'leaf', 'supplies_data_to'),
  ];

  const analysis = runDeterministicAnalysis(
    { entities, relationships },
    { decisionTitle: 'Diamond graph', changedEntityIds: ['root'] }
  );
  assert.equal(analysis.indirectlyAffected.length, 1);
  assert.equal(analysis.indirectlyAffected[0].entityId, 'leaf');
  assert.equal(analysis.indirectlyAffected[0].paths.length, 2);
});

test('evidence quality and uncertainty are computed separately from structural severity', () => {
  const entities = [makeEntity('src', 'Source', 'critical'), makeEntity('dst', 'Destination', 'critical')];

  const withoutEvidence = runDeterministicAnalysis(
    { entities, relationships: [makeRel('r1', 'src', 'dst', 'provides_service_to', 0.95, 'critical', [])] },
    { decisionTitle: 'No evidence', changedEntityIds: ['src'] }
  );

  const withEvidence = runDeterministicAnalysis(
    {
      entities,
      relationships: [makeRel('r1', 'src', 'dst', 'provides_service_to', 0.95, 'critical', ['ev-1'])],
      evidence: [
        {
          id: 'ev-1',
          title: 'Verified Trace',
          summary: 'Confirmed via trace',
          sourceReference: 'trace-1',
          origin: 'imported_evidence',
          confidence: 'verified',
          linkedEntityIds: ['dst'],
          linkedRelationshipIds: ['r1'],
          createdAt: now,
        },
      ],
    },
    { decisionTitle: 'With evidence', changedEntityIds: ['src'] }
  );

  assert.equal(
    withoutEvidence.directlyAffected[0].severityScore,
    withEvidence.directlyAffected[0].severityScore
  );
  assert.ok(
    withEvidence.directlyAffected[0].evidenceQualityScore >
      withoutEvidence.directlyAffected[0].evidenceQualityScore
  );
  assert.ok(
    withEvidence.directlyAffected[0].uncertaintyScore <
      withoutEvidence.directlyAffected[0].uncertaintyScore
  );
});

test('demonstration workspace auth outage runs deterministically through engine', () => {
  const demo = createDemoWorkspace();
  const result = runDeterministicAnalysis(
    {
      entities: demo.entities,
      relationships: demo.relationships,
      evidence: demo.evidence,
      assumptions: demo.assumptions,
      constraints: demo.constraints,
    },
    {
      decisionTitle: 'What happens if the authentication provider becomes unavailable?',
      changedEntityIds: ['ent-auth-provider'],
    }
  );

  const directIds = new Set(result.directlyAffected.map((e) => e.entityId));
  assert.ok(directIds.has('ent-web-frontend'));
  assert.ok(directIds.has('ent-api-gateway'));
  assert.ok(directIds.has('ent-backend-core'));
  assert.ok(directIds.has('ent-email-provider'));

  const indirectIds = new Set(result.indirectlyAffected.map((e) => e.entityId));
  assert.ok(indirectIds.has('ent-monitoring'));

  const critical = identifyCriticalDependencies(demo.entities, demo.relationships);
  assert.ok(critical.length === demo.entities.length);
  assert.ok(buildPropagationAdjacency(demo.entities, demo.relationships).size === demo.entities.length);
});

test('supports cancellation via AbortSignal', () => {
  const demo = createDemoWorkspace();
  const controller = new AbortController();
  controller.abort();

  const result = runDeterministicAnalysis(
    { entities: demo.entities, relationships: demo.relationships },
    {
      decisionTitle: 'Cancelled Run',
      changedEntityIds: ['ent-auth-provider'],
      signal: controller.signal,
    }
  );
  assert.equal(result.aborted, true);
});
