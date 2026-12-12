import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../firebase';
import type {
  ExtractedImportRecord,
  IndexedSourceFile,
  RepositoryAnalysisSnapshot,
  RepositoryConnectionSummary,
  RepositoryEvidenceItem,
  RepositoryGraphEdge,
  RepositoryGraphNode,
} from '../types/repository';

import {
  buildCanonicalConnectionId,
  buildRepositoryPersistencePayloads,
  chunkArray,
  isCanonicalConnectionId,
  normalizeLinkedWorkspaceIds,
} from './repositoryPersistenceModel';

export { buildCanonicalConnectionId, isCanonicalConnectionId };

const SESSION_SANDBOX_KEY = 'domino_demo_repo_snapshots_v1';

function toIso(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

export interface LinkWorkspaceResult {
  linked: boolean;
  connectionId: string;
  reason?: 'connection_not_found' | 'invalid_connection_id';
}

/**
 * Owner-scoped Firestore persistence for Repository Intelligence.
 * Uses bounded chunk documents (<= 90 items per chunk) in subcollections so large repositories
 * never exceed Firestore's 1 MiB document size ceiling. Never stores GitHub credentials or raw source code.
 */
export class FirestoreRepositoryIntelligenceStore {
  async listConnections(ownerId: string): Promise<RepositoryConnectionSummary[]> {
    const path = 'repositoryConnections';
    try {
      const q = query(
        collection(db, path),
        where('ownerId', '==', ownerId),
        limit(30)
      );
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId ?? ownerId),
            fullName: String(data.fullName ?? ''),
            owner: String(data.owner ?? ''),
            name: String(data.name ?? ''),
            canonicalUrl: String(data.canonicalUrl ?? ''),
            description: String(data.description ?? ''),
            defaultBranch: String(data.defaultBranch ?? 'main'),
            selectedBranch: String(data.selectedBranch ?? data.defaultBranch ?? 'main'),
            latestCommitSha: String(data.latestCommitSha ?? ''),
            latestSnapshotId: String(data.latestSnapshotId ?? ''),
            latestScanStatus: (data.latestScanStatus === 'completed_partial'
              ? 'completed_partial'
              : 'completed') as 'completed' | 'completed_partial',
            latestScannedAt: toIso(data.updatedAt ?? data.createdAt),
            primaryLanguage: typeof data.primaryLanguage === 'string' && data.primaryLanguage ? data.primaryLanguage : null,
            indexedFileCount: Number(data.indexedFileCount ?? 0),
            parsedFileCount: Number(data.parsedFileCount ?? 0),
            resolvedLocalDependencies: Number(data.resolvedLocalDependencies ?? 0),
            externalDependencies: Number(data.externalDependencies ?? 0),
            unresolvedImports: Number(data.unresolvedImports ?? 0),
            circularDependenciesCount: Number(data.circularDependenciesCount ?? 0),
            linkedWorkspaceIds: Array.isArray(data.linkedWorkspaceIds) ? data.linkedWorkspaceIds : [],
            storageKind: 'firestore' as const,
          };
        })
        .sort((a, b) => b.latestScannedAt.localeCompare(a.latestScannedAt));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }

  async listSnapshotsForConnection(
    connectionId: string
  ): Promise<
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
  > {
    const path = `repositoryConnections/${connectionId}/snapshots`;
    try {
      const q = query(
        collection(db, 'repositoryConnections', connectionId, 'snapshots'),
        orderBy('createdAt', 'desc'),
        limit(15)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => {
        const data = d.data();
        const cov = (data.coverage ?? {}) as Record<string, unknown>;
        return {
          id: d.id,
          branch: String(data.branch ?? 'main'),
          commitSha: String(data.commitSha ?? ''),
          scanStatus:
            data.scanStatus === 'completed_partial' ? 'completed_partial' : 'completed',
          scannedAt: toIso(data.createdAt),
          durationMs: Number(data.durationMs ?? 0),
          parsedFileCount: Number(cov.parsedFileCount ?? 0),
          resolvedLocalDependencies: Number(cov.resolvedLocalDependencies ?? 0),
          unresolvedImports: Number(cov.unresolvedImports ?? 0),
        };
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }

  async saveSnapshot(
    snapshot: RepositoryAnalysisSnapshot,
    ownerId: string
  ): Promise<{ connectionId: string; snapshotId: string }> {
    const connectionId = buildCanonicalConnectionId(ownerId, snapshot.repository.fullName);
    const connRef = doc(db, 'repositoryConnections', connectionId);
    const connPath = `repositoryConnections/${connectionId}`;

    let existingConnExists = false;
    let existingLinked: string[] = [];
    try {
      const existingConn = await getDoc(connRef);
      existingConnExists = existingConn.exists();
      const existingData = existingConn.data();
      if (existingConnExists && Array.isArray(existingData?.linkedWorkspaceIds)) {
        existingLinked = existingData.linkedWorkspaceIds as string[];
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, connPath);
    }

    const built = buildRepositoryPersistencePayloads({
      snapshot,
      ownerId,
      existingLinkedWorkspaceIds: existingLinked,
      timestamp: serverTimestamp(),
    });
    const snapRef = doc(db, 'repositoryConnections', connectionId, 'snapshots', built.snapshotId);

    try {
      const batch1 = writeBatch(db);
      if (existingConnExists) {
        batch1.update(connRef, built.connectionUpdate);
      } else {
        batch1.set(connRef, built.connectionCreate);
      }
      batch1.set(snapRef, built.snapshotDoc);
      await batch1.commit();
    } catch (err) {
      handleFirestoreError(
        err,
        existingConnExists ? OperationType.UPDATE : OperationType.CREATE,
        connPath
      );
    }

    // Persist bounded chunks in batches (<= 25 chunk docs per Firestore batch)
    const chunksBasePath = `repositoryConnections/${connectionId}/snapshots/${built.snapshotId}/chunks`;
    try {
      for (const writeGroup of chunkArray(built.chunks, 25)) {
        const chunkBatch = writeBatch(db);
        for (const ch of writeGroup) {
          const chunkRef = doc(
            db,
            'repositoryConnections',
            connectionId,
            'snapshots',
            built.snapshotId,
            'chunks',
            ch.chunkId
          );
          chunkBatch.set(chunkRef, ch.docPayload);
        }
        await chunkBatch.commit();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, chunksBasePath);
    }

    return { connectionId: built.connectionId, snapshotId: built.snapshotId };
  }

  async loadSnapshot(
    connectionId: string,
    snapshotId: string
  ): Promise<RepositoryAnalysisSnapshot | null> {
    const snapPath = `repositoryConnections/${connectionId}/snapshots/${snapshotId}`;
    try {
      const connSnap = await getDoc(doc(db, 'repositoryConnections', connectionId));
      const snapDoc = await getDoc(
        doc(db, 'repositoryConnections', connectionId, 'snapshots', snapshotId)
      );
      if (!snapDoc.exists()) return null;

      const data = snapDoc.data();
      const chunksSnap = await getDocs(
        query(
          collection(db, 'repositoryConnections', connectionId, 'snapshots', snapshotId, 'chunks'),
          limit(200)
        )
      );

      const filesByIdx: Array<{ idx: number; items: IndexedSourceFile[] }> = [];
      const importsByIdx: Array<{ idx: number; items: ExtractedImportRecord[] }> = [];
      const nodesByIdx: Array<{ idx: number; items: RepositoryGraphNode[] }> = [];
      const edgesByIdx: Array<{ idx: number; items: RepositoryGraphEdge[] }> = [];
      const evidenceByIdx: Array<{ idx: number; items: RepositoryEvidenceItem[] }> = [];
      const symbolsByIdx: Array<{ idx: number; items: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['symbols'] }> = [];
      const symRefsByIdx: Array<{ idx: number; items: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['references'] }> = [];
      const callSitesByIdx: Array<{ idx: number; items: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['callSites'] }> = [];
      const symEdgesByIdx: Array<{ idx: number; items: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['edges'] }> = [];

      for (const cDoc of chunksSnap.docs) {
        const cd = cDoc.data();
        const idx = Number(cd.chunkIndex ?? 0);
        const items = Array.isArray(cd.items) ? cd.items : [];
        if (cd.chunkKind === 'files') filesByIdx.push({ idx, items });
        else if (cd.chunkKind === 'imports') importsByIdx.push({ idx, items });
        else if (cd.chunkKind === 'nodes') nodesByIdx.push({ idx, items });
        else if (cd.chunkKind === 'edges') edgesByIdx.push({ idx, items });
        else if (cd.chunkKind === 'evidence') evidenceByIdx.push({ idx, items });
        else if (cd.chunkKind === 'symbols') symbolsByIdx.push({ idx, items });
        else if (cd.chunkKind === 'symbol_references') symRefsByIdx.push({ idx, items });
        else if (cd.chunkKind === 'call_sites') callSitesByIdx.push({ idx, items });
        else if (cd.chunkKind === 'symbol_edges') symEdgesByIdx.push({ idx, items });
      }

      const flatten = <T,>(arr: Array<{ idx: number; items: T[] }>): T[] =>
        arr.sort((a, b) => a.idx - b.idx).flatMap((x) => x.items);

      const linkedWorkspaceIds: string[] =
        connSnap.exists() && Array.isArray(connSnap.data()?.linkedWorkspaceIds)
          ? connSnap.data().linkedWorkspaceIds
          : [];

      const rawSymMeta = data.symbolAnalysisMeta as
        | {
            schemaVersion?: number;
            limits?: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['limits'];
            coverage?: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['coverage'];
            recursiveGroups?: NonNullable<RepositoryAnalysisSnapshot['symbolAnalysis']>['recursiveGroups'];
          }
        | undefined;

      const symbolAnalysis =
        rawSymMeta && rawSymMeta.limits && rawSymMeta.coverage
          ? {
              schemaVersion: 2 as const,
              limits: rawSymMeta.limits,
              coverage: rawSymMeta.coverage,
              symbols: flatten(symbolsByIdx),
              references: flatten(symRefsByIdx),
              callSites: flatten(callSitesByIdx),
              edges: flatten(symEdgesByIdx),
              recursiveGroups: Array.isArray(rawSymMeta.recursiveGroups)
                ? rawSymMeta.recursiveGroups
                : [],
            }
          : undefined;

      return {
        id: snapDoc.id,
        connectionId,
        ownerId: String(data.ownerId ?? ''),
        schemaVersion: typeof data.schemaVersion === 'number' ? data.schemaVersion : undefined,
        repository: data.repository,
        branch: String(data.branch ?? 'main'),
        commitSha: String(data.commitSha ?? ''),
        scanStatus: data.scanStatus === 'completed_partial' ? 'completed_partial' : 'completed',
        scannedAt: toIso(data.createdAt),
        durationMs: Number(data.durationMs ?? 0),
        limits: data.limits,
        coverage: data.coverage,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
        technologies: Array.isArray(data.technologies) ? data.technologies : [],
        cycles: Array.isArray(data.cycles) ? data.cycles : [],
        envVarNames: Array.isArray(data.envVarNames) ? data.envVarNames : [],
        files: flatten(filesByIdx),
        imports: flatten(importsByIdx),
        nodes: flatten(nodesByIdx),
        edges: flatten(edgesByIdx),
        evidence: flatten(evidenceByIdx),
        storageKind: 'firestore',
        linkedWorkspaceIds,
        symbolAnalysis,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, snapPath);
    }
  }

  async linkWorkspace(
    connectionId: string,
    workspaceId: string,
    ownerId?: string,
    repositoryFullName?: string
  ): Promise<LinkWorkspaceResult> {
    let resolvedConnectionId = connectionId;
    if (!isCanonicalConnectionId(resolvedConnectionId, ownerId)) {
      if (ownerId && repositoryFullName) {
        resolvedConnectionId = buildCanonicalConnectionId(ownerId, repositoryFullName);
      } else {
        return {
          linked: false,
          connectionId: resolvedConnectionId,
          reason: 'invalid_connection_id',
        };
      }
    }

    const connPath = `repositoryConnections/${resolvedConnectionId}`;
    try {
      const connRef = doc(db, 'repositoryConnections', resolvedConnectionId);
      const snap = await getDoc(connRef);
      if (!snap.exists()) {
        return {
          linked: false,
          connectionId: resolvedConnectionId,
          reason: 'connection_not_found',
        };
      }
      const next = normalizeLinkedWorkspaceIds(snap.data()?.linkedWorkspaceIds, [workspaceId]);
      await updateDoc(connRef, {
        linkedWorkspaceIds: next,
        updatedAt: serverTimestamp(),
      });
      return { linked: true, connectionId: resolvedConnectionId };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, connPath);
    }
  }
}

export const repositoryIntelligenceStore = new FirestoreRepositoryIntelligenceStore();

/**
 * Explicit session-only sandbox storage helper for Demo mode.
 * Clearly labelled as session_sandbox and never used as a silent fallback for authenticated users.
 */
export function loadDemoSandboxSnapshots(): RepositoryAnalysisSnapshot[] {
  try {
    const raw = sessionStorage.getItem(SESSION_SANDBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RepositoryAnalysisSnapshot[]) : [];
  } catch {
    return [];
  }
}

export function saveDemoSandboxSnapshots(snapshots: RepositoryAnalysisSnapshot[]): void {
  try {
    // Keep at most 4 recent demo snapshots in sessionStorage to avoid quota issues
    const trimmed = snapshots.slice(0, 4);
    sessionStorage.setItem(SESSION_SANDBOX_KEY, JSON.stringify(trimmed));
  } catch {
    // Session storage full — keep in React memory cleanly
  }
}
