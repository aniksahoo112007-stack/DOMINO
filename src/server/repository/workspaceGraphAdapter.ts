import type {
  AssumptionRecord,
  EntityNode,
  EvidenceRecord,
  RelationshipEdge,
  WorkspaceDocument,
} from '../../types/domino';
import type {
  RepositoryAnalysisSnapshot,
  RepositoryGraphEdge,
  RepositoryGraphNode,
  WorkspaceImportOptions,
  WorkspaceImportPreview,
} from '../../types/repository';

const MAX_WORKSPACE_ENTITIES = 220;
const MAX_WORKSPACE_RELATIONSHIPS = 450;
const MAX_WORKSPACE_EVIDENCE = 120;

export interface WorkspaceImportDraft {
  preview: WorkspaceImportPreview;
  entities: EntityNode[];
  relationships: RelationshipEdge[];
  evidence: EvidenceRecord[];
  assumptions: AssumptionRecord[];
}

function stableDominoId(prefix: string, seed: string): string {
  const clean = seed.replace(/[^a-zA-Z0-9_-]/g, '_');
  const hash = Array.from(seed).reduce((acc, ch) => ((acc * 31) ^ ch.charCodeAt(0)) >>> 0, 17).toString(36);
  const tail = clean.length > 48 ? clean.slice(-48) : clean;
  return `${prefix}_${tail}_${hash}`.slice(0, 110);
}

function groupKeyForNode(node: RepositoryGraphNode): string {
  if (node.kind === 'external_package') {
    return `ext:${node.packageName || node.label}`;
  }
  if (node.kind === 'file') {
    const dir = node.directory && node.directory !== '/' ? node.directory : 'root';
    const parts = dir.split('/').filter(Boolean);
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0] || 'root';
  }
  return node.path || node.label;
}

/**
 * Maps a reviewed RepositoryAnalysisSnapshot into DOMINO's workspace graph model.
 * - Explicitly excludes structural `contains` edges from impact propagation.
 * - Preserves `A --[depends_on]--> B` semantics so changes to imported module B propagate to importer A.
 * - Never fabricates criticality scores, failure probabilities, or claims of runtime failure proof.
 * - Safely merges with existing workspace entities/relationships without overwriting manual user data.
 */
export function buildWorkspaceImportDraft(
  snapshot: RepositoryAnalysisSnapshot,
  options: WorkspaceImportOptions,
  existingWorkspace?: WorkspaceDocument
): WorkspaceImportDraft {
  const now = new Date().toISOString();
  const nodeById = new Map<string, RepositoryGraphNode>(snapshot.nodes.map((n) => [n.id, n]));

  const existingEntityIds = new Set(existingWorkspace?.entities.map((e) => e.id) ?? []);
  const existingRelIds = new Set(existingWorkspace?.relationships.map((r) => r.id) ?? []);
  const existingEvIds = new Set(existingWorkspace?.evidence.map((ev) => ev.id) ?? []);
  const existingAssumpIds = new Set(existingWorkspace?.assumptions.map((a) => a.id) ?? []);

  const remainingEntityBudget = Math.max(
    0,
    Math.min(options.maxEntities || 80, MAX_WORKSPACE_ENTITIES - existingEntityIds.size)
  );
  const remainingRelBudget = Math.max(0, MAX_WORKSPACE_RELATIONSHIPS - existingRelIds.size);
  const remainingEvBudget = Math.max(0, MAX_WORKSPACE_EVIDENCE - existingEvIds.size);

  let excludedContainmentEdges = 0;
  let excludedTypeOnlyEdges = 0;
  let excludedExternalNodes = 0;

  const eligibleEdges: RepositoryGraphEdge[] = [];
  for (const edge of snapshot.edges) {
    if (edge.type === 'contains') {
      excludedContainmentEdges += 1;
      continue;
    }
    if (edge.type === 'declares_dependency') {
      // Package manifest declarations without source imports are excluded from propagation edges
      continue;
    }
    if (!edge.targetId) {
      // Unresolved imports have no verified target node
      continue;
    }
    if (edge.type === 'uses_type' && !options.includeTypeOnlyDependencies) {
      excludedTypeOnlyEdges += 1;
      continue;
    }

    const srcNode = nodeById.get(edge.sourceId);
    const tgtNode = nodeById.get(edge.targetId);
    if (!srcNode || !tgtNode) continue;

    if (!options.includeExternalPackages && tgtNode.kind === 'external_package') {
      continue;
    }
    eligibleEdges.push(edge);
  }

  if (!options.includeExternalPackages) {
    excludedExternalNodes = snapshot.nodes.filter((n) => n.kind === 'external_package').length;
  }

  // Build candidate DOMINO entities & relationships according to granularity
  const candidateEntities = new Map<string, EntityNode>();
  const candidateRels = new Map<string, RelationshipEdge>();
  const candidateEvidence: EvidenceRecord[] = [];
  const edgeToEntityPair = new Map<string, { srcId: string; tgtId: string }>();

  const ensureGroupOrFileEntity = (repoNode: RepositoryGraphNode): string => {
    if (options.granularity === 'module_groups') {
      const gKey = groupKeyForNode(repoNode);
      const isExt = repoNode.kind === 'external_package';
      const entityId = stableDominoId('repo_ent', `${snapshot.repository.fullName}::grp::${gKey}`);
      if (!candidateEntities.has(entityId) && !existingEntityIds.has(entityId)) {
        candidateEntities.set(entityId, {
          id: entityId,
          name: isExt ? repoNode.label : `Module: ${gKey}`,
          type: isExt ? 'external_provider' : 'service',
          description: isExt
            ? `External package "${repoNode.label}" observed in ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)}. Criticality unreviewed.`
            : `Static module group "${gKey}" from ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)}. Structural reachability only; review runtime criticality before operational decisions.`,
          criticality: 'medium',
          status: 'active',
          owner: snapshot.repository.owner,
          tags: [
            'repo-import',
            isExt ? 'external-package' : 'module-group',
            `commit:${snapshot.commitSha.slice(0, 7)}`,
            'unreviewed',
          ],
          position: { x: 0, y: 0 },
          origin: 'imported_evidence',
          metadata: {
            repository: snapshot.repository.fullName,
            commitSha: snapshot.commitSha,
          },
          updatedAt: now,
        });
      }
      return entityId;
    }

    const isExt = repoNode.kind === 'external_package';
    const entityId = stableDominoId('repo_ent', `${snapshot.repository.fullName}::file::${repoNode.path}`);
    if (!candidateEntities.has(entityId) && !existingEntityIds.has(entityId)) {
      candidateEntities.set(entityId, {
        id: entityId,
        name: isExt ? repoNode.label : repoNode.path,
        type: isExt ? 'external_provider' : 'service',
        description: isExt
          ? `External package "${repoNode.label}" imported in ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)}.`
          : `Source file "${repoNode.path}" (${repoNode.language ?? 'JS/TS'}) at commit ${snapshot.commitSha.slice(0, 7)}. Static code artifact — criticality unreviewed.`,
        criticality: 'medium',
        status: 'active',
        owner: snapshot.repository.owner,
        tags: [
          'repo-import',
          isExt ? 'external-package' : (repoNode.language ?? 'source').toLowerCase(),
          `commit:${snapshot.commitSha.slice(0, 7)}`,
          'unreviewed',
        ],
        position: { x: 0, y: 0 },
        origin: 'imported_evidence',
        metadata: {
          repository: snapshot.repository.fullName,
          commitSha: snapshot.commitSha,
          path: repoNode.path,
        },
        updatedAt: now,
      });
    }
    return entityId;
  };

  for (const edge of eligibleEdges) {
    const srcNode = nodeById.get(edge.sourceId);
    const tgtNode = edge.targetId ? nodeById.get(edge.targetId) : undefined;
    if (!srcNode || !tgtNode) continue;

    const dominoSrcId = ensureGroupOrFileEntity(srcNode);
    const dominoTgtId = ensureGroupOrFileEntity(tgtNode);
    if (dominoSrcId === dominoTgtId) continue;

    edgeToEntityPair.set(edge.id, { srcId: dominoSrcId, tgtId: dominoTgtId });
  }

  // Enforce entity budget deterministically (sort by degree / alphabetical)
  const entityDegree = new Map<string, number>();
  for (const pair of edgeToEntityPair.values()) {
    entityDegree.set(pair.srcId, (entityDegree.get(pair.srcId) ?? 0) + 1);
    entityDegree.set(pair.tgtId, (entityDegree.get(pair.tgtId) ?? 0) + 1);
  }

  const allNewEntities = Array.from(candidateEntities.values()).sort((a, b) => {
    const dd = (entityDegree.get(b.id) ?? 0) - (entityDegree.get(a.id) ?? 0);
    if (dd !== 0) return dd;
    return a.name.localeCompare(b.name);
  });

  const truncatedByWorkspaceLimit = allNewEntities.length > remainingEntityBudget;
  const keptNewEntities = allNewEntities.slice(0, remainingEntityBudget);

  // Lay out imported entities cleanly with generous spacing so ~26-node imports open uncrowded
  const cols = Math.max(3, Math.min(6, Math.ceil(Math.sqrt(keptNewEntities.length))));
  keptNewEntities.forEach((ent, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    ent.position = {
      x: 80 + col * 310,
      y: 70 + row * 160,
    };
  });

  const availableEntityIds = new Set<string>([
    ...existingEntityIds,
    ...keptNewEntities.map((e) => e.id),
  ]);

  for (const edge of eligibleEdges) {
    const pair = edgeToEntityPair.get(edge.id);
    if (!pair) continue;
    if (!availableEntityIds.has(pair.srcId) || !availableEntityIds.has(pair.tgtId)) continue;

    const relId = stableDominoId('repo_rel', `${pair.srcId}::depends_on::${pair.tgtId}`);
    if (existingRelIds.has(relId)) continue;

    const existing = candidateRels.get(relId);
    if (existing) {
      continue;
    }
    if (candidateRels.size >= remainingRelBudget) break;

    candidateRels.set(relId, {
      id: relId,
      sourceId: pair.srcId,
      targetId: pair.tgtId,
      type: 'depends_on',
      description: `Statically observed (${edge.type}) in ${edge.evidenceFilePath}:${edge.evidenceStartLine} at commit ${snapshot.commitSha.slice(0, 7)}. Indicates structural code reachability, not confirmed runtime service outage.`,
      strength: edge.isTypeOnly ? 0.25 : edge.isDynamic ? 0.45 : 0.6,
      criticality: edge.isTypeOnly ? 'low' : 'medium',
      propagationDirection: 'target_to_source',
      evidenceIds: [],
      origin: 'imported_evidence',
      updatedAt: now,
    });
  }

  // Create bounded EvidenceRecords referencing commit-pinned GitHub permalinks
  for (const ev of snapshot.evidence) {
    if (candidateEvidence.length >= remainingEvBudget) break;
    const pair = edgeToEntityPair.get(ev.edgeId);
    if (!pair) continue;
    if (!availableEntityIds.has(pair.srcId) || !availableEntityIds.has(pair.tgtId)) continue;

    const evId = stableDominoId('repo_ev', `${snapshot.commitSha.slice(0, 8)}_${ev.id}`);
    if (existingEvIds.has(evId)) continue;

    const relId = stableDominoId('repo_rel', `${pair.srcId}::depends_on::${pair.tgtId}`);
    const rel = candidateRels.get(relId);
    if (rel && rel.evidenceIds.length < 5) {
      rel.evidenceIds.push(evId);
    }

    candidateEvidence.push({
      id: evId,
      title: `${ev.sourceFilePath}:${ev.startLine} (${ev.relationshipType})`,
      sourceReference: ev.githubPermalink,
      origin: 'imported_evidence',
      confidence:
        ev.resolutionStatus === 'resolved_local' || ev.resolutionStatus === 'external_package'
          ? 'verified'
          : 'partial',
      summary: `${ev.excerpt || ev.specifier} — ${ev.limitations}`,
      linkedEntityIds: [pair.srcId, pair.tgtId],
      linkedRelationshipIds: rel ? [rel.id] : [],
      createdAt: now,
    });
  }

  // Explicit static-analysis boundary assumption so Graph Studio & Simulation never confuse static imports with runtime failure proof
  const boundaryAssumptionId = stableDominoId(
    'repo_assump',
    `${snapshot.repository.fullName}_${snapshot.commitSha.slice(0, 10)}`
  );
  const assumptions: AssumptionRecord[] = [];
  if (!existingAssumpIds.has(boundaryAssumptionId)) {
    assumptions.push({
      id: boundaryAssumptionId,
      statement: `Imported dependencies from ${snapshot.repository.fullName}@${snapshot.commitSha.slice(0, 7)} represent static JS/TS code imports only. Criticality is unreviewed and static reachability does not prove runtime failure or account for dynamic routing/infrastructure dependencies.`,
      rationale: 'Phase 02.1 static AST ingestion boundary disclosure.',
      origin: 'imported_evidence',
      verified: false,
      linkedEntityIds: keptNewEntities.slice(0, 12).map((e) => e.id),
      createdAt: now,
    });
  }

  const notes: string[] = [
    `Excluded ${excludedContainmentEdges} structural containment ("contains") edge(s) from impact propagation.`,
    'Imported entities default to unreviewed medium criticality; review runtime sensitivity in Graph Studio.',
    'Static import reachability identifies potential code change impact, not guaranteed runtime outage.',
  ];
  if (truncatedByWorkspaceLimit) {
    notes.push(
      `Bounded to ${keptNewEntities.length} entities (from ${allNewEntities.length} discovered) to respect workspace graph limits.`
    );
  }
  if (snapshot.coverage.partial) {
    notes.push('Source repository scan was partial; omitted files are not represented in this import.');
  }

  return {
    preview: {
      entitiesToAdd: keptNewEntities.length,
      relationshipsToAdd: candidateRels.size,
      evidenceToAdd: candidateEvidence.length,
      assumptionsToAdd: assumptions.length,
      excludedContainmentEdges,
      excludedTypeOnlyEdges,
      excludedExternalNodes,
      truncatedByWorkspaceLimit,
      notes,
    },
    entities: keptNewEntities,
    relationships: Array.from(candidateRels.values()),
    evidence: candidateEvidence,
    assumptions,
  };
}
