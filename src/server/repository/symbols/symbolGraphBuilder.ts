import type {
  CallSiteRecord,
  SymbolAnalysisCoverage,
  SymbolAnalysisLimits,
  SymbolAnalysisPayload,
  SymbolEdgeSiteEvidence,
  SymbolGraphEdge,
  SymbolKind,
  SymbolRecord,
  SymbolRecursiveGroup,
  SymbolReferenceRecord,
  SymbolRelationshipCategory,
  SymbolRelationshipType,
  SymbolResolutionStatus,
} from '../../../types/repository';
import type { FileSymbolExtractionResult } from './scopeAndSymbolExtractor';
import type { ResolvedSymbolAnalysisData } from './symbolResolver';

const MAX_SITES_PER_EDGE = 12;

/**
 * Tarjan's Strongly Connected Components (SCC) algorithm over the resolved call graph
 * (`calls` and `constructs` edges) to identify self-recursion and mutual recursion groups.
 */
export function detectCallGraphRecursiveGroups(
  symbols: SymbolRecord[],
  edges: SymbolGraphEdge[]
): SymbolRecursiveGroup[] {
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  const adj = new Map<string, Set<string>>();
  const selfLoops = new Set<string>();

  for (const e of edges) {
    if (e.relationshipType !== 'calls' && e.relationshipType !== 'constructs') continue;
    if (!symbolById.has(e.sourceId) || !symbolById.has(e.targetId)) continue;
    if (e.sourceId === e.targetId) {
      selfLoops.add(e.sourceId);
      continue;
    }
    const set = adj.get(e.sourceId) ?? new Set<string>();
    set.add(e.targetId);
    adj.set(e.sourceId, set);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) {
        sccs.push(comp);
      } else if (comp.length === 1 && selfLoops.has(comp[0])) {
        sccs.push(comp);
      }
    }
  };

  for (const node of new Set([...adj.keys(), ...selfLoops])) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return sccs
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))
    .slice(0, 40)
    .map((comp, idx) => {
      const orderedIds = [...comp].sort();
      const syms = orderedIds
        .map((id) => symbolById.get(id))
        .filter((s): s is SymbolRecord => Boolean(s));
      return {
        id: `rec_${idx + 1}`,
        kind: orderedIds.length === 1 ? 'self_recursion' : 'mutual_recursion',
        symbolIds: orderedIds,
        qualifiedNames: syms.map((s) => s.qualifiedName),
        filePaths: Array.from(new Set(syms.map((s) => s.filePath))),
      };
    });
}

/**
 * Constructs deduplicated symbol graph edges (retaining multiple supporting sites),
 * computes symbol call/reference degrees, detects recursive groups, and assembles
 * honest coverage and boundary disclosures.
 */
export function buildSymbolAnalysisPayload(params: {
  extractions: FileSymbolExtractionResult[];
  resolved: ResolvedSymbolAnalysisData;
  limits: SymbolAnalysisLimits;
  durationMs: number;
}): SymbolAnalysisPayload {
  const { extractions, resolved, limits, durationMs } = params;
  const { symbols, references, callSites } = resolved;

  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  const edgesByKey = new Map<string, SymbolGraphEdge>();
  const limitHitReasons = [...resolved.limitHitReasons];

  let omittedSymbolsCount = extractions.reduce((acc, ex) => acc + ex.omittedSymbolsCount, 0);
  if (omittedSymbolsCount > 0) {
    limitHitReasons.push(
      `${omittedSymbolsCount} symbol(s) omitted by per-file symbol limit (${limits.maxSymbolsPerFile}).`
    );
  }

  const upsertEdge = (spec: {
    sourceId: string;
    targetId: string;
    relationshipType: SymbolRelationshipType;
    category: SymbolRelationshipCategory;
    isTypeOnly: boolean;
    resolutionStatus: SymbolResolutionStatus;
    site: SymbolEdgeSiteEvidence;
  }) => {
    const key = `${spec.sourceId}::${spec.relationshipType}::${spec.targetId}`;
    const existing = edgesByKey.get(key);
    if (existing) {
      existing.siteCount += 1;
      if (existing.sites.length < MAX_SITES_PER_EDGE) {
        const dup = existing.sites.some(
          (s) => s.filePath === spec.site.filePath && s.startLine === spec.site.startLine && s.startColumn === spec.site.startColumn
        );
        if (!dup) {
          existing.sites.push(spec.site);
        }
      }
      if (!spec.isTypeOnly) existing.isTypeOnly = false;
      return;
    }

    edgesByKey.set(key, {
      id: `sedge_${edgesByKey.size + 1}`,
      sourceId: spec.sourceId,
      targetId: spec.targetId,
      relationshipType: spec.relationshipType,
      category: spec.category,
      isTypeOnly: spec.isTypeOnly,
      resolutionStatus: spec.resolutionStatus,
      siteCount: 1,
      sites: [spec.site],
    });
  };

  // 1. Structural containment edges (`contains` between parent class/object/function and child symbols)
  for (const sym of symbols) {
    if (sym.parentSymbolId && symbolById.has(sym.parentSymbolId)) {
      upsertEdge({
        sourceId: sym.parentSymbolId,
        targetId: sym.id,
        relationshipType: 'contains',
        category: 'structural',
        isTypeOnly: sym.isTypeOnly,
        resolutionStatus: 'resolved_local',
        site: {
          filePath: sym.filePath,
          startLine: sym.startLine,
          endLine: sym.endLine,
          startColumn: sym.startColumn,
          excerpt: sym.declarationExcerpt,
          githubPermalink: sym.githubPermalink,
        },
      });
    }
  }

  // 2. Call & constructor edges (`calls`, `constructs`)
  for (const call of callSites) {
    if (!call.callerSymbolId || !call.calleeSymbolId) continue;
    if (!symbolById.has(call.callerSymbolId) || !symbolById.has(call.calleeSymbolId)) continue;

    const relType: SymbolRelationshipType = call.isConstructor ? 'constructs' : 'calls';
    upsertEdge({
      sourceId: call.callerSymbolId,
      targetId: call.calleeSymbolId,
      relationshipType: relType,
      category: 'call',
      isTypeOnly: false,
      resolutionStatus: call.resolutionStatus,
      site: {
        filePath: call.sourceFilePath,
        startLine: call.startLine,
        endLine: call.endLine,
        startColumn: call.startColumn,
        excerpt: call.excerpt,
        githubPermalink: call.githubPermalink,
        isAwaited: call.isAwaited,
        isConditional: call.isConditional,
        isOptional: call.isOptional,
        callKind: call.callKind,
      },
    });
  }

  // 3. Symbol references, class heritage (`extends`, `implements`), and type usages (`uses_type`)
  for (const ref of references) {
    if (!ref.sourceSymbolId || !ref.targetSymbolId) continue;
    if (!symbolById.has(ref.sourceSymbolId) || !symbolById.has(ref.targetSymbolId)) continue;
    if (ref.sourceSymbolId === ref.targetSymbolId) continue;

    upsertEdge({
      sourceId: ref.sourceSymbolId,
      targetId: ref.targetSymbolId,
      relationshipType: ref.relationshipType,
      category: ref.category,
      isTypeOnly: ref.isTypeOnly,
      resolutionStatus: ref.resolutionStatus,
      site: {
        filePath: ref.sourceFilePath,
        startLine: ref.startLine,
        endLine: ref.endLine,
        startColumn: ref.startColumn,
        excerpt: ref.excerpt,
        githubPermalink: ref.githubPermalink,
      },
    });
  }

  // Compute call & reference degrees on symbols BEFORE edge truncation
  for (const sym of symbols) {
    sym.incomingCallsCount = 0;
    sym.outgoingCallsCount = 0;
    sym.incomingReferencesCount = 0;
    sym.outgoingReferencesCount = 0;
    sym.recursiveGroupId = null;
  }

  for (const call of callSites) {
    if (call.calleeSymbolId && symbolById.has(call.calleeSymbolId)) {
      symbolById.get(call.calleeSymbolId)!.incomingCallsCount += 1;
    }
    if (call.callerSymbolId && symbolById.has(call.callerSymbolId)) {
      symbolById.get(call.callerSymbolId)!.outgoingCallsCount += 1;
    }
  }

  for (const ref of references) {
    if (ref.targetSymbolId && symbolById.has(ref.targetSymbolId)) {
      symbolById.get(ref.targetSymbolId)!.incomingReferencesCount += 1;
    }
    if (ref.sourceSymbolId && symbolById.has(ref.sourceSymbolId)) {
      symbolById.get(ref.sourceSymbolId)!.outgoingReferencesCount += 1;
    }
  }

  // Enforce bounded symbol graph edge cap, prioritizing call & runtime edges over structural containment
  const allEdges = Array.from(edgesByKey.values());
  const categoryRank: Record<SymbolRelationshipCategory, number> = {
    call: 0,
    runtime_reference: 1,
    type_system: 2,
    declaration: 3,
    structural: 4,
    unresolved: 5,
  };
  allEdges.sort(
    (a, b) =>
      categoryRank[a.category] - categoryRank[b.category] ||
      b.siteCount - a.siteCount ||
      a.id.localeCompare(b.id)
  );

  const omittedEdgesCount = Math.max(0, allEdges.length - limits.maxSymbolGraphEdges);
  const boundedEdges = allEdges.slice(0, limits.maxSymbolGraphEdges);
  if (omittedEdgesCount > 0) {
    limitHitReasons.push(
      `maxSymbolGraphEdges (${limits.maxSymbolGraphEdges}) reached; ${omittedEdgesCount} lower-priority edge(s) omitted.`
    );
  }

  // Detect self-recursion and mutual recursion via Tarjan SCC
  const recursiveGroups = detectCallGraphRecursiveGroups(symbols, boundedEdges);
  for (const grp of recursiveGroups) {
    for (const sid of grp.symbolIds) {
      const sym = symbolById.get(sid);
      if (sym) sym.recursiveGroupId = grp.id;
    }
  }

  // Coverage statistics (use Map to avoid Object.prototype key collisions like 'constructor')
  const symbolsByKindMap = new Map<SymbolKind, number>();
  let exportedSymbolsCount = 0;
  for (const sym of symbols) {
    symbolsByKindMap.set(sym.kind, (symbolsByKindMap.get(sym.kind) ?? 0) + 1);
    if (sym.isExported) exportedSymbolsCount += 1;
  }
  const symbolsByKind = Object.fromEntries(symbolsByKindMap) as Partial<
    Record<SymbolKind, number>
  >;

  const resolvedReferencesCount = references.filter(
    (r) => r.resolutionStatus === 'resolved_local' || r.resolutionStatus === 'resolved_cross_file'
  ).length;
  const unresolvedReferencesCount = references.length - resolvedReferencesCount;

  const resolvedCallSitesCount = callSites.filter(
    (c) => c.resolutionStatus === 'resolved_local' || c.resolutionStatus === 'resolved_cross_file'
  ).length;
  const dynamicCallSitesCount = callSites.filter(
    (c) =>
      c.resolutionStatus === 'dynamic_or_computed' ||
      c.resolutionStatus === 'unresolved_receiver'
  ).length;
  const unresolvedCallSitesCount = callSites.length - resolvedCallSitesCount;

  const connectedNodeIds = new Set<string>();
  for (const e of boundedEdges) {
    connectedNodeIds.add(e.sourceId);
    connectedNodeIds.add(e.targetId);
  }

  const partial =
    limitHitReasons.length > 0 ||
    omittedSymbolsCount > 0 ||
    resolved.omittedReferencesCount > 0 ||
    resolved.omittedCallSitesCount > 0 ||
    omittedEdgesCount > 0;

  const limitations: string[] = [
    'Symbol resolution and call graphs are derived strictly from static JS/TS lexical AST analysis without executing code or invoking external type checkers.',
    'Dynamic dispatch, computed property calls, reflection, higher-order callbacks, and dependency injection bindings are explicitly recorded as unresolved rather than guessed.',
    'Symbol impact results show potential structural code-change exposure, not confirmed runtime service failures.',
  ];
  for (const reason of limitHitReasons) {
    limitations.push(reason);
  }

  const coverage: SymbolAnalysisCoverage = {
    partial,
    durationMs: Math.max(1, durationMs),
    analyzedFileCount: extractions.length,
    totalSymbols: symbols.length,
    symbolsByKind,
    exportedSymbolsCount,
    totalReferences: references.length,
    resolvedReferencesCount,
    unresolvedReferencesCount,
    totalCallSites: callSites.length,
    resolvedCallSitesCount,
    unresolvedCallSitesCount,
    dynamicCallSitesCount,
    unresolvedModuleCount: resolved.unresolvedModuleCount,
    unresolvedSymbolCount: resolved.unresolvedSymbolCount,
    ambiguousExportCount: resolved.ambiguousExportCount,
    symbolGraphNodesCount: Math.min(symbols.length, Math.max(connectedNodeIds.size, symbols.length)),
    symbolGraphEdgesCount: boundedEdges.length,
    recursiveGroupsCount: recursiveGroups.length,
    omittedSymbolsCount,
    omittedReferencesCount: resolved.omittedReferencesCount,
    omittedCallSitesCount: resolved.omittedCallSitesCount,
    omittedEdgesCount,
    limitHitReasons,
    limitations,
  };

  return {
    schemaVersion: 2,
    limits,
    coverage,
    symbols,
    references,
    callSites,
    edges: boundedEdges,
    recursiveGroups,
  };
}
