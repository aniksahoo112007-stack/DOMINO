import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, RotateCcw, Sparkles } from 'lucide-react';
import { runDeterministicAnalysis } from '../../engine/graphEngine';
import type { EntityNode, RelationshipEdge } from '../../types/domino';
import { AnimatedNumber, useDominoReducedMotion } from '../motion/MotionPrimitives';

interface DemoNodeLayout {
  id: string;
  label: string;
  role: string;
  x: number;
  y: number;
}

const NOW_ISO = '2026-01-01T00:00:00.000Z';

const DEMO_NODES: DemoNodeLayout[] = [
  { id: 'idp', label: 'Identity Provider', role: 'Auth Core', x: 78, y: 158 },
  { id: 'gw', label: 'API Gateway', role: 'Edge Proxy', x: 252, y: 82 },
  { id: 'core', label: 'Backend Core', role: 'Service', x: 252, y: 236 },
  { id: 'web', label: 'Web App', role: 'Client', x: 438, y: 54 },
  { id: 'billing', label: 'Billing Pipeline', role: 'Finance', x: 438, y: 158 },
  { id: 'audit', label: 'Audit Telemetry', role: 'Compliance', x: 438, y: 262 },
  { id: 'mobile', label: 'Mobile Client', role: 'Client', x: 610, y: 112 },
];

const DEMO_ENTITIES: EntityNode[] = DEMO_NODES.map((n) => ({
  id: n.id,
  name: n.label,
  type: n.id === 'idp' ? 'external_provider' : n.id === 'billing' ? 'business_process' : 'service',
  description: n.role,
  criticality: n.id === 'idp' || n.id === 'gw' || n.id === 'core' ? 'critical' : 'high',
  status: 'active',
  origin: 'user_fact',
  tags: [n.role.toLowerCase()],
  position: { x: n.x, y: n.y },
  updatedAt: NOW_ISO,
}));

const DEMO_EDGES: RelationshipEdge[] = [
  {
    id: 'e1',
    sourceId: 'gw',
    targetId: 'idp',
    type: 'authenticates_through',
    propagationDirection: 'target_to_source',
    strength: 0.92,
    criticality: 'critical',
    evidenceIds: ['demo-ev-1'],
    origin: 'user_fact',
    description: 'Token verification',
    updatedAt: NOW_ISO,
  },
  {
    id: 'e2',
    sourceId: 'core',
    targetId: 'idp',
    type: 'depends_on',
    propagationDirection: 'target_to_source',
    strength: 0.85,
    criticality: 'critical',
    evidenceIds: ['demo-ev-2'],
    origin: 'user_fact',
    description: 'User profile claims',
    updatedAt: NOW_ISO,
  },
  {
    id: 'e3',
    sourceId: 'web',
    targetId: 'gw',
    type: 'depends_on',
    propagationDirection: 'target_to_source',
    strength: 0.9,
    criticality: 'high',
    evidenceIds: ['demo-ev-3'],
    origin: 'user_fact',
    description: 'Authenticated API traffic',
    updatedAt: NOW_ISO,
  },
  {
    id: 'e4',
    sourceId: 'billing',
    targetId: 'core',
    type: 'depends_on',
    propagationDirection: 'target_to_source',
    strength: 0.8,
    criticality: 'high',
    evidenceIds: ['demo-ev-4'],
    origin: 'user_fact',
    description: 'Account entitlement checks',
    updatedAt: NOW_ISO,
  },
  {
    id: 'e5',
    sourceId: 'audit',
    targetId: 'core',
    type: 'depends_on',
    propagationDirection: 'target_to_source',
    strength: 0.72,
    criticality: 'medium',
    evidenceIds: ['demo-ev-5'],
    origin: 'user_fact',
    description: 'Security event stream',
    updatedAt: NOW_ISO,
  },
  {
    id: 'e6',
    sourceId: 'mobile',
    targetId: 'gw',
    type: 'depends_on',
    propagationDirection: 'target_to_source',
    strength: 0.88,
    criticality: 'high',
    evidenceIds: ['demo-ev-6'],
    origin: 'user_fact',
    description: 'Session refresh & API calls',
    updatedAt: NOW_ISO,
  },
];

const SELECTABLE_ORIGINS = ['idp', 'gw', 'core'] as const;

export function HeroConsequenceDemo({ onExploreDemo }: { onExploreDemo: () => void }) {
  const reduced = useDominoReducedMotion();
  const [originId, setOriginId] = useState<string>('idp');
  const [visibleDepth, setVisibleDepth] = useState<number>(3);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const timersRef = useRef<number[]>([]);

  const analysis = useMemo(
    () =>
      runDeterministicAnalysis(
        {
          entities: DEMO_ENTITIES,
          relationships: DEMO_EDGES,
        },
        {
          decisionTitle: `Illustrative impact from ${originId}`,
          changedEntityIds: [originId],
          maxDepth: 3,
          traversalMode: 'bfs',
        }
      ),
    [originId]
  );

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
  }, []);

  const triggerWave = useCallback(
    (targetOrigin: string) => {
      clearTimers();
      setOriginId(targetOrigin);
      if (reduced) {
        setVisibleDepth(3);
        setIsPlaying(false);
        return;
      }
      setIsPlaying(true);
      setVisibleDepth(0);
      timersRef.current.push(
        window.setTimeout(() => setVisibleDepth(1), 240),
        window.setTimeout(() => setVisibleDepth(2), 620),
        window.setTimeout(() => {
          setVisibleDepth(3);
          setIsPlaying(false);
        }, 1000)
      );
    },
    [clearTimers, reduced]
  );

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const affectedList = useMemo(
    () => [...analysis.directlyAffected, ...analysis.indirectlyAffected],
    [analysis.directlyAffected, analysis.indirectlyAffected]
  );

  const depthByEntity = useMemo(() => {
    const map = new Map<string, number>();
    map.set(originId, 0);
    for (const c of affectedList) {
      map.set(c.entityId, c.minDepth);
    }
    return map;
  }, [affectedList, originId]);

  const activeEdgeIds = useMemo(() => {
    const set = new Set<string>();
    for (const edge of DEMO_EDGES) {
      const providerDepth = depthByEntity.get(edge.targetId);
      const dependentDepth = depthByEntity.get(edge.sourceId);
      if (
        providerDepth !== undefined &&
        dependentDepth !== undefined &&
        dependentDepth === providerDepth + 1 &&
        dependentDepth <= visibleDepth
      ) {
        set.add(edge.id);
      }
    }
    return set;
  }, [depthByEntity, visibleDepth]);

  const visibleDirectCount = analysis.directlyAffected.filter((c) => c.minDepth <= visibleDepth).length;
  const visibleIndirectCount = analysis.indirectlyAffected.filter((c) => c.minDepth <= visibleDepth).length;
  const visibleAffectedTotal = visibleDirectCount + visibleIndirectCount;

  const nodeById = useMemo(() => new Map(DEMO_NODES.map((n) => [n.id, n])), []);

  return (
    <div className="glass-panel-strong relative overflow-hidden rounded-3xl p-4 sm:p-5">
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--domino-border)] pb-3">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--domino-accent)]">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Illustrative Interactive Demonstration</span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--domino-text-muted)]">
            Click a node to run DOMINO&apos;s live deterministic BFS propagation engine.
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => triggerWave(originId)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-2.5 py-1.5 text-xs font-medium text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
          >
            <Play className="h-3 w-3" />
            <span>{isPlaying ? 'Propagating...' : 'Replay Wave'}</span>
          </button>
          <button
            type="button"
            onClick={() => triggerWave('idp')}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--domino-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
            aria-label="Reset interactive demo"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Origin Quick-Select Controls */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium text-[var(--domino-text-subtle)]">Decision origin:</span>
        {SELECTABLE_ORIGINS.map((id) => {
          const n = nodeById.get(id)!;
          const active = originId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => triggerWave(id)}
              className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                active
                  ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                  : 'border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)] hover:border-[var(--domino-border-strong)] hover:text-[var(--domino-text)]'
              }`}
            >
              {n.label}
            </button>
          );
        })}
      </div>

      {/* Deterministic SVG Dependency Canvas */}
      <div className="relative mt-3 overflow-hidden rounded-2xl border border-[var(--domino-border)] bg-[var(--domino-bg-elevated)]/75">
        <svg
          viewBox="0 0 700 320"
          className="h-[250px] w-full sm:h-[290px]"
          role="img"
          aria-label="Interactive consequence propagation graph showing origin node and direct or indirect downstream impacts"
        >
          <defs>
            <pattern id="hero-dots" width="22" height="22" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill="currentColor" className="text-slate-400/25 dark:text-slate-500/25" />
            </pattern>
            <marker id="hero-arrow-active" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0,0.5 L6.5,3.5 L0,6.5 Z" fill="#544bd4" />
            </marker>
            <marker id="hero-arrow-muted" markerWidth="6" markerHeight="6" refX="5.5" refY="3" orient="auto">
              <path d="M0,0.5 L6,3 L0,5.5 Z" fill="rgba(148,163,184,0.5)" />
            </marker>
          </defs>
          <rect width="700" height="320" fill="url(#hero-dots)" />

          {DEMO_EDGES.map((edge) => {
            const from = nodeById.get(edge.targetId)!;
            const to = nodeById.get(edge.sourceId)!;
            const active = activeEdgeIds.has(edge.id);
            const dx = to.x - from.x;
            const dy = to.y - from.y;
            const len = Math.hypot(dx, dy) || 1;
            const padStart = 58;
            const padEnd = 62;
            const x1 = from.x + (dx / len) * padStart;
            const y1 = from.y + (dy / len) * padStart;
            const x2 = to.x - (dx / len) * padEnd;
            const y2 = to.y - (dy / len) * padEnd;
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - (Math.abs(dy) < 20 ? 12 : 0);

            return (
              <path
                key={edge.id}
                d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                fill="none"
                stroke={active ? 'var(--domino-accent)' : 'rgba(148, 163, 184, 0.38)'}
                strokeWidth={active ? 2.4 : 1.4}
                markerEnd={active ? 'url(#hero-arrow-active)' : 'url(#hero-arrow-muted)'}
                className={active ? 'domino-edge-propagating transition-colors duration-300' : 'transition-colors duration-300'}
              />
            );
          })}

          {DEMO_NODES.map((node) => {
            const depth = depthByEntity.get(node.id);
            const isOrigin = node.id === originId;
            const isReached = depth !== undefined && depth <= visibleDepth;
            const isDirect = isReached && depth === 1;
            const isIndirect = isReached && depth !== undefined && depth >= 2;

            const strokeColor = isOrigin
              ? '#544bd4'
              : isDirect
                ? '#d97706'
                : isIndirect
                  ? '#0b8398'
                  : 'rgba(148,163,184,0.35)';

            const badgeLabel = isOrigin
              ? 'ORIGIN'
              : isDirect
                ? 'DIRECT · H1'
                : isIndirect
                  ? `INDIRECT · H${depth}`
                  : 'UNAFFECTED';

            const badgeFill = isOrigin
              ? '#544bd4'
              : isDirect
                ? '#d97706'
                : isIndirect
                  ? '#0b8398'
                  : '#64748b';

            return (
              <g
                key={node.id}
                transform={`translate(${node.x - 62}, ${node.y - 26})`}
                onClick={() => triggerWave(node.id)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={`Set ${node.label} as decision origin`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    triggerWave(node.id);
                  }
                }}
              >
                {isOrigin && (
                  <rect
                    x="-4"
                    y="-4"
                    width="132"
                    height="60"
                    rx="15"
                    fill="none"
                    stroke="#544bd4"
                    strokeOpacity="0.28"
                    strokeWidth="3"
                  />
                )}
                <rect
                  x="0"
                  y="0"
                  width="124"
                  height="52"
                  rx="12"
                  fill="var(--domino-surface-opaque)"
                  stroke={strokeColor}
                  strokeWidth={isOrigin || isReached ? 2 : 1.2}
                />
                <text
                  x="10"
                  y="16"
                  fontSize="8.5"
                  fontWeight="700"
                  letterSpacing="0.06em"
                  fill={badgeFill}
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {badgeLabel}
                </text>
                <text
                  x="10"
                  y="32"
                  fontSize="11.5"
                  fontWeight="700"
                  fill="var(--domino-text)"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {node.label}
                </text>
                <text
                  x="10"
                  y="44"
                  fontSize="9"
                  fill="var(--domino-text-subtle)"
                  style={{ fontFamily: 'var(--font-sans)' }}
                >
                  {node.role}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Real Calculated Deterministic Metrics Bar */}
      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="glass-surface-subtle rounded-xl px-3 py-2">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Affected Entities</div>
          <div className="mt-0.5 text-lg font-bold text-[var(--domino-text)]">
            <AnimatedNumber value={visibleAffectedTotal} />
            <span className="ml-1 text-xs font-normal text-[var(--domino-text-subtle)]">/ 6</span>
          </div>
        </div>
        <div className="glass-surface-subtle rounded-xl px-3 py-2">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Direct · Indirect</div>
          <div className="mt-0.5 font-mono text-lg font-bold text-[var(--domino-text)] tabular-metric">
            <AnimatedNumber value={visibleDirectCount} />
            <span className="mx-1 text-[var(--domino-text-subtle)]">·</span>
            <AnimatedNumber value={visibleIndirectCount} />
          </div>
        </div>
        <div className="glass-surface-subtle rounded-xl px-3 py-2">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Heuristic Severity</div>
          <div className="mt-0.5 text-lg font-bold text-[var(--domino-accent)]">
            <AnimatedNumber
              value={visibleDepth === 0 ? 0 : analysis.riskSummary.overallSeverityScore}
              suffix="/100"
            />
          </div>
        </div>
        <div className="glass-surface-subtle flex flex-col justify-between rounded-xl px-3 py-2">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Engine Mode</div>
          <button
            type="button"
            onClick={onExploreDemo}
            className="mt-0.5 text-left text-xs font-semibold text-[var(--domino-cyan)] hover:underline"
          >
            Open Full Sandbox →
          </button>
        </div>
      </div>
    </div>
  );
}
