import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  GitCompare,
  Loader2,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { apiClient, ApiClientError } from '../services/apiClient';
import { compareScenarios } from '../engine/simulationEngine';
import type {
  AiAnalysisArtifact,
  CriticalityLevel,
  ProviderAttemptDiagnostic,
  Scenario,
  ScenarioComparisonResult,
  ScenarioOperation,
  ScenarioOperationType,
  WorkspaceDocument,
} from '../types/domino';
import { RELATIONSHIP_TYPE_LABELS, makeClientId } from '../utils/formatters';
import { AnimatedNumber } from '../components/motion/MotionPrimitives';

interface SimulationLabViewProps {
  workspace: WorkspaceDocument;
  preferredProviderId: string;
  onSaveScenarios: (scenarios: Scenario[], auditAction: string) => void;
  onRefreshDiagnostics?: () => void;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
}

const OP_LABELS: Record<ScenarioOperationType, string> = {
  disable_service: 'Disable Service / Component',
  replace_provider: 'Replace Provider / Entity',
  remove_dependency: 'Remove Dependency Edge',
  change_resource_availability: 'Change Resource Availability',
  modify_constraint: 'Modify / Add Constraint',
  introduce_component: 'Introduce New Component',
  change_relationship_criticality: 'Change Relationship Criticality',
};

export const SimulationLabView: React.FC<SimulationLabViewProps> = ({
  workspace,
  preferredProviderId,
  onSaveScenarios,
  onRefreshDiagnostics,
  onNotify,
}) => {
  const [scenarioAId, setScenarioAId] = useState<string>(workspace.scenarios[0]?.id ?? '');
  const [scenarioBId, setScenarioBId] = useState<string>(
    workspace.scenarios[1]?.id ?? workspace.scenarios[0]?.id ?? ''
  );
  const [comparison, setComparison] = useState<ScenarioComparisonResult | null>(null);
  const [comparedScenarios, setComparedScenarios] = useState<{ baseline: Scenario; proposed: Scenario } | null>(null);
  const [comparing, setComparing] = useState(false);

  // Optional AI interpretation of comparison (clearly separated from deterministic results)
  const [aiInterpretation, setAiInterpretation] = useState<AiAnalysisArtifact | null>(null);
  const [aiError, setAiError] = useState<{
    message: string;
    errorCode?: string;
    requestId?: string;
    cancelled?: boolean;
    attempts?: ProviderAttemptDiagnostic[];
  } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiElapsedSec, setAiElapsedSec] = useState(0);
  const [aiTab, setAiTab] = useState<'summary' | 'entities' | 'mitigations' | 'gaps'>('summary');
  const [showExecutionTrace, setShowExecutionTrace] = useState(false);
  const aiAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!aiLoading) {
      setAiElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setAiElapsedSec(Number(((Date.now() - started) / 1000).toFixed(1)));
    }, 250);
    return () => clearInterval(timer);
  }, [aiLoading]);

  // Create Scenario Modal
  const [showCreate, setShowCreate] = useState(false);
  const [scenName, setScenName] = useState('');
  const [scenPrompt, setScenPrompt] = useState('');
  const [scenDesc, setScenDesc] = useState('');
  const [draftOps, setDraftOps] = useState<ScenarioOperation[]>([]);

  // Draft Operation Builder fields
  const [opType, setOpType] = useState<ScenarioOperationType>('disable_service');
  const [opTargetEntityId, setOpTargetEntityId] = useState(workspace.entities[0]?.id ?? '');
  const [opTargetRelId, setOpTargetRelId] = useState(workspace.relationships[0]?.id ?? '');
  const [opReplacementName, setOpReplacementName] = useState('');
  const [opCriticality, setOpCriticality] = useState<CriticalityLevel>('medium');
  const [opAvailability, setOpAvailability] = useState(0.4);
  const [opConstraintText, setOpConstraintText] = useState('');

  const entityName = useMemo(
    () => (id: string) => workspace.entities.find((e) => e.id === id)?.name ?? id,
    [workspace.entities]
  );

  const handleAddDraftOp = () => {
    const id = makeClientId('op');
    let op: ScenarioOperation;

    if (opType === 'remove_dependency' || opType === 'change_relationship_criticality') {
      const rel = workspace.relationships.find((r) => r.id === opTargetRelId);
      if (!rel) return;
      op = {
        id,
        type: opType,
        label:
          opType === 'remove_dependency'
            ? `Remove ${entityName(rel.sourceId)} -> ${entityName(rel.targetId)}`
            : `Set ${entityName(rel.sourceId)} -> ${entityName(rel.targetId)} criticality to ${opCriticality}`,
        targetRelationshipId: rel.id,
        newCriticality: opType === 'change_relationship_criticality' ? opCriticality : undefined,
      };
    } else if (opType === 'introduce_component') {
      const name = opReplacementName.trim() || 'Fallback Failover Service';
      const newEntId = makeClientId('sim-ent');
      op = {
        id,
        type: opType,
        label: `Introduce ${name}`,
        newEntity: {
          id: newEntId,
          name,
          type: 'service',
          description: 'Scenario-introduced component (isolated snapshot only).',
          criticality: opCriticality,
          status: 'proposed',
          tags: ['scenario-introduced'],
          origin: 'user_assumption',
          position: { x: 480, y: 120 },
        },
      };
    } else {
      const targetId = opTargetEntityId || workspace.entities[0]?.id;
      if (!targetId) return;
      op = {
        id,
        type: opType,
        label:
          opType === 'disable_service'
            ? `Disable ${entityName(targetId)}`
            : opType === 'replace_provider'
              ? `Replace ${entityName(targetId)} with ${opReplacementName.trim() || 'Alternative Provider'}`
              : opType === 'change_resource_availability'
                ? `Set ${entityName(targetId)} availability to ${Math.round(opAvailability * 100)}%`
                : `Modify constraint on ${entityName(targetId)}`,
        targetEntityId: targetId,
        replacementName: opType === 'replace_provider' ? opReplacementName.trim() || 'Alternative Provider' : undefined,
        availabilityFactor: opType === 'change_resource_availability' ? opAvailability : undefined,
        constraintText: opType === 'modify_constraint' ? opConstraintText.trim() || 'Stricter failover SLA' : undefined,
        newCriticality: opType === 'modify_constraint' ? opCriticality : undefined,
      };
    }

    setDraftOps((prev) => [...prev, op]);
    setOpReplacementName('');
    setOpConstraintText('');
  };

  const handleSaveScenario = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scenName.trim() || draftOps.length === 0) return;
    const now = new Date().toISOString();
    const created: Scenario = {
      id: makeClientId('scen'),
      name: scenName.trim(),
      description: scenDesc.trim() || 'Isolated what-if scenario evaluated on versioned snapshot.',
      decisionPrompt: scenPrompt.trim() || scenName.trim(),
      baseGraphVersion: workspace.graphVersion,
      operations: draftOps,
      createdAt: now,
      updatedAt: now,
      origin: 'user_assumption',
    };
    const next = [...workspace.scenarios, created];
    onSaveScenarios(next, `Created scenario "${created.name}"`);
    if (!scenarioAId) setScenarioAId(created.id);
    else setScenarioBId(created.id);
    setShowCreate(false);
    setScenName('');
    setScenPrompt('');
    setScenDesc('');
    setDraftOps([]);
    onNotify('success', 'Scenario created', `Added "${created.name}" without modifying base graph.`);
  };

  const handleDeleteScenario = (id: string) => {
    const target = workspace.scenarios.find((s) => s.id === id);
    const next = workspace.scenarios.filter((s) => s.id !== id);
    onSaveScenarios(next, `Deleted scenario "${target?.name ?? id}"`);
    if (scenarioAId === id) setScenarioAId(next[0]?.id ?? '');
    if (scenarioBId === id) setScenarioBId(next[1]?.id ?? next[0]?.id ?? '');
    setComparison(null);
  };

  const handleCompare = async () => {
    const scenA = workspace.scenarios.find((s) => s.id === scenarioAId);
    const scenB = workspace.scenarios.find((s) => s.id === scenarioBId);
    if (!scenA || !scenB) return;

    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiLoading(false);
    setComparing(true);
    setAiInterpretation(null);
    setAiError(null);
    try {
      const res = await apiClient.compareScenarios({
        entities: workspace.entities,
        relationships: workspace.relationships,
        evidence: workspace.evidence,
        assumptions: workspace.assumptions,
        constraints: workspace.constraints,
        scenarioA: scenA,
        scenarioB: scenB,
      });
      setComparison(res.comparison);
      setComparedScenarios({ baseline: scenA, proposed: scenB });
      onNotify('success', 'Scenario comparison complete', 'Deterministic snapshot diff computed.');
    } catch {
      // Deterministic comparison can still run cleanly locally if server request drops
      const localComp = compareScenarios(
        {
          entities: workspace.entities,
          relationships: workspace.relationships,
          evidence: workspace.evidence,
          assumptions: workspace.assumptions,
          constraints: workspace.constraints,
        },
        scenA,
        scenB
      );
      setComparison(localComp);
      setComparedScenarios({ baseline: scenA, proposed: scenB });
      onNotify('info', 'Computed locally', 'Server unreachable; deterministic engine ran in browser.');
    } finally {
      setComparing(false);
    }
  };

  const handleCancelAiInterpretation = () => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
    }
  };

  const handleExplainComparisonWithAi = async () => {
    if (!comparison || aiLoading) return;

    const baselineScenario =
      comparedScenarios?.baseline ??
      workspace.scenarios.find((s) => s.id === scenarioAId) ??
      workspace.scenarios[0];
    const proposedScenario =
      comparedScenarios?.proposed ??
      workspace.scenarios.find((s) => s.id === scenarioBId) ??
      workspace.scenarios[1] ??
      baselineScenario;

    if (!baselineScenario || !proposedScenario) {
      setAiError({
        message: 'Select and compare two scenarios before requesting AI interpretation.',
        errorCode: 'MISSING_SCENARIOS',
      });
      return;
    }

    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiLoading(true);
    setAiError(null);

    try {
      const res = await apiClient.interpretSimulation(
        {
          workspaceName: workspace.name,
          graphVersion: workspace.graphVersion,
          preferredProviderId: preferredProviderId === 'auto' ? undefined : preferredProviderId,
          baselineScenario,
          proposedScenario,
          comparison,
          entities: workspace.entities,
          relationships: workspace.relationships,
          evidence: workspace.evidence,
          constraints: workspace.constraints,
          assumptions: workspace.assumptions,
        },
        controller.signal
      );

      setAiInterpretation(res.artifact);
      setAiTab('summary');
      setShowExecutionTrace(false);
      onRefreshDiagnostics?.();
      const modelLabel =
        res.artifact.resolvedModel && res.artifact.resolvedModel !== res.artifact.model
          ? `${res.artifact.model} → ${res.artifact.resolvedModel}`
          : res.artifact.model;
      onNotify(
        'success',
        'AI interpretation complete',
        `Served by ${res.artifact.provider} (${modelLabel}) in ${res.artifact.latencyMs} ms.`
      );
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setAiError({
          message: 'AI interpretation was cancelled. Deterministic scenario comparison results remain intact.',
          errorCode: 'USER_CANCELLED',
          cancelled: true,
        });
        onNotify('info', 'AI interpretation cancelled');
      } else if (err instanceof ApiClientError) {
        setAiError({
          message: err.message,
          errorCode: err.errorCode,
          requestId: err.requestId,
          cancelled: err.cancelled,
          attempts: err.attempts,
        });
        onRefreshDiagnostics?.();
        onNotify('warning', 'AI interpretation unavailable', err.message.slice(0, 120));
      } else {
        const msg = err instanceof Error ? err.message : 'Unexpected error requesting AI interpretation.';
        setAiError({ message: msg, errorCode: 'CLIENT_ERROR' });
        onNotify('error', 'AI interpretation failed', msg.slice(0, 120));
      }
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setAiLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">Simulation Laboratory</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Evaluate isolated what-if scenarios on versioned graph snapshots without mutating your base workspace or external systems.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          disabled={workspace.entities.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          New What-If Scenario
        </button>
      </div>

      {/* Saved Scenarios List */}
      <section className="glass-panel rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Workspace Scenarios ({workspace.scenarios.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-metric">
            Base Graph v{workspace.graphVersion} · Read-only Snapshot Isolation
          </span>
        </div>

        {workspace.scenarios.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <FlaskConical className="w-8 h-8 mx-auto text-slate-400" />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">No scenarios defined yet</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Create two alternative decision scenarios (for example, disabling a provider vs. introducing a failover path) to compare blast radius and risk deltas.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {workspace.scenarios.map((scen) => (
              <div
                key={scen.id}
                className="glass-surface-subtle rounded-xl p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {scen.name}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Snapshot v{scen.baseGraphVersion} · {scen.operations.length} operation{scen.operations.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteScenario(scen.id)}
                      aria-label={`Delete scenario ${scen.name}`}
                      className="p-1 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-2">{scen.decisionPrompt}</p>
                  <ul className="mt-2.5 space-y-1 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
                    {scen.operations.map((op) => (
                      <li key={op.id}>{op.label}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Scenario Comparison Controls */}
      {workspace.scenarios.length >= 1 && (
        <section className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1">
              <div className="space-y-1.5">
                <label htmlFor="comp-a" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Scenario A (Baseline Decision)
                </label>
                <select
                  id="comp-a"
                  value={scenarioAId}
                  onChange={(e) => setScenarioAId(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {workspace.scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="comp-b" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Scenario B (Alternative Decision)
                </label>
                <select
                  id="comp-b"
                  value={scenarioBId}
                  onChange={(e) => setScenarioBId(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {workspace.scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleCompare()}
              disabled={comparing || !scenarioAId || !scenarioBId}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-[#0e8fa3] hover:bg-[#0b798b] text-white disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
            >
              <GitCompare className="w-4 h-4" />
              {comparing ? 'Comparing...' : 'Compare Scenarios'}
            </button>
          </div>

          {comparison && (
            <div className="pt-5 border-t border-slate-200/70 dark:border-slate-700/60 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    Deterministic Graph Simulation Result · Snapshot Verified
                  </p>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100 mt-1">
                    {comparison.mitigationEffectivenessNote}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {aiLoading ? (
                    <>
                      <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium glass-surface-subtle text-violet-700 dark:text-violet-300 tabular-metric">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Interpreting ({aiElapsedSec.toFixed(1)}s)...
                      </span>
                      <button
                        type="button"
                        onClick={handleCancelAiInterpretation}
                        aria-label="Cancel AI interpretation"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors whitespace-nowrap"
                      >
                        <Square className="w-3 h-3" />
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleExplainComparisonWithAi()}
                      disabled={aiLoading}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold glass-surface-subtle text-slate-800 dark:text-slate-100 hover:bg-slate-900/5 dark:hover:bg-white/10 disabled:opacity-45 whitespace-nowrap transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#5b52d6] dark:text-[#9b93ff]" />
                      {aiInterpretation ? 'Re-interpret Delta with AI' : 'Interpret Delta with AI'}
                    </button>
                  )}
                </div>
              </div>

              {/* Side-by-side Numeric Delta Grid */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 tabular-metric">
                <div className="glass-card rounded-2xl p-4 space-y-1">
                  <div className="text-xs text-[var(--domino-text-subtle)]">Structural Severity Delta</div>
                  <div className="text-xl font-bold text-[var(--domino-text)] flex items-center gap-2">
                    <AnimatedNumber value={comparison.baselineAnalysis.riskSummary.overallSeverityScore} />
                    <ArrowLeftRight className="w-4 h-4 text-[var(--domino-text-subtle)]" />
                    <AnimatedNumber value={comparison.proposedAnalysis.riskSummary.overallSeverityScore} />
                    <span
                      className={`text-sm font-semibold ${
                        comparison.severityDelta < 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : comparison.severityDelta > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-[var(--domino-text-subtle)]'
                      }`}
                    >
                      ({comparison.severityDelta > 0 ? `+${comparison.severityDelta}` : comparison.severityDelta})
                    </span>
                  </div>
                  <div className="text-xs text-[var(--domino-text-muted)]">
                    Deterministic heuristic (not statistical probability)
                  </div>
                </div>

                <div className="glass-card rounded-2xl p-4 space-y-1">
                  <div className="text-xs text-[var(--domino-text-subtle)]">Downstream Entities Affected</div>
                  <div className="text-xl font-bold text-[var(--domino-text)]">
                    <AnimatedNumber
                      value={
                        comparison.baselineAnalysis.directlyAffected.length +
                        comparison.baselineAnalysis.indirectlyAffected.length
                      }
                    />{' '}
                    →{' '}
                    <AnimatedNumber
                      value={
                        comparison.proposedAnalysis.directlyAffected.length +
                        comparison.proposedAnalysis.indirectlyAffected.length
                      }
                    />
                  </div>
                  <div className="text-xs text-[var(--domino-text-muted)]">
                    {comparison.resolvedEntityIds.length} shielded · {comparison.newlyAffectedEntityIds.length} newly exposed
                  </div>
                </div>

                <div className="glass-card rounded-2xl p-4 space-y-1">
                  <div className="text-xs text-[var(--domino-text-subtle)]">Topology Changes</div>
                  <div className="text-xl font-bold text-[var(--domino-text)]">
                    +<AnimatedNumber value={comparison.addedDependencies.length} /> / -
                    <AnimatedNumber value={comparison.removedDependencies.length} /> edges
                  </div>
                  <div className="text-xs text-[var(--domino-text-muted)]">
                    {comparison.modifiedCriticalities.length} criticality adjustments
                  </div>
                </div>
              </div>

              {/* Entity Delta Breakdown */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="space-y-2">
                  <h3 className="font-semibold text-emerald-700 dark:text-emerald-400">
                    Removed / Shielded Risks ({comparison.resolvedEntityIds.length})
                  </h3>
                  {comparison.resolvedEntityIds.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">None shielded relative to baseline.</p>
                  ) : (
                    <ul className="space-y-1 text-slate-700 dark:text-slate-200">
                      {comparison.resolvedEntityIds.map((id) => (
                        <li key={id}>• {entityName(id)}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="font-semibold text-rose-700 dark:text-rose-400">
                    Newly Exposed Entities ({comparison.newlyAffectedEntityIds.length})
                  </h3>
                  {comparison.newlyAffectedEntityIds.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">No newly exposed entities.</p>
                  ) : (
                    <ul className="space-y-1 text-slate-700 dark:text-slate-200">
                      {comparison.newlyAffectedEntityIds.map((id) => (
                        <li key={id}>• {entityName(id)}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="font-semibold text-amber-700 dark:text-amber-400">
                    Persisting Affected Entities ({comparison.persistingEntityIds.length})
                  </h3>
                  {comparison.persistingEntityIds.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">No overlapping affected entities.</p>
                  ) : (
                    <ul className="space-y-1 text-slate-700 dark:text-slate-200">
                      {comparison.persistingEntityIds.map((id) => (
                        <li key={id}>• {entityName(id)}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Separate AI Interpretation Panel (Loading, Cancelled, Error, or Validated Structured Output) */}
              {(aiLoading || aiError || aiInterpretation) && (
                <div
                  data-testid="ai-simulation-interpretation-panel"
                  className="glass-panel-strong rounded-2xl p-5 space-y-4 border border-violet-500/25 dark:border-violet-400/25"
                >
                  {aiLoading && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <Loader2 className="w-4 h-4 mt-0.5 text-[#5b52d6] dark:text-[#9b93ff] animate-spin shrink-0" />
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-violet-700 dark:text-violet-300">
                            Generating Structured AI Interpretation ({aiElapsedSec.toFixed(1)}s)
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300">
                            Sending deterministic scenario snapshot (Graph v{workspace.graphVersion}), dependency paths, constraints, and assumptions to the server AI gateway with automatic failover. Deterministic calculations above are never altered.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleCancelAiInterpretation}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold glass-surface-subtle text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 whitespace-nowrap shrink-0"
                      >
                        <Square className="w-3 h-3" />
                        Cancel Request
                      </button>
                    </div>
                  )}

                  {!aiLoading && aiError && (
                    <div className="space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle className="w-4 h-4 mt-0.5 text-rose-600 dark:text-rose-400 shrink-0" />
                          <div className="space-y-1">
                            <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                              {aiError.cancelled
                                ? 'AI Interpretation Cancelled'
                                : 'AI Interpretation Unavailable (Degraded Mode)'}
                              {aiError.errorCode ? ` · ${aiError.errorCode}` : ''}
                            </div>
                            <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                              {aiError.message}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Deterministic graph simulation results above remain verified and unaffected.
                              {aiError.requestId ? ` Request ID: ${aiError.requestId}` : ''}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleExplainComparisonWithAi()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white whitespace-nowrap shrink-0"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Retry Interpretation
                        </button>
                      </div>

                      {aiError.attempts && aiError.attempts.length > 0 && (
                        <div className="glass-surface-subtle rounded-xl p-3 space-y-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                          <div className="font-sans font-semibold text-slate-700 dark:text-slate-200">
                            Provider Attempt Diagnostics ({aiError.attempts.length})
                          </div>
                          {aiError.attempts.map((a, idx) => (
                            <div key={idx} className="leading-relaxed break-words">
                              {idx + 1}. {a.providerName} ({a.resolvedModel || a.model}) · {a.errorCode}
                              {a.httpStatus ? ` · HTTP ${a.httpStatus}` : ''} · {a.durationMs} ms — {a.safeMessage}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {!aiLoading && aiInterpretation && (
                    <div className="space-y-5">
                      {/* Provenance & Validation Header */}
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--domino-border)] pb-3.5">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--domino-accent)]">
                            <Sparkles className="h-3.5 w-3.5" />
                            <span>AI Advisory Interpretation · Validated Against Deterministic Snapshot</span>
                          </div>
                          {aiInterpretation.semanticValidation && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--domino-text-muted)]">
                              <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                {aiInterpretation.semanticValidation.correctionApplied
                                  ? 'Semantic & Security Checked (1 bounded correction)'
                                  : 'Semantic & Security Checked'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {aiInterpretation.semanticValidation.checkedEntityReferences} entity refs verified
                              </span>
                              {aiInterpretation.semanticValidation.securityNotices.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-amber-600 dark:text-amber-400">
                                    {aiInterpretation.semanticValidation.securityNotices.length} mitigation
                                    {aiInterpretation.semanticValidation.securityNotices.length === 1 ? '' : 's'} flagged
                                    for human security review
                                  </span>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-[var(--domino-text-subtle)] tabular-metric">
                          <span className="font-semibold text-[var(--domino-text)]">{aiInterpretation.provider}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className="max-w-[200px] truncate"
                            title={aiInterpretation.resolvedModel || aiInterpretation.model}
                          >
                            {aiInterpretation.resolvedModel && aiInterpretation.resolvedModel !== aiInterpretation.model
                              ? `${aiInterpretation.model} → ${aiInterpretation.resolvedModel}`
                              : aiInterpretation.model}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>Provider {aiInterpretation.latencyMs} ms</span>
                          {typeof aiInterpretation.totalWorkflowDurationMs === 'number' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Total {aiInterpretation.totalWorkflowDurationMs} ms</span>
                            </>
                          )}
                          {aiInterpretation.fallbackAttempts > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-600 dark:text-amber-400">
                                {aiInterpretation.fallbackAttempts} fallback
                                {aiInterpretation.fallbackAttempts === 1 ? '' : 's'}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{aiInterpretation.requestId}</span>
                        </div>
                      </div>

                      {aiInterpretation.simulationInterpretation ? (
                        <>
                          {/* Always-Visible Executive Summary */}
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--domino-text-subtle)]">
                              Executive Summary · AI Advisory
                            </div>
                            <p className="text-sm leading-relaxed text-[var(--domino-text)]">
                              {aiInterpretation.simulationInterpretation.executiveSummary}
                            </p>
                          </div>

                          {/* Structured Section Tabs */}
                          <div className="flex flex-wrap gap-1.5 border-b border-[var(--domino-border)] pb-3">
                            {(
                              [
                                { id: 'summary', label: 'Delta & Risks' },
                                {
                                  id: 'entities',
                                  label: `Entities (${aiInterpretation.simulationInterpretation.entityConsequences.length})`,
                                },
                                {
                                  id: 'mitigations',
                                  label: `Mitigations (${aiInterpretation.simulationInterpretation.mitigationRecommendations.length})`,
                                },
                                { id: 'gaps', label: 'Assumptions & Limits' },
                              ] as const
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                type="button"
                                onClick={() => setAiTab(tab.id)}
                                className={`whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                                  aiTab === tab.id
                                    ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                                    : 'border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
                                }`}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>

                          {aiTab === 'summary' && (
                            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                              <div className="glass-surface-subtle space-y-1.5 rounded-2xl p-4">
                                <h3 className="text-xs font-semibold text-[var(--domino-text)]">
                                  Why the Structural Severity Score Changed
                                </h3>
                                <p className="text-xs leading-relaxed text-[var(--domino-text-muted)]">
                                  {aiInterpretation.simulationInterpretation.severityDeltaExplanation}
                                </p>
                              </div>

                              <div className="glass-surface-subtle space-y-2 rounded-2xl p-4">
                                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  <span>
                                    Remaining Risks ({aiInterpretation.simulationInterpretation.remainingRisks.length})
                                  </span>
                                </h3>
                                {aiInterpretation.simulationInterpretation.remainingRisks.length === 0 ? (
                                  <p className="text-xs text-[var(--domino-text-subtle)]">
                                    No remaining risks highlighted.
                                  </p>
                                ) : (
                                  <ul className="list-disc space-y-1.5 pl-4 text-xs text-[var(--domino-text)]">
                                    {aiInterpretation.simulationInterpretation.remainingRisks.map((risk, idx) => (
                                      <li key={idx}>{risk}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>
                          )}

                          {aiTab === 'entities' && (
                            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                              {aiInterpretation.simulationInterpretation.entityConsequences.map((ec, idx) => (
                                <div key={idx} className="glass-surface-subtle space-y-1.5 rounded-2xl p-3.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-[var(--domino-text)]">
                                      {ec.entityName}
                                    </span>
                                    <div className="flex items-center gap-2 text-[11px]">
                                      {ec.evidenceStatus && (
                                        <span className="font-mono text-[10px] text-[var(--domino-text-subtle)]">
                                          {ec.evidenceStatus.replace('_', ' ')}
                                        </span>
                                      )}
                                      <span
                                        className={`font-semibold capitalize ${
                                          ec.changeCategory === 'shielded'
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : ec.changeCategory === 'newly_exposed'
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-amber-600 dark:text-amber-400'
                                        }`}
                                      >
                                        {ec.changeCategory.replace('_', ' ')}
                                      </span>
                                    </div>
                                  </div>
                                  <p className="text-xs leading-relaxed text-[var(--domino-text-muted)]">
                                    {ec.impactSummary}
                                  </p>
                                  <p className="font-mono text-[11px] text-[var(--domino-text-subtle)]">
                                    Basis: {ec.dependencyBasis}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}

                          {aiTab === 'mitigations' && (
                            <div className="space-y-3">
                              {aiInterpretation.simulationInterpretation.mitigationRecommendations.length === 0 ? (
                                <p className="text-xs text-[var(--domino-text-subtle)]">
                                  No additional mitigations proposed.
                                </p>
                              ) : (
                                aiInterpretation.simulationInterpretation.mitigationRecommendations.map((mit, idx) => (
                                  <div key={idx} className="glass-surface-subtle space-y-1.5 rounded-2xl p-4 text-xs">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="font-semibold text-[var(--domino-text)]">{mit.title}</div>
                                      {mit.securityReviewRequired && (
                                        <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                                          <ShieldAlert className="h-3 w-3" />
                                          Human Security Review Required
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[var(--domino-text)]">{mit.action}</p>
                                    <p className="text-[11px] text-[var(--domino-text-muted)]">
                                      Targets: {mit.targetEntityNames.join(', ')} · Expected effect: {mit.expectedEffect}
                                    </p>
                                    {mit.securityNote && (
                                      <p className="mt-1 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                                        {mit.securityNote}
                                      </p>
                                    )}
                                  </div>
                                ))
                              )}
                            </div>
                          )}

                          {aiTab === 'gaps' && (
                            <div className="space-y-4">
                              <div className="grid grid-cols-1 gap-4 text-xs lg:grid-cols-2">
                                <div className="glass-surface-subtle space-y-2.5 rounded-2xl p-4">
                                  <h3 className="font-semibold text-[var(--domino-text)]">
                                    Missing Information (
                                    {(aiInterpretation.deterministicMissingInformation?.length ?? 0) +
                                      aiInterpretation.simulationInterpretation.missingInformation.length}
                                    )
                                  </h3>
                                  {aiInterpretation.deterministicMissingInformation &&
                                    aiInterpretation.deterministicMissingInformation.length > 0 && (
                                      <div className="space-y-1">
                                        <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--domino-cyan)]">
                                          Authoritative Graph Gaps
                                        </div>
                                        <ul className="list-disc space-y-1 pl-4 text-[var(--domino-text)]">
                                          {aiInterpretation.deterministicMissingInformation.map((item, idx) => (
                                            <li key={`det-m-${idx}`}>{item}</li>
                                          ))}
                                        </ul>
                                      </div>
                                    )}
                                  <div className="space-y-1">
                                    <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
                                      AI-Noted Additional Gaps
                                    </div>
                                    {aiInterpretation.simulationInterpretation.missingInformation.length === 0 ? (
                                      <p className="text-[var(--domino-text-subtle)]">
                                        No additional missing information identified beyond graph-derived gaps.
                                      </p>
                                    ) : (
                                      <ul className="list-disc space-y-1 pl-4 text-[var(--domino-text-muted)]">
                                        {aiInterpretation.simulationInterpretation.missingInformation.map(
                                          (item, idx) => (
                                            <li key={`ai-m-${idx}`}>{item}</li>
                                          )
                                        )}
                                      </ul>
                                    )}
                                  </div>
                                </div>

                                <div className="glass-surface-subtle space-y-2.5 rounded-2xl p-4">
                                  <h3 className="font-semibold text-[var(--domino-text)]">
                                    Assumptions (
                                    {(aiInterpretation.deterministicAssumptions?.length ?? 0) +
                                      aiInterpretation.simulationInterpretation.assumptions.length}
                                    )
                                  </h3>
                                  {aiInterpretation.deterministicAssumptions &&
                                    aiInterpretation.deterministicAssumptions.length > 0 && (
                                      <div className="space-y-1">
                                        <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--domino-cyan)]">
                                          Workspace Modeled Assumptions
                                        </div>
                                        <ul className="list-disc space-y-1 pl-4 text-[var(--domino-text)]">
                                          {aiInterpretation.deterministicAssumptions.map((item, idx) => (
                                            <li key={`det-a-${idx}`}>{item}</li>
                                          ))}
                                        </ul>
                                      </div>
                                    )}
                                  <div className="space-y-1">
                                    <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
                                      AI-Noted Analytical Assumptions
                                    </div>
                                    {aiInterpretation.simulationInterpretation.assumptions.length === 0 ? (
                                      <p className="text-[var(--domino-text-subtle)]">
                                        No additional analytical assumptions noted beyond modeled workspace assumptions.
                                      </p>
                                    ) : (
                                      <ul className="list-disc space-y-1 pl-4 text-[var(--domino-text-muted)]">
                                        {aiInterpretation.simulationInterpretation.assumptions.map((item, idx) => (
                                          <li key={`ai-a-${idx}`}>{item}</li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="glass-surface-subtle space-y-1 rounded-2xl p-4">
                                <h3 className="text-xs font-semibold text-[var(--domino-text)]">
                                  Uncertainty &amp; Methodological Limitations
                                </h3>
                                <p className="text-xs leading-relaxed text-[var(--domino-text-muted)]">
                                  {aiInterpretation.simulationInterpretation.uncertaintyAndLimitations}
                                </p>
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-sm leading-relaxed text-[var(--domino-text)]">
                          {aiInterpretation.summary}
                        </p>
                      )}

                      {/* Expandable Gateway Execution Trace */}
                      {aiInterpretation.attempts && aiInterpretation.attempts.length > 0 && (
                        <div className="border-t border-[var(--domino-border)] pt-3">
                          <button
                            type="button"
                            onClick={() => setShowExecutionTrace((v) => !v)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
                          >
                            {showExecutionTrace ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                            <span>
                              Execution Trace ({aiInterpretation.attempts.length} attempt
                              {aiInterpretation.attempts.length === 1 ? '' : 's'}
                              {typeof aiInterpretation.totalWorkflowDurationMs === 'number'
                                ? ` · ${aiInterpretation.totalWorkflowDurationMs} ms total`
                                : ''}
                              )
                            </span>
                          </button>

                          {showExecutionTrace && (
                            <div className="glass-surface-subtle mt-2.5 space-y-1.5 rounded-xl p-3 font-mono text-[11px] text-[var(--domino-text-muted)]">
                              {aiInterpretation.attempts.map((a, idx) => (
                                <div key={idx} className="break-words leading-relaxed">
                                  {idx + 1}. [{a.attemptKind ?? 'initial'}] {a.providerName} ({a.resolvedModel || a.model}
                                  ) · {a.outcome} · {a.errorCode}
                                  {a.validationPath ? ` (${a.validationPath})` : ''}
                                  {a.httpStatus ? ` · HTTP ${a.httpStatus}` : ''} · {a.durationMs} ms
                                  {a.configuredTimeoutMs ? ` / ${a.configuredTimeoutMs} ms budget` : ''}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Create Scenario Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Create what-if scenario"
          onClick={() => setShowCreate(false)}
        >
          <form
            onSubmit={handleSaveScenario}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong domino-scroll w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Create Isolated What-If Scenario
              </h2>
              <button type="button" onClick={() => setShowCreate(false)} aria-label="Close scenario modal">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="scen-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Scenario Name
              </label>
              <input
                id="scen-name"
                type="text"
                required
                value={scenName}
                onChange={(e) => setScenName(e.target.value)}
                placeholder="e.g., Migrate Authentication to OIDC with Local JWKS Cache"
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="scen-prompt" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Decision Statement
              </label>
              <input
                id="scen-prompt"
                type="text"
                value={scenPrompt}
                onChange={(e) => setScenPrompt(e.target.value)}
                placeholder="e.g., What happens if we replace Firebase Auth with a custom OIDC provider?"
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            {/* Operation Composer */}
            <div className="glass-surface-subtle rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Add Snapshot Operation
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  aria-label="Scenario operation type"
                  value={opType}
                  onChange={(e) => setOpType(e.target.value as ScenarioOperationType)}
                  className="px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {Object.entries(OP_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>

                {opType === 'remove_dependency' || opType === 'change_relationship_criticality' ? (
                  <select
                    aria-label="Target relationship"
                    value={opTargetRelId}
                    onChange={(e) => setOpTargetRelId(e.target.value)}
                    className="px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {workspace.relationships.map((r) => (
                      <option key={r.id} value={r.id}>
                        {entityName(r.sourceId)} ({RELATIONSHIP_TYPE_LABELS[r.type]}) {entityName(r.targetId)}
                      </option>
                    ))}
                  </select>
                ) : opType === 'introduce_component' ? (
                  <input
                    type="text"
                    value={opReplacementName}
                    onChange={(e) => setOpReplacementName(e.target.value)}
                    placeholder="New component name"
                    className="px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                ) : (
                  <select
                    aria-label="Target entity"
                    value={opTargetEntityId}
                    onChange={(e) => setOpTargetEntityId(e.target.value)}
                    className="px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {workspace.entities.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {opType === 'replace_provider' && (
                <input
                  type="text"
                  value={opReplacementName}
                  onChange={(e) => setOpReplacementName(e.target.value)}
                  placeholder="Replacement provider name (e.g., Auth0 / Keycloak)"
                  className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                />
              )}

              {opType === 'change_resource_availability' && (
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-slate-600 dark:text-slate-300">
                    Availability: {Math.round(opAvailability * 100)}%
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.1}
                    value={opAvailability}
                    onChange={(e) => setOpAvailability(Number(e.target.value))}
                    className="flex-1 accent-[#5b52d6]"
                  />
                </div>
              )}

              {(opType === 'change_relationship_criticality' || opType === 'modify_constraint' || opType === 'introduce_component') && (
                <div className="flex items-center gap-3">
                  <select
                    value={opCriticality}
                    onChange={(e) => setOpCriticality(e.target.value as CriticalityLevel)}
                    className="px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value="low">Low Criticality</option>
                    <option value="medium">Medium Criticality</option>
                    <option value="high">High Criticality</option>
                    <option value="critical">Critical</option>
                  </select>
                  {opType === 'modify_constraint' && (
                    <input
                      type="text"
                      value={opConstraintText}
                      onChange={(e) => setOpConstraintText(e.target.value)}
                      placeholder="Constraint policy text..."
                      className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={handleAddDraftOp}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Operation
              </button>
            </div>

            {draftOps.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Queued Operations ({draftOps.length})
                </div>
                {draftOps.map((op) => (
                  <div
                    key={op.id}
                    className="flex items-center justify-between px-3 py-1.5 rounded-lg text-xs glass-surface-subtle"
                  >
                    <span className="text-slate-800 dark:text-slate-100">{op.label}</span>
                    <button
                      type="button"
                      onClick={() => setDraftOps((prev) => prev.filter((item) => item.id !== op.id))}
                      aria-label={`Remove ${op.label}`}
                      className="text-slate-400 hover:text-rose-500"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!scenName.trim() || draftOps.length === 0}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2] disabled:opacity-40"
              >
                Save Scenario
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
