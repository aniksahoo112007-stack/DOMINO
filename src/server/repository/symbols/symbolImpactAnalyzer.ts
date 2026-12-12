import type {
  SymbolAnalysisPayload,
  SymbolGraphEdge,
  SymbolImpactDirection,
  SymbolImpactFilter,
  SymbolImpactNodeEntry,
  SymbolImpactResult,
  SymbolImpactUnresolvedBoundary,
  SymbolRecord,
  SymbolRelationshipType,
} from '../../../types/repository';

const MAX_PATHS_PER_NODE = 3;

export const SYMBOL_IMPACT_DISCLAIMER =
  'Potential structural code-change exposure derived deterministically from static AST symbol references and call sites — not a confirmed runtime failure or service outage.';

function moduleGroupForPath(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  if (parts.length === 2) return parts[0];
  return `${parts[0]}/${parts[1]}`;
}

function edgeMatchesFilter(edge: SymbolGraphEdge, filter: SymbolImpactFilter): boolean {
  // Structural containment (`declares`, `contains`) NEVER propagates impact
  if (edge.relationshipType === 'declares' || edge.relationshipType === 'contains') {
    return false;
  }
  if (edge.category === 'structural' || edge.category === 'unresolved') {
    return false;
  }

  switch (filter) {
    case 'calls_only':
      return edge.relationshipType === 'calls' || edge.relationshipType === 'constructs';
    case 'references':
      return (
        edge.relationshipType === 'references' ||
        edge.relationshipType === 'extends' ||
        edge.relationshipType === 'implements' ||
        edge.relationshipType === 'uses_type'
      );
    case 'runtime':
      return (
        !edge.isTypeOnly &&
        (edge.relationshipType === 'calls' ||
          edge.relationshipType === 'constructs' ||
          edge.relationshipType === 'references' ||
          edge.relationshipType === 'extends')
      );
    case 'type_only':
      return (
        edge.isTypeOnly ||
        edge.relationshipType === 'implements' ||
        edge.relationshipType === 'uses_type'
      );
    case 'all':
    default:
      return (
        edge.relationshipType === 'calls' ||
        edge.relationshipType === 'constructs' ||
        edge.relationshipType === 'references' ||
        edge.relationshipType === 'extends' ||
        edge.relationshipType === 'implements' ||
        edge.relationshipType === 'uses_type'
      );
  }
}

/**
 * Pure, deterministic Symbol Impact Explorer engine (client- and server-safe).
 * Computes direct/indirect callers, referencing symbols, affected files and module groups,
 * exported interfaces to review, recursive groups, deduplicated propagation paths, and
 * explicit unresolved boundaries — without modifying DOMINO's core simulation engine.
 */
export function analyzeSymbolImpact(params: {
  symbolAnalysis: SymbolAnalysisPayload;
  targetSymbolId: string;
  maxDepth?: number;
  filter?: SymbolImpactFilter;
  direction?: SymbolImpactDirection;
}): SymbolImpactResult | null {
  const { symbolAnalysis, targetSymbolId } = params;
  const maxDepth = Math.min(8, Math.max(1, Math.floor(params.maxDepth ?? 3)));
  const filter: SymbolImpactFilter = params.filter ?? 'all';
  const direction: SymbolImpactDirection = params.direction ?? 'incoming';

  const symbolById = new Map(symbolAnalysis.symbols.map((s) => [s.id, s]));
  const target = symbolById.get(targetSymbolId);
  if (!target) return null;

  const eligibleEdges = symbolAnalysis.edges.filter((e) => edgeMatchesFilter(e, filter));

  // Reverse adjacency: target -> edges where `edge.targetId === target` (who calls/references target)
  const incomingByTarget = new Map<string, SymbolGraphEdge[]>();
  // Forward adjacency: source -> edges where `edge.sourceId === source` (what source calls/references)
  const outgoingBySource = new Map<string, SymbolGraphEdge[]>();

  for (const e of eligibleEdges) {
    if (!symbolById.has(e.sourceId) || !symbolById.has(e.targetId)) continue;
    const inList = incomingByTarget.get(e.targetId) ?? [];
    inList.push(e);
    incomingByTarget.set(e.targetId, inList);

    const outList = outgoingBySource.get(e.sourceId) ?? [];
    outList.push(e);
    outgoingBySource.set(e.sourceId, outList);
  }

  const traverse = (mode: 'incoming' | 'outgoing'): SymbolImpactNodeEntry[] => {
    const entries = new Map<
      string,
      {
        symbol: SymbolRecord;
        minDepth: number;
        relTypes: Set<SymbolRelationshipType>;
        isCallPath: boolean;
        paths: Map<string, string[]>;
      }
    >();

    // BFS queue holds (nodeId, depth, pathOfQualifiedNames, pathOfIds, allCallsSoFar)
    interface QueueItem {
      nodeId: string;
      depth: number;
      idPath: string[];
      labelPath: string[];
      callChain: boolean;
    }

    const queue: QueueItem[] = [
      {
        nodeId: target.id,
        depth: 0,
        idPath: [target.id],
        labelPath: [target.qualifiedName],
        callChain: true,
      },
    ];
    const bestDepthSeen = new Map<string, number>([[target.id, 0]]);

    let head = 0;
    while (head < queue.length && head < 2000) {
      const cur = queue[head++];
      if (cur.depth >= maxDepth) continue;

      const edges =
        mode === 'incoming'
          ? incomingByTarget.get(cur.nodeId) ?? []
          : outgoingBySource.get(cur.nodeId) ?? [];

      for (const edge of edges) {
        const nextId = mode === 'incoming' ? edge.sourceId : edge.targetId;
        if (nextId === target.id) continue; // Self-loop or cycle back to origin; reported via recursiveGroups
        if (cur.idPath.includes(nextId)) continue; // Cycle-safe path traversal

        const nextSym = symbolById.get(nextId);
        if (!nextSym) continue;

        const nextDepth = cur.depth + 1;
        const edgeIsCall =
          edge.relationshipType === 'calls' || edge.relationshipType === 'constructs';
        const nextCallChain = cur.callChain && edgeIsCall;
        const nextLabelPath =
          mode === 'incoming'
            ? [nextSym.qualifiedName, ...cur.labelPath]
            : [...cur.labelPath, nextSym.qualifiedName];
        const pathKey = nextLabelPath.join(' -> ');

        const existing = entries.get(nextId);
        if (existing) {
          if (nextDepth < existing.minDepth) existing.minDepth = nextDepth;
          existing.relTypes.add(edge.relationshipType);
          if (nextCallChain) existing.isCallPath = true;
          if (existing.paths.size < MAX_PATHS_PER_NODE) {
            existing.paths.set(pathKey, nextLabelPath);
          }
        } else {
          const paths = new Map<string, string[]>();
          paths.set(pathKey, nextLabelPath);
          entries.set(nextId, {
            symbol: nextSym,
            minDepth: nextDepth,
            relTypes: new Set([edge.relationshipType]),
            isCallPath: nextCallChain,
            paths,
          });
        }

        const prevBest = bestDepthSeen.get(nextId);
        if (prevBest === undefined || nextDepth < prevBest) {
          bestDepthSeen.set(nextId, nextDepth);
          queue.push({
            nodeId: nextId,
            depth: nextDepth,
            idPath: [...cur.idPath, nextId],
            labelPath: nextLabelPath,
            callChain: nextCallChain,
          });
        }
      }
    }

    return Array.from(entries.values())
      .map((item) => ({
        symbolId: item.symbol.id,
        name: item.symbol.name,
        qualifiedName: item.symbol.qualifiedName,
        kind: item.symbol.kind,
        filePath: item.symbol.filePath,
        moduleGroup: moduleGroupForPath(item.symbol.filePath),
        depth: item.minDepth,
        isExported: item.symbol.isExported,
        relationshipTypes: Array.from(item.relTypes),
        isCallPath: item.isCallPath,
        paths: Array.from(item.paths.values()),
      }))
      .sort(
        (a, b) =>
          a.depth - b.depth ||
          Number(b.isCallPath) - Number(a.isCallPath) ||
          a.qualifiedName.localeCompare(b.qualifiedName)
      );
  };

  const incomingEntries =
    direction === 'incoming' || direction === 'both' ? traverse('incoming') : [];
  const outgoingEntries =
    direction === 'outgoing' || direction === 'both' ? traverse('outgoing') : [];

  const directCallers = incomingEntries.filter((e) => e.depth === 1 && e.isCallPath);
  const indirectCallers = incomingEntries.filter((e) => e.depth > 1 && e.isCallPath);
  const referencingSymbols = incomingEntries.filter((e) => !e.isCallPath);

  const impactedSymbolIds = new Set<string>([
    target.id,
    ...incomingEntries.map((e) => e.symbolId),
    ...outgoingEntries.map((e) => e.symbolId),
  ]);

  const affectedFileSet = new Set<string>([target.filePath]);
  for (const e of [...incomingEntries, ...outgoingEntries]) {
    affectedFileSet.add(e.filePath);
  }
  const affectedFiles = Array.from(affectedFileSet).sort();
  const affectedModuleGroups = Array.from(
    new Set(affectedFiles.map((fp) => moduleGroupForPath(fp)))
  ).sort();

  const exportedInterfacesToReview = incomingEntries.filter((e) => e.isExported);
  if (target.isExported) {
    exportedInterfacesToReview.unshift({
      symbolId: target.id,
      name: target.name,
      qualifiedName: target.qualifiedName,
      kind: target.kind,
      filePath: target.filePath,
      moduleGroup: moduleGroupForPath(target.filePath),
      depth: 0,
      isExported: true,
      relationshipTypes: ['exports_symbol'],
      isCallPath: false,
      paths: [[target.qualifiedName]],
    });
  }

  const recursiveGroups = symbolAnalysis.recursiveGroups.filter((grp) =>
    grp.symbolIds.some((id) => impactedSymbolIds.has(id))
  );

  // Surface unresolved/dynamic calls in the impacted files or referencing the target's name
  const unresolvedBoundaries: SymbolImpactUnresolvedBoundary[] = [];
  for (const call of symbolAnalysis.callSites) {
    if (
      call.resolutionStatus === 'resolved_local' ||
      call.resolutionStatus === 'resolved_cross_file' ||
      call.resolutionStatus === 'external_package' ||
      call.resolutionStatus === 'node_builtin'
    ) {
      continue;
    }
    const relevant =
      (call.callerSymbolId && impactedSymbolIds.has(call.callerSymbolId)) ||
      affectedFileSet.has(call.sourceFilePath) ||
      call.calleeExpression.includes(target.name);
    if (!relevant) continue;

    unresolvedBoundaries.push({
      id: call.id,
      filePath: call.sourceFilePath,
      startLine: call.startLine,
      expression: call.calleeExpression,
      resolutionStatus: call.resolutionStatus,
      note:
        call.resolutionNote ??
        'Unresolved or dynamic call site in an affected file may conceal additional runtime callers.',
      githubPermalink: call.githubPermalink,
    });
    if (unresolvedBoundaries.length >= 25) break;
  }

  return {
    targetSymbolId: target.id,
    targetName: target.name,
    targetQualifiedName: target.qualifiedName,
    targetFilePath: target.filePath,
    maxDepth,
    filter,
    direction,
    directCallers,
    indirectCallers,
    referencingSymbols,
    outgoingDependencies: outgoingEntries,
    affectedFiles,
    affectedModuleGroups,
    exportedInterfacesToReview,
    recursiveGroups,
    unresolvedBoundaries,
    disclaimer: SYMBOL_IMPACT_DISCLAIMER,
  };
}
