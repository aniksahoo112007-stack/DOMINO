import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runDeterministicAnalysis } from '../../engine/graphEngine';
import {
  DEFAULT_REPOSITORY_SCAN_LIMITS,
  type RepositoryMetadata,
} from '../../types/repository';
import {
  extractEnvVarNamesFromExample,
  indexAndFilterRepositoryTree,
} from './fileFilter';
import { defaultJsTsParser } from './parsers/jsTsParser';
import {
  buildGitHubBlobPermalink,
  parsePublicGitHubRepositoryUrl,
  validateGitHubApiOrRawUrl,
} from './repositoryUrl';
import { analyzeIndexedRepositoryFiles } from './scanCoordinator';
import { buildWorkspaceImportDraft } from './workspaceGraphAdapter';

describe('Phase 02.1 — GitHub URL Validation & SSRF Safeguards', () => {
  it('accepts canonical public GitHub HTTPS URLs, trailing slash, and .git suffix', () => {
    const a = parsePublicGitHubRepositoryUrl('https://github.com/pmndrs/zustand');
    assert.equal(a.ok, true);
    if (a.ok) {
      assert.equal(a.owner, 'pmndrs');
      assert.equal(a.repo, 'zustand');
      assert.equal(a.canonicalUrl, 'https://github.com/pmndrs/zustand');
    }

    const b = parsePublicGitHubRepositoryUrl('https://github.com/expressjs/express.git/');
    assert.equal(b.ok, true);
    if (b.ok) {
      assert.equal(b.fullName, 'expressjs/express');
    }
  });

  it('rejects non-HTTPS, embedded credentials, loopback/private hosts, arbitrary hosts, and extra path segments', () => {
    const blocked = [
      'http://github.com/owner/repo',
      'https://user:pass@github.com/owner/repo',
      'https://127.0.0.1/owner/repo',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost:3000/owner/repo',
      'https://evil.example.com/owner/repo',
      'https://github.com/owner/repo/tree/main',
      'https://github.com/owner/repo?foo=bar',
      'https://github.com/owner',
      'javascript:alert(1)',
    ];
    for (const url of blocked) {
      const res = parsePublicGitHubRepositoryUrl(url);
      assert.equal(res.ok, false, `Expected "${url}" to be rejected`);
    }
  });

  it('enforces redirect target allowlist strictly to GitHub hosts', () => {
    assert.equal(
      validateGitHubApiOrRawUrl('https://api.github.com/repos/pmndrs/zustand').ok,
      true
    );
    assert.equal(
      validateGitHubApiOrRawUrl(
        'https://raw.githubusercontent.com/pmndrs/zustand/abcdef1234567890/package.json'
      ).ok,
      true
    );
    assert.equal(validateGitHubApiOrRawUrl('http://api.github.com/repos/a/b').ok, false);
    assert.equal(validateGitHubApiOrRawUrl('https://169.254.169.254/metadata').ok, false);
    assert.equal(validateGitHubApiOrRawUrl('https://attacker.com/steal').ok, false);
  });

  it('builds commit-pinned GitHub blob permalinks with line ranges', () => {
    const link = buildGitHubBlobPermalink(
      'pmndrs',
      'zustand',
      '1111111111111111111111111111111111111111',
      'src/react.ts',
      12,
      14
    );
    assert.equal(
      link,
      'https://github.com/pmndrs/zustand/blob/1111111111111111111111111111111111111111/src/react.ts#L12-L14'
    );
  });
});

describe('Phase 02.1 — File Filtering & Secret Exclusion Safeguards', () => {
  it('excludes .env secrets, private keys, binaries, lockfiles, node_modules, symlinks, and submodules while allowing .env.example', () => {
    const tree = [
      { path: '.env', mode: '100644', type: 'blob' as const, sha: 's1', size: 120 },
      { path: '.env.local', mode: '100644', type: 'blob' as const, sha: 's2', size: 120 },
      { path: '.env.production', mode: '100644', type: 'blob' as const, sha: 's3', size: 120 },
      { path: '.env.example', mode: '100644', type: 'blob' as const, sha: 's4', size: 80 },
      { path: 'certs/server.pem', mode: '100644', type: 'blob' as const, sha: 's5', size: 500 },
      { path: 'secrets/id_rsa', mode: '100644', type: 'blob' as const, sha: 's6', size: 500 },
      { path: 'node_modules/react/index.js', mode: '100644', type: 'blob' as const, sha: 's7', size: 500 },
      { path: 'dist/bundle.min.js', mode: '100644', type: 'blob' as const, sha: 's8', size: 500 },
      { path: 'package-lock.json', mode: '100644', type: 'blob' as const, sha: 's9', size: 9000 },
      { path: 'assets/logo.png', mode: '100644', type: 'blob' as const, sha: 's10', size: 4000 },
      { path: 'link-to-src', mode: '120000', type: 'blob' as const, sha: 's11', size: 10 },
      { path: 'external-sub', mode: '160000', type: 'commit' as const, sha: 's12', size: 0 },
      { path: 'scripts/train.py', mode: '100644', type: 'blob' as const, sha: 's13', size: 300 },
      { path: 'src/index.ts', mode: '100644', type: 'blob' as const, sha: 's14', size: 220 },
    ];

    const res = indexAndFilterRepositoryTree({
      repoId: 'test/repo',
      commitSha: 'a'.repeat(40),
      entries: tree,
      limits: DEFAULT_REPOSITORY_SCAN_LIMITS,
    });

    const fetchedSourcePaths = res.sourceFilesToFetch.map((f) => f.path);
    const fetchedConfigPaths = res.configFilesToFetch.map((f) => f.path);

    assert.deepEqual(fetchedSourcePaths, ['src/index.ts']);
    assert.deepEqual(fetchedConfigPaths, ['.env.example']);

    const byPath = new Map(res.files.map((f) => [f.path, f]));
    assert.equal(byPath.get('.env')?.skipReason, 'secret_or_env_file');
    assert.equal(byPath.get('.env.local')?.skipReason, 'secret_or_env_file');
    assert.equal(byPath.get('certs/server.pem')?.skipReason, 'private_key_or_cert');
    assert.equal(byPath.get('secrets/id_rsa')?.skipReason, 'private_key_or_cert');
    assert.equal(byPath.get('node_modules/react/index.js')?.skipReason, 'excluded_directory');
    assert.equal(byPath.get('package-lock.json')?.skipReason, 'lockfile_excluded');
    assert.equal(byPath.get('assets/logo.png')?.skipReason, 'binary_or_media');
    assert.equal(byPath.get('link-to-src')?.skipReason, 'symlink_excluded');
    assert.equal(byPath.get('external-sub')?.skipReason, 'submodule_excluded');
    assert.equal(byPath.get('scripts/train.py')?.parseStatus, 'unsupported');
    assert.equal(byPath.get('scripts/train.py')?.skipReason, 'unsupported_language');
  });

  it('extracts only variable names from .env.example and never values', () => {
    const names = extractEnvVarNamesFromExample(
      'API_URL="https://example.com"\nSECRET_KEY=super-secret-value\n# COMMENT=ignored\n'
    );
    assert.deepEqual(names, ['API_URL', 'SECRET_KEY']);
  });
});

describe('Phase 02.1 — JS/TS Static AST Parser', () => {
  it('parses ESM, re-exports, type-only imports, CJS require, dynamic imports, and process.env names with line numbers', () => {
    const code = [
      "import React, { useState } from 'react';",
      "import type { User } from './types';",
      "export { helper } from './utils';",
      "export type { Config } from './config';",
      "const fs = require('node:fs');",
      "async function loadDynamic(name: string) {",
      "  const a = await import('./lazy');",
      "  const b = await import(`./plugins/${name}`);",
      "  return [a, b, process.env.DATABASE_URL, import.meta.env.VITE_API_HOST];",
      "}",
      "export class ServiceRunner {}",
    ].join('\n');

    const parsed = defaultJsTsParser.parse('src/app.tsx', code);
    assert.equal(parsed.status, 'parsed');
    assert.equal(parsed.imports.length, 7);

    const bySpec = new Map(parsed.imports.map((i) => [i.specifier ?? '__dynamic__', i]));
    assert.equal(bySpec.get('react')?.importKind, 'esm_import');
    assert.equal(bySpec.get('react')?.startLine, 1);

    assert.equal(bySpec.get('./types')?.importKind, 'type_import');
    assert.equal(bySpec.get('./types')?.isTypeOnly, true);

    assert.equal(bySpec.get('./utils')?.importKind, 'esm_reexport');
    assert.equal(bySpec.get('./config')?.importKind, 'type_reexport');
    assert.equal(bySpec.get('./config')?.isTypeOnly, true);

    assert.equal(bySpec.get('node:fs')?.importKind, 'commonjs_require');
    assert.equal(bySpec.get('./lazy')?.importKind, 'dynamic_import');
    assert.equal(bySpec.get('./lazy')?.isDynamic, true);

    const nonLiteralDynamic = bySpec.get('__dynamic__');
    assert.ok(nonLiteralDynamic);
    assert.equal(nonLiteralDynamic.isDynamic, true);
    assert.equal(nonLiteralDynamic.specifier, null);

    assert.ok(parsed.exportedSymbols.includes('ServiceRunner'));
    assert.ok(parsed.envVarReferences.includes('DATABASE_URL'));
    assert.ok(parsed.envVarReferences.includes('VITE_API_HOST'));
  });
});

describe('Phase 02.1 — Deterministic Fixture Repository Ground-Truth Accuracy & Workspace Integration', () => {
  it('measures exact precision/recall against known ground truth, detects cycles, excludes contains edges, and runs DOMINO propagation', () => {
    const commitSha = 'f'.repeat(40);
    const repoMeta: RepositoryMetadata = {
      owner: 'domino-fixture',
      name: 'monorepo-sample',
      fullName: 'domino-fixture/monorepo-sample',
      canonicalUrl: 'https://github.com/domino-fixture/monorepo-sample',
      description: 'Deterministic ground-truth fixture repository for Phase 02.1 accuracy verification',
      defaultBranch: 'main',
      visibility: 'public',
      primaryLanguage: 'TypeScript',
      stars: 0,
      forks: 0,
      openIssues: 0,
      sizeKb: 12,
      archived: false,
      license: 'MIT',
      pushedAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const fixtureFiles: Record<string, string> = {
      'package.json': JSON.stringify({
        name: 'monorepo-sample',
        workspaces: ['packages/*'],
        dependencies: {
          react: '^19.0.0',
          zod: '^4.0.0',
          'declared-unused-pkg': '^1.0.0',
        },
        devDependencies: {
          vite: '^8.0.0',
          typescript: '^5.8.0',
        },
      }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '@core/*': ['src/core/*'],
          },
        },
      }),
      'packages/shared/package.json': JSON.stringify({
        name: '@sample/shared',
        main: './src/index.ts',
      }),
      'packages/shared/src/index.ts': "export function formatMoney(n: number) { return `$${n}`; }\n",
      'src/core/auth.ts': [
        "import { z } from 'zod';",
        "import { auditLog } from './audit';",
        "export const AuthSchema = z.object({ token: z.string() });",
        "export function verifyAuth(t: string) { auditLog(t); return AuthSchema.parse({ token: t }); }",
      ].join('\n'),
      'src/core/audit.ts': [
        // Deliberate 2-node circular dependency with auth.ts!
        "import { AuthSchema } from './auth';",
        "export function auditLog(msg: string) { return Boolean(AuthSchema) && msg.length > 0; }",
      ].join('\n'),
      'src/core/types.ts': 'export interface SessionUser { id: string; }\n',
      'src/services/billing/index.ts': [
        "import { verifyAuth } from '@core/auth';",
        "import type { SessionUser } from '@core/types';",
        "import { formatMoney } from '@sample/shared';",
        "import { missingFn } from './does-not-exist';",
        "export function charge(user: SessionUser) {",
        "  verifyAuth(user.id);",
        "  return formatMoney(42) + String(missingFn);",
        "}",
      ].join('\n'),
      'src/ui/App.tsx': [
        "import React from 'react';",
        "import { charge } from '../services/billing';",
        "export function App() { return React.createElement('div', null, charge({ id: 'u1' })); }",
      ].join('\n'),
      'src/legacy/worker.cjs': [
        "const path = require('node:path');",
        "const { formatMoney } = require('../../packages/shared/src/index');",
        "module.exports = { run: () => path.join('a', formatMoney(1)) };",
      ].join('\n'),
      'scripts/helper.py': 'print("python unsupported for AST in phase 02.1")\n',
      '.env': 'DB_SECRET=never-fetch-me\n',
    };

    const entries = Object.entries(fixtureFiles).map(([p, content], idx) => ({
      path: p,
      mode: '100644',
      type: 'blob' as const,
      sha: `sha_${idx}`,
      size: Buffer.byteLength(content, 'utf8'),
    }));

    const filtered = indexAndFilterRepositoryTree({
      repoId: repoMeta.fullName,
      commitSha,
      entries,
      limits: DEFAULT_REPOSITORY_SCAN_LIMITS,
    });

    const contentsByPath = new Map<string, string>();
    for (const f of [...filtered.configFilesToFetch, ...filtered.sourceFilesToFetch]) {
      contentsByPath.set(f.path, fixtureFiles[f.path]);
      f.fetched = true;
    }

    // Security check: .env must NEVER be in contentsByPath
    assert.equal(contentsByPath.has('.env'), false);

    const snapshot = analyzeIndexedRepositoryFiles({
      connectionId: 'fixture_conn',
      snapshotId: 'fixture_snap',
      ownerId: null,
      repository: repoMeta,
      branch: 'main',
      commitSha,
      files: filtered.files,
      contentsByPath,
      treeTruncatedByGitHub: false,
      indexedTruncated: filtered.indexedTruncated,
      initialSkipBreakdown: filtered.skipBreakdown,
      downloadedBytes: 2048,
      limits: DEFAULT_REPOSITORY_SCAN_LIMITS,
      warnings: [],
      startedAtMs: Date.now() - 25,
    });

    // Ground-truth expected resolved LOCAL dependencies (source -> target)
    const expectedLocalEdges = new Set([
      'src/core/auth.ts -> src/core/audit.ts',
      'src/core/audit.ts -> src/core/auth.ts',
      'src/services/billing/index.ts -> src/core/auth.ts',
      'src/services/billing/index.ts -> src/core/types.ts',
      'src/services/billing/index.ts -> packages/shared/src/index.ts',
      'src/ui/App.tsx -> src/services/billing/index.ts',
      'src/legacy/worker.cjs -> packages/shared/src/index.ts',
    ]);

    const actualLocalEdges = new Set(
      snapshot.imports
        .filter((i) => i.resolutionStatus === 'resolved_local' && i.resolvedTargetPath)
        .map((i) => `${i.sourceFilePath} -> ${i.resolvedTargetPath}`)
    );

    const falsePositives = [...actualLocalEdges].filter((e) => !expectedLocalEdges.has(e));
    const falseNegatives = [...expectedLocalEdges].filter((e) => !actualLocalEdges.has(e));
    assert.deepEqual(falsePositives, [], 'Zero false-positive local dependencies');
    assert.deepEqual(falseNegatives, [], 'Zero false-negative local dependencies');

    // Unresolved import explicitly classified
    const unresolved = snapshot.imports.filter((i) => i.resolutionStatus === 'unresolved');
    assert.equal(unresolved.length, 1);
    assert.equal(unresolved[0].specifier, './does-not-exist');

    // Circular dependency detected between src/core/auth.ts and src/core/audit.ts
    assert.equal(snapshot.cycles.length, 1);
    assert.equal(snapshot.cycles[0].length, 2);

    // Technology detection distinguishes observed vs declared vs unsupported
    const reactTech = snapshot.technologies.find((t) => t.name === 'React');
    const pythonTech = snapshot.technologies.find((t) => t.name === 'Python');
    assert.equal(reactTech?.evidenceKind, 'observed_source_usage');
    assert.equal(pythonTech?.staticallyAnalysed, false);

    // Workspace adapter explicitly excludes `contains` edges and maps dependencies with target_to_source direction
    const draft = buildWorkspaceImportDraft(snapshot, {
      targetMode: 'new_workspace',
      newWorkspaceName: 'Fixture Import',
      includeExternalPackages: true,
      includeTypeOnlyDependencies: false,
      granularity: 'files',
      maxEntities: 80,
    });

    assert.ok(draft.preview.excludedContainmentEdges > 0);
    assert.equal(draft.preview.excludedTypeOnlyEdges, 1);
    assert.ok(draft.relationships.every((r) => r.type === 'depends_on'));
    assert.ok(draft.relationships.every((r) => r.propagationDirection === 'target_to_source'));
    assert.ok(draft.assumptions.length >= 1);

    // Verify deterministic propagation in DOMINO's untouched graphEngine!
    // Changing `src/core/auth.ts` should propagate to `src/services/billing/index.ts` (direct)
    // and then to `src/ui/App.tsx` (indirect)!
    const authEntity = draft.entities.find((e) => e.name === 'src/core/auth.ts');
    assert.ok(authEntity, 'Expected src/core/auth.ts entity in imported workspace');

    const analysis = runDeterministicAnalysis(
      {
        entities: draft.entities,
        relationships: draft.relationships,
        evidence: draft.evidence,
        assumptions: draft.assumptions,
        constraints: [],
      },
      {
        decisionTitle: 'Refactor src/core/auth.ts token validation',
        changedEntityIds: [authEntity.id],
        traversalMode: 'bfs',
        maxDepth: 5,
      }
    );

    const affectedNames = new Set(
      [...analysis.directlyAffected, ...analysis.indirectlyAffected].map((a) => a.entityName)
    );
    assert.ok(affectedNames.has('src/services/billing/index.ts'));
    assert.ok(affectedNames.has('src/ui/App.tsx'));
  });

  it('enforces owner-scoped Firestore rules for repositoryConnections, snapshots, and bounded chunks', () => {
    const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rulesText, /match \/repositoryConnections\/\{connectionId\}/);
    assert.match(rulesText, /match \/snapshots\/\{snapshotId\}/);
    assert.match(rulesText, /match \/chunks\/\{chunkId\}/);
    assert.match(rulesText, /data\.items\.size\(\) <= 100/);
    assert.match(rulesText, /existing\(\)\.ownerId == request\.auth\.uid/);
    assert.match(rulesText, /isRepoConnectionOwner\(connectionId\)/);
  });
});
