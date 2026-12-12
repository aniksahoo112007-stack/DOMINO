import type { RepositoryAnalysisSnapshot } from '../types/repository';

export const REPO_CHUNK_SIZE = 90;
export const VALID_FIRESTORE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(7, '0').slice(0, 8);
}

export function clampNumber(value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    // Preserve Firestore FieldValue / Timestamp sentinel objects without flattening prototypes
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Authoritative owner-scoped canonical Firestore document ID for `repositoryConnections/{connectionId}`.
 * Format: `rc_${ownerId}_${safeRepo}` (always <= 120 chars and matching Firestore `isValidId`).
 * Preserves the full authenticated `ownerId` prefix so Firestore security rules can safely
 * allow owner-only non-existent `getDoc` pre-checks with zero cross-user enumeration.
 */
export function buildCanonicalConnectionId(ownerId: string, fullName: string): string {
  const safeOwner = ownerId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeOwner) {
    throw new Error('Authenticated ownerId is required to construct a canonical repository connection ID.');
  }
  const normalizedFullName = fullName.trim().toLowerCase();
  const safeRepo = normalizedFullName.replace(/[^a-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '') || 'repo';
  const prefix = `rc_${safeOwner}_`;
  const candidate = `${prefix}${safeRepo}`;
  if (candidate.length <= 120) {
    return candidate;
  }
  const suffix = `_${stableShortHash(normalizedFullName)}`;
  const maxRepoLen = Math.max(4, 120 - prefix.length - suffix.length);
  return `${prefix}${safeRepo.slice(0, maxRepoLen)}${suffix}`;
}

/**
 * Verifies whether an ID is a canonical owner-scoped Firestore repositoryConnection ID
 * (and NOT a transient server metadata key like `repo_[owner]__[repository]`).
 */
export function isCanonicalConnectionId(connectionId: string, ownerId?: string): boolean {
  if (!connectionId || !VALID_FIRESTORE_ID_REGEX.test(connectionId)) {
    return false;
  }
  if (ownerId) {
    const safeOwner = ownerId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeOwner) return false;
    const expectedPrefix = `rc_${safeOwner}_`;
    return connectionId.length > expectedPrefix.length && connectionId.startsWith(expectedPrefix);
  }
  return connectionId.startsWith('rc_') && connectionId.length > 5;
}

export function sanitizeSnapshotId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  if (cleaned && VALID_FIRESTORE_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `snap_${Date.now()}_${stableShortHash(rawId || String(Date.now()))}`;
}

export function normalizeLinkedWorkspaceIds(
  existingIds: unknown,
  additionalIds: string[] = []
): string[] {
  const base = Array.isArray(existingIds)
    ? existingIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
  const added = additionalIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
  return Array.from(new Set([...base, ...added])).slice(0, 30);
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export type RepositoryChunkKind =
  | 'files'
  | 'imports'
  | 'nodes'
  | 'edges'
  | 'evidence'
  | 'symbols'
  | 'symbol_references'
  | 'call_sites'
  | 'symbol_edges';

export interface RepositoryChunkWriteSpec {
  chunkId: string;
  chunkKind: RepositoryChunkKind;
  chunkIndex: number;
  items: unknown[];
}

export function buildRepositoryPersistencePayloads<TTimestamp>(params: {
  snapshot: RepositoryAnalysisSnapshot;
  ownerId: string;
  existingLinkedWorkspaceIds?: string[];
  timestamp: TTimestamp;
}): {
  connectionId: string;
  snapshotId: string;
  connectionCreate: Record<string, unknown>;
  connectionUpdate: Record<string, unknown>;
  snapshotDoc: Record<string, unknown>;
  chunks: Array<RepositoryChunkWriteSpec & { docPayload: Record<string, unknown> }>;
} {
  const { snapshot, ownerId, existingLinkedWorkspaceIds = [], timestamp } = params;
  const connectionId = buildCanonicalConnectionId(ownerId, snapshot.repository.fullName);
  const snapshotId = sanitizeSnapshotId(snapshot.id);

  const boundedFiles = snapshot.files.slice(0, 900);
  const boundedImports = snapshot.imports.slice(0, 900);
  const boundedNodes = snapshot.nodes.slice(0, 350);
  const boundedEdges = snapshot.edges.slice(0, 700);
  const boundedEvidence = snapshot.evidence.slice(0, 600);

  const fileChunks = chunkArray(boundedFiles, REPO_CHUNK_SIZE);
  const importChunks = chunkArray(boundedImports, REPO_CHUNK_SIZE);
  const nodeChunks = chunkArray(boundedNodes, REPO_CHUNK_SIZE);
  const edgeChunks = chunkArray(boundedEdges, REPO_CHUNK_SIZE);
  const evidenceChunks = chunkArray(boundedEvidence, REPO_CHUNK_SIZE);

  // Additive Phase 02.2 bounded symbol chunks (<= 90 items per chunk, strictly bounded)
  const symPayload = snapshot.symbolAnalysis;
  const symbolChunks = symPayload
    ? chunkArray(symPayload.symbols.slice(0, 1500), REPO_CHUNK_SIZE)
    : [];
  const symbolRefChunks = symPayload
    ? chunkArray(symPayload.references.slice(0, 2700), REPO_CHUNK_SIZE)
    : [];
  const callSiteChunks = symPayload
    ? chunkArray(symPayload.callSites.slice(0, 1800), REPO_CHUNK_SIZE)
    : [];
  const symbolEdgeChunks = symPayload
    ? chunkArray(symPayload.edges.slice(0, 1200), REPO_CHUNK_SIZE)
    : [];

  const mergedLinks = normalizeLinkedWorkspaceIds(
    existingLinkedWorkspaceIds,
    snapshot.linkedWorkspaceIds
  );

  const scanStatus: 'completed' | 'completed_partial' =
    snapshot.scanStatus === 'completed_partial' ? 'completed_partial' : 'completed';

  const commitSha = (snapshot.commitSha || 'unknown').trim().slice(0, 40);
  const safeCommitSha = commitSha.length >= 7 ? commitSha : commitSha.padEnd(7, '0');
  const defaultBranch = (snapshot.repository.defaultBranch || 'main').trim().slice(0, 140) || 'main';
  const selectedBranch = (snapshot.branch || defaultBranch).trim().slice(0, 140) || defaultBranch;

  const mutableSummaryFields = stripUndefinedDeep({
    description: (snapshot.repository.description ?? '').slice(0, 600),
    defaultBranch,
    selectedBranch,
    latestCommitSha: safeCommitSha,
    latestSnapshotId: snapshotId,
    latestScanStatus: scanStatus,
    primaryLanguage: (snapshot.repository.primaryLanguage ?? '').slice(0, 64),
    indexedFileCount: clampNumber(snapshot.coverage.indexedFileCount, 0, 10_000),
    parsedFileCount: clampNumber(snapshot.coverage.parsedFileCount, 0, 10_000),
    resolvedLocalDependencies: clampNumber(snapshot.coverage.resolvedLocalDependencies, 0, 50_000),
    externalDependencies: clampNumber(snapshot.coverage.externalDependencies, 0, 50_000),
    unresolvedImports: clampNumber(snapshot.coverage.unresolvedImports, 0, 50_000),
    circularDependenciesCount: clampNumber(snapshot.coverage.circularDependenciesCount, 0, 1_000),
    linkedWorkspaceIds: mergedLinks,
    updatedAt: timestamp,
  });

  const connectionCreate = stripUndefinedDeep({
    id: connectionId,
    ownerId,
    fullName: snapshot.repository.fullName.trim().slice(0, 160),
    owner: snapshot.repository.owner.trim().slice(0, 64),
    name: snapshot.repository.name.trim().slice(0, 100),
    canonicalUrl: (snapshot.repository.canonicalUrl ?? '').trim().slice(0, 260),
    ...mutableSummaryFields,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const connectionUpdate = mutableSummaryFields;

  const warnings = (Array.isArray(snapshot.warnings) ? snapshot.warnings : [])
    .map((w) => String(w))
    .slice(0, 40);
  const technologies = (Array.isArray(snapshot.technologies) ? snapshot.technologies : []).slice(0, 40);
  const cycles = (Array.isArray(snapshot.cycles) ? snapshot.cycles : []).slice(0, 30);
  const envVarNames = (Array.isArray(snapshot.envVarNames) ? snapshot.envVarNames : [])
    .map((v) => String(v))
    .slice(0, 80);

  const snapshotDocBase: Record<string, unknown> = {
    id: snapshotId,
    connectionId,
    ownerId,
    branch: selectedBranch,
    commitSha: safeCommitSha,
    scanStatus,
    durationMs: clampNumber(snapshot.durationMs, 0, 300_000),
    repository: snapshot.repository,
    limits: snapshot.limits,
    coverage: snapshot.coverage,
    warnings,
    technologies,
    cycles,
    envVarNames,
    chunkCounts: {
      files: fileChunks.length,
      imports: importChunks.length,
      nodes: nodeChunks.length,
      edges: edgeChunks.length,
      evidence: evidenceChunks.length,
      ...(symPayload
        ? {
            symbols: symbolChunks.length,
            symbol_references: symbolRefChunks.length,
            call_sites: callSiteChunks.length,
            symbol_edges: symbolEdgeChunks.length,
          }
        : {}),
    },
    ...(symPayload
      ? {
          schemaVersion: 2,
          symbolAnalysisMeta: {
            schemaVersion: 2,
            limits: symPayload.limits,
            coverage: symPayload.coverage,
            recursiveGroups: symPayload.recursiveGroups.slice(0, 40),
          },
        }
      : {}),
    createdAt: timestamp,
  };

  const snapshotDoc = stripUndefinedDeep(snapshotDocBase);

  const chunks: Array<RepositoryChunkWriteSpec & { docPayload: Record<string, unknown> }> = [];
  const enqueue = (kind: RepositoryChunkKind, groups: unknown[][]) => {
    groups.forEach((items, idx) => {
      const chunkId = `${kind}_${idx}`;
      chunks.push({
        chunkId,
        chunkKind: kind,
        chunkIndex: idx,
        items,
        docPayload: stripUndefinedDeep({
          id: chunkId,
          connectionId,
          snapshotId,
          ownerId,
          chunkKind: kind,
          chunkIndex: idx,
          items,
          createdAt: timestamp,
        }),
      });
    });
  };

  enqueue('files', fileChunks);
  enqueue('imports', importChunks);
  enqueue('nodes', nodeChunks);
  enqueue('edges', edgeChunks);
  enqueue('evidence', evidenceChunks);
  if (symPayload) {
    enqueue('symbols', symbolChunks);
    enqueue('symbol_references', symbolRefChunks);
    enqueue('call_sites', callSiteChunks);
    enqueue('symbol_edges', symbolEdgeChunks);
  }

  return {
    connectionId,
    snapshotId,
    connectionCreate,
    connectionUpdate,
    snapshotDoc,
    chunks,
  };
}
