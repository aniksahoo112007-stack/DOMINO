import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  GitBranch,
  GitCommit,
  Globe,
  Loader2,
  Play,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiClient, ApiClientError } from '../../services/apiClient';
import {
  DEFAULT_REPOSITORY_SCAN_LIMITS,
  type GitHubRateLimitInfo,
  type RepositoryBranchInfo,
  type RepositoryMetadata,
  type RepositoryScanLimits,
} from '../../types/repository';

interface RepositoryImportModalProps {
  open: boolean;
  onClose: () => void;
  onStartScan: (params: {
    repositoryUrl: string;
    branch: string;
    limits: Partial<RepositoryScanLimits>;
  }) => Promise<void>;
}

export function RepositoryImportModal({
  open,
  onClose,
  onStartScan,
}: RepositoryImportModalProps) {
  const [urlInput, setUrlInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<RepositoryMetadata | null>(null);
  const [branches, setBranches] = useState<RepositoryBranchInfo[]>([]);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [rateLimit, setRateLimit] = useState<GitHubRateLimitInfo | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [maxFetchedSourceFiles, setMaxFetchedSourceFiles] = useState(
    DEFAULT_REPOSITORY_SCAN_LIMITS.maxFetchedSourceFiles
  );
  const [maxFileSizeKb, setMaxFileSizeKb] = useState(
    Math.round(DEFAULT_REPOSITORY_SCAN_LIMITS.maxFileSizeBytes / 1024)
  );
  const [maxConcurrentRequests, setMaxConcurrentRequests] = useState(
    DEFAULT_REPOSITORY_SCAN_LIMITS.maxConcurrentRequests
  );

  if (!open) return null;

  const selectedBranchObj = branches.find((b) => b.name === selectedBranch);

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMetadata(null);
    setBranches([]);
    setSelectedBranch('');
    setInspecting(true);
    try {
      const res = await apiClient.inspectRepository(urlInput.trim());
      setMetadata(res.metadata);
      setBranches(res.branches);
      setSelectedBranch(res.metadata.defaultBranch);
      setRateLimit(res.rateLimit);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to inspect repository.');
      }
    } finally {
      setInspecting(false);
    }
  };

  const handleLaunchScan = async () => {
    if (!metadata || !selectedBranch) return;
    setError(null);
    setStarting(true);
    try {
      await onStartScan({
        repositoryUrl: metadata.canonicalUrl,
        branch: selectedBranch,
        limits: {
          maxFetchedSourceFiles,
          maxFileSizeBytes: maxFileSizeKb * 1024,
          maxConcurrentRequests,
        },
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start repository scan.');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      className="glass-overlay fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="repo-import-title"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="glass-modal domino-scroll max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="repo-import-title" className="font-display text-lg font-bold text-[var(--domino-text)]">
              Import Public GitHub Repository
            </h2>
            <p className="mt-1 text-xs text-[var(--domino-text-muted)]">
              Read-only static JS/TS analysis pinned to an immutable commit SHA. No repository code is executed and no source is sent to AI models.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import modal"
            className="rounded-xl p-1.5 text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleInspect} className="mt-5 space-y-3">
          <label className="block text-xs font-semibold text-[var(--domino-text)]" htmlFor="github-url-input">
            Public GitHub Repository URL
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="github-url-input"
              type="url"
              required
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://github.com/owner/repository"
              className="min-w-0 flex-1 rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3.5 py-2.5 font-mono text-xs text-[var(--domino-text)] placeholder:text-[var(--domino-text-subtle)] focus:border-[var(--domino-accent)]"
            />
            <button
              type="submit"
              disabled={inspecting || !urlInput.trim()}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2.5 text-xs font-semibold text-white transition hover:opacity-95 disabled:opacity-50"
            >
              {inspecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              <span>{inspecting ? 'Inspecting…' : 'Inspect Repository'}</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--domino-text-subtle)]">
            <span>Public examples:</span>
            {[
              'https://github.com/pmndrs/zustand',
              'https://github.com/colinhacks/zod',
              'https://github.com/honojs/hono',
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setUrlInput(sample)}
                className="rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--domino-text-muted)] transition hover:border-[var(--domino-accent)] hover:text-[var(--domino-accent)]"
              >
                {sample.replace('https://github.com/', '')}
              </button>
            ))}
          </div>
        </form>

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 break-words">{error}</div>
          </div>
        )}

        {metadata && (
          <div className="mt-5 space-y-4 rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 shrink-0 text-[var(--domino-cyan)]" />
                  <h3 className="truncate font-display text-sm font-bold text-[var(--domino-text)]">
                    {metadata.fullName}
                  </h3>
                  <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                    Public
                  </span>
                </div>
                {metadata.description && (
                  <p className="mt-1 text-xs text-[var(--domino-text-muted)]">{metadata.description}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[var(--domino-text-muted)]">
                {metadata.primaryLanguage && <span>{metadata.primaryLanguage}</span>}
                <span>★ {metadata.stars.toLocaleString()}</span>
                {metadata.license && <span>{metadata.license}</span>}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label
                  htmlFor="repo-branch-select"
                  className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]"
                >
                  <GitBranch className="h-3.5 w-3.5 text-[var(--domino-accent)]" />
                  Target Branch ({branches.length} discovered)
                </label>
                <select
                  id="repo-branch-select"
                  value={selectedBranch}
                  onChange={(e) => setSelectedBranch(e.target.value)}
                  className="w-full rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-3 py-2 text-xs text-[var(--domino-text)]"
                >
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                      {b.name === metadata.defaultBranch ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
                  <GitCommit className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
                  Pinned Commit SHA
                </div>
                <div className="truncate rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-card)] px-3 py-2 font-mono text-xs text-[var(--domino-text-muted)]">
                  {selectedBranchObj ? selectedBranchObj.commitSha : 'Resolved on scan start'}
                </div>
              </div>
            </div>

            {rateLimit && rateLimit.remaining !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-card)] px-3 py-2 text-[11px] text-[var(--domino-text-muted)]">
                <span>
                  GitHub REST Quota:{' '}
                  <strong className="font-mono text-[var(--domino-text)]">
                    {rateLimit.remaining}/{rateLimit.limit}
                  </strong>{' '}
                  ({rateLimit.authenticated ? 'Authenticated read-only' : 'Unauthenticated public'})
                </span>
                <span className="text-[10px] text-[var(--domino-text-subtle)]">
                  Source blobs use commit-pinned raw endpoints
                </span>
              </div>
            )}

            <div className="border-t border-[var(--domino-border)] pt-3">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]"
              >
                {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                <span>Bounded Scan Limits (Conservative Defaults)</span>
              </button>

              {showAdvanced && (
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <label className="block text-[11px] text-[var(--domino-text-muted)]">
                    Max Fetched JS/TS Files
                    <input
                      type="number"
                      min={10}
                      max={250}
                      value={maxFetchedSourceFiles}
                      onChange={(e) => setMaxFetchedSourceFiles(Number(e.target.value) || 120)}
                      className="mt-1 w-full rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
                    />
                  </label>
                  <label className="block text-[11px] text-[var(--domino-text-muted)]">
                    Max File Size (KB)
                    <input
                      type="number"
                      min={16}
                      max={512}
                      value={maxFileSizeKb}
                      onChange={(e) => setMaxFileSizeKb(Number(e.target.value) || 256)}
                      className="mt-1 w-full rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
                    />
                  </label>
                  <label className="block text-[11px] text-[var(--domino-text-muted)]">
                    Max Concurrent Requests
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={maxConcurrentRequests}
                      onChange={(e) => setMaxConcurrentRequests(Number(e.target.value) || 4)}
                      className="mt-1 w-full rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2.5 py-1.5 font-mono text-xs text-[var(--domino-text)]"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Secrets, .env, keys, binaries, and node_modules excluded automatically</span>
              </div>
              <button
                type="button"
                disabled={starting || !selectedBranch}
                onClick={handleLaunchScan}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95 disabled:opacity-50"
              >
                {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                <span>{starting ? 'Starting Scan…' : 'Start Static Scan'}</span>
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
}
