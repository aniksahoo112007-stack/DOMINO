import type { Node } from '@xyflow/react';
import type { DominoFlowNodeData } from './DominoEntityNode';
import type {
  DeterministicAnalysisResult,
  EntityNode,
  RelationshipEdge,
} from '../../types/domino';

export interface FlowSyncOptions {
  activeAnalysis: DeterministicAnalysisResult | null;
  hasActiveFilter: boolean;
  matchingEntityIds: Set<string>;
  selectedEntityId: string | null;
  draggingNodeIds?: Set<string>;
}

const MAX_NODES_PER_COLUMN = 6;
const COLUMN_GAP_X = 300;
const ROW_GAP_Y = 148;

/**
 * Deterministic layered topological layout with sub-column wrapping so larger imported graphs
 * (e.g. 20–80 repository entities) stay balanced and readable without vertical crowding.
 */
export function computeTopologicalLayout(
  entities: EntityNode[],
  relationships: RelationshipEdge[]
): EntityNode[] {
  if (entities.length === 0) return entities;

  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const e of entities) {
    inDegree.set(e.id, 0);
    outDegree.set(e.id, 0);
    adj.set(e.id, []);
  }

  for (const r of relationships) {
    if (!inDegree.has(r.sourceId) || !inDegree.has(r.targetId)) continue;
    if (r.sourceId === r.targetId) continue;
    adj.get(r.sourceId)!.push(r.targetId);
    inDegree.set(r.targetId, (inDegree.get(r.targetId) ?? 0) + 1);
    outDegree.set(r.sourceId, (outDegree.get(r.sourceId) ?? 0) + 1);
  }

  const remainingIn = new Map(inDegree);
  const queue: string[] = [];
  const layer = new Map<string, number>();

  for (const e of entities) {
    if ((remainingIn.get(e.id) ?? 0) === 0) {
      queue.push(e.id);
      layer.set(e.id, 0);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    const currLayer = layer.get(curr) ?? 0;
    for (const next of adj.get(curr) ?? []) {
      layer.set(next, Math.max(layer.get(next) ?? 0, currLayer + 1));
      const nextRem = (remainingIn.get(next) ?? 1) - 1;
      remainingIn.set(next, nextRem);
      if (nextRem === 0) {
        queue.push(next);
      }
    }
  }

  // Assign deterministic layers for any nodes participating in cycles
  let maxLayer = 0;
  for (const lvl of layer.values()) {
    if (lvl > maxLayer) maxLayer = lvl;
  }
  for (const e of entities) {
    if (!layer.has(e.id)) {
      layer.set(e.id, maxLayer + 1);
    }
  }

  const buckets = new Map<number, EntityNode[]>();
  for (const e of entities) {
    const col = layer.get(e.id) ?? 0;
    const list = buckets.get(col) ?? [];
    list.push(e);
    buckets.set(col, list);
  }

  const MAX_COLS_PER_BAND = 6;
  const BAND_GAP_Y = 96;

  // Build ordered logical columns (splitting tall layers into sub-columns of <= MAX_NODES_PER_COLUMN)
  const columns: EntityNode[][] = [];
  const sortedLayers = Array.from(buckets.keys()).sort((a, b) => a - b);

  for (const lvl of sortedLayers) {
    const list = buckets.get(lvl)!.slice().sort((a, b) => {
      const degA = (inDegree.get(a.id) ?? 0) + (outDegree.get(a.id) ?? 0);
      const degB = (inDegree.get(b.id) ?? 0) + (outDegree.get(b.id) ?? 0);
      if (degB !== degA) return degB - degA;
      return a.name.localeCompare(b.name);
    });

    for (let start = 0; start < list.length; start += MAX_NODES_PER_COLUMN) {
      columns.push(list.slice(start, start + MAX_NODES_PER_COLUMN));
    }
  }

  // Group columns into horizontal bands of at most MAX_COLS_PER_BAND so deep chains stay legible
  const positioned = new Map<string, { x: number; y: number }>();
  let bandOffsetY = 50;

  for (let bandStart = 0; bandStart < columns.length; bandStart += MAX_COLS_PER_BAND) {
    const bandCols = columns.slice(bandStart, bandStart + MAX_COLS_PER_BAND);
    let maxRowsInBand = 1;
    bandCols.forEach((colEntities, colIdxInBand) => {
      if (colEntities.length > maxRowsInBand) {
        maxRowsInBand = colEntities.length;
      }
      colEntities.forEach((entity, rowIdx) => {
        positioned.set(entity.id, {
          x: 60 + colIdxInBand * COLUMN_GAP_X,
          y: bandOffsetY + rowIdx * ROW_GAP_Y,
        });
      });
    });
    bandOffsetY += maxRowsInBand * ROW_GAP_Y + BAND_GAP_Y;
  }

  return entities.map((e) => ({
    ...e,
    position: positioned.get(e.id) ?? e.position,
  }));
}

/**
 * Reconciles controlled React Flow nodes against workspace entities while preserving
 * React Flow's measured dimensions (`measured`, `width`, `height`), drag state, and
 * in-flight drag coordinates so nodes stay initialized and never trigger Error #015.
 */
export function syncFlowNodesFromWorkspace(
  prevNodes: Node<DominoFlowNodeData>[],
  entities: EntityNode[],
  options: FlowSyncOptions
): Node<DominoFlowNodeData>[] {
  const prevById = new Map(prevNodes.map((n) => [n.id, n]));
  const draggingIds = options.draggingNodeIds ?? new Set<string>();

  return entities.map((entity) => {
    const existing = prevById.get(entity.id);
    const impact = options.activeAnalysis?.allAffectedMap[entity.id];
    const dimmed =
      (options.hasActiveFilter && !options.matchingEntityIds.has(entity.id)) ||
      (Boolean(options.activeAnalysis) && !impact);
    const selected = entity.id === options.selectedEntityId;
    const isDragging = draggingIds.has(entity.id) || Boolean(existing?.dragging);

    if (existing) {
      const nextPosition = isDragging ? existing.position : entity.position;
      const sameData =
        existing.data.entity === entity &&
        existing.data.impact === impact &&
        existing.data.dimmed === dimmed;
      const samePos =
        existing.position.x === nextPosition.x && existing.position.y === nextPosition.y;
      if (sameData && samePos && existing.selected === selected) {
        return existing;
      }
      return {
        ...existing,
        type: 'dominoEntity',
        position: nextPosition,
        selected,
        data: {
          entity,
          impact,
          dimmed,
        },
      };
    }

    return {
      id: entity.id,
      type: 'dominoEntity',
      position: entity.position,
      selected,
      data: {
        entity,
        impact,
        dimmed,
      },
    };
  });
}

/**
 * Applies rounded final positions from completed node drags back onto workspace entities.
 * Returns `changed: false` if coordinates did not move, avoiding redundant undo entries or saves.
 */
export function applyFinalDraggedPositions(
  entities: EntityNode[],
  finalPositions: Map<string, { x: number; y: number }>
): { entities: EntityNode[]; changed: boolean } {
  if (finalPositions.size === 0) {
    return { entities, changed: false };
  }

  let changed = false;
  const updated = entities.map((entity) => {
    const next = finalPositions.get(entity.id);
    if (!next) return entity;
    const rx = Math.round(next.x);
    const ry = Math.round(next.y);
    if (entity.position.x === rx && entity.position.y === ry) {
      return entity;
    }
    changed = true;
    return {
      ...entity,
      position: { x: rx, y: ry },
    };
  });

  return { entities: changed ? updated : entities, changed };
}
