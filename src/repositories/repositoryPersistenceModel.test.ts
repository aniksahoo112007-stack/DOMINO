import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_REPOSITORY_SCAN_LIMITS,
  type RepositoryAnalysisSnapshot,
} from '../types/repository';
import {
  VALID_FIRESTORE_ID_REGEX,
  buildCanonicalConnectionId,
  buildRepositoryPersistencePayloads,
  isCanonicalConnectionId,
  normalizeLinkedWorkspaceIds,
} from './repositoryPersistenceModel';

function makeMockSnapshot(overrides: Partial<RepositoryAnalysisSnapshot> = {}): RepositoryAnalysisSnapshot {
  return {
    id: 'snap_aegis_1733999999',
    connectionId: 'repo_owner__aegis-ai', // Transient server metadata key — must never be written to Firestore directly
    ownerId: null,
    repository: {
      owner: 'AcmeOrg',
      name: 'aegis-ai',
      fullName: 'AcmeOrg/aegis-ai',
      canonicalUrl: 'https://github.com/AcmeOrg/aegis-ai',
      description: 'Public AEGIS AI repository for static analysis testing',
      defaultBranch: 'main',
      visibility: 'public',
      primaryLanguage: 'TypeScript',
      stars: 12,
      forks: 3,
      openIssues: 1,
      sizeKb: 420,
      archived: false,
      license: 'MIT',
      pushedAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    branch: 'main',
    commitSha: '9f8e7d6c5b4a3210fedcba9876543210abcdef12',
    scanStatus: 'completed',
    scannedAt: '2026-12-12T00:00:00Z',
    durationMs: 2430,
    limits: DEFAULT_REPOSITORY_SCAN_LIMITS,
    coverage: {
      treeTruncatedByGitHub: false,
      partial: false,
      indexedFileCount: 64,
      eligibleSourceFileCount: 28,
      fetchedFileCount: 28,
      parsedFileCount: 26,
      parseFailedFileCount: 0,
      skippedFileCount: 36,
      unsupportedLanguageFileCount: 4,
      downloadedBytes: 124_000,
      resolvedLocalDependencies: 25,
      externalDependencies: 11,
      nodeBuiltinDependencies: 2,
      unresolvedImports: 1,
      ambiguousImports: 0,
      unsupportedDynamicImports: 0,
      typeOnlyDependencies: 3,
      circularDependenciesCount: 1,
      graphNodesCount: 26,
      graphEdgesCount: 25,
      omittedNodesCount: 0,
      omittedEdgesCount: 0,
      skipBreakdown: {},
      limitations: ['Static JS/TS import analysis only'],
    },
    warnings: ['1 dynamic import could not be statically resolved'],
    technologies: [
      {
        id: 'tech_ts',
        name: 'TypeScript',
        category: 'language',
        evidenceKind: 'file_extension_evidence',
        evidencePaths: ['src/index.ts'],
        staticallyAnalysed: true,
        note: 'Parsed with Babel TypeScript plugin',
      },
    ],
    files: Array.from({ length: 26 }, (_, i) => ({
      id: `file_${i}`,
      repoId: 'repo_acmeorg__aegis-ai',
      commitSha: '9f8e7d6c5b4a3210',
      path: `src/module_${i}.ts`,
      name: `module_${i}.ts`,
      directory: 'src',
      extension: '.ts',
      language: 'TypeScript',
      sizeBytes: 1024,
      blobSha: `blob_${i}`,
      eligibleForAnalysis: true,
      isConfigFile: false,
      fetched: true,
      parseStatus: 'parsed' as const,
      diagnostics: [],
      exportedSymbols: [`fn${i}`],
      functions: [`fn${i}`],
      classes: [],
      envVarReferences: [],
    })),
    imports: [],
    nodes: [],
    edges: [],
    evidence: [],
    cycles: [{ id: 'cyc_1', nodeIds: ['n1', 'n2'], filePaths: ['a.ts', 'b.ts'], length: 2 }],
    envVarNames: ['API_BASE_URL'],
    storageKind: 'session_sandbox',
    linkedWorkspaceIds: [],
    ...overrides,
  };
}

describe('Phase 02.1.1 — Authenticated Repository Persistence Model & Rules Conformance', () => {
  const userA = 'uidUserAlpha1234567890abcd';
  const userB = 'uidUserBravo9876543210wxyz';

  it('produces authoritative canonical owner-scoped connection IDs and rejects transient repo_ metadata keys', () => {
    const idA = buildCanonicalConnectionId(userA, 'AcmeOrg/aegis-ai');
    const idAUpper = buildCanonicalConnectionId(userA, 'ACMEORG/AEGIS-AI');
    const idB = buildCanonicalConnectionId(userB, 'AcmeOrg/aegis-ai');

    assert.equal(idA, idAUpper, 'Connection ID must be case-insensitive on repo fullName');
    assert.notEqual(idA, idB, 'Different users scanning the same repo must have isolated connection IDs');
    assert.ok(VALID_FIRESTORE_ID_REGEX.test(idA), 'Canonical ID must match Firestore isValidId');
    assert.ok(idA.startsWith(`rc_${userA}_`), 'Canonical ID must preserve full authenticated uid prefix');

    assert.equal(isCanonicalConnectionId(idA, userA), true);
    assert.equal(isCanonicalConnectionId(idA, userB), false, 'Cross-user canonical check must fail');
    assert.equal(
      isCanonicalConnectionId('repo_acmeorg__aegis-ai', userA),
      false,
      'Server metadata key repo_[owner]__[repo] must be rejected for Firestore writes'
    );
    assert.equal(isCanonicalConnectionId('repo_acmeorg__aegis-ai'), false);
  });

  it('bounds very long repository names to <= 120 chars while keeping full owner prefix and determinism', () => {
    const longRepo = `${'very-long-org-name-'.repeat(3)}/${'extremely-long-repository-name-'.repeat(4)}`;
    const id1 = buildCanonicalConnectionId(userA, longRepo);
    const id2 = buildCanonicalConnectionId(userA, longRepo);

    assert.equal(id1, id2);
    assert.ok(id1.length <= 120);
    assert.ok(VALID_FIRESTORE_ID_REGEX.test(id1));
    assert.equal(isCanonicalConnectionId(id1, userA), true);
  });

  it('builds Firestore create/update/snapshot/chunk payloads strictly conforming to firestore.rules', () => {
    const ts = { __sentinel: 'serverTimestamp' };
    const snap = makeMockSnapshot({
      durationMs: 999_999, // Exceeds 300_000 rule max — must be clamped
      linkedWorkspaceIds: ['ws_1', 'ws_1', ''],
    });

    const built = buildRepositoryPersistencePayloads({
      snapshot: snap,
      ownerId: userA,
      existingLinkedWorkspaceIds: ['ws_0'],
      timestamp: ts,
    });

    assert.equal(isCanonicalConnectionId(built.connectionId, userA), true);
    assert.ok(!built.connectionId.startsWith('repo_'), 'Must never reuse transient server connectionId');

    const allowedCreateKeys = new Set([
      'id', 'ownerId', 'fullName', 'owner', 'name', 'canonicalUrl',
      'description', 'defaultBranch', 'selectedBranch',
      'latestCommitSha', 'latestSnapshotId', 'latestScanStatus',
      'primaryLanguage', 'indexedFileCount', 'parsedFileCount',
      'resolvedLocalDependencies', 'externalDependencies',
      'unresolvedImports', 'circularDependenciesCount',
      'linkedWorkspaceIds', 'createdAt', 'updatedAt',
    ]);
    for (const key of Object.keys(built.connectionCreate)) {
      assert.ok(allowedCreateKeys.has(key), `Unexpected create field: ${key}`);
    }
    assert.equal(built.connectionCreate.id, built.connectionId);
    assert.equal(built.connectionCreate.ownerId, userA);
    assert.deepEqual(built.connectionCreate.linkedWorkspaceIds, ['ws_0', 'ws_1']);

    const allowedUpdateKeys = new Set([
      'description', 'defaultBranch', 'selectedBranch',
      'latestCommitSha', 'latestSnapshotId', 'latestScanStatus',
      'primaryLanguage', 'indexedFileCount', 'parsedFileCount',
      'resolvedLocalDependencies', 'externalDependencies',
      'unresolvedImports', 'circularDependenciesCount',
      'linkedWorkspaceIds', 'updatedAt',
    ]);
    for (const key of Object.keys(built.connectionUpdate)) {
      assert.ok(allowedUpdateKeys.has(key), `Update field violates immutable/affectedKeys rule: ${key}`);
    }
    assert.equal('ownerId' in built.connectionUpdate, false, 'Update must never touch immutable ownerId');
    assert.equal('createdAt' in built.connectionUpdate, false, 'Update must never touch immutable createdAt');
    assert.equal('fullName' in built.connectionUpdate, false, 'Update must never touch immutable fullName');

    // Snapshot bounds
    assert.equal(built.snapshotDoc.connectionId, built.connectionId);
    assert.equal(built.snapshotDoc.ownerId, userA);
    assert.equal(built.snapshotDoc.durationMs, 300_000, 'durationMs must clamp to <= 300000 rule ceiling');

    // Chunks bounds
    assert.ok(built.chunks.length >= 1);
    for (const ch of built.chunks) {
      assert.ok(ch.items.length <= 100);
      assert.ok(ch.chunkIndex >= 0 && ch.chunkIndex <= 50);
      assert.equal(ch.docPayload.connectionId, built.connectionId);
      assert.equal(ch.docPayload.ownerId, userA);
    }
  });

  it('deduplicates and bounds linkedWorkspaceIds to <= 30 strings', () => {
    const many = Array.from({ length: 40 }, (_, i) => `ws_${i}`);
    const merged = normalizeLinkedWorkspaceIds(['ws_0', '', 42 as unknown as string], many);
    assert.equal(merged.length, 30);
    assert.equal(new Set(merged).size, 30);
    assert.equal(merged[0], 'ws_0');
  });

  it('enforces strict security invariants in firestore.rules without weakening ownership checks', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.ok(
      rules.includes('request.auth.token.email_verified == true'),
      'Verified email check must remain enforced'
    );
    assert.ok(
      rules.includes('function isCanonicalOwnerConnectionId(connectionId)'),
      'Canonical owner-prefixed connection ID rule must exist'
    );
    assert.ok(
      rules.includes('(resource != null && existing().ownerId == request.auth.uid)'),
      'Existing repositoryConnections get must enforce strict ownerId equality'
    );
    assert.ok(
      rules.includes('(resource == null && isCanonicalOwnerConnectionId(connectionId))'),
      'Non-existent get must only succeed for owner canonical prefix to prevent enumeration'
    );
    assert.ok(
      rules.includes('allow create: if isVerifiedUser()\n        && isCanonicalOwnerConnectionId(connectionId)'),
      'Create must reject non-canonical IDs such as repo_[owner]__[repo]'
    );
    assert.ok(
      rules.includes('incoming().ownerId == existing().ownerId'),
      'Ownership reassignment must remain forbidden'
    );
    assert.ok(
      rules.includes('isRepoConnectionOwnerAfter(connectionId)'),
      'Snapshot create Master Gate must remain enforced'
    );
    assert.ok(
      rules.includes('isRepoConnectionOwner(connectionId)'),
      'Chunk Master Gate must remain enforced'
    );
  });
});
