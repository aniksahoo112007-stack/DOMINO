import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node } from '@xyflow/react';
import type { DominoFlowNodeData } from './DominoEntityNode';
import {
  applyFinalDraggedPositions,
  computeTopologicalLayout,
  syncFlowNodesFromWorkspace,
} from './graphFlowSync';
import type { EntityNode, RelationshipEdge } from '../../types/domino';

function makeImportedGraph(entityCount = 26, relationshipCount = 25): {
  entities: EntityNode[];
  relationships: RelationshipEdge[];
} {
  const now = '2026-12-12T00:00:00.000Z';
  const entities: EntityNode[] = Array.from({ length: entityCount }, (_, i) => ({
    id: `repo_ent_${i}`,
    name: i < 20 ? `src/modules/aegis/module_${i}.ts` : `pkg_${i}`,
    type: i < 20 ? 'service' : 'external_provider',
    description: `Static module ${i}`,
    criticality: 'medium',
    status: 'active',
    owner: 'aegis',
    tags: ['repo-import'],
    position: { x: 80 + (i % 5) * 310, y: 70 + Math.floor(i / 5) * 160 },
    origin: 'imported_evidence',
    updatedAt: now,
  }));

  const relationships: RelationshipEdge[] = Array.from({ length: relationshipCount }, (_, i) => ({
    id: `repo_rel_${i}`,
    sourceId: `repo_ent_${i}`,
    targetId: `repo_ent_${(i + 1) % entityCount}`,
    type: 'depends_on',
    strength: 0.6,
    criticality: 'medium',
    propagationDirection: 'target_to_source',
    evidenceIds: [],
    origin: 'imported_evidence',
    updatedAt: now,
  }));

  return { entities, relationships };
}

describe('Phase 02.1.1 — React Flow Node Sync, Drag Commit, and 26-Node Layout Stability', () => {
  it('preserves measured dimensions and in-flight drag positions across selection and analysis updates', () => {
    const { entities } = makeImportedGraph(6, 5);

    const initial = syncFlowNodesFromWorkspace([], entities, {
      activeAnalysis: null,
      hasActiveFilter: false,
      matchingEntityIds: new Set(entities.map((e) => e.id)),
      selectedEntityId: entities[0].id,
    });

    // Simulate React Flow ResizeObserver measuring every node via onNodesChange('dimensions')
    const measured: Node<DominoFlowNodeData>[] = initial.map((node) => ({
      ...node,
      measured: { width: 224, height: 96 },
      dragging: node.id === 'repo_ent_1',
      position: node.id === 'repo_ent_1' ? { x: 512.4, y: 244.8 } : node.position,
    }));

    // Re-sync when user selects another node while repo_ent_1 is mid-drag
    const synced = syncFlowNodesFromWorkspace(measured, entities, {
      activeAnalysis: null,
      hasActiveFilter: false,
      matchingEntityIds: new Set(entities.map((e) => e.id)),
      selectedEntityId: 'repo_ent_2',
      draggingNodeIds: new Set(['repo_ent_1']),
    });

    for (const node of synced) {
      assert.deepEqual(
        node.measured,
        { width: 224, height: 96 },
        `Measured dimensions must be preserved for ${node.id} to prevent React Flow Error #015`
      );
    }

    const dragged = synced.find((n) => n.id === 'repo_ent_1')!;
    assert.deepEqual(
      dragged.position,
      { x: 512.4, y: 244.8 },
      'In-flight drag position must not snap back during workspace re-sync'
    );
    assert.equal(synced.find((n) => n.id === 'repo_ent_2')!.selected, true);
    assert.equal(synced.find((n) => n.id === 'repo_ent_0')!.selected, false);
  });

  it('commits rounded drag positions only when coordinates actually change', () => {
    const { entities } = makeImportedGraph(4, 3);

    const noOp = applyFinalDraggedPositions(
      entities,
      new Map([[entities[0].id, { x: entities[0].position.x, y: entities[0].position.y }]])
    );
    assert.equal(noOp.changed, false);
    assert.equal(noOp.entities, entities);

    const moved = applyFinalDraggedPositions(
      entities,
      new Map([[entities[0].id, { x: 412.6, y: 289.2 }]])
    );
    assert.equal(moved.changed, true);
    assert.deepEqual(moved.entities[0].position, { x: 413, y: 289 });
    assert.deepEqual(moved.entities[1].position, entities[1].position);
  });

  it('lays out a 26-node, 25-edge imported graph (including cycles) with zero overlapping coordinates', () => {
    const { entities, relationships } = makeImportedGraph(26, 25);
    // Add a cycle edge so layout handles cyclic repository dependencies cleanly
    relationships.push({
      id: 'repo_rel_cycle',
      sourceId: 'repo_ent_5',
      targetId: 'repo_ent_0',
      type: 'depends_on',
      strength: 0.6,
      criticality: 'medium',
      propagationDirection: 'target_to_source',
      evidenceIds: [],
      origin: 'imported_evidence',
      updatedAt: '2026-12-12T00:00:00.000Z',
    });

    const laidOut = computeTopologicalLayout(entities, relationships);
    assert.equal(laidOut.length, 26);

    const coordKeys = new Set(laidOut.map((e) => `${e.position.x},${e.position.y}`));
    assert.equal(coordKeys.size, 26, 'Every entity in the 26-node graph must have a unique position');

    // Verify banded wrapping keeps horizontal spread legible (<= 6 columns)
    const xs = new Set(laidOut.map((e) => e.position.x));
    assert.ok(xs.size >= 4 && xs.size <= 6, `Expected 4–6 horizontal columns for 26 nodes, got ${xs.size}`);

    // Also verify a deep acyclic 26-node linear chain wraps cleanly into <= 6 columns instead of 26
    const deepChain = makeImportedGraph(26, 25);
    const laidOutChain = computeTopologicalLayout(deepChain.entities, deepChain.relationships);
    const chainCoords = new Set(laidOutChain.map((e) => `${e.position.x},${e.position.y}`));
    const chainXs = new Set(laidOutChain.map((e) => e.position.x));
    assert.equal(chainCoords.size, 26);
    assert.ok(chainXs.size <= 6, `Deep 26-node chain must wrap to <= 6 columns, got ${chainXs.size}`);
  });
});
