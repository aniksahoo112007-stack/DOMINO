import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  type Connection,
  Controls,
  type Edge,
  MarkerType,
  MiniMap,
  type Node,
  type OnNodeDrag,
  type OnNodesChange,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Crosshair,
  GitBranch,
  LayoutGrid,
  Link2,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Redo2,
  Save,
  Search,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { DominoEntityNode, type DominoFlowNodeData } from '../components/graph/DominoEntityNode';
import {
  applyFinalDraggedPositions,
  computeTopologicalLayout,
  syncFlowNodesFromWorkspace,
} from '../components/graph/graphFlowSync';
import { resolvePropagationDirection } from '../engine/graphEngine';
import type {
  CriticalityLevel,
  DeterministicAnalysisResult,
  EntityNode,
  EntityType,
  PropagationDirection,
  RelationshipEdge,
  RelationshipType,
  WorkspaceDocument,
} from '../types/domino';
import {
  ENTITY_TYPE_LABELS,
  ORIGIN_LABELS,
  RELATIONSHIP_TYPE_LABELS,
  criticalityTextClass,
  formatShortDate,
  makeClientId,
  originTextClass,
} from '../utils/formatters';

interface GraphStudioViewProps {
  workspace: WorkspaceDocument;
  activeAnalysis: DeterministicAnalysisResult | null;
  analysisRunning: boolean;
  hasUnsavedChanges: boolean;
  saving: boolean;
  focusedEntityId?: string | null;
  onUpdateGraph: (entities: EntityNode[], relationships: RelationshipEdge[], auditAction?: string) => void;
  onSaveWorkspace: () => Promise<void>;
  onRunPropagation: (params: {
    decisionTitle: string;
    changedEntityIds: string[];
    traversalMode: 'bfs' | 'dfs';
    maxDepth: number;
  }) => Promise<void>;
  onCancelAnalysis: () => void;
  onClearPropagation: () => void;
}

const nodeTypes = {
  dominoEntity: DominoEntityNode,
};

const GraphStudioInner: React.FC<GraphStudioViewProps> = ({
  workspace,
  activeAnalysis,
  analysisRunning,
  hasUnsavedChanges,
  saving,
  focusedEntityId,
  onUpdateGraph,
  onSaveWorkspace,
  onRunPropagation,
  onCancelAnalysis,
  onClearPropagation,
}) => {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(
    focusedEntityId ?? workspace.entities[0]?.id ?? null
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [layoutEpoch, setLayoutEpoch] = useState(0);
  const draggingNodeIdsRef = useRef<Set<string>>(new Set());
  const lastFittedKeyRef = useRef<string>('');

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<EntityType | 'all'>('all');
  const [critFilter, setCritFilter] = useState<CriticalityLevel | 'all'>('all');

  // Impact Propagation Controls
  const [targetEntityId, setTargetEntityId] = useState<string>(
    workspace.entities.find((e) => e.id === 'ent-auth-provider')?.id ?? workspace.entities[0]?.id ?? ''
  );
  const [traversalMode, setTraversalMode] = useState<'bfs' | 'dfs'>('bfs');
  const [maxDepth, setMaxDepth] = useState<number>(4);

  // Undo / Redo history stacks
  const [past, setPast] = useState<Array<{ entities: EntityNode[]; relationships: RelationshipEdge[] }>>([]);
  const [future, setFuture] = useState<Array<{ entities: EntityNode[]; relationships: RelationshipEdge[] }>>([]);

  // Creation Modals
  const [showAddNode, setShowAddNode] = useState(false);
  const [showAddEdge, setShowAddEdge] = useState(false);

  // Add Entity form state
  const [newNodeName, setNewNodeName] = useState('');
  const [newNodeType, setNewNodeType] = useState<EntityType>('service');
  const [newNodeCrit, setNewNodeCrit] = useState<CriticalityLevel>('high');
  const [newNodeOwner, setNewNodeOwner] = useState('');
  const [newNodeDesc, setNewNodeDesc] = useState('');

  // Add Edge form state
  const [edgeSourceId, setEdgeSourceId] = useState('');
  const [edgeTargetId, setEdgeTargetId] = useState('');
  const [edgeType, setEdgeType] = useState<RelationshipType>('depends_on');
  const [edgeCrit, setEdgeCrit] = useState<CriticalityLevel>('high');
  const [edgeStrength, setEdgeStrength] = useState(0.85);
  const [edgeCondition, setEdgeCondition] = useState('');
  const [edgeCustomDir, setEdgeCustomDir] = useState<PropagationDirection>('source_to_target');

  const workspaceIdRef = useRef(workspace.id);
  useEffect(() => {
    if (workspaceIdRef.current !== workspace.id) {
      workspaceIdRef.current = workspace.id;
      setPast([]);
      setFuture([]);
      setSelectedEntityId(workspace.entities[0]?.id ?? null);
      setSelectedEdgeId(null);
      setTargetEntityId(
        workspace.entities.find((e) => e.id === 'ent-auth-provider')?.id ?? workspace.entities[0]?.id ?? ''
      );
    }
  }, [workspace.id, workspace.entities]);

  useEffect(() => {
    if (focusedEntityId && workspace.entities.some((e) => e.id === focusedEntityId)) {
      setSelectedEntityId(focusedEntityId);
      setSelectedEdgeId(null);
      setInspectorOpen(true);
    }
  }, [focusedEntityId, workspace.entities]);

  const commitGraphEdit = useCallback(
    (nextEntities: EntityNode[], nextRelationships: RelationshipEdge[], auditAction?: string) => {
      setPast((prev) => [
        ...prev.slice(-24),
        { entities: workspace.entities, relationships: workspace.relationships },
      ]);
      setFuture([]);
      onUpdateGraph(nextEntities, nextRelationships, auditAction);
    },
    [onUpdateGraph, workspace.entities, workspace.relationships]
  );

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((prev) => prev.slice(0, -1));
    setFuture((prev) => [
      { entities: workspace.entities, relationships: workspace.relationships },
      ...prev.slice(0, 24),
    ]);
    onUpdateGraph(previous.entities, previous.relationships);
  }, [onUpdateGraph, past, workspace.entities, workspace.relationships]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((prev) => prev.slice(1));
    setPast((prev) => [
      ...prev.slice(-24),
      { entities: workspace.entities, relationships: workspace.relationships },
    ]);
    onUpdateGraph(next.entities, next.relationships);
  }, [future, onUpdateGraph, workspace.entities, workspace.relationships]);

  // Keyboard shortcuts for Undo/Redo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleRedo, handleUndo]);

  const activeEdgeIds = useMemo(() => {
    if (!activeAnalysis) return new Set<string>();
    const ids = new Set<string>();
    for (const p of activeAnalysis.dependencyPaths) {
      for (const step of p.steps) {
        ids.add(step.relationshipId);
      }
    }
    return ids;
  }, [activeAnalysis]);

  const matchingEntityIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return new Set(
      workspace.entities
        .filter((e) => {
          if (typeFilter !== 'all' && e.type !== typeFilter) return false;
          if (critFilter !== 'all' && e.criticality !== critFilter) return false;
          if (q && !e.name.toLowerCase().includes(q) && !e.description.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        })
        .map((e) => e.id)
    );
  }, [critFilter, searchQuery, typeFilter, workspace.entities]);

  const hasActiveFilter = searchQuery.trim().length > 0 || typeFilter !== 'all' || critFilter !== 'all';

  const [flowNodes, setFlowNodes] = useState<Node<DominoFlowNodeData>[]>(() =>
    syncFlowNodesFromWorkspace([], workspace.entities, {
      activeAnalysis,
      hasActiveFilter,
      matchingEntityIds,
      selectedEntityId,
    })
  );

  // Reconcile workspace entity / analysis / filter updates into controlled React Flow state
  // while preserving measured dimensions and in-flight drag state so nodes stay initialized.
  useEffect(() => {
    setFlowNodes((prev) =>
      syncFlowNodesFromWorkspace(prev, workspace.entities, {
        activeAnalysis,
        hasActiveFilter,
        matchingEntityIds,
        selectedEntityId,
        draggingNodeIds: draggingNodeIdsRef.current,
      })
    );
  }, [activeAnalysis, hasActiveFilter, matchingEntityIds, selectedEntityId, workspace.entities]);

  // Run fitView once per workspace or Auto Layout change AFTER React Flow finishes measuring nodes.
  useEffect(() => {
    if (!nodesInitialized || workspace.entities.length === 0) return;
    const fitKey = `${workspace.id}:${layoutEpoch}`;
    if (lastFittedKeyRef.current === fitKey) return;
    lastFittedKeyRef.current = fitKey;
    const frameId = window.requestAnimationFrame(() => {
      void fitView({ padding: 0.18, duration: layoutEpoch > 0 ? 220 : 0 });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [fitView, layoutEpoch, nodesInitialized, workspace.entities.length, workspace.id]);

  const flowEdges = useMemo<Edge[]>(() => {
    return workspace.relationships.map((rel) => {
      const isPropagating = activeEdgeIds.has(rel.id);
      const isSelected = rel.id === selectedEdgeId;
      const stroke = isPropagating
        ? '#f59e0b'
        : isSelected
          ? '#5b52d6'
          : rel.criticality === 'critical'
            ? '#e11d48'
            : '#64748b';

      return {
        id: rel.id,
        source: rel.sourceId,
        target: rel.targetId,
        label: rel.type === 'custom' && rel.customTypeLabel
          ? rel.customTypeLabel
          : RELATIONSHIP_TYPE_LABELS[rel.type],
        selected: isSelected,
        className: isPropagating ? 'domino-edge-propagating' : '',
        style: {
          stroke,
          strokeWidth: isPropagating ? 2.6 : isSelected ? 2.4 : 1.5,
          opacity: activeAnalysis && !isPropagating ? 0.28 : 0.92,
        },
        labelStyle: {
          fontSize: 10,
          fontWeight: 600,
          fill: 'var(--domino-text-muted)',
        },
        labelBgStyle: {
          fill: 'var(--domino-surface-strong)',
          fillOpacity: 0.9,
        },
        labelBgPadding: [5, 3] as [number, number],
        labelBgBorderRadius: 4,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 16,
          height: 16,
        },
      };
    });
  }, [activeAnalysis, activeEdgeIds, selectedEdgeId, workspace.relationships]);

  const handleNodesChange: OnNodesChange<Node<DominoFlowNodeData>> = useCallback((changes) => {
    setFlowNodes((prev) => changes.applyTo(prev));
  }, []);

  const handleNodeDragStart: OnNodeDrag<Node<DominoFlowNodeData>> = useCallback(
    (_event, node, draggedNodes) => {
      const activeNodes = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
      for (const n of activeNodes) {
        draggingNodeIdsRef.current.add(n.id);
      }
    },
    []
  );

  const handleNodeDragStop: OnNodeDrag<Node<DominoFlowNodeData>> = useCallback(
    (_event, node, draggedNodes) => {
      const finishedNodes = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
      const finalPositions = new Map<string, { x: number; y: number }>();
      for (const n of finishedNodes) {
        draggingNodeIdsRef.current.delete(n.id);
        finalPositions.set(n.id, n.position);
      }
      const { entities: updatedEntities, changed } = applyFinalDraggedPositions(
        workspace.entities,
        finalPositions
      );
      if (changed) {
        commitGraphEdit(updatedEntities, workspace.relationships);
      }
    },
    [commitGraphEdit, workspace.entities, workspace.relationships]
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) return;
      setEdgeSourceId(connection.source);
      setEdgeTargetId(connection.target);
      setEdgeType('depends_on');
      setEdgeCrit('high');
      setEdgeStrength(0.85);
      setEdgeCondition('');
      setShowAddEdge(true);
    },
    []
  );

  const handleAddNodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNodeName.trim()) return;
    const idx = workspace.entities.length;
    const created: EntityNode = {
      id: makeClientId('ent'),
      name: newNodeName.trim(),
      type: newNodeType,
      description: newNodeDesc.trim(),
      criticality: newNodeCrit,
      status: 'active',
      owner: newNodeOwner.trim() || undefined,
      tags: [],
      origin: 'user_fact',
      position: { x: 120 + (idx % 4) * 260, y: 100 + Math.floor(idx / 4) * 160 },
      updatedAt: new Date().toISOString(),
    };
    commitGraphEdit([...workspace.entities, created], workspace.relationships, `Added entity "${created.name}"`);
    setSelectedEntityId(created.id);
    setSelectedEdgeId(null);
    if (!targetEntityId) setTargetEntityId(created.id);
    setNewNodeName('');
    setNewNodeDesc('');
    setNewNodeOwner('');
    setShowAddNode(false);
  };

  const handleAddEdgeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!edgeSourceId || !edgeTargetId || edgeSourceId === edgeTargetId) return;
    const created: RelationshipEdge = {
      id: makeClientId('rel'),
      sourceId: edgeSourceId,
      targetId: edgeTargetId,
      type: edgeType,
      propagationDirection: edgeType === 'custom' ? edgeCustomDir : undefined,
      strength: edgeStrength,
      criticality: edgeCrit,
      condition: edgeCondition.trim() || undefined,
      evidenceIds: [],
      origin: 'user_fact',
      updatedAt: new Date().toISOString(),
    };
    commitGraphEdit(
      workspace.entities,
      [...workspace.relationships, created],
      `Added ${RELATIONSHIP_TYPE_LABELS[created.type]} relationship`
    );
    setSelectedEdgeId(created.id);
    setSelectedEntityId(null);
    setShowAddEdge(false);
  };

  const selectedEntity = workspace.entities.find((e) => e.id === selectedEntityId) ?? null;
  const selectedEdge = workspace.relationships.find((r) => r.id === selectedEdgeId) ?? null;

  const updateSelectedEntity = (patch: Partial<EntityNode>) => {
    if (!selectedEntity) return;
    const updated = workspace.entities.map((e) =>
      e.id === selectedEntity.id ? { ...e, ...patch, updatedAt: new Date().toISOString() } : e
    );
    commitGraphEdit(updated, workspace.relationships, `Updated entity "${selectedEntity.name}"`);
  };

  const deleteSelectedEntity = () => {
    if (!selectedEntity) return;
    const nextEntities = workspace.entities.filter((e) => e.id !== selectedEntity.id);
    const nextEdges = workspace.relationships.filter(
      (r) => r.sourceId !== selectedEntity.id && r.targetId !== selectedEntity.id
    );
    commitGraphEdit(nextEntities, nextEdges, `Removed entity "${selectedEntity.name}"`);
    setSelectedEntityId(nextEntities[0]?.id ?? null);
  };

  const updateSelectedEdge = (patch: Partial<RelationshipEdge>) => {
    if (!selectedEdge) return;
    const updated = workspace.relationships.map((r) =>
      r.id === selectedEdge.id ? { ...r, ...patch, updatedAt: new Date().toISOString() } : r
    );
    commitGraphEdit(workspace.entities, updated, `Updated relationship ${selectedEdge.id}`);
  };

  const deleteSelectedEdge = () => {
    if (!selectedEdge) return;
    const nextEdges = workspace.relationships.filter((r) => r.id !== selectedEdge.id);
    commitGraphEdit(workspace.entities, nextEdges, `Removed relationship ${selectedEdge.id}`);
    setSelectedEdgeId(null);
  };

  const handleAutoLayout = () => {
    const laidOut = computeTopologicalLayout(workspace.entities, workspace.relationships);
    commitGraphEdit(laidOut, workspace.relationships, 'Applied automatic topological layout');
    setLayoutEpoch((n) => n + 1);
  };

  const handleFitView = () => {
    if (!nodesInitialized || workspace.entities.length === 0) return;
    void fitView({ padding: 0.18, duration: 220 });
  };

  const entityNameById = (id: string) => workspace.entities.find((e) => e.id === id)?.name ?? id;

  return (
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-40 domino-ambient-bg p-4 flex flex-col gap-3'
          : 'flex flex-col gap-3 h-[calc(100vh-8.5rem)] min-h-[620px]'
      }
    >
      {/* Studio Toolbar */}
      <div className="glass-toolbar rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddNode(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Entity
          </button>

          <button
            type="button"
            onClick={() => {
              setEdgeSourceId(workspace.entities[0]?.id ?? '');
              setEdgeTargetId(workspace.entities[1]?.id ?? '');
              setShowAddEdge(true);
            }}
            disabled={workspace.entities.length < 2}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium glass-surface-subtle text-slate-800 dark:text-slate-100 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5" />
            Add Relationship
          </button>

          <div className="h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 hidden sm:block" />

          <button
            type="button"
            onClick={handleUndo}
            disabled={past.length === 0}
            aria-label="Undo graph edit"
            title="Undo (Ctrl+Z)"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-35"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={future.length === 0}
            aria-label="Redo graph edit"
            title="Redo (Ctrl+Shift+Z)"
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-35"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleAutoLayout}
            disabled={workspace.entities.length === 0}
            aria-label="Automatic graph layout"
            title="Auto-layout"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-35 whitespace-nowrap"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            Auto Layout
          </button>
          <button
            type="button"
            onClick={handleFitView}
            disabled={workspace.entities.length === 0}
            aria-label="Fit graph to viewport"
            title="Fit View"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-35 whitespace-nowrap"
          >
            <Crosshair className="w-3.5 h-3.5" />
            Fit View
          </button>
        </div>

        {/* Search & Filters + View Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter entities..."
              aria-label="Filter graph entities"
              className="pl-8 pr-3 py-1.5 w-40 rounded-lg text-xs bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#5b52d6]"
            />
          </div>

          <select
            aria-label="Filter by entity type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as EntityType | 'all')}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200"
          >
            <option value="all">All Types</option>
            {Object.entries(ENTITY_TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by criticality"
            value={critFilter}
            onChange={(e) => setCritFilter(e.target.value as CriticalityLevel | 'all')}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200"
          >
            <option value="all">All Criticality</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <button
            type="button"
            onClick={() => void onSaveWorkspace()}
            disabled={saving || workspace.isDemo}
            title={
              workspace.isDemo
                ? 'Demonstration workspace runs in-memory; create a Cloud Workspace to save to Firestore'
                : 'Save graph snapshot to Cloud Firestore'
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium glass-surface-subtle text-slate-800 dark:text-slate-100 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-45 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : hasUnsavedChanges && !workspace.isDemo ? 'Save Changes' : 'Saved'}
          </button>

          <button
            type="button"
            onClick={() => setFullscreen((f) => !f)}
            aria-label={fullscreen ? 'Exit fullscreen canvas' : 'Enter fullscreen canvas'}
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10"
          >
            {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            aria-label={inspectorOpen ? 'Collapse inspection panel' : 'Expand inspection panel'}
            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/10"
          >
            {inspectorOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Deterministic Impact Propagation Bar */}
      <div className="glass-toolbar rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
            <GitBranch className="w-3.5 h-3.5 text-[#0e8fa3] dark:text-[#56c2d6]" />
            Impact Propagation Mode
          </span>

          <select
            aria-label="Select changed entity for impact analysis"
            value={targetEntityId}
            onChange={(e) => setTargetEntityId(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 max-w-[260px]"
          >
            {workspace.entities.length === 0 ? (
              <option value="">No entities yet</option>
            ) : (
              workspace.entities.map((e) => (
                <option key={e.id} value={e.id}>
                  Change: {e.name}
                </option>
              ))
            )}
          </select>

          <select
            aria-label="Traversal algorithm"
            value={traversalMode}
            onChange={(e) => setTraversalMode(e.target.value as 'bfs' | 'dfs')}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
          >
            <option value="bfs">BFS Shortest Hop</option>
            <option value="dfs">DFS Deep Paths</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <span>Depth</span>
            <input
              type="number"
              min={1}
              max={8}
              value={maxDepth}
              onChange={(e) => setMaxDepth(Math.max(1, Math.min(8, Number(e.target.value) || 4)))}
              aria-label="Maximum propagation depth"
              className="w-12 px-2 py-1 rounded-lg text-xs tabular-metric bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
          </label>

          {analysisRunning ? (
            <button
              type="button"
              onClick={onCancelAnalysis}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 transition-colors"
            >
              <Square className="w-3 h-3" />
              Cancel
            </button>
          ) : (
            <button
              type="button"
              disabled={!targetEntityId}
              onClick={() =>
                void onRunPropagation({
                  decisionTitle: `Impact of changing or disabling ${entityNameById(targetEntityId)}`,
                  changedEntityIds: [targetEntityId],
                  traversalMode,
                  maxDepth,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#0e8fa3] hover:bg-[#0b798b] text-white disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <Play className="w-3 h-3" />
              Run Propagation
            </button>
          )}

          {activeAnalysis && (
            <button
              type="button"
              onClick={onClearPropagation}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white underline"
            >
              Clear Highlight
            </button>
          )}
        </div>

        {activeAnalysis && (
          <div className="flex flex-wrap items-center gap-3 text-xs tabular-metric text-slate-700 dark:text-slate-200">
            <span className="font-semibold text-amber-600 dark:text-amber-400">
              {activeAnalysis.directlyAffected.length} direct
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-cyan-700 dark:text-cyan-400">
              {activeAnalysis.indirectlyAffected.length} indirect
            </span>
            <span aria-hidden="true">·</span>
            <span>Severity {activeAnalysis.riskSummary.overallSeverityScore}/100</span>
            <span aria-hidden="true">·</span>
            <span>Evidence {activeAnalysis.riskSummary.evidenceQualityScore}/100</span>
            <span aria-hidden="true">·</span>
            <span>Uncertainty {activeAnalysis.riskSummary.uncertaintyScore}/100</span>
          </div>
        )}
      </div>

      {/* Main Split: Canvas + Collapsible Inspector */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3">
        <div
          data-testid="consequence-graph-canvas"
          className="min-h-[380px] flex-1 min-w-0 glass-panel rounded-2xl overflow-hidden relative"
        >
          {workspace.entities.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
              <GitBranch className="w-10 h-10 text-slate-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Empty Consequence Graph
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md">
                Add your first entity node (such as a service, database, process, or external provider) and connect directed relationships to begin impact modeling.
              </p>
              <button
                type="button"
                onClick={() => setShowAddNode(true)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2] transition-colors"
              >
                <Plus className="w-4 h-4" />
                Add First Entity
              </button>
            </div>
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              onNodesChange={handleNodesChange}
              onNodeDragStart={handleNodeDragStart}
              onNodeDragStop={handleNodeDragStop}
              onConnect={handleConnect}
              onNodeClick={(_e, node) => {
                setSelectedEntityId(node.id);
                setSelectedEdgeId(null);
                setInspectorOpen(true);
              }}
              onEdgeClick={(_e, edge) => {
                setSelectedEdgeId(edge.id);
                setSelectedEntityId(null);
                setInspectorOpen(true);
              }}
              minZoom={0.2}
              maxZoom={2}
              multiSelectionKeyCode="Shift"
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="rgba(148,163,184,0.28)" />
              <Controls showInteractive={false} />
              <MiniMap
                className="hidden sm:block"
                nodeStrokeWidth={2}
                maskColor="rgba(15, 23, 42, 0.16)"
                nodeColor={(node) => {
                  const impact = (node.data as DominoFlowNodeData)?.impact;
                  if (impact?.impactKind === 'changed') return '#f43f5e';
                  if (impact?.impactKind === 'direct') return '#f59e0b';
                  if (impact?.impactKind === 'indirect') return '#06b6d4';
                  return '#5b52d6';
                }}
              />
            </ReactFlow>
          )}
        </div>

        {/* Collapsible Inspector Panel */}
        {inspectorOpen && (
          <aside
            aria-label="Entity and relationship inspector"
            className="w-full lg:w-80 xl:w-96 shrink-0 glass-inspector domino-scroll rounded-2xl p-4 overflow-y-auto space-y-5"
          >
            {selectedEntity ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className={`text-xs font-medium ${originTextClass(selectedEntity.origin)}`}>
                      {ORIGIN_LABELS[selectedEntity.origin]} · {ENTITY_TYPE_LABELS[selectedEntity.type]}
                    </p>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5 break-words">
                      {selectedEntity.name}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={deleteSelectedEntity}
                    aria-label={`Delete entity ${selectedEntity.name}`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Editable Properties */}
                <div className="space-y-3 pt-3 border-t border-slate-200/70 dark:border-slate-700/60">
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 dark:text-slate-400">Name</label>
                    <input
                      type="text"
                      value={selectedEntity.name}
                      onChange={(e) => updateSelectedEntity({ name: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">Type</label>
                      <select
                        value={selectedEntity.type}
                        onChange={(e) => updateSelectedEntity({ type: e.target.value as EntityType })}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      >
                        {Object.entries(ENTITY_TYPE_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">Criticality</label>
                      <select
                        value={selectedEntity.criticality}
                        onChange={(e) => updateSelectedEntity({ criticality: e.target.value as CriticalityLevel })}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 dark:text-slate-400">Owner / Team</label>
                    <input
                      type="text"
                      value={selectedEntity.owner ?? ''}
                      onChange={(e) => updateSelectedEntity({ owner: e.target.value })}
                      placeholder="Unassigned"
                      className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 dark:text-slate-400">Description</label>
                    <textarea
                      rows={2}
                      value={selectedEntity.description}
                      onChange={(e) => updateSelectedEntity({ description: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {/* Active Propagation Finding for Selected Entity */}
                {activeAnalysis?.allAffectedMap[selectedEntity.id] && (
                  <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/60 space-y-2">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Propagation Impact (Deterministic)
                    </h3>
                    {(() => {
                      const imp = activeAnalysis.allAffectedMap[selectedEntity.id];
                      return (
                        <div className="space-y-2 text-xs">
                          <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                            {imp.explanation}
                          </p>
                          <div className="grid grid-cols-3 gap-2 tabular-metric">
                            <div className="glass-surface-subtle rounded-lg p-2">
                              <div className="text-[11px] text-slate-500">Severity</div>
                              <div className="font-semibold text-slate-900 dark:text-white">{imp.severityScore}/100</div>
                            </div>
                            <div className="glass-surface-subtle rounded-lg p-2">
                              <div className="text-[11px] text-slate-500">Evidence</div>
                              <div className="font-semibold text-slate-900 dark:text-white">{imp.evidenceQualityScore}/100</div>
                            </div>
                            <div className="glass-surface-subtle rounded-lg p-2">
                              <div className="text-[11px] text-slate-500">Uncertainty</div>
                              <div className="font-semibold text-slate-900 dark:text-white">{imp.uncertaintyScore}/100</div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Incoming & Outgoing Relationships */}
                <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/60 space-y-3">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1.5">
                      Outgoing Relationships (
                      {workspace.relationships.filter((r) => r.sourceId === selectedEntity.id).length})
                    </h3>
                    <div className="space-y-1.5">
                      {workspace.relationships
                        .filter((r) => r.sourceId === selectedEntity.id)
                        .map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => {
                              setSelectedEdgeId(r.id);
                              setSelectedEntityId(null);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs glass-surface-subtle hover:bg-slate-900/5 dark:hover:bg-white/10"
                          >
                            <span className="text-slate-500 dark:text-slate-400">
                              {RELATIONSHIP_TYPE_LABELS[r.type]}
                            </span>{' '}
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {entityNameById(r.targetId)}
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1.5">
                      Incoming Relationships (
                      {workspace.relationships.filter((r) => r.targetId === selectedEntity.id).length})
                    </h3>
                    <div className="space-y-1.5">
                      {workspace.relationships
                        .filter((r) => r.targetId === selectedEntity.id)
                        .map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => {
                              setSelectedEdgeId(r.id);
                              setSelectedEntityId(null);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs glass-surface-subtle hover:bg-slate-900/5 dark:hover:bg-white/10"
                          >
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {entityNameById(r.sourceId)}
                            </span>{' '}
                            <span className="text-slate-500 dark:text-slate-400">
                              {RELATIONSHIP_TYPE_LABELS[r.type]}
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                </div>

                {/* Linked Evidence, Assumptions, Constraints, Scenarios */}
                <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/60 space-y-3 text-xs">
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Evidence ({workspace.evidence.filter((ev) => ev.linkedEntityIds.includes(selectedEntity.id)).length})
                    </h3>
                    {workspace.evidence.filter((ev) => ev.linkedEntityIds.includes(selectedEntity.id)).map((ev) => (
                      <p key={ev.id} className="mt-1 text-slate-600 dark:text-slate-300">
                        {ev.title} · <span className="text-slate-500">{ev.confidence}</span>
                      </p>
                    ))}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Constraints ({workspace.constraints.filter((c) => c.linkedEntityIds.includes(selectedEntity.id)).length})
                    </h3>
                    {workspace.constraints.filter((c) => c.linkedEntityIds.includes(selectedEntity.id)).map((c) => (
                      <p key={c.id} className="mt-1 text-slate-600 dark:text-slate-300">
                        {c.title}
                      </p>
                    ))}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Assumptions ({workspace.assumptions.filter((a) => a.linkedEntityIds.includes(selectedEntity.id)).length})
                    </h3>
                    {workspace.assumptions.filter((a) => a.linkedEntityIds.includes(selectedEntity.id)).map((a) => (
                      <p key={a.id} className="mt-1 text-slate-600 dark:text-slate-300">
                        {a.statement} · <span className="text-amber-600 dark:text-amber-400">{a.verified ? 'Verified' : 'Unverified'}</span>
                      </p>
                    ))}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Related Scenarios ({workspace.scenarios.filter((s) => s.operations.some((op) => op.targetEntityId === selectedEntity.id)).length})
                    </h3>
                    {workspace.scenarios
                      .filter((s) => s.operations.some((op) => op.targetEntityId === selectedEntity.id))
                      .map((s) => (
                        <p key={s.id} className="mt-1 text-slate-600 dark:text-slate-300">
                          {s.name}
                        </p>
                      ))}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                      Recent Analysis History
                    </h3>
                    {workspace.analysisRuns.filter((r) => Boolean(r.deterministicResult.allAffectedMap[selectedEntity.id])).slice(0, 3).map((r) => (
                      <p key={r.id} className="mt-1 text-slate-600 dark:text-slate-300 tabular-metric">
                        {r.scenarioName} · {formatShortDate(r.createdAt)}
                      </p>
                    ))}
                  </div>
                </div>
              </>
            ) : selectedEdge ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className={`text-xs font-medium ${originTextClass(selectedEdge.origin)}`}>
                      Directed Relationship · {ORIGIN_LABELS[selectedEdge.origin]}
                    </p>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {entityNameById(selectedEdge.sourceId)} → {entityNameById(selectedEdge.targetId)}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={deleteSelectedEdge}
                    aria-label="Delete selected relationship"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="text-xs glass-surface-subtle rounded-xl p-3 space-y-1">
                  <div className="font-medium text-slate-800 dark:text-slate-100">
                    Impact Propagation Semantics
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">
                    {resolvePropagationDirection(selectedEdge) === 'target_to_source'
                      ? `Changes at ${entityNameById(selectedEdge.targetId)} propagate to ${entityNameById(selectedEdge.sourceId)}.`
                      : resolvePropagationDirection(selectedEdge) === 'source_to_target'
                        ? `Changes at ${entityNameById(selectedEdge.sourceId)} propagate to ${entityNameById(selectedEdge.targetId)}.`
                        : 'Impact propagates bidirectionally with 0.75 damping.'}
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 dark:text-slate-400">Relationship Type</label>
                    <select
                      value={selectedEdge.type}
                      onChange={(e) => updateSelectedEdge({ type: e.target.value as RelationshipType })}
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    >
                      {Object.entries(RELATIONSHIP_TYPE_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">Criticality</label>
                      <select
                        value={selectedEdge.criticality}
                        onChange={(e) => updateSelectedEdge({ criticality: e.target.value as CriticalityLevel })}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">
                        Strength ({selectedEdge.strength.toFixed(2)})
                      </label>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={selectedEdge.strength}
                        onChange={(e) => updateSelectedEdge({ strength: Number(e.target.value) })}
                        className="w-full accent-[#5b52d6]"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 dark:text-slate-400">Optional Condition</label>
                    <input
                      type="text"
                      value={selectedEdge.condition ?? ''}
                      onChange={(e) => updateSelectedEdge({ condition: e.target.value })}
                      placeholder="e.g., When JWKS cache expires"
                      className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="py-12 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Inspector Ready</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Select any entity node or directed edge on the canvas to inspect properties, propagation paths, evidence, and constraints.
                </p>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Add Entity Modal */}
      {showAddNode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Add entity"
          onClick={() => setShowAddNode(false)}
        >
          <form
            onSubmit={handleAddNodeSubmit}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Add Entity Node</h2>
              <button type="button" onClick={() => setShowAddNode(false)} aria-label="Close add entity dialog">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="node-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Entity Name
              </label>
              <input
                id="node-name"
                type="text"
                required
                value={newNodeName}
                onChange={(e) => setNewNodeName(e.target.value)}
                placeholder="e.g., Session Token Cache"
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="node-type" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Entity Type
                </label>
                <select
                  id="node-type"
                  value={newNodeType}
                  onChange={(e) => setNewNodeType(e.target.value as EntityType)}
                  className="w-full px-3 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {Object.entries(ENTITY_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="node-crit" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Criticality
                </label>
                <select
                  id="node-crit"
                  value={newNodeCrit}
                  onChange={(e) => setNewNodeCrit(e.target.value as CriticalityLevel)}
                  className="w-full px-3 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="node-owner" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Owner / Responsible Role
              </label>
              <input
                id="node-owner"
                type="text"
                value={newNodeOwner}
                onChange={(e) => setNewNodeOwner(e.target.value)}
                placeholder="e.g., Security Engineering"
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="node-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Description
              </label>
              <textarea
                id="node-desc"
                rows={2}
                value={newNodeDesc}
                onChange={(e) => setNewNodeDesc(e.target.value)}
                placeholder="Role and operational responsibility in the system..."
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddNode(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2]"
              >
                Add Entity
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Relationship Modal */}
      {showAddEdge && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Add directed relationship"
          onClick={() => setShowAddEdge(false)}
        >
          <form
            onSubmit={handleAddEdgeSubmit}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Create Directed Relationship
              </h2>
              <button type="button" onClick={() => setShowAddEdge(false)} aria-label="Close relationship dialog">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="edge-src" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Source Entity
                </label>
                <select
                  id="edge-src"
                  value={edgeSourceId}
                  onChange={(e) => setEdgeSourceId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {workspace.entities.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="edge-tgt" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Entity
                </label>
                <select
                  id="edge-tgt"
                  value={edgeTargetId}
                  onChange={(e) => setEdgeTargetId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {workspace.entities.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="edge-type" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Relationship Semantics
              </label>
              <select
                id="edge-type"
                value={edgeType}
                onChange={(e) => setEdgeType(e.target.value as RelationshipType)}
                className="w-full px-3 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                {Object.entries(RELATIONSHIP_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>

            {edgeType === 'custom' && (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Propagation Direction
                </label>
                <select
                  value={edgeCustomDir}
                  onChange={(e) => setEdgeCustomDir(e.target.value as PropagationDirection)}
                  className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  <option value="source_to_target">Source change propagates to Target</option>
                  <option value="target_to_source">Target change propagates to Source</option>
                  <option value="bidirectional">Bidirectional propagation</option>
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="edge-crit" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Criticality
                </label>
                <select
                  id="edge-crit"
                  value={edgeCrit}
                  onChange={(e) => setEdgeCrit(e.target.value as CriticalityLevel)}
                  className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Coupling Strength ({edgeStrength.toFixed(2)})
                </label>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={edgeStrength}
                  onChange={(e) => setEdgeStrength(Number(e.target.value))}
                  className="w-full accent-[#5b52d6] mt-2"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="edge-cond" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Condition (Optional)
              </label>
              <input
                id="edge-cond"
                type="text"
                value={edgeCondition}
                onChange={(e) => setEdgeCondition(e.target.value)}
                placeholder="e.g., Only during peak checkout traffic"
                className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddEdge(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!edgeSourceId || !edgeTargetId || edgeSourceId === edgeTargetId}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2] disabled:opacity-40"
              >
                Create Relationship
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export const GraphStudioView: React.FC<GraphStudioViewProps> = (props) => (
  <ReactFlowProvider>
    <GraphStudioInner {...props} />
  </ReactFlowProvider>
);
