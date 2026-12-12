import { parse as babelParse, type ParserPlugin } from '@babel/parser';
import path from 'node:path';
import type {
  LanguageParserAdapter,
  ParsedRawImport,
  ParsedSourceModuleResult,
} from './types';

const SUPPORTED_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
]);

interface AstNode {
  type: string;
  loc?: {
    start?: { line: number; column: number };
    end?: { line: number; column: number };
  } | null;
  [key: string]: unknown;
}

function getSafeExcerpt(lines: string[], startLine: number): string {
  const raw = lines[Math.max(0, startLine - 1)] ?? '';
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '[REDACTED]')
    .slice(0, 180);
}

function extractStaticStringLiteral(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === 'StringLiteral' && typeof node.value === 'string') {
    return node.value;
  }
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const quasi = node.quasis[0] as { value?: { cooked?: string; raw?: string } };
    return quasi?.value?.cooked ?? quasi?.value?.raw ?? null;
  }
  return null;
}

function summarizeExpression(node: AstNode | null | undefined): string {
  if (!node) return 'unknown_expression';
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'TemplateLiteral') return 'template_literal';
  if (node.type === 'BinaryExpression') return 'concatenated_expression';
  return node.type;
}

function getPluginsForExtension(ext: string): ParserPlugin[] {
  const isTs = ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts';
  const isJsx = ext === '.jsx' || ext === '.tsx' || ext === '.js';
  const plugins: ParserPlugin[] = ['decorators-legacy', 'exportDefaultFrom'];
  if (isTs) {
    plugins.unshift('typescript');
  }
  if (isJsx) {
    plugins.unshift('jsx');
  }
  return plugins;
}

function walkAst(root: unknown, visitor: (node: AstNode) => void, visited = new Set<object>()): void {
  if (!root || typeof root !== 'object') return;
  if (visited.has(root as object)) return;
  visited.add(root as object);

  if (Array.isArray(root)) {
    for (const item of root) {
      walkAst(item, visitor, visited);
    }
    return;
  }

  const node = root as AstNode;
  if (typeof node.type === 'string') {
    visitor(node);
  }

  for (const [key, val] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'tokens' || key === 'comments' || key === 'extra') {
      continue;
    }
    if (val && typeof val === 'object') {
      walkAst(val, visitor, visited);
    }
  }
}

function extractDeclarationNames(decl: AstNode | null | undefined): string[] {
  if (!decl) return [];
  if (
    (decl.type === 'FunctionDeclaration' ||
      decl.type === 'ClassDeclaration' ||
      decl.type === 'TSInterfaceDeclaration' ||
      decl.type === 'TSTypeAliasDeclaration' ||
      decl.type === 'TSEnumDeclaration') &&
    decl.id &&
    typeof (decl.id as AstNode).name === 'string'
  ) {
    return [(decl.id as AstNode).name as string];
  }
  if (decl.type === 'VariableDeclaration' && Array.isArray(decl.declarations)) {
    const names: string[] = [];
    for (const d of decl.declarations as AstNode[]) {
      const id = d.id as AstNode | undefined;
      if (id?.type === 'Identifier' && typeof id.name === 'string') {
        names.push(id.name);
      } else if (id?.type === 'ObjectPattern' && Array.isArray(id.properties)) {
        for (const prop of id.properties as AstNode[]) {
          const val = prop.value as AstNode | undefined;
          if (val?.type === 'Identifier' && typeof val.name === 'string') {
            names.push(val.name);
          }
        }
      }
    }
    return names;
  }
  return [];
}

/**
 * Mature AST-based static parser for JavaScript, TypeScript, JSX, and TSX powered by @babel/parser.
 * Never executes repository code and recovers cleanly from syntax errors.
 */
export class JsTsStaticParser implements LanguageParserAdapter {
  readonly id = 'js_ts_babel_ast';
  readonly supportedExtensions = SUPPORTED_EXTENSIONS;

  supports(filePath: string, extension?: string): boolean {
    const ext = (extension || path.posix.extname(filePath)).toLowerCase();
    return this.supportedExtensions.has(ext);
  }

  parse(filePath: string, sourceCode: string): ParsedSourceModuleResult {
    const ext = path.posix.extname(filePath).toLowerCase();
    const lines = sourceCode.split(/\r?\n/);
    const diagnostics: string[] = [];

    let ast: unknown;
    try {
      ast = babelParse(sourceCode, {
        sourceType: 'unambiguous',
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowImportExportEverywhere: true,
        plugins: getPluginsForExtension(ext),
      });
    } catch (firstErr) {
      // Fallback attempt without JSX if a plain .js file contains TypeScript-like syntax or vice versa
      try {
        const retryPlugins = getPluginsForExtension(ext).filter((p) => p !== 'jsx');
        ast = babelParse(sourceCode, {
          sourceType: 'unambiguous',
          errorRecovery: true,
          allowReturnOutsideFunction: true,
          allowAwaitOutsideFunction: true,
          allowImportExportEverywhere: true,
          plugins: retryPlugins,
        });
      } catch (secondErr) {
        const msg = secondErr instanceof Error ? secondErr.message : String(firstErr);
        return {
          status: 'parse_failed',
          imports: [],
          exportedSymbols: [],
          functions: [],
          classes: [],
          envVarReferences: [],
          diagnostics: [`AST parse failure: ${msg.slice(0, 180)}`],
        };
      }
    }

    const astErrors = (ast as { errors?: Array<{ message?: string }> })?.errors;
    if (Array.isArray(astErrors) && astErrors.length > 0) {
      for (const err of astErrors.slice(0, 5)) {
        diagnostics.push(`Recovered syntax warning: ${String(err.message ?? 'parse error').slice(0, 140)}`);
      }
    }

    const imports: ParsedRawImport[] = [];
    const exportedSymbols = new Set<string>();
    const functions = new Set<string>();
    const classes = new Set<string>();
    const envVarReferences = new Set<string>();

    const program = (ast as { program?: AstNode })?.program;
    if (!program) {
      return {
        status: 'parse_failed',
        imports: [],
        exportedSymbols: [],
        functions: [],
        classes: [],
        envVarReferences: [],
        diagnostics: ['Parser produced an empty AST program.'],
      };
    }

    walkAst(program, (node) => {
      const startLine = node.loc?.start?.line ?? 1;
      const endLine = node.loc?.end?.line ?? startLine;
      const startColumn = (node.loc?.start?.column ?? 0) + 1;

      if (node.type === 'ImportDeclaration') {
        const source = node.source as AstNode | undefined;
        const specifier = extractStaticStringLiteral(source);
        const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
        const declIsTypeOnly = node.importKind === 'type';
        const allSpecifiersTypeOnly =
          specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type');
        const isTypeOnly = declIsTypeOnly || allSpecifiersTypeOnly;

        const symbols: string[] = [];
        for (const s of specifiers) {
          if (s.type === 'ImportDefaultSpecifier') {
            symbols.push('default');
          } else if (s.type === 'ImportNamespaceSpecifier') {
            const local = s.local as AstNode | undefined;
            symbols.push(`* as ${typeof local?.name === 'string' ? local.name : 'ns'}`);
          } else if (s.type === 'ImportSpecifier') {
            const imported = s.imported as AstNode | undefined;
            const symName =
              typeof imported?.name === 'string'
                ? imported.name
                : typeof imported?.value === 'string'
                  ? imported.value
                  : 'named';
            symbols.push(s.importKind === 'type' ? `type ${symName}` : symName);
          }
        }

        imports.push({
          specifier,
          importKind: isTypeOnly ? 'type_import' : 'esm_import',
          isTypeOnly,
          isDynamic: false,
          importedSymbols: symbols.slice(0, 20),
          startLine,
          endLine,
          startColumn,
          excerpt: getSafeExcerpt(lines, startLine),
        });
        return;
      }

      if (node.type === 'ExportNamedDeclaration') {
        const decl = node.declaration as AstNode | undefined;
        for (const name of extractDeclarationNames(decl)) {
          exportedSymbols.add(name);
        }

        const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
        const exportedNames: string[] = [];
        for (const s of specifiers) {
          const exp = s.exported as AstNode | undefined;
          const name =
            typeof exp?.name === 'string'
              ? exp.name
              : typeof exp?.value === 'string'
                ? exp.value
                : undefined;
          if (name) {
            exportedSymbols.add(name);
            exportedNames.push(name);
          }
        }

        const source = node.source as AstNode | undefined;
        if (source) {
          const specifier = extractStaticStringLiteral(source);
          const isTypeOnly =
            node.exportKind === 'type' ||
            (specifiers.length > 0 && specifiers.every((s) => s.exportKind === 'type'));
          imports.push({
            specifier,
            importKind: isTypeOnly ? 'type_reexport' : 'esm_reexport',
            isTypeOnly,
            isDynamic: false,
            importedSymbols: exportedNames.slice(0, 20),
            startLine,
            endLine,
            startColumn,
            excerpt: getSafeExcerpt(lines, startLine),
          });
        }
        return;
      }

      if (node.type === 'ExportAllDeclaration') {
        const source = node.source as AstNode | undefined;
        const specifier = extractStaticStringLiteral(source);
        const isTypeOnly = node.exportKind === 'type';
        exportedSymbols.add('*');
        imports.push({
          specifier,
          importKind: isTypeOnly ? 'type_reexport' : 'esm_reexport',
          isTypeOnly,
          isDynamic: false,
          importedSymbols: ['*'],
          startLine,
          endLine,
          startColumn,
          excerpt: getSafeExcerpt(lines, startLine),
        });
        return;
      }

      if (node.type === 'ExportDefaultDeclaration') {
        exportedSymbols.add('default');
        const decl = node.declaration as AstNode | undefined;
        for (const name of extractDeclarationNames(decl)) {
          exportedSymbols.add(name);
        }
        return;
      }

      if (node.type === 'FunctionDeclaration') {
        const id = node.id as AstNode | undefined;
        if (typeof id?.name === 'string') {
          functions.add(id.name);
        }
        return;
      }

      if (node.type === 'ClassDeclaration') {
        const id = node.id as AstNode | undefined;
        if (typeof id?.name === 'string') {
          classes.add(id.name);
        }
        return;
      }

      // Dynamic import(...) — Babel v8 uses ESTree ImportExpression { source }
      if (node.type === 'ImportExpression') {
        const source = node.source as AstNode | undefined;
        const specifier = extractStaticStringLiteral(source);
        imports.push({
          specifier,
          rawExpression: specifier === null ? summarizeExpression(source) : undefined,
          importKind: 'dynamic_import',
          isTypeOnly: false,
          isDynamic: true,
          importedSymbols: [],
          startLine,
          endLine,
          startColumn,
          excerpt: getSafeExcerpt(lines, startLine),
        });
        return;
      }

      if (node.type === 'CallExpression') {
        const callee = node.callee as AstNode | undefined;
        const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];

        // Dynamic import(...) — legacy Babel AST fallback
        if (callee?.type === 'Import' && args.length >= 1) {
          const specifier = extractStaticStringLiteral(args[0]);
          imports.push({
            specifier,
            rawExpression: specifier === null ? summarizeExpression(args[0]) : undefined,
            importKind: 'dynamic_import',
            isTypeOnly: false,
            isDynamic: true,
            importedSymbols: [],
            startLine,
            endLine,
            startColumn,
            excerpt: getSafeExcerpt(lines, startLine),
          });
          return;
        }

        // CommonJS require(...)
        if (callee?.type === 'Identifier' && callee.name === 'require' && args.length >= 1) {
          const specifier = extractStaticStringLiteral(args[0]);
          imports.push({
            specifier,
            rawExpression: specifier === null ? summarizeExpression(args[0]) : undefined,
            importKind: 'commonjs_require',
            isTypeOnly: false,
            isDynamic: specifier === null,
            importedSymbols: [],
            startLine,
            endLine,
            startColumn,
            excerpt: getSafeExcerpt(lines, startLine),
          });
          return;
        }
      }

      // Safe environment variable NAME extraction: process.env.FOO or import.meta.env.VITE_FOO
      if (node.type === 'MemberExpression' && !node.computed) {
        const obj = node.object as AstNode | undefined;
        const prop = node.property as AstNode | undefined;
        const envName = typeof prop?.name === 'string' ? prop.name : null;
        if (envName && /^[A-Z][A-Z0-9_]{1,63}$/.test(envName) && obj?.type === 'MemberExpression') {
          const innerObj = obj.object as AstNode | undefined;
          const innerProp = obj.property as AstNode | undefined;
          const isProcessEnv =
            innerObj?.type === 'Identifier' &&
            innerObj.name === 'process' &&
            innerProp?.type === 'Identifier' &&
            innerProp.name === 'env';
          const isImportMetaEnv =
            innerObj?.type === 'MetaProperty' &&
            innerProp?.type === 'Identifier' &&
            innerProp.name === 'env';
          if (isProcessEnv || isImportMetaEnv) {
            envVarReferences.add(envName);
          }
        }
      }
    });

    return {
      status: diagnostics.length > 0 ? 'parsed_with_warnings' : 'parsed',
      imports,
      exportedSymbols: Array.from(exportedSymbols).slice(0, 60),
      functions: Array.from(functions).slice(0, 60),
      classes: Array.from(classes).slice(0, 40),
      envVarReferences: Array.from(envVarReferences).sort().slice(0, 40),
      diagnostics,
      astProgram: program,
    };
  }
}

export const defaultJsTsParser = new JsTsStaticParser();
