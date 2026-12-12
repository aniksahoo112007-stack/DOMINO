import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  Code2,
  ExternalLink,
  FolderTree,
  GitBranch,
  Network,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import type {
  RepositoryAnalysisSnapshot,
  SymbolKind,
  SymbolRecord,
} from '../../types/repository';
import { RepositorySymbolImpactPanel } from './RepositorySymbolImpactPanel';

interface RepositorySymbolDirectoryProps {
  snapshot: RepositoryAnalysisSnapshot;
  onRescanForSymbols: () => void;
  onOpenInCallGraph: (symbolId: string) => void;
}

type SymbolCategoryFilter =
  | 'all'
  | 'callable'
  | 'classes'
  | 'variables'
  | 'types';

type InspectorTab = 'references' | 'calls' | 'unresolved';

const SYMBOLS_PAGE_SIZE = 40;
const REFS_PAGE_SIZE = 20;

function matchesCategory(kind: SymbolKind, cat: SymbolCategoryFilter): boolean {
  if (cat === 'all') return true;
  if (cat === 'callable') {
    return (
      kind === 'function' ||
      kind === 'arrow_function' ||
      kind === 'function_expression' ||
      kind === 'method' ||
      kind === 'static_method' ||
      kind === 'object_method' ||
      kind === 'constructor'
    );
  }
  if (cat === 'classes') {
    return (
      kind === 'class' ||
      kind === 'constructor' ||
      kind === 'method' ||
      kind === 'static_method'
    );
  }
  if (cat === 'variables') {
    return kind === 'variable' || kind === 'constant' || kind === 'object_method';
  }
  if (cat === 'types') {
    return kind === 'interface' || kind === 'type_alias' || kind === 'enum' || kind === 'namespace';
  }
  return true;
}

function getModuleGroup(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  if (parts.length === 2) return parts[0];
  return `${parts[0]}/${parts[1]}`;
}

export function RepositorySymbolDirectory({
  snapshot,
  onRescanForSymbols,
  onOpenInCallGraph,
}: RepositorySymbolDirectoryProps) {
  const symbolAnalysis = snapshot.symbolAnalysis;

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<SymbolCategoryFilter>('all');
  const [exportedOnly, setExportedOnly] = useState(false);
  const [selectedModuleGroup, setSelectedModuleGroup] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const [selectedSymbolId, setSelectedSymbolId] = useState<string | null>(
    symbolAnalysis?.symbols[0]?.id ?? null
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('references');
  const [refDirection, setRefDirection] = useState<'incoming' | 'outgoing'>('incoming');
  const [refsPage, setRefsPage] = useState(0);
  const [impactOpen, setImpactOpen] = useState(false);

  // Build Hierarchical Architecture tree: Repository -> Module Group -> File -> Symbol count
  const hierarchy = useMemo(() => {
    if (!symbolAnalysis) return { groups: [] as Array<{ group: string; files: Array<{ path: string; count: number }>; count: number }> };
    const byGroup = new Map<string, Map<string, number>>();
    for (const sym of symbolAnalysis.symbols) {
      const grp = getModuleGroup(sym.filePath);
      const fileMap = byGroup.get(grp) ?? new Map<string, number>();
      fileMap.set(sym.filePath, (fileMap.get(sym.filePath) ?? 0) + 1);
      byGroup.set(grp, fileMap);
    }
    const groups = Array.from(byGroup.entries())
      .map(([group, fileMap]) => {
        const files = Array.from(fileMap.entries())
          .map(([path, count]) => ({ path, count }))
          .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
        const count = files.reduce((acc, f) => acc + f.count, 0);
        return { group, files, count };
      })
      .sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
    return { groups };
  }, [symbolAnalysis]);

  const filteredSymbols = useMemo(() => {
    if (!symbolAnalysis) return [];
    const q = search.trim().toLowerCase();
    return symbolAnalysis.symbols
      .filter((sym) => {
        if (selectedModuleGroup && getModuleGroup(sym.filePath) !== selectedModuleGroup) {
          return false;
        }
        if (selectedFilePath && sym.filePath !== selectedFilePath) {
          return false;
        }
        if (exportedOnly && !sym.isExported) return false;
        if (!matchesCategory(sym.kind, categoryFilter)) return false;
        if (!q) return true;
        return (
          sym.name.toLowerCase().includes(q) ||
          sym.qualifiedName.toLowerCase().includes(q) ||
          sym.filePath.toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          b.incomingCallsCount +
          b.incomingReferencesCount -
          (a.incomingCallsCount + a.incomingReferencesCount) ||
          Number(b.isExported) - Number(a.isExported) ||
          a.qualifiedName.localeCompare(b.qualifiedName)
      );
  }, [symbolAnalysis, search, selectedModuleGroup, selectedFilePath, exportedOnly, categoryFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredSymbols.length / SYMBOLS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageSymbols = useMemo(
    () =>
      filteredSymbols.slice(
        safePage * SYMBOLS_PAGE_SIZE,
        safePage * SYMBOLS_PAGE_SIZE + SYMBOLS_PAGE_SIZE
      ),
    [filteredSymbols, safePage]
  );

  const selectedSymbol: SymbolRecord | null = useMemo(() => {
    if (!symbolAnalysis) return null;
    if (selectedSymbolId) {
      const exact = symbolAnalysis.symbols.find((s) => s.id === selectedSymbolId);
      if (exact) return exact;
    }
    return filteredSymbols[0] ?? symbolAnalysis.symbols[0] ?? null;
  }, [symbolAnalysis, selectedSymbolId, filteredSymbols]);

  const symbolById = useMemo(
    () => new Map((symbolAnalysis?.symbols ?? []).map((s) => [s.id, s])),
    [symbolAnalysis]
  );

  // References for selected symbol ("Find References" with pagination)
  const symbolReferences = useMemo(() => {
    if (!symbolAnalysis || !selectedSymbol) return [];
    if (refDirection === 'incoming') {
      const refMatches = symbolAnalysis.references
        .filter((r) => r.targetSymbolId === selectedSymbol.id)
        .map((r) => ({
          id: r.id,
          filePath: r.sourceFilePath,
          line: r.startLine,
          actorName: r.sourceSymbolId
            ? symbolById.get(r.sourceSymbolId)?.qualifiedName ?? '(module scope)'
            : '(module scope)',
          relationship: r.relationshipType,
          status: r.resolutionStatus,
          excerpt: r.excerpt,
          permalink: r.githubPermalink,
        }));
      const callMatches = symbolAnalysis.callSites
        .filter((c) => c.calleeSymbolId === selectedSymbol.id)
        .map((c) => ({
          id: c.id,
          filePath: c.sourceFilePath,
          line: c.startLine,
          actorName: c.callerSymbolId
            ? symbolById.get(c.callerSymbolId)?.qualifiedName ?? '(module scope)'
            : '(module scope)',
          relationship: c.isConstructor ? 'constructs' : 'calls',
          status: c.resolutionStatus,
          excerpt: c.excerpt,
          permalink: c.githubPermalink,
        }));
      return [...callMatches, ...refMatches];
    }

    const outRefs = symbolAnalysis.references
      .filter((r) => r.sourceSymbolId === selectedSymbol.id)
      .map((r) => ({
        id: r.id,
        filePath: r.targetFilePath ?? r.sourceFilePath,
        line: r.startLine,
        actorName: r.targetName,
        relationship: r.relationshipType,
        status: r.resolutionStatus,
        excerpt: r.excerpt,
        permalink: r.githubPermalink,
      }));
    const outCalls = symbolAnalysis.callSites
      .filter((c) => c.callerSymbolId === selectedSymbol.id)
      .map((c) => ({
        id: c.id,
        filePath: c.targetFilePath ?? c.sourceFilePath,
        line: c.startLine,
        actorName: c.calleeName,
        relationship: c.isConstructor ? 'constructs' : 'calls',
        status: c.resolutionStatus,
        excerpt: c.excerpt,
        permalink: c.githubPermalink,
      }));
    return [...outCalls, ...outRefs];
  }, [symbolAnalysis, selectedSymbol, refDirection, symbolById]);

  const refTotalPages = Math.max(1, Math.ceil(symbolReferences.length / REFS_PAGE_SIZE));
  const safeRefsPage = Math.min(refsPage, refTotalPages - 1);
  const pagedRefs = symbolReferences.slice(
    safeRefsPage * REFS_PAGE_SIZE,
    safeRefsPage * REFS_PAGE_SIZE + REFS_PAGE_SIZE
  );

  // Direct callers & callees for selected symbol
  const { directCallers, directCallees } = useMemo(() => {
    if (!symbolAnalysis || !selectedSymbol) {
      return { directCallers: [], directCallees: [] };
    }
    const callers = symbolAnalysis.callSites.filter((c) => c.calleeSymbolId === selectedSymbol.id);
    const callees = symbolAnalysis.callSites.filter((c) => c.callerSymbolId === selectedSymbol.id);
    return { directCallers: callers, directCallees: callees };
  }, [symbolAnalysis, selectedSymbol]);

  // Unresolved & dynamic calls across repository (or filtered file)
  const unresolvedItems = useMemo(() => {
    if (!symbolAnalysis) return [];
    const badCalls = symbolAnalysis.callSites
      .filter(
        (c) =>
          c.resolutionStatus !== 'resolved_local' &&
          c.resolutionStatus !== 'resolved_cross_file' &&
          c.resolutionStatus !== 'external_package' &&
          c.resolutionStatus !== 'node_builtin'
      )
      .filter((c) => !selectedFilePath || c.sourceFilePath === selectedFilePath)
      .map((c) => ({
        id: c.id,
        filePath: c.sourceFilePath,
        line: c.startLine,
        label: c.calleeExpression,
        status: c.resolutionStatus,
        note: c.resolutionNote ?? 'Dynamic or unresolved call receiver.',
        permalink: c.githubPermalink,
      }));
    const badRefs = symbolAnalysis.references
      .filter(
        (r) =>
          r.resolutionStatus === 'unresolved_module' ||
          r.resolutionStatus === 'unresolved_symbol' ||
          r.resolutionStatus === 'ambiguous_export'
      )
      .filter((r) => !selectedFilePath || r.sourceFilePath === selectedFilePath)
      .map((r) => ({
        id: r.id,
        filePath: r.sourceFilePath,
        line: r.startLine,
        label: r.targetName,
        status: r.resolutionStatus,
        note: r.resolutionNote ?? 'Unresolved cross-file symbol.',
        permalink: r.githubPermalink,
      }));
    return [...badRefs, ...badCalls].slice(0, 60);
  }, [symbolAnalysis, selectedFilePath]);

  // Backward-compatible empty state for pre-Phase 02.2 snapshots
  if (!symbolAnalysis) {
    return (
      <div
        data-testid="legacy-symbol-notice"
        className="glass-card flex min-h-[300px] flex-col items-center justify-center rounded-2xl p-8 text-center"
      >
        <Code2 className="h-9 w-9 text-[var(--domino-accent)]" />
        <h3 className="mt-3 font-display text-base font-bold text-[var(--domino-text)]">
          Symbol Intelligence Not Present in This Snapshot
        </h3>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--domino-text-muted)]">
          This snapshot was captured with Phase 02.1 file-level dependency analysis and remains fully readable. Run a fresh scan to build the symbol index, lexical cross-file resolution, call graph, and symbol impact analysis without overwriting prior history.
        </p>
        <button
          type="button"
          onClick={onRescanForSymbols}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Re-Scan for Symbol Intelligence</span>
        </button>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Coverage Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="glass-card rounded-2xl p-3.5">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Extracted Symbols</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {symbolAnalysis.coverage.totalSymbols}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {symbolAnalysis.coverage.exportedSymbolsCount} exported
          </div>
        </div>
        <div className="glass-card rounded-2xl p-3.5">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Resolved Call Sites</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {symbolAnalysis.coverage.resolvedCallSitesCount}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            of {symbolAnalysis.coverage.totalCallSites} observed
          </div>
        </div>
        <div className="glass-card rounded-2xl p-3.5">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Resolved References</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {symbolAnalysis.coverage.resolvedReferencesCount}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {symbolAnalysis.coverage.symbolGraphEdgesCount} graph edges
          </div>
        </div>
        <div className="glass-card rounded-2xl p-3.5">
          <div className="text-[11px] text-[var(--domino-text-subtle)]">Unresolved / Recursive</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--domino-text)]">
            {symbolAnalysis.coverage.unresolvedCallSitesCount} / {symbolAnalysis.coverage.recursiveGroupsCount}
          </div>
          <div className="text-[11px] text-[var(--domino-text-muted)] tabular-nums">
            {symbolAnalysis.coverage.dynamicCallSitesCount} dynamic · {symbolAnalysis.coverage.durationMs}ms
          </div>
        </div>
      </div>

      {/* Hierarchical Breadcrumb Bar */}
      <nav
        aria-label="Architecture hierarchy breadcrumbs"
        className="glass-card flex flex-wrap items-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs"
      >
        <FolderTree className="h-3.5 w-3.5 shrink-0 text-[var(--domino-accent)]" />
        <button
          type="button"
          onClick={() => {
            setSelectedModuleGroup(null);
            setSelectedFilePath(null);
            setPage(0);
          }}
          className={`font-mono transition hover:text-[var(--domino-accent)] ${
            !selectedModuleGroup && !selectedFilePath
              ? 'font-semibold text-[var(--domino-text)]'
              : 'text-[var(--domino-text-muted)]'
          }`}
        >
          {snapshot.repository.name}
        </button>
        {selectedModuleGroup && (
          <>
            <ChevronRight className="h-3 w-3 text-[var(--domino-text-subtle)]" />
            <button
              type="button"
              onClick={() => {
                setSelectedFilePath(null);
                setPage(0);
              }}
              className={`font-mono transition hover:text-[var(--domino-accent)] ${
                !selectedFilePath
                  ? 'font-semibold text-[var(--domino-text)]'
                  : 'text-[var(--domino-text-muted)]'
              }`}
            >
              {selectedModuleGroup}
            </button>
          </>
        )}
        {selectedFilePath && (
          <>
            <ChevronRight className="h-3 w-3 text-[var(--domino-text-subtle)]" />
            <span className="truncate font-mono font-semibold text-[var(--domino-text)]">
              {selectedFilePath}
            </span>
          </>
        )}
        {selectedSymbol && (
          <>
            <ChevronRight className="h-3 w-3 text-[var(--domino-text-subtle)]" />
            <span className="truncate font-mono text-[var(--domino-accent)]">
              {selectedSymbol.qualifiedName}
            </span>
          </>
        )}
      </nav>

      {/* Active Symbol Impact Explorer */}
      {impactOpen && selectedSymbol && (
        <RepositorySymbolImpactPanel
          symbolAnalysis={symbolAnalysis}
          targetSymbolId={selectedSymbol.id}
          onSelectSymbol={(sid) => {
            setSelectedSymbolId(sid);
            setRefsPage(0);
          }}
          onOpenInCallGraph={onOpenInCallGraph}
          onClose={() => setImpactOpen(false)}
        />
      )}

      {/* Three-Zone Layout: Hierarchy Tree | Symbol Directory | Symbol Inspector */}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_380px]">
        {/* Left: Hierarchical Architecture Explorer */}
        <aside className="glass-card min-w-0 rounded-2xl p-3.5">
          <div className="flex items-center justify-between gap-2 pb-2">
            <h3 className="text-xs font-semibold text-[var(--domino-text)]">
              Module Hierarchy
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-[var(--domino-text-subtle)]">
              {hierarchy.groups.length}
            </span>
          </div>
          <div className="domino-scroll max-h-[460px] space-y-1 overflow-y-auto pr-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setSelectedModuleGroup(null);
                setSelectedFilePath(null);
                setPage(0);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${
                !selectedModuleGroup && !selectedFilePath
                  ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
                  : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
              }`}
            >
              <span className="truncate">All Modules</span>
              <span className="font-mono text-[10px] tabular-nums">
                {symbolAnalysis.symbols.length}
              </span>
            </button>

            {hierarchy.groups.map((grp) => {
              const groupExpanded = selectedModuleGroup === grp.group;
              return (
                <div key={grp.group} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedModuleGroup(groupExpanded ? null : grp.group);
                      setSelectedFilePath(null);
                      setPage(0);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                      groupExpanded && !selectedFilePath
                        ? 'bg-[var(--domino-accent-soft)] font-semibold text-[var(--domino-accent)]'
                        : 'text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]'
                    }`}
                  >
                    <span className="truncate font-mono text-[11px]">{grp.group}</span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--domino-text-subtle)]">
                      {grp.count}
                    </span>
                  </button>

                  {groupExpanded && (
                    <div className="ml-2.5 space-y-0.5 border-l border-[var(--domino-border)] pl-2">
                      {grp.files.map((f) => {
                        const fileName = f.path.split('/').pop() ?? f.path;
                        const activeFile = selectedFilePath === f.path;
                        return (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => {
                              setSelectedFilePath(activeFile ? null : f.path);
                              setPage(0);
                            }}
                            title={f.path}
                            className={`flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left transition ${
                              activeFile
                                ? 'bg-[var(--domino-accent)] text-white'
                                : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)] hover:text-[var(--domino-text)]'
                            }`}
                          >
                            <span className="truncate font-mono text-[10px]">{fileName}</span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-80">
                              {f.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* Center: Searchable Paginated Symbol Directory */}
        <div className="glass-card min-w-0 space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--domino-text-subtle)]" />
              <input
                type="text"
                aria-label="Search symbols"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder="Search symbol name, class, or file…"
                className="w-full rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] py-1.5 pl-8 pr-3 text-xs text-[var(--domino-text)]"
              />
            </div>

            <select
              aria-label="Filter symbols by kind"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as SymbolCategoryFilter);
                setPage(0);
              }}
              className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--domino-text)]"
            >
              <option value="all">All kinds</option>
              <option value="callable">Functions &amp; Methods</option>
              <option value="classes">Classes &amp; Members</option>
              <option value="variables">Variables &amp; Constants</option>
              <option value="types">Interfaces, Types &amp; Enums</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-[var(--domino-text-muted)]">
              <input
                type="checkbox"
                checked={exportedOnly}
                onChange={(e) => {
                  setExportedOnly(e.target.checked);
                  setPage(0);
                }}
                className="accent-[var(--domino-accent)]"
              />
              <span>Exported only</span>
            </label>
          </div>

          <div className="flex items-center justify-between text-[11px] text-[var(--domino-text-subtle)] tabular-nums">
            <span>
              Showing {pageSymbols.length} of {filteredSymbols.length} symbols
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded-md border border-[var(--domino-border)] px-2 py-0.5 text-[11px] disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="font-mono">
                  {safePage + 1}/{totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="rounded-md border border-[var(--domino-border)] px-2 py-0.5 text-[11px] disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>

          <div className="domino-scroll max-h-[430px] divide-y divide-[var(--domino-border)] overflow-y-auto pr-1">
            {pageSymbols.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--domino-text-muted)]">
                No extracted symbols match the current search and filter criteria.
              </div>
            ) : (
              pageSymbols.map((sym) => {
                const isSelected = selectedSymbol?.id === sym.id;
                return (
                  <button
                    key={sym.id}
                    type="button"
                    onClick={() => {
                      setSelectedSymbolId(sym.id);
                      setRefsPage(0);
                    }}
                    className={`flex w-full items-center justify-between gap-3 px-2.5 py-2.5 text-left transition ${
                      isSelected
                        ? 'rounded-xl bg-[var(--domino-accent-soft)]'
                        : 'hover:bg-[var(--domino-surface-subtle)]/80'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-[var(--domino-text)]">
                          {sym.qualifiedName}
                        </span>
                        {sym.recursiveGroupId && (
                          <span className="shrink-0 font-mono text-[10px] font-medium text-amber-600 dark:text-amber-300">
                            recursive
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--domino-text-muted)]">
                        <span className="font-mono">{sym.kind.replace(/_/g, ' ')}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate font-mono">
                          {sym.filePath}:{sym.startLine}
                        </span>
                        {sym.isExported && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-600 dark:text-emerald-300">exported</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right font-mono text-[10px] tabular-nums text-[var(--domino-text-subtle)]">
                      <div>{sym.incomingCallsCount} in calls</div>
                      <div>{sym.incomingReferencesCount} in refs</div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Selected Symbol Inspector + Paginated Find References */}
        <div className="glass-inspector min-w-0 space-y-3 rounded-2xl p-4 lg:col-span-2 xl:col-span-1">
          {!selectedSymbol ? (
            <div className="py-10 text-center text-xs text-[var(--domino-text-muted)]">
              Select a symbol to inspect its declaration, callers, callees, and references.
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-mono text-sm font-bold text-[var(--domino-text)]">
                      {selectedSymbol.qualifiedName}
                    </h3>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--domino-text-muted)]">
                      <span className="font-mono">{selectedSymbol.kind.replace(/_/g, ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedSymbol.scopeKind} scope</span>
                      {selectedSymbol.isAsync && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>async</span>
                        </>
                      )}
                      {selectedSymbol.isExported && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-600 dark:text-emerald-300">
                            exported ({selectedSymbol.exportNames.join(', ') || selectedSymbol.name})
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  {selectedSymbol.githubPermalink.startsWith('https://github.com/') && (
                    <a
                      href={selectedSymbol.githubPermalink}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`View ${selectedSymbol.qualifiedName} on GitHub`}
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[var(--domino-accent)] hover:underline"
                    >
                      <span>Source</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                <div className="mt-2 truncate font-mono text-[11px] text-[var(--domino-text-subtle)]">
                  {selectedSymbol.filePath}:{selectedSymbol.startLine}–{selectedSymbol.endLine}
                </div>

                {selectedSymbol.declarationExcerpt && (
                  <pre className="domino-scroll mt-2 overflow-x-auto rounded-xl border border-[var(--domino-border)] bg-[var(--domino-bg-elevated)] p-2.5 font-mono text-[11px] text-[var(--domino-text)]">
                    <code>{selectedSymbol.declarationExcerpt}</code>
                  </pre>
                )}

                {/* Primary Symbol Actions */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setImpactOpen(true)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-95"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Analyse Impact</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenInCallGraph(selectedSymbol.id)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                  >
                    <Network className="h-3.5 w-3.5 text-[var(--domino-cyan)]" />
                    <span>Open in Call Graph</span>
                  </button>
                </div>

                {/* Incoming / Outgoing Counters */}
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs tabular-nums">
                  <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-3 py-2">
                    <div className="text-[10px] text-[var(--domino-text-subtle)]">Incoming</div>
                    <div className="font-mono text-xs font-semibold text-[var(--domino-text)]">
                      {selectedSymbol.incomingCallsCount} calls · {selectedSymbol.incomingReferencesCount} refs
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] px-3 py-2">
                    <div className="text-[10px] text-[var(--domino-text-subtle)]">Outgoing</div>
                    <div className="font-mono text-xs font-semibold text-[var(--domino-text)]">
                      {selectedSymbol.outgoingCallsCount} calls · {selectedSymbol.outgoingReferencesCount} refs
                    </div>
                  </div>
                </div>
              </div>

              {/* Inspector Sub-Tabs */}
              <div className="flex items-center gap-1 border-b border-[var(--domino-border)] pb-2">
                {(
                  [
                    { id: 'references', label: 'Find References' },
                    {
                      id: 'calls',
                      label: `Calls (${directCallers.length + directCallees.length})`,
                    },
                    { id: 'unresolved', label: `Unresolved (${unresolvedItems.length})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setInspectorTab(t.id);
                      setRefsPage(0);
                    }}
                    className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      inspectorTab === t.id
                        ? 'bg-[var(--domino-accent)] text-white'
                        : 'text-[var(--domino-text-muted)] hover:bg-[var(--domino-surface-subtle)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* Sub-Tab 1: Paginated Find References */}
              {inspectorTab === 'references' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="inline-flex rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] p-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRefDirection('incoming');
                          setRefsPage(0);
                        }}
                        className={`rounded-md px-2 py-0.5 font-medium ${
                          refDirection === 'incoming'
                            ? 'bg-[var(--domino-accent)] text-white'
                            : 'text-[var(--domino-text-muted)]'
                        }`}
                      >
                        Incoming
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRefDirection('outgoing');
                          setRefsPage(0);
                        }}
                        className={`rounded-md px-2 py-0.5 font-medium ${
                          refDirection === 'outgoing'
                            ? 'bg-[var(--domino-accent)] text-white'
                            : 'text-[var(--domino-text-muted)]'
                        }`}
                      >
                        Outgoing
                      </button>
                    </div>
                    <span className="font-mono tabular-nums text-[var(--domino-text-subtle)]">
                      {symbolReferences.length} total
                    </span>
                  </div>

                  {pagedRefs.length === 0 ? (
                    <p className="py-5 text-center text-xs text-[var(--domino-text-muted)]">
                      No {refDirection} references recorded for this symbol.
                    </p>
                  ) : (
                    <div className="domino-scroll max-h-64 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1 text-xs">
                      {pagedRefs.map((ref) => (
                        <div key={ref.id} className="space-y-1 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[11px] font-semibold text-[var(--domino-text)]">
                              {ref.actorName}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--domino-accent)]">
                              {ref.relationship}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                            <span className="truncate">
                              {ref.filePath}:{ref.line} · {ref.status.replace(/_/g, ' ')}
                            </span>
                            {ref.permalink.startsWith('https://github.com/') && (
                              <a
                                href={ref.permalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${ref.filePath} line ${ref.line} on GitHub`}
                                className="shrink-0 text-[var(--domino-accent)] hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                          {ref.excerpt && (
                            <div className="truncate rounded-md bg-[var(--domino-surface-subtle)] px-2 py-1 font-mono text-[10px] text-[var(--domino-text-muted)]">
                              {ref.excerpt}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {refTotalPages > 1 && (
                    <div className="flex items-center justify-end gap-2 pt-1 text-[11px] tabular-nums">
                      <button
                        type="button"
                        disabled={safeRefsPage === 0}
                        onClick={() => setRefsPage((p) => Math.max(0, p - 1))}
                        className="rounded border border-[var(--domino-border)] px-2 py-0.5 disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <span className="font-mono text-[var(--domino-text-subtle)]">
                        {safeRefsPage + 1}/{refTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeRefsPage >= refTotalPages - 1}
                        onClick={() => setRefsPage((p) => Math.min(refTotalPages - 1, p + 1))}
                        className="rounded border border-[var(--domino-border)] px-2 py-0.5 disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Sub-Tab 2: Direct Callers & Callees */}
              {inspectorTab === 'calls' && (
                <div className="domino-scroll max-h-72 space-y-3 overflow-y-auto pr-1 text-xs">
                  <div>
                    <h4 className="flex items-center gap-1 text-[11px] font-semibold text-[var(--domino-text)]">
                      <ArrowDownLeft className="h-3 w-3 text-[var(--domino-accent)]" />
                      <span>Direct Callers ({directCallers.length})</span>
                    </h4>
                    {directCallers.length === 0 ? (
                      <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                        No direct callers resolved.
                      </p>
                    ) : (
                      <div className="mt-1.5 divide-y divide-[var(--domino-border)]">
                        {directCallers.slice(0, 20).map((c) => {
                          const caller = c.callerSymbolId ? symbolById.get(c.callerSymbolId) : null;
                          return (
                            <div key={c.id} className="py-1.5">
                              <div className="flex items-center justify-between gap-2">
                                {caller ? (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedSymbolId(caller.id)}
                                    className="truncate font-mono text-[11px] font-semibold text-[var(--domino-text)] hover:text-[var(--domino-accent)]"
                                  >
                                    {caller.qualifiedName}
                                  </button>
                                ) : (
                                  <span className="font-mono text-[11px] text-[var(--domino-text-muted)]">
                                    (module scope)
                                  </span>
                                )}
                                <span className="shrink-0 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                                  L{c.startLine}
                                  {c.isAwaited ? ' · await' : ''}
                                  {c.isConditional ? ' · cond' : ''}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[10px] text-[var(--domino-text-subtle)]">
                                {c.sourceFilePath} · {c.callKind.replace(/_/g, ' ')}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <h4 className="flex items-center gap-1 text-[11px] font-semibold text-[var(--domino-text)]">
                      <ArrowUpRight className="h-3 w-3 text-emerald-500" />
                      <span>Direct Callees ({directCallees.length})</span>
                    </h4>
                    {directCallees.length === 0 ? (
                      <p className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                        No outgoing calls recorded.
                      </p>
                    ) : (
                      <div className="mt-1.5 divide-y divide-[var(--domino-border)]">
                        {directCallees.slice(0, 20).map((c) => {
                          const callee = c.calleeSymbolId ? symbolById.get(c.calleeSymbolId) : null;
                          return (
                            <div key={c.id} className="py-1.5">
                              <div className="flex items-center justify-between gap-2">
                                {callee ? (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedSymbolId(callee.id)}
                                    className="truncate font-mono text-[11px] font-semibold text-[var(--domino-text)] hover:text-[var(--domino-accent)]"
                                  >
                                    {callee.qualifiedName}
                                  </button>
                                ) : (
                                  <span className="truncate font-mono text-[11px] text-amber-600 dark:text-amber-300">
                                    {c.calleeExpression} (unresolved)
                                  </span>
                                )}
                                <span className="shrink-0 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                                  L{c.startLine}
                                  {c.isAwaited ? ' · await' : ''}
                                  {c.isConditional ? ' · cond' : ''}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[10px] text-[var(--domino-text-subtle)]">
                                {c.resolutionStatus.replace(/_/g, ' ')} · {c.callKind.replace(/_/g, ' ')}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-Tab 3: Unresolved & Dynamic Sites */}
              {inspectorTab === 'unresolved' && (
                <div className="domino-scroll max-h-72 divide-y divide-[var(--domino-border)] overflow-y-auto pr-1 text-xs">
                  {unresolvedItems.length === 0 ? (
                    <p className="py-5 text-center text-xs text-[var(--domino-text-muted)]">
                      No unresolved symbols or dynamic call sites recorded in this scope.
                    </p>
                  ) : (
                    unresolvedItems.map((item) => (
                      <div key={item.id} className="space-y-0.5 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                            {item.label}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                            {item.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--domino-text-subtle)]">
                          <span className="truncate">
                            {item.filePath}:{item.line}
                          </span>
                          {item.permalink.startsWith('https://github.com/') && (
                            <a
                              href={item.permalink}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`View unresolved site ${item.filePath} line ${item.line} on GitHub`}
                              className="shrink-0 text-[var(--domino-accent)] hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <p className="text-[10px] text-[var(--domino-text-muted)]">{item.note}</p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Honest Symbol Analysis Limitations Disclosure */}
      {symbolAnalysis.coverage.limitations.length > 0 && (
        <div className="glass-card rounded-2xl p-4">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--domino-text)]">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            <span>Static Symbol Analysis Scope &amp; Limitations</span>
          </h4>
          <ul className="mt-2 space-y-1 text-xs text-[var(--domino-text-muted)]">
            {symbolAnalysis.coverage.limitations.map((lim, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <GitBranch className="mt-0.5 h-3 w-3 shrink-0 text-[var(--domino-text-subtle)]" />
                <span>{lim}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
