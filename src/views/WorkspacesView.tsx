import React, { useState } from 'react';
import { Archive, ArchiveRestore, Cloud, Edit3, FlaskConical, FolderOpen, Plus, X } from 'lucide-react';
import type { WorkspaceDocument, WorkspaceDomain } from '../types/domino';
import { DOMAIN_LABELS, formatShortDate } from '../utils/formatters';

interface WorkspacesViewProps {
  workspaces: WorkspaceDocument[];
  activeWorkspaceId: string;
  isAuthenticated: boolean;
  onSelectWorkspace: (id: string) => void;
  onOpenInGraph: (id: string) => void;
  onCreateWorkspace: (input: { name: string; description: string; domain: WorkspaceDomain }) => Promise<void>;
  onRenameWorkspace: (id: string, name: string, description: string, domain: WorkspaceDomain) => Promise<void>;
  onToggleArchive: (id: string, archived: boolean) => Promise<void>;
  onSignIn: () => void;
}

export const WorkspacesView: React.FC<WorkspacesViewProps> = ({
  workspaces,
  activeWorkspaceId,
  isAuthenticated,
  onSelectWorkspace,
  onOpenInGraph,
  onCreateWorkspace,
  onRenameWorkspace,
  onToggleArchive,
  onSignIn,
}) => {
  const [filter, setFilter] = useState<'active' | 'archived'>('active');
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [domain, setDomain] = useState<WorkspaceDomain>('software_infrastructure');
  const [submitting, setSubmitting] = useState(false);

  const visibleWorkspaces = workspaces.filter((w) => (filter === 'archived' ? w.archived : !w.archived));

  const openCreateForm = () => {
    setEditingId(null);
    setName('');
    setDescription('');
    setDomain('software_infrastructure');
    setShowCreate(true);
  };

  const openEditForm = (ws: WorkspaceDocument) => {
    setEditingId(ws.id);
    setName(ws.name);
    setDescription(ws.description);
    setDomain(ws.domain);
    setShowCreate(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      if (editingId) {
        await onRenameWorkspace(editingId, name.trim(), description.trim(), domain);
      } else {
        await onCreateWorkspace({ name: name.trim(), description: description.trim(), domain });
      }
      setShowCreate(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">Workspaces</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Each workspace isolates its own entities, directed dependencies, scenarios, evidence, and analysis history.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center p-1 rounded-xl glass-surface-subtle">
            <button
              type="button"
              onClick={() => setFilter('active')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                filter === 'active'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Active ({workspaces.filter((w) => !w.archived).length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('archived')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                filter === 'archived'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Archived ({workspaces.filter((w) => w.archived).length})
            </button>
          </div>

          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Create Workspace
          </button>
        </div>
      </div>

      {/* Persistence transparency notice */}
      {!isAuthenticated && (
        <div className="glass-panel rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Unauthenticated Sandbox Mode (In-Memory Only)
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Workspaces created before signing in live only in memory for the current session and are not saved to a database. Sign in with Google to persist private workspaces in Cloud Firestore.
            </p>
          </div>
          <button
            type="button"
            onClick={onSignIn}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            Sign in with Google
          </button>
        </div>
      )}

      {/* Workspace Grid */}
      {visibleWorkspaces.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center space-y-3">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {filter === 'archived' ? 'No archived workspaces' : 'No active workspaces'}
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {filter === 'archived'
              ? 'Archived workspaces will appear here and can be restored at any time.'
              : 'Create an empty workspace to model your own system from scratch.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {visibleWorkspaces.map((ws) => {
            const isCurrent = ws.id === activeWorkspaceId;
            return (
              <article
                key={ws.id}
                className={`glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isCurrent ? 'ring-1 ring-[#5b52d6] dark:ring-[#9b93ff]' : ''
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5">
                      {ws.storageKind === 'firestore' ? (
                        <Cloud className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
                      ) : (
                        <FlaskConical className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      )}
                      {ws.isDemo
                        ? 'Demonstration Workspace'
                        : ws.storageKind === 'firestore'
                          ? 'Cloud Firestore'
                          : 'Session Sandbox (In-Memory)'}
                    </span>
                    <span className="tabular-metric">v{ws.graphVersion}</span>
                  </div>

                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {ws.name}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {DOMAIN_LABELS[ws.domain]}
                    </p>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-3">
                    {ws.description || 'Empty workspace ready for entity and dependency modeling.'}
                  </p>
                </div>

                <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/60 space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-metric">
                    <span>
                      {ws.entities.length} entities · {ws.relationships.length} edges · {ws.scenarios.length} scenarios
                    </span>
                    <span>{formatShortDate(ws.updatedAt)}</span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenInGraph(ws.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2] transition-colors whitespace-nowrap"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Open Graph
                      </button>
                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() => onSelectWorkspace(ws.id)}
                          className="px-3 py-1.5 rounded-lg text-xs font-medium glass-surface-subtle text-slate-700 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap"
                        >
                          Select
                        </button>
                      )}
                    </div>

                    {!ws.isDemo && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditForm(ws)}
                          aria-label={`Rename workspace ${ws.name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onToggleArchive(ws.id, !ws.archived)}
                          aria-label={ws.archived ? `Restore ${ws.name}` : `Archive ${ws.name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white transition-colors"
                        >
                          {ws.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Rename Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={editingId ? 'Edit workspace' : 'Create workspace'}
          onClick={() => setShowCreate(false)}
        >
          <form
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingId ? 'Edit Workspace' : 'Create Empty Workspace'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close workspace dialog"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ws-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Workspace Name
              </label>
              <input
                id="ws-name"
                type="text"
                required
                maxLength={140}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Core Payments Platform Migration"
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5b52d6]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ws-domain" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Application Domain
              </label>
              <select
                id="ws-domain"
                value={domain}
                onChange={(e) => setDomain(e.target.value as WorkspaceDomain)}
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5b52d6]"
              >
                {Object.entries(DOMAIN_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ws-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Description
              </label>
              <textarea
                id="ws-desc"
                rows={3}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe the system scope, key stakeholders, and decision goals..."
                className="w-full px-3.5 py-2 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5b52d6]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-900/5 dark:hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-50 transition-colors"
              >
                {submitting ? 'Saving...' : editingId ? 'Save Changes' : 'Create Workspace'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
