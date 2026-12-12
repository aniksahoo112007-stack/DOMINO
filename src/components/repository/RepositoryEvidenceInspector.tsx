import React from 'react';
import { ExternalLink, FileCode2, GitCommit, Info, ShieldCheck } from 'lucide-react';
import type { RepositoryEvidenceItem } from '../../types/repository';

interface RepositoryEvidenceInspectorProps {
  evidence: RepositoryEvidenceItem | null;
}

const PROVENANCE_LABELS: Record<RepositoryEvidenceItem['provenance'], { label: string; tone: string }> = {
  statically_observed: {
    label: 'Statically Observed',
    tone: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  },
  declared_not_observed: {
    label: 'Declared (Not Observed in Source)',
    tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
  },
  ambiguous: {
    label: 'Ambiguous Resolution',
    tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
  },
  unresolved: {
    label: 'Unresolved Specifier',
    tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  },
  unsupported: {
    label: 'Unsupported Dynamic Import',
    tone: 'bg-slate-500/15 text-[var(--domino-text-muted)]',
  },
  user_reviewed: {
    label: 'User Reviewed',
    tone: 'bg-[var(--domino-accent-soft)] text-[var(--domino-accent)]',
  },
};

export function RepositoryEvidenceInspector({ evidence }: RepositoryEvidenceInspectorProps) {
  if (!evidence) {
    return (
      <div className="glass-card flex min-h-[220px] flex-col items-center justify-center rounded-2xl p-6 text-center">
        <FileCode2 className="h-7 w-7 text-[var(--domino-text-subtle)]" />
        <p className="mt-2 text-xs font-semibold text-[var(--domino-text)]">
          Select a dependency edge or evidence record
        </p>
        <p className="mt-1 max-w-xs text-[11px] text-[var(--domino-text-muted)]">
          Inspect commit-pinned file lines, static source excerpts, resolution diagnostics, and direct GitHub permalinks.
        </p>
      </div>
    );
  }

  const prov = PROVENANCE_LABELS[evidence.provenance];

  return (
    <div className="glass-inspector min-w-0 space-y-3 rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${prov.tone}`}>
          {prov.label}
        </span>
        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--domino-text-subtle)]">
          <GitCommit className="h-3 w-3" />
          {evidence.commitSha.slice(0, 7)}
        </span>
      </div>

      <div className="space-y-2 text-xs">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
            Source Location
          </div>
          <div className="mt-0.5 break-all font-mono text-xs font-semibold text-[var(--domino-text)]">
            {evidence.sourceFilePath}:{evidence.startLine}
            {evidence.endLine > evidence.startLine ? `–${evidence.endLine}` : ''}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="min-w-0 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5">
            <div className="text-[10px] text-[var(--domino-text-subtle)]">Relationship</div>
            <div className="mt-0.5 truncate font-mono text-[11px] font-semibold text-[var(--domino-accent)]">
              {evidence.relationshipType}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5">
            <div className="text-[10px] text-[var(--domino-text-subtle)]">Resolution</div>
            <div className="mt-0.5 truncate font-mono text-[11px] font-semibold text-[var(--domino-text)]">
              {evidence.resolutionStatus.replace(/_/g, ' ')}
            </div>
          </div>
        </div>

        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
            Specifier → Resolved Target
          </div>
          <div className="mt-0.5 break-all font-mono text-[11px] text-[var(--domino-text-muted)]">
            {evidence.specifier} →{' '}
            <span className="text-[var(--domino-text)]">
              {evidence.resolvedTarget ?? '(unresolved)'}
            </span>
          </div>
        </div>

        {evidence.excerpt && (
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--domino-text-subtle)]">
              Static Source Excerpt (Text Only)
            </div>
            <pre className="domino-scroll mt-1 overflow-x-auto rounded-xl border border-[var(--domino-border)] bg-[var(--domino-bg-elevated)] p-2.5 font-mono text-[11px] text-[var(--domino-text)]">
              <code>{evidence.excerpt}</code>
            </pre>
          </div>
        )}

        <div className="flex items-start gap-2 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5 text-[11px] text-[var(--domino-text-muted)]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--domino-cyan)]" />
          <span>{evidence.limitations}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--domino-border)] pt-3">
        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--domino-text-subtle)]">
          <ShieldCheck className="h-3 w-3 text-emerald-500" />
          AST Commit-Pinned Evidence
        </span>
        {evidence.githubPermalink.startsWith('https://github.com/') && (
          <a
            href={evidence.githubPermalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--domino-accent)] hover:underline"
          >
            <span>View on GitHub</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
    </div>
  );
}
