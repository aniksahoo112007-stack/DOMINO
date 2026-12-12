# DOMINO — System Architecture & Technical Specification

## 1. Modular Monolith Overview

DOMINO is structured as a modular TypeScript monolith running Express (`server.ts`) alongside a React 19 + Vite SPA (`src/`):

- `src/engine/` — Pure deterministic graph engine (`graphEngine.ts`) and snapshot simulation engine (`simulationEngine.ts`). Zero external or AI dependencies.
- `src/server/` — Express API routes, request-ID & rate-limit security middleware (`security.ts`), live diagnostics store (`diagnostics.ts`), and provider-independent AI gateway (`ai/types.ts`, `ai/providers.ts`, `ai/gateway.ts`).
- `src/repositories/` — Persistence repository interface (`WorkspaceRepository`) and Cloud Firestore implementation (`FirestoreWorkspaceRepository`).
- `src/views/` & `src/components/` — Layered glassmorphic UI workstation with 9 primary destinations and React Flow graph studio.

## 2. Explicit Graph Direction & Propagation Specification

Every relationship edge is stored as `(sourceId) --[type]--> (targetId)`. Impact propagation **never** assumes undirected reachability simply because two entities share an edge:

| Relationship Type | Edge Semantics | Impact Propagation Direction | Coupling Factor |
| --- | --- | --- | --- |
| `depends_on` | Source depends on Target | `target -> source` | `1.0 × strength` |
| `authenticates_through` | Source authenticates through Target | `target -> source` | `1.0 × strength` |
| `consumes_resources_from` | Source consumes resources from Target | `target -> source` | `1.0 × strength` |
| `provides_service_to` | Source provides service to Target | `source -> target` | `1.0 × strength` |
| `supplies_data_to` | Source supplies data to Target | `source -> target` | `1.0 × strength` |
| `governs` | Source governs Target | `source -> target` | `1.0 × strength` |
| `blocks` | Source blocks Target | `source -> target` | `1.0 × strength` |
| `triggers` | Source triggers Target | `source -> target` | `1.0 × strength` |
| `communicates_with` | Bidirectional exchange | `source <-> target` | `0.75 × strength` |
| `custom` | User-specified | Explicit `propagationDirection` field | `1.0 × strength` |

### Heuristic Risk Model (Transparent, Non-Probabilistic)
DOMINO keeps three dimensions strictly separate:
1. **Structural Severity (0–100)**: Combines entity criticality weight, strongest path edge strength × criticality, depth attenuation (`0.84^(depth-1)`), multi-path convergence bonus, blast-radius ratio, and cycle presence. **Explicitly documented as a structural heuristic, not a statistically validated probability.**
2. **Evidence Quality (0–100)**: Ratio of traversed edges and target nodes backed by attached `EvidenceRecord` items.
3. **Uncertainty (0–100)**: Elevated by missing evidence, unverified `AssumptionRecord` items, conditional edges, hop depth, and participation in directed cycles.

## 3. Data Model & Persistence

Defined in `firebase-blueprint.json` and enforced by `firestore.rules`:
- `/users/{userId}` — Private user preferences (owner-only).
- `/workspaces/{workspaceId}` — Workspace metadata, domain, version, archive status (`ownerId == request.auth.uid`).
- `/workspaces/{workspaceId}/snapshots/current` — Versioned graph state (bounded arrays of entities, relationships, evidence, assumptions, constraints, scenarios).
- `/workspaces/{workspaceId}/analysisRuns/{runId}` — Append-only historical deterministic + optional AI analysis runs.
- `/workspaces/{workspaceId}/auditEvents/{eventId}` — Append-only workspace audit trail.

Unauthenticated exploration uses a clearly labelled in-memory Demonstration Sandbox and never claims browser memory or `localStorage` is a production database.

## 4. Provider-Independent AI Gateway

- **Interface**: `AiProviderAdapter` abstracts structured JSON generation, timeout handling, model naming, and configuration detection.
- **Implemented Primary Provider**: `GeminiProvider` using `@google/genai` server-side with `User-Agent: aistudio-build` and default model `gemini-4-hydrogen`.
- **Extensible Adapters**: Groq, OpenRouter, Cloudflare Workers AI, Ollama, LM Studio, and OpenAI-compatible local endpoints (only marked `operational` after a genuine validated execution).
- **Resilience**: Non-retryable permanent errors (400/401/403/404) fail fast without retry loops; transient errors (429 with `Retry-After`, 5xx, timeouts) use bounded exponential backoff with jitter; 3 consecutive transient failures open a 60s circuit breaker; all outputs pass strict Zod schema validation; total failure returns structured degraded-mode diagnostics while leaving the deterministic engine unaffected.

## 5. Security Assumptions

- All AI provider API keys stay in server-side `process.env` and are redacted from any error response.
- External provider URLs undergo SSRF checks (`validateSafeEndpointUrl`) blocking cloud metadata addresses and non-HTTPS remote endpoints.
- User-supplied system descriptions and decision prompts are wrapped in `<untrusted_data>` delimiters to mitigate prompt injection, and AI-extracted entities/relationships require human review before entering workspace state.
- Firestore rules enforce `request.auth != null`, `email_verified == true`, strict owner isolation, bounded payload sizes, immutable `ownerId`/`createdAt`, and server timestamps (`request.time`).

## 6. Phase 02.1 — Automatic GitHub Repository Intelligence (`src/server/repository/`)

DOMINO includes a deterministic, read-only public GitHub static analysis pipeline completely independent of the AI gateway:

- **URL & SSRF Safeguards (`repositoryUrl.ts`)**: Accepts strictly canonical `https://github.com/{owner}/{repo}` URLs (normalizing trailing `/` and `.git`), blocks embedded credentials, private/loopback IPs, arbitrary hosts, and validates manual HTTP redirect targets strictly against `api.github.com`, `github.com`, `raw.githubusercontent.com`, and `codeload.github.com`.
- **Commit-Pinned GitHub Ingestion (`githubClient.ts`)**: Fetches repository metadata and branches via GitHub REST API v3 (supporting optional server-side `GITHUB_TOKEN`), resolves the selected branch to an immutable 40-character commit SHA, fetches the recursive Git tree (recording `truncated`), and downloads source files via commit-pinned `raw.githubusercontent.com/{owner}/{repo}/{commitSha}/{path}` (preserving REST quota) with Git Blob API fallback.
- **Security Filtering (`fileFilter.ts`)**: Excludes `.env*` secrets (allowing `.env.example`/`.sample`/`.template` for variable-name-only extraction), private keys/certs, binaries, minified bundles, lockfiles, `node_modules`/`dist`/`build`/`.git`/`vendor`, symlinks (`120000`), submodules (`160000`), and oversized files. Non-JS/TS languages are indexed honestly as `unsupported` (`staticallyAnalysed: false`).
- **JS/TS Static AST Analysis (`parsers/jsTsParser.ts` + `resolution/moduleResolver.ts`)**: Uses `@babel/parser` with `errorRecovery: true` behind an extensible `LanguageParserAdapter` interface. Extracts ESM imports/re-exports, `import type`/`export type`, CommonJS `require()`, dynamic `import()`, exported symbols, and `process.env.*`/`import.meta.env.*` names. Resolves relative paths, `.js→.ts` TS ESM mappings, extensionless imports, `index.*`, `tsconfig.json`/`jsconfig.json` `baseUrl` & `paths` aliases (confined to repository root), monorepo workspace packages, Node.js built-ins, and external packages — explicitly classifying `unresolved`, `ambiguous`, and `unsupported_dynamic` imports without fabricating edges.
- **Intermediate Graph & Workspace Adapter (`repositoryGraph.ts`, `workspaceGraphAdapter.ts`)**: Separates structural `contains` edges from dependency edges, detects circular dependencies via Tarjan SCC, preserves commit-pinned GitHub blob permalinks (`#Lstart-Lend`), and requires explicit user review (`RepositoryImportToWorkspaceModal`) before importing into DOMINO Graph Studio (excluding `contains` edges and mapping `importer -> imported` to `depends_on` with `target_to_source` propagation).
- **Owner-Scoped Chunked Firestore Persistence (`repositoryIntelligenceRepository.ts`)**: Stores `/repositoryConnections/{connectionId}`, `/snapshots/{snapshotId}`, and bounded `/chunks/{chunkId}` (`items.size() <= 100`) under strict Eight-Pillar owner-only `firestore.rules`. Demo mode (`/demo/repositories`) uses an explicitly labelled `session_sandbox`.

## 7. Phase 02.2 — Deep Static Symbol Intelligence, Call Graph & Symbol Impact (`src/server/repository/symbols/`)

Phase 02.2 extends the deterministic Repository Intelligence pipeline in a **single AST pass** (reusing transient in-memory `@babel/parser` ASTs from `jsTsParser.ts` without reparsing or persisting raw ASTs):

- **Lexical Scope & Symbol Extraction (`scopeAndSymbolExtractor.ts`)**: Indexes functions, arrow functions, function expressions, classes, constructors, methods, static methods, object methods, variables, constants, interfaces, type aliases, enums, namespaces, and anonymous default/exported functions with deterministic FNV-1a stable IDs (`sym_<hash>`). Builds `module`, `function`, `block`, and `class` lexical scopes so parameter and inner-block shadowing never leak into outer bindings. Never falls back to global name matching.
- **Cross-File Export & Call Resolution (`symbolResolver.ts`)**: Resolves ESM named/aliased/default/namespace imports, multi-hop barrels, `export *` (cycle-safe, depth-bounded, with explicit `ambiguous_export` conflict detection), CommonJS `require()` / `exports.*` / `module.exports`, class heritage (`extends` vs type-only `implements`), static/constructor/reliably-typed instance/`this`/`super` calls, and optional/awaited/conditional flags. Explicitly classifies `unresolved_module`, `unresolved_symbol`, `ambiguous_export`, `dynamic_or_computed`, and `unresolved_receiver` (such as untyped higher-order callback parameters) without fabricating edges. Non-call identifier references are never recorded as calls.
- **Symbol Graph & Tarjan Recursion Detection (`symbolGraphBuilder.ts`)**: Deduplicates symbol edges while preserving multi-site evidence (`sites[]` + `siteCount`), computes incoming/outgoing call and reference counts, and detects self-recursion and mutual recursion via Tarjan's strongly connected components (SCC) algorithm.
- **Isolated Deterministic Symbol Impact Explorer (`symbolImpactAnalyzer.ts`)**: Pure, portable BFS analyzer (shared by server and client, completely isolated from `src/engine/simulationEngine.ts`) computing direct/indirect callers, referencing symbols, outgoing dependencies, affected files/module groups, exported interfaces to review, recursive groups, deduplicated propagation paths, and unresolved static boundaries — excluding structural `contains`/`declares` edges and displaying an explicit disclaimer that static reachability represents potential structural code-change exposure, not a confirmed runtime failure.
- **Additive Backward-Compatible Firestore Persistence (`schemaVersion: 2`)**: Extends `/snapshots/{snapshotId}` with optional `schemaVersion` & `symbolAnalysisMeta` and adds bounded chunk kinds (`symbols`, `symbol_references`, `call_sites`, `symbol_edges`, `<= 90` items/chunk, `chunkIndex <= 100`) under existing owner-scoped `firestore.rules`. Phase 02.1 snapshots without `symbolAnalysis` continue to load cleanly with a non-intrusive Re-Scan prompt.
- **Interactive UI (`RepositorySymbolDirectory.tsx`, `RepositoryCallGraph.tsx`, `RepositorySymbolImpactPanel.tsx`)**: Adds `Symbols` (Hierarchical Architecture Explorer, paginated Symbol Directory, Find References) and `Call Graph` (`@xyflow/react` v13 controlled state, Left-to-Right layout, neighborhood expansion, depth/filter controls, collapsible inspector, fullscreen) tabs to `RepositoryIntelligenceView.tsx`.

### Known Limitations
- Static AST parsing covers JS/TS/JSX/TSX/MJS/CJS/MTS/CTS only; Python, Go, Rust, Java, etc. are indexed as unsupported and scheduled for future parser adapters.
- Static symbol/call analysis does not execute repository code, run `tsc`, or perform symbolic/dataflow execution; dynamic dispatch (`obj[key]()`), reflection, untyped callback parameters, and DI containers are reported explicitly as unresolved boundaries.
- Bounded Phase 02.2 symbol limits (`maxSymbolsPerFile: 160`, `maxSymbolsPerScan: 1500`, `maxReferencesPerScan: 3000`, `maxCallSitesPerScan: 2000`, `maxSymbolGraphEdges: 1200`, `maxAnalysisDurationMs: 12000`) protect latency and Firestore budgets; truncated runs are transparently flagged `coverage.partial = true` with explicit `limitHitReasons`.
- Active scan job tracking (`RepositoryScanCoordinator`) is held in server process memory (ephemeral across server restarts); completed snapshots persist in Cloud Firestore for authenticated users.
- Multi-user shared workspaces with RBAC memberships and PostgreSQL repository adapters remain scheduled for future phases.
