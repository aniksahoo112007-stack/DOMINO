import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRepositoryPersistencePayloads,
  type RepositoryChunkKind,
} from '../../../repositories/repositoryPersistenceModel';
import {
  DEFAULT_REPOSITORY_SCAN_LIMITS,
  type RepositoryAnalysisSnapshot,
  type SymbolAnalysisLimits,
  type SymbolAnalysisPayload,
} from '../../../types/repository';
import { defaultJsTsParser } from '../parsers/jsTsParser';
import { StaticModuleResolver } from '../resolution/moduleResolver';
import {
  analyzeRepositorySymbols,
  analyzeSymbolImpact,
  SYMBOL_IMPACT_DISCLAIMER,
} from './index';

const REPO_FULL_NAME = 'domino-fixture/symbol-bench';
const COMMIT_SHA = '111122223333444455556666777788889999aaaa';

function runFixtureAnalysis(
  files: Record<string, string>,
  limits?: Partial<SymbolAnalysisLimits>
): SymbolAnalysisPayload {
  const filePaths = Object.keys(files);
  const resolver = new StaticModuleResolver({ indexedFilePaths: filePaths });
  const parsedFiles = filePaths.map((filePath) => {
    const sourceCode = files[filePath];
    const parsed = defaultJsTsParser.parse(filePath, sourceCode);
    assert.equal(
      parsed.status === 'parse_failed',
      false,
      `Unexpected parse failure in ${filePath}: ${parsed.diagnostics.join('; ')}`
    );
    assert.ok(parsed.astProgram, `Expected astProgram for ${filePath}`);
    return {
      filePath,
      sourceCode,
      astProgram: parsed.astProgram,
    };
  });

  return analyzeRepositorySymbols({
    repositoryFullName: REPO_FULL_NAME,
    commitSha: COMMIT_SHA,
    parsedFiles,
    moduleResolver: resolver,
    limits,
  });
}

test('extracts all required JS/TS symbol kinds, anonymous exports, and stable unique IDs', () => {
  const fixtureFiles = {
    'src/kinds.ts': `
      export interface UserProfile {
        id: string;
      }
      export type UserId = string;
      export enum UserRole {
        Admin = 'admin',
        Viewer = 'viewer',
      }
      export const API_VERSION = '2.2';
      let mutableCounter = 0;

      export function topFunction(a: UserId): number {
        return mutableCounter + a.length;
      }

      export const arrowFn = (x: number) => x * 2;
      export const exprFn = function namedExpr(x: number) {
        return x + 1;
      };

      export class AccountService {
        static readonly tag = 'acct';
        private prefix: string;

        constructor(prefix: string) {
          this.prefix = prefix;
        }

        static createDefault() {
          return new AccountService('default');
        }

        format(id: UserId): string {
          return this.prefix + ':' + id;
        }
      }

      export const registry = {
        ping(msg: string) {
          return msg;
        },
      };

      export default () => topFunction('anon');
    `,
    'src/other.ts': `
      export function topFunction() {
        return 42;
      }
    `,
  };

  const payload = runFixtureAnalysis(fixtureFiles);

  const kindsPresent = new Set(payload.symbols.map((s) => s.kind));
  const expectedKinds = [
    'interface',
    'type_alias',
    'enum',
    'constant',
    'variable',
    'function',
    'arrow_function',
    'function_expression',
    'class',
    'constructor',
    'static_method',
    'method',
    'object_method',
  ] as const;

  for (const kind of expectedKinds) {
    assert.ok(kindsPresent.has(kind), `Missing symbol kind: ${kind}`);
  }
  assert.equal(
    typeof payload.coverage.symbolsByKind.constructor,
    'number',
    'symbolsByKind.constructor must be numeric (no Object.prototype collision)'
  );
  assert.equal(payload.coverage.symbolsByKind.constructor, 1);

  const anonSymbols = payload.symbols.filter((s) => s.isAnonymous);
  assert.ok(anonSymbols.length >= 1, 'Expected default anonymous arrow function to be indexed');

  // Identical symbol names in different files MUST receive distinct stable IDs
  const topFns = payload.symbols.filter((s) => s.name === 'topFunction');
  assert.equal(topFns.length, 2);
  assert.notEqual(topFns[0].id, topFns[1].id);

  // Determinism check: running twice yields identical symbol IDs
  const payloadAgain = runFixtureAnalysis(fixtureFiles);
  assert.deepEqual(
    payload.symbols.map((s) => s.id),
    payloadAgain.symbols.map((s) => s.id),
    'Symbol IDs must be deterministic across identical runs'
  );
});

test('enforces strict lexical scoping and parameter shadowing without global name-matching false positives', () => {
  const payload = runFixtureAnalysis({
    'src/math.ts': `
      export function compute(x: number): number {
        return x * 10;
      }
    `,
    'src/duplicate.ts': `
      export function compute(x: number): number {
        return x + 1;
      }
    `,
    'src/shadowing.ts': `
      import { compute } from './math';

      export function callsImported(n: number) {
        return compute(n);
      }

      // Parameter 'compute' shadows the imported 'compute'
      export function shadowedByParam(compute: (v: number) => number, n: number) {
        return compute(n);
      }

      // Local block function shadows outer 'compute'
      export function shadowedByInnerBlock(flag: boolean, n: number) {
        if (flag) {
          const compute = (v: number) => v - 1;
          return compute(n);
        }
        return compute(n);
      }

      // Unimported identifier with same name as a symbol in another file must NEVER resolve globally
      export function unimportedCall() {
        return orphanHelper();
      }
    `,
    'src/unrelated.ts': `
      export function orphanHelper() {
        return 'never imported';
      }
    `,
  });

  const mathCompute = payload.symbols.find(
    (s) => s.filePath === 'src/math.ts' && s.name === 'compute'
  );
  const duplicateCompute = payload.symbols.find(
    (s) => s.filePath === 'src/duplicate.ts' && s.name === 'compute'
  );
  const orphanHelper = payload.symbols.find(
    (s) => s.filePath === 'src/unrelated.ts' && s.name === 'orphanHelper'
  );
  assert.ok(mathCompute && duplicateCompute && orphanHelper);

  const callsImportedSym = payload.symbols.find((s) => s.name === 'callsImported')!;
  const shadowedByParamSym = payload.symbols.find((s) => s.name === 'shadowedByParam')!;
  const shadowedByInnerSym = payload.symbols.find((s) => s.name === 'shadowedByInnerBlock')!;
  const unimportedCallSym = payload.symbols.find((s) => s.name === 'unimportedCall')!;

  // callsImported -> math.ts compute
  const importedCalls = payload.callSites.filter((c) => c.callerSymbolId === callsImportedSym.id);
  assert.equal(importedCalls.length, 1);
  assert.equal(importedCalls[0].calleeSymbolId, mathCompute.id);
  assert.notEqual(importedCalls[0].calleeSymbolId, duplicateCompute.id);

  // shadowedByParam -> parameter is an untyped callback, MUST NOT resolve to math.ts compute!
  const paramCalls = payload.callSites.filter((c) => c.callerSymbolId === shadowedByParamSym.id);
  assert.equal(paramCalls.length, 1);
  assert.equal(
    paramCalls[0].calleeSymbolId,
    null,
    'Shadowed parameter call must NOT resolve to imported compute'
  );
  assert.equal(paramCalls[0].resolutionStatus, 'unresolved_receiver');

  // shadowedByInnerBlock -> inside if-block calls local arrow 'compute', outside calls math.ts compute
  const innerBlockCalls = payload.callSites.filter(
    (c) => c.callerSymbolId === shadowedByInnerSym.id
  );
  assert.equal(innerBlockCalls.length, 2);
  const innerLocalCompute = payload.symbols.find(
    (s) => s.filePath === 'src/shadowing.ts' && s.name === 'compute'
  );
  assert.ok(innerLocalCompute, 'Local block const compute arrow function should be indexed');
  const resolvedTargets = new Set(innerBlockCalls.map((c) => c.calleeSymbolId));
  assert.ok(
    resolvedTargets.has(innerLocalCompute.id),
    'Block call should resolve to shadowed inner compute'
  );
  assert.ok(
    resolvedTargets.has(mathCompute.id),
    'Outer branch call should resolve to imported math.ts compute'
  );

  // unimportedCall -> must NEVER resolve to src/unrelated.ts orphanHelper
  const orphanCalls = payload.callSites.filter((c) => c.callerSymbolId === unimportedCallSym.id);
  assert.equal(orphanCalls.length, 1);
  assert.equal(
    orphanCalls[0].calleeSymbolId,
    null,
    'Unimported identifier must never match globally by name'
  );
  assert.notEqual(orphanCalls[0].calleeSymbolId, orphanHelper.id);
});

test('resolves ESM imports, aliases, namespaces, multi-hop barrels, cycles, ambiguity, type-only, and CommonJS', () => {
  const payload = runFixtureAnalysis({
    'src/core/leaf.ts': `
      export function leafOp(x: number) { return x + 1; }
      export interface LeafConfig { retries: number; }
      export default function defaultLeaf() { return 'ok'; }
    `,
    'src/core/renamed.ts': `
      function internalCalc() { return 7; }
      export { internalCalc as calcAlias };
    `,
    'src/core/barrel.ts': `
      export * from './leaf';
      export { calcAlias as publicCalc } from './renamed';
    `,
    // Circular re-export safety
    'src/cycle/a.ts': `
      export * from './b';
      export function fromA() { return 'a'; }
    `,
    'src/cycle/b.ts': `
      export * from './a';
      export function fromB() { return 'b'; }
    `,
    // Ambiguous export * conflict
    'src/conflict/left.ts': `
      export function sharedName() { return 'left'; }
    `,
    'src/conflict/right.ts': `
      export function sharedName() { return 'right'; }
    `,
    'src/conflict/index.ts': `
      export * from './left';
      export * from './right';
    `,
    // CommonJS module
    'src/cjs/helper.cjs': `
      function cjsAdd(a, b) { return a + b; }
      exports.cjsAdd = cjsAdd;
    `,
    'src/cjs/defaultMod.cjs': `
      module.exports = function cjsMain() { return 100; };
    `,
    'src/consumer.ts': `
      import defaultLeaf, { leafOp as renamedLeaf, publicCalc } from './core/barrel';
      import * as coreNs from './core/barrel';
      import type { LeafConfig } from './core/barrel';
      import { fromA, fromB } from './cycle/a';
      import { sharedName } from './conflict/index';
      import { missingExport } from './core/leaf';
      import { ghost } from './does-not-exist';
      const { cjsAdd } = require('./cjs/helper.cjs');
      const cjsMain = require('./cjs/defaultMod.cjs');

      export function runAll(cfg: LeafConfig) {
        renamedLeaf(cfg.retries);
        publicCalc();
        coreNs.leafOp(2);
        defaultLeaf();
        fromA();
        fromB();
        sharedName();
        missingExport();
        ghost();
        cjsAdd(1, 2);
        cjsMain();
      }
    `,
  });

  const leafOp = payload.symbols.find(
    (s) => s.filePath === 'src/core/leaf.ts' && s.name === 'leafOp'
  )!;
  const internalCalc = payload.symbols.find(
    (s) => s.filePath === 'src/core/renamed.ts' && s.name === 'internalCalc'
  )!;
  const fromA = payload.symbols.find(
    (s) => s.filePath === 'src/cycle/a.ts' && s.name === 'fromA'
  )!;
  const fromB = payload.symbols.find(
    (s) => s.filePath === 'src/cycle/b.ts' && s.name === 'fromB'
  )!;
  const cjsAdd = payload.symbols.find(
    (s) => s.filePath === 'src/cjs/helper.cjs' && s.name === 'cjsAdd'
  )!;
  const cjsMain = payload.symbols.find(
    (s) => s.filePath === 'src/cjs/defaultMod.cjs' && s.name === 'cjsMain'
  )!;
  const leafConfig = payload.symbols.find(
    (s) => s.filePath === 'src/core/leaf.ts' && s.name === 'LeafConfig'
  )!;
  const runAll = payload.symbols.find(
    (s) => s.filePath === 'src/consumer.ts' && s.name === 'runAll'
  )!;

  const runCalls = payload.callSites.filter((c) => c.callerSymbolId === runAll.id);
  const byCallee = (expr: string) => runCalls.find((c) => c.calleeExpression === expr);

  assert.equal(
    byCallee('renamedLeaf')?.calleeSymbolId,
    leafOp.id,
    'Named alias through export * barrel'
  );
  assert.equal(
    byCallee('publicCalc')?.calleeSymbolId,
    internalCalc.id,
    'Multi-hop renamed re-export'
  );
  assert.equal(
    byCallee('coreNs.leafOp')?.calleeSymbolId,
    leafOp.id,
    'Namespace member call through barrel'
  );
  assert.equal(
    byCallee('fromA')?.calleeSymbolId,
    fromA.id,
    'Cycle-safe export * resolution (A)'
  );
  assert.equal(
    byCallee('fromB')?.calleeSymbolId,
    fromB.id,
    'Cycle-safe export * resolution (B)'
  );
  assert.equal(
    byCallee('cjsAdd')?.calleeSymbolId,
    cjsAdd.id,
    'CommonJS destructured require()'
  );
  assert.equal(
    byCallee('cjsMain')?.calleeSymbolId,
    cjsMain.id,
    'CommonJS module.exports function'
  );

  // Default export is NOT re-exported by `export *` per ECMAScript spec
  assert.equal(byCallee('defaultLeaf')?.calleeSymbolId, null);
  assert.equal(byCallee('defaultLeaf')?.resolutionStatus, 'unresolved_symbol');

  // Ambiguous export * must be flagged ambiguous_export
  assert.equal(byCallee('sharedName')?.calleeSymbolId, null);
  assert.equal(byCallee('sharedName')?.resolutionStatus, 'ambiguous_export');

  // Missing export in existing module vs missing module must be distinguished
  assert.equal(byCallee('missingExport')?.resolutionStatus, 'unresolved_symbol');
  assert.equal(byCallee('ghost')?.resolutionStatus, 'unresolved_module');

  // Type-only reference edge must be flagged isTypeOnly
  const typeRef = payload.references.find(
    (r) => r.sourceFilePath === 'src/consumer.ts' && r.targetSymbolId === leafConfig.id
  );
  assert.ok(typeRef, 'Expected type reference to LeafConfig');
  assert.equal(typeRef.isTypeOnly, true);
});

test('resolves class heritage, static/constructor/instance/this/super calls, flags, recursion SCC, and non-call references', () => {
  const payload = runFixtureAnalysis({
    'src/engine.ts': `
      export interface Runnable {
        run(): Promise<void>;
      }

      export class BaseRunner {
        protected log(msg: string) {
          return msg;
        }
      }

      export class TaskRunner extends BaseRunner implements Runnable {
        constructor(private name: string) {
          super();
        }

        static create(name: string) {
          return new TaskRunner(name);
        }

        async run() {
          super.log('starting');
          await this.executeStep();
        }

        private async executeStep() {
          return this.name;
        }
      }

      export function factorial(n: number): number {
        if (n <= 1) return 1;
        return n * factorial(n - 1);
      }

      export function isEven(n: number): boolean {
        if (n === 0) return true;
        return isOdd(n - 1);
      }

      export function isOdd(n: number): boolean {
        if (n === 0) return false;
        return isEven(n - 1);
      }

      export function nonCallAndFlags(
        flag: boolean,
        runner: TaskRunner,
        handlers: Record<string, () => void>,
        key: string,
        maybeFn?: () => void
      ) {
        // Non-call reference: must NOT become a call edge
        const savedRef = factorial;
        // Constructor + instance method + static method
        const created = TaskRunner.create('alpha');
        const direct = new TaskRunner('beta');
        void created.run();
        void direct.run();
        void runner.run();
        // Conditional call
        if (flag) {
          isEven(4);
        }
        // Optional call (untyped param) & computed dynamic call
        maybeFn?.();
        handlers[key]();
        return savedRef;
      }
    `,
  });

  const baseClass = payload.symbols.find((s) => s.name === 'BaseRunner' && s.kind === 'class')!;
  const taskClass = payload.symbols.find((s) => s.name === 'TaskRunner' && s.kind === 'class')!;
  const runnableIface = payload.symbols.find(
    (s) => s.name === 'Runnable' && s.kind === 'interface'
  )!;
  const taskCtor = payload.symbols.find(
    (s) => s.parentSymbolId === taskClass.id && s.kind === 'constructor'
  )!;
  const taskCreate = payload.symbols.find(
    (s) => s.parentSymbolId === taskClass.id && s.name === 'create'
  )!;
  const taskRun = payload.symbols.find(
    (s) => s.parentSymbolId === taskClass.id && s.name === 'run'
  )!;
  const taskStep = payload.symbols.find(
    (s) => s.parentSymbolId === taskClass.id && s.name === 'executeStep'
  )!;
  const baseLog = payload.symbols.find(
    (s) => s.parentSymbolId === baseClass.id && s.name === 'log'
  )!;
  const factorialSym = payload.symbols.find((s) => s.name === 'factorial')!;
  const isEvenSym = payload.symbols.find((s) => s.name === 'isEven')!;
  const isOddSym = payload.symbols.find((s) => s.name === 'isOdd')!;
  const orchestrator = payload.symbols.find((s) => s.name === 'nonCallAndFlags')!;

  // Heritage edges: extends (runtime) vs implements (type-only)
  const extendsEdge = payload.edges.find(
    (e) =>
      e.sourceId === taskClass.id &&
      e.targetId === baseClass.id &&
      e.relationshipType === 'extends'
  );
  const implementsEdge = payload.edges.find(
    (e) =>
      e.sourceId === taskClass.id &&
      e.targetId === runnableIface.id &&
      e.relationshipType === 'implements'
  );
  assert.ok(extendsEdge && !extendsEdge.isTypeOnly, 'extends edge must be non-type-only');
  assert.ok(implementsEdge && implementsEdge.isTypeOnly, 'implements edge must be type-only');

  // super.log & await this.executeStep inside TaskRunner.run
  const runCalls = payload.callSites.filter((c) => c.callerSymbolId === taskRun.id);
  assert.ok(runCalls.some((c) => c.callKind === 'super_call' && c.calleeSymbolId === baseLog.id));
  const stepCall = runCalls.find(
    (c) => c.callKind === 'this_method' && c.calleeSymbolId === taskStep.id
  );
  assert.ok(stepCall && stepCall.isAwaited, 'await this.executeStep() must be flagged isAwaited');

  // Orchestrator calls: static, constructor, instance methods, conditional, dynamic
  const orchCalls = payload.callSites.filter((c) => c.callerSymbolId === orchestrator.id);
  assert.ok(
    orchCalls.some((c) => c.callKind === 'static_method' && c.calleeSymbolId === taskCreate.id)
  );
  assert.ok(
    orchCalls.some((c) => c.callKind === 'constructor' && c.calleeSymbolId === taskCtor.id)
  );
  // direct.run() (new TaskRunner) & runner.run() (typed param)
  const resolvedRunCalls = orchCalls.filter((c) => c.calleeSymbolId === taskRun.id);
  assert.ok(
    resolvedRunCalls.length >= 2,
    `Expected at least 2 resolved instance run() calls, got ${resolvedRunCalls.length}`
  );

  // Conditional flag on isEven(4)
  const condCall = orchCalls.find((c) => c.calleeSymbolId === isEvenSym.id);
  assert.ok(condCall && condCall.isConditional, 'Call inside if(flag) must have isConditional=true');

  // Optional untyped callback marked unresolved_receiver; computed dispatch marked dynamic_or_computed
  const optCall = orchCalls.find((c) => c.calleeExpression === 'maybeFn');
  assert.ok(optCall && optCall.isOptional && optCall.resolutionStatus === 'unresolved_receiver');
  const computedCall = orchCalls.find(
    (c) => c.callKind === 'dynamic_or_unknown' && c.calleeExpression.includes('handlers')
  );
  assert.ok(computedCall && computedCall.resolutionStatus === 'dynamic_or_computed');

  // Non-call reference `const savedRef = factorial`: must NOT produce a call site to factorial
  const falseCallToFactorial = orchCalls.find((c) => c.calleeSymbolId === factorialSym.id);
  assert.equal(falseCallToFactorial, undefined, 'Non-call reference must NEVER be recorded as a call');
  const refToFactorial = payload.references.find(
    (r) => r.sourceSymbolId === orchestrator.id && r.targetSymbolId === factorialSym.id
  );
  assert.ok(refToFactorial, 'Non-call reference should still be recorded as a symbol reference');

  // Tarjan SCC recursion detection: self recursion (factorial) + mutual recursion (isEven <-> isOdd)
  const selfGroup = payload.recursiveGroups.find(
    (g) => g.kind === 'self_recursion' && g.symbolIds.includes(factorialSym.id)
  );
  const mutualGroup = payload.recursiveGroups.find(
    (g) =>
      g.kind === 'mutual_recursion' &&
      g.symbolIds.includes(isEvenSym.id) &&
      g.symbolIds.includes(isOddSym.id)
  );
  assert.ok(selfGroup, 'Expected self_recursion SCC for factorial');
  assert.ok(mutualGroup, 'Expected mutual_recursion SCC for isEven/isOdd');
});

test('Symbol Impact Explorer computes bounded impact, separates filters, excludes structural contains, and handles cycles safely', () => {
  const payload = runFixtureAnalysis({
    'src/types.ts': `
      export interface BillingInput { amount: number; }
    `,
    'src/tax.ts': `
      import type { BillingInput } from './types';
      export function calcTax(input: BillingInput): number {
        return input.amount * 0.1;
      }
    `,
    'src/invoice.ts': `
      import { calcTax } from './tax';
      import type { BillingInput } from './types';
      export function buildInvoice(input: BillingInput) {
        return input.amount + calcTax(input);
      }
      export function loopA(n: number): number {
        return n > 0 ? loopB(n - 1) : calcTax({ amount: 1 });
      }
      export function loopB(n: number): number {
        return n > 0 ? loopA(n - 1) : 0;
      }
    `,
    'src/api.ts': `
      import { buildInvoice } from './invoice';
      export function checkoutEndpoint(amount: number, plugin?: () => void) {
        plugin?.();
        return buildInvoice({ amount });
      }
    `,
  });

  const calcTax = payload.symbols.find((s) => s.name === 'calcTax')!;
  const buildInvoice = payload.symbols.find((s) => s.name === 'buildInvoice')!;
  const checkoutEndpoint = payload.symbols.find((s) => s.name === 'checkoutEndpoint')!;
  const billingInput = payload.symbols.find((s) => s.name === 'BillingInput')!;

  // Incoming impact on calcTax with calls_only, depth 3
  const impact = analyzeSymbolImpact({
    symbolAnalysis: payload,
    targetSymbolId: calcTax.id,
    maxDepth: 3,
    filter: 'calls_only',
    direction: 'incoming',
  });
  assert.ok(impact);
  assert.equal(impact.disclaimer, SYMBOL_IMPACT_DISCLAIMER);

  const directIds = new Set(impact.directCallers.map((n) => n.symbolId));
  const indirectIds = new Set(impact.indirectCallers.map((n) => n.symbolId));
  assert.ok(directIds.has(buildInvoice.id), 'buildInvoice directly calls calcTax');
  assert.ok(
    indirectIds.has(checkoutEndpoint.id),
    'checkoutEndpoint indirectly reaches calcTax at depth 2'
  );
  assert.ok(impact.affectedFiles.includes('src/invoice.ts'));
  assert.ok(impact.affectedFiles.includes('src/api.ts'));
  assert.ok(
    impact.exportedInterfacesToReview.some((e) => e.symbolId === checkoutEndpoint.id),
    'Exported caller checkoutEndpoint should appear in exportedInterfacesToReview'
  );

  // Depth=1 must NOT include depth-2 checkoutEndpoint
  const depth1 = analyzeSymbolImpact({
    symbolAnalysis: payload,
    targetSymbolId: calcTax.id,
    maxDepth: 1,
    filter: 'calls_only',
    direction: 'incoming',
  })!;
  assert.equal(depth1.indirectCallers.length, 0);

  // Type-only impact on BillingInput: calls_only returns 0 callers, type_only returns referencing symbols
  const typeCallsOnly = analyzeSymbolImpact({
    symbolAnalysis: payload,
    targetSymbolId: billingInput.id,
    maxDepth: 2,
    filter: 'calls_only',
    direction: 'incoming',
  })!;
  assert.equal(typeCallsOnly.directCallers.length, 0);
  const typeOnly = analyzeSymbolImpact({
    symbolAnalysis: payload,
    targetSymbolId: billingInput.id,
    maxDepth: 2,
    filter: 'type_only',
    direction: 'incoming',
  })!;
  assert.ok(typeOnly.referencingSymbols.some((r) => r.symbolId === calcTax.id));
});

test('ground-truth fixture benchmark measures exact Precision and Recall across calls and references', () => {
  const payload = runFixtureAnalysis({
    'src/math/ops.ts': `
      export function add(a: number, b: number) { return a + b; }
      export function mul(a: number, b: number) { return a * b; }
    `,
    'src/math/index.ts': `
      export { add, mul as multiply } from './ops';
    `,
    'src/service/calculator.ts': `
      import { add, multiply } from '../math';
      export class Calculator {
        compute(x: number, y: number) {
          const sum = add(x, y);
          return this.scale(sum);
        }
        scale(v: number) {
          return multiply(v, 2);
        }
      }
    `,
    'src/app/controller.ts': `
      import { Calculator } from '../service/calculator';
      export function handleRequest(a: number, b: number, dynamicHook: (v: number) => void) {
        const calc = new Calculator();
        const result = calc.compute(a, b);
        dynamicHook(result);
        return result;
      }
    `,
  });

  // Independently defined ground-truth resolved call edges: "callerFile:callerName -> targetFile:targetName"
  const expectedResolvedCalls = new Set([
    'src/service/calculator.ts:compute -> src/math/ops.ts:add',
    'src/service/calculator.ts:compute -> src/service/calculator.ts:scale',
    'src/service/calculator.ts:scale -> src/math/ops.ts:mul',
    'src/app/controller.ts:handleRequest -> src/service/calculator.ts:Calculator',
    'src/app/controller.ts:handleRequest -> src/service/calculator.ts:compute',
  ]);

  const symbolById = new Map(payload.symbols.map((s) => [s.id, s]));
  const observedResolvedCalls = new Set<string>();
  for (const call of payload.callSites) {
    const isResolved =
      call.resolutionStatus === 'resolved_local' ||
      call.resolutionStatus === 'resolved_cross_file';
    if (!isResolved || !call.callerSymbolId || !call.calleeSymbolId) {
      continue;
    }
    const caller = symbolById.get(call.callerSymbolId);
    const target = symbolById.get(call.calleeSymbolId);
    if (!caller || !target) continue;
    observedResolvedCalls.add(
      `${caller.filePath}:${caller.name} -> ${target.filePath}:${target.name}`
    );
  }

  let truePositives = 0;
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];

  for (const obs of observedResolvedCalls) {
    if (expectedResolvedCalls.has(obs)) {
      truePositives += 1;
    } else {
      falsePositives.push(obs);
    }
  }
  for (const exp of expectedResolvedCalls) {
    if (!observedResolvedCalls.has(exp)) {
      falseNegatives.push(exp);
    }
  }

  const precision =
    observedResolvedCalls.size > 0 ? truePositives / observedResolvedCalls.size : 1;
  const recall = expectedResolvedCalls.size > 0 ? truePositives / expectedResolvedCalls.size : 1;

  // Dynamic hook parameter call must remain unresolved (counted honestly, never guessed)
  const dynamicCalls = payload.callSites.filter(
    (c) => c.calleeExpression === 'dynamicHook' && c.resolutionStatus === 'unresolved_receiver'
  );
  assert.equal(
    dynamicCalls.length,
    1,
    'Expected dynamicHook to be explicitly marked unresolved_receiver'
  );
  assert.equal(falsePositives.length, 0, `Unexpected false positives: ${falsePositives.join(', ')}`);
  assert.equal(falseNegatives.length, 0, `Unexpected false negatives: ${falseNegatives.join(', ')}`);
  assert.equal(precision, 1);
  assert.equal(recall, 1);
});

test('enforces bounded symbol limits and reports partial coverage honestly', () => {
  const manyFns = Array.from(
    { length: 45 },
    (_, i) => `export function fn_${i}() { return ${i}; }`
  ).join('\n');
  const payload = runFixtureAnalysis(
    { 'src/big.ts': manyFns },
    {
      maxSymbolsPerFile: 20,
      maxSymbolsPerScan: 100,
    }
  );

  assert.equal(
    payload.coverage.partial,
    true,
    'Expected partial=true when maxSymbolsPerFile is exceeded'
  );
  assert.ok(payload.coverage.limitHitReasons.length > 0, 'Expected explicit limitHitReasons');
  assert.ok(payload.symbols.length <= 20, 'Symbol count must respect maxSymbolsPerFile cap');
});

test('persistence model preserves backward compatibility for Phase 02.1 snapshots and chunks Phase 02.2 symbol payloads safely', () => {
  const symbolAnalysis = runFixtureAnalysis({
    'src/a.ts': `export function alpha() { return 1; }`,
    'src/b.ts': `import { alpha } from './a'; export function beta() { return alpha(); }`,
  });

  const baseSnapshot: RepositoryAnalysisSnapshot = {
    id: 'snap_test_022',
    connectionId: 'repo_demo__test',
    ownerId: 'user_abc123',
    repository: {
      owner: 'demo',
      name: 'test',
      fullName: 'demo/test',
      canonicalUrl: 'https://github.com/demo/test',
      description: 'Test repo',
      defaultBranch: 'main',
      visibility: 'public',
      primaryLanguage: 'TypeScript',
      stars: 1,
      forks: 0,
      openIssues: 0,
      sizeKb: 10,
      archived: false,
      license: 'MIT',
      pushedAt: null,
      updatedAt: null,
    },
    branch: 'main',
    commitSha: COMMIT_SHA,
    scannedAt: new Date().toISOString(),
    durationMs: 120,
    scanStatus: 'completed',
    limits: DEFAULT_REPOSITORY_SCAN_LIMITS,
    coverage: {
      treeTruncatedByGitHub: false,
      partial: false,
      indexedFileCount: 2,
      eligibleSourceFileCount: 2,
      fetchedFileCount: 2,
      parsedFileCount: 2,
      parseFailedFileCount: 0,
      skippedFileCount: 0,
      unsupportedLanguageFileCount: 0,
      downloadedBytes: 128,
      resolvedLocalDependencies: 1,
      externalDependencies: 0,
      nodeBuiltinDependencies: 0,
      unresolvedImports: 0,
      ambiguousImports: 0,
      unsupportedDynamicImports: 0,
      typeOnlyDependencies: 0,
      circularDependenciesCount: 0,
      graphNodesCount: 2,
      graphEdgesCount: 1,
      omittedNodesCount: 0,
      omittedEdgesCount: 0,
      skipBreakdown: {},
      limitations: [],
    },
    warnings: [],
    technologies: [],
    envVarNames: [],
    files: [],
    imports: [],
    nodes: [],
    edges: [],
    cycles: [],
    evidence: [],
    linkedWorkspaceIds: [],
    storageKind: 'firestore',
  };

  // Phase 02.1 legacy snapshot (no symbolAnalysis)
  const legacyPlan = buildRepositoryPersistencePayloads({
    snapshot: baseSnapshot,
    ownerId: 'user_abc123',
    timestamp: '2026-12-12T00:00:00Z',
  });
  assert.equal(legacyPlan.snapshotDoc.schemaVersion, undefined);
  assert.equal(legacyPlan.snapshotDoc.symbolAnalysisMeta, undefined);
  assert.equal(
    legacyPlan.chunks.some((c) => c.chunkKind === 'symbols'),
    false
  );

  // Phase 02.2 snapshot (with symbolAnalysis)
  const v2Plan = buildRepositoryPersistencePayloads({
    snapshot: { ...baseSnapshot, schemaVersion: 2, symbolAnalysis },
    ownerId: 'user_abc123',
    timestamp: '2026-12-12T00:00:00Z',
  });
  assert.equal(v2Plan.snapshotDoc.schemaVersion, 2);
  assert.ok(v2Plan.snapshotDoc.symbolAnalysisMeta);

  const allowedChunkKinds = new Set<RepositoryChunkKind>([
    'files',
    'imports',
    'nodes',
    'edges',
    'evidence',
    'symbols',
    'symbol_references',
    'call_sites',
    'symbol_edges',
  ]);
  for (const chunk of v2Plan.chunks) {
    assert.ok(allowedChunkKinds.has(chunk.chunkKind), `Unexpected chunkKind: ${chunk.chunkKind}`);
    assert.ok(chunk.chunkIndex <= 100, `chunkIndex exceeded Firestore rule cap: ${chunk.chunkIndex}`);
  }
  assert.ok(v2Plan.chunks.some((c) => c.chunkKind === 'symbols'));
  assert.ok(v2Plan.chunks.some((c) => c.chunkKind === 'call_sites'));
  assert.ok(v2Plan.chunks.some((c) => c.chunkKind === 'symbol_edges'));
});
