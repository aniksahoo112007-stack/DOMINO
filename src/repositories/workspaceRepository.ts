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
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../firebase';
import type {
  AnalysisRunRecord,
  AuditEventRecord,
  ThemeMode,
  WorkspaceDocument,
  WorkspaceDomain,
} from '../types/domino';

export interface UserPreferenceRecord {
  ownerId: string;
  displayName: string;
  theme: ThemeMode;
  preferredProvider: string;
  reducedMotion: boolean;
}

export interface WorkspaceRepository {
  listWorkspaces(ownerId: string): Promise<WorkspaceDocument[]>;
  createWorkspace(input: {
    ownerId: string;
    name: string;
    description: string;
    domain: WorkspaceDomain;
    actorLabel: string;
  }): Promise<WorkspaceDocument>;
  updateWorkspaceMetadata(
    workspaceId: string,
    ownerId: string,
    patch: { name?: string; description?: string; domain?: WorkspaceDomain; archived?: boolean }
  ): Promise<void>;
  saveGraphSnapshot(workspace: WorkspaceDocument, ownerId: string): Promise<number>;
  saveAnalysisRun(workspaceId: string, ownerId: string, run: AnalysisRunRecord): Promise<void>;
  appendAuditEvent(workspaceId: string, ownerId: string, event: AuditEventRecord): Promise<void>;
  loadUserPreferences(ownerId: string): Promise<UserPreferenceRecord | null>;
  saveUserPreferences(pref: UserPreferenceRecord): Promise<void>;
}

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function toIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return new Date().toISOString();
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Timestamp)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

export class FirestoreWorkspaceRepository implements WorkspaceRepository {
  async listWorkspaces(ownerId: string): Promise<WorkspaceDocument[]> {
    const path = 'workspaces';
    try {
      const q = query(
        collection(db, path),
        where('ownerId', '==', ownerId),
        limit(30)
      );
      const snap = await getDocs(q);
      const results: WorkspaceDocument[] = [];

      for (const wsDoc of snap.docs) {
        const meta = wsDoc.data();
        const wsId = wsDoc.id;

        const graphPath = `workspaces/${wsId}/snapshots/current`;
        let graphData: Record<string, unknown> = {};
        try {
          const graphSnap = await getDoc(doc(db, 'workspaces', wsId, 'snapshots', 'current'));
          if (graphSnap.exists()) {
            graphData = graphSnap.data();
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, graphPath);
        }

        const runsPath = `workspaces/${wsId}/analysisRuns`;
        let analysisRuns: AnalysisRunRecord[] = [];
        try {
          const runsQ = query(
            collection(db, 'workspaces', wsId, 'analysisRuns'),
            orderBy('createdAt', 'desc'),
            limit(20)
          );
          const runsSnap = await getDocs(runsQ);
          analysisRuns = runsSnap.docs.map((d) => {
            const rd = d.data();
            return {
              id: d.id,
              workspaceId: wsId,
              scenarioName: String(rd.scenarioName ?? 'Analysis'),
              graphVersion: Number(rd.graphVersion ?? 1),
              status: rd.status ?? 'completed',
              deterministicResult: rd.deterministicResult,
              aiArtifact: rd.aiArtifact,
              aiError: rd.aiError,
              createdAt: toIso(rd.createdAt),
            };
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, runsPath);
        }

        const auditPath = `workspaces/${wsId}/auditEvents`;
        let auditEvents: AuditEventRecord[] = [];
        try {
          const auditQ = query(
            collection(db, 'workspaces', wsId, 'auditEvents'),
            orderBy('createdAt', 'desc'),
            limit(30)
          );
          const auditSnap = await getDocs(auditQ);
          auditEvents = auditSnap.docs.map((d) => {
            const ad = d.data();
            return {
              id: d.id,
              action: String(ad.action ?? ''),
              actor: String(ad.actor ?? ''),
              targetType: ad.targetType ?? 'workspace',
              targetLabel: String(ad.targetLabel ?? ''),
              timestamp: toIso(ad.createdAt),
            };
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, auditPath);
        }

        results.push({
          id: wsId,
          ownerId: String(meta.ownerId),
          name: String(meta.name ?? 'Untitled Workspace'),
          description: String(meta.description ?? ''),
          domain: (meta.domain as WorkspaceDomain) ?? 'software_infrastructure',
          isDemo: false,
          storageKind: 'firestore',
          archived: Boolean(meta.archived),
          graphVersion: Number(meta.graphVersion ?? 1),
          entities: Array.isArray(graphData.entities) ? graphData.entities : [],
          relationships: Array.isArray(graphData.relationships) ? graphData.relationships : [],
          evidence: Array.isArray(graphData.evidence) ? graphData.evidence : [],
          assumptions: Array.isArray(graphData.assumptions) ? graphData.assumptions : [],
          constraints: Array.isArray(graphData.constraints) ? graphData.constraints : [],
          scenarios: Array.isArray(graphData.scenarios) ? graphData.scenarios : [],
          analysisRuns,
          auditEvents,
          createdAt: toIso(meta.createdAt),
          updatedAt: toIso(meta.updatedAt),
        });
      }

      results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return results;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  async createWorkspace(input: {
    ownerId: string;
    name: string;
    description: string;
    domain: WorkspaceDomain;
    actorLabel: string;
  }): Promise<WorkspaceDocument> {
    const wsId = makeSafeId('ws');
    const auditId = makeSafeId('aud');
    const cleanName = input.name.trim().slice(0, 140) || 'Untitled Workspace';
    const cleanDesc = input.description.trim().slice(0, 1000);
    const nowIso = new Date().toISOString();

    try {
      const batch = writeBatch(db);
      const wsRef = doc(db, 'workspaces', wsId);
      const snapRef = doc(db, 'workspaces', wsId, 'snapshots', 'current');
      const auditRef = doc(db, 'workspaces', wsId, 'auditEvents', auditId);

      batch.set(wsRef, {
        id: wsId,
        ownerId: input.ownerId,
        name: cleanName,
        description: cleanDesc,
        domain: input.domain,
        archived: false,
        graphVersion: 1,
        entitiesCount: 0,
        relationshipsCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(snapRef, {
        workspaceId: wsId,
        ownerId: input.ownerId,
        graphVersion: 1,
        entities: [],
        relationships: [],
        evidence: [],
        assumptions: [],
        constraints: [],
        scenarios: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(auditRef, {
        id: auditId,
        workspaceId: wsId,
        ownerId: input.ownerId,
        action: 'Created workspace',
        actor: input.actorLabel.slice(0, 140),
        targetType: 'workspace',
        targetLabel: cleanName.slice(0, 180),
        createdAt: serverTimestamp(),
      });

      await batch.commit();

      return {
        id: wsId,
        ownerId: input.ownerId,
        name: cleanName,
        description: cleanDesc,
        domain: input.domain,
        isDemo: false,
        storageKind: 'firestore',
        archived: false,
        graphVersion: 1,
        entities: [],
        relationships: [],
        evidence: [],
        assumptions: [],
        constraints: [],
        scenarios: [],
        analysisRuns: [],
        auditEvents: [
          {
            id: auditId,
            action: 'Created workspace',
            actor: input.actorLabel,
            targetType: 'workspace',
            targetLabel: cleanName,
            timestamp: nowIso,
          },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `workspaces/${wsId}`);
    }
  }

  async updateWorkspaceMetadata(
    workspaceId: string,
    ownerId: string,
    patch: { name?: string; description?: string; domain?: WorkspaceDomain; archived?: boolean }
  ): Promise<void> {
    const path = `workspaces/${workspaceId}`;
    try {
      const updates: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.name !== undefined) updates.name = patch.name.trim().slice(0, 140);
      if (patch.description !== undefined) updates.description = patch.description.trim().slice(0, 1000);
      if (patch.domain !== undefined) updates.domain = patch.domain;
      if (patch.archived !== undefined) updates.archived = patch.archived;
      void ownerId;
      await updateDoc(doc(db, 'workspaces', workspaceId), updates);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  async saveGraphSnapshot(workspace: WorkspaceDocument, ownerId: string): Promise<number> {
    const nextVersion = workspace.graphVersion + 1;
    const wsPath = `workspaces/${workspace.id}`;
    try {
      const batch = writeBatch(db);
      const wsRef = doc(db, 'workspaces', workspace.id);
      const snapRef = doc(db, 'workspaces', workspace.id, 'snapshots', 'current');

      const boundedEntities = stripUndefined(workspace.entities.slice(0, 250));
      const boundedRelationships = stripUndefined(workspace.relationships.slice(0, 500));
      const boundedEvidence = stripUndefined(workspace.evidence.slice(0, 150));
      const boundedAssumptions = stripUndefined(workspace.assumptions.slice(0, 150));
      const boundedConstraints = stripUndefined(workspace.constraints.slice(0, 150));
      const boundedScenarios = stripUndefined(workspace.scenarios.slice(0, 60));

      batch.update(wsRef, {
        graphVersion: nextVersion,
        entitiesCount: boundedEntities.length,
        relationshipsCount: boundedRelationships.length,
        updatedAt: serverTimestamp(),
      });

      batch.update(snapRef, {
        graphVersion: nextVersion,
        entities: boundedEntities,
        relationships: boundedRelationships,
        evidence: boundedEvidence,
        assumptions: boundedAssumptions,
        constraints: boundedConstraints,
        scenarios: boundedScenarios,
        updatedAt: serverTimestamp(),
      });

      void ownerId;
      await batch.commit();
      return nextVersion;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, wsPath);
    }
  }

  async saveAnalysisRun(workspaceId: string, ownerId: string, run: AnalysisRunRecord): Promise<void> {
    const safeId = run.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || makeSafeId('run');
    const path = `workspaces/${workspaceId}/analysisRuns/${safeId}`;
    try {
      const payload: Record<string, unknown> = {
        id: safeId,
        workspaceId,
        ownerId,
        scenarioName: run.scenarioName.slice(0, 180),
        graphVersion: run.graphVersion,
        status: run.status,
        deterministicResult: stripUndefined(run.deterministicResult),
        createdAt: serverTimestamp(),
      };
      if (run.aiArtifact) {
        payload.aiArtifact = stripUndefined(run.aiArtifact);
      }
      if (run.aiError) {
        payload.aiError = run.aiError.slice(0, 500);
      }
      await setDoc(doc(db, 'workspaces', workspaceId, 'analysisRuns', safeId), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  async appendAuditEvent(
    workspaceId: string,
    ownerId: string,
    event: AuditEventRecord
  ): Promise<void> {
    const safeId = event.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || makeSafeId('aud');
    const path = `workspaces/${workspaceId}/auditEvents/${safeId}`;
    try {
      await setDoc(doc(db, 'workspaces', workspaceId, 'auditEvents', safeId), {
        id: safeId,
        workspaceId,
        ownerId,
        action: event.action.slice(0, 200),
        actor: event.actor.slice(0, 140),
        targetType: event.targetType,
        targetLabel: event.targetLabel.slice(0, 180),
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  async loadUserPreferences(ownerId: string): Promise<UserPreferenceRecord | null> {
    const path = `users/${ownerId}`;
    try {
      const snap = await getDoc(doc(db, 'users', ownerId));
      if (!snap.exists()) return null;
      const d = snap.data();
      return {
        ownerId,
        displayName: String(d.displayName ?? ''),
        theme: (d.theme as ThemeMode) ?? 'system',
        preferredProvider: String(d.preferredProvider ?? 'auto'),
        reducedMotion: Boolean(d.reducedMotion),
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  async saveUserPreferences(pref: UserPreferenceRecord): Promise<void> {
    const path = `users/${pref.ownerId}`;
    try {
      const ref = doc(db, 'users', pref.ownerId);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        await updateDoc(ref, {
          displayName: pref.displayName.slice(0, 120),
          theme: pref.theme,
          preferredProvider: pref.preferredProvider.slice(0, 64),
          reducedMotion: pref.reducedMotion,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: pref.ownerId,
          displayName: pref.displayName.slice(0, 120),
          theme: pref.theme,
          preferredProvider: pref.preferredProvider.slice(0, 64),
          reducedMotion: pref.reducedMotion,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

export const workspaceRepository: WorkspaceRepository = new FirestoreWorkspaceRepository();
