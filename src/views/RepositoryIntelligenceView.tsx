import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitCommit,
  History,
  KeyRound,
  Layers,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { RepositoryCallGraph } from '../components/repository/RepositoryCallGraph';
import { RepositoryDependencyGraph } from '../components/repository/RepositoryDependencyGraph';
import { RepositoryEvidenceInspector } from '../components/repository/RepositoryEvidenceInspector';
import { RepositoryFileExplorer } from '../components/repository/RepositoryFileExplorer';
import { RepositoryImportModal } from '../components/repository/RepositoryImportModal';
import { RepositoryImportToWorkspaceModal } from '../components/repository/RepositoryImportToWorkspaceModal';
import { RepositoryScanProgress } from '../components/repository/RepositoryScanProgress';
import { RepositorySymbolDirectory } from '../components/repository/RepositorySymbolDirectory';
import {
  buildCanonicalConnectionId,
  isCanonicalConnectionId,
  loadDemoSandboxSnapshots,
  repositoryIntelligenceStore,
  saveDemoSandboxSnapshots,
} from '../repositories/repositoryIntelligenceRepository';
import type { WorkspaceImportDraft } from '../server/repository/workspaceGraphAdapter';
import { apiClient } from '../services/apiClient';
import type { WorkspaceDocument } from '../types/domino';
import type {
  RepositoryAnalysisSnapshot,
  RepositoryConnectionSummary,
  RepositoryEvidenceItem,
  RepositoryScanLimits,
  RepositoryScanProgress as ScanProgressType,
  WorkspaceImportOptions,
} from '../types/repository';

type DetailTab =
  | 'overview'
  | 'files'
  | 'dependencies'
  | 'symbols'
  | 'call_graph'
  | 'evidence'
  | 'history';

interface RepositoryIntelligenceViewProps {
  isAuthenticated: boolean;
  ownerId: string | null;
  isDemoSurface: boolean;
  existingWorkspaces: WorkspaceDocument[];
  onImportToWorkspace: (params: {
    snapshot: RepositoryAnalysisSnapshot;
    options: WorkspaceImportOptions;
    draft: WorkspaceImportDraft;
  }) => Promise<string>;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

function summarizeSnapshot(s: RepositoryAnalysisSnapshot): RepositoryConnectionSummary {
  return {
    id: s.connectionId,
    ownerId: s.ownerId,
    fullName: s.repository.fullName,
    owner: s.repository.owner,
    name: s.repository.name,
    canonicalUrl: s.repository.canonicalUrl,
    description: s.repository.description,
    defaultBranch: s.repository.defaultBranch,
    selectedBranch: s.branch,
    latestCommitSha: s.commitSha,
    latestSnapshotId: s.id,
    latestScanStatus: s.scanStatus,
    latestScannedAt: s.scannedAt,
    primaryLanguage: s.repository.primaryLanguage,
    indexedFileCount: s.coverage.indexedFileCount,
    parsedFileCount: s.coverage.parsedFileCount,
    resolvedLocalDependencies: s.coverage.resolvedLocalDependencies,
    externalDependencies: s.coverage.externalDependencies,
    unresolvedImports: s.coverage.unresolvedImports,
    circularDependenciesCount: s.coverage.circularDependenciesCount,
    linkedWorkspaceIds: s.linkedWorkspaceIds,
    storageKind: s.storageKind,
  };
}

export function RepositoryIntelligenceView({
  isAuthenticated,
  ownerId,
  isDemoSurface,
  existingWorkspaces,
  onImportToWorkspace,
  onNotify,
}: RepositoryIntelligenceViewProps) {
  const useFirestore = !isDemoSurface && isAuthenticated && Boolean(ownerId);

  const [connections, setConnections] = useState<RepositoryConnectionSummary[]>([]);
  const [demoSnapshots, setDemoSnapshots] = useState<RepositoryAnalysisSnapshot[]>([]);
  const [activeSnapshot, setActiveSnapshot] = useState<RepositoryAnalysisSnapshot | null>(null);
  const [historyList, setHistoryList] = useState<
    Array<{
      id: string;
      branch: string;
      commitSha: string;
      scanStatus: 'completed' | 'completed_partial';
      scannedAt: string;
      durationMs: number;
      parsedFileCount: number;
      resolvedLocalDependencies: number;
      unresolvedImports: number;
    }>
  >([]);

  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('overview');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [workspaceImportOpen, setWorkspaceImportOpen] = useState(false);

  const [activeJob, setActiveJob] = useState<ScanProgressType | null>(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [retryingSave, setRetryingSave] = useState(false);

  const [evidenceSearch, setEvidenceSearch] = useState('');
  const [selectedEvidence, setSelectedEvidence] = useState<RepositoryEvidenceItem | null>(null);
  const [callGraphFocusSymbolId, setCallGraphFocusSymbolId] = useState<string | null>(null);

  useEffect(() => {
    setCallGraphFocusSymbolId(null);
  }, [activeSnapshot?.id]);

  // Load saved repositories (owner-scoped Firestore for authenticated users, session sandbox for Demo)
  const loadLibrary = useCallback(async () => {
    setLoadingLibrary(true);
    try {
      if (useFirestore && ownerId) {
        const list = await repositoryIntelligenceStore.listConnections(ownerId);
        setConnections(list);
        if (list.length > 0 && !activeSnapshot) {
          const latest = list[0];
          const loaded = await repositoryIntelligenceStore.loadSnapshot(
            latest.id,
            latest.latestSnapshotId
          );
          if (loaded) {
            setActiveSnapshot(loaded);
            setSelectedEvidence(loaded.evidence[0] ?? null);
            const hist = await repositoryIntelligenceStore.listSnapshotsForConnection(latest.id);
            setHistoryList(hist);
          }
        }
      } else {
        const local = loadDemoSandboxSnapshots();
        setDemoSnapshots(local);
        const byConn = new Map<string, RepositoryConnectionSummary>();
        for (const s of local) {
          if (!byConn.has(s.connectionId)) {
            byConn.set(s.connectionId, summarizeSnapshot(s));
          }
        }
        setConnections(Array.from(byConn.values()));
        if (local.length > 0 && !activeSnapshot) {
          setActiveSnapshot(local[0]);
          setSelectedEvidence(local[0].evidence[0] ?? null);
        }
      }
    } catch (err) {
      onNotify(
        'error',
        'Unable to load saved repositories',
        err instanceof Error ? err.message.slice(0, 140) : 'Check Firestore connection.'
      );
    } finally {
      setLoadingLibrary(false);
    }
  }, [useFirestore, ownerId, activeSnapshot, onNotify]);

  useEffect(() => {
    void loadLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useFirestore, ownerId]);

  // Cleanup scan polling timer on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const persistCompletedSnapshot = useCallback(
    async (rawSnapshot: RepositoryAnalysisSnapshot) => {
      if (useFirestore && ownerId) {
        try {
          const saved = await repositoryIntelligenceStore.saveSnapshot(rawSnapshot, ownerId);
          const storedSnapshot: RepositoryAnalysisSnapshot = {
            ...rawSnapshot,
            id: saved.snapshotId,
            connectionId: saved.connectionId,
            ownerId,
            storageKind: 'firestore',
          };
          setPersistenceError(null);
          setActiveSnapshot(storedSnapshot);
          setSelectedEvidence(storedSnapshot.evidence[0] ?? null);
          const list = await repositoryIntelligenceStore.listConnections(ownerId);
          setConnections(list);
          const hist = await repositoryIntelligenceStore.listSnapshotsForConnection(saved.connectionId);
          setHistoryList(hist);
          onNotify(
            'success',
            'Repository scan saved to Cloud Firestore',
            `${storedSnapshot.repository.fullName}@${storedSnapshot.commitSha.slice(0, 7)} (${storedSnapshot.coverage.parsedFileCount} JS/TS files parsed).`
          );
          return;
        } catch (err) {
          const message =
            err instanceof Error ? err.message.slice(0, 220) : 'Unable to save repository analysis to Cloud Firestore.';
          const canonicalId = buildCanonicalConnectionId(ownerId, rawSnapshot.repository.fullName);
          const unsavedSnapshot: RepositoryAnalysisSnapshot = {
            ...rawSnapshot,
            connectionId: canonicalId,
            ownerId,
            storageKind: 'unsaved_memory',
          };
          setPersistenceError(message);
          setActiveSnapshot(unsavedSnapshot);
          setSelectedEvidence(unsavedSnapshot.evidence[0] ?? null);
          onNotify(
            'error',
            'Repository analysis not saved to Cloud Firestore',
            `${message} You can still inspect this scan, import it to a workspace, or retry saving.`
          );
          return;
        }
      }

      // Demo session sandbox persistence (only used in unauthenticated Demo mode)
      setPersistenceError(null);
      const sandboxSnap: RepositoryAnalysisSnapshot = {
        ...rawSnapshot,
        storageKind: 'session_sandbox',
      };
      setActiveSnapshot(sandboxSnap);
      setSelectedEvidence(sandboxSnap.evidence[0] ?? null);
      setDemoSnapshots((prev) => {
        const next = [sandboxSnap, ...prev.filter((s) => s.id !== sandboxSnap.id)].slice(0, 6);
        saveDemoSandboxSnapshots(next);
        const byConn = new Map<string, RepositoryConnectionSummary>();
        for (const s of next) {
          if (!byConn.has(s.connectionId)) byConn.set(s.connectionId, summarizeSnapshot(s));
        }
        setConnections(Array.from(byConn.values()));
        return next;
      });
      onNotify(
        'success',
        'Repository scan completed',
        `${sandboxSnap.repository.fullName}@${sandboxSnap.commitSha.slice(0, 7)} stored in Demo Session Sandbox.`
      );
    },
    [useFirestore, ownerId, onNotify]
  );

  const handleRetryFirestoreSave = useCallback(async () => {
    if (!useFirestore || !ownerId || !activeSnapshot || activeSnapshot.storageKind === 'firestore') {
      return;
    }
    setRetryingSave(true);
    try {
      await persistCompletedSnapshot(activeSnapshot);
    } finally {
      setRetryingSave(false);
    }
  }, [activeSnapshot, ownerId, persistCompletedSnapshot, useFirestore]);

  const pollScanJob = useCallback(
    (jobId: string) => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }

      const tick = async () => {
        try {
          const res = await apiClient.getRepositoryScan(jobId);
          setActiveJob(res.job);

          const stage = res.job.stage;
          if (stage === 'completed' || stage === 'completed_partial') {
            if (res.snapshot) {
              await persistCompletedSnapshot(res.snapshot);
            }
            return;
          }
          if (stage === 'failed') {
            onNotify('error', 'Repository scan failed', res.job.error ?? 'Unknown scan error.');
            return;
          }
          if (stage === 'cancelled') {
            onNotify('info', 'Repository scan cancelled', res.job.repositoryFullName);
            return;
          }

          pollTimerRef.current = window.setTimeout(() => void tick(), 800);
        } catch (err) {
          onNotify(
            'error',
            'Lost scan status connection',
            err instanceof Error ? err.message : 'Unable to poll scan job.'
          );
        }
      };

      void tick();
    },
    [onNotify, persistCompletedSnapshot]
  );

  const handleStartScan = async (params: {
    repositoryUrl: string;
    branch: string;
    limits?: Partial<RepositoryScanLimits>;
  }) => {
    const res = await apiClient.startRepositoryScan(params);
    setActiveJob(res.job);
    setCancellingJob(false);
    setDetailTab('overview');
    pollScanJob(res.job.jobId);
  };

  const handleCancelScan = async () => {
    if (!activeJob) return;
    setCancellingJob(true);
    try {
      const res = await apiClient.cancelRepositoryScan(activeJob.jobId);
      setActiveJob(res.job);
    } catch (err) {
      onNotify('error', 'Cancel request failed', err instanceof Error ? err.message : String(err));
    } finally {
      setCancellingJob(false);
    }
  };

  const handleSelectConnection = async (conn: RepositoryConnectionSummary) => {
    setLoadingSnapshot(true);
    try {
      if (useFirestore) {
        const loaded = await repositoryIntelligenceStore.loadSnapshot(
          conn.id,
          conn.latestSnapshotId
        );
        if (loaded) {
          setActiveSnapshot(loaded);
          setSelectedEvidence(loaded.evidence[0] ?? null);
          const hist = await repositoryIntelligenceStore.listSnapshotsForConnection(conn.id);
          setHistoryList(hist);
        }
      } else {
        const found = demoSnapshots.find((s) => s.connectionId === conn.id) ?? null;
        if (found) {
          setActiveSnapshot(found);
          setSelectedEvidence(found.evidence[0] ?? null);
        }
      }
    } catch (err) {
      onNotify(
        'error',
        'Unable to load repository snapshot',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      setLoadingSnapshot(false);
    }
  };

  const handleLoadHistoricalSnapshot = async (snapshotId: string) => {
    if (!activeSnapshot) return;
    setLoadingSnapshot(true);
    try {
      if (useFirestore) {
        const loaded = await repositoryIntelligenceStore.loadSnapshot(
          activeSnapshot.connectionId,
          snapshotId
        );
        if (loaded) {
          setActiveSnapshot(loaded);
          setSelectedEvidence(loaded.evidence[0] ?? null);
          setDetailTab('overview');
        }
      } else {
        const found = demoSnapshots.find((s) => s.id === snapshotId);
        if (found) {
          setActiveSnapshot(found);
          setSelectedEvidence(found.evidence[0] ?? null);
          setDetailTab('overview');
        }
      }
    } finally {
      setLoadingSnapshot(false);
    }
  };

  const handleConfirmWorkspaceImport = async (params: {
    options: WorkspaceImportOptions;
    draft: WorkspaceImportDraft;
  }) => {
    if (!activeSnapshot) return;
    const workspaceId = await onImportToWorkspace({
      snapshot: activeSnapshot,
      options: params.options,
      draft: params.draft,
    });

    const nextLinkedIds = Array.from(new Set([...activeSnapshot.linkedWorkspaceIds, workspaceId]));

    if (useFirestore && ownerId) {
      if (
        activeSnapshot.storageKind === 'firestore' &&
        isCanonicalConnectionId(activeSnapshot.connectionId, ownerId)
      ) {
        try {
          const linkRes = await repositoryIntelligenceStore.linkWorkspace(
            activeSnapshot.connectionId,
            workspaceId,
            ownerId,
            activeSnapshot.repository.fullName
          );
          if (!linkRes.linked) {
            onNotify(
              'info',
              'Workspace saved; repository link pending',
              'Workspace graph was saved to Cloud Firestore, but the repository connection record was not found to link.'
            );
          }
        } catch (err) {
          onNotify(
            'error',
            'Workspace saved; repository link update failed',
            err instanceof Error
              ? err.message.slice(0, 160)
              : 'Your workspace is saved, but repository connection history could not be linked.'
          );
        }
      } else if (activeSnapshot.storageKind === 'unsaved_memory') {
        try {
          const saved = await repositoryIntelligenceStore.saveSnapshot(
            { ...activeSnapshot, linkedWorkspaceIds: nextLinkedIds },
            ownerId
          );
          setPersistenceError(null);
          setActiveSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  id: saved.snapshotId,
                  connectionId: saved.connectionId,
                  ownerId,
                  storageKind: 'firestore',
                  linkedWorkspaceIds: nextLinkedIds,
                }
              : prev
          );
          const list = await repositoryIntelligenceStore.listConnections(ownerId);
          setConnections(list);
          return;
        } catch (err) {
          const message =
            err instanceof Error ? err.message.slice(0, 160) : 'Repository history could not be saved.';
          setPersistenceError(message);
          onNotify(
            'error',
            'Workspace saved; repository history unsaved',
            `Workspace graph was saved to Cloud Firestore, but repository connection persistence failed: ${message}`
          );
        }
      }
    }

    setActiveSnapshot((prev) =>
      prev
        ? {
            ...prev,
            linkedWorkspaceIds: nextLinkedIds,
          }
        : prev
    );
  };

  const filteredEvidence = useMemo(() => {
    if (!activeSnapshot) return [];
    const q = evidenceSearch.trim().toLowerCase();
    if (!q) return activeSnapshot.evidence.slice(0, 120);
    return activeSnapshot.evidence
      .filter(
        (ev) =>
          ev.sourceFilePath.toLowerCase().includes(q) ||
          ev.specifier.toLowerCase().includes(q) ||
          (ev.resolvedTarget ?? '').toLowerCase().includes(q)
      )
      .slice(0, 120);
  }, [activeSnapshot, evidenceSearch]);

  const effectiveHistory = useMemo(() => {
    if (useFirestore) return historyList;
    if (!activeSnapshot) return [];
    return demoSnapshots
      .filter((s) => s.connectionId === activeSnapshot.connectionId)
      .map((s) => ({
        id: s.id,
        branch: s.branch,
        commitSha: s.commitSha,
        scanStatus: s.scanStatus,
        scannedAt: s.scannedAt,
        durationMs: s.durationMs,
        parsedFileCount: s.coverage.parsedFileCount,
        resolvedLocalDependencies: s.coverage.resolvedLocalDependencies,
        unresolvedImports: s.coverage.unresolvedImports,
      }));
  }, [useFirestore, historyList, activeSnapshot, demoSnapshots]);

  return (
    <div className="min-w-0 space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--domino-text)]">
              Repository Intelligence
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--domino-text-muted)]">
              <Database className="h-3 w-3 text-[var(--domino-cyan)]" />
              {useFirestore ? 'Cloud Firestore (Owner-Scoped)' : 'Demo Session Sandbox'}
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-xs text-[var(--domino-text-muted)]">
            Connect public GitHub repositories for deterministic, commit-pinned static JS/TS dependency analysis with line-level evidence — zero repository code execution and zero AI tokens consumed during scanning.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setImportModalOpen(true)}
          className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
        >
          <Plus className="h-4 w-4" />
          <span>Import GitHub Repository</span>
        </button>
      </div>

      {/* Live Scan Progress Card */}
      {activeJob && (
        <RepositoryScanProgress
          job={activeJob}
          onCancel={() => void handleCancelScan()}
          onDismiss={() => setActiveJob(null)}
          cancelling={cancellingJob}
        />
      )}

      {/* Main Split: Repository Library + Active Snapshot Workstation */}
      <div className="grid min-w-0 gap-5 lg:grid-cols-[270px_minmax(0,1fr)]">
        {/* Repository Library Sidebar */}
        <aside className="glass-card min-w-0 space-y-3 rounded-2xl p-4 lg:self-start">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
              Connected Repositories
            </h2>
            <span className="font-mono text-[11px] text-[var(--domino-text-subtle)]">
              {connections.length}
            </span>
          </div>

          {loadingLibrary ? (
            <div className="flex items-center gap-2 py-8 text-xs text-[var(--domino-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading repository library…</span>
            </div>
          ) : connections.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--domino-border-strong)] p-4 text-center">
              <FolderGit2 className="mx-auto h-6 w-6 text-[var(--domino-text-subtle)]" />
              <p className="mt-2 text-xs font-semibold text-[var(--domino-text)]">
                No repositories scanned yet
              </p>
              <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                Import a public GitHub URL to build a commit-pinned dependency graph.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {connections.map((conn) => {
                const isSelected = activeSnapshot?.connectionId === conn.id;
                return (
                  <button
                    key={conn.id}
                    type="button"
                    onClick={() => void handleSelectConnection(conn)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? 'border-[var(--domino-accent)] bg-[var(--domino-accent-soft)]'
                        : 'border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] hover:border-[var(--domino-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs font-bold text-[var(--domino-text)]">
                        {conn.fullName}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                          conn.latestScanStatus === 'completed_partial'
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        }`}
                      >
                        {conn.latestScanStatus === 'completed_partial' ? 'Partial' : 'Complete'}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                      <span>{conn.selectedBranch}</span>
                      <span>·</span>
                      <span>{conn.latestCommitSha.slice(0, 7)}</span>
                      <span>·</span>
                      <span>{conn.parsedFileCount} parsed</span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--domino-text-muted)]">
                      <span>{conn.resolvedLocalDependencies} local deps</span>
                      {conn.unresolvedImports > 0 && (
                        <span className="text-amber-600 dark:text-amber-400">
                          {conn.unresolvedImports} unresolved
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Detail Workstation */}
        <section className="min-w-0 space-y-4">
          {loadingSnapshot ? (
            <div className="glass-card flex min-h-[340px] items-center justify-center rounded-2xl p-8">
              <div className="flex items-center gap-2.5 text-xs text-[var(--domino-text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--domino-accent)]" />
                <span>Reconstructing chunked repository snapshot…</span>
              </div>
            </div>
          ) : !activeSnapshot ? (
            <div className="glass-card flex min-h-[380px] flex-col items-center justify-center rounded-2xl p-8 text-center">
              <FolderGit2 className="h-10 w-10 text-[var(--domino-accent)]" />
              <h2 className="mt-3 font-display text-lg font-bold text-[var(--domino-text)]">
                Inspect a Public GitHub Codebase
              </h2>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--domino-text-muted)]">
                DOMINO parses JavaScript and TypeScript ASTs deterministically, maps internal and external module dependencies with commit-pinned line evidence, detects circular cycles, and lets you review before importing into Graph Studio.
              </p>
              <button
                type="button"
                onClick={() => setImportModalOpen(true)}
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2.5 text-xs font-semibold text-white transition hover:opacity-95"
              >
                <Plus className="h-4 w-4" />
                <span>Connect Public Repository</span>
              </button>
            </div>
          ) : (
            <>
              {useFirestore && activeSnapshot.storageKind === 'unsaved_memory' && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0">
                      <p className="font-semibold">
                        Repository analysis held in memory only — Cloud Firestore sync did not complete
                      </p>
                      <p className="mt-0.5 text-[11px] opacity-90 break-words">
                        {persistenceError ??
                          'Imported workspaces are saved independently, while this repository snapshot has not been persisted to Cloud Firestore yet.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={retryingSave}
                    onClick={() => void handleRetryFirestoreSave()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                  >
                    {retryingSave ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{retryingSave ? 'Retrying…' : 'Retry Cloud Save'}</span>
                  </button>
                </div>
              )}

              {/* Selected Repository Summary Header */}
              <div className="glass-panel-strong min-w-0 rounded-2xl p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate font-display text-lg font-bold text-[var(--domino-text)]">
                        {activeSnapshot.repository.fullName}
                      </h2>
                      <a
                        href={activeSnapshot.repository.canonicalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] px-2 py-0.5 text-[11px] text-[var(--domino-text-muted)] hover:text-[var(--domino-accent)]"
                      >
                        <span>GitHub</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                          activeSnapshot.scanStatus === 'completed_partial'
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        }`}
                      >
                        {activeSnapshot.scanStatus === 'completed_partial'
                          ? 'Completed (Partial Coverage)'
                          : 'Completed'}
                      </span>
                    </div>
                    {activeSnapshot.repository.description && (
                      <p className="mt-1 text-xs text-[var(--domino-text-muted)]">
                        {activeSnapshot.repository.description}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--domino-text-subtle)]">
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="h-3 w-3 text-[var(--domino-accent)]" />
                        {activeSnapshot.branch}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <GitCommit className="h-3 w-3 text-[var(--domino-cyan)]" />
                        {activeSnapshot.commitSha.slice(0, 10)}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {(activeSnapshot.durationMs / 1000).toFixed(2)}s
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void handleStartScan({
                          repositoryUrl: activeSnapshot.repository.canonicalUrl,
                          branch: activeSnapshot.branch,
                          limits: activeSnapshot.limits,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3 py-2 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Re-Scan</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setWorkspaceImportOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--domino-accent)] px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-95"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                      <span>Review &amp; Import to Workspace</span>
                    </button>
                  </div>
                </div>

                {/* Tab Strip */}
                <div className="mt-4 flex flex-wrap gap-1.5 border-t border-[var(--domino-border)] pt-3">
                  {(
                    [
                      { id: 'overview', label: 'Overview', Icon: Cpu },
                      {
                        id: 'files',
                        label: `Files (${activeSnapshot.coverage.indexedFileCount})`,
                        Icon: FileCode2,
                      },
                      {
                        id: 'dependencies',
                        label: `Dependencies (${activeSnapshot.coverage.resolvedLocalDependencies + activeSnapshot.coverage.externalDependencies})`,
                        Icon: Layers,
                      },
                      {
                        id: 'symbols',
                        label: activeSnapshot.symbolAnalysis
                          ? `Symbols (${activeSnapshot.symbolAnalysis.symbols.length})`
                          : 'Symbols (Re-Scan)',
                        Icon: Code2,
                      },
                      {
                        id: 'call_graph',
                        label: activeSnapshot.symbolAnalysis
                          ? `Call Graph (${activeSnapshot.symbolAnalysis.edges.filter((e) => e.category !== 'structural').length})`
                          : 'Call Graph',
                        Icon: Network,
                      },
                      {
                        id: 'evidence',
                        label: `Evidence (${activeSnapshot.evidence.length})`,
                        Icon: ShieldCheck,
                      },
                      {
                        id: 'history',
                        label: `Scan History (${effectiveHistory.length})`,
                        Icon: History,
                      },
                    ] as const
                  ).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setDetailTab(id)}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                        detailTab === id
                          ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                          : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* TAB 1: OVERVIEW */}
              {detailTab === 'overview' && (
                <div className="min-w-0 space-y-4">
                  {/* Coverage Metric Grid */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {[
                      {
                        label: 'Indexed Files',
                        value: activeSnapshot.coverage.indexedFileCount,
                        note: `${activeSnapshot.coverage.skippedFileCount} skipped`,
                      },
                      {
                        label: 'Parsed JS/TS AST',
                        value: activeSnapshot.coverage.parsedFileCount,
                        note: `of ${activeSnapshot.coverage.eligibleSourceFileCount} eligible`,
                      },
                      {
                        label: 'Resolved Local Deps',
                        value: activeSnapshot.coverage.resolvedLocalDependencies,
                        note: `${activeSnapshot.coverage.externalDependencies} external pkgs`,
                      },
                      {
                        label: 'Unresolved / Cycles',
                        value: `${activeSnapshot.coverage.unresolvedImports + activeSnapshot.coverage.ambiguousImports + activeSnapshot.coverage.unsupportedDynamicImports} / ${activeSnapshot.coverage.circularDependenciesCount}`,
                        note: 'Honest static gaps',
                      },
                    ].map((card) => (
                      <div key={card.label} className="glass-card rounded-2xl p-4">
                        <div className="text-[11px] font-medium text-[var(--domino-text-subtle)]">
                          {card.label}
                        </div>
                        <div className="mt-1 font-mono text-xl font-bold text-[var(--domino-text)]">
                          {card.value}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--domino-text-muted)]">
                          {card.note}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Phase 02.2 Symbol Intelligence Summary or Legacy Phase 02.1 Compatibility Notice */}
                  {activeSnapshot.symbolAnalysis ? (
                    <div className="glass-card min-w-0 rounded-2xl p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                            <Code2 className="h-3.5 w-3.5 text-[var(--domino-accent)]" />
                            Deep Static Symbol &amp; Call Graph Intelligence
                          </h3>
                          <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                            Lexical-scope symbol index, cross-file export resolution, call graph edges, and Tarjan recursion analysis from the same deterministic AST pass.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailTab('symbols')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                          >
                            <Code2 className="h-3.5 w-3.5 text-[var(--domino-accent)]" />
                            <span>Explore Symbols</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailTab('call_graph')}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--domino-accent)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-95"
                          >
                            <Network className="h-3.5 w-3.5" />
                            <span>Open Call Graph</span>
                          </button>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
                          <div className="text-[10px] font-medium text-[var(--domino-text-subtle)]">
                            Indexed Symbols
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold text-[var(--domino-text)]">
                            {activeSnapshot.symbolAnalysis.coverage.totalSymbols}
                          </div>
                          <div className="text-[10px] text-[var(--domino-text-muted)]">
                            {activeSnapshot.symbolAnalysis.coverage.exportedSymbolsCount} exported
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
                          <div className="text-[10px] font-medium text-[var(--domino-text-subtle)]">
                            Resolved Calls
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold text-emerald-600 dark:text-emerald-300">
                            {activeSnapshot.symbolAnalysis.coverage.resolvedCallSitesCount}
                          </div>
                          <div className="text-[10px] text-[var(--domino-text-muted)]">
                            {activeSnapshot.symbolAnalysis.coverage.resolvedReferencesCount} symbol refs
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
                          <div className="text-[10px] font-medium text-[var(--domino-text-subtle)]">
                            Unresolved / Dynamic Calls
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold text-amber-600 dark:text-amber-300">
                            {activeSnapshot.symbolAnalysis.coverage.unresolvedCallSitesCount}
                          </div>
                          <div className="text-[10px] text-[var(--domino-text-muted)]">
                            {activeSnapshot.symbolAnalysis.coverage.dynamicCallSitesCount} dynamic ·{' '}
                            {activeSnapshot.symbolAnalysis.coverage.unresolvedReferencesCount} unresolved refs
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3">
                          <div className="text-[10px] font-medium text-[var(--domino-text-subtle)]">
                            Recursion / Edges
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold text-[var(--domino-text)]">
                            {activeSnapshot.symbolAnalysis.recursiveGroups.length} /{' '}
                            {activeSnapshot.symbolAnalysis.edges.filter((e) => e.category !== 'structural').length}
                          </div>
                          <div className="text-[10px] text-[var(--domino-text-muted)]">
                            {activeSnapshot.symbolAnalysis.coverage.partial
                              ? 'Partial symbol coverage'
                              : 'Bounded coverage complete'}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
                      <div className="min-w-0">
                        <h3 className="flex items-center gap-1.5 text-xs font-bold text-[var(--domino-text)]">
                          <Code2 className="h-3.5 w-3.5 text-amber-500" />
                          Phase 02.1 Snapshot — Symbol &amp; Call Graph Data Not Included
                        </h3>
                        <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                          All file, dependency, and evidence views remain fully compatible. Re-scan this repository to generate deterministic symbol, call graph, and impact intelligence.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleStartScan({
                            repositoryUrl: activeSnapshot.repository.canonicalUrl,
                            branch: activeSnapshot.branch,
                            limits: activeSnapshot.limits,
                          })
                        }
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--domino-accent)] px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-95"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Re-Scan for Symbol Intelligence</span>
                      </button>
                    </div>
                  )}

                  {/* Detected Technologies (Distinguishing Evidence Kinds) */}
                  <div className="glass-card min-w-0 rounded-2xl p-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                      Detected Technologies &amp; Evidence Provenance
                    </h3>
                    <div className="mt-3 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                      {activeSnapshot.technologies.map((tech) => (
                        <div
                          key={tech.id}
                          className="min-w-0 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-bold text-[var(--domino-text)]">
                              {tech.name}
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                                !tech.staticallyAnalysed
                                  ? 'bg-slate-500/15 text-[var(--domino-text-muted)]'
                                  : tech.evidenceKind === 'observed_source_usage'
                                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                    : tech.evidenceKind === 'declared_dependency'
                                      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                      : 'bg-[var(--domino-cyan-soft)] text-[var(--domino-cyan)]'
                              }`}
                            >
                              {!tech.staticallyAnalysed
                                ? 'Indexed Only'
                                : tech.evidenceKind.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                            {tech.note}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Circular Dependencies & Env Var Names */}
                  <div className="grid min-w-0 gap-4 lg:grid-cols-2">
                    <div className="glass-card min-w-0 rounded-2xl p-4">
                      <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                        <RefreshCw className="h-3.5 w-3.5 text-amber-500" />
                        Circular Dependencies ({activeSnapshot.cycles.length})
                      </h3>
                      {activeSnapshot.cycles.length === 0 ? (
                        <div className="mt-3 flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-300">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <span>No circular local module dependency cycles detected among parsed files.</span>
                        </div>
                      ) : (
                        <div className="mt-3 space-y-2">
                          {activeSnapshot.cycles.slice(0, 8).map((c) => (
                            <div
                              key={c.id}
                              className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 font-mono text-[11px] text-amber-800 dark:text-amber-200"
                            >
                              {c.filePaths.join(' → ')} → {c.filePaths[0]}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="glass-card min-w-0 rounded-2xl p-4">
                      <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                        <KeyRound className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
                        Referenced Environment Variable Names ({activeSnapshot.envVarNames.length})
                      </h3>
                      <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                        Variable names only from AST references and template files (.env.example). Secret values are never fetched or stored.
                      </p>
                      {activeSnapshot.envVarNames.length === 0 ? (
                        <p className="mt-3 text-xs text-[var(--domino-text-subtle)]">
                          No process.env or import.meta.env references observed in parsed JS/TS files.
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {activeSnapshot.envVarNames.slice(0, 30).map((envName) => (
                            <span
                              key={envName}
                              className="rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--domino-text)]"
                            >
                              {envName}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Honest Analysis Boundaries & Limitations */}
                  <div className="glass-card min-w-0 rounded-2xl p-4">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                      Coverage Boundaries &amp; Limitations
                    </h3>
                    <ul className="mt-2.5 space-y-1.5 text-xs text-[var(--domino-text-muted)]">
                      {activeSnapshot.coverage.limitations.map((lim, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--domino-accent)]" />
                          <span>{lim}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* TAB 2: FILES */}
              {detailTab === 'files' && <RepositoryFileExplorer snapshot={activeSnapshot} />}

              {/* TAB 3: DEPENDENCIES */}
              {detailTab === 'dependencies' && (
                <RepositoryDependencyGraph snapshot={activeSnapshot} />
              )}

              {/* TAB 4: SYMBOLS & FIND REFERENCES */}
              {detailTab === 'symbols' && (
                <RepositorySymbolDirectory
                  snapshot={activeSnapshot}
                  onRescanForSymbols={() =>
                    void handleStartScan({
                      repositoryUrl: activeSnapshot.repository.canonicalUrl,
                      branch: activeSnapshot.branch,
                      limits: activeSnapshot.limits,
                    })
                  }
                  onOpenInCallGraph={(symbolId) => {
                    setCallGraphFocusSymbolId(symbolId);
                    setDetailTab('call_graph');
                  }}
                />
              )}

              {/* TAB 5: CALL GRAPH */}
              {detailTab === 'call_graph' && (
                <RepositoryCallGraph
                  snapshot={activeSnapshot}
                  initialFocusSymbolId={callGraphFocusSymbolId}
                  onRescanForSymbols={() =>
                    void handleStartScan({
                      repositoryUrl: activeSnapshot.repository.canonicalUrl,
                      branch: activeSnapshot.branch,
                      limits: activeSnapshot.limits,
                    })
                  }
                />
              )}

              {/* TAB 6: EVIDENCE */}
              {detailTab === 'evidence' && (
                <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
                  <div className="glass-card min-w-0 rounded-2xl p-4">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--domino-text-subtle)]" />
                      <input
                        type="text"
                        value={evidenceSearch}
                        onChange={(e) => setEvidenceSearch(e.target.value)}
                        placeholder="Search evidence by source file, specifier, or target…"
                        className="w-full rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] py-1.5 pl-8 pr-3 text-xs text-[var(--domino-text)]"
                      />
                    </div>

                    <div className="mt-3 divide-y divide-[var(--domino-border)]">
                      {filteredEvidence.length === 0 ? (
                        <div className="py-8 text-center text-xs text-[var(--domino-text-muted)]">
                          No evidence items match your search.
                        </div>
                      ) : (
                        filteredEvidence.map((ev) => {
                          const isSelected = selectedEvidence?.id === ev.id;
                          return (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() => setSelectedEvidence(ev)}
                              className={`flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-left transition ${
                                isSelected
                                  ? 'rounded-xl bg-[var(--domino-accent-soft)]/70 px-2'
                                  : 'hover:bg-[var(--domino-surface-subtle)]/70'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-mono text-xs font-semibold text-[var(--domino-text)]">
                                  {ev.sourceFilePath}:{ev.startLine}
                                </div>
                                <div className="truncate font-mono text-[11px] text-[var(--domino-text-muted)]">
                                  {ev.relationshipType} {ev.specifier} → {ev.resolvedTarget ?? '(unresolved)'}
                                </div>
                              </div>
                              <span className="shrink-0 rounded-md bg-[var(--domino-surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--domino-text-muted)]">
                                {ev.provenance.replace(/_/g, ' ')}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  <div className="min-w-0">
                    <RepositoryEvidenceInspector evidence={selectedEvidence} />
                  </div>
                </div>
              )}

              {/* TAB 5: SCAN HISTORY */}
              {detailTab === 'history' && (
                <div className="glass-card min-w-0 rounded-2xl p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--domino-text-subtle)]">
                      Saved Commit-Pinned Snapshots
                    </h3>
                    <span className="text-[11px] text-[var(--domino-text-muted)]">
                      {useFirestore
                        ? 'Persisted in owner-scoped Cloud Firestore'
                        : 'Demo Session Sandbox (cleared when session ends)'}
                    </span>
                  </div>

                  <div className="mt-3 divide-y divide-[var(--domino-border)]">
                    {effectiveHistory.map((item) => {
                      const isCurrent = item.id === activeSnapshot.id;
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 font-mono">
                              <span className="font-bold text-[var(--domino-text)]">
                                {item.branch}@{item.commitSha.slice(0, 7)}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-sans font-semibold ${
                                  item.scanStatus === 'completed_partial'
                                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                    : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                }`}
                              >
                                {item.scanStatus === 'completed_partial' ? 'Partial' : 'Complete'}
                              </span>
                              {isCurrent && (
                                <span className="rounded bg-[var(--domino-accent-soft)] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[var(--domino-accent)]">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--domino-text-muted)]">
                              {new Date(item.scannedAt).toLocaleString()} · {(item.durationMs / 1000).toFixed(2)}s ·{' '}
                              {item.parsedFileCount} parsed · {item.resolvedLocalDependencies} local deps ·{' '}
                              {item.unresolvedImports} unresolved
                            </div>
                          </div>

                          {!isCurrent && (
                            <button
                              type="button"
                              onClick={() => void handleLoadHistoricalSnapshot(item.id)}
                              className="rounded-xl border border-[var(--domino-border)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text)] hover:border-[var(--domino-accent)]"
                            >
                              Load Snapshot
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Modals */}
      <RepositoryImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onStartScan={handleStartScan}
      />

      {activeSnapshot && (
        <RepositoryImportToWorkspaceModal
          open={workspaceImportOpen}
          snapshot={activeSnapshot}
          existingWorkspaces={existingWorkspaces}
          onClose={() => setWorkspaceImportOpen(false)}
          onConfirmImport={handleConfirmWorkspaceImport}
        />
      )}
    </div>
  );
}
