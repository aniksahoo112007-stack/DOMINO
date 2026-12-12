import React from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitCommit,
  Loader2,
  StopCircle,
  X,
  XCircle,
} from 'lucide-react';
import type { RepositoryScanProgress as ScanProgressType } from '../../types/repository';

interface RepositoryScanProgressProps {
  job: ScanProgressType;
  onCancel: () => void;
  onDismiss?: () => void;
  cancelling?: boolean;
}

const ORDERED_STAGES = [
  'resolving_repository',
  'resolving_commit',
  'indexing_tree',
  'filtering_files',
  'fetching_source',
  'parsing_source',
  'extracting_dependencies',
  'building_graph',
  'validating_results',
  'persisting_snapshot',
] as const;

export function RepositoryScanProgress({
  job,
  onCancel,
  onDismiss,
  cancelling = false,
}: RepositoryScanProgressProps) {
  const isTerminal =
    job.stage === 'completed' ||
    job.stage === 'completed_partial' ||
    job.stage === 'failed' ||
    job.stage === 'cancelled';

  const stageIdx = ORDERED_STAGES.indexOf(job.stage as (typeof ORDERED_STAGES)[number]);
  const fetchTotal = Math.min(job.eligibleSourceFiles, job.limits.maxFetchedSourceFiles);
  const fetchPercent =
    job.stage === 'fetching_source' && fetchTotal > 0
      ? Math.min(100, Math.round((job.downloadedFiles / Math.max(1, fetchTotal)) * 100))
      : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="glass-panel-strong rounded-2xl p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {!isTerminal ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--domino-accent)]" />
            ) : job.stage === 'completed' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            ) : job.stage === 'completed_partial' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
            )}
            <h3 className="truncate font-display text-sm font-bold text-[var(--domino-text)]">
              {job.repositoryFullName}
            </h3>
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--domino-surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--domino-text-muted)]">
              <GitBranch className="h-3 w-3" />
              {job.branch}
            </span>
            {job.commitSha && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--domino-cyan-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--domino-cyan)]">
                <GitCommit className="h-3 w-3" />
                {job.commitSha.slice(0, 7)}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--domino-text-muted)]">
            Stage: <strong className="text-[var(--domino-text)]">{job.stageLabel}</strong> · Elapsed{' '}
            <span className="font-mono">{(job.elapsedMs / 1000).toFixed(1)}s</span>
          </p>
        </div>

        {!isTerminal ? (
          <button
            type="button"
            disabled={cancelling}
            onClick={onCancel}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
          >
            <StopCircle className="h-3.5 w-3.5" />
            <span>{cancelling ? 'Cancelling…' : 'Cancel Scan'}</span>
          </button>
        ) : onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss completed scan summary"
            className="rounded-xl p-1.5 text-[var(--domino-text-muted)] transition hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {/* Genuine Progress Bar (indeterminate when total work is unknown) */}
      <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-[var(--domino-surface-subtle)]">
        {job.indeterminate && !isTerminal ? (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--domino-accent)]" />
        ) : (
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              job.stage === 'failed' || job.stage === 'cancelled'
                ? 'bg-rose-500'
                : job.stage === 'completed_partial'
                  ? 'bg-amber-500'
                  : 'bg-[var(--domino-accent)]'
            }`}
            style={{
              width: `${
                isTerminal
                  ? 100
                  : fetchPercent !== null
                    ? Math.max(18, Math.min(82, 20 + Math.round(fetchPercent * 0.6)))
                    : Math.max(10, Math.round(((stageIdx + 1) / ORDERED_STAGES.length) * 100))
              }%`,
            }}
          />
        )}
      </div>

      {/* Live Measured Metrics */}
      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: 'Indexed', value: job.indexedFiles },
          { label: 'Eligible JS/TS', value: job.eligibleSourceFiles },
          { label: 'Downloaded', value: job.downloadedFiles },
          { label: 'Parsed AST', value: job.parsedFiles },
          { label: 'Skipped', value: job.skippedFiles },
          { label: 'Unresolved', value: job.unresolvedDependencies },
        ].map((m) => (
          <div
            key={m.label}
            className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-3 py-2"
          >
            <div className="text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
              {m.label}
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-[var(--domino-text)]">
              {m.value}
            </div>
          </div>
        ))}
      </div>

      {job.error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-300">
          {job.error}
        </div>
      )}

      {job.warnings.length > 0 && (
        <div className="mt-3 space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
          <div className="font-semibold">Scan Warnings ({job.warnings.length})</div>
          {job.warnings.slice(0, 4).map((w, idx) => (
            <div key={idx} className="break-words text-[11px]">
              • {w}
            </div>
          ))}
        </div>
      )}
    </motion.div>
  );
}
