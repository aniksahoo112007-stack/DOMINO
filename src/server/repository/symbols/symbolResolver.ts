import type {
  CallSiteKind,
  CallSiteRecord,
  SymbolAnalysisLimits,
  SymbolRecord,
  SymbolReferenceRecord,
  SymbolRelationshipCategory,
  SymbolRelationshipType,
  SymbolResolutionStatus,
} from '../../../types/repository';
import type { StaticModuleResolver } from '../resolution/moduleResolver';
import { buildCommitPinnedPermalink } from './limits';
import {
  lookupLexicalBinding,
  type FileImportBinding,
  type FileSymbolExtractionResult,
} from './scopeAndSymbolExtractor';

export interface ExportResolutionResult {
  status: SymbolResolutionStatus;
  symbol?: SymbolRecord;
  targetFilePath?: string;
  namespaceTargetFilePath?: string;
  note?: string;
}

export interface ResolvedSymbolAnalysisData {
  symbols: SymbolRecord[];
  references: SymbolReferenceRecord[];
  callSites: CallSiteRecord[];
  omittedReferencesCount: number;
  omittedCallSitesCount: number;
  unresolvedModuleCount: number;
  unresolvedSymbolCount: number;
  ambiguousExportCount: number;
  limitHitReasons: string[];
}

const JS_BUILTIN_GLOBALS = new Set([
  'Array',
  'Object',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'BigInt',
  'Math',
  'Date',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Promise',
  'JSON',
  'Reflect',
  'Proxy',
  'Intl',
  'URL',
  'URLSearchParams',
  'AbortController',
  'AbortSignal',
  'Headers',
  'Request',
  'Response',
  'FormData',
  'Blob',
  'File',
  'TextEncoder',
  'TextDecoder',
  'Buffer',
  'Uint8Array',
  'Int32Array',
  'Float64Array',
  'console',
  'process',
  'globalThis',
  'window',
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'fetch',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURIComponent',
  'decodeURIComponent',
  'encodeURI',
  'decodeURI',
  'undefined',
  'NaN',
  'Infinity',
  'arguments',
  'module',
  'exports',
  'require',
  '__dirname',
  '__filename',
]);

const TS_BUILTIN_TYPES = new Set([
  'Partial',
  'Required',
  'Readonly',
  'Record',
  'Pick',
  'Omit',
  'Exclude',
  'Extract',
  'NonNullable',
  'Parameters',
  'ConstructorParameters',
  'ReturnType',
  'InstanceType',
  'Awaited',
  'Promise',
  'Array',
  'ReadonlyArray',
  'Map',
  'ReadonlyMap',
  'Set',
  'ReadonlySet',
  'WeakMap',
  'WeakSet',
  'Date',
  'RegExp',
  'Error',
  'Function',
  'Object',
  'Iterable',
  'Iterator',
  'AsyncIterable',
  'AsyncIterator',
  'Generator',
  'AsyncGenerator',
  'HTMLElement',
  'HTMLDivElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'Event',
  'MouseEvent',
  'KeyboardEvent',
  'AbortSignal',
  'AbortController',
  'RequestInit',
  'Response',
  'URL',
]);

function categoryForRelationship(
  rel: SymbolRelationshipType,
  isTypeOnly: boolean,
  resolutionStatus: SymbolResolutionStatus
): SymbolRelationshipCategory {
  if (
    resolutionStatus === 'unresolved_module' ||
    resolutionStatus === 'unresolved_symbol' ||
    resolutionStatus === 'ambiguous_export' ||
    resolutionStatus === 'dynamic_or_computed' ||
    resolutionStatus === 'unresolved_receiver'
  ) {
    return 'unresolved';
  }
  if (rel === 'declares' || rel === 'contains') return 'structural';
  if (rel === 'imports_symbol' || rel === 'exports_symbol' || rel === 're_exports_symbol') {
    return 'declaration';
  }
  if (rel === 'calls' || rel === 'constructs') return 'call';
  if (rel === 'implements' || rel === 'uses_type' || isTypeOnly) return 'type_system';
  return 'runtime_reference';
}

/**
 * Resolves cross-file exports, re-exports, barrels, CommonJS bindings, class inheritance,
 * scoped symbol references, and call sites deterministically with cycle protection and
 * zero global name-matching fallbacks.
 */
export function resolveRepositorySymbols(params: {
  repositoryFullName: string;
  commitSha: string;
  extractions: FileSymbolExtractionResult[];
  moduleResolver: StaticModuleResolver;
  limits: SymbolAnalysisLimits;
  startedAtMs: number;
  signal?: AbortSignal;
}): ResolvedSymbolAnalysisData {
  const { repositoryFullName, commitSha, extractions, moduleResolver, limits, startedAtMs } =
    params;

  const limitHitReasons: string[] = [];
  const extractionByPath = new Map<string, FileSymbolExtractionResult>();
  const symbolById = new Map<string, SymbolRecord>();
  const allSymbols: SymbolRecord[] = [];
  let symbolsCapHit = false;

  for (const ex of extractions) {
    extractionByPath.set(ex.filePath, ex);
    for (const sym of ex.symbols) {
      if (allSymbols.length >= limits.maxSymbolsPerScan) {
        symbolsCapHit = true;
        break;
      }
      allSymbols.push(sym);
      symbolById.set(sym.id, sym);
    }
  }
  if (symbolsCapHit) {
    limitHitReasons.push(`maxSymbolsPerScan (${limits.maxSymbolsPerScan}) reached.`);
  }

  // Merge class & object member lookup maps across files
  const classMembersByClassId = new Map<string, Map<string, SymbolRecord>>();
  const objectMembersByObjectId = new Map<string, Map<string, SymbolRecord>>();
  for (const ex of extractions) {
    for (const [k, v] of ex.classMembersByClassId.entries()) classMembersByClassId.set(k, v);
    for (const [k, v] of ex.objectMembersByObjectId.entries()) objectMembersByObjectId.set(k, v);
  }

  // Memoized module specifier resolution
  const modCache = new Map<string, ReturnType<StaticModuleResolver['resolve']>>();
  const resolveModuleSpec = (fromFile: string, spec: string) => {
    const key = `${fromFile}::${spec}`;
    const cached = modCache.get(key);
    if (cached) return cached;
    const res = moduleResolver.resolve(fromFile, spec);
    modCache.set(key, res);
    return res;
  };

  /**
   * Cycle-safe, depth-bounded export resolver across direct exports, aliased re-exports,
   * barrels, `export *`, and CommonJS exports.
   */
  const resolveExportedSymbol = (
    targetFilePath: string,
    exportName: string,
    depth: number,
    visited: Set<string>
  ): ExportResolutionResult => {
    if (depth > limits.maxReexportDepth) {
      return {
        status: 'unresolved_symbol',
        targetFilePath,
        note: `Re-export chain depth exceeded limit (${limits.maxReexportDepth}) while resolving "${exportName}" from "${targetFilePath}".`,
      };
    }

    const visitKey = `${targetFilePath}::${exportName}`;
    if (visited.has(visitKey)) {
      return {
        status: 'unresolved_symbol',
        targetFilePath,
        note: `Circular re-export detected while resolving "${exportName}" in "${targetFilePath}".`,
      };
    }
    visited.add(visitKey);

    const ex = extractionByPath.get(targetFilePath);
    if (!ex) {
      return {
        status: 'unresolved_module',
        targetFilePath,
        note: `Target module "${targetFilePath}" was not parsed in this scan (excluded, unsupported, or outside fetch limits).`,
      };
    }

    // 1. Direct named or default export in this file
    const directMatches = ex.exports.filter((e) => e.exportedName === exportName);
    if (directMatches.length > 0) {
      const first = directMatches[0];
      if (first.localSymbolId) {
        const sym = symbolById.get(first.localSymbolId);
        if (sym) {
          return { status: 'resolved_cross_file', symbol: sym, targetFilePath };
        }
      }
      if (first.reexportSpecifier) {
        const modRes = resolveModuleSpec(targetFilePath, first.reexportSpecifier);
        if (modRes.resolutionStatus === 'external_package') {
          return {
            status: 'external_package',
            note: `Re-exported from external package "${modRes.resolvedPackageName ?? first.reexportSpecifier}".`,
          };
        }
        if (modRes.resolutionStatus === 'node_builtin') {
          return {
            status: 'node_builtin',
            note: `Re-exported from Node.js built-in "${modRes.resolvedPackageName ?? first.reexportSpecifier}".`,
          };
        }
        if (modRes.resolutionStatus !== 'resolved_local' || !modRes.resolvedTargetPath) {
          return {
            status: 'unresolved_module',
            note:
              modRes.resolutionNote ??
              `Re-export target "${first.reexportSpecifier}" in "${targetFilePath}" could not be resolved.`,
          };
        }
        // `export * as ns from './mod'`
        if (first.reexportImportedName === '*') {
          return {
            status: 'resolved_cross_file',
            namespaceTargetFilePath: modRes.resolvedTargetPath,
            targetFilePath: modRes.resolvedTargetPath,
          };
        }
        return resolveExportedSymbol(
          modRes.resolvedTargetPath,
          first.reexportImportedName ?? exportName,
          depth + 1,
          visited
        );
      }
    }

    // 2. Wildcard `export * from '...'` traversal with ambiguity detection
    if (exportName !== 'default') {
      const starExports = ex.exports.filter(
        (e) => e.exportedName === '*' && Boolean(e.reexportSpecifier)
      );
      if (starExports.length > 0) {
        const foundSymbols = new Map<string, { symbol: SymbolRecord; targetFilePath: string }>();
        let sawUnresolvedModule = false;
        let sawAmbiguous = false;

        for (const star of starExports) {
          const modRes = resolveModuleSpec(targetFilePath, star.reexportSpecifier!);
          if (modRes.resolutionStatus !== 'resolved_local' || !modRes.resolvedTargetPath) {
            if (
              modRes.resolutionStatus === 'unresolved' ||
              modRes.resolutionStatus === 'ambiguous'
            ) {
              sawUnresolvedModule = true;
            }
            continue;
          }
          const branchVisited = new Set(visited);
          const sub = resolveExportedSymbol(
            modRes.resolvedTargetPath,
            exportName,
            depth + 1,
            branchVisited
          );
          if (sub.status === 'ambiguous_export') {
            sawAmbiguous = true;
          } else if (sub.status === 'resolved_cross_file' && sub.symbol) {
            foundSymbols.set(sub.symbol.id, {
              symbol: sub.symbol,
              targetFilePath: sub.symbol.filePath,
            });
          }
        }

        if (sawAmbiguous || foundSymbols.size > 1) {
          const candidates = Array.from(foundSymbols.values())
            .map((c) => `${c.symbol.filePath}:${c.symbol.name}`)
            .join(', ');
          return {
            status: 'ambiguous_export',
            targetFilePath,
            note: `Multiple wildcard re-exports in "${targetFilePath}" export "${exportName}" (${candidates || 'conflicting sources'}).`,
          };
        }

        if (foundSymbols.size === 1) {
          const only = Array.from(foundSymbols.values())[0];
          return {
            status: 'resolved_cross_file',
            symbol: only.symbol,
            targetFilePath: only.targetFilePath,
          };
        }

        if (sawUnresolvedModule) {
          return {
            status: 'unresolved_module',
            targetFilePath,
            note: `Wildcard re-export source in "${targetFilePath}" was unresolved while searching for "${exportName}".`,
          };
        }
      }
    }

    return {
      status: 'unresolved_symbol',
      targetFilePath,
      note: `Module "${targetFilePath}" was parsed but does not statically export "${exportName}".`,
    };
  };

  /**
   * Resolves an import binding (`import { a as b }`, `import def`, `import * as ns`, `require()`).
   */
  const resolveImportBinding = (
    fromFile: string,
    imp: FileImportBinding,
    memberAccessName?: string
  ): ExportResolutionResult => {
    const modRes = resolveModuleSpec(fromFile, imp.specifier);
    if (modRes.resolutionStatus === 'external_package') {
      return {
        status: 'external_package',
        note: `External package "${modRes.resolvedPackageName ?? imp.specifier}".`,
      };
    }
    if (modRes.resolutionStatus === 'node_builtin') {
      return {
        status: 'node_builtin',
        note: `Node.js built-in "${modRes.resolvedPackageName ?? imp.specifier}".`,
      };
    }
    if (modRes.resolutionStatus !== 'resolved_local' || !modRes.resolvedTargetPath) {
      return {
        status: 'unresolved_module',
        note: modRes.resolutionNote ?? `Module "${imp.specifier}" could not be resolved locally.`,
      };
    }

    const targetPath = modRes.resolvedTargetPath;
    if (!extractionByPath.has(targetPath)) {
      return {
        status: 'unresolved_module',
        targetFilePath: targetPath,
        note: `Resolved file "${targetPath}" was not parsed in this scan.`,
      };
    }

    // Namespace import (`import * as ns from './mod'`): resolve `ns.foo`
    if (imp.importKind === 'esm_namespace') {
      if (!memberAccessName) {
        return {
          status: 'resolved_cross_file',
          namespaceTargetFilePath: targetPath,
          targetFilePath: targetPath,
        };
      }
      return resolveExportedSymbol(targetPath, memberAccessName, 0, new Set());
    }

    // CommonJS default import (`const mod = require('./mod')`):
    // - If accessing `mod.foo`, check named CJS/ESM export `foo` first (or method on default class/object)
    if (imp.importKind === 'cjs_default' && memberAccessName) {
      const named = resolveExportedSymbol(targetPath, memberAccessName, 0, new Set());
      if (named.status === 'resolved_cross_file' && named.symbol) {
        return named;
      }
      const def = resolveExportedSymbol(targetPath, 'default', 0, new Set());
      if (def.status === 'resolved_cross_file' && def.symbol) {
        const clsMembers = classMembersByClassId.get(def.symbol.id);
        const staticMem = clsMembers?.get(`static:${memberAccessName}`) ?? clsMembers?.get(memberAccessName);
        if (staticMem) {
          return { status: 'resolved_cross_file', symbol: staticMem, targetFilePath: staticMem.filePath };
        }
        const objMembers = objectMembersByObjectId.get(def.symbol.id);
        const objMem = objMembers?.get(memberAccessName);
        if (objMem) {
          return { status: 'resolved_cross_file', symbol: objMem, targetFilePath: objMem.filePath };
        }
      }
      return named;
    }

    const resolved = resolveExportedSymbol(targetPath, imp.importedName, 0, new Set());
    // Handle namespace re-export (`export * as sub from './sub'` then `import { sub } from './barrel'; sub.fn()`)
    if (
      resolved.status === 'resolved_cross_file' &&
      !resolved.symbol &&
      resolved.namespaceTargetFilePath &&
      memberAccessName
    ) {
      return resolveExportedSymbol(
        resolved.namespaceTargetFilePath,
        memberAccessName,
        0,
        new Set()
      );
    }
    return resolved;
  };

  // Resolve class superclass map first so `super` & inherited `this.method()` work across files!
  const superClassByClassId = new Map<string, string>();
  const references: SymbolReferenceRecord[] = [];
  const callSites: CallSiteRecord[] = [];
  let omittedReferencesCount = 0;
  let omittedCallSitesCount = 0;
  let unresolvedModuleCount = 0;
  let unresolvedSymbolCount = 0;
  let ambiguousExportCount = 0;
  let refSeq = 0;
  let callSeq = 0;
  let refCapHit = false;
  let callCapHit = false;
  let timeCapHit = false;

  const trackUnresolvedCounter = (status: SymbolResolutionStatus) => {
    if (status === 'unresolved_module') unresolvedModuleCount += 1;
    else if (status === 'unresolved_symbol') unresolvedSymbolCount += 1;
    else if (status === 'ambiguous_export') ambiguousExportCount += 1;
  };

  const addReference = (record: Omit<SymbolReferenceRecord, 'id'>) => {
    if (references.length >= limits.maxReferencesPerScan) {
      omittedReferencesCount += 1;
      refCapHit = true;
      return;
    }
    refSeq += 1;
    references.push({ id: `sref_${refSeq}`, ...record });
  };

  const addCallSite = (record: Omit<CallSiteRecord, 'id'>) => {
    if (callSites.length >= limits.maxCallSitesPerScan) {
      omittedCallSitesCount += 1;
      callCapHit = true;
      return;
    }
    callSeq += 1;
    callSites.push({ id: `call_${callSeq}`, ...record });
  };

  // Helper to resolve a scoped identifier (+ optional member) to a SymbolRecord
  const resolveIdentifierInScope = (
    ex: FileSymbolExtractionResult,
    scopeId: string,
    name: string,
    memberName?: string
  ): ExportResolutionResult & { isLocal?: boolean; isAliasedImport?: boolean; isNamespaceImport?: boolean } => {
    const found = lookupLexicalBinding(ex.scopes, scopeId, name);
    if (!found) {
      return { status: 'unresolved_receiver' };
    }
    const { binding } = found;

    if (binding.bindingKind === 'symbol' && binding.symbolId) {
      const sym = symbolById.get(binding.symbolId);
      if (!sym) return { status: 'unresolved_symbol' };
      if (!memberName) {
        return { status: 'resolved_local', symbol: sym, targetFilePath: sym.filePath, isLocal: true };
      }
      // Static method on local class or method on local object literal
      const clsMem =
        classMembersByClassId.get(sym.id)?.get(`static:${memberName}`) ??
        classMembersByClassId.get(sym.id)?.get(memberName);
      if (clsMem) {
        return { status: 'resolved_local', symbol: clsMem, targetFilePath: clsMem.filePath, isLocal: true };
      }
      const objMem = objectMembersByObjectId.get(sym.id)?.get(memberName);
      if (objMem) {
        return { status: 'resolved_local', symbol: objMem, targetFilePath: objMem.filePath, isLocal: true };
      }
      // Instance method via `knownTypeRef` (`const svc = new OrderService(); svc.run()`)
      if (binding.knownTypeRef) {
        const clsRes = resolveIdentifierInScope(
          ex,
          binding.knownTypeRef.scopeId,
          binding.knownTypeRef.name
        );
        if (clsRes.symbol && clsRes.symbol.kind === 'class') {
          const method = findClassMethodInHierarchy(clsRes.symbol.id, memberName, false);
          if (method) {
            return {
              status: method.filePath === ex.filePath ? 'resolved_local' : 'resolved_cross_file',
              symbol: method,
              targetFilePath: method.filePath,
              isLocal: method.filePath === ex.filePath,
            };
          }
        }
      }
      return {
        status: 'unresolved_receiver',
        note: `Member "${name}.${memberName}" could not be resolved statically.`,
      };
    }

    if (binding.bindingKind === 'import' && binding.importBinding) {
      const imp = binding.importBinding;
      const isAliased =
        imp.importKind === 'esm_named' && imp.importedName !== imp.localName;
      const isNamespace = imp.importKind === 'esm_namespace';

      if (memberName && !isNamespace && imp.importKind !== 'cjs_default') {
        const baseRes = resolveImportBinding(ex.filePath, imp);
        if (baseRes.symbol) {
          const clsMem =
            classMembersByClassId.get(baseRes.symbol.id)?.get(`static:${memberName}`) ??
            classMembersByClassId.get(baseRes.symbol.id)?.get(memberName);
          if (clsMem) {
            return {
              status: 'resolved_cross_file',
              symbol: clsMem,
              targetFilePath: clsMem.filePath,
              isAliasedImport: isAliased,
            };
          }
          const objMem = objectMembersByObjectId.get(baseRes.symbol.id)?.get(memberName);
          if (objMem) {
            return {
              status: 'resolved_cross_file',
              symbol: objMem,
              targetFilePath: objMem.filePath,
              isAliasedImport: isAliased,
            };
          }
        }
        // Check namespace re-export (`export * as ns from './mod'`)
        if (baseRes.namespaceTargetFilePath) {
          const sub = resolveExportedSymbol(baseRes.namespaceTargetFilePath, memberName, 0, new Set());
          return { ...sub, isNamespaceImport: true };
        }
        if (
          baseRes.status === 'external_package' ||
          baseRes.status === 'node_builtin' ||
          baseRes.status === 'unresolved_module' ||
          baseRes.status === 'unresolved_symbol' ||
          baseRes.status === 'ambiguous_export'
        ) {
          return baseRes;
        }
        return {
          status: 'unresolved_receiver',
          note: `Member "${name}.${memberName}" on imported binding "${imp.importedName}" could not be statically resolved.`,
        };
      }

      const res = resolveImportBinding(ex.filePath, imp, memberName);
      return { ...res, isAliasedImport: isAliased, isNamespaceImport: isNamespace };
    }

    // Parameter or local unindexed variable: ONLY resolve member if it has a reliable knownTypeRef!
    if (
      (binding.bindingKind === 'parameter' || binding.bindingKind === 'local_unindexed') &&
      memberName &&
      binding.knownTypeRef
    ) {
      const clsRes = resolveIdentifierInScope(
        ex,
        binding.knownTypeRef.scopeId,
        binding.knownTypeRef.name
      );
      if (clsRes.symbol && clsRes.symbol.kind === 'class') {
        const method = findClassMethodInHierarchy(clsRes.symbol.id, memberName, false);
        if (method) {
          return {
            status: method.filePath === ex.filePath ? 'resolved_local' : 'resolved_cross_file',
            symbol: method,
            targetFilePath: method.filePath,
            isLocal: method.filePath === ex.filePath,
          };
        }
      }
    }

    if (binding.bindingKind === 'parameter') {
      return {
        status: 'unresolved_receiver',
        note: `Identifier "${name}" resolves to a function parameter (dynamic/callback value) and cannot be resolved statically.`,
      };
    }

    return {
      status: 'unresolved_receiver',
      note: `Identifier "${name}" resolves to a local binding without a statically known callable target.`,
    };
  };

  const findClassMethodInHierarchy = (
    classSymbolId: string,
    methodName: string,
    staticOnly: boolean
  ): SymbolRecord | null => {
    let curId: string | undefined = classSymbolId;
    const seen = new Set<string>();
    let depth = 0;
    while (curId && !seen.has(curId) && depth <= limits.maxResolutionDepth) {
      seen.add(curId);
      depth += 1;
      const members = classMembersByClassId.get(curId);
      if (members) {
        const hit = staticOnly
          ? members.get(`static:${methodName}`)
          : members.get(methodName) ?? members.get(`static:${methodName}`);
        if (hit) return hit;
      }
      curId = superClassByClassId.get(curId);
    }
    return null;
  };

  // Phase A: Resolve class heritage (`extends` and `implements`) across all files
  for (const ex of extractions) {
    for (const h of ex.heritage) {
      const res = h.qualifierName
        ? resolveIdentifierInScope(ex, h.scopeId, h.qualifierName, h.targetName)
        : resolveIdentifierInScope(ex, h.scopeId, h.targetName);

      if (h.relationType === 'extends' && res.symbol && res.symbol.kind === 'class') {
        superClassByClassId.set(h.classSymbolId, res.symbol.id);
      }

      const relType: SymbolRelationshipType = h.relationType;
      const isTypeOnly = h.relationType === 'implements';
      const status: SymbolResolutionStatus = res.symbol
        ? res.symbol.filePath === ex.filePath
          ? 'resolved_local'
          : 'resolved_cross_file'
        : res.status;

      if (status !== 'external_package' && status !== 'node_builtin') {
        trackUnresolvedCounter(status);
        addReference({
          sourceFilePath: ex.filePath,
          sourceSymbolId: h.classSymbolId,
          targetSymbolId: res.symbol?.id ?? null,
          targetName: h.qualifierName ? `${h.qualifierName}.${h.targetName}` : h.targetName,
          targetFilePath: res.symbol?.filePath ?? res.targetFilePath,
          relationshipType: relType,
          category: categoryForRelationship(relType, isTypeOnly, status),
          isTypeOnly,
          resolutionStatus: status,
          resolutionNote: res.note,
          startLine: h.startLine,
          endLine: h.endLine,
          startColumn: h.startColumn,
          excerpt: h.excerpt,
          githubPermalink: buildCommitPinnedPermalink(
            repositoryFullName,
            commitSha,
            ex.filePath,
            h.startLine,
            h.endLine
          ),
        });
      }
    }
  }

  // Phase B: Record import/re-export symbol resolution diagnostics, scoped references, and call sites
  for (const ex of extractions) {
    if (params.signal?.aborted) break;
    if (Date.now() - startedAtMs > limits.maxAnalysisDurationMs) {
      timeCapHit = true;
      break;
    }

    // B1: Import bindings (`imports_symbol`)
    for (const imp of ex.imports) {
      if (imp.importKind === 'esm_namespace') {
        const modRes = resolveModuleSpec(ex.filePath, imp.specifier);
        if (modRes.resolutionStatus === 'unresolved' || modRes.resolutionStatus === 'ambiguous') {
          trackUnresolvedCounter('unresolved_module');
          addReference({
            sourceFilePath: ex.filePath,
            sourceSymbolId: null,
            targetSymbolId: null,
            targetName: `* as ${imp.localName}`,
            relationshipType: 'imports_symbol',
            category: 'unresolved',
            isTypeOnly: imp.isTypeOnly,
            resolutionStatus: 'unresolved_module',
            resolutionNote: modRes.resolutionNote,
            startLine: imp.startLine,
            endLine: imp.endLine,
            startColumn: imp.startColumn,
            excerpt: imp.excerpt,
            githubPermalink: buildCommitPinnedPermalink(
              repositoryFullName,
              commitSha,
              ex.filePath,
              imp.startLine,
              imp.endLine
            ),
          });
        }
        continue;
      }

      const res = resolveImportBinding(ex.filePath, imp);
      if (res.status === 'external_package' || res.status === 'node_builtin') continue;

      trackUnresolvedCounter(res.status);
      addReference({
        sourceFilePath: ex.filePath,
        sourceSymbolId: null,
        targetSymbolId: res.symbol?.id ?? null,
        targetName: imp.importedName === 'default' ? `default (${imp.localName})` : imp.importedName,
        targetFilePath: res.symbol?.filePath ?? res.targetFilePath,
        relationshipType: 'imports_symbol',
        category: categoryForRelationship('imports_symbol', imp.isTypeOnly, res.status),
        isTypeOnly: imp.isTypeOnly,
        resolutionStatus: res.status,
        resolutionNote: res.note,
        startLine: imp.startLine,
        endLine: imp.endLine,
        startColumn: imp.startColumn,
        excerpt: imp.excerpt,
        githubPermalink: buildCommitPinnedPermalink(
          repositoryFullName,
          commitSha,
          ex.filePath,
          imp.startLine,
          imp.endLine
        ),
      });
    }

    // B2: Re-export entries (`re_exports_symbol`)
    for (const exp of ex.exports) {
      if (!exp.reexportSpecifier || exp.exportedName === '*') continue;
      const modRes = resolveModuleSpec(ex.filePath, exp.reexportSpecifier);
      if (modRes.resolutionStatus === 'external_package' || modRes.resolutionStatus === 'node_builtin') {
        continue;
      }
      if (modRes.resolutionStatus !== 'resolved_local' || !modRes.resolvedTargetPath) {
        trackUnresolvedCounter('unresolved_module');
        addReference({
          sourceFilePath: ex.filePath,
          sourceSymbolId: null,
          targetSymbolId: null,
          targetName: exp.exportedName,
          relationshipType: 're_exports_symbol',
          category: 'unresolved',
          isTypeOnly: exp.isTypeOnly,
          resolutionStatus: 'unresolved_module',
          resolutionNote: modRes.resolutionNote,
          startLine: exp.startLine,
          endLine: exp.endLine,
          startColumn: exp.startColumn,
          excerpt: exp.excerpt,
          githubPermalink: buildCommitPinnedPermalink(
            repositoryFullName,
            commitSha,
            ex.filePath,
            exp.startLine,
            exp.endLine
          ),
        });
        continue;
      }
      if (exp.reexportImportedName && exp.reexportImportedName !== '*') {
        const resolved = resolveExportedSymbol(
          modRes.resolvedTargetPath,
          exp.reexportImportedName,
          0,
          new Set()
        );
        trackUnresolvedCounter(resolved.status);
        addReference({
          sourceFilePath: ex.filePath,
          sourceSymbolId: null,
          targetSymbolId: resolved.symbol?.id ?? null,
          targetName: exp.exportedName,
          targetFilePath: resolved.symbol?.filePath ?? resolved.targetFilePath,
          relationshipType: 're_exports_symbol',
          category: categoryForRelationship('re_exports_symbol', exp.isTypeOnly, resolved.status),
          isTypeOnly: exp.isTypeOnly,
          resolutionStatus: resolved.status,
          resolutionNote: resolved.note,
          startLine: exp.startLine,
          endLine: exp.endLine,
          startColumn: exp.startColumn,
          excerpt: exp.excerpt,
          githubPermalink: buildCommitPinnedPermalink(
            repositoryFullName,
            commitSha,
            ex.filePath,
            exp.startLine,
            exp.endLine
          ),
        });
      }
    }

    // B3: Non-call scoped references & type references
    for (const ref of ex.references) {
      if (
        !ref.memberPropertyName &&
        ((!ref.isTypeOnly && JS_BUILTIN_GLOBALS.has(ref.identifierName)) ||
          (ref.isTypeOnly && TS_BUILTIN_TYPES.has(ref.identifierName)))
      ) {
        // Still allow shadowed user symbols with the same name as a built-in!
        const shadowCheck = lookupLexicalBinding(ex.scopes, ref.scopeId, ref.identifierName);
        if (!shadowCheck) continue;
      }

      const found = lookupLexicalBinding(ex.scopes, ref.scopeId, ref.identifierName);
      if (!found) continue; // Unknown global / property identifier — do not noise-pollute or falsely guess

      if (
        found.binding.bindingKind === 'parameter' ||
        found.binding.bindingKind === 'catch_param' ||
        found.binding.bindingKind === 'local_unindexed'
      ) {
        continue; // Shadowed by local param/var — correctly NOT linked to outer/global symbol!
      }

      const res = resolveIdentifierInScope(
        ex,
        ref.scopeId,
        ref.identifierName,
        ref.memberPropertyName
      );
      if (res.status === 'external_package' || res.status === 'node_builtin') continue;

      if (res.symbol) {
        // Avoid self-referential noise when an export or initializer touches itself on the same declaration line
        if (
          res.symbol.id === ref.sourceSymbolId &&
          ref.startLine === res.symbol.startLine &&
          !ref.isTypeOnly
        ) {
          continue;
        }
        const relType: SymbolRelationshipType =
          ref.isTypeOnly || res.symbol.isTypeOnly ? 'uses_type' : 'references';
        const isTypeOnly = ref.isTypeOnly || res.symbol.isTypeOnly;
        const status: SymbolResolutionStatus =
          res.symbol.filePath === ex.filePath ? 'resolved_local' : 'resolved_cross_file';

        addReference({
          sourceFilePath: ex.filePath,
          sourceSymbolId: ref.sourceSymbolId,
          targetSymbolId: res.symbol.id,
          targetName: res.symbol.qualifiedName,
          targetFilePath: res.symbol.filePath,
          relationshipType: relType,
          category: categoryForRelationship(relType, isTypeOnly, status),
          isTypeOnly,
          resolutionStatus: status,
          startLine: ref.startLine,
          endLine: ref.endLine,
          startColumn: ref.startColumn,
          excerpt: ref.excerpt,
          githubPermalink: buildCommitPinnedPermalink(
            repositoryFullName,
            commitSha,
            ex.filePath,
            ref.startLine,
            ref.endLine
          ),
        });
      } else if (
        res.status === 'unresolved_symbol' ||
        res.status === 'ambiguous_export' ||
        res.status === 'unresolved_module'
      ) {
        trackUnresolvedCounter(res.status);
        addReference({
          sourceFilePath: ex.filePath,
          sourceSymbolId: ref.sourceSymbolId,
          targetSymbolId: null,
          targetName: ref.memberPropertyName
            ? `${ref.identifierName}.${ref.memberPropertyName}`
            : ref.identifierName,
          targetFilePath: res.targetFilePath,
          relationshipType: ref.isTypeOnly ? 'uses_type' : 'references',
          category: 'unresolved',
          isTypeOnly: ref.isTypeOnly,
          resolutionStatus: res.status,
          resolutionNote: res.note,
          startLine: ref.startLine,
          endLine: ref.endLine,
          startColumn: ref.startColumn,
          excerpt: ref.excerpt,
          githubPermalink: buildCommitPinnedPermalink(
            repositoryFullName,
            commitSha,
            ex.filePath,
            ref.startLine,
            ref.endLine
          ),
        });
      }
    }

    // B4: Call sites (local, imported, aliased, namespace, static, constructor, this, super, instance, dynamic)
    for (const call of ex.callSites) {
      const permalink = buildCommitPinnedPermalink(
        repositoryFullName,
        commitSha,
        ex.filePath,
        call.startLine,
        call.endLine
      );

      if (call.calleeKind === 'dynamic_or_computed') {
        addCallSite({
          sourceFilePath: ex.filePath,
          callerSymbolId: call.callerSymbolId,
          calleeSymbolId: null,
          calleeName: call.calleeExpression,
          calleeExpression: call.calleeExpression,
          callKind: 'dynamic_or_unknown',
          isOptional: call.isOptional,
          isAwaited: call.isAwaited,
          isConditional: call.isConditional,
          isConstructor: call.isConstructor,
          resolutionStatus: 'dynamic_or_computed',
          resolutionNote:
            'Dynamic, computed, or chained call expression cannot be statically resolved.',
          startLine: call.startLine,
          endLine: call.endLine,
          startColumn: call.startColumn,
          excerpt: call.excerpt,
          githubPermalink: permalink,
        });
        continue;
      }

      if (call.calleeKind === 'this_member' && call.propertyName) {
        const target = call.enclosingClassSymbolId
          ? findClassMethodInHierarchy(call.enclosingClassSymbolId, call.propertyName, false)
          : null;
        if (target) {
          addCallSite({
            sourceFilePath: ex.filePath,
            callerSymbolId: call.callerSymbolId,
            calleeSymbolId: target.id,
            calleeName: target.qualifiedName,
            calleeExpression: call.calleeExpression,
            targetFilePath: target.filePath,
            callKind: 'this_method',
            isOptional: call.isOptional,
            isAwaited: call.isAwaited,
            isConditional: call.isConditional,
            isConstructor: call.isConstructor,
            resolutionStatus:
              target.filePath === ex.filePath ? 'resolved_local' : 'resolved_cross_file',
            startLine: call.startLine,
            endLine: call.endLine,
            startColumn: call.startColumn,
            excerpt: call.excerpt,
            githubPermalink: permalink,
          });
        } else {
          addCallSite({
            sourceFilePath: ex.filePath,
            callerSymbolId: call.callerSymbolId,
            calleeSymbolId: null,
            calleeName: call.calleeExpression,
            calleeExpression: call.calleeExpression,
            callKind: 'this_method',
            isOptional: call.isOptional,
            isAwaited: call.isAwaited,
            isConditional: call.isConditional,
            isConstructor: call.isConstructor,
            resolutionStatus: 'unresolved_receiver',
            resolutionNote: `Could not statically resolve "this.${call.propertyName}" in enclosing class hierarchy.`,
            startLine: call.startLine,
            endLine: call.endLine,
            startColumn: call.startColumn,
            excerpt: call.excerpt,
            githubPermalink: permalink,
          });
        }
        continue;
      }

      if (call.calleeKind === 'super_direct' || call.calleeKind === 'super_member') {
        const superClassId = call.enclosingClassSymbolId
          ? superClassByClassId.get(call.enclosingClassSymbolId)
          : undefined;
        let target: SymbolRecord | null = null;
        if (superClassId) {
          if (call.calleeKind === 'super_direct') {
            target =
              findClassMethodInHierarchy(superClassId, 'constructor', false) ??
              symbolById.get(superClassId) ??
              null;
          } else if (call.propertyName) {
            target = findClassMethodInHierarchy(superClassId, call.propertyName, false);
          }
        }
        addCallSite({
          sourceFilePath: ex.filePath,
          callerSymbolId: call.callerSymbolId,
          calleeSymbolId: target?.id ?? null,
          calleeName: target?.qualifiedName ?? call.calleeExpression,
          calleeExpression: call.calleeExpression,
          targetFilePath: target?.filePath,
          callKind: 'super_call',
          isOptional: call.isOptional,
          isAwaited: call.isAwaited,
          isConditional: call.isConditional,
          isConstructor: call.calleeKind === 'super_direct',
          resolutionStatus: target
            ? target.filePath === ex.filePath
              ? 'resolved_local'
              : 'resolved_cross_file'
            : 'unresolved_receiver',
          resolutionNote: target
            ? undefined
            : 'Superclass target was external or could not be statically resolved.',
          startLine: call.startLine,
          endLine: call.endLine,
          startColumn: call.startColumn,
          excerpt: call.excerpt,
          githubPermalink: permalink,
        });
        continue;
      }

      if (call.calleeKind === 'identifier' && call.baseName) {
        const found = lookupLexicalBinding(ex.scopes, call.scopeId, call.baseName);
        if (!found && JS_BUILTIN_GLOBALS.has(call.baseName)) {
          // Skip ubiquitous JS global calls (`parseInt`, `setTimeout`, `Error`, etc.) from unresolved noise
          continue;
        }

        const res = resolveIdentifierInScope(ex, call.scopeId, call.baseName);
        if (res.status === 'external_package' || res.status === 'node_builtin') continue;

        let targetSymbol = res.symbol;
        let callKind: CallSiteKind = call.isConstructor
          ? 'constructor'
          : res.isAliasedImport
            ? 'aliased_import'
            : res.isLocal
              ? 'direct_local'
              : res.symbol
                ? 'imported'
                : 'dynamic_or_unknown';

        // If `new ClassName()`, prefer its explicit constructor symbol when declared, else the class symbol
        if (call.isConstructor && targetSymbol?.kind === 'class') {
          const ctor = findClassMethodInHierarchy(targetSymbol.id, 'constructor', false);
          if (ctor) targetSymbol = ctor;
        }

        const status: SymbolResolutionStatus = targetSymbol
          ? targetSymbol.filePath === ex.filePath
            ? 'resolved_local'
            : 'resolved_cross_file'
          : res.status;

        trackUnresolvedCounter(status);
        addCallSite({
          sourceFilePath: ex.filePath,
          callerSymbolId: call.callerSymbolId,
          calleeSymbolId: targetSymbol?.id ?? null,
          calleeName: targetSymbol?.qualifiedName ?? call.baseName,
          calleeExpression: call.calleeExpression,
          targetFilePath: targetSymbol?.filePath ?? res.targetFilePath,
          callKind,
          isOptional: call.isOptional,
          isAwaited: call.isAwaited,
          isConditional: call.isConditional,
          isConstructor: call.isConstructor,
          resolutionStatus: status,
          resolutionNote: targetSymbol ? undefined : res.note,
          startLine: call.startLine,
          endLine: call.endLine,
          startColumn: call.startColumn,
          excerpt: call.excerpt,
          githubPermalink: permalink,
        });
        continue;
      }

      if (call.calleeKind === 'member_identifier' && call.baseName && call.propertyName) {
        const found = lookupLexicalBinding(ex.scopes, call.scopeId, call.baseName);
        if (!found && JS_BUILTIN_GLOBALS.has(call.baseName)) {
          // Skip `console.log`, `Math.max`, `JSON.parse`, `Object.keys`, `Promise.all`, etc.
          continue;
        }

        const res = resolveIdentifierInScope(ex, call.scopeId, call.baseName, call.propertyName);
        if (res.status === 'external_package' || res.status === 'node_builtin') continue;

        let targetSymbol = res.symbol;
        if (call.isConstructor && targetSymbol?.kind === 'class') {
          const ctor = findClassMethodInHierarchy(targetSymbol.id, 'constructor', false);
          if (ctor) targetSymbol = ctor;
        }

        let callKind: CallSiteKind = 'dynamic_or_unknown';
        if (call.isConstructor) {
          callKind = 'constructor';
        } else if (res.isNamespaceImport) {
          callKind = 'namespace_member';
        } else if (targetSymbol?.kind === 'static_method') {
          callKind = 'static_method';
        } else if (targetSymbol?.kind === 'method' || targetSymbol?.kind === 'object_method') {
          callKind = 'instance_method';
        } else if (targetSymbol) {
          callKind = targetSymbol.filePath === ex.filePath ? 'direct_local' : 'imported';
        }

        const status: SymbolResolutionStatus = targetSymbol
          ? targetSymbol.filePath === ex.filePath
            ? 'resolved_local'
            : 'resolved_cross_file'
          : res.status;

        trackUnresolvedCounter(status);
        addCallSite({
          sourceFilePath: ex.filePath,
          callerSymbolId: call.callerSymbolId,
          calleeSymbolId: targetSymbol?.id ?? null,
          calleeName: targetSymbol?.qualifiedName ?? call.calleeExpression,
          calleeExpression: call.calleeExpression,
          targetFilePath: targetSymbol?.filePath ?? res.targetFilePath,
          callKind,
          isOptional: call.isOptional,
          isAwaited: call.isAwaited,
          isConditional: call.isConditional,
          isConstructor: call.isConstructor,
          resolutionStatus: status,
          resolutionNote: targetSymbol
            ? undefined
            : res.note ??
              `Receiver "${call.baseName}" could not be statically resolved for ".${call.propertyName}()".`,
          startLine: call.startLine,
          endLine: call.endLine,
          startColumn: call.startColumn,
          excerpt: call.excerpt,
          githubPermalink: permalink,
        });
      }
    }
  }

  if (refCapHit) {
    limitHitReasons.push(`maxReferencesPerScan (${limits.maxReferencesPerScan}) reached.`);
  }
  if (callCapHit) {
    limitHitReasons.push(`maxCallSitesPerScan (${limits.maxCallSitesPerScan}) reached.`);
  }
  if (timeCapHit) {
    limitHitReasons.push(`maxAnalysisDurationMs (${limits.maxAnalysisDurationMs} ms) reached.`);
  }

  return {
    symbols: allSymbols,
    references,
    callSites,
    omittedReferencesCount,
    omittedCallSitesCount,
    unresolvedModuleCount,
    unresolvedSymbolCount,
    ambiguousExportCount,
    limitHitReasons,
  };
}
