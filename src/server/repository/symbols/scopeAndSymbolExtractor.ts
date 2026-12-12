import type {
  CallSiteKind,
  LexicalScopeKind,
  SymbolAnalysisLimits,
  SymbolKind,
  SymbolRecord,
} from '../../../types/repository';
import {
  buildCommitPinnedPermalink,
  buildSafeCodeExcerpt,
  buildStableSymbolId,
} from './limits';

export interface AstNode {
  type: string;
  start?: number | null;
  end?: number | null;
  loc?: {
    start?: { line: number; column: number };
    end?: { line: number; column: number };
  } | null;
  [key: string]: unknown;
}

export interface ScopeBinding {
  name: string;
  bindingKind: 'symbol' | 'parameter' | 'import' | 'catch_param' | 'local_unindexed';
  symbolId?: string;
  symbolKind?: SymbolKind;
  isTypeOnly?: boolean;
  importBinding?: FileImportBinding;
  /** Reliable static class/type reference inferred from `new ClassName()` or `: ClassName` */
  knownTypeRef?: {
    name: string;
    scopeId: string;
    sourceKind: 'instantiation' | 'type_annotation';
  };
}

export interface LexicalScope {
  id: string;
  filePath: string;
  kind: LexicalScopeKind;
  parentScopeId: string | null;
  ownerSymbolId: string | null;
  enclosingClassSymbolId: string | null;
  bindings: Map<string, ScopeBinding>;
  startLine: number;
  endLine: number;
}

export interface FileImportBinding {
  localName: string;
  importedName: string; // 'default', '*', or named export
  specifier: string;
  importKind: 'esm_named' | 'esm_default' | 'esm_namespace' | 'cjs_default' | 'cjs_named';
  isTypeOnly: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface FileExportEntry {
  exportedName: string; // 'default', '*', or named
  localName?: string;
  localSymbolId?: string;
  reexportSpecifier?: string;
  reexportImportedName?: string; // '*' for `export *`, or original name
  isTypeOnly: boolean;
  isCommonJs: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface RawHeritageRelation {
  classSymbolId: string;
  relationType: 'extends' | 'implements';
  targetName: string;
  qualifierName?: string; // for `ns.BaseClass`
  scopeId: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface RawReferenceSite {
  sourceFilePath: string;
  sourceSymbolId: string | null;
  scopeId: string;
  identifierName: string;
  memberPropertyName?: string;
  isTypeOnly: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface RawCallSite {
  sourceFilePath: string;
  callerSymbolId: string | null;
  enclosingClassSymbolId: string | null;
  scopeId: string;
  calleeKind:
    | 'identifier'
    | 'member_identifier'
    | 'this_member'
    | 'super_direct'
    | 'super_member'
    | 'dynamic_or_computed';
  baseName?: string;
  propertyName?: string;
  calleeExpression: string;
  isOptional: boolean;
  isAwaited: boolean;
  isConditional: boolean;
  isConstructor: boolean;
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface FileSymbolExtractionResult {
  filePath: string;
  lineCount: number;
  symbols: SymbolRecord[];
  omittedSymbolsCount: number;
  scopes: Map<string, LexicalScope>;
  rootScopeId: string;
  imports: FileImportBinding[];
  exports: FileExportEntry[];
  heritage: RawHeritageRelation[];
  references: RawReferenceSite[];
  callSites: RawCallSite[];
  classMembersByClassId: Map<string, Map<string, SymbolRecord>>;
  objectMembersByObjectId: Map<string, Map<string, SymbolRecord>>;
}

function getLoc(node: AstNode | null | undefined, lineCount: number) {
  const rawStart = node?.loc?.start?.line ?? 1;
  const rawEnd = node?.loc?.end?.line ?? rawStart;
  const startLine = Math.min(Math.max(1, rawStart), Math.max(1, lineCount));
  const endLine = Math.min(Math.max(startLine, rawEnd), Math.max(1, lineCount));
  const startColumn = (node?.loc?.start?.column ?? 0) + 1;
  const endColumn = (node?.loc?.end?.column ?? 0) + 1;
  const startOffset = typeof node?.start === 'number' ? node.start : startLine * 1000 + startColumn;
  return { startLine, endLine, startColumn, endColumn, startOffset };
}

function getStaticString(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === 'StringLiteral' && typeof node.value === 'string') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const q = node.quasis[0] as { value?: { cooked?: string; raw?: string } };
    return q?.value?.cooked ?? q?.value?.raw ?? null;
  }
  return null;
}

function getPropertyKeyName(node: AstNode | null | undefined, computed?: boolean): string | null {
  if (!node) return null;
  if (!computed && node.type === 'Identifier' && typeof node.name === 'string') {
    return node.name;
  }
  if (!computed && node.type === 'PrivateName') {
    const id = node.id as AstNode | undefined;
    return typeof id?.name === 'string' ? `#${id.name}` : null;
  }
  if (node.type === 'StringLiteral' && typeof node.value === 'string') {
    return node.value;
  }
  return null;
}

function extractSimpleTypeName(typeAnnotation: AstNode | null | undefined): string | null {
  if (!typeAnnotation) return null;
  const inner =
    typeAnnotation.type === 'TSTypeAnnotation'
      ? (typeAnnotation.typeAnnotation as AstNode | undefined)
      : typeAnnotation;
  if (!inner) return null;
  if (inner.type === 'TSTypeReference') {
    const tn = inner.typeName as AstNode | undefined;
    if (tn?.type === 'Identifier' && typeof tn.name === 'string') {
      return tn.name;
    }
  }
  if (inner.type === 'TSUnionType' && Array.isArray(inner.types)) {
    const nonNullish = (inner.types as AstNode[]).filter(
      (t) =>
        t.type !== 'TSNullKeyword' &&
        t.type !== 'TSUndefinedKeyword' &&
        t.type !== 'TSVoidKeyword'
    );
    if (nonNullish.length === 1) {
      return extractSimpleTypeName(nonNullish[0]);
    }
  }
  return null;
}

function extractInstantiatedClassName(init: AstNode | null | undefined): string | null {
  if (!init) return null;
  if (init.type === 'NewExpression') {
    const callee = init.callee as AstNode | undefined;
    if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
      return callee.name;
    }
  }
  if (init.type === 'TSAsExpression' || init.type === 'TSSatisfiesExpression') {
    const fromType = extractSimpleTypeName(init.typeAnnotation as AstNode | undefined);
    if (fromType) return fromType;
    return extractInstantiatedClassName(init.expression as AstNode | undefined);
  }
  return null;
}

function summarizeParamNames(params: AstNode[] | undefined): string {
  if (!Array.isArray(params) || params.length === 0) return '';
  const names: string[] = [];
  for (const p of params.slice(0, 5)) {
    if (p.type === 'Identifier' && typeof p.name === 'string') {
      names.push(p.name);
    } else if (p.type === 'AssignmentPattern') {
      const left = p.left as AstNode | undefined;
      if (left?.type === 'Identifier' && typeof left.name === 'string') names.push(`${left.name}?`);
      else names.push('arg');
    } else if (p.type === 'RestElement') {
      const arg = p.argument as AstNode | undefined;
      names.push(`...${typeof arg?.name === 'string' ? arg.name : 'args'}`);
    } else if (p.type === 'TSParameterProperty') {
      const inner = p.parameter as AstNode | undefined;
      if (inner?.type === 'Identifier' && typeof inner.name === 'string') names.push(inner.name);
      else names.push('prop');
    } else if (p.type === 'ObjectPattern') {
      names.push('{...}');
    } else if (p.type === 'ArrayPattern') {
      names.push('[...]');
    }
  }
  if (params.length > 5) names.push('...');
  return names.join(', ');
}

function summarizeCalleeExpression(callee: AstNode | null | undefined): string {
  if (!callee) return '<unknown>';
  if (callee.type === 'Identifier' && typeof callee.name === 'string') return callee.name;
  if (callee.type === 'ThisExpression') return 'this';
  if (callee.type === 'Super') return 'super';
  if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
    const obj = summarizeCalleeExpression(callee.object as AstNode | undefined);
    const prop = callee.computed
      ? `[${summarizeCalleeExpression(callee.property as AstNode | undefined)}]`
      : `.${getPropertyKeyName(callee.property as AstNode | undefined, false) ?? '<prop>'}`;
    return `${obj}${prop}`.slice(0, 90);
  }
  if (callee.type === 'CallExpression' || callee.type === 'OptionalCallExpression') {
    return `${summarizeCalleeExpression(callee.callee as AstNode | undefined)}()`.slice(0, 90);
  }
  return `<${callee.type}>`;
}

function collectPatternBindings(
  pattern: AstNode | null | undefined,
  out: Array<{ name: string; node: AstNode; typeAnnotation?: AstNode | null }>
): void {
  if (!pattern) return;
  if (pattern.type === 'Identifier' && typeof pattern.name === 'string') {
    out.push({
      name: pattern.name,
      node: pattern,
      typeAnnotation: (pattern.typeAnnotation as AstNode | null | undefined) ?? null,
    });
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectPatternBindings(pattern.left as AstNode | undefined, out);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectPatternBindings(pattern.argument as AstNode | undefined, out);
    return;
  }
  if (pattern.type === 'TSParameterProperty') {
    collectPatternBindings(pattern.parameter as AstNode | undefined, out);
    return;
  }
  if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
    for (const prop of pattern.properties as AstNode[]) {
      if (prop.type === 'RestElement') {
        collectPatternBindings(prop.argument as AstNode | undefined, out);
      } else if (prop.type === 'ObjectProperty') {
        collectPatternBindings(prop.value as AstNode | undefined, out);
      }
    }
    return;
  }
  if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
    for (const el of pattern.elements as Array<AstNode | null>) {
      if (el) collectPatternBindings(el, out);
    }
  }
}

export function lookupLexicalBinding(
  scopes: Map<string, LexicalScope>,
  startScopeId: string,
  name: string
): { binding: ScopeBinding; scope: LexicalScope } | null {
  let currentId: string | null = startScopeId;
  let guard = 0;
  while (currentId && guard < 128) {
    guard += 1;
    const scope = scopes.get(currentId);
    if (!scope) break;
    const found = scope.bindings.get(name);
    if (found) {
      return { binding: found, scope };
    }
    currentId = scope.parentScopeId;
  }
  return null;
}

/**
 * Extracts symbols, lexical scopes, imports, exports, CommonJS bindings, class heritage,
 * scoped references, and call sites from a single parsed Babel AST Program.
 * Strictly deterministic; performs zero global name guessing.
 */
export function extractFileSymbolsAndScopes(params: {
  repositoryFullName: string;
  commitSha: string;
  filePath: string;
  sourceCode: string;
  astProgram: unknown;
  limits: SymbolAnalysisLimits;
}): FileSymbolExtractionResult {
  const { repositoryFullName, commitSha, filePath, sourceCode, limits } = params;
  const program = params.astProgram as AstNode;
  const lines = sourceCode.split(/\r?\n/);
  const lineCount = Math.max(1, lines.length);

  const scopes = new Map<string, LexicalScope>();
  const symbols: SymbolRecord[] = [];
  const symbolsById = new Map<string, SymbolRecord>();
  const imports: FileImportBinding[] = [];
  const exportsList: FileExportEntry[] = [];
  const heritage: RawHeritageRelation[] = [];
  const references: RawReferenceSite[] = [];
  const callSites: RawCallSite[] = [];
  const classMembersByClassId = new Map<string, Map<string, SymbolRecord>>();
  const objectMembersByObjectId = new Map<string, Map<string, SymbolRecord>>();

  let scopeSeq = 0;
  let omittedSymbolsCount = 0;

  const createScope = (
    kind: LexicalScopeKind,
    parentScopeId: string | null,
    ownerSymbolId: string | null,
    enclosingClassSymbolId: string | null,
    node: AstNode
  ): LexicalScope => {
    scopeSeq += 1;
    const loc = getLoc(node, lineCount);
    const scope: LexicalScope = {
      id: `sc_${scopeSeq}`,
      filePath,
      kind,
      parentScopeId,
      ownerSymbolId,
      enclosingClassSymbolId,
      bindings: new Map(),
      startLine: loc.startLine,
      endLine: loc.endLine,
    };
    scopes.set(scope.id, scope);
    return scope;
  };

  const rootScope = createScope('module', null, null, null, program);

  const registerSymbol = (spec: {
    name: string;
    qualifiedName: string;
    kind: SymbolKind;
    scope: LexicalScope;
    parentSymbolId: string | null;
    node: AstNode;
    isExported?: boolean;
    isDefaultExport?: boolean;
    exportNames?: string[];
    isAnonymous?: boolean;
    isAsync?: boolean;
    isGenerator?: boolean;
    isTypeOnly?: boolean;
    signatureSummary: string;
    bindInScope?: LexicalScope | null;
    knownTypeRef?: ScopeBinding['knownTypeRef'];
  }): SymbolRecord | null => {
    if (symbols.length >= limits.maxSymbolsPerFile) {
      omittedSymbolsCount += 1;
      // Still bind as local_unindexed so lexical shadowing remains accurate!
      if (spec.bindInScope && !spec.isAnonymous) {
        spec.bindInScope.bindings.set(spec.name, {
          name: spec.name,
          bindingKind: 'local_unindexed',
          knownTypeRef: spec.knownTypeRef,
        });
      }
      return null;
    }

    const loc = getLoc(spec.node, lineCount);
    const id = buildStableSymbolId({
      repositoryFullName,
      filePath,
      scopeId: spec.scope.id,
      kind: spec.kind,
      name: spec.name,
      startOffset: loc.startOffset,
    });

    const record: SymbolRecord = {
      id,
      name: spec.name,
      qualifiedName: spec.qualifiedName,
      kind: spec.kind,
      filePath,
      scopeId: spec.scope.id,
      scopeKind: spec.scope.kind,
      parentSymbolId: spec.parentSymbolId,
      isExported: Boolean(spec.isExported),
      isDefaultExport: Boolean(spec.isDefaultExport),
      exportNames: spec.exportNames ? [...spec.exportNames] : [],
      isAnonymous: Boolean(spec.isAnonymous),
      isAsync: Boolean(spec.isAsync),
      isGenerator: Boolean(spec.isGenerator),
      isTypeOnly: Boolean(spec.isTypeOnly),
      startLine: loc.startLine,
      endLine: loc.endLine,
      startColumn: loc.startColumn,
      endColumn: loc.endColumn,
      startOffset: loc.startOffset,
      declarationExcerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
      signatureSummary: spec.signatureSummary.slice(0, 140),
      githubPermalink: buildCommitPinnedPermalink(
        repositoryFullName,
        commitSha,
        filePath,
        loc.startLine,
        loc.endLine
      ),
      incomingCallsCount: 0,
      outgoingCallsCount: 0,
      incomingReferencesCount: 0,
      outgoingReferencesCount: 0,
      recursiveGroupId: null,
    };

    symbols.push(record);
    symbolsById.set(record.id, record);

    if (spec.bindInScope && !spec.isAnonymous) {
      spec.bindInScope.bindings.set(spec.name, {
        name: spec.name,
        bindingKind: 'symbol',
        symbolId: record.id,
        symbolKind: record.kind,
        isTypeOnly: record.isTypeOnly,
        knownTypeRef: spec.knownTypeRef,
      });
    }

    return record;
  };

  const markSymbolExported = (symbolId: string | undefined, exportName: string) => {
    if (!symbolId) return;
    const sym = symbolsById.get(symbolId);
    if (!sym) return;
    sym.isExported = true;
    if (exportName === 'default') sym.isDefaultExport = true;
    if (!sym.exportNames.includes(exportName)) {
      sym.exportNames.push(exportName);
    }
  };

  // Track which AST nodes already have an assigned lexical scope or symbol from Pass 1
  const scopeByAstNode = new WeakMap<AstNode, LexicalScope>();
  const symbolByAstNode = new WeakMap<AstNode, SymbolRecord>();

  const findFunctionOrModuleScope = (scope: LexicalScope): LexicalScope => {
    let cur: LexicalScope | undefined = scope;
    while (cur) {
      if (cur.kind === 'module' || cur.kind === 'function') return cur;
      cur = cur.parentScopeId ? scopes.get(cur.parentScopeId) : undefined;
    }
    return rootScope;
  };

  const extractClassMembers = (
    classNode: AstNode,
    classSymbol: SymbolRecord,
    classScope: LexicalScope
  ) => {
    const memberMap = new Map<string, SymbolRecord>();
    classMembersByClassId.set(classSymbol.id, memberMap);

    // Heritage: extends
    const superClass = classNode.superClass as AstNode | undefined;
    if (superClass) {
      const loc = getLoc(superClass, lineCount);
      if (superClass.type === 'Identifier' && typeof superClass.name === 'string') {
        heritage.push({
          classSymbolId: classSymbol.id,
          relationType: 'extends',
          targetName: superClass.name,
          scopeId: classScope.parentScopeId ?? rootScope.id,
          startLine: loc.startLine,
          endLine: loc.endLine,
          startColumn: loc.startColumn,
          excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
        });
      } else if (
        superClass.type === 'MemberExpression' &&
        !superClass.computed &&
        (superClass.object as AstNode | undefined)?.type === 'Identifier' &&
        (superClass.property as AstNode | undefined)?.type === 'Identifier'
      ) {
        heritage.push({
          classSymbolId: classSymbol.id,
          relationType: 'extends',
          qualifierName: String((superClass.object as AstNode).name),
          targetName: String((superClass.property as AstNode).name),
          scopeId: classScope.parentScopeId ?? rootScope.id,
          startLine: loc.startLine,
          endLine: loc.endLine,
          startColumn: loc.startColumn,
          excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
        });
      }
    }

    // Heritage: implements
    const impls = Array.isArray(classNode.implements) ? (classNode.implements as AstNode[]) : [];
    for (const impl of impls) {
      const expr = (impl.expression ?? impl.id) as AstNode | undefined;
      const loc = getLoc(impl, lineCount);
      if (expr?.type === 'Identifier' && typeof expr.name === 'string') {
        heritage.push({
          classSymbolId: classSymbol.id,
          relationType: 'implements',
          targetName: expr.name,
          scopeId: classScope.parentScopeId ?? rootScope.id,
          startLine: loc.startLine,
          endLine: loc.endLine,
          startColumn: loc.startColumn,
          excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
        });
      }
    }

    const body = (classNode.body as AstNode | undefined)?.body;
    if (!Array.isArray(body)) return;

    for (const member of body as AstNode[]) {
      if (member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') {
        const keyName = getPropertyKeyName(
          member.key as AstNode | undefined,
          Boolean(member.computed)
        );
        if (!keyName) continue;
        const isConstructor = member.kind === 'constructor' || keyName === 'constructor';
        const isStatic = Boolean(member.static);
        const kind: SymbolKind = isConstructor
          ? 'constructor'
          : isStatic
            ? 'static_method'
            : 'method';
        const qualifiedName = `${classSymbol.qualifiedName}.${keyName}`;
        const paramsSummary = summarizeParamNames(member.params as AstNode[] | undefined);
        const sym = registerSymbol({
          name: keyName,
          qualifiedName,
          kind,
          scope: classScope,
          parentSymbolId: classSymbol.id,
          node: member,
          isAsync: Boolean(member.async),
          isGenerator: Boolean(member.generator),
          signatureSummary: `${isStatic ? 'static ' : ''}${member.async ? 'async ' : ''}${keyName}(${paramsSummary})`,
          bindInScope: null,
        });
        if (sym) {
          memberMap.set(isStatic ? `static:${keyName}` : keyName, sym);
          if (!isStatic) memberMap.set(keyName, sym);
          symbolByAstNode.set(member, sym);
        }
      } else if (member.type === 'ClassProperty' || member.type === 'ClassPrivateProperty') {
        const keyName = getPropertyKeyName(
          member.key as AstNode | undefined,
          Boolean(member.computed)
        );
        const val = member.value as AstNode | undefined;
        if (
          keyName &&
          val &&
          (val.type === 'ArrowFunctionExpression' || val.type === 'FunctionExpression')
        ) {
          const isStatic = Boolean(member.static);
          const kind: SymbolKind = isStatic ? 'static_method' : 'method';
          const paramsSummary = summarizeParamNames(val.params as AstNode[] | undefined);
          const sym = registerSymbol({
            name: keyName,
            qualifiedName: `${classSymbol.qualifiedName}.${keyName}`,
            kind,
            scope: classScope,
            parentSymbolId: classSymbol.id,
            node: member,
            isAsync: Boolean(val.async),
            isGenerator: Boolean(val.generator),
            signatureSummary: `${isStatic ? 'static ' : ''}${keyName} = (${paramsSummary}) => ...`,
            bindInScope: null,
          });
          if (sym) {
            memberMap.set(isStatic ? `static:${keyName}` : keyName, sym);
            if (!isStatic) memberMap.set(keyName, sym);
            symbolByAstNode.set(member, sym);
            symbolByAstNode.set(val, sym);
          }
        }
      }
    }
  };

  const extractObjectMethods = (
    objNode: AstNode,
    ownerSymbol: SymbolRecord,
    scope: LexicalScope
  ) => {
    const props = Array.isArray(objNode.properties) ? (objNode.properties as AstNode[]) : [];
    const memberMap = new Map<string, SymbolRecord>();
    for (const prop of props) {
      if (prop.type === 'ObjectMethod') {
        const keyName = getPropertyKeyName(
          prop.key as AstNode | undefined,
          Boolean(prop.computed)
        );
        if (!keyName) continue;
        const paramsSummary = summarizeParamNames(prop.params as AstNode[] | undefined);
        const sym = registerSymbol({
          name: keyName,
          qualifiedName: `${ownerSymbol.qualifiedName}.${keyName}`,
          kind: 'object_method',
          scope,
          parentSymbolId: ownerSymbol.id,
          node: prop,
          isExported: ownerSymbol.isExported,
          isAsync: Boolean(prop.async),
          isGenerator: Boolean(prop.generator),
          signatureSummary: `${ownerSymbol.name}.${keyName}(${paramsSummary})`,
          bindInScope: null,
        });
        if (sym) {
          memberMap.set(keyName, sym);
          symbolByAstNode.set(prop, sym);
        }
      } else if (prop.type === 'ObjectProperty') {
        const keyName = getPropertyKeyName(
          prop.key as AstNode | undefined,
          Boolean(prop.computed)
        );
        const val = prop.value as AstNode | undefined;
        if (
          keyName &&
          val &&
          (val.type === 'ArrowFunctionExpression' || val.type === 'FunctionExpression')
        ) {
          const paramsSummary = summarizeParamNames(val.params as AstNode[] | undefined);
          const sym = registerSymbol({
            name: keyName,
            qualifiedName: `${ownerSymbol.qualifiedName}.${keyName}`,
            kind: 'object_method',
            scope,
            parentSymbolId: ownerSymbol.id,
            node: prop,
            isExported: ownerSymbol.isExported,
            isAsync: Boolean(val.async),
            isGenerator: Boolean(val.generator),
            signatureSummary: `${ownerSymbol.name}.${keyName}(${paramsSummary})`,
            bindInScope: null,
          });
          if (sym) {
            memberMap.set(keyName, sym);
            symbolByAstNode.set(prop, sym);
            symbolByAstNode.set(val, sym);
          }
        }
      }
    }
    if (memberMap.size > 0) {
      objectMembersByObjectId.set(ownerSymbol.id, memberMap);
    }
  };

  /**
   * Pass 1: Pre-declare hoisted & lexical declarations within a statement list
   * so forward references within the same module/function/block resolve deterministically.
   */
  const declareStatementsInScope = (
    stmts: AstNode[],
    scope: LexicalScope,
    ownerPrefix: string
  ) => {
    const hoistTargetScope = findFunctionOrModuleScope(scope);

    const handleDeclarationNode = (
      decl: AstNode,
      exportMeta?: { isExported: boolean; isDefault?: boolean; isTypeOnly?: boolean }
    ) => {
      const isExported = Boolean(exportMeta?.isExported);
      const isDefault = Boolean(exportMeta?.isDefault);

      if (decl.type === 'FunctionDeclaration') {
        const idNode = decl.id as AstNode | undefined;
        const hasName = typeof idNode?.name === 'string' && idNode.name.length > 0;
        const loc = getLoc(decl, lineCount);
        const name = hasName
          ? String(idNode!.name)
          : isDefault
            ? `(default anonymous @${loc.startLine}:${loc.startColumn})`
            : `(anonymous @${loc.startLine}:${loc.startColumn})`;
        const qualifiedName = ownerPrefix ? `${ownerPrefix}.${name}` : name;
        const paramsSummary = summarizeParamNames(decl.params as AstNode[] | undefined);
        const sym = registerSymbol({
          name,
          qualifiedName,
          kind: 'function',
          scope: hoistTargetScope,
          parentSymbolId: scope.ownerSymbolId,
          node: decl,
          isExported,
          isDefaultExport: isDefault,
          exportNames: isDefault ? ['default'] : isExported && hasName ? [name] : [],
          isAnonymous: !hasName,
          isAsync: Boolean(decl.async),
          isGenerator: Boolean(decl.generator),
          signatureSummary: `${decl.async ? 'async ' : ''}function ${hasName ? name : ''}(${paramsSummary})`,
          bindInScope: hasName ? hoistTargetScope : null,
        });
        if (sym) {
          symbolByAstNode.set(decl, sym);
          if (isExported) {
            const dloc = getLoc(decl, lineCount);
            exportsList.push({
              exportedName: isDefault ? 'default' : name,
              localName: hasName ? name : undefined,
              localSymbolId: sym.id,
              isTypeOnly: false,
              isCommonJs: false,
              startLine: dloc.startLine,
              endLine: dloc.endLine,
              startColumn: dloc.startColumn,
              excerpt: buildSafeCodeExcerpt(lines, dloc.startLine, limits.maxExcerptChars),
            });
          }
        }
        return;
      }

      if (decl.type === 'ClassDeclaration') {
        const idNode = decl.id as AstNode | undefined;
        const hasName = typeof idNode?.name === 'string' && idNode.name.length > 0;
        const loc = getLoc(decl, lineCount);
        const name = hasName
          ? String(idNode!.name)
          : `(anonymous class @${loc.startLine}:${loc.startColumn})`;
        const qualifiedName = ownerPrefix ? `${ownerPrefix}.${name}` : name;
        const superName =
          (decl.superClass as AstNode | undefined)?.type === 'Identifier'
            ? ` extends ${(decl.superClass as AstNode).name}`
            : '';
        const sym = registerSymbol({
          name,
          qualifiedName,
          kind: 'class',
          scope,
          parentSymbolId: scope.ownerSymbolId,
          node: decl,
          isExported,
          isDefaultExport: isDefault,
          exportNames: isDefault ? ['default'] : isExported && hasName ? [name] : [],
          isAnonymous: !hasName,
          signatureSummary: `class ${name}${superName}`,
          bindInScope: hasName ? scope : null,
        });
        if (sym) {
          symbolByAstNode.set(decl, sym);
          const classScope = createScope('class', scope.id, sym.id, sym.id, decl);
          scopeByAstNode.set(decl, classScope);
          extractClassMembers(decl, sym, classScope);
          if (isExported) {
            exportsList.push({
              exportedName: isDefault ? 'default' : name,
              localName: hasName ? name : undefined,
              localSymbolId: sym.id,
              isTypeOnly: false,
              isCommonJs: false,
              startLine: loc.startLine,
              endLine: loc.endLine,
              startColumn: loc.startColumn,
              excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
            });
          }
        }
        return;
      }

      if (
        decl.type === 'TSInterfaceDeclaration' ||
        decl.type === 'TSTypeAliasDeclaration' ||
        decl.type === 'TSEnumDeclaration' ||
        decl.type === 'TSModuleDeclaration'
      ) {
        const idNode = decl.id as AstNode | undefined;
        const name =
          typeof idNode?.name === 'string'
            ? idNode.name
            : typeof idNode?.value === 'string'
              ? idNode.value
              : null;
        if (!name) return;
        const kind: SymbolKind =
          decl.type === 'TSInterfaceDeclaration'
            ? 'interface'
            : decl.type === 'TSTypeAliasDeclaration'
              ? 'type_alias'
              : decl.type === 'TSEnumDeclaration'
                ? 'enum'
                : 'namespace';
        const isTypeOnly = kind === 'interface' || kind === 'type_alias';
        const loc = getLoc(decl, lineCount);
        const sym = registerSymbol({
          name,
          qualifiedName: ownerPrefix ? `${ownerPrefix}.${name}` : name,
          kind,
          scope,
          parentSymbolId: scope.ownerSymbolId,
          node: decl,
          isExported,
          isDefaultExport: isDefault,
          exportNames: isExported ? [isDefault ? 'default' : name] : [],
          isTypeOnly,
          signatureSummary: `${kind.replace('_', ' ')} ${name}`,
          bindInScope: scope,
        });
        if (sym) {
          symbolByAstNode.set(decl, sym);
          if (isExported) {
            exportsList.push({
              exportedName: isDefault ? 'default' : name,
              localName: name,
              localSymbolId: sym.id,
              isTypeOnly,
              isCommonJs: false,
              startLine: loc.startLine,
              endLine: loc.endLine,
              startColumn: loc.startColumn,
              excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
            });
          }
        }
        return;
      }

      if (decl.type === 'VariableDeclaration' && Array.isArray(decl.declarations)) {
        const varKind = String(decl.kind ?? 'var');
        const targetScope = varKind === 'var' ? hoistTargetScope : scope;

        for (const declarator of decl.declarations as AstNode[]) {
          const id = declarator.id as AstNode | undefined;
          const init = declarator.init as AstNode | undefined;

          // CommonJS require(...) binding detection:
          // const x = require('./mod')  OR  const { a, b: alias } = require('./mod')
          if (
            init?.type === 'CallExpression' &&
            (init.callee as AstNode | undefined)?.type === 'Identifier' &&
            (init.callee as AstNode).name === 'require' &&
            Array.isArray(init.arguments) &&
            init.arguments.length >= 1
          ) {
            const reqSpec = getStaticString((init.arguments as AstNode[])[0]);
            if (reqSpec) {
              const rloc = getLoc(declarator, lineCount);
              const excerpt = buildSafeCodeExcerpt(lines, rloc.startLine, limits.maxExcerptChars);
              if (id?.type === 'Identifier' && typeof id.name === 'string') {
                const impBinding: FileImportBinding = {
                  localName: id.name,
                  importedName: 'default',
                  specifier: reqSpec,
                  importKind: 'cjs_default',
                  isTypeOnly: false,
                  startLine: rloc.startLine,
                  endLine: rloc.endLine,
                  startColumn: rloc.startColumn,
                  excerpt,
                };
                imports.push(impBinding);
                targetScope.bindings.set(id.name, {
                  name: id.name,
                  bindingKind: 'import',
                  importBinding: impBinding,
                });
                continue;
              }
              if (id?.type === 'ObjectPattern' && Array.isArray(id.properties)) {
                for (const prop of id.properties as AstNode[]) {
                  if (prop.type !== 'ObjectProperty') continue;
                  const importedName = getPropertyKeyName(
                    prop.key as AstNode | undefined,
                    Boolean(prop.computed)
                  );
                  const val = prop.value as AstNode | undefined;
                  const localName =
                    val?.type === 'Identifier' && typeof val.name === 'string'
                      ? val.name
                      : val?.type === 'AssignmentPattern' &&
                          (val.left as AstNode | undefined)?.type === 'Identifier'
                        ? String((val.left as AstNode).name)
                        : null;
                  if (importedName && localName) {
                    const impBinding: FileImportBinding = {
                      localName,
                      importedName,
                      specifier: reqSpec,
                      importKind: 'cjs_named',
                      isTypeOnly: false,
                      startLine: rloc.startLine,
                      endLine: rloc.endLine,
                      startColumn: rloc.startColumn,
                      excerpt,
                    };
                    imports.push(impBinding);
                    targetScope.bindings.set(localName, {
                      name: localName,
                      bindingKind: 'import',
                      importBinding: impBinding,
                    });
                  }
                }
                continue;
              }
            }
          }

          if (id?.type === 'Identifier' && typeof id.name === 'string') {
            const name = id.name;
            const qualifiedName = ownerPrefix ? `${ownerPrefix}.${name}` : name;

            let kind: SymbolKind = varKind === 'const' ? 'constant' : 'variable';
            let isAsync = false;
            let isGenerator = false;
            let signatureSummary = `${varKind} ${name}`;

            if (init?.type === 'ArrowFunctionExpression') {
              kind = 'arrow_function';
              isAsync = Boolean(init.async);
              signatureSummary = `${varKind} ${name} = ${isAsync ? 'async ' : ''}(${summarizeParamNames(
                init.params as AstNode[] | undefined
              )}) => ...`;
            } else if (init?.type === 'FunctionExpression') {
              kind = 'function_expression';
              isAsync = Boolean(init.async);
              isGenerator = Boolean(init.generator);
              signatureSummary = `${varKind} ${name} = ${isAsync ? 'async ' : ''}function(${summarizeParamNames(
                init.params as AstNode[] | undefined
              )})`;
            } else if (init?.type === 'ClassExpression') {
              kind = 'class';
              signatureSummary = `${varKind} ${name} = class`;
            }

            const annotatedType = extractSimpleTypeName(
              id.typeAnnotation as AstNode | null | undefined
            );
            const instantiatedClass = extractInstantiatedClassName(init);
            const knownTypeRef: ScopeBinding['knownTypeRef'] = instantiatedClass
              ? { name: instantiatedClass, scopeId: targetScope.id, sourceKind: 'instantiation' }
              : annotatedType
                ? { name: annotatedType, scopeId: targetScope.id, sourceKind: 'type_annotation' }
                : undefined;

            const shouldIndexAsSymbol =
              targetScope.kind === 'module' ||
              isExported ||
              kind === 'arrow_function' ||
              kind === 'function_expression' ||
              kind === 'class' ||
              init?.type === 'ObjectExpression';

            if (shouldIndexAsSymbol) {
              const sym = registerSymbol({
                name,
                qualifiedName,
                kind,
                scope: targetScope,
                parentSymbolId: scope.ownerSymbolId,
                node: declarator,
                isExported,
                exportNames: isExported ? [name] : [],
                isAsync,
                isGenerator,
                signatureSummary,
                bindInScope: targetScope,
                knownTypeRef,
              });
              if (sym) {
                symbolByAstNode.set(declarator, sym);
                if (init) symbolByAstNode.set(init, sym);
                if (init?.type === 'ClassExpression') {
                  const classScope = createScope('class', targetScope.id, sym.id, sym.id, init);
                  scopeByAstNode.set(init, classScope);
                  extractClassMembers(init, sym, classScope);
                } else if (init?.type === 'ObjectExpression') {
                  extractObjectMethods(init, sym, targetScope);
                }
                if (isExported) {
                  const vloc = getLoc(declarator, lineCount);
                  exportsList.push({
                    exportedName: name,
                    localName: name,
                    localSymbolId: sym.id,
                    isTypeOnly: false,
                    isCommonJs: false,
                    startLine: vloc.startLine,
                    endLine: vloc.endLine,
                    startColumn: vloc.startColumn,
                    excerpt: buildSafeCodeExcerpt(lines, vloc.startLine, limits.maxExcerptChars),
                  });
                }
              }
            } else {
              // Local block/function variable: always bind in lexical scope for accurate shadowing & instance typing!
              targetScope.bindings.set(name, {
                name,
                bindingKind: 'local_unindexed',
                knownTypeRef,
              });
            }
          } else if (id) {
            const destructured: Array<{
              name: string;
              node: AstNode;
              typeAnnotation?: AstNode | null;
            }> = [];
            collectPatternBindings(id, destructured);
            for (const entry of destructured) {
              const annotatedType = extractSimpleTypeName(entry.typeAnnotation);
              const knownTypeRef: ScopeBinding['knownTypeRef'] = annotatedType
                ? { name: annotatedType, scopeId: targetScope.id, sourceKind: 'type_annotation' }
                : undefined;
              if (targetScope.kind === 'module' || isExported) {
                const sym = registerSymbol({
                  name: entry.name,
                  qualifiedName: ownerPrefix ? `${ownerPrefix}.${entry.name}` : entry.name,
                  kind: varKind === 'const' ? 'constant' : 'variable',
                  scope: targetScope,
                  parentSymbolId: scope.ownerSymbolId,
                  node: entry.node,
                  isExported,
                  exportNames: isExported ? [entry.name] : [],
                  signatureSummary: `${varKind} { ${entry.name} }`,
                  bindInScope: targetScope,
                  knownTypeRef,
                });
                if (sym && isExported) {
                  const dloc = getLoc(entry.node, lineCount);
                  exportsList.push({
                    exportedName: entry.name,
                    localName: entry.name,
                    localSymbolId: sym.id,
                    isTypeOnly: false,
                    isCommonJs: false,
                    startLine: dloc.startLine,
                    endLine: dloc.endLine,
                    startColumn: dloc.startColumn,
                    excerpt: buildSafeCodeExcerpt(lines, dloc.startLine, limits.maxExcerptChars),
                  });
                }
              } else {
                targetScope.bindings.set(entry.name, {
                  name: entry.name,
                  bindingKind: 'local_unindexed',
                  knownTypeRef,
                });
              }
            }
          }
        }
      }
    };

    // First sweep: imports & declarations so all module/block bindings exist before resolving exports or calls
    for (const stmt of stmts) {
      if (!stmt || typeof stmt.type !== 'string') continue;

      if (stmt.type === 'ImportDeclaration') {
        const spec = getStaticString(stmt.source as AstNode | undefined);
        if (!spec) continue;
        const iloc = getLoc(stmt, lineCount);
        const excerpt = buildSafeCodeExcerpt(lines, iloc.startLine, limits.maxExcerptChars);
        const declIsTypeOnly = stmt.importKind === 'type';
        const specs = Array.isArray(stmt.specifiers) ? (stmt.specifiers as AstNode[]) : [];
        for (const s of specs) {
          const local = s.local as AstNode | undefined;
          const localName = typeof local?.name === 'string' ? local.name : null;
          if (!localName) continue;
          const isTypeOnly = declIsTypeOnly || s.importKind === 'type';

          let importBinding: FileImportBinding;
          if (s.type === 'ImportDefaultSpecifier') {
            importBinding = {
              localName,
              importedName: 'default',
              specifier: spec,
              importKind: 'esm_default',
              isTypeOnly,
              startLine: iloc.startLine,
              endLine: iloc.endLine,
              startColumn: iloc.startColumn,
              excerpt,
            };
          } else if (s.type === 'ImportNamespaceSpecifier') {
            importBinding = {
              localName,
              importedName: '*',
              specifier: spec,
              importKind: 'esm_namespace',
              isTypeOnly,
              startLine: iloc.startLine,
              endLine: iloc.endLine,
              startColumn: iloc.startColumn,
              excerpt,
            };
          } else {
            const imported = s.imported as AstNode | undefined;
            const importedName =
              typeof imported?.name === 'string'
                ? imported.name
                : typeof imported?.value === 'string'
                  ? imported.value
                  : localName;
            importBinding = {
              localName,
              importedName,
              specifier: spec,
              importKind: 'esm_named',
              isTypeOnly,
              startLine: iloc.startLine,
              endLine: iloc.endLine,
              startColumn: iloc.startColumn,
              excerpt,
            };
          }

          imports.push(importBinding);
          rootScope.bindings.set(localName, {
            name: localName,
            bindingKind: 'import',
            isTypeOnly,
            importBinding,
          });
        }
        continue;
      }

      if (stmt.type === 'ExportNamedDeclaration') {
        const decl = stmt.declaration as AstNode | undefined;
        if (decl) {
          handleDeclarationNode(decl, {
            isExported: true,
            isTypeOnly: stmt.exportKind === 'type',
          });
        }
        continue;
      }

      if (stmt.type === 'ExportDefaultDeclaration') {
        const decl = stmt.declaration as AstNode | undefined;
        if (
          decl &&
          (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration')
        ) {
          handleDeclarationNode(decl, { isExported: true, isDefault: true });
        } else if (
          decl &&
          (decl.type === 'ArrowFunctionExpression' || decl.type === 'FunctionExpression')
        ) {
          const loc = getLoc(decl, lineCount);
          const idNode = decl.id as AstNode | undefined;
          const hasName = typeof idNode?.name === 'string' && idNode.name.length > 0;
          const name = hasName
            ? String(idNode!.name)
            : `(default anonymous @${loc.startLine}:${loc.startColumn})`;
          const sym = registerSymbol({
            name,
            qualifiedName: name,
            kind:
              decl.type === 'ArrowFunctionExpression' ? 'arrow_function' : 'function_expression',
            scope: rootScope,
            parentSymbolId: null,
            node: decl,
            isExported: true,
            isDefaultExport: true,
            exportNames: ['default'],
            isAnonymous: !hasName,
            isAsync: Boolean(decl.async),
            isGenerator: Boolean(decl.generator),
            signatureSummary: `export default (${summarizeParamNames(
              decl.params as AstNode[] | undefined
            )}) => ...`,
            bindInScope: null,
          });
          if (sym) {
            symbolByAstNode.set(decl, sym);
            exportsList.push({
              exportedName: 'default',
              localSymbolId: sym.id,
              isTypeOnly: false,
              isCommonJs: false,
              startLine: loc.startLine,
              endLine: loc.endLine,
              startColumn: loc.startColumn,
              excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
            });
          }
        }
        continue;
      }

      handleDeclarationNode(stmt);
    }

    // Second sweep (module level): named export specifiers, default identifier exports, re-exports, CommonJS exports
    if (scope.kind === 'module') {
      for (const stmt of stmts) {
        if (!stmt || typeof stmt.type !== 'string') continue;

        if (stmt.type === 'ExportNamedDeclaration') {
          const sourceSpec = getStaticString(stmt.source as AstNode | undefined);
          const specs = Array.isArray(stmt.specifiers) ? (stmt.specifiers as AstNode[]) : [];
          const eloc = getLoc(stmt, lineCount);
          const excerpt = buildSafeCodeExcerpt(lines, eloc.startLine, limits.maxExcerptChars);

          for (const s of specs) {
            const isTypeOnly = stmt.exportKind === 'type' || s.exportKind === 'type';
            const expNode = s.exported as AstNode | undefined;
            const exportedName =
              typeof expNode?.name === 'string'
                ? expNode.name
                : typeof expNode?.value === 'string'
                  ? expNode.value
                  : null;
            if (!exportedName) continue;

            if (sourceSpec) {
              if (s.type === 'ExportNamespaceSpecifier') {
                exportsList.push({
                  exportedName,
                  reexportSpecifier: sourceSpec,
                  reexportImportedName: '*',
                  isTypeOnly,
                  isCommonJs: false,
                  startLine: eloc.startLine,
                  endLine: eloc.endLine,
                  startColumn: eloc.startColumn,
                  excerpt,
                });
              } else {
                const localNode = s.local as AstNode | undefined;
                const origName =
                  typeof localNode?.name === 'string'
                    ? localNode.name
                    : typeof localNode?.value === 'string'
                      ? localNode.value
                      : exportedName;
                exportsList.push({
                  exportedName,
                  reexportSpecifier: sourceSpec,
                  reexportImportedName: origName,
                  isTypeOnly,
                  isCommonJs: false,
                  startLine: eloc.startLine,
                  endLine: eloc.endLine,
                  startColumn: eloc.startColumn,
                  excerpt,
                });
              }
            } else {
              const localNode = s.local as AstNode | undefined;
              const localName = typeof localNode?.name === 'string' ? localNode.name : null;
              if (!localName) continue;
              const bound = rootScope.bindings.get(localName);
              if (bound?.bindingKind === 'symbol' && bound.symbolId) {
                markSymbolExported(bound.symbolId, exportedName);
                exportsList.push({
                  exportedName,
                  localName,
                  localSymbolId: bound.symbolId,
                  isTypeOnly: isTypeOnly || Boolean(bound.isTypeOnly),
                  isCommonJs: false,
                  startLine: eloc.startLine,
                  endLine: eloc.endLine,
                  startColumn: eloc.startColumn,
                  excerpt,
                });
              } else if (bound?.bindingKind === 'import' && bound.importBinding) {
                // Imported and re-exported: `import { a } from './x'; export { a as b };`
                exportsList.push({
                  exportedName,
                  localName,
                  reexportSpecifier: bound.importBinding.specifier,
                  reexportImportedName: bound.importBinding.importedName,
                  isTypeOnly: isTypeOnly || bound.importBinding.isTypeOnly,
                  isCommonJs: false,
                  startLine: eloc.startLine,
                  endLine: eloc.endLine,
                  startColumn: eloc.startColumn,
                  excerpt,
                });
              }
            }
          }
          continue;
        }

        if (stmt.type === 'ExportAllDeclaration') {
          const sourceSpec = getStaticString(stmt.source as AstNode | undefined);
          if (!sourceSpec) continue;
          const eloc = getLoc(stmt, lineCount);
          exportsList.push({
            exportedName: '*',
            reexportSpecifier: sourceSpec,
            reexportImportedName: '*',
            isTypeOnly: stmt.exportKind === 'type',
            isCommonJs: false,
            startLine: eloc.startLine,
            endLine: eloc.endLine,
            startColumn: eloc.startColumn,
            excerpt: buildSafeCodeExcerpt(lines, eloc.startLine, limits.maxExcerptChars),
          });
          continue;
        }

        if (stmt.type === 'ExportDefaultDeclaration') {
          const decl = stmt.declaration as AstNode | undefined;
          if (decl?.type === 'Identifier' && typeof decl.name === 'string') {
            const eloc = getLoc(stmt, lineCount);
            const excerpt = buildSafeCodeExcerpt(lines, eloc.startLine, limits.maxExcerptChars);
            const bound = rootScope.bindings.get(decl.name);
            if (bound?.bindingKind === 'symbol' && bound.symbolId) {
              markSymbolExported(bound.symbolId, 'default');
              exportsList.push({
                exportedName: 'default',
                localName: decl.name,
                localSymbolId: bound.symbolId,
                isTypeOnly: Boolean(bound.isTypeOnly),
                isCommonJs: false,
                startLine: eloc.startLine,
                endLine: eloc.endLine,
                startColumn: eloc.startColumn,
                excerpt,
              });
            } else if (bound?.bindingKind === 'import' && bound.importBinding) {
              exportsList.push({
                exportedName: 'default',
                localName: decl.name,
                reexportSpecifier: bound.importBinding.specifier,
                reexportImportedName: bound.importBinding.importedName,
                isTypeOnly: bound.importBinding.isTypeOnly,
                isCommonJs: false,
                startLine: eloc.startLine,
                endLine: eloc.endLine,
                startColumn: eloc.startColumn,
                excerpt,
              });
            }
          }
          continue;
        }

        // CommonJS exports: `exports.foo = ...`, `module.exports.foo = ...`, `module.exports = ...`
        if (
          stmt.type === 'ExpressionStatement' &&
          (stmt.expression as AstNode | undefined)?.type === 'AssignmentExpression'
        ) {
          const assign = stmt.expression as AstNode;
          const left = assign.left as AstNode | undefined;
          const right = assign.right as AstNode | undefined;
          const eloc = getLoc(stmt, lineCount);
          const excerpt = buildSafeCodeExcerpt(lines, eloc.startLine, limits.maxExcerptChars);

          if (left?.type === 'MemberExpression' && !left.computed) {
            const obj = left.object as AstNode | undefined;
            const prop = left.property as AstNode | undefined;
            const propName = typeof prop?.name === 'string' ? prop.name : null;

            const isModuleExportsDirect =
              obj?.type === 'Identifier' && obj.name === 'module' && propName === 'exports';
            const isExportsProp =
              obj?.type === 'Identifier' && obj.name === 'exports' && propName !== null;
            const isModuleExportsProp =
              obj?.type === 'MemberExpression' &&
              !obj.computed &&
              (obj.object as AstNode | undefined)?.type === 'Identifier' &&
              (obj.object as AstNode).name === 'module' &&
              (obj.property as AstNode | undefined)?.type === 'Identifier' &&
              (obj.property as AstNode).name === 'exports' &&
              propName !== null;

            if (isExportsProp || isModuleExportsProp) {
              const exportedName = propName!;
              if (right?.type === 'Identifier' && typeof right.name === 'string') {
                const bound = rootScope.bindings.get(right.name);
                if (bound?.bindingKind === 'symbol' && bound.symbolId) {
                  markSymbolExported(bound.symbolId, exportedName);
                  exportsList.push({
                    exportedName,
                    localName: right.name,
                    localSymbolId: bound.symbolId,
                    isTypeOnly: false,
                    isCommonJs: true,
                    startLine: eloc.startLine,
                    endLine: eloc.endLine,
                    startColumn: eloc.startColumn,
                    excerpt,
                  });
                } else if (bound?.bindingKind === 'import' && bound.importBinding) {
                  exportsList.push({
                    exportedName,
                    localName: right.name,
                    reexportSpecifier: bound.importBinding.specifier,
                    reexportImportedName: bound.importBinding.importedName,
                    isTypeOnly: false,
                    isCommonJs: true,
                    startLine: eloc.startLine,
                    endLine: eloc.endLine,
                    startColumn: eloc.startColumn,
                    excerpt,
                  });
                }
              } else if (
                right &&
                (right.type === 'FunctionExpression' || right.type === 'ArrowFunctionExpression')
              ) {
                const sym = registerSymbol({
                  name: exportedName,
                  qualifiedName: exportedName,
                  kind:
                    right.type === 'ArrowFunctionExpression'
                      ? 'arrow_function'
                      : 'function_expression',
                  scope: rootScope,
                  parentSymbolId: null,
                  node: right,
                  isExported: true,
                  exportNames: [exportedName],
                  isAsync: Boolean(right.async),
                  isGenerator: Boolean(right.generator),
                  signatureSummary: `exports.${exportedName} = (${summarizeParamNames(
                    right.params as AstNode[] | undefined
                  )}) => ...`,
                  bindInScope: null,
                });
                if (sym) {
                  symbolByAstNode.set(right, sym);
                  exportsList.push({
                    exportedName,
                    localSymbolId: sym.id,
                    isTypeOnly: false,
                    isCommonJs: true,
                    startLine: eloc.startLine,
                    endLine: eloc.endLine,
                    startColumn: eloc.startColumn,
                    excerpt,
                  });
                }
              }
            } else if (isModuleExportsDirect && right) {
              if (right.type === 'Identifier' && typeof right.name === 'string') {
                const bound = rootScope.bindings.get(right.name);
                if (bound?.bindingKind === 'symbol' && bound.symbolId) {
                  markSymbolExported(bound.symbolId, 'default');
                  exportsList.push({
                    exportedName: 'default',
                    localName: right.name,
                    localSymbolId: bound.symbolId,
                    isTypeOnly: false,
                    isCommonJs: true,
                    startLine: eloc.startLine,
                    endLine: eloc.endLine,
                    startColumn: eloc.startColumn,
                    excerpt,
                  });
                }
              } else if (right.type === 'ObjectExpression' && Array.isArray(right.properties)) {
                for (const p of right.properties as AstNode[]) {
                  if (p.type === 'ObjectProperty') {
                    const keyName = getPropertyKeyName(
                      p.key as AstNode | undefined,
                      Boolean(p.computed)
                    );
                    const val = p.value as AstNode | undefined;
                    if (!keyName) continue;
                    if (val?.type === 'Identifier' && typeof val.name === 'string') {
                      const bound = rootScope.bindings.get(val.name);
                      if (bound?.bindingKind === 'symbol' && bound.symbolId) {
                        markSymbolExported(bound.symbolId, keyName);
                        exportsList.push({
                          exportedName: keyName,
                          localName: val.name,
                          localSymbolId: bound.symbolId,
                          isTypeOnly: false,
                          isCommonJs: true,
                          startLine: eloc.startLine,
                          endLine: eloc.endLine,
                          startColumn: eloc.startColumn,
                          excerpt,
                        });
                      } else if (bound?.bindingKind === 'import' && bound.importBinding) {
                        exportsList.push({
                          exportedName: keyName,
                          localName: val.name,
                          reexportSpecifier: bound.importBinding.specifier,
                          reexportImportedName: bound.importBinding.importedName,
                          isTypeOnly: false,
                          isCommonJs: true,
                          startLine: eloc.startLine,
                          endLine: eloc.endLine,
                          startColumn: eloc.startColumn,
                          excerpt,
                        });
                      }
                    } else if (
                      val &&
                      (val.type === 'FunctionExpression' || val.type === 'ArrowFunctionExpression')
                    ) {
                      const sym = registerSymbol({
                        name: keyName,
                        qualifiedName: keyName,
                        kind:
                          val.type === 'ArrowFunctionExpression'
                            ? 'arrow_function'
                            : 'function_expression',
                        scope: rootScope,
                        parentSymbolId: null,
                        node: val,
                        isExported: true,
                        exportNames: [keyName],
                        isAsync: Boolean(val.async),
                        signatureSummary: `module.exports.${keyName}(${summarizeParamNames(
                          val.params as AstNode[] | undefined
                        )})`,
                        bindInScope: null,
                      });
                      if (sym) {
                        symbolByAstNode.set(val, sym);
                        exportsList.push({
                          exportedName: keyName,
                          localSymbolId: sym.id,
                          isTypeOnly: false,
                          isCommonJs: true,
                          startLine: eloc.startLine,
                          endLine: eloc.endLine,
                          startColumn: eloc.startColumn,
                          excerpt,
                        });
                      }
                    }
                  } else if (p.type === 'ObjectMethod') {
                    const keyName = getPropertyKeyName(
                      p.key as AstNode | undefined,
                      Boolean(p.computed)
                    );
                    if (!keyName) continue;
                    const sym = registerSymbol({
                      name: keyName,
                      qualifiedName: keyName,
                      kind: 'object_method',
                      scope: rootScope,
                      parentSymbolId: null,
                      node: p,
                      isExported: true,
                      exportNames: [keyName],
                      isAsync: Boolean(p.async),
                      signatureSummary: `module.exports.${keyName}(${summarizeParamNames(
                        p.params as AstNode[] | undefined
                      )})`,
                      bindInScope: null,
                    });
                    if (sym) {
                      symbolByAstNode.set(p, sym);
                      exportsList.push({
                        exportedName: keyName,
                        localSymbolId: sym.id,
                        isTypeOnly: false,
                        isCommonJs: true,
                        startLine: eloc.startLine,
                        endLine: eloc.endLine,
                        startColumn: eloc.startColumn,
                        excerpt,
                      });
                    }
                  }
                }
              } else if (
                right.type === 'FunctionExpression' ||
                right.type === 'ArrowFunctionExpression'
              ) {
                const fnIdName =
                  right.type === 'FunctionExpression' &&
                  typeof (right.id as AstNode | undefined)?.name === 'string'
                    ? String((right.id as AstNode).name)
                    : null;
                const syntheticName = `(cjs default @${eloc.startLine}:${eloc.startColumn})`;
                const resolvedName = fnIdName ?? syntheticName;
                const sym = registerSymbol({
                  name: resolvedName,
                  qualifiedName: resolvedName,
                  kind:
                    right.type === 'ArrowFunctionExpression'
                      ? 'arrow_function'
                      : 'function_expression',
                  scope: rootScope,
                  parentSymbolId: null,
                  node: right,
                  isExported: true,
                  isDefaultExport: true,
                  exportNames: ['default'],
                  isAnonymous: fnIdName === null,
                  isAsync: Boolean(right.async),
                  signatureSummary: `module.exports = ${fnIdName ? `function ${fnIdName}` : ''}(${summarizeParamNames(
                    right.params as AstNode[] | undefined
                  )})`,
                  bindInScope: null,
                });
                if (sym) {
                  symbolByAstNode.set(right, sym);
                  exportsList.push({
                    exportedName: 'default',
                    localSymbolId: sym.id,
                    isTypeOnly: false,
                    isCommonJs: true,
                    startLine: eloc.startLine,
                    endLine: eloc.endLine,
                    startColumn: eloc.startColumn,
                    excerpt,
                  });
                }
              }
            }
          }
        }
      }
    }
  };

  interface WalkContext {
    scope: LexicalScope;
    callerSymbolId: string | null;
    ownerPrefix: string;
    enclosingClassSymbolId: string | null;
    conditionalDepth: number;
    inAwait: boolean;
    inTypeContext: boolean;
  }

  const pushReference = (
    node: AstNode,
    ctx: WalkContext,
    identifierName: string,
    isTypeOnly: boolean,
    memberPropertyName?: string
  ) => {
    if (references.length >= limits.maxReferencesPerScan) return;
    const loc = getLoc(node, lineCount);
    references.push({
      sourceFilePath: filePath,
      sourceSymbolId: ctx.callerSymbolId,
      scopeId: ctx.scope.id,
      identifierName,
      memberPropertyName,
      isTypeOnly,
      startLine: loc.startLine,
      endLine: loc.endLine,
      startColumn: loc.startColumn,
      excerpt: buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars),
    });
  };

  const pushCall = (callNode: AstNode, ctx: WalkContext, isConstructor: boolean) => {
    if (callSites.length >= limits.maxCallSitesPerScan) return;
    const callee = callNode.callee as AstNode | undefined;
    if (!callee) return;
    // Skip `require(...)` and `import(...)` module loading primitives — those are imports, not symbol calls
    if (
      !isConstructor &&
      callee.type === 'Identifier' &&
      callee.name === 'require'
    ) {
      return;
    }
    if (callee.type === 'Import') return;

    const loc = getLoc(callNode, lineCount);
    const isOptional =
      callNode.type === 'OptionalCallExpression' || Boolean(callNode.optional);
    const calleeExpression = summarizeCalleeExpression(callee);
    const excerpt = buildSafeCodeExcerpt(lines, loc.startLine, limits.maxExcerptChars);

    if (callee.type === 'Identifier' && typeof callee.name === 'string') {
      callSites.push({
        sourceFilePath: filePath,
        callerSymbolId: ctx.callerSymbolId,
        enclosingClassSymbolId: ctx.enclosingClassSymbolId,
        scopeId: ctx.scope.id,
        calleeKind: 'identifier',
        baseName: callee.name,
        calleeExpression,
        isOptional,
        isAwaited: ctx.inAwait,
        isConditional: ctx.conditionalDepth > 0,
        isConstructor,
        startLine: loc.startLine,
        endLine: loc.endLine,
        startColumn: loc.startColumn,
        excerpt,
      });
      return;
    }

    if (callee.type === 'Super') {
      callSites.push({
        sourceFilePath: filePath,
        callerSymbolId: ctx.callerSymbolId,
        enclosingClassSymbolId: ctx.enclosingClassSymbolId,
        scopeId: ctx.scope.id,
        calleeKind: 'super_direct',
        calleeExpression: 'super',
        isOptional,
        isAwaited: ctx.inAwait,
        isConditional: ctx.conditionalDepth > 0,
        isConstructor: true,
        startLine: loc.startLine,
        endLine: loc.endLine,
        startColumn: loc.startColumn,
        excerpt,
      });
      return;
    }

    if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
      const obj = callee.object as AstNode | undefined;
      const propName = getPropertyKeyName(
        callee.property as AstNode | undefined,
        Boolean(callee.computed)
      );
      if (!callee.computed && propName) {
        if (obj?.type === 'ThisExpression') {
          callSites.push({
            sourceFilePath: filePath,
            callerSymbolId: ctx.callerSymbolId,
            enclosingClassSymbolId: ctx.enclosingClassSymbolId,
            scopeId: ctx.scope.id,
            calleeKind: 'this_member',
            propertyName: propName,
            calleeExpression,
            isOptional: isOptional || Boolean(callee.optional),
            isAwaited: ctx.inAwait,
            isConditional: ctx.conditionalDepth > 0,
            isConstructor,
            startLine: loc.startLine,
            endLine: loc.endLine,
            startColumn: loc.startColumn,
            excerpt,
          });
          return;
        }
        if (obj?.type === 'Super') {
          callSites.push({
            sourceFilePath: filePath,
            callerSymbolId: ctx.callerSymbolId,
            enclosingClassSymbolId: ctx.enclosingClassSymbolId,
            scopeId: ctx.scope.id,
            calleeKind: 'super_member',
            propertyName: propName,
            calleeExpression,
            isOptional: isOptional || Boolean(callee.optional),
            isAwaited: ctx.inAwait,
            isConditional: ctx.conditionalDepth > 0,
            isConstructor,
            startLine: loc.startLine,
            endLine: loc.endLine,
            startColumn: loc.startColumn,
            excerpt,
          });
          return;
        }
        if (obj?.type === 'Identifier' && typeof obj.name === 'string') {
          callSites.push({
            sourceFilePath: filePath,
            callerSymbolId: ctx.callerSymbolId,
            enclosingClassSymbolId: ctx.enclosingClassSymbolId,
            scopeId: ctx.scope.id,
            calleeKind: 'member_identifier',
            baseName: obj.name,
            propertyName: propName,
            calleeExpression,
            isOptional: isOptional || Boolean(callee.optional),
            isAwaited: ctx.inAwait,
            isConditional: ctx.conditionalDepth > 0,
            isConstructor,
            startLine: loc.startLine,
            endLine: loc.endLine,
            startColumn: loc.startColumn,
            excerpt,
          });
          return;
        }
      }
    }

    // Dynamic, computed, IIFE, or chained call — record explicitly as dynamic_or_computed
    callSites.push({
      sourceFilePath: filePath,
      callerSymbolId: ctx.callerSymbolId,
      enclosingClassSymbolId: ctx.enclosingClassSymbolId,
      scopeId: ctx.scope.id,
      calleeKind: 'dynamic_or_computed',
      calleeExpression,
      isOptional,
      isAwaited: ctx.inAwait,
      isConditional: ctx.conditionalDepth > 0,
      isConstructor,
      startLine: loc.startLine,
      endLine: loc.endLine,
      startColumn: loc.startColumn,
      excerpt,
    });
  };

  const walkFunctionBody = (
    fnNode: AstNode,
    ctx: WalkContext,
    explicitSymbol?: SymbolRecord
  ) => {
    const fnSym = explicitSymbol ?? symbolByAstNode.get(fnNode);
    const nextCallerId = fnSym ? fnSym.id : ctx.callerSymbolId;
    const nextPrefix = fnSym ? fnSym.qualifiedName : ctx.ownerPrefix;
    const fnScope = createScope(
      'function',
      ctx.scope.id,
      nextCallerId,
      ctx.enclosingClassSymbolId,
      fnNode
    );

    // Bind named function expression inside its own scope (e.g. `const f = function self() { self(); }`)
    if (
      fnNode.type === 'FunctionExpression' &&
      (fnNode.id as AstNode | undefined)?.type === 'Identifier' &&
      typeof (fnNode.id as AstNode).name === 'string' &&
      fnSym
    ) {
      fnScope.bindings.set(String((fnNode.id as AstNode).name), {
        name: String((fnNode.id as AstNode).name),
        bindingKind: 'symbol',
        symbolId: fnSym.id,
        symbolKind: fnSym.kind,
      });
    }

    // Bind parameters (including type annotations for instance method resolution!)
    const params = Array.isArray(fnNode.params) ? (fnNode.params as AstNode[]) : [];
    for (const p of params) {
      const boundParams: Array<{ name: string; node: AstNode; typeAnnotation?: AstNode | null }> =
        [];
      collectPatternBindings(p, boundParams);
      for (const bp of boundParams) {
        const typeName = extractSimpleTypeName(bp.typeAnnotation);
        fnScope.bindings.set(bp.name, {
          name: bp.name,
          bindingKind: 'parameter',
          knownTypeRef: typeName
            ? { name: typeName, scopeId: ctx.scope.id, sourceKind: 'type_annotation' }
            : undefined,
        });
      }
      // Also walk parameter type annotations and default values
      if (p.type === 'AssignmentPattern') {
        walkNode(p.right as AstNode | undefined, {
          ...ctx,
          scope: fnScope,
          callerSymbolId: nextCallerId,
          ownerPrefix: nextPrefix,
          inAwait: false,
        });
      }
      if (p.typeAnnotation) {
        walkNode(p.typeAnnotation as AstNode, {
          ...ctx,
          scope: fnScope,
          callerSymbolId: nextCallerId,
          ownerPrefix: nextPrefix,
          inTypeContext: true,
        });
      }
    }

    if (fnNode.returnType) {
      walkNode(fnNode.returnType as AstNode, {
        ...ctx,
        scope: fnScope,
        callerSymbolId: nextCallerId,
        ownerPrefix: nextPrefix,
        inTypeContext: true,
      });
    }

    const body = fnNode.body as AstNode | undefined;
    const childCtx: WalkContext = {
      scope: fnScope,
      callerSymbolId: nextCallerId,
      ownerPrefix: nextPrefix,
      enclosingClassSymbolId: ctx.enclosingClassSymbolId,
      conditionalDepth: fnSym ? 0 : ctx.conditionalDepth,
      inAwait: false,
      inTypeContext: false,
    };

    if (body?.type === 'BlockStatement' && Array.isArray(body.body)) {
      declareStatementsInScope(body.body as AstNode[], fnScope, nextPrefix);
      for (const s of body.body as AstNode[]) {
        walkNode(s, childCtx);
      }
    } else if (body) {
      walkNode(body, childCtx);
    }
  };

  const walkNode = (node: AstNode | null | undefined, ctx: WalkContext): void => {
    if (!node || typeof node.type !== 'string') return;

    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return;

      case 'ExportNamedDeclaration': {
        if (node.declaration) {
          walkNode(node.declaration as AstNode, ctx);
        }
        return;
      }

      case 'ExportDefaultDeclaration': {
        const decl = node.declaration as AstNode | undefined;
        if (decl) walkNode(decl, ctx);
        return;
      }

      case 'BlockStatement': {
        const blockScope = createScope(
          'block',
          ctx.scope.id,
          ctx.callerSymbolId,
          ctx.enclosingClassSymbolId,
          node
        );
        const stmts = Array.isArray(node.body) ? (node.body as AstNode[]) : [];
        declareStatementsInScope(stmts, blockScope, ctx.ownerPrefix);
        const childCtx = { ...ctx, scope: blockScope };
        for (const s of stmts) {
          walkNode(s, childCtx);
        }
        return;
      }

      case 'FunctionDeclaration': {
        walkFunctionBody(node, ctx);
        return;
      }

      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const assignedSym = symbolByAstNode.get(node);
        // If standalone anonymous callback at module top-level (no enclosing named symbol), create synthetic symbol
        if (!assignedSym && ctx.callerSymbolId === null) {
          const loc = getLoc(node, lineCount);
          const anonSym = registerSymbol({
            name: `(anonymous @${loc.startLine}:${loc.startColumn})`,
            qualifiedName: `(anonymous @${loc.startLine}:${loc.startColumn})`,
            kind:
              node.type === 'ArrowFunctionExpression' ? 'arrow_function' : 'function_expression',
            scope: ctx.scope,
            parentSymbolId: null,
            node,
            isAnonymous: true,
            isAsync: Boolean(node.async),
            isGenerator: Boolean(node.generator),
            signatureSummary: `(${summarizeParamNames(node.params as AstNode[] | undefined)}) => ...`,
            bindInScope: null,
          });
          walkFunctionBody(node, ctx, anonSym ?? undefined);
          return;
        }
        walkFunctionBody(node, ctx, assignedSym);
        return;
      }

      case 'ClassDeclaration':
      case 'ClassExpression': {
        const classSym = symbolByAstNode.get(node);
        const classScope =
          scopeByAstNode.get(node) ??
          createScope(
            'class',
            ctx.scope.id,
            classSym?.id ?? ctx.callerSymbolId,
            classSym?.id ?? ctx.enclosingClassSymbolId,
            node
          );
        const body = (node.body as AstNode | undefined)?.body;
        if (Array.isArray(body)) {
          const classCtx: WalkContext = {
            ...ctx,
            scope: classScope,
            callerSymbolId: classSym?.id ?? ctx.callerSymbolId,
            ownerPrefix: classSym?.qualifiedName ?? ctx.ownerPrefix,
            enclosingClassSymbolId: classSym?.id ?? ctx.enclosingClassSymbolId,
          };
          for (const member of body as AstNode[]) {
            if (member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') {
              walkFunctionBody(member, classCtx, symbolByAstNode.get(member));
            } else if (member.type === 'ClassProperty' || member.type === 'ClassPrivateProperty') {
              if (member.typeAnnotation) {
                walkNode(member.typeAnnotation as AstNode, { ...classCtx, inTypeContext: true });
              }
              if (member.value) {
                walkNode(member.value as AstNode, classCtx);
              }
            }
          }
        }
        return;
      }

      case 'ObjectMethod': {
        walkFunctionBody(node, ctx, symbolByAstNode.get(node));
        return;
      }

      case 'ObjectProperty': {
        if (node.computed) {
          walkNode(node.key as AstNode | undefined, ctx);
        }
        walkNode(node.value as AstNode | undefined, ctx);
        return;
      }

      case 'VariableDeclaration': {
        const decls = Array.isArray(node.declarations) ? (node.declarations as AstNode[]) : [];
        for (const d of decls) {
          const id = d.id as AstNode | undefined;
          const declSym = symbolByAstNode.get(d);
          if (id?.typeAnnotation) {
            walkNode(id.typeAnnotation as AstNode, {
              ...ctx,
              callerSymbolId: declSym?.id ?? ctx.callerSymbolId,
              inTypeContext: true,
            });
          }
          if (d.init) {
            walkNode(d.init as AstNode, {
              ...ctx,
              callerSymbolId: declSym?.id ?? ctx.callerSymbolId,
              inAwait: false,
            });
          }
        }
        return;
      }

      case 'TSInterfaceDeclaration': {
        const sym = symbolByAstNode.get(node);
        const typeCtx: WalkContext = {
          ...ctx,
          callerSymbolId: sym?.id ?? ctx.callerSymbolId,
          inTypeContext: true,
        };
        if (Array.isArray(node.extends)) {
          for (const ext of node.extends as AstNode[]) walkNode(ext, typeCtx);
        }
        walkNode(node.body as AstNode | undefined, typeCtx);
        return;
      }

      case 'TSTypeAliasDeclaration': {
        const sym = symbolByAstNode.get(node);
        walkNode(node.typeAnnotation as AstNode | undefined, {
          ...ctx,
          callerSymbolId: sym?.id ?? ctx.callerSymbolId,
          inTypeContext: true,
        });
        return;
      }

      case 'TSTypeReference': {
        const tn = node.typeName as AstNode | undefined;
        if (tn?.type === 'Identifier' && typeof tn.name === 'string') {
          pushReference(node, ctx, tn.name, true);
        } else if (
          tn?.type === 'TSQualifiedName' &&
          (tn.left as AstNode | undefined)?.type === 'Identifier' &&
          (tn.right as AstNode | undefined)?.type === 'Identifier'
        ) {
          pushReference(
            node,
            ctx,
            String((tn.left as AstNode).name),
            true,
            String((tn.right as AstNode).name)
          );
        }
        const typeParams = (node.typeParameters ?? node.typeArguments) as AstNode | undefined;
        if (typeParams && Array.isArray(typeParams.params)) {
          for (const tp of typeParams.params as AstNode[]) {
            walkNode(tp, { ...ctx, inTypeContext: true });
          }
        }
        return;
      }

      case 'AwaitExpression': {
        const arg = node.argument as AstNode | undefined;
        if (arg?.type === 'CallExpression' || arg?.type === 'OptionalCallExpression') {
          walkNode(arg, { ...ctx, inAwait: true });
        } else {
          walkNode(arg, { ...ctx, inAwait: false });
        }
        return;
      }

      case 'CallExpression':
      case 'OptionalCallExpression':
      case 'NewExpression': {
        const isCtor = node.type === 'NewExpression';
        pushCall(node, ctx, isCtor);

        // Walk callee internals only when callee is NOT a simple Identifier / MemberExpression
        // already accounted for by pushCall (avoid duplicating callee identifier as non-call reference!)
        const callee = node.callee as AstNode | undefined;
        if (callee) {
          if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
            const obj = callee.object as AstNode | undefined;
            if (obj && obj.type !== 'Identifier' && obj.type !== 'ThisExpression' && obj.type !== 'Super') {
              walkNode(obj, { ...ctx, inAwait: false });
            }
            if (callee.computed) {
              walkNode(callee.property as AstNode | undefined, { ...ctx, inAwait: false });
            }
          } else if (callee.type !== 'Identifier' && callee.type !== 'Super' && callee.type !== 'Import') {
            walkNode(callee, { ...ctx, inAwait: false });
          }
        }

        const typeArgs = (node.typeParameters ?? node.typeArguments) as AstNode | undefined;
        if (typeArgs && Array.isArray(typeArgs.params)) {
          for (const tp of typeArgs.params as AstNode[]) {
            walkNode(tp, { ...ctx, inTypeContext: true, inAwait: false });
          }
        }

        const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
        for (const a of args) {
          walkNode(a, { ...ctx, inAwait: false });
        }
        return;
      }

      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const obj = node.object as AstNode | undefined;
        const propName = getPropertyKeyName(
          node.property as AstNode | undefined,
          Boolean(node.computed)
        );
        if (!node.computed && obj?.type === 'Identifier' && typeof obj.name === 'string' && propName) {
          pushReference(node, ctx, obj.name, ctx.inTypeContext, propName);
          return;
        }
        walkNode(obj, { ...ctx, inAwait: false });
        if (node.computed) {
          walkNode(node.property as AstNode | undefined, { ...ctx, inAwait: false });
        }
        return;
      }

      case 'Identifier': {
        if (typeof node.name === 'string') {
          pushReference(node, ctx, node.name, ctx.inTypeContext);
        }
        return;
      }

      case 'JSXOpeningElement': {
        const nameNode = node.name as AstNode | undefined;
        // Uppercase JSX tags (`<MyComponent />`) reference a component symbol
        if (nameNode?.type === 'JSXIdentifier' && typeof nameNode.name === 'string') {
          if (/^[A-Z]/.test(nameNode.name)) {
            pushReference(nameNode, ctx, nameNode.name, false);
          }
        } else if (nameNode?.type === 'JSXMemberExpression') {
          const obj = nameNode.object as AstNode | undefined;
          const prop = nameNode.property as AstNode | undefined;
          if (
            obj?.type === 'JSXIdentifier' &&
            typeof obj.name === 'string' &&
            prop?.type === 'JSXIdentifier' &&
            typeof prop.name === 'string'
          ) {
            pushReference(nameNode, ctx, obj.name, false, prop.name);
          }
        }
        const attrs = Array.isArray(node.attributes) ? (node.attributes as AstNode[]) : [];
        for (const attr of attrs) {
          walkNode(attr, { ...ctx, inAwait: false });
        }
        return;
      }

      case 'JSXAttribute': {
        walkNode(node.value as AstNode | undefined, { ...ctx, inAwait: false });
        return;
      }

      case 'IfStatement':
      case 'ConditionalExpression': {
        walkNode(node.test as AstNode | undefined, { ...ctx, inAwait: false });
        const condCtx = { ...ctx, conditionalDepth: ctx.conditionalDepth + 1, inAwait: false };
        walkNode(node.consequent as AstNode | undefined, condCtx);
        walkNode(node.alternate as AstNode | undefined, condCtx);
        return;
      }

      case 'LogicalExpression': {
        walkNode(node.left as AstNode | undefined, { ...ctx, inAwait: false });
        walkNode(node.right as AstNode | undefined, {
          ...ctx,
          conditionalDepth: ctx.conditionalDepth + 1,
          inAwait: false,
        });
        return;
      }

      case 'SwitchCase': {
        walkNode(node.test as AstNode | undefined, { ...ctx, inAwait: false });
        const condCtx = { ...ctx, conditionalDepth: ctx.conditionalDepth + 1, inAwait: false };
        const consequent = Array.isArray(node.consequent) ? (node.consequent as AstNode[]) : [];
        for (const s of consequent) walkNode(s, condCtx);
        return;
      }

      case 'TryStatement': {
        walkNode(node.block as AstNode | undefined, { ...ctx, inAwait: false });
        if (node.handler) {
          const handler = node.handler as AstNode;
          const catchScope = createScope(
            'block',
            ctx.scope.id,
            ctx.callerSymbolId,
            ctx.enclosingClassSymbolId,
            handler
          );
          if (handler.param) {
            const pList: Array<{ name: string; node: AstNode }> = [];
            collectPatternBindings(handler.param as AstNode, pList);
            for (const p of pList) {
              catchScope.bindings.set(p.name, { name: p.name, bindingKind: 'catch_param' });
            }
          }
          const body = handler.body as AstNode | undefined;
          const stmts = Array.isArray(body?.body) ? (body!.body as AstNode[]) : [];
          declareStatementsInScope(stmts, catchScope, ctx.ownerPrefix);
          const catchCtx: WalkContext = {
            ...ctx,
            scope: catchScope,
            conditionalDepth: ctx.conditionalDepth + 1,
            inAwait: false,
          };
          for (const s of stmts) walkNode(s, catchCtx);
        }
        walkNode(node.finalizer as AstNode | undefined, { ...ctx, inAwait: false });
        return;
      }

      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const loopScope = createScope(
          'block',
          ctx.scope.id,
          ctx.callerSymbolId,
          ctx.enclosingClassSymbolId,
          node
        );
        const loopCtx: WalkContext = {
          ...ctx,
          scope: loopScope,
          conditionalDepth: ctx.conditionalDepth + 1,
          inAwait: false,
        };
        const initOrLeft = (node.init ?? node.left) as AstNode | undefined;
        if (initOrLeft?.type === 'VariableDeclaration') {
          declareStatementsInScope([initOrLeft], loopScope, ctx.ownerPrefix);
        }
        walkNode(initOrLeft, loopCtx);
        walkNode((node.test ?? node.right) as AstNode | undefined, loopCtx);
        walkNode(node.update as AstNode | undefined, loopCtx);
        walkNode(node.body as AstNode | undefined, loopCtx);
        return;
      }

      case 'AssignmentExpression': {
        // Avoid treating simple assignment LHS identifier as a read reference when it's `exports.x = ...`
        walkNode(node.right as AstNode | undefined, { ...ctx, inAwait: false });
        const left = node.left as AstNode | undefined;
        if (left && left.type !== 'Identifier') {
          walkNode(left, { ...ctx, inAwait: false });
        }
        return;
      }

      case 'TSPropertySignature':
      case 'TSMethodSignature': {
        walkNode(node.typeAnnotation as AstNode | undefined, { ...ctx, inTypeContext: true });
        return;
      }

      default: {
        // Generic safe child walk for all remaining statement/expression/type nodes
        for (const [key, value] of Object.entries(node)) {
          if (
            key === 'type' ||
            key === 'loc' ||
            key === 'start' ||
            key === 'end' ||
            key === 'extra' ||
            key === 'tokens' ||
            key === 'comments' ||
            key === 'leadingComments' ||
            key === 'trailingComments' ||
            key === 'innerComments'
          ) {
            continue;
          }
          if (Array.isArray(value)) {
            for (const item of value) {
              if (item && typeof item === 'object' && typeof (item as AstNode).type === 'string') {
                walkNode(item as AstNode, { ...ctx, inAwait: false });
              }
            }
          } else if (
            value &&
            typeof value === 'object' &&
            typeof (value as AstNode).type === 'string'
          ) {
            walkNode(value as AstNode, { ...ctx, inAwait: false });
          }
        }
      }
    }
  };

  // Run Pass 1 + Pass 2 on module body
  const bodyStmts = Array.isArray(program.body) ? (program.body as AstNode[]) : [];
  declareStatementsInScope(bodyStmts, rootScope, '');

  const rootCtx: WalkContext = {
    scope: rootScope,
    callerSymbolId: null,
    ownerPrefix: '',
    enclosingClassSymbolId: null,
    conditionalDepth: 0,
    inAwait: false,
    inTypeContext: false,
  };

  for (const stmt of bodyStmts) {
    walkNode(stmt, rootCtx);
  }

  return {
    filePath,
    lineCount,
    symbols,
    omittedSymbolsCount,
    scopes,
    rootScopeId: rootScope.id,
    imports,
    exports: exportsList,
    heritage,
    references,
    callSites,
    classMembersByClassId,
    objectMembersByObjectId,
  };
}
