import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ExternalLink,
  FileCode2,
  GitBranch,
  Layers,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { analyzeSymbolImpact } from '../../server/repository/symbols/symbolImpactAnalyzer';
import type {
  SymbolAnalysisPayload,
  SymbolImpactDirection,
  SymbolImpactFilter,
  SymbolImpactNodeEntry,
} from '../../types/repository';

interface RepositorySymbolImpactPanelProps {
  symbolAnalysis: SymbolAnalysisPayload;
  targetSymbolId: string;
  onSelectSymbol?: (symbolId: string) => void;
  onOpenInCallGraph?: (symbolId: string) => void;
  onClose: () => void;
}

const FILTER_OPTIONS: Array<{ value: SymbolImpactFilter; label: string }> = [
  { value: 'calls_only', label: 'Calls only' },
  { value: 'references', label: 'References' },
  { value: 'runtime', label: 'Runtime-relevant' },
  { value: 'type_only', label: 'Type-only' },
  { value: 'all', label: 'All relationships' },
];

const DIRECTION_OPTIONS: Array<{ value: SymbolImpactDirection; label: string }> = [
  { value: 'incoming', label: 'Incoming callers' },
  { value: 'outgoing', label: 'Outgoing callees' },
  { value: 'both', label: 'Both directions' },
];

function ImpactEntryRow({
  entry,
  onSelectSymbol,
  onOpenInCallGraph,
}: {
  entry: SymbolImpactNodeEntry;
  onSelectSymbol?: (symbolId: string) => void;
  onOpenInCallGraph?: (symbolId: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-xs">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectSymbol?.(entry.symbolId)}
            className="truncate font-mono text-xs font-semibold text-[var(--domino-text)] hover:text-[var(--domino-accent)] hover:underline"
          >
            {entry.qualifiedName}
          </button>
          <span className="font-mono text-[10px] text-[var(--domino-text-subtle)] tabular-nums">
            depth {entry.depth} · {entry.kind.replace(/_/g, ' ')}
            {entry.isExported ? ' · exported' : ''}
          </span>
        </div>
        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--domino-text-muted)]">
          {entry.filePath} ({entry.relationshipTypes.join(', ')})
        </div>
        {entry.paths.length > 0 && (
          <div className="mt-1 space-y-0.5">
            {entry.paths.slice(0, 2).map((p, idx) => (
              <div
                key={idx}
                className="truncate font-mono text-[10px] text-[var(--domino-text-subtle)]"
                title={p.join(' → ')}
              >
                {p.join(' → ')}
              </div>
            ))}
          </div>
        )}
      </div>

      {onOpenInCallGraph && (
        <button
          type="button"
          onClick={() => onOpenInCallGraph(entry.symbolId)}
          className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--domino-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--domino-text-muted)] transition hover:border-[var(--domino-accent)] hover:text-[var(--domino-accent)]"
        >
          Call Graph
        </button>
      )}
    </div>
  );
}

export function RepositorySymbolImpactPanel({
  symbolAnalysis,
  targetSymbolId,
  onSelectSymbol,
  onOpenInCallGraph,
  onClose,
}: RepositorySymbolImpactPanelProps) {
  const [maxDepth, setMaxDepth] = useState<number>(3);
  const [filter, setFilter] = useState<SymbolImpactFilter>('all');
  const [direction, setDirection] = useState<SymbolImpactDirection>('incoming');

  const impact = useMemo(
    () =>
      analyzeSymbolImpact({
        symbolAnalysis,
        targetSymbolId,
        maxDepth,
        filter,
        direction,
      }),
    [symbolAnalysis, targetSymbolId, maxDepth, filter, direction]
  );

  if (!impact) return null;

  const totalImpactedSymbols =
    impact.directCallers.length +
    impact.indirectCallers.length +
    impact.referencingSymbols.length +
    impact.outgoingDependencies.length;

  return (
    <section
      aria-label="Symbol Impact Explorer"
      data-testid="symbol-impact-panel"
      className="glass-panel-strong min-w-0 space-y-4 rounded-2xl border border-[var(--domino-border-strong)] p-4 sm:p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--domino-border)] pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-base font-bold text-[var(--domino-text)]">
              Symbol Impact Explorer
            </h3>
            <span className="font-mono text-xs text-[var(--domino-accent)]">
              {impact.targetQualifiedName}
            </span>
          </div>
          <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--domino-text-muted)]">
            {impact.targetFilePath}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Symbol Impact Explorer"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--domino-border)] text-[var(--domino-text-muted)] transition hover:border-[var(--domino-accent)] hover:text-[var(--domino-text)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Explicit Epistemic Boundary Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--domino-text-muted)]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--domino-cyan)]" />
        <span>{impact.disclaimer}</span>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="inline-flex items-center gap-2 text-[var(--domino-text-muted)]">
          <span className="font-medium whitespace-nowrap">Depth</span>
          <select
            aria-label="Impact traversal depth"
            value={maxDepth}
            onChange={(e) => setMaxDepth(Number(e.target.value))}
            className="rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
          >
            {[1, 2, 3, 4, 5].map((d) => (
              <option key={d} value={d}>
                {d} {d === 1 ? 'hop' : 'hops'}
              </option>
            ))}
          </select>
        </label>

        <label className="inline-flex items-center gap-2 text-[var(--domino-text-muted)]">
          <span className="font-medium whitespace-nowrap">Relationships</span>
          <select
            aria-label="Impact relationship filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as SymbolImpactFilter)}
            className="rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
          >
            {FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="inline-flex items-center gap-2 text-[var(--domino-text-muted)]">
          <span className="font-medium whitespace-nowrap">Direction</span>
          <select
            aria-label="Impact traversal direction"
            value={direction}
            onChange={(e) => setDirection(e.target.value as SymbolImpactDirection)}
            className="rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
          >
            {DIRECTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Direct Callers</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {impact.directCallers.length}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {impact.indirectCallers.length} indirect callers
          </div>
        </div>
        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Referencing Symbols</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {impact.referencingSymbols.length}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {totalImpactedSymbols} total reachable
          </div>
        </div>
        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Affected Files</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {impact.affectedFiles.length}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {impact.affectedModuleGroups.length} module groups
          </div>
        </div>
        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Exported to Review</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {impact.exportedInterfacesToReview.length}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {impact.unresolvedBoundaries.length} unresolved boundaries
          </div>
        </div>
      </div>

      {/* Main Lists */}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {/* Callers & Referencing Symbols */}
        <div className="min-w-0 space-y-4">
          <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
              <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--domino-accent)]" />
              <span>
                Direct &amp; Indirect Callers ({impact.directCallers.length + impact.indirectCallers.length})
              </span>
            </h4>
            {impact.directCallers.length + impact.indirectCallers.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--domino-text-muted)]">
                No static callers matched within {maxDepth} {maxDepth === 1 ? 'hop' : 'hops'} for the active filter.
              </p>
            ) : (
              <div className="domino-scroll mt-2 max-h-60 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1">
                {[...impact.directCallers, ...impact.indirectCallers].slice(0, 40).map((entry) => (
                  <ImpactEntryRow
                    key={entry.symbolId}
                    entry={entry}
                    onSelectSymbol={onSelectSymbol}
                    onOpenInCallGraph={onOpenInCallGraph}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
              <GitBranch className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
              <span>Referencing Symbols ({impact.referencingSymbols.length})</span>
            </h4>
            {impact.referencingSymbols.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--domino-text-muted)]">
                No additional non-call referencing symbols found under the active filter.
              </p>
            ) : (
              <div className="domino-scroll mt-2 max-h-48 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1">
                {impact.referencingSymbols.slice(0, 30).map((entry) => (
                  <ImpactEntryRow
                    key={entry.symbolId}
                    entry={entry}
                    onSelectSymbol={onSelectSymbol}
                    onOpenInCallGraph={onOpenInCallGraph}
                  />
                ))}
              </div>
            )}
          </div>

          {impact.outgoingDependencies.length > 0 && (
            <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
                <ArrowUpRight className="h-3.5 w-3.5 text-emerald-500" />
                <span>Outgoing Callees &amp; Dependencies ({impact.outgoingDependencies.length})</span>
              </h4>
              <div className="domino-scroll mt-2 max-h-48 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1">
                {impact.outgoingDependencies.slice(0, 30).map((entry) => (
                  <ImpactEntryRow
                    key={entry.symbolId}
                    entry={entry}
                    onSelectSymbol={onSelectSymbol}
                    onOpenInCallGraph={onOpenInCallGraph}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Affected Files, Exported Interfaces, Recursion & Unresolved Limits */}
        <div className="min-w-0 space-y-4">
          <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
              <FileCode2 className="h-3.5 w-3.5 text-[var(--domino-accent)]" />
              <span>Affected Files &amp; Module Groups</span>
            </h4>
            <div className="mt-2 text-[11px] text-[var(--domino-text-muted)]">
              Module groups: {impact.affectedModuleGroups.join(' · ')}
            </div>
            <ul className="domino-scroll mt-2 max-h-36 space-y-1 overflow-y-auto pr-1 font-mono text-[11px] text-[var(--domino-text)]">
              {impact.affectedFiles.map((fp) => (
                <li key={fp} className="truncate">
                  {fp}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
              <Layers className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
              <span>Exported Interfaces to Review ({impact.exportedInterfacesToReview.length})</span>
            </h4>
            {impact.exportedInterfacesToReview.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--domino-text-muted)]">
                No exported symbols intersect this impact neighborhood.
              </p>
            ) : (
              <ul className="domino-scroll mt-2 max-h-32 space-y-1.5 overflow-y-auto pr-1 text-xs">
                {impact.exportedInterfacesToReview.slice(0, 20).map((exp) => (
                  <li key={exp.symbolId} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] text-[var(--domino-text)]">
                      {exp.qualifiedName}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                      {exp.filePath}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {impact.recursiveGroups.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
              <h4 className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200">
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Recursive Call Groups ({impact.recursiveGroups.length})</span>
              </h4>
              <div className="mt-2 space-y-1.5 font-mono text-[11px] text-amber-900 dark:text-amber-100">
                {impact.recursiveGroups.map((grp) => (
                  <div key={grp.id}>
                    {grp.kind === 'self_recursion' ? 'Self-recursion: ' : 'Mutual recursion: '}
                    {grp.qualifiedNames.join(' ⇄ ')}
                  </div>
                ))}
              </div>
            </div>
          )}

          {impact.unresolvedBoundaries.length > 0 && (
            <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)]/60 p-3.5 text-xs">
              <h4 className="flex items-center gap-1.5 font-semibold text-[var(--domino-text)]">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                <span>Unresolved Static Boundaries ({impact.unresolvedBoundaries.length})</span>
              </h4>
              <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                Dynamic or unresolved calls in affected files cannot be traced statically and may hide additional runtime callers.
              </p>
              <div className="domino-scroll mt-2 max-h-36 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1">
                {impact.unresolvedBoundaries.slice(0, 10).map((b) => (
                  <div key={b.id} className="flex items-center justify-between gap-2 py-1.5">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11px] text-[var(--domino-text)]">
                        {b.filePath}:{b.startLine} · {b.expression}
                      </div>
                      <div className="truncate text-[10px] text-[var(--domino-text-subtle)]">
                        {b.resolutionStatus.replace(/_/g, ' ')} — {b.note}
                      </div>
                    </div>
                    {b.githubPermalink.startsWith('https://github.com/') && (
                      <a
                        href={b.githubPermalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${b.filePath} line ${b.startLine} on GitHub`}
                        className="shrink-0 text-[var(--domino-accent)] hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
