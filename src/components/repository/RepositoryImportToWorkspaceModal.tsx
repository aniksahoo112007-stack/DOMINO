import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FolderPlus,
  GitMerge,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { buildWorkspaceImportDraft, type WorkspaceImportDraft } from '../../server/repository/workspaceGraphAdapter';
import type { WorkspaceDocument } from '../../types/domino';
import type { RepositoryAnalysisSnapshot, WorkspaceImportOptions } from '../../types/repository';

interface RepositoryImportToWorkspaceModalProps {
  open: boolean;
  snapshot: RepositoryAnalysisSnapshot;
  existingWorkspaces: WorkspaceDocument[];
  onClose: () => void;
  onConfirmImport: (params: {
    options: WorkspaceImportOptions;
    draft: WorkspaceImportDraft;
  }) => Promise<void>;
}

export function RepositoryImportToWorkspaceModal({
  open,
  snapshot,
  existingWorkspaces,
  onClose,
  onConfirmImport,
}: RepositoryImportToWorkspaceModalProps) {
  const [targetMode, setTargetMode] = useState<'new_workspace' | 'existing_workspace'>('new_workspace');
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>(existingWorkspaces[0]?.id ?? '');
  const [newWorkspaceName, setNewWorkspaceName] = useState<string>(
    `${snapshot.repository.fullName} (${snapshot.branch})`
  );
  const [granularity, setGranularity] = useState<'module_groups' | 'files'>('module_groups');
  const [includeExternalPackages, setIncludeExternalPackages] = useState(true);
  const [includeTypeOnlyDependencies, setIncludeTypeOnlyDependencies] = useState(false);
  const [maxEntities, setMaxEntities] = useState(60);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedExistingWorkspace = useMemo(
    () =>
      targetMode === 'existing_workspace'
        ? existingWorkspaces.find((w) => w.id === targetWorkspaceId)
        : undefined,
    [existingWorkspaces, targetMode, targetWorkspaceId]
  );

  const options: WorkspaceImportOptions = useMemo(
    () => ({
      targetMode,
      targetWorkspaceId: targetMode === 'existing_workspace' ? targetWorkspaceId : undefined,
      newWorkspaceName: newWorkspaceName.trim() || `${snapshot.repository.fullName} (${snapshot.branch})`,
      includeExternalPackages,
      includeTypeOnlyDependencies,
      granularity,
      maxEntities,
    }),
    [
      targetMode,
      targetWorkspaceId,
      newWorkspaceName,
      snapshot.repository.fullName,
      snapshot.branch,
      includeExternalPackages,
      includeTypeOnlyDependencies,
      granularity,
      maxEntities,
    ]
  );

  const draft = useMemo(
    () => buildWorkspaceImportDraft(snapshot, options, selectedExistingWorkspace),
    [snapshot, options, selectedExistingWorkspace]
  );

  if (!open) return null;

  const handleConfirm = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await onConfirmImport({ options, draft });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to import repository graph into workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="glass-overlay fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-import-title"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="glass-modal domino-scroll max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="workspace-import-title" className="font-display text-lg font-bold text-[var(--domino-text)]">
              Review &amp; Import to DOMINO Workspace
            </h2>
            <p className="mt-1 text-xs text-[var(--domino-text-muted)]">
              Convert reviewed static dependencies from{' '}
              <span className="font-mono text-[var(--domino-text)]">
                {snapshot.repository.fullName}@{snapshot.commitSha.slice(0, 7)}
              </span>{' '}
              into DOMINO Graph Studio for deterministic impact propagation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close workspace import modal"
            className="rounded-xl p-1.5 text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Target Selection */}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setTargetMode('new_workspace')}
            className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-left transition ${
              targetMode === 'new_workspace'
                ? 'border-[var(--domino-accent)] bg-[var(--domino-accent-soft)]'
                : 'border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] hover:border-[var(--domino-border-strong)]'
            }`}
          >
            <FolderPlus className="mt-0.5 h-4 w-4 shrink-0 text-[var(--domino-accent)]" />
            <div>
              <div className="text-xs font-bold text-[var(--domino-text)]">
                Create New Workspace (Recommended)
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--domino-text-muted)]">
                Dedicated repository-linked workspace kept separate from manual models.
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setTargetMode('existing_workspace')}
            disabled={existingWorkspaces.length === 0}
            className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-left transition disabled:opacity-50 ${
              targetMode === 'existing_workspace'
                ? 'border-[var(--domino-accent)] bg-[var(--domino-accent-soft)]'
                : 'border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] hover:border-[var(--domino-border-strong)]'
            }`}
          >
            <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-[var(--domino-cyan)]" />
            <div>
              <div className="text-xs font-bold text-[var(--domino-text)]">
                Merge into Existing Workspace
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--domino-text-muted)]">
                Non-destructive merge preserving all existing manual entities and edges.
              </div>
            </div>
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {targetMode === 'new_workspace' ? (
            <label className="block text-xs font-semibold text-[var(--domino-text)]">
              New Workspace Name
              <input
                type="text"
                value={newWorkspaceName}
                onChange={(e) => setNewWorkspaceName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3 py-2 text-xs text-[var(--domino-text)]"
              />
            </label>
          ) : (
            <label className="block text-xs font-semibold text-[var(--domino-text)]">
              Destination Workspace
              <select
                value={targetWorkspaceId}
                onChange={(e) => setTargetWorkspaceId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3 py-2 text-xs text-[var(--domino-text)]"
              >
                {existingWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.entities.length} existing entities)
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Mapping Options */}
          <div className="grid gap-3 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3.5 sm:grid-cols-2">
            <div>
              <div className="text-xs font-semibold text-[var(--domino-text)]">Graph Granularity</div>
              <div className="mt-2 flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setGranularity('module_groups')}
                  className={`rounded-lg px-2.5 py-1 font-medium ${
                    granularity === 'module_groups'
                      ? 'bg-[var(--domino-accent)] text-white'
                      : 'border border-[var(--domino-border)] text-[var(--domino-text-muted)]'
                  }`}
                >
                  Module Groups
                </button>
                <button
                  type="button"
                  onClick={() => setGranularity('files')}
                  className={`rounded-lg px-2.5 py-1 font-medium ${
                    granularity === 'files'
                      ? 'bg-[var(--domino-accent)] text-white'
                      : 'border border-[var(--domino-border)] text-[var(--domino-text-muted)]'
                  }`}
                >
                  Individual Files
                </button>
              </div>
            </div>

            <label className="block text-xs font-semibold text-[var(--domino-text)]">
              Entity Cap ({maxEntities})
              <input
                type="range"
                min={15}
                max={150}
                step={5}
                value={maxEntities}
                onChange={(e) => setMaxEntities(Number(e.target.value))}
                className="mt-2 w-full accent-[var(--domino-accent)]"
              />
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--domino-text-muted)]">
              <input
                type="checkbox"
                checked={includeExternalPackages}
                onChange={(e) => setIncludeExternalPackages(e.target.checked)}
                className="accent-[var(--domino-accent)]"
              />
              <span>Include external packages</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--domino-text-muted)]">
              <input
                type="checkbox"
                checked={includeTypeOnlyDependencies}
                onChange={(e) => setIncludeTypeOnlyDependencies(e.target.checked)}
                className="accent-[var(--domino-accent)]"
              />
              <span>Include type-only imports</span>
            </label>
          </div>
        </div>

        {/* Exact Deterministic Import Preview */}
        <div className="mt-4 rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-card)] p-4">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--domino-text)]">
            <ShieldCheck className="h-4 w-4 text-emerald-500" />
            <span>Import Preview &amp; Safety Guardrails</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              { label: 'Entities to Add', value: draft.preview.entitiesToAdd },
              { label: 'Dependencies', value: draft.preview.relationshipsToAdd },
              { label: 'Evidence Links', value: draft.preview.evidenceToAdd },
              { label: 'Contains Excluded', value: draft.preview.excludedContainmentEdges },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-2.5"
              >
                <div className="text-[10px] text-[var(--domino-text-subtle)]">{stat.label}</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-[var(--domino-text)]">
                  {stat.value}
                </div>
              </div>
            ))}
          </div>

          <ul className="mt-3 space-y-1 text-[11px] text-[var(--domino-text-muted)]">
            {draft.preview.notes.map((note, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[var(--domino-cyan)]" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[var(--domino-border)] px-4 py-2 text-xs font-semibold text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || draft.preview.entitiesToAdd === 0}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
            <span>{submitting ? 'Importing…' : 'Confirm & Open in Graph Studio'}</span>
          </button>
        </div>
      </motion.div>
    </div>
  );
}
