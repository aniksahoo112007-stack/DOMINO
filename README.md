# DOMINO — Consequence Intelligence Engine

**See the consequences before they happen.**

DOMINO is a full-stack consequence intelligence and decision impact analysis platform. It models interconnected entities, explicit directed dependency relationships, assumptions, evidence, and operational constraints—running a standalone deterministic graph analysis engine alongside an optional, provider-independent server-side AI gateway.

## Core Capabilities

- **Repository & Deep Symbol Intelligence (Phases 02.1–02.2)** (`src/server/repository/`, `/app/repositories`, `/demo/repositories`): Read-only, commit-pinned public GitHub repository ingestion with strict URL/SSRF safeguards, secret/binary filtering, single-pass `@babel/parser` JS/TS AST dependency & lexical-scope symbol analysis, cross-file ESM/CommonJS/barrel/class resolution, interactive React Flow Call Graph & Find References, Tarjan recursion detection, deterministic Symbol Impact Explorer (potential code-change exposure with explicit unresolved boundaries), commit-pinned GitHub line-level evidence, backward-compatible owner-scoped chunked Cloud Firestore persistence, and explicit user-reviewed import into DOMINO Graph Studio (zero code execution, zero AI tokens during scanning).
- **Consequence Graph Studio**: Interactive React Flow canvas supporting infinite pan/zoom, draggable nodes, directed relationship creation, undo/redo, search & filtering, minimap, automatic topological layout, fullscreen canvas, collapsible inspection panel, and animated visual impact-propagation highlighting.
- **Deterministic Consequence Intelligence Engine** (`src/engine/graphEngine.ts`): Pure TypeScript graph analysis engine completely independent of LLMs. Supports explicit relationship-direction semantics, BFS/DFS reachability, multi-path reconstruction, elementary cycle detection, duplicate consequence deduplication, critical dependency / SPOF scoring, transparent heuristic severity/evidence/uncertainty separation, and `AbortSignal` cancellation.
- **Simulation Laboratory** (`src/engine/simulationEngine.ts`): Isolated what-if scenario evaluation on cloned graph snapshots (disable service, replace provider, remove dependency, change resource availability, modify constraints, introduce component, adjust edge criticality) with side-by-side deterministic comparison.
- **Provider-Independent AI Gateway** (`src/server/ai/`): Server-side gateway implementing Google Gemini (`@google/genai`, default `gemini-4-hydrogen`) plus extensible server-env adapters for Groq, OpenRouter, Cloudflare Workers AI, Ollama, LM Studio, and OpenAI-compatible local endpoints. Includes strict Zod response validation, error classification, Retry-After exponential backoff with jitter, circuit breakers, configurable failover priority, and degraded mode.
- **Authentication & Persistence**: Firebase Authentication and Cloud Firestore via repository abstractions (`src/repositories/workspaceRepository.ts`, `src/repositories/repositoryIntelligenceRepository.ts`), plus an isolated in-memory Demonstration Sandbox.
- **Real Diagnostics** (`src/server/diagnostics.ts`): Live server uptime, RSS memory, API latency, deterministic execution timings, request traces, and live AI provider health probing.

## Quick Start

```bash
npm install
npm run test      # Run deterministic graph, simulation, and AI gateway unit tests
npm run lint      # TypeScript type-checking
npm run build     # Production frontend bundle
npm run dev       # Express + Vite full-stack server on http://localhost:3000
```

Configure server environment variables using `.env.example` (never expose provider secrets to browser code).

## Architecture & Specifications

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the complete data model, explicit graph direction & propagation rules, AI gateway design, security assumptions, known limitations, and Phase roadmap. See [`AGENTS.md`](./AGENTS.md) for engineering invariants and contributor workflow rules.
