import path from 'node:path';
import type {
  CircularDependencyCycle,
  ExtractedImportRecord,
  IndexedSourceFile,
  RepositoryEdgeType,
  RepositoryEvidenceItem,
  RepositoryEvidenceProvenance,
  RepositoryGraphEdge,
  RepositoryGraphNode,
  RepositoryMetadata,
  RepositoryScanLimits,
} from '../../types/repository';
import { buildGitHubBlobPermalink } from './repositoryUrl';
import type { WorkspacePackageManifest } from './resolution/moduleResolver';

function stableNodeId(prefix: string, rawKey: string): string {
  const clean = rawKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const hash = Array.from(rawKey).reduce((acc, ch) => ((acc * 33) ^ ch.charCodeAt(0)) >>> 0, 5381).toString(36);
  const tail = clean.length > 56 ? clean.slice(-56) : clean;
  return `${prefix}_${tail}_${hash}`.slice(0, 118);
}

function stableEdgeId(sourceId: string, targetKey: string, type: RepositoryEdgeType): string {
  const raw = `${sourceId}::${type}::${targetKey}`;
  const hash = Array.from(raw).reduce((acc, ch) => ((acc * 33) ^ ch.charCodeAt(0)) >>> 0, 5381).toString(36);
  const shortSrc = sourceId.slice(0, 28);
  const shortTgt = targetKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-28);
  return `edge_${type}_${shortSrc}_${shortTgt}_${hash}`.slice(0, 120);
}

function mapImportKindToEdgeType(imp: ExtractedImportRecord): RepositoryEdgeType {
  if (imp.isTypeOnly) return 'uses_type';
  switch (imp.importKind) {
    case 'esm_reexport':
      return 're_exports';
    case 'commonjs_require':
      return 'requires';
    case 'dynamic_import':
      return 'dynamically_imports';
    case 'type_import':
    case 'type_reexport':
      return 'uses_type';
    default:
      return 'imports';
  }
}

function mapResolutionToProvenance(
  status: ExtractedImportRecord['resolutionStatus']
): RepositoryEvidenceProvenance {
  switch (status) {
    case 'resolved_local':
    case 'external_package':
    case 'node_builtin':
      return 'statically_observed';
    case 'ambiguous':
      return 'ambiguous';
    case 'unsupported_dynamic':
      return 'unsupported';
    default:
      return 'unresolved';
  }
}

function buildLimitationNote(imp: ExtractedImportRecord): string {
  if (imp.isTypeOnly) {
    return 'Type-only static reference; erased at runtime compilation and does not prove a runtime failure dependency.';
  }
  if (imp.isDynamic) {
    return imp.resolutionStatus === 'unsupported_dynamic'
      ? 'Non-literal dynamic import/require expression cannot be statically resolved.'
      : 'Dynamic or conditional import; runtime execution depends on control flow not executed statically.';
  }
  if (imp.resolutionStatus === 'unresolved') {
    return imp.resolutionNote || 'Target module could not be resolved statically within the indexed repository.';
  }
  if (imp.resolutionStatus === 'ambiguous') {
    return imp.resolutionNote || 'Multiple candidate files matched this import specifier.';
  }
  return 'Static module dependency observed via AST; static import reachability does not prove runtime service outage.';
}

/**
 * Deterministic Tarjan strongly connected components (SCC) algorithm for circular module dependencies.
 */
export function detectCircularModuleDependencies(
  nodes: RepositoryGraphNode[],
  edges: RepositoryGraphEdge[]
): CircularDependencyCycle[] {
  const fileNodeMap = new Map<string, RepositoryGraphNode>();
  for (const n of nodes) {
    if (n.kind === 'file') {
      fileNodeMap.set(n.id, n);
    }
  }

  const adj = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (
      edge.type === 'contains' ||
      edge.type === 'uses_type' ||
      edge.type === 'declares_dependency' ||
      !edge.targetId
    ) {
      continue;
    }
    if (!fileNodeMap.has(edge.sourceId) || !fileNodeMap.has(edge.targetId)) {
      continue;
    }
    const set = adj.get(edge.sourceId) ?? new Set<string>();
    set.add(edge.targetId);
    adj.set(edge.sourceId, set);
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

    const neighbors = Array.from(adj.get(v) ?? []).sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) {
        sccs.push(component);
      } else if (component.length === 1 && adj.get(v)?.has(v)) {
        // Direct self-import cycle
        sccs.push(component);
      }
    }
  };

  for (const nodeId of Array.from(fileNodeMap.keys()).sort()) {
    if (!indices.has(nodeId)) {
      strongConnect(nodeId);
    }
  }

  return sccs.slice(0, 30).map((component, idx) => {
    const sortedIds = [...component].sort((a, b) =>
      (fileNodeMap.get(a)?.path ?? a).localeCompare(fileNodeMap.get(b)?.path ?? b)
    );
    return {
      id: `cycle_${idx + 1}`,
      nodeIds: sortedIds,
      filePaths: sortedIds.map((id) => fileNodeMap.get(id)?.path ?? id),
      length: sortedIds.length,
    };
  });
}

export interface BuiltRepositoryGraph {
  nodes: RepositoryGraphNode[];
  edges: RepositoryGraphEdge[];
  evidence: RepositoryEvidenceItem[];
  cycles: CircularDependencyCycle[];
  omittedNodesCount: number;
  omittedEdgesCount: number;
  validationWarnings: string[];
}

export function validateRepositoryGraph(
  nodes: RepositoryGraphNode[],
  edges: RepositoryGraphEdge[],
  commitSha: string
): { valid: boolean; warnings: string[]; validEdges: RepositoryGraphEdge[] } {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const warnings: string[] = [];
  const validEdges: RepositoryGraphEdge[] = [];

  for (const edge of edges) {
    if (!nodeIds.has(edge.sourceId)) {
      warnings.push(`Rejected edge "${edge.id}" referencing missing source node "${edge.sourceId}".`);
      continue;
    }
    if (edge.targetId !== null && !nodeIds.has(edge.targetId)) {
      warnings.push(`Rejected edge "${edge.id}" referencing missing target node "${edge.targetId}".`);
      continue;
    }
    if (edge.commitSha !== commitSha) {
      warnings.push(`Rejected edge "${edge.id}" with mismatched commit SHA.`);
      continue;
    }
    if (!edge.evidenceFilePath || edge.evidenceStartLine < 1) {
      warnings.push(`Rejected edge "${edge.id}" missing valid source file line evidence.`);
      continue;
    }
    validEdges.push(edge);
  }

  return { valid: warnings.length === 0, warnings, validEdges };
}

/**
 * Builds the intermediate repository dependency graph before any DOMINO workspace import.
 * Direction semantics:
 * - Dependency edges (`imports`, `re_exports`, `requires`, `dynamically_imports`, `uses_type`):
 *   sourceId (importing file) -> targetId (imported file or external package).
 * - Structural edges (`contains`):
 *   parent container (repository/package/directory) -> child (package/directory/file).
 *   Containment is explicitly kept separate from dependency/propagation relationships.
 */
export function buildRepositoryGraph(params: {
  repository: RepositoryMetadata;
  commitSha: string;
  files: IndexedSourceFile[];
  imports: ExtractedImportRecord[];
  manifests: WorkspacePackageManifest[];
  limits: RepositoryScanLimits;
}): BuiltRepositoryGraph {
  const { repository, commitSha, files, imports, manifests, limits } = params;

  const nodeMap = new Map<string, RepositoryGraphNode>();
  const edgeMap = new Map<string, RepositoryGraphEdge>();
  const evidenceItems: RepositoryEvidenceItem[] = [];

  const ensureNode = (node: Omit<RepositoryGraphNode, 'inDegree' | 'outDegree'>): string => {
    if (!nodeMap.has(node.id)) {
      nodeMap.set(node.id, { ...node, inDegree: 0, outDegree: 0 });
    }
    return node.id;
  };

  // 1. Repository root node
  const repoNodeId = ensureNode({
    id: stableNodeId('repo', repository.fullName),
    kind: 'repository',
    label: repository.fullName,
    path: '/',
    exportedSymbolsCount: 0,
  });

  // 2. Package nodes (from manifests)
  const packageDirToNodeId = new Map<string, string>();
  for (const manifest of manifests) {
    const pkgNodeId = ensureNode({
      id: stableNodeId('pkg', manifest.packageJsonPath),
      kind: 'package',
      label: manifest.packageName,
      path: manifest.packageDir || '/',
      packageName: manifest.packageName,
      exportedSymbolsCount: 0,
    });
    packageDirToNodeId.set(manifest.packageDir, pkgNodeId);

    const containsId = stableEdgeId(repoNodeId, pkgNodeId, 'contains');
    edgeMap.set(containsId, {
      id: containsId,
      sourceId: repoNodeId,
      targetId: pkgNodeId,
      targetLabel: manifest.packageName,
      type: 'contains',
      commitSha,
      evidenceFilePath: manifest.packageJsonPath,
      evidenceStartLine: 1,
      evidenceEndLine: 1,
      specifier: manifest.packageJsonPath,
      resolutionStatus: 'resolved_local',
      provenance: 'statically_observed',
      isTypeOnly: false,
      isDynamic: false,
      evidenceCount: 1,
      limitations: 'Structural containment relationship only; excluded from failure propagation.',
      githubPermalink: buildGitHubBlobPermalink(
        repository.owner,
        repository.name,
        commitSha,
        manifest.packageJsonPath,
        1
      ),
    });
  }

  // 3. Determine which files belong in the graph (parsed files + local targets of resolved imports)
  const fileByPath = new Map<string, IndexedSourceFile>();
  for (const f of files) {
    fileByPath.set(f.path, f);
  }

  const relevantFilePaths = new Set<string>();
  for (const f of files) {
    if (f.parseStatus === 'parsed' || f.parseStatus === 'parsed_with_warnings') {
      relevantFilePaths.add(f.path);
    }
  }
  for (const imp of imports) {
    if (imp.resolvedTargetPath && fileByPath.has(imp.resolvedTargetPath)) {
      relevantFilePaths.add(imp.resolvedTargetPath);
    }
  }

  const findOwningPackageDir = (filePath: string): string | null => {
    let best: string | null = null;
    for (const dir of packageDirToNodeId.keys()) {
      if (!dir) {
        if (best === null) best = '';
      } else if (filePath === dir || filePath.startsWith(`${dir}/`)) {
        if (best === null || dir.length > best.length) {
          best = dir;
        }
      }
    }
    return best;
  };

  const filePathToNodeId = new Map<string, string>();
  const dirToNodeId = new Map<string, string>();

  for (const filePath of Array.from(relevantFilePaths).sort()) {
    const fileRec = fileByPath.get(filePath);
    const dirPath = path.posix.dirname(filePath) === '.' ? '' : path.posix.dirname(filePath);
    const owningPkgDir = findOwningPackageDir(filePath);
    const owningPkgId = owningPkgDir !== null ? packageDirToNodeId.get(owningPkgDir) ?? repoNodeId : repoNodeId;

    let parentNodeId = owningPkgId;
    if (dirPath) {
      const topGroup = dirPath.split('/').slice(0, 2).join('/');
      if (!dirToNodeId.has(topGroup)) {
        const dirNodeId = ensureNode({
          id: stableNodeId('dir', topGroup),
          kind: 'directory',
          label: topGroup,
          path: topGroup,
          directory: topGroup,
          exportedSymbolsCount: 0,
        });
        dirToNodeId.set(topGroup, dirNodeId);

        const cId = stableEdgeId(owningPkgId, dirNodeId, 'contains');
        edgeMap.set(cId, {
          id: cId,
          sourceId: owningPkgId,
          targetId: dirNodeId,
          targetLabel: topGroup,
          type: 'contains',
          commitSha,
          evidenceFilePath: filePath,
          evidenceStartLine: 1,
          evidenceEndLine: 1,
          specifier: topGroup,
          resolutionStatus: 'resolved_local',
          provenance: 'statically_observed',
          isTypeOnly: false,
          isDynamic: false,
          evidenceCount: 1,
          limitations: 'Structural module grouping only; excluded from failure propagation.',
          githubPermalink: buildGitHubBlobPermalink(
            repository.owner,
            repository.name,
            commitSha,
            filePath,
            1
          ),
        });
      }
      parentNodeId = dirToNodeId.get(topGroup)!;
    }

    const fileNodeId = ensureNode({
      id: stableNodeId('file', filePath),
      kind: 'file',
      label: path.posix.basename(filePath),
      path: filePath,
      language: fileRec?.language,
      directory: dirPath || '/',
      packageName: owningPkgDir !== null ? manifests.find((m) => m.packageDir === owningPkgDir)?.packageName : undefined,
      exportedSymbolsCount: fileRec?.exportedSymbols.length ?? 0,
    });
    filePathToNodeId.set(filePath, fileNodeId);

    const containFileId = stableEdgeId(parentNodeId, fileNodeId, 'contains');
    edgeMap.set(containFileId, {
      id: containFileId,
      sourceId: parentNodeId,
      targetId: fileNodeId,
      targetLabel: filePath,
      type: 'contains',
      commitSha,
      evidenceFilePath: filePath,
      evidenceStartLine: 1,
      evidenceEndLine: 1,
      specifier: filePath,
      resolutionStatus: 'resolved_local',
      provenance: 'statically_observed',
      isTypeOnly: false,
      isDynamic: false,
      evidenceCount: 1,
      limitations: 'Structural containment relationship only; excluded from failure propagation.',
      githubPermalink: buildGitHubBlobPermalink(
        repository.owner,
        repository.name,
        commitSha,
        filePath,
        1
      ),
    });
  }

  // 4. Dependency edges from AST-extracted imports (deduplicated per source/target/type, preserving all evidence!)
  const observedExternalPackages = new Set<string>();
  const externalPkgToNodeId = new Map<string, string>();

  const ensureExternalNode = (pkgName: string): string => {
    if (!externalPkgToNodeId.has(pkgName)) {
      const id = ensureNode({
        id: stableNodeId('ext', pkgName),
        kind: 'external_package',
        label: pkgName,
        path: pkgName,
        packageName: pkgName,
        exportedSymbolsCount: 0,
      });
      externalPkgToNodeId.set(pkgName, id);
    }
    return externalPkgToNodeId.get(pkgName)!;
  };

  for (const imp of imports) {
    const sourceNodeId = filePathToNodeId.get(imp.sourceFilePath);
    if (!sourceNodeId) continue;

    const edgeType = mapImportKindToEdgeType(imp);
    const provenance = mapResolutionToProvenance(imp.resolutionStatus);
    const limitations = buildLimitationNote(imp);
    const permalink = buildGitHubBlobPermalink(
      repository.owner,
      repository.name,
      commitSha,
      imp.sourceFilePath,
      imp.startLine,
      imp.endLine
    );

    let targetNodeId: string | null = null;
    let targetLabel = imp.specifier ?? imp.rawExpression ?? 'dynamic_expression';

    if (imp.resolutionStatus === 'resolved_local' && imp.resolvedTargetPath) {
      targetNodeId = filePathToNodeId.get(imp.resolvedTargetPath) ?? null;
      targetLabel = imp.resolvedTargetPath;
    } else if (
      (imp.resolutionStatus === 'external_package' || imp.resolutionStatus === 'node_builtin') &&
      imp.resolvedPackageName
    ) {
      targetNodeId = ensureExternalNode(imp.resolvedPackageName);
      targetLabel = imp.resolvedPackageName;
      observedExternalPackages.add(imp.resolvedPackageName);
    }

    const edgeKeyTarget = targetNodeId ?? `unresolved:${targetLabel}`;
    const edgeId = stableEdgeId(sourceNodeId, edgeKeyTarget, edgeType);

    const existingEdge = edgeMap.get(edgeId);
    if (existingEdge) {
      existingEdge.evidenceCount += 1;
    } else {
      edgeMap.set(edgeId, {
        id: edgeId,
        sourceId: sourceNodeId,
        targetId: targetNodeId,
        targetLabel,
        type: edgeType,
        commitSha,
        evidenceFilePath: imp.sourceFilePath,
        evidenceStartLine: imp.startLine,
        evidenceEndLine: imp.endLine,
        specifier: imp.specifier ?? imp.rawExpression ?? '',
        resolutionStatus: imp.resolutionStatus,
        provenance,
        isTypeOnly: imp.isTypeOnly,
        isDynamic: imp.isDynamic,
        evidenceCount: 1,
        limitations,
        githubPermalink: permalink,
      });
    }

    evidenceItems.push({
      id: `ev_${imp.id}`,
      repositoryFullName: repository.fullName,
      commitSha,
      edgeId,
      sourceFilePath: imp.sourceFilePath,
      startLine: imp.startLine,
      endLine: imp.endLine,
      excerpt: imp.excerpt,
      relationshipType: edgeType,
      specifier: imp.specifier ?? imp.rawExpression ?? '',
      resolvedTarget: imp.resolvedTargetPath ?? imp.resolvedPackageName ?? null,
      resolutionStatus: imp.resolutionStatus,
      provenance,
      limitations,
      githubPermalink: permalink,
    });
  }

  // 5. Declared package.json dependencies (explicitly distinguishing declared_not_observed vs observed!)
  for (const manifest of manifests) {
    const pkgNodeId = packageDirToNodeId.get(manifest.packageDir);
    if (!pkgNodeId) continue;

    for (const depName of Object.keys(manifest.dependencies).slice(0, 40)) {
      const extNodeId = ensureExternalNode(depName);
      const edgeId = stableEdgeId(pkgNodeId, extNodeId, 'declares_dependency');
      const observedInSource = observedExternalPackages.has(depName);
      const permalink = buildGitHubBlobPermalink(
        repository.owner,
        repository.name,
        commitSha,
        manifest.packageJsonPath,
        1
      );

      if (!edgeMap.has(edgeId)) {
        edgeMap.set(edgeId, {
          id: edgeId,
          sourceId: pkgNodeId,
          targetId: extNodeId,
          targetLabel: depName,
          type: 'declares_dependency',
          commitSha,
          evidenceFilePath: manifest.packageJsonPath,
          evidenceStartLine: 1,
          evidenceEndLine: 1,
          specifier: depName,
          resolutionStatus: 'external_package',
          provenance: observedInSource ? 'statically_observed' : 'declared_not_observed',
          isTypeOnly: false,
          isDynamic: false,
          evidenceCount: 1,
          limitations: observedInSource
            ? 'Declared in package.json and observed in parsed source files.'
            : 'Declared in package.json dependencies; static source import was not observed in parsed files.',
          githubPermalink: permalink,
        });
      }
    }
  }

  // 6. Compute degrees on dependency edges (excluding contains)
  const allNodes = Array.from(nodeMap.values());
  const allEdges = Array.from(edgeMap.values());

  for (const edge of allEdges) {
    if (edge.type === 'contains') continue;
    const src = nodeMap.get(edge.sourceId);
    if (src) src.outDegree += 1;
    if (edge.targetId) {
      const tgt = nodeMap.get(edge.targetId);
      if (tgt) tgt.inDegree += 1;
    }
  }

  // 7. Detect circular module dependencies on full file graph before bounded truncation
  const cycles = detectCircularModuleDependencies(allNodes, allEdges);

  // 8. Enforce persisted graph bounds cleanly (prioritize files/packages with highest connectivity)
  let boundedNodes = allNodes;
  let omittedNodesCount = 0;
  if (allNodes.length > limits.maxPersistedGraphNodes) {
    const kindWeight = (k: RepositoryGraphNode['kind']) =>
      k === 'repository' ? 0 : k === 'package' ? 1 : k === 'directory' ? 2 : k === 'file' ? 3 : 4;
    const sorted = [...allNodes].sort((a, b) => {
      const kw = kindWeight(a.kind) - kindWeight(b.kind);
      if (kw !== 0) return kw;
      const degDiff = b.inDegree + b.outDegree - (a.inDegree + a.outDegree);
      if (degDiff !== 0) return degDiff;
      return a.path.localeCompare(b.path);
    });
    boundedNodes = sorted.slice(0, limits.maxPersistedGraphNodes);
    omittedNodesCount = allNodes.length - boundedNodes.length;
  }

  const keptNodeIds = new Set(boundedNodes.map((n) => n.id));
  const eligibleEdges = allEdges.filter(
    (e) => keptNodeIds.has(e.sourceId) && (e.targetId === null || keptNodeIds.has(e.targetId))
  );

  // Prioritize dependency edges over structural contains edges if edge cap is exceeded
  const edgePriority = (t: RepositoryEdgeType) =>
    t === 'imports' || t === 're_exports' || t === 'requires'
      ? 0
      : t === 'dynamically_imports' || t === 'uses_type'
        ? 1
        : t === 'declares_dependency'
          ? 2
          : 3;

  const sortedEdges = [...eligibleEdges].sort((a, b) => {
    const ep = edgePriority(a.type) - edgePriority(b.type);
    if (ep !== 0) return ep;
    return a.id.localeCompare(b.id);
  });

  const boundedEdges = sortedEdges.slice(0, limits.maxPersistedGraphEdges);
  const omittedEdgesCount = allEdges.length - boundedEdges.length;

  const validation = validateRepositoryGraph(boundedNodes, boundedEdges, commitSha);
  const keptEdgeIds = new Set(validation.validEdges.map((e) => e.id));
  const boundedEvidence = evidenceItems
    .filter((ev) => keptEdgeIds.has(ev.edgeId))
    .slice(0, 600);

  return {
    nodes: boundedNodes,
    edges: validation.validEdges,
    evidence: boundedEvidence,
    cycles,
    omittedNodesCount,
    omittedEdgesCount,
    validationWarnings: validation.warnings,
  };
}
