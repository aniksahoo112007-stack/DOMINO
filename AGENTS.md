# AGENTS.md — DOMINO Engineering Guidelines

## Architectural Boundaries
1. **Deterministic Core First (`src/engine/`)**: Never import LLM SDKs, browser globals, or database clients inside `src/engine/`. Every graph algorithm and simulation diff must remain pure, deterministic, and unit-tested with `node:test`.
2. **Server-Side AI Gateway (`src/server/ai/`)**: Never import `@google/genai` or provider credentials in client-side code (`src/views/`, `src/components/`, `src/services/`). All AI calls traverse `/api/ai/*` through `AiGateway`, validated against Zod schemas.
3. **Persistence Abstraction (`src/repositories/`)**: Keep Firestore calls encapsulated behind `WorkspaceRepository` so a future PostgreSQL repository can be swapped in without rewriting UI views.
4. **Honesty & Provenance**: Every analysis surface must distinguish `user_fact`, `imported_evidence`, `deterministic_graph`, `ai_inference`, `user_assumption`, and `unknown`. Never fabricate health metrics, AI outputs, or citations.
5. **Security & Rules Sync**: Any change to Firestore document shapes must update `firebase-blueprint.json`, `firestore.rules`, and pass ESLint (`npx eslint firestore.rules`) before deploying rules.
6. **Repository Intelligence Static Ingestion (`src/server/repository/`)**: Never execute repository code (`eval`, `new Function`, `child_process`, `npm install`, `git clone`). Enforce strict HTTPS `https://github.com/owner/repo` validation + GitHub host redirect allowlists, exclude `.env*`/secrets/keys/binaries/lockfiles/`node_modules`, pin all fetches and evidence permalinks to immutable commit SHAs, and never send repository source files to AI providers during scanning.
7. **Deep Static Symbol Intelligence (`src/server/repository/symbols/`)**: Reuse parsed `@babel/parser` ASTs in a single pass (never persist raw ASTs). Resolve identifiers strictly via lexical scopes and cross-file export maps (never fall back to global name matching). Explicitly classify unresolved/dynamic/ambiguous bindings, enforce bounded limits with honest partial-coverage reporting, and keep the Symbol Impact Explorer isolated from `src/engine/simulationEngine.ts` with explicit non-outage wording.
8. **Strict AI Infrastructure Freeze**: Do not modify `src/server/ai/contracts.ts`, `contracts.test.ts`, `providers.ts`, `gateway.ts`, `gateway.test.ts`, `types.ts`, `semanticValidator.ts`, `semanticValidator.test.ts`, model IDs, budgets, or structured contracts without an explicit AI-phase directive.

## Verification Commands
- Unit tests: `npm test`
- Type check: `npm run lint`
- Build: `npm run build`
- Rules lint: `npx eslint firestore.rules`
