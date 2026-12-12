import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  MarkerType,
  MiniMap,
  type Node,
  type OnNodesChange,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  Box,
  FileCode2,
  GitBranch,
  Layers,
  Package,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  RepositoryAnalysisSnapshot,
  RepositoryEvidenceItem,
  RepositoryGraphEdge,
  RepositoryGraphNode,
} from '../../types/repository';
import { RepositoryEvidenceInspector } from './RepositoryEvidenceInspector';

interface RepositoryDependencyGraphProps {
  snapshot: RepositoryAnalysisSnapshot;
}

type GraphGranularity = 'module_groups' | 'files';

interface GraphViewNode {
  id: string;
  label: string;
  subtitle: string;
  kind: 'group' | 'file' | 'external_package';
  inCycle: boolean;
  degree: number;
  memberPaths: string[];
}

interface GraphViewEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label: string;
  isTypeOnly: boolean;
  isDynamic: boolean;
  inCycle: boolean;
  evidenceIds: string[];
  rawEdges: RepositoryGraphEdge[];
}

function groupKey(node: RepositoryGraphNode): string {
  if (node.kind === 'external_package') return `ext:${node.packageName || node.label}`;
  const dir = node.directory && node.directory !== '/' ? node.directory : 'root';
  const parts = dir.split('/').filter(Boolean);
  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0] || 'root';
}

function computeLayeredPositions(
  nodes: GraphViewNode[],
  edges: GraphViewEdge[]
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return positions;

  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const n of nodes) {
    incoming.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    if (!outgoing.has(e.sourceId) || !incoming.has(e.targetId)) continue;
    outgoing.get(e.sourceId)!.push(e.targetId);
    incoming.set(e.targetId, (incoming.get(e.targetId) ?? 0) + 1);
  }

  // Assign deterministic BFS layers (external packages pushed to rightmost layer)
  const layerByNode = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if (n.kind !== 'external_package' && (incoming.get(n.id) ?? 0) === 0) {
      layerByNode.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0) {
    const firstInternal = nodes.find((n) => n.kind !== 'external_package') ?? nodes[0];
    layerByNode.set(firstInternal.id, 0);
    queue.push(firstInternal.id);
  }

  const visited = new Set<string>(queue);
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curLayer = layerByNode.get(cur) ?? 0;
    for (const nxt of outgoing.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        layerByNode.set(nxt, Math.min(curLayer + 1, 6));
        queue.push(nxt);
      }
    }
  }

  let maxInternalLayer = 0;
  for (const n of nodes) {
    if (n.kind === 'external_package') continue;
    const lvl = layerByNode.get(n.id) ?? 1;
    layerByNode.set(n.id, lvl);
    if (lvl > maxInternalLayer) maxInternalLayer = lvl;
  }

  const extLayer = maxInternalLayer + 1;
  for (const n of nodes) {
    if (n.kind === 'external_package') {
      layerByNode.set(n.id, extLayer);
    }
  }

  const buckets = new Map<number, GraphViewNode[]>();
  for (const n of nodes) {
    const lvl = layerByNode.get(n.id) ?? 0;
    const arr = buckets.get(lvl) ?? [];
    arr.push(n);
    buckets.set(lvl, arr);
  }

  const sortedLayers = Array.from(buckets.keys()).sort((a, b) => a - b);
  let nextCol = 0;
  const MAX_PER_COL = 8;
  sortedLayers.forEach((lvl) => {
    const colNodes = buckets.get(lvl)!.sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
    colNodes.forEach((node, idx) => {
      const subCol = Math.floor(idx / MAX_PER_COL);
      const rowIdx = idx % MAX_PER_COL;
      positions.set(node.id, {
        x: 60 + (nextCol + subCol) * 265,
        y: 45 + rowIdx * 92,
      });
    });
    nextCol += Math.max(1, Math.ceil(colNodes.length / MAX_PER_COL));
  });

  return positions;
}

const MAX_RENDERED_NODES = 65;

function RepositoryDependencyGraphInner({ snapshot }: RepositoryDependencyGraphProps) {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const [granularity, setGranularity] = useState<GraphGranularity>('module_groups');
  const [search, setSearch] = useState('');
  const [showExternal, setShowExternal] = useState(false);
  const [showTypeOnly, setShowTypeOnly] = useState(true);
  const [cyclesOnly, setCyclesOnly] = useState(false);

  const [selectedEvidence, setSelectedEvidence] = useState<RepositoryEvidenceItem | null>(
    snapshot.evidence[0] ?? null
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [flowNodes, setFlowNodes] = useState<Node[]>([]);
  const lastFittedKeyRef = useRef<string>('');

  const cycleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of snapshot.cycles) {
      for (const id of c.nodeIds) set.add(id);
    }
    return set;
  }, [snapshot.cycles]);

  const evidenceByEdgeId = useMemo(() => {
    const map = new Map<string, RepositoryEvidenceItem[]>();
    for (const ev of snapshot.evidence) {
      const list = map.get(ev.edgeId) ?? [];
      list.push(ev);
      map.set(ev.edgeId, list);
    }
    return map;
  }, [snapshot.evidence]);

  const unresolvedImports = useMemo(
    () =>
      snapshot.imports.filter(
        (imp) =>
          imp.resolutionStatus === 'unresolved' ||
          imp.resolutionStatus === 'ambiguous' ||
          imp.resolutionStatus === 'unsupported_dynamic'
      ),
    [snapshot.imports]
  );

  const { viewNodes, viewEdges, truncatedCount } = useMemo(() => {
    const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
    const depEdges = snapshot.edges.filter((edge) => {
      if (edge.type === 'contains' || edge.type === 'declares_dependency') return false;
      if (!edge.targetId) return false;
      if (!showTypeOnly && edge.isTypeOnly) return false;
      const src = nodeById.get(edge.sourceId);
      const tgt = nodeById.get(edge.targetId);
      if (!src || !tgt) return false;
      if (!showExternal && tgt.kind === 'external_package') return false;
      if (cyclesOnly && (!cycleNodeIds.has(edge.sourceId) || !cycleNodeIds.has(edge.targetId))) {
        return false;
      }
      return true;
    });

    const nodesMap = new Map<string, GraphViewNode>();
    const edgesMap = new Map<string, GraphViewEdge>();

    const ensureNode = (raw: RepositoryGraphNode): string => {
      if (granularity === 'module_groups') {
        const key = groupKey(raw);
        const isExt = raw.kind === 'external_package';
        const id = isExt ? `grp_ext_${key}` : `grp_${key}`;
        const existing = nodesMap.get(id);
        if (existing) {
          if (!existing.memberPaths.includes(raw.path)) existing.memberPaths.push(raw.path);
          if (cycleNodeIds.has(raw.id)) existing.inCycle = true;
          return id;
        }
        nodesMap.set(id, {
          id,
          label: isExt ? raw.label : key,
          subtitle: isExt ? 'external package' : 'module group',
          kind: isExt ? 'external_package' : 'group',
          inCycle: cycleNodeIds.has(raw.id),
          degree: 0,
          memberPaths: [raw.path],
        });
        return id;
      }

      if (!nodesMap.has(raw.id)) {
        const isExt = raw.kind === 'external_package';
        nodesMap.set(raw.id, {
          id: raw.id,
          label: raw.label,
          subtitle: isExt ? 'external package' : raw.directory || 'root',
          kind: isExt ? 'external_package' : 'file',
          inCycle: cycleNodeIds.has(raw.id),
          degree: 0,
          memberPaths: [raw.path],
        });
      }
      return raw.id;
    };

    for (const edge of depEdges) {
      const src = nodeById.get(edge.sourceId)!;
      const tgt = nodeById.get(edge.targetId!)!;
      const srcId = ensureNode(src);
      const tgtId = ensureNode(tgt);
      if (srcId === tgtId) continue;

      const edgeKey = `${srcId}->${tgtId}`;
      const evIds = (evidenceByEdgeId.get(edge.id) ?? []).map((e) => e.id);
      const existing = edgesMap.get(edgeKey);
      if (existing) {
        existing.rawEdges.push(edge);
        existing.evidenceIds.push(...evIds);
        if (!edge.isTypeOnly) existing.isTypeOnly = false;
        if (edge.isDynamic) existing.isDynamic = true;
        existing.label = `${existing.rawEdges.length} ${existing.rawEdges.length === 1 ? 'import' : 'imports'}`;
      } else {
        const inCycle = cycleNodeIds.has(edge.sourceId) && cycleNodeIds.has(edge.targetId!);
        edgesMap.set(edgeKey, {
          id: edgeKey,
          sourceId: srcId,
          targetId: tgtId,
          label: edge.isTypeOnly ? 'type' : edge.type.replace(/_/g, ' '),
          isTypeOnly: edge.isTypeOnly,
          isDynamic: edge.isDynamic,
          inCycle,
          evidenceIds: [...evIds],
          rawEdges: [edge],
        });
      }
    }

    for (const e of edgesMap.values()) {
      const s = nodesMap.get(e.sourceId);
      const t = nodesMap.get(e.targetId);
      if (s) s.degree += 1;
      if (t) t.degree += 1;
    }

    // Update module group subtitles with actual file counts
    for (const n of nodesMap.values()) {
      if (n.kind === 'group') {
        n.subtitle = `${n.memberPaths.length} ${n.memberPaths.length === 1 ? 'file' : 'files'}`;
      }
    }

    const q = search.trim().toLowerCase();
    let candidateNodes = Array.from(nodesMap.values());
    if (q) {
      const directMatches = new Set(
        candidateNodes
          .filter(
            (n) =>
              n.label.toLowerCase().includes(q) ||
              n.memberPaths.some((p) => p.toLowerCase().includes(q))
          )
          .map((n) => n.id)
      );
      // Include 1-hop neighbors for context
      const expanded = new Set<string>(directMatches);
      for (const e of edgesMap.values()) {
        if (directMatches.has(e.sourceId)) expanded.add(e.targetId);
        if (directMatches.has(e.targetId)) expanded.add(e.sourceId);
      }
      candidateNodes = candidateNodes.filter((n) => expanded.has(n.id));
    }

    candidateNodes.sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
    const truncated = Math.max(0, candidateNodes.length - MAX_RENDERED_NODES);
    const boundedNodes = candidateNodes.slice(0, MAX_RENDERED_NODES);
    const allowedIds = new Set(boundedNodes.map((n) => n.id));
    const boundedEdges = Array.from(edgesMap.values()).filter(
      (e) => allowedIds.has(e.sourceId) && allowedIds.has(e.targetId)
    );

    return { viewNodes: boundedNodes, viewEdges: boundedEdges, truncatedCount: truncated };
  }, [snapshot.nodes, snapshot.edges, granularity, showExternal, showTypeOnly, cyclesOnly, cycleNodeIds, evidenceByEdgeId, search]);

  const { computedNodes, flowEdges } = useMemo(() => {
    const positions = computeLayeredPositions(viewNodes, viewEdges);

    const nodes: Node[] = viewNodes.map((n) => {
      const pos = positions.get(n.id) ?? { x: 40, y: 40 };
      const isSelected = selectedNodeId === n.id;
      const borderColor = n.inCycle
        ? '#f59e0b'
        : isSelected
          ? 'var(--domino-accent)'
          : n.kind === 'external_package'
            ? 'var(--domino-cyan)'
            : 'var(--domino-border-strong)';

      return {
        id: n.id,
        position: pos,
        selected: isSelected,
        data: {
          label: (
            <div className="min-w-0 text-left">
              <div className="flex items-center gap-1.5">
                {n.kind === 'external_package' ? (
                  <Package className="h-3.5 w-3.5 shrink-0 text-[var(--domino-cyan)]" />
                ) : n.kind === 'group' ? (
                  <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--domino-accent)]" />
                ) : (
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--domino-accent)]" />
                )}
                <span className="truncate font-mono text-[11px] font-semibold text-[var(--domino-text)]">
                  {n.label}
                </span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-[var(--domino-text-subtle)]">
                <span className="truncate">{n.subtitle}</span>
                {n.inCycle && (
                  <span className="shrink-0 font-semibold text-amber-500">cycle</span>
                )}
              </div>
            </div>
          ),
        },
        style: {
          width: 220,
          borderRadius: 14,
          padding: '8px 10px',
          background: 'var(--domino-surface-strong)',
          border: `1.5px solid ${borderColor}`,
          boxShadow: isSelected ? '0 0 0 2px var(--domino-accent-soft)' : 'var(--domino-shadow-sm)',
        },
      };
    });

    const edges: Edge[] = viewEdges.map((e) => {
      const highlighted =
        selectedNodeId !== null && (e.sourceId === selectedNodeId || e.targetId === selectedNodeId);
      const stroke = e.inCycle
        ? '#f59e0b'
        : highlighted
          ? 'var(--domino-accent)'
          : e.isTypeOnly
            ? '#94a3b8'
            : 'var(--domino-cyan)';

      return {
        id: e.id,
        source: e.sourceId,
        target: e.targetId,
        label: e.label,
        animated: e.inCycle || highlighted,
        style: {
          stroke,
          strokeWidth: highlighted || e.inCycle ? 2.2 : 1.4,
          strokeDasharray: e.isTypeOnly ? '5 4' : undefined,
        },
        labelStyle: {
          fontSize: 10,
          fill: 'var(--domino-text-muted)',
          fontFamily: 'var(--font-mono)',
        },
        labelBgStyle: {
          fill: 'var(--domino-surface-strong)',
          fillOpacity: 0.9,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
        },
      };
    });

    return { computedNodes: nodes, flowEdges: edges };
  }, [viewNodes, viewEdges, selectedNodeId]);

  // Preserve measured dimensions and user-dragged positions when selection/styles change
  useEffect(() => {
    setFlowNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return computedNodes.map((next) => {
        const existing = prevById.get(next.id);
        if (!existing) return next;
        return {
          ...existing,
          selected: next.selected,
          data: next.data,
          style: next.style,
        };
      });
    });
  }, [computedNodes]);

  const handleNodesChange: OnNodesChange = useCallback((changes) => {
    setFlowNodes((prev) => changes.applyTo(prev));
  }, []);

  const graphViewKey = `${snapshot.id}:${granularity}:${showExternal}:${showTypeOnly}:${cyclesOnly}:${search.trim()}`;
  useEffect(() => {
    if (!nodesInitialized || flowNodes.length === 0) return;
    if (lastFittedKeyRef.current === graphViewKey) return;
    lastFittedKeyRef.current = graphViewKey;
    const frameId = window.requestAnimationFrame(() => {
      void fitView({ padding: 0.2, duration: 180 });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [fitView, flowNodes.length, graphViewKey, nodesInitialized]);

  const handleSelectEdge = (_: React.MouseEvent, edge: Edge) => {
    const vEdge = viewEdges.find((e) => e.id === edge.id);
    if (!vEdge) return;
    const firstEvId = vEdge.evidenceIds[0];
    const found = snapshot.evidence.find((ev) => ev.id === firstEvId) ?? null;
    if (found) setSelectedEvidence(found);
  };

  const handleSelectNode = (_: React.MouseEvent, node: Node) => {
    setSelectedNodeId(node.id);
    const connectedEdge = viewEdges.find((e) => e.sourceId === node.id || e.targetId === node.id);
    if (connectedEdge && connectedEdge.evidenceIds[0]) {
      const found = snapshot.evidence.find((ev) => ev.id === connectedEdge.evidenceIds[0]);
      if (found) setSelectedEvidence(found);
    }
  };

  const selectedNodeMeta = useMemo(
    () => viewNodes.find((n) => n.id === selectedNodeId) ?? null,
    [viewNodes, selectedNodeId]
  );

  return (
    <div className="min-w-0 space-y-4">
      {/* Graph Controls */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setGranularity('module_groups');
                setSelectedNodeId(null);
              }}
              className={`rounded-lg px-3 py-1 font-semibold transition ${
                granularity === 'module_groups'
                  ? 'bg-[var(--domino-accent)] text-white'
                  : 'text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
              }`}
            >
              Module Groups
            </button>
            <button
              type="button"
              onClick={() => {
                setGranularity('files');
                setSelectedNodeId(null);
              }}
              className={`rounded-lg px-3 py-1 font-semibold transition ${
                granularity === 'files'
                  ? 'bg-[var(--domino-accent)] text-white'
                  : 'text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
              }`}
            >
              File Level
            </button>
          </div>

          <div className="relative min-w-[180px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--domino-text-subtle)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search module or file…"
              className="w-full rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] py-1.5 pl-8 pr-3 text-xs text-[var(--domino-text)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--domino-text-muted)]">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={showExternal}
              onChange={(e) => setShowExternal(e.target.checked)}
              className="accent-[var(--domino-accent)]"
            />
            <span>External Packages</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={showTypeOnly}
              onChange={(e) => setShowTypeOnly(e.target.checked)}
              className="accent-[var(--domino-accent)]"
            />
            <span>Type-Only Edges</span>
          </label>
          {snapshot.cycles.length > 0 && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-amber-600 dark:text-amber-300">
              <input
                type="checkbox"
                checked={cyclesOnly}
                onChange={(e) => setCyclesOnly(e.target.checked)}
                className="accent-amber-500"
              />
              <RefreshCw className="h-3 w-3" />
              <span>Cycles ({snapshot.cycles.length})</span>
            </label>
          )}
        </div>
      </div>

      {truncatedCount > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            Showing top {MAX_RENDERED_NODES} highest-degree nodes ({truncatedCount} additional nodes hidden for clarity). Use Search or Module Groups view to narrow focus.
          </span>
        </div>
      )}

      {/* Interactive Graph + Evidence Inspector Split */}
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="glass-card relative h-[500px] min-w-0 overflow-hidden rounded-2xl">
          {flowNodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Box className="h-8 w-8 text-[var(--domino-text-subtle)]" />
              <p className="mt-2 text-sm font-semibold text-[var(--domino-text)]">
                No dependency edges match the current filters
              </p>
              <p className="mt-1 max-w-md text-xs text-[var(--domino-text-muted)]">
                Structural containment edges are intentionally excluded from the dependency graph. Enable External Packages or clear the search filter to see extracted imports.
              </p>
            </div>
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              onNodesChange={handleNodesChange}
              onNodeClick={handleSelectNode}
              onEdgeClick={handleSelectEdge}
              minZoom={0.2}
              maxZoom={1.75}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--domino-border-strong)" />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeColor={(node) =>
                  String(node.id).startsWith('grp_ext_') || String(node.id).startsWith('ext:')
                    ? '#0ea5e9'
                    : '#5b52d6'
                }
                maskColor="rgba(15, 23, 42, 0.22)"
              />
            </ReactFlow>
          )}
        </div>

        <div className="min-w-0 space-y-3">
          {selectedNodeMeta && (
            <div className="glass-card rounded-2xl p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-mono font-semibold text-[var(--domino-text)]">
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--domino-accent)]" />
                  <span className="truncate">{selectedNodeMeta.label}</span>
                </div>
                <span className="shrink-0 rounded-md bg-[var(--domino-surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--domino-text-muted)]">
                  degree {selectedNodeMeta.degree}
                </span>
              </div>
              {selectedNodeMeta.memberPaths.length > 1 && (
                <div className="mt-2 text-[11px] text-[var(--domino-text-muted)]">
                  Aggregates {selectedNodeMeta.memberPaths.length} files:{' '}
                  <span className="font-mono text-[10px]">
                    {selectedNodeMeta.memberPaths.slice(0, 4).join(', ')}
                    {selectedNodeMeta.memberPaths.length > 4
                      ? ` +${selectedNodeMeta.memberPaths.length - 4} more`
                      : ''}
                  </span>
                </div>
              )}
            </div>
          )}

          <RepositoryEvidenceInspector evidence={selectedEvidence} />
        </div>
      </div>

      {/* Explicit Unresolved / Ambiguous / Dynamic Imports Panel */}
      {unresolvedImports.length > 0 && (
        <div className="glass-card min-w-0 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold text-[var(--domino-text)]">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              Unresolved, Ambiguous &amp; Dynamic Imports ({unresolvedImports.length})
            </h4>
            <span className="text-[11px] text-[var(--domino-text-subtle)]">
              Never silently dropped or fabricated as resolved edges
            </span>
          </div>
          <div className="mt-2.5 divide-y divide-[var(--domino-border)] text-xs">
            {unresolvedImports.slice(0, 12).map((imp) => (
              <div key={imp.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[11px] text-[var(--domino-text)]">
                    {imp.sourceFilePath}:{imp.startLine} →{' '}
                    <span className="text-amber-600 dark:text-amber-300">
                      {imp.specifier ?? imp.rawExpression ?? '(dynamic expression)'}
                    </span>
                  </div>
                  {imp.resolutionNote && (
                    <div className="text-[10px] text-[var(--domino-text-subtle)]">
                      {imp.resolutionNote}
                    </div>
                  )}
                </div>
                <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                  {imp.resolutionStatus.replace(/_/g, ' ')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function RepositoryDependencyGraph(props: RepositoryDependencyGraphProps) {
  return (
    <ReactFlowProvider>
      <RepositoryDependencyGraphInner {...props} />
    </ReactFlowProvider>
  );
}
