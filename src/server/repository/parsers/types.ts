import type { ImportKind } from '../../../types/repository';

export interface ParsedRawImport {
  specifier: string | null;
  rawExpression?: string;
  importKind: ImportKind;
  isTypeOnly: boolean;
  isDynamic: boolean;
  importedSymbols: string[];
  startLine: number;
  endLine: number;
  startColumn: number;
  excerpt: string;
}

export interface ParsedSourceModuleResult {
  status: 'parsed' | 'parsed_with_warnings' | 'parse_failed';
  imports: ParsedRawImport[];
  exportedSymbols: string[];
  functions: string[];
  classes: string[];
  envVarReferences: string[];
  diagnostics: string[];
  /** Transient in-memory AST program reused by symbol analysis during a scan; never persisted. */
  astProgram?: unknown;
}

/**
 * Extensible static parser contract so Python, Go, Rust, Java, and other languages
 * can be added cleanly in future phases without modifying ingestion or graph logic.
 */
export interface LanguageParserAdapter {
  readonly id: string;
  readonly supportedExtensions: ReadonlySet<string>;
  supports(filePath: string, extension: string): boolean;
  parse(filePath: string, sourceCode: string): ParsedSourceModuleResult;
}
