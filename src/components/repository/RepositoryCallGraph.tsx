import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  MarkerType,
  MiniMap,
  type Node,
  type OnNodeDrag,
  type OnNodesChange,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  Code2,
  ExternalLink,
  Maximize2,
  Minimize2,
  Network,
  PanelRightClose,
  PanelRightOpen,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Scan,
  Sparkles,
} from 'lucide-react';
import type {
  RepositoryAnalysisSnapshot,
  SymbolGraphEdge,
  SymbolRecord,
} from '../../types/repository';
import { RepositorySymbolImpactPanel } from './RepositorySymbolImpactPanel';

interface RepositoryCallGraphProps {
  snapshot: RepositoryAnalysisSnapshot;
  initialFocusSymbolId?: string | null;
  onRescanForSymbols: () => void;
}

type CallGraphRelationMode = 'calls_only' | 'runtime' | 'type_only' | 'all';

const MAX_VISIBLE_NODES = 56;

function edgeMatchesMode(edge: SymbolGraphEdge, mode: CallGraphRelationMode): boolean {
  if (edge.relationshipType === 'contains' || edge.relationshipType === 'declares') return false;
  if (edge.category === 'structural') return false;
  if (mode === 'calls_only') {
    return edge.relationshipType === 'calls' || edge.relationshipType === 'constructs';
  }
  if (mode === 'runtime') {
    return !edge.isTypeOnly;
  }
  if (mode === 'type_only') {
    return edge.isTypeOnly || edge.relationshipType === 'implements' || edge.relationshipType === 'uses_type';
  }
  return true;
}

function layoutCallGraphNodes(
  focusId: string | null,
  symbols: SymbolRecord[],
  edges: SymbolGraphEdge[]
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (symbols.length === 0) return positions;

  // Compute signed layer relative to focus symbol: callers to the left (-1, -2), focus at 0, callees to the right (+1, +2)
  const layerById = new Map<string, number>();
  const validIds = new Set(symbols.map((s) => s.id));

  if (focusId && validIds.has(focusId)) {
    layerById.set(focusId, 0);
    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const e of edges) {
      if (!validIds.has(e.sourceId) || !validIds.has(e.targetId)) continue;
      if (e.sourceId === e.targetId) continue;
      const o = outAdj.get(e.sourceId) ?? [];
      o.push(e.targetId);
      outAdj.set(e.sourceId, o);

      const i = inAdj.get(e.targetId) ?? [];
      i.push(e.sourceId);
      inAdj.set(e.targetId, i);
    }

    // BFS callers (negative layers)
    const inQueue: Array<{ id: string; lvl: number }> = [{ id: focusId, lvl: 0 }];
    while (inQueue.length > 0) {
      const cur = inQueue.shift()!;
      if (cur.lvl <= -3) continue;
      for (const caller of inAdj.get(cur.id) ?? []) {
        if (!layerById.has(caller)) {
          layerById.set(caller, cur.lvl - 1);
          inQueue.push({ id: caller, lvl: cur.lvl - 1 });
        }
      }
    }

    // BFS callees (positive layers)
    const outQueue: Array<{ id: string; lvl: number }> = [{ id: focusId, lvl: 0 }];
    while (outQueue.length > 0) {
      const cur = outQueue.shift()!;
      if (cur.lvl >= 3) continue;
      for (const callee of outAdj.get(cur.id) ?? []) {
        if (!layerById.has(callee)) {
          layerById.set(callee, cur.lvl + 1);
          outQueue.push({ id: callee, lvl: cur.lvl + 1 });
        }
      }
    }
  }

  for (const s of symbols) {
    if (!layerById.has(s.id)) layerById.set(s.id, 1);
  }

  const buckets = new Map<number, SymbolRecord[]>();
  for (const s of symbols) {
    const lvl = layerById.get(s.id) ?? 0;
    const list = buckets.get(lvl) ?? [];
    list.push(s);
    buckets.set(lvl, list);
  }

  const sortedLevels = Array.from(buckets.keys()).sort((a, b) => a - b);
  let colIdx = 0;
  const MAX_PER_COL = 7;

  for (const lvl of sortedLevels) {
    const list = buckets
      .get(lvl)!
      .sort(
        (a, b) =>
          (a.id === focusId ? -1 : b.id === focusId ? 1 : 0) ||
          b.incomingCallsCount + b.outgoingCallsCount - (a.incomingCallsCount + a.outgoingCallsCount) ||
          a.qualifiedName.localeCompare(b.qualifiedName)
      );
    list.forEach((sym, i) => {
      const subCol = Math.floor(i / MAX_PER_COL);
      const row = i % MAX_PER_COL;
      positions.set(sym.id, {
        x: 60 + (colIdx + subCol) * 280,
        y: 50 + row * 96,
      });
    });
    colIdx += Math.max(1, Math.ceil(list.length / MAX_PER_COL));
  }

  return positions;
}

function RepositoryCallGraphInner({
  snapshot,
  initialFocusSymbolId,
  onRescanForSymbols,
}: RepositoryCallGraphProps) {
  const symbolAnalysis = snapshot.symbolAnalysis;
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  const defaultRootSymbolId = useMemo(() => {
    if (!symbolAnalysis || symbolAnalysis.symbols.length === 0) return null;
    if (initialFocusSymbolId && symbolAnalysis.symbols.some((s) => s.id === initialFocusSymbolId)) {
      return initialFocusSymbolId;
    }
    const resolvedCallDegree = new Map<string, number>();
    for (const e of symbolAnalysis.edges) {
      if (e.relationshipType === 'calls' || e.relationshipType === 'constructs') {
        resolvedCallDegree.set(e.sourceId, (resolvedCallDegree.get(e.sourceId) ?? 0) + 1);
        resolvedCallDegree.set(e.targetId, (resolvedCallDegree.get(e.targetId) ?? 0) + 1);
      }
    }
    const isTestFile = (fp: string) =>
      /(^|\/)(test|tests|__tests__|spec|specs)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/i.test(fp);

    const ranked = [...symbolAnalysis.symbols].sort((a, b) => {
      const degA = resolvedCallDegree.get(a.id) ?? 0;
      const degB = resolvedCallDegree.get(b.id) ?? 0;
      const hasEdgeDiff = Number(degB > 0) - Number(degA > 0);
      if (hasEdgeDiff !== 0) return hasEdgeDiff;
      const nonAnonDiff = Number(!b.isAnonymous) - Number(!a.isAnonymous);
      if (nonAnonDiff !== 0) return nonAnonDiff;
      const nonTestDiff = Number(!isTestFile(b.filePath)) - Number(!isTestFile(a.filePath));
      if (nonTestDiff !== 0) return nonTestDiff;
      const exportedDiff = Number(b.isExported) - Number(a.isExported);
      if (exportedDiff !== 0) return exportedDiff;
      return degB - degA || b.incomingCallsCount + b.outgoingCallsCount - (a.incomingCallsCount + a.outgoingCallsCount);
    });
    return ranked[0]?.id ?? null;
  }, [symbolAnalysis, initialFocusSymbolId]);

  const [focusSymbolId, setFocusSymbolId] = useState<string | null>(defaultRootSymbolId);
  const [expandedAnchorIds, setExpandedAnchorIds] = useState<string[]>([]);
  const [depth, setDepth] = useState<number>(1);
  const [relationMode, setRelationMode] = useState<CallGraphRelationMode>('calls_only');
  const [selectedSymbolId, setSelectedSymbolId] = useState<string | null>(defaultRootSymbolId);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [impactOpen, setImpactOpen] = useState(false);

  const [flowNodes, setFlowNodes] = useState<Node[]>([]);
  const draggedPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const lastFittedKeyRef = useRef<string>('');

  // Sync external focus symbol request (e.g. clicking "Open in Call Graph" from Symbols tab)
  useEffect(() => {
    if (initialFocusSymbolId && symbolAnalysis?.symbols.some((s) => s.id === initialFocusSymbolId)) {
      setFocusSymbolId(initialFocusSymbolId);
      setSelectedSymbolId(initialFocusSymbolId);
      setExpandedAnchorIds([]);
      setSelectedEdgeId(null);
      draggedPositionsRef.current.clear();
    }
  }, [initialFocusSymbolId, symbolAnalysis]);

  const symbolById = useMemo(
    () => new Map((symbolAnalysis?.symbols ?? []).map((s) => [s.id, s])),
    [symbolAnalysis]
  );

  // Extract bounded local neighborhood around focusSymbolId + expandedAnchorIds
  const { visibleSymbols, visibleEdges, truncatedCount } = useMemo(() => {
    if (!symbolAnalysis || !focusSymbolId || !symbolById.has(focusSymbolId)) {
      return { visibleSymbols: [] as SymbolRecord[], visibleEdges: [] as SymbolGraphEdge[], truncatedCount: 0 };
    }

    const eligibleEdges = symbolAnalysis.edges.filter((e) => edgeMatchesMode(e, relationMode));
    const adj = new Map<string, Set<string>>();
    for (const e of eligibleEdges) {
      if (!symbolById.has(e.sourceId) || !symbolById.has(e.targetId)) continue;
      const a = adj.get(e.sourceId) ?? new Set<string>();
      a.add(e.targetId);
      adj.set(e.sourceId, a);

      const b = adj.get(e.targetId) ?? new Set<string>();
      b.add(e.sourceId);
      adj.set(e.targetId, b);
    }

    const discovered = new Set<string>([focusSymbolId]);
    const queue: Array<{ id: string; dist: number }> = [{ id: focusSymbolId, dist: 0 }];
    for (const anchorId of expandedAnchorIds) {
      if (symbolById.has(anchorId)) {
        discovered.add(anchorId);
        queue.push({ id: anchorId, dist: 0 });
      }
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.dist >= depth) continue;
      for (const nxt of adj.get(cur.id) ?? []) {
        if (!discovered.has(nxt)) {
          discovered.add(nxt);
          queue.push({ id: nxt, dist: cur.dist + 1 });
        }
      }
    }

    const allDiscovered = Array.from(discovered)
      .map((id) => symbolById.get(id)!)
      .filter(Boolean)
      .sort(
        (a, b) =>
          (a.id === focusSymbolId ? -1 : b.id === focusSymbolId ? 1 : 0) ||
          b.incomingCallsCount + b.outgoingCallsCount - (a.incomingCallsCount + a.outgoingCallsCount) ||
          a.qualifiedName.localeCompare(b.qualifiedName)
      );

    const truncated = Math.max(0, allDiscovered.length - MAX_VISIBLE_NODES);
    const bounded = allDiscovered.slice(0, MAX_VISIBLE_NODES);
    const allowedIds = new Set(bounded.map((s) => s.id));
    const boundedEdges = eligibleEdges.filter(
      (e) => allowedIds.has(e.sourceId) && allowedIds.has(e.targetId)
    );

    return { visibleSymbols: bounded, visibleEdges: boundedEdges, truncatedCount: truncated };
  }, [symbolAnalysis, focusSymbolId, expandedAnchorIds, depth, relationMode, symbolById]);

  const { computedNodes, flowEdges } = useMemo(() => {
    const positions = layoutCallGraphNodes(focusSymbolId, visibleSymbols, visibleEdges);

    const nodes: Node[] = visibleSymbols.map((sym) => {
      const draggedPos = draggedPositionsRef.current.get(sym.id);
      const pos = draggedPos ?? positions.get(sym.id) ?? { x: 60, y: 60 };
      const isFocus = sym.id === focusSymbolId;
      const isSelected = sym.id === selectedSymbolId;
      const isRecursive = Boolean(sym.recursiveGroupId);

      const borderColor = isFocus
        ? 'var(--domino-accent)'
        : isRecursive
          ? '#f59e0b'
          : isSelected
            ? 'var(--domino-cyan)'
            : 'var(--domino-border-strong)';

      return {
        id: sym.id,
        position: pos,
        selected: isSelected,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        data: {
          label: (
            <div className="min-w-0 text-left">
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate font-mono text-[11px] font-semibold text-[var(--domino-text)]">
                  {sym.qualifiedName}
                </span>
                {isRecursive && (
                  <span className="shrink-0 font-mono text-[9px] font-semibold text-amber-500">
                    rec
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-[var(--domino-text-subtle)]">
                <span className="truncate font-mono">{sym.kind.replace(/_/g, ' ')}</span>
                <span className="shrink-0 font-mono tabular-nums">
                  {sym.incomingCallsCount}↓ {sym.outgoingCallsCount}↑
                </span>
              </div>
            </div>
          ),
        },
        style: {
          width: 230,
          borderRadius: 14,
          padding: '8px 10px',
          background: 'var(--domino-surface-strong)',
          border: `${isFocus ? 2 : 1.5}px solid ${borderColor}`,
          boxShadow:
            isFocus || isSelected
              ? '0 0 0 2px var(--domino-accent-soft)'
              : 'var(--domino-shadow-sm)',
        },
      };
    });

    const edges: Edge[] = visibleEdges.map((e) => {
      const isSelected = e.id === selectedEdgeId;
      const touchesFocus = e.sourceId === focusSymbolId || e.targetId === focusSymbolId;
      const stroke = isSelected
        ? 'var(--domino-accent)'
        : e.relationshipType === 'calls' || e.relationshipType === 'constructs'
          ? 'var(--domino-cyan)'
          : e.isTypeOnly
            ? '#94a3b8'
            : '#10b981';

      const labelText =
        e.siteCount > 1
          ? `${e.relationshipType} (${e.siteCount}x)`
          : e.relationshipType.replace(/_/g, ' ');

      return {
        id: e.id,
        source: e.sourceId,
        target: e.targetId,
        label: labelText,
        animated: isSelected || (e.sourceId === e.targetId),
        style: {
          stroke,
          strokeWidth: isSelected || touchesFocus ? 2.1 : 1.4,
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
  }, [visibleSymbols, visibleEdges, focusSymbolId, selectedSymbolId, selectedEdgeId]);

  // Preserve measured dimensions & dragged positions on state updates (zero Error #015)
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

  const handleNodeDragStop: OnNodeDrag = useCallback((_event, node) => {
    draggedPositionsRef.current.set(node.id, { x: node.position.x, y: node.position.y });
  }, []);

  const viewKey = `${snapshot.id}:${focusSymbolId ?? ''}:${depth}:${relationMode}:${expandedAnchorIds.join(',')}:${fullscreen}`;
  useEffect(() => {
    if (!nodesInitialized || flowNodes.length === 0) return;
    if (lastFittedKeyRef.current === viewKey) return;
    lastFittedKeyRef.current = viewKey;
    const frameId = window.requestAnimationFrame(() => {
      void fitView({ padding: 0.22, duration: 180 });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [fitView, flowNodes.length, nodesInitialized, viewKey]);

  const selectedSymbol = selectedSymbolId ? symbolById.get(selectedSymbolId) ?? null : null;
  const selectedEdge = selectedEdgeId
    ? visibleEdges.find((e) => e.id === selectedEdgeId) ?? null
    : null;

  const focusCandidates = useMemo(() => {
    if (!symbolAnalysis) return [];
    return [...symbolAnalysis.symbols]
      .sort(
        (a, b) =>
          b.incomingCallsCount + b.outgoingCallsCount - (a.incomingCallsCount + a.outgoingCallsCount) ||
          a.qualifiedName.localeCompare(b.qualifiedName)
      )
      .slice(0, 120);
  }, [symbolAnalysis]);

  // Backward-compatible legacy snapshot view
  if (!symbolAnalysis) {
    return (
      <div className="glass-card flex min-h-[300px] flex-col items-center justify-center rounded-2xl p-8 text-center">
        <Network className="h-9 w-9 text-[var(--domino-accent)]" />
        <h3 className="mt-3 font-display text-base font-bold text-[var(--domino-text)]">
          Call Graph Requires Phase 02.2 Symbol Analysis
        </h3>
        <p className="mt-1.5 max-w-md text-xs text-[var(--domino-text-muted)]">
          This saved snapshot predates symbol-level extraction. Re-scan the repository to build a commit-pinned call graph.
        </p>
        <button
          type="button"
          onClick={onRescanForSymbols}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Re-Scan for Call Graph</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={
        fullscreen
          ? 'fixed inset-4 z-50 flex flex-col gap-3 rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-bg)] p-4 shadow-2xl'
          : 'min-w-0 space-y-4'
      }
    >
      {/* Controls Bar */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-[var(--domino-text-muted)]">
            <span className="whitespace-nowrap font-medium">Focus Symbol</span>
            <select
              aria-label="Select call graph focus symbol"
              value={focusSymbolId ?? ''}
              onChange={(e) => {
                const nextId = e.target.value || null;
                setFocusSymbolId(nextId);
                setSelectedSymbolId(nextId);
                setExpandedAnchorIds([]);
                setSelectedEdgeId(null);
                draggedPositionsRef.current.clear();
              }}
              className="max-w-[240px] rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
            >
              {focusCandidates.map((sym) => (
                <option key={sym.id} value={sym.id}>
                  {sym.qualifiedName} ({sym.filePath.split('/').pop()})
                </option>
              ))}
            </select>
          </label>

          <select
            aria-label="Call graph neighborhood depth"
            value={depth}
            onChange={(e) => setDepth(Number(e.target.value))}
            className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
          >
            <option value={1}>Depth 1</option>
            <option value={2}>Depth 2</option>
            <option value={3}>Depth 3</option>
          </select>

          <select
            aria-label="Call graph relationship filter"
            value={relationMode}
            onChange={(e) => setRelationMode(e.target.value as CallGraphRelationMode)}
            className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
          >
            <option value="calls_only">Calls only</option>
            <option value="runtime">Runtime calls &amp; refs</option>
            <option value="type_only">Type-only relations</option>
            <option value="all">All symbol edges</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {selectedSymbol && (
            <button
              type="button"
              onClick={() => {
                setExpandedAnchorIds((prev) =>
                  prev.includes(selectedSymbol.id) ? prev : [...prev, selectedSymbol.id]
                );
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
            >
              <PlusCircle className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
              <span>Expand Neighborhood</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void fitView({ padding: 0.22, duration: 200 })}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
          >
            <Scan className="h-3.5 w-3.5" />
            <span>Fit View</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setExpandedAnchorIds([]);
              setDepth(1);
              draggedPositionsRef.current.clear();
              lastFittedKeyRef.current = '';
            }}
            aria-label="Reset call graph view"
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            aria-label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {truncatedCount > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            Showing focused neighborhood of {MAX_VISIBLE_NODES} symbols ({truncatedCount} additional symbols hidden to preserve readability). Lower depth or switch focus symbol to explore further.
          </span>
        </div>
      )}

      {impactOpen && selectedSymbol && (
        <RepositorySymbolImpactPanel
          symbolAnalysis={symbolAnalysis}
          targetSymbolId={selectedSymbol.id}
          onSelectSymbol={(sid) => {
            setFocusSymbolId(sid);
            setSelectedSymbolId(sid);
            setExpandedAnchorIds([]);
          }}
          onClose={() => setImpactOpen(false)}
        />
      )}

      {/* Main Canvas + Collapsible Inspector */}
      <div
        className={`grid min-w-0 gap-4 ${
          fullscreen ? 'min-h-0 flex-1' : ''
        } ${inspectorOpen ? 'xl:grid-cols-[minmax(0,1fr)_350px]' : 'grid-cols-1'}`}
      >
        <div
          data-testid="call-graph-canvas"
          className={`glass-card relative min-w-0 overflow-hidden rounded-2xl ${
            fullscreen ? 'h-full min-h-[420px]' : 'h-[520px]'
          }`}
        >
          {flowNodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Code2 className="h-8 w-8 text-[var(--domino-text-subtle)]" />
              <p className="mt-2 text-sm font-semibold text-[var(--domino-text)]">
                No symbol edges match the current filter
              </p>
              <p className="mt-1 max-w-md text-xs text-[var(--domino-text-muted)]">
                Try switching the relationship filter to &ldquo;All symbol edges&rdquo; or selecting another focus symbol.
              </p>
            </div>
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              onNodesChange={handleNodesChange}
              onNodeDragStop={handleNodeDragStop}
              onNodeClick={(_e, node) => {
                setSelectedSymbolId(node.id);
                setSelectedEdgeId(null);
              }}
              onEdgeClick={(_e, edge) => {
                setSelectedEdgeId(edge.id);
              }}
              minZoom={0.25}
              maxZoom={1.75}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={18}
                size={1}
                color="var(--domino-border-strong)"
              />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeColor={(n) => (n.id === focusSymbolId ? '#5b52d6' : '#0ea5e9')}
                maskColor="rgba(15, 23, 42, 0.22)"
              />
            </ReactFlow>
          )}
        </div>

        {inspectorOpen && (
          <aside className="glass-inspector domino-scroll min-w-0 space-y-3 overflow-y-auto rounded-2xl p-4 xl:max-h-[520px]">
            {selectedEdge ? (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-[var(--domino-accent)]">
                    {selectedEdge.relationshipType} ({selectedEdge.siteCount} {selectedEdge.siteCount === 1 ? 'site' : 'sites'})
                  </span>
                  <span className="font-mono text-[10px] text-[var(--domino-text-subtle)]">
                    {selectedEdge.resolutionStatus.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5 font-mono text-[11px] text-[var(--domino-text)]">
                  <div>{symbolById.get(selectedEdge.sourceId)?.qualifiedName ?? selectedEdge.sourceId}</div>
                  <div className="my-0.5 text-[var(--domino-text-subtle)]">↓ {selectedEdge.relationshipType}</div>
                  <div>{symbolById.get(selectedEdge.targetId)?.qualifiedName ?? selectedEdge.targetId}</div>
                </div>
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-[var(--domino-text)]">
                    Supporting Source Evidence
                  </div>
                  {selectedEdge.sites.map((site, idx) => (
                    <div
                      key={idx}
                      className="space-y-1 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                        <span className="truncate">
                          {site.filePath}:{site.startLine}
                          {site.isAwaited ? ' · await' : ''}
                          {site.isConditional ? ' · conditional' : ''}
                          {site.isOptional ? ' · optional' : ''}
                        </span>
                        {site.githubPermalink.startsWith('https://github.com/') && (
                          <a
                            href={site.githubPermalink}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`View evidence ${site.filePath} line ${site.startLine} on GitHub`}
                            className="shrink-0 text-[var(--domino-accent)] hover:underline"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      {site.excerpt && (
                        <pre className="domino-scroll overflow-x-auto rounded-lg bg-[var(--domino-bg-elevated)] p-2 font-mono text-[10px] text-[var(--domino-text)]">
                          <code>{site.excerpt}</code>
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : selectedSymbol ? (
              <div className="space-y-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="truncate font-mono text-sm font-bold text-[var(--domino-text)]">
                      {selectedSymbol.qualifiedName}
                    </h4>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--domino-text-muted)]">
                      {selectedSymbol.kind.replace(/_/g, ' ')} · {selectedSymbol.filePath}:{selectedSymbol.startLine}
                    </div>
                  </div>
                  {selectedSymbol.githubPermalink.startsWith('https://github.com/') && (
                    <a
                      href={selectedSymbol.githubPermalink}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${selectedSymbol.qualifiedName} on GitHub`}
                      className="shrink-0 text-[var(--domino-accent)] hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>

                {selectedSymbol.declarationExcerpt && (
                  <pre className="domino-scroll overflow-x-auto rounded-xl border border-[var(--domino-border)] bg-[var(--domino-bg-elevated)] p-2.5 font-mono text-[11px] text-[var(--domino-text)]">
                    <code>{selectedSymbol.declarationExcerpt}</code>
                  </pre>
                )}

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5">
                    <div className="text-[10px] text-[var(--domino-text-subtle)]">Incoming</div>
                    <div className="font-semibold text-[var(--domino-text)]">
                      {selectedSymbol.incomingCallsCount} calls · {selectedSymbol.incomingReferencesCount} refs
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5">
                    <div className="text-[10px] text-[var(--domino-text-subtle)]">Outgoing</div>
                    <div className="font-semibold text-[var(--domino-text)]">
                      {selectedSymbol.outgoingCallsCount} calls · {selectedSymbol.outgoingReferencesCount} refs
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setImpactOpen(true)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-95"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Analyse Impact</span>
                  </button>
                  {selectedSymbol.id !== focusSymbolId && (
                    <button
                      type="button"
                      onClick={() => {
                        setFocusSymbolId(selectedSymbol.id);
                        setExpandedAnchorIds([]);
                        draggedPositionsRef.current.clear();
                      }}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--domino-text)] hover:border-[var(--domino-accent)]"
                    >
                      <span>Re-Center Here</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="py-8 text-center text-xs text-[var(--domino-text-muted)]">
                Select any symbol node or call edge to inspect its commit-pinned source evidence.
              </p>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

export function RepositoryCallGraph(props: RepositoryCallGraphProps) {
  return (
    <ReactFlowProvider>
      <RepositoryCallGraphInner {...props} />
    </ReactFlowProvider>
  );
}
