import React, { useState } from 'react';
import { Clock, History } from 'lucide-react';
import type { AnalysisRunRecord, WorkspaceDocument } from '../types/domino';
import { formatShortDate } from '../utils/formatters';

interface AnalysisHistoryViewProps {
  workspace: WorkspaceDocument;
}

export const AnalysisHistoryView: React.FC<AnalysisHistoryViewProps> = ({ workspace }) => {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    workspace.analysisRuns[0]?.id ?? null
  );

  const selectedRun: AnalysisRunRecord | null =
    workspace.analysisRuns.find((r) => r.id === selectedRunId) ??
    workspace.analysisRuns[0] ??
    null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">Analysis History</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
          Inspect historical consequence runs, execution status, deterministic dependency paths, model provenance, and workspace audit events.
        </p>
      </div>

      {workspace.analysisRuns.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center space-y-2">
          <History className="w-8 h-8 mx-auto text-slate-400" />
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">No analysis runs recorded yet</p>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Execute a deterministic impact check in Consequence Graph Studio to record versioned runs with full provenance.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Runs List */}
          <div className="glass-panel rounded-2xl p-4 divide-y divide-slate-200/70 dark:divide-slate-700/60 h-fit">
            {workspace.analysisRuns.map((run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => setSelectedRunId(run.id)}
                className={`w-full text-left py-3 px-2 rounded-lg transition-colors ${
                  selectedRun?.id === run.id
                    ? 'bg-[#5b52d6]/10 dark:bg-[#9b93ff]/15'
                    : 'hover:bg-slate-900/5 dark:hover:bg-white/5'
                }`}
              >
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                  {run.scenarioName}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-metric">
                  {formatShortDate(run.createdAt)} · v{run.graphVersion} · {run.status}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300 mt-1 tabular-metric">
                  Severity {run.deterministicResult.riskSummary.overallSeverityScore}/100 ·{' '}
                  {run.deterministicResult.directlyAffected.length} direct /{' '}
                  {run.deterministicResult.indirectlyAffected.length} indirect
                </div>
              </button>
            ))}
          </div>

          {/* Selected Run Inspector */}
          {selectedRun && (
            <div className="lg:col-span-2 glass-panel rounded-2xl p-6 space-y-5">
              <div className="space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400 tabular-metric">
                  Run ID: {selectedRun.id} · Graph v{selectedRun.graphVersion} ·{' '}
                  {selectedRun.deterministicResult.traversalMode.toUpperCase()} (depth ≤{' '}
                  {selectedRun.deterministicResult.maxDepthConfigured}) ·{' '}
                  {selectedRun.deterministicResult.executionDurationMs} ms
                </div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {selectedRun.scenarioName}
                </h2>
              </div>

              <div className="grid grid-cols-3 gap-3 tabular-metric">
                <div className="glass-surface-subtle rounded-xl p-3">
                  <div className="text-xs text-slate-500">Structural Severity</div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedRun.deterministicResult.riskSummary.overallSeverityScore}/100
                  </div>
                </div>
                <div className="glass-surface-subtle rounded-xl p-3">
                  <div className="text-xs text-slate-500">Evidence Quality</div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedRun.deterministicResult.riskSummary.evidenceQualityScore}/100
                  </div>
                </div>
                <div className="glass-surface-subtle rounded-xl p-3">
                  <div className="text-xs text-slate-500">Uncertainty</div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedRun.deterministicResult.riskSummary.uncertaintyScore}/100
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {selectedRun.deterministicResult.riskSummary.methodology}
              </p>

              {/* Affected Entities Breakdown */}
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Deterministic Impact Paths ({selectedRun.deterministicResult.dependencyPaths.length})
                </h3>
                <div className="divide-y divide-slate-200/60 dark:divide-slate-700/50 text-xs">
                  {[
                    ...selectedRun.deterministicResult.directlyAffected,
                    ...selectedRun.deterministicResult.indirectlyAffected,
                  ].map((item) => (
                    <div key={item.entityId} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.entityName}
                        </span>{' '}
                        <span className="text-slate-500">
                          ({item.impactKind} · hop {item.minDepth})
                        </span>
                        <div className="text-slate-600 dark:text-slate-300 mt-0.5">{item.explanation}</div>
                      </div>
                      <div className="font-mono text-slate-600 dark:text-slate-300 shrink-0 tabular-metric">
                        Sev {item.severityScore} · Unc {item.uncertaintyScore}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Missing Info */}
              {selectedRun.deterministicResult.missingInformation.length > 0 && (
                <div className="space-y-1.5 pt-3 border-t border-slate-200/70 dark:border-slate-700/60">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Missing Information & Uncertainty Drivers (
                    {selectedRun.deterministicResult.missingInformation.length})
                  </h3>
                  <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
                    {selectedRun.deterministicResult.missingInformation.slice(0, 6).map((m) => (
                      <li key={m.id}>{m.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Provenance for AI Layer */}
              {selectedRun.aiArtifact && (
                <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/60 space-y-1.5">
                  <div className="text-xs font-semibold text-violet-700 dark:text-violet-300">
                    Attached AI Provenance: {selectedRun.aiArtifact.provider} · {selectedRun.aiArtifact.model} (
                    {selectedRun.aiArtifact.latencyMs} ms)
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                    {selectedRun.aiArtifact.summary}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Audit Trail */}
      <section className="glass-panel rounded-2xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Workspace Audit Log ({workspace.auditEvents.length})
          </h2>
        </div>
        {workspace.auditEvents.length === 0 ? (
          <p className="text-xs text-slate-500">No audit events recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-200/60 dark:divide-slate-700/50 text-xs">
            {workspace.auditEvents.slice(0, 15).map((ev) => (
              <div key={ev.id} className="py-2 flex items-center justify-between gap-4">
                <div>
                  <span className="font-medium text-slate-900 dark:text-slate-100">{ev.action}</span>{' '}
                  <span className="text-slate-500">
                    · {ev.targetLabel} · by {ev.actor}
                  </span>
                </div>
                <span className="font-mono text-slate-500 shrink-0 tabular-metric">
                  {formatShortDate(ev.timestamp)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
