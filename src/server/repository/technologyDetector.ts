import path from 'node:path';
import type {
  DetectedTechnology,
  ExtractedImportRecord,
  IndexedSourceFile,
} from '../../types/repository';
import type { WorkspacePackageManifest } from './resolution/moduleResolver';

interface TechDetectionInput {
  files: IndexedSourceFile[];
  imports: ExtractedImportRecord[];
  manifests: WorkspacePackageManifest[];
}

interface FrameworkRule {
  id: string;
  name: string;
  category: DetectedTechnology['category'];
  packages: string[];
  configFiles?: RegExp[];
  importPrefixes?: string[];
}

const FRAMEWORK_RULES: FrameworkRule[] = [
  {
    id: 'tech_react',
    name: 'React',
    category: 'framework',
    packages: ['react', 'react-dom'],
    importPrefixes: ['react', 'react-dom'],
  },
  {
    id: 'tech_nextjs',
    name: 'Next.js',
    category: 'framework',
    packages: ['next'],
    configFiles: [/^next\.config\.(js|mjs|ts|cjs)$/i],
    importPrefixes: ['next'],
  },
  {
    id: 'tech_vite',
    name: 'Vite',
    category: 'build_tool',
    packages: ['vite'],
    configFiles: [/^vite\.config\.(js|mjs|ts|cjs)$/i],
    importPrefixes: ['vite'],
  },
  {
    id: 'tech_express',
    name: 'Express',
    category: 'framework',
    packages: ['express'],
    importPrefixes: ['express'],
  },
  {
    id: 'tech_firebase',
    name: 'Firebase',
    category: 'platform',
    packages: ['firebase', 'firebase-admin', 'firebase-functions'],
    configFiles: [/^firebase\.json$/i, /^firestore\.rules$/i],
    importPrefixes: ['firebase', 'firebase-admin'],
  },
  {
    id: 'tech_supabase',
    name: 'Supabase',
    category: 'platform',
    packages: ['@supabase/supabase-js', '@supabase/ssr'],
    importPrefixes: ['@supabase/supabase-js', '@supabase/ssr'],
  },
];

const UNSUPPORTED_LANG_SET = new Set([
  'Python',
  'Go',
  'Rust',
  'Java',
  'Kotlin',
  'Ruby',
  'PHP',
  'C#',
  'C++',
  'C',
  'Swift',
]);

/**
 * Deterministic evidence-based technology detector.
 * Strictly distinguishes declared dependencies, observed source usage, configuration files,
 * and file extension signals. Never infers frameworks from repository names.
 */
export function detectRepositoryTechnologies(input: TechDetectionInput): DetectedTechnology[] {
  const results: DetectedTechnology[] = [];
  const allPaths = input.files.map((f) => f.path);

  // 1. Supported source languages (evidence: indexed & parsed files)
  const langFiles = new Map<string, string[]>();
  for (const f of input.files) {
    if (f.skipReason === 'excluded_directory') continue;
    const list = langFiles.get(f.language) ?? [];
    list.push(f.path);
    langFiles.set(f.language, list);
  }

  for (const lang of ['TypeScript', 'TSX', 'JavaScript', 'JSX']) {
    const paths = langFiles.get(lang);
    if (paths && paths.length > 0) {
      results.push({
        id: `lang_${lang.toLowerCase()}`,
        name: lang,
        category: 'language',
        evidenceKind: 'file_extension_evidence',
        evidencePaths: paths.slice(0, 6),
        staticallyAnalysed: true,
        note: `${paths.length} ${lang} file(s) indexed; eligible files statically parsed via AST.`,
      });
    }
  }

  // 2. Node.js runtime evidence (package.json or node:* built-in imports)
  const nodeBuiltinEvidence = input.imports
    .filter((i) => i.resolutionStatus === 'node_builtin')
    .map((i) => i.sourceFilePath);
  if (nodeBuiltinEvidence.length > 0) {
    results.push({
      id: 'runtime_nodejs',
      name: 'Node.js',
      category: 'runtime',
      evidenceKind: 'observed_source_usage',
      evidencePaths: Array.from(new Set(nodeBuiltinEvidence)).slice(0, 6),
      staticallyAnalysed: true,
      note: 'Observed static imports of Node.js built-in modules in source files.',
    });
  } else if (input.manifests.length > 0) {
    results.push({
      id: 'runtime_nodejs',
      name: 'Node.js Ecosystem',
      category: 'runtime',
      evidenceKind: 'configuration_evidence',
      evidencePaths: input.manifests.map((m) => m.packageJsonPath).slice(0, 6),
      staticallyAnalysed: true,
      note: 'Detected package.json manifest(s); runtime execution not verified statically.',
    });
  }

  // 3. Frameworks, build tools, and platforms
  const declaredPkgLocations = new Map<string, string[]>();
  for (const manifest of input.manifests) {
    const combined = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    for (const pkgName of Object.keys(combined)) {
      const arr = declaredPkgLocations.get(pkgName) ?? [];
      arr.push(manifest.packageJsonPath);
      declaredPkgLocations.set(pkgName, arr);
    }
  }

  for (const rule of FRAMEWORK_RULES) {
    const observedFiles = new Set<string>();
    if (rule.importPrefixes) {
      for (const imp of input.imports) {
        if (!imp.specifier) continue;
        if (
          rule.importPrefixes.some(
            (prefix) => imp.specifier === prefix || imp.specifier!.startsWith(`${prefix}/`)
          )
        ) {
          observedFiles.add(imp.sourceFilePath);
        }
      }
    }

    const declaredFiles = new Set<string>();
    for (const pkg of rule.packages) {
      for (const p of declaredPkgLocations.get(pkg) ?? []) {
        declaredFiles.add(p);
      }
    }

    const configMatches = rule.configFiles
      ? allPaths.filter((p) => rule.configFiles!.some((rx) => rx.test(path.posix.basename(p))))
      : [];

    if (observedFiles.size > 0) {
      results.push({
        id: rule.id,
        name: rule.name,
        category: rule.category,
        evidenceKind: 'observed_source_usage',
        evidencePaths: Array.from(observedFiles).slice(0, 6),
        staticallyAnalysed: true,
        note: `Observed directly imported in ${observedFiles.size} source file(s)${
          declaredFiles.size > 0 ? ' and declared in package.json' : ''
        }.`,
      });
    } else if (configMatches.length > 0) {
      results.push({
        id: rule.id,
        name: rule.name,
        category: rule.category,
        evidenceKind: 'configuration_evidence',
        evidencePaths: configMatches.slice(0, 6),
        staticallyAnalysed: true,
        note: 'Detected via repository configuration file; no direct source import observed in parsed files.',
      });
    } else if (declaredFiles.size > 0) {
      results.push({
        id: rule.id,
        name: rule.name,
        category: rule.category,
        evidenceKind: 'declared_dependency',
        evidencePaths: Array.from(declaredFiles).slice(0, 6),
        staticallyAnalysed: true,
        note: 'Declared in package.json; static runtime usage was not observed in parsed source files.',
      });
    }
  }

  // 4. Package Managers (from lockfiles or workspace configs)
  const pmChecks: Array<{ id: string; name: string; files: string[] }> = [
    { id: 'pm_pnpm', name: 'pnpm', files: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'] },
    { id: 'pm_yarn', name: 'Yarn', files: ['yarn.lock', '.yarnrc.yml'] },
    { id: 'pm_bun', name: 'Bun', files: ['bun.lock', 'bun.lockb'] },
    { id: 'pm_npm', name: 'npm', files: ['package-lock.json', 'npm-shrinkwrap.json'] },
  ];
  for (const pm of pmChecks) {
    const matched = allPaths.filter((p) => pm.files.includes(path.posix.basename(p).toLowerCase()));
    if (matched.length > 0) {
      results.push({
        id: pm.id,
        name: pm.name,
        category: 'package_manager',
        evidenceKind: 'configuration_evidence',
        evidencePaths: matched.slice(0, 4),
        staticallyAnalysed: true,
        note: `Detected via ${matched.map((m) => path.posix.basename(m)).join(', ')}.`,
      });
    }
  }

  // 5. Monorepo structures
  const monorepoEvidence: string[] = [];
  for (const manifest of input.manifests) {
    if (manifest.workspacesPatterns.length > 0) {
      monorepoEvidence.push(manifest.packageJsonPath);
    }
  }
  for (const p of allPaths) {
    const base = path.posix.basename(p).toLowerCase();
    if (base === 'pnpm-workspace.yaml' || base === 'turbo.json' || base === 'lerna.json' || base === 'nx.json') {
      monorepoEvidence.push(p);
    }
  }
  if (monorepoEvidence.length > 0 || input.manifests.length > 1) {
    results.push({
      id: 'mono_workspace',
      name: 'Monorepo / Multi-Package Workspace',
      category: 'monorepo',
      evidenceKind: 'configuration_evidence',
      evidencePaths: Array.from(new Set([...monorepoEvidence, ...input.manifests.map((m) => m.packageJsonPath)])).slice(0, 6),
      staticallyAnalysed: true,
      note: `Detected ${input.manifests.length} package.json manifest(s) or workspace configuration files.`,
    });
  }

  // 6. Unsupported languages (detected honestly, explicitly marked not statically analysed)
  for (const [lang, paths] of langFiles.entries()) {
    if (UNSUPPORTED_LANG_SET.has(lang) && paths.length > 0) {
      results.push({
        id: `unsupported_${lang.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        name: lang,
        category: 'unsupported_language',
        evidenceKind: 'file_extension_evidence',
        evidencePaths: paths.slice(0, 6),
        staticallyAnalysed: false,
        note: `${paths.length} ${lang} file(s) detected. Not statically analysed in Phase 02.1 (JS/TS only).`,
      });
    }
  }

  return results;
}
