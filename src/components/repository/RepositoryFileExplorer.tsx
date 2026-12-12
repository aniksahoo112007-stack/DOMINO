import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  Loader2,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import type { IndexedSourceFile, RepositoryAnalysisSnapshot } from '../../types/repository';

interface RepositoryFileExplorerProps {
  snapshot: RepositoryAnalysisSnapshot;
}

const PAGE_SIZE = 35;

export function RepositoryFileExplorer({ snapshot }: RepositoryFileExplorerProps) {
  const [search, setSearch] = useState('');
  const [langFilter, setLangFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedDir, setSelectedDir] = useState<string>('all');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['']));
  const [page, setPage] = useState(0);

  const [selectedFile, setSelectedFile] = useState<IndexedSourceFile | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const languages = useMemo(() => {
    const set = new Set<string>();
    for (const f of snapshot.files) set.add(f.language);
    return Array.from(set).sort();
  }, [snapshot.files]);

  // Build top-2-level folder summary tree (bounded, never thousands of DOM nodes)
  const directoryTree = useMemo(() => {
    const counts = new Map<string, number>();
    counts.set('', snapshot.files.length);
    for (const f of snapshot.files) {
      if (!f.directory) continue;
      const parts = f.directory.split('/');
      const lvl1 = parts[0];
      counts.set(lvl1, (counts.get(lvl1) ?? 0) + 1);
      if (parts.length >= 2) {
        const lvl2 = `${parts[0]}/${parts[1]}`;
        counts.set(lvl2, (counts.get(lvl2) ?? 0) + 1);
      }
    }
    const roots = Array.from(counts.keys())
      .filter((k) => k !== '' && !k.includes('/'))
      .sort()
      .slice(0, 40);
    return { counts, roots };
  }, [snapshot.files]);

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshot.files.filter((f) => {
      if (selectedDir !== 'all') {
        if (selectedDir === '') {
          if (f.directory !== '') return false;
        } else if (f.directory !== selectedDir && !f.directory.startsWith(`${selectedDir}/`)) {
          return false;
        }
      }
      if (langFilter !== 'all' && f.language !== langFilter) return false;
      if (statusFilter !== 'all' && f.parseStatus !== statusFilter) return false;
      if (q && !f.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [snapshot.files, selectedDir, langFilter, statusFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pagedFiles = filteredFiles.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const toggleDir = (dir: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };

  const handleLoadPreview = async (file: IndexedSourceFile) => {
    setSelectedFile(file);
    setPreviewText(null);
    setPreviewError(null);

    if (file.skipReason === 'secret_or_env_file' || file.skipReason === 'private_key_or_cert') {
      setPreviewError('Blocked by DOMINO security policy: sensitive environment and credential files are never fetched.');
      return;
    }
    if (file.skipReason === 'binary_or_media') {
      setPreviewError('Binary or media asset preview is disabled.');
      return;
    }

    setPreviewLoading(true);
    try {
      const res = await apiClient.previewRepositoryFile({
        repositoryUrl: snapshot.repository.canonicalUrl,
        commitSha: snapshot.commitSha,
        filePath: file.path,
        blobSha: file.blobSha,
      });
      setPreviewText(res.content + (res.truncated ? '\n\n/* Preview truncated safely at 40,000 characters */' : ''));
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to fetch commit-pinned file preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const statusBadge = (status: IndexedSourceFile['parseStatus']) => {
    switch (status) {
      case 'parsed':
        return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300';
      case 'parsed_with_warnings':
        return 'bg-amber-500/15 text-amber-600 dark:text-amber-300';
      case 'parse_failed':
        return 'bg-rose-500/15 text-rose-600 dark:text-rose-300';
      case 'fetched_config':
        return 'bg-[var(--domino-cyan-soft)] text-[var(--domino-cyan)]';
      case 'unsupported':
        return 'bg-slate-500/15 text-[var(--domino-text-muted)]';
      default:
        return 'bg-[var(--domino-surface-subtle)] text-[var(--domino-text-subtle)]';
    }
  };

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
      {/* Collapsible Folder Tree */}
      <div className="glass-card domino-scroll max-h-[560px] min-w-0 overflow-y-auto rounded-2xl p-3">
        <div className="mb-2 flex items-center justify-between px-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--domino-text-subtle)]">
            Folders
          </span>
          <span className="font-mono text-[10px] text-[var(--domino-text-subtle)]">
            {snapshot.files.length} indexed
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setSelectedDir('all');
            setPage(0);
          }}
          className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
            selectedDir === 'all'
              ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
              : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
          }`}
        >
          <span className="truncate">All Indexed Paths</span>
          <span className="font-mono text-[10px]">{snapshot.files.length}</span>
        </button>

        <div className="mt-1 space-y-0.5">
          {directoryTree.roots.map((dir) => {
            const children = Array.from(directoryTree.counts.keys())
              .filter((k) => k.startsWith(`${dir}/`))
              .sort()
              .slice(0, 20);
            const isOpen = expandedDirs.has(dir);
            return (
              <div key={dir}>
                <div className="flex items-center gap-1">
                  {children.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => toggleDir(dir)}
                      aria-label={`Toggle ${dir}`}
                      className="rounded p-1 text-[var(--domino-text-subtle)] hover:bg-[var(--domino-surface-subtle)]"
                    >
                      {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                  ) : (
                    <span className="w-5 shrink-0" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDir(dir);
                      setPage(0);
                    }}
                    className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition ${
                      selectedDir === dir
                        ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
                        : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {isOpen ? (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--domino-accent)]" />
                      ) : (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--domino-text-subtle)]" />
                      )}
                      <span className="truncate">{dir}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px]">{directoryTree.counts.get(dir)}</span>
                  </button>
                </div>

                {isOpen && children.length > 0 && (
                  <div className="ml-6 mt-0.5 space-y-0.5 border-l border-[var(--domino-border)] pl-2">
                    {children.map((sub) => (
                      <button
                        key={sub}
                        type="button"
                        onClick={() => {
                          setSelectedDir(sub);
                          setPage(0);
                        }}
                        className={`flex w-full items-center justify-between gap-1 rounded-lg px-2 py-1 text-left text-[11px] transition ${
                          selectedDir === sub
                            ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
                            : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
                        }`}
                      >
                        <span className="truncate">{sub.split('/')[1]}</span>
                        <span className="shrink-0 font-mono text-[10px]">{directoryTree.counts.get(sub)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Bounded Paginated File Table + Safe Source Preview */}
      <div className="min-w-0 space-y-4">
        <div className="glass-card min-w-0 rounded-2xl p-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--domino-text-subtle)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder="Filter file paths…"
                className="w-full rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] py-1.5 pl-8 pr-3 text-xs text-[var(--domino-text)]"
              />
            </div>

            <select
              aria-label="Filter by language"
              value={langFilter}
              onChange={(e) => {
                setLangFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
            >
              <option value="all">All Languages</option>
              {languages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by parse status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
            >
              <option value="all">All Statuses</option>
              <option value="parsed">Parsed (AST)</option>
              <option value="parsed_with_warnings">Parsed w/ Warnings</option>
              <option value="fetched_config">Config Read</option>
              <option value="parse_failed">Parse Failed</option>
              <option value="unsupported">Unsupported Language</option>
              <option value="skipped">Skipped / Excluded</option>
            </select>
          </div>

          <div className="mt-3 divide-y divide-[var(--domino-border)]">
            {pagedFiles.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--domino-text-muted)]">
                No indexed files match the current filter criteria.
              </div>
            ) : (
              pagedFiles.map((file) => {
                const isSelected = selectedFile?.id === file.id;
                return (
                  <div
                    key={file.id}
                    className={`flex flex-wrap items-center justify-between gap-2 py-2.5 transition ${
                      isSelected ? 'bg-[var(--domino-accent-soft)]/50 px-2 rounded-xl' : ''
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--domino-text-subtle)]" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs text-[var(--domino-text)]" title={file.path}>
                          {file.path}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--domino-text-subtle)]">
                          <span>{file.language}</span>
                          <span>{(file.sizeBytes / 1024).toFixed(1)} KB</span>
                          {file.exportedSymbols.length > 0 && (
                            <span>{file.exportedSymbols.length} exports</span>
                          )}
                          {file.skipReason && (
                            <span className="text-amber-600 dark:text-amber-400">
                              skip: {file.skipReason.replace(/_/g, ' ')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${statusBadge(file.parseStatus)}`}>
                        {file.parseStatus.replace(/_/g, ' ')}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleLoadPreview(file)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--domino-text-muted)] hover:border-[var(--domino-accent)] hover:text-[var(--domino-text)]"
                      >
                        <Eye className="h-3 w-3" />
                        <span>Inspect</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Pagination Footer */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--domino-border)] pt-3 text-xs text-[var(--domino-text-muted)]">
            <span>
              Showing {filteredFiles.length === 0 ? 0 : safePage * PAGE_SIZE + 1}–
              {Math.min((safePage + 1) * PAGE_SIZE, filteredFiles.length)} of {filteredFiles.length} files
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] px-2.5 py-1 text-xs disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <span className="font-mono text-[11px]">
                {safePage + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages - 1}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] px-2.5 py-1 text-xs disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Safe Text-Only File Metadata & Source Preview */}
        {selectedFile && (
          <div className="glass-card min-w-0 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Code2 className="h-4 w-4 shrink-0 text-[var(--domino-cyan)]" />
                <span className="truncate font-mono text-xs font-semibold text-[var(--domino-text)]">
                  {selectedFile.path}
                </span>
              </div>
              <span className="font-mono text-[10px] text-[var(--domino-text-subtle)]">
                commit {snapshot.commitSha.slice(0, 7)} · blob {selectedFile.blobSha.slice(0, 7)}
              </span>
            </div>

            {selectedFile.exportedSymbols.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selectedFile.exportedSymbols.slice(0, 14).map((sym) => (
                  <span
                    key={sym}
                    className="rounded-md bg-[var(--domino-accent-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--domino-accent)]"
                  >
                    export {sym}
                  </span>
                ))}
              </div>
            )}

            {previewLoading ? (
              <div className="mt-3 flex items-center gap-2 py-6 text-xs text-[var(--domino-text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Fetching commit-pinned file content safely…</span>
              </div>
            ) : previewError ? (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{previewError}</span>
              </div>
            ) : previewText !== null ? (
              <pre className="domino-scroll mt-3 max-h-80 overflow-auto rounded-xl border border-[var(--domino-border)] bg-[var(--domino-bg-elevated)] p-3 font-mono text-[11px] leading-relaxed text-[var(--domino-text)]">
                <code>{previewText}</code>
              </pre>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
