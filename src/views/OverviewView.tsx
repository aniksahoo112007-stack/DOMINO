import React from 'react';
import {
  Activity,
  ArrowRight,
  FolderKanban,
  GitBranch,
  Layers,
  Play,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type {
  DiagnosticsSnapshot,
  NavDestination,
  WorkspaceDocument,
} from '../types/domino';
import {
  DOMAIN_LABELS,
  ENTITY_TYPE_LABELS,
  criticalityTextClass,
  formatShortDate,
} from '../utils/formatters';
import { AnimatedNumber } from '../components/motion/MotionPrimitives';

interface OverviewViewProps {
  workspaces: WorkspaceDocument[];
  activeWorkspace: WorkspaceDocument;
  diagnostics: DiagnosticsSnapshot | null;
  pendingAnalysisCount: number;
  onSelectWorkspace: (id: string) => void;
  onNavigate: (dest: NavDestination) => void;
  onRunDemoAuthAnalysis: () => void;
  onCreateWorkspaceModal: () => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  workspaces,
  activeWorkspace,
  diagnostics,
  pendingAnalysisCount,
  onSelectWorkspace,
  onNavigate,
  onRunDemoAuthAnalysis,
  onCreateWorkspaceModal,
}) => {
  const highRiskEntities = activeWorkspace.entities.filter(
    (e) => e.criticality === 'critical' || e.criticality === 'high'
  );
  const recentEntities = [...activeWorkspace.entities]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6);
  const recentRuns = activeWorkspace.analysisRuns.slice(0, 5);
  const activeProviders = diagnostics?.providers.filter((p) => p.configured) ?? [];
  const operationalProviders = diagnostics?.providers.filter((p) => p.operational) ?? [];

  return (
    <div className="space-y-8">
      {/* Hero Focal Header */}
      <section className="glass-panel-strong rounded-3xl p-6 lg:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-medium text-[var(--domino-text-subtle)]">
            {activeWorkspace.isDemo ? 'Demonstration Sandbox (In-Memory)' : 'Cloud Workspace (Firestore)'}
            <span aria-hidden="true"> · </span>
            {DOMAIN_LABELS[activeWorkspace.domain]}
            <span aria-hidden="true"> · </span>
            Graph v{activeWorkspace.graphVersion}
          </p>
          <h1 className="font-display text-2xl lg:text-3xl font-bold tracking-tight text-[var(--domino-text)]">
            {activeWorkspace.name}
          </h1>
          <p className="text-sm text-[var(--domino-text-muted)] leading-relaxed">
            {activeWorkspace.description ||
              'Model entities, directed dependency semantics, assumptions, and what-if scenarios before implementing real-world changes.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('graph')}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl text-sm font-semibold bg-[var(--domino-accent)] hover:opacity-95 text-white transition whitespace-nowrap shadow-sm"
          >
            <GitBranch className="w-4 h-4" />
            Open Graph Studio
          </button>
          {activeWorkspace.entities.length > 0 && (
            <button
              type="button"
              onClick={onRunDemoAuthAnalysis}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-sm font-semibold border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] text-[var(--domino-text)] hover:border-[var(--domino-accent)] transition whitespace-nowrap"
            >
              <Play className="w-4 h-4 text-[var(--domino-cyan)]" />
              Run Impact Check
            </button>
          )}
        </div>
      </section>

      {/* Real Workspace Summary Metrics */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4" aria-label="Workspace telemetry">
        <div className="glass-card rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Active Workspaces</div>
          <div className="mt-2 text-2xl font-bold text-[var(--domino-text)]">
            <AnimatedNumber value={workspaces.filter((w) => !w.archived).length} />
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)]">
            {workspaces.filter((w) => w.storageKind === 'firestore' && !w.archived).length} cloud ·{' '}
            {workspaces.filter((w) => w.isDemo).length} demo
          </div>
        </div>

        <div className="glass-card rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Graph Topology</div>
          <div className="mt-2 text-2xl font-bold text-[var(--domino-text)]">
            <AnimatedNumber value={activeWorkspace.entities.length} />
            <span className="text-sm font-normal text-[var(--domino-text-subtle)] ml-1.5">entities</span>
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)] tabular-metric">
            {activeWorkspace.relationships.length} directed relationships
          </div>
        </div>

        <div className="glass-card rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">High / Critical Nodes</div>
          <div className="mt-2 text-2xl font-bold text-[var(--domino-text)]">
            <AnimatedNumber value={highRiskEntities.length} />
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)] tabular-metric">
            {activeWorkspace.constraints.length} constraints · {activeWorkspace.assumptions.length} assumptions
          </div>
        </div>

        <div className="glass-card rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Backend &amp; AI Gateway</div>
          <div className="mt-2 text-lg font-bold text-[var(--domino-text)]">
            {diagnostics ? (diagnostics.serverHealthy ? 'Engine Ready' : 'Degraded') : 'Checking...'}
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)] tabular-metric">
            {pendingAnalysisCount > 0
              ? `${pendingAnalysisCount} running`
              : diagnostics
                ? `${activeProviders.length} AI configured · ${operationalProviders.length} verified`
                : 'Awaiting diagnostics'}
          </div>
        </div>
      </section>

      {/* Main 2-Column Content Split */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Recent Analyses & Scenario Activity */}
        <section className="xl:col-span-2 glass-panel rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Recent Consequence Analyses
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Deterministic runs and optional AI-assisted interpretations in this workspace
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5b52d6] dark:text-[#9b93ff] hover:underline whitespace-nowrap"
            >
              View History
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {recentRuns.length === 0 ? (
            <div className="py-10 text-center space-y-3 border-t border-slate-200/70 dark:border-slate-700/60">
              <Activity className="w-8 h-8 mx-auto text-slate-400" />
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No analyses recorded in this workspace yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Run a deterministic propagation check from Consequence Graph Studio or evaluate a scenario in the Simulation Laboratory.
              </p>
              <div className="pt-1 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onRunDemoAuthAnalysis}
                  disabled={activeWorkspace.entities.length === 0}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2] disabled:opacity-40 transition-colors"
                >
                  Run First Analysis
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('simulation')}
                  className="px-4 py-2 rounded-xl text-xs font-medium glass-surface-subtle text-slate-700 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors"
                >
                  Open Simulation Lab
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
              {recentRuns.map((run) => (
                <div key={run.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {run.scenarioName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-metric">
                      {formatShortDate(run.createdAt)} · Graph v{run.graphVersion} ·{' '}
                      {run.deterministicResult.directlyAffected.length} direct,{' '}
                      {run.deterministicResult.indirectlyAffected.length} indirect affected ·{' '}
                      {run.deterministicResult.executionDurationMs} ms
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0 text-xs tabular-metric">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Severity {run.deterministicResult.riskSummary.overallSeverityScore}/100
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {run.aiArtifact ? `AI: ${run.aiArtifact.model}` : 'Deterministic only'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Scenario Activity */}
          <div className="pt-4 border-t border-slate-200/70 dark:border-slate-700/60">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Saved Scenarios ({activeWorkspace.scenarios.length})
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('simulation')}
                className="text-xs font-medium text-[#5b52d6] dark:text-[#9b93ff] hover:underline"
              >
                Compare Scenarios
              </button>
            </div>
            {activeWorkspace.scenarios.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No what-if scenarios defined yet. Create isolated scenarios in Simulation Laboratory.
              </p>
            ) : (
              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {activeWorkspace.scenarios.slice(0, 4).map((sc) => (
                  <div key={sc.id} className="py-2.5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
                        {sc.name}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {sc.operations.length} operation{sc.operations.length === 1 ? '' : 's'} · {sc.decisionPrompt}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('simulation')}
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-[#5b52d6] dark:hover:text-[#9b93ff] whitespace-nowrap"
                    >
                      Simulate
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Saved Projects + Recently Modified Entities */}
        <div className="space-y-6">
          <section className="glass-panel rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Saved Workspaces
              </h2>
              <button
                type="button"
                onClick={onCreateWorkspaceModal}
                className="text-xs font-medium text-[#5b52d6] dark:text-[#9b93ff] hover:underline"
              >
                New Workspace
              </button>
            </div>
            <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
              {workspaces
                .filter((w) => !w.archived)
                .slice(0, 5)
                .map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => onSelectWorkspace(ws.id)}
                    className={`w-full py-2.5 text-left flex items-center justify-between gap-2 transition-colors ${
                      ws.id === activeWorkspace.id
                        ? 'text-[#5b52d6] dark:text-[#9b93ff] font-semibold'
                        : 'text-slate-800 dark:text-slate-200 hover:text-[#5b52d6] dark:hover:text-[#9b93ff]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm truncate flex items-center gap-2">
                        <FolderKanban className="w-3.5 h-3.5 shrink-0 opacity-70" />
                        <span className="truncate">{ws.name}</span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-metric">
                        {ws.isDemo ? 'Demo' : 'Firestore'} · {ws.entities.length} entities · {ws.relationships.length} edges
                      </div>
                    </div>
                  </button>
                ))}
            </div>
          </section>

          <section className="glass-panel rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Recently Modified Entities
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('knowledge')}
                className="text-xs font-medium text-[#5b52d6] dark:text-[#9b93ff] hover:underline"
              >
                Knowledge Base
              </button>
            </div>
            {recentEntities.length === 0 ? (
              <div className="py-6 text-center space-y-2">
                <Layers className="w-6 h-6 mx-auto text-slate-400" />
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No entities in this workspace yet. Add components in Consequence Graph Studio.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {recentEntities.map((entity) => (
                  <div key={entity.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
                        {entity.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {ENTITY_TYPE_LABELS[entity.type]} · {entity.owner || 'Unassigned'}
                      </div>
                    </div>
                    <span className={`text-xs font-medium capitalize shrink-0 ${criticalityTextClass(entity.criticality)}`}>
                      {entity.criticality}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="glass-panel rounded-2xl p-5 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                Decision Intelligence
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Extract entities from prose or explain deterministic results using the server-side AI gateway.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('intelligence')}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold glass-surface-subtle text-slate-800 dark:text-slate-100 hover:bg-slate-900/5 dark:hover:bg-white/10 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#5b52d6] dark:text-[#9b93ff]" />
              Open Centre
            </button>
          </section>
        </div>
      </div>
    </div>
  );
};
