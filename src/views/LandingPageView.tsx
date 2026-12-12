import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Building2,
  CheckCircle2,
  Cpu,
  FlaskConical,
  GitBranch,
  GraduationCap,
  Layers,
  Menu,
  Moon,
  Network,
  Package,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { DominoLogo } from '../components/common/DominoLogo';
import { HeroConsequenceDemo } from '../components/landing/HeroConsequenceDemo';
import { Reveal, StaggerGroup, StaggerItem } from '../components/motion/MotionPrimitives';
import type { ThemeMode } from '../types/domino';

interface LandingPageViewProps {
  isAuthenticated: boolean;
  userEmail?: string | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (path: string) => void;
}

type ShowcaseTab = 'graph' | 'simulation' | 'ai' | 'providers';

const SHOWCASE_TABS: {
  id: ShowcaseTab;
  label: string;
  eyebrow: string;
  title: string;
  description: string;
  highlights: string[];
  evidenceLabel: string;
}[] = [
  {
    id: 'graph',
    label: 'Graph Studio',
    eyebrow: 'Deterministic Topology',
    title: 'Map dependencies with explicit propagation direction',
    description:
      'Construct interactive system graphs with typed entities, weighted relationships, criticality levels, and attached evidence or assumptions. Impact flows along verified directional rules—never guesswork.',
    highlights: [
      'Configurable BFS and DFS traversal with depth limits and cycle detection',
      'Direct vs indirect consequence classification with exact path reconstruction',
      'Separates structural severity from evidence quality and uncertainty',
    ],
    evidenceLabel: 'Runs locally in TypeScript — zero AI dependency required',
  },
  {
    id: 'simulation',
    label: 'Simulation Lab',
    eyebrow: 'Isolated What-If Scenarios',
    title: 'Compare baseline vs proposed decisions side by side',
    description:
      'Clone the workspace graph into isolated scenarios to test removing dependencies, replacing providers, or introducing safeguards without mutating your live model.',
    highlights: [
      'Non-destructive scenario snapshots with atomic graph mutations',
      'Exact deterministic deltas: shielded entities, newly exposed entities, persisting risks',
      'Repeatable heuristic severity and uncertainty comparison before implementation',
    ],
    evidenceLabel: 'Deterministic delta calculations verified by automated tests',
  },
  {
    id: 'ai',
    label: 'AI Interpretation',
    eyebrow: 'Advisory & Grounded',
    title: 'Structured interpretation constrained by graph reality',
    description:
      'Optional AI interpretation explains deterministic scenario deltas, proposes security-reviewed mitigations, and highlights missing evidence—strictly validated against the real graph snapshot.',
    highlights: [
      'Deterministic semantic validator rejects nonexistent entities or misrepresented edges',
      'Security-aware checks block unsafe authentication mitigations and flag security-sensitive paths',
      'Clear distinction between deterministic facts, AI advisory reasoning, and unverified assumptions',
    ],
    evidenceLabel: 'Schema-validated JSON + deterministic semantic & security verification',
  },
  {
    id: 'providers',
    label: 'Provider Gateway',
    eyebrow: 'Resilient Multi-Provider AI',
    title: 'Automatic failover with real diagnostics and circuit breakers',
    description:
      'DOMINO is never locked into a single AI vendor. A backend provider gateway routes across configured adapters with per-provider timeouts, bounded retries, and transparent execution traces.',
    highlights: [
      'Automatic priority routing across Groq, Cloudflare Workers AI, OpenRouter, and Gemini',
      'Supports optional local adapters (Ollama, LM Studio) and OpenAI-compatible endpoints',
      'Live provider probe diagnostics, circuit-breaker states, and correlated request IDs',
    ],
    evidenceLabel: 'Server-side credentials only — zero provider keys in client code',
  },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: 'Model',
    detail: 'Capture systems, teams, services, or constraints as typed entities and directional relationships.',
  },
  {
    step: '02',
    title: 'Propagate',
    detail: 'Run deterministic BFS/DFS traversal to uncover direct, indirect, and cyclic cascading effects.',
  },
  {
    step: '03',
    title: 'Simulate',
    detail: 'Clone into isolated what-if scenarios to test removals, replacements, and architectural changes.',
  },
  {
    step: '04',
    title: 'Compare',
    detail: 'Inspect exact shielded, persisting, and newly exposed entities alongside heuristic severity deltas.',
  },
  {
    step: '05',
    title: 'Interpret',
    detail: 'Optionally invoke grounded, security-validated AI advisory reasoning without altering deterministic facts.',
  },
];

const USE_CASES = [
  {
    icon: Cpu,
    domain: 'Software Engineering',
    title: 'Authentication & Core Service Migrations',
    summary:
      'Trace how replacing an identity provider, deprecating an API, or altering token verification cascades across gateways, sessions, billing, and clients.',
  },
  {
    icon: Server,
    domain: 'Infrastructure Reliability',
    title: 'Single-Point-of-Failure & Blast Radius Audits',
    summary:
      'Identify hidden synchronous coupling, circular dependencies, and unverified failover assumptions before an outage reveals them in production.',
  },
  {
    icon: Building2,
    domain: 'Business Operations',
    title: 'Policy, Pricing & Workflow Transitions',
    summary:
      'Model how changing approval gates, CRM integrations, or billing workflows impacts downstream customer operations and compliance teams.',
  },
  {
    icon: Package,
    domain: 'Supply Chain Dependencies',
    title: 'Vendor & Logistics Disruption Modeling',
    summary:
      'Map multi-tier supplier relationships and simulate alternate sourcing paths to compare exposure before committing to contract changes.',
  },
  {
    icon: Workflow,
    domain: 'Project Planning',
    title: 'Cross-Team Milestone & Blocker Analysis',
    summary:
      'Surface indirect downstream schedule risk when a shared platform deliverable, security review, or vendor integration slips.',
  },
  {
    icon: GraduationCap,
    domain: 'Educational Institutions',
    title: 'Curriculum, Systems & Policy Governance',
    summary:
      'Analyze how changes to enrollment systems, identity directories, prerequisite chains, or accreditation processes affect departments.',
  },
];

export function LandingPageView({
  isAuthenticated,
  userEmail,
  theme,
  onToggleTheme,
  onNavigate,
}: LandingPageViewProps) {
  const [activeTab, setActiveTab] = useState<ShowcaseTab>('graph');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentShowcase = SHOWCASE_TABS.find((t) => t.id === activeTab) ?? SHOWCASE_TABS[0];

  const scrollToSection = (id: string) => {
    setMobileMenuOpen(false);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="domino-ambient-bg domino-grid-motif relative min-h-screen overflow-x-clip text-[var(--domino-text)]">
      {/* Subtle Ambient Accent Orbs (compositor-only, paused in reduced motion) */}
      <div
        className="domino-orb-drift pointer-events-none fixed -left-24 top-16 h-80 w-80 rounded-full bg-[#544bd4]/12 blur-3xl dark:bg-[#9891ff]/12"
        aria-hidden="true"
      />
      <div
        className="domino-orb-drift pointer-events-none fixed -right-24 top-40 h-96 w-96 rounded-full bg-[#0b8398]/10 blur-3xl dark:bg-[#52c6da]/10"
        aria-hidden="true"
      />

      {/* Floating 3-Zone Translucent Glass Navigation */}
      <header className="sticky top-0 z-40 px-4 pt-3 sm:px-6 lg:px-8">
        <nav
          aria-label="Primary navigation"
          className="glass-nav mx-auto flex max-w-7xl items-center justify-between gap-3 rounded-2xl px-4 py-2.5 sm:px-5"
        >
          {/* Left: Brand */}
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="text-left"
          >
            <DominoLogo size="sm" />
          </button>

          {/* Center: Section Navigation */}
          <div className="hidden items-center gap-6 text-sm font-medium text-[var(--domino-text-muted)] lg:flex">
            <button
              type="button"
              onClick={() => scrollToSection('capabilities')}
              className="whitespace-nowrap transition hover:text-[var(--domino-text)]"
            >
              Product
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="whitespace-nowrap transition hover:text-[var(--domino-text)]"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('technology')}
              className="whitespace-nowrap transition hover:text-[var(--domino-text)]"
            >
              Technology
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('use-cases')}
              className="whitespace-nowrap transition hover:text-[var(--domino-text)]"
            >
              Use Cases
            </button>
          </div>

          {/* Right: Actions */}
          <div className="hidden items-center gap-2 sm:flex">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/demo')}
              className="whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
            >
              Explore Demo
            </button>
            {isAuthenticated ? (
              <button
                type="button"
                onClick={() => onNavigate('/app/overview')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
              >
                <span>Open Workspace</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('/login')}
                  className="whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/register')}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
                >
                  <span>Get Started</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>

          {/* Mobile Menu Trigger */}
          <div className="flex items-center gap-2 sm:hidden">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)]"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text)]"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </nav>

        {/* Mobile Dropdown Drawer */}
        {mobileMenuOpen && (
          <div className="glass-modal mx-auto mt-2 max-w-7xl rounded-2xl p-4 sm:hidden">
            <div className="flex flex-col gap-2 text-sm font-medium">
              <button
                type="button"
                onClick={() => scrollToSection('capabilities')}
                className="rounded-xl px-3 py-2 text-left text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
              >
                Product
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('how-it-works')}
                className="rounded-xl px-3 py-2 text-left text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
              >
                How It Works
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('technology')}
                className="rounded-xl px-3 py-2 text-left text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
              >
                Technology
              </button>
              <button
                type="button"
                onClick={() => scrollToSection('use-cases')}
                className="rounded-xl px-3 py-2 text-left text-[var(--domino-text)] hover:bg-[var(--domino-surface-subtle)]"
              >
                Use Cases
              </button>
              <div className="my-1 border-t border-[var(--domino-border)]" />
              <button
                type="button"
                onClick={() => onNavigate('/demo')}
                className="rounded-xl border border-[var(--domino-border-strong)] px-3 py-2.5 text-center text-xs font-semibold text-[var(--domino-text)]"
              >
                Explore Interactive Demo
              </button>
              {isAuthenticated ? (
                <button
                  type="button"
                  onClick={() => onNavigate('/app/overview')}
                  className="rounded-xl bg-[var(--domino-accent)] px-3 py-2.5 text-center text-xs font-semibold text-white"
                >
                  Open Workspace ({userEmail ?? 'Signed In'})
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('/login')}
                    className="rounded-xl border border-[var(--domino-border)] px-3 py-2.5 text-center text-xs font-semibold text-[var(--domino-text)]"
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/register')}
                    className="rounded-xl bg-[var(--domino-accent)] px-3 py-2.5 text-center text-xs font-semibold text-white"
                  >
                    Get Started
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="relative z-10 mx-auto max-w-7xl px-4 pb-24 pt-10 sm:px-6 sm:pt-14 lg:px-8 lg:pt-16">
        {/* HERO SECTION */}
        <section className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
          <Reveal className="lg:col-span-5">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-accent)]">
              Consequence Intelligence Engine
            </p>
            <h1 className="mt-3 font-display text-4xl font-extrabold leading-[1.08] tracking-tight text-[var(--domino-text)] sm:text-5xl">
              Every decision has a ripple effect. See yours before it happens.
            </h1>
            <p className="mt-4 text-base leading-relaxed text-[var(--domino-text-muted)] sm:text-[17px]">
              See the consequences before they happen. DOMINO maps real system dependencies, runs deterministic
              what-if propagation simulations, and pairs transparent graph math with grounded, provider-independent AI
              interpretation.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate(isAuthenticated ? '/app/overview' : '/register')}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-2xl bg-[var(--domino-accent)] px-5 py-3 text-sm font-semibold text-white shadow-md transition hover:opacity-95"
              >
                <span>{isAuthenticated ? 'Launch Workspace' : 'Start Modeling'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/demo')}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-2xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-5 py-3 text-sm font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
              >
                <FlaskConical className="h-4 w-4 text-[var(--domino-cyan)]" />
                <span>Explore Interactive Demo</span>
              </button>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-[var(--domino-text-subtle)]">
              <span>Deterministic Graph Core</span>
              <span aria-hidden="true">·</span>
              <span>Isolated What-If Scenarios</span>
              <span aria-hidden="true">·</span>
              <span>Multi-Provider AI Failover</span>
            </div>
          </Reveal>

          <Reveal delay={0.08} className="lg:col-span-7">
            <HeroConsequenceDemo onExploreDemo={() => onNavigate('/demo')} />
          </Reveal>
        </section>

        {/* SECTION 1: THREE CORE CAPABILITIES */}
        <section id="capabilities" className="mt-24 scroll-mt-24">
          <Reveal inView className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-cyan)]">
              Core Capabilities
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[var(--domino-text)] sm:text-4xl">
              Three disciplines for clear architectural foresight
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[var(--domino-text-muted)] sm:text-base">
              DOMINO separates deterministic dependency truth from advisory reasoning so your team always knows what
              is mathematically proven versus what requires human judgment.
            </p>
          </Reveal>

          <StaggerGroup inView className="mt-8 grid gap-5 md:grid-cols-3">
            <StaggerItem>
              <article className="glass-card flex h-full flex-col rounded-3xl p-6">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--domino-accent-soft)] text-[var(--domino-accent)]">
                  <Network className="h-5 w-5" />
                </div>
                <h3 className="mt-5 font-display text-xl font-bold text-[var(--domino-text)]">Model</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--domino-text-muted)]">
                  Represent services, teams, workflows, external providers, and constraints in a directional dependency
                  graph with attached evidence and explicit assumptions.
                </p>
                <div className="mt-auto pt-5 text-xs font-medium text-[var(--domino-text-subtle)]">
                  Typed entities · Weighted edges · Evidence provenance
                </div>
              </article>
            </StaggerItem>

            <StaggerItem>
              <article className="glass-card flex h-full flex-col rounded-3xl p-6">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--domino-cyan-soft)] text-[var(--domino-cyan)]">
                  <GitBranch className="h-5 w-5" />
                </div>
                <h3 className="mt-5 font-display text-xl font-bold text-[var(--domino-text)]">Simulate</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--domino-text-muted)]">
                  Clone live graphs into isolated what-if scenarios. Remove dependencies, swap providers, or alter
                  criticality and compare deterministic deltas before touching production.
                </p>
                <div className="mt-auto pt-5 text-xs font-medium text-[var(--domino-text-subtle)]">
                  BFS/DFS traversal · Cycle detection · Isolated mutations
                </div>
              </article>
            </StaggerItem>

            <StaggerItem>
              <article className="glass-card flex h-full flex-col rounded-3xl p-6">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--domino-accent-soft)] text-[var(--domino-accent)]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <h3 className="mt-5 font-display text-xl font-bold text-[var(--domino-text)]">Understand</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--domino-text-muted)]">
                  Review structured AI interpretations strictly validated against your real graph snapshot, with
                  security-aware checks that reject unsafe auth advice and surface missing evidence.
                </p>
                <div className="mt-auto pt-5 text-xs font-medium text-[var(--domino-text-subtle)]">
                  Semantic validation · Security boundaries · Multi-provider failover
                </div>
              </article>
            </StaggerItem>
          </StaggerGroup>
        </section>

        {/* SECTION 2: INTERACTIVE PRODUCT SHOWCASE */}
        <section className="mt-24">
          <Reveal inView className="glass-panel rounded-3xl p-6 sm:p-8">
            <div className="flex flex-col justify-between gap-4 border-b border-[var(--domino-border)] pb-6 lg:flex-row lg:items-end">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-accent)]">
                  Product Architecture
                </p>
                <h2 className="mt-2 font-display text-2xl font-bold tracking-tight text-[var(--domino-text)] sm:text-3xl">
                  Built like a calm, high-precision decision instrument
                </h2>
              </div>
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="DOMINO product modules">
                {SHOWCASE_TABS.map((tab) => {
                  const active = tab.id === activeTab;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(tab.id)}
                      className={`whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                        active
                          ? 'bg-[var(--domino-accent)] text-white shadow-sm'
                          : 'border border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)] hover:text-[var(--domino-text)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-7 grid items-start gap-8 lg:grid-cols-12">
              <div className="lg:col-span-6">
                <div className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--domino-cyan)]">
                  {currentShowcase.eyebrow}
                </div>
                <h3 className="mt-2 font-display text-2xl font-bold text-[var(--domino-text)]">
                  {currentShowcase.title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[var(--domino-text-muted)]">
                  {currentShowcase.description}
                </p>
                <ul className="mt-5 space-y-2.5">
                  {currentShowcase.highlights.map((h) => (
                    <li key={h} className="flex items-start gap-2.5 text-sm text-[var(--domino-text)]">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--domino-cyan)]" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('/demo')}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-4 py-2.5 text-xs font-semibold text-white transition hover:opacity-95"
                  >
                    <span>Try in Live Sandbox</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <span className="text-xs text-[var(--domino-text-subtle)]">{currentShowcase.evidenceLabel}</span>
                </div>
              </div>

              {/* Architectural Schematic Panel for Selected Tab */}
              <div className="lg:col-span-6">
                <div className="glass-surface-subtle rounded-2xl p-5">
                  {activeTab === 'graph' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-[var(--domino-text)]">
                        <span>Deterministic Traversal Trace</span>
                        <span className="font-mono text-[11px] text-[var(--domino-accent)]">BFS · Depth 3</span>
                      </div>
                      <div className="space-y-2 font-mono text-xs">
                        <div className="flex items-center justify-between rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5">
                          <span className="font-semibold text-[var(--domino-text)]">Identity Provider</span>
                          <span className="text-[var(--domino-accent)]">Origin · Hop 0</span>
                        </div>
                        <div className="flex items-center justify-between rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5">
                          <span className="text-[var(--domino-text)]">→ API Gateway · Backend Core</span>
                          <span className="text-amber-600 dark:text-amber-400">Direct · Hop 1</span>
                        </div>
                        <div className="flex items-center justify-between rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3.5 py-2.5">
                          <span className="text-[var(--domino-text)]">→ Web App · Billing · Mobile</span>
                          <span className="text-[var(--domino-cyan)]">Indirect · Hop 2</span>
                        </div>
                      </div>
                      <p className="text-xs text-[var(--domino-text-subtle)]">
                        Direction semantics guarantee propagation only follows real dependency flow and halts safely on
                        cycles.
                      </p>
                    </div>
                  )}

                  {activeTab === 'simulation' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-[var(--domino-text)]">
                        <span>Scenario Comparison Preview</span>
                        <span className="font-mono text-[11px] text-[var(--domino-cyan)]">Isolated Snapshot</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] p-3">
                          <div className="text-[11px] text-[var(--domino-text-subtle)]">Baseline Scenario A</div>
                          <div className="mt-1 font-mono text-xl font-bold text-[var(--domino-text)]">75 / 100</div>
                          <div className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                            6 affected entities · Synchronous IdP coupling
                          </div>
                        </div>
                        <div className="rounded-xl border border-emerald-500/30 bg-[var(--domino-surface-strong)] p-3">
                          <div className="text-[11px] text-[var(--domino-text-subtle)]">Decoupled Scenario B</div>
                          <div className="mt-1 font-mono text-xl font-bold text-emerald-600 dark:text-emerald-400">
                            65 / 100
                          </div>
                          <div className="mt-1 text-[11px] text-[var(--domino-text-muted)]">
                            2 entities shielded · Heuristic delta −10
                          </div>
                        </div>
                      </div>
                      <p className="text-xs text-[var(--domino-text-subtle)]">
                        Illustrative numbers from the built-in Authentication Migration demonstration workspace.
                      </p>
                    </div>
                  )}

                  {activeTab === 'ai' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-[var(--domino-text)]">
                        <span>Semantic &amp; Security Guardrails</span>
                        <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                          Deterministic Check
                        </span>
                      </div>
                      <div className="space-y-2 text-xs">
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] p-3">
                          <div className="font-semibold text-[var(--domino-text)]">Snapshot Grounding Check</div>
                          <p className="mt-0.5 text-[var(--domino-text-muted)]">
                            Verifies every referenced entity, shielded classification, and removed relationship against
                            the exact scenario graph.
                          </p>
                        </div>
                        <div className="rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] p-3">
                          <div className="font-semibold text-[var(--domino-text)]">Security Boundary Rejection</div>
                          <p className="mt-0.5 text-[var(--domino-text-muted)]">
                            Blocks unsafe recommendations (such as accepting expired JWTs or bypassing signature checks)
                            and flags auth changes for human security review.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeTab === 'providers' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-[var(--domino-text)]">
                        <span>Automatic Cloud Failover Chain</span>
                        <span className="font-mono text-[11px] text-[var(--domino-accent)]">Server-Side Gateway</span>
                      </div>
                      <div className="space-y-2 font-mono text-xs">
                        {[
                          { rank: '1', name: 'Groq', role: 'Primary fast structured inference' },
                          { rank: '2', name: 'OpenRouter (Free)', role: 'Free-tier routed fallback' },
                          { rank: '3', name: 'Cloudflare Workers AI', role: 'Edge structured fallback' },
                          { rank: '4', name: 'Google Gemini', role: 'Secondary cloud adapter' },
                        ].map((p) => (
                          <div
                            key={p.name}
                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-3.5 py-2"
                          >
                            <span className="font-semibold text-[var(--domino-text)]">
                              #{p.rank} {p.name}
                            </span>
                            <span className="text-[11px] font-sans text-[var(--domino-text-subtle)]">{p.role}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </Reveal>
        </section>

        {/* SECTION 3: HOW DOMINO WORKS */}
        <section id="how-it-works" className="mt-24 scroll-mt-24">
          <Reveal inView className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-cyan)]">
                How DOMINO Works
              </p>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[var(--domino-text)] sm:text-4xl">
                Deterministic analysis first. Advisory AI second.
              </h2>
            </div>
            <div className="glass-surface-subtle rounded-2xl px-4 py-2.5 text-xs text-[var(--domino-text-muted)]">
              <strong className="font-semibold text-[var(--domino-text)]">No AI lock-in:</strong> the core dependency
              graph and simulation engine run 100% independently of any AI provider.
            </div>
          </Reveal>

          <StaggerGroup inView className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {WORKFLOW_STEPS.map((item) => (
              <StaggerItem key={item.step}>
                <div className="glass-card flex h-full flex-col rounded-2xl p-5">
                  <div className="font-mono text-xs font-semibold text-[var(--domino-accent)]">{item.step}</div>
                  <h3 className="mt-2 font-display text-lg font-bold text-[var(--domino-text)]">{item.title}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--domino-text-muted)]">{item.detail}</p>
                </div>
              </StaggerItem>
            ))}
          </StaggerGroup>
        </section>

        {/* SECTION 4: SIX REALISTIC USE CASES */}
        <section id="use-cases" className="mt-24 scroll-mt-24">
          <Reveal inView className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-accent)]">
              Real-World Domains
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[var(--domino-text)] sm:text-4xl">
              Built for interconnected systems across teams and industries
            </h2>
          </Reveal>

          <StaggerGroup inView className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {USE_CASES.map((uc) => {
              const Icon = uc.icon;
              return (
                <StaggerItem key={uc.title}>
                  <article className="glass-card flex h-full flex-col rounded-3xl p-6">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--domino-cyan)]">
                        {uc.domain}
                      </span>
                      <Icon className="h-4 w-4 text-[var(--domino-text-subtle)]" />
                    </div>
                    <h3 className="mt-3 font-display text-lg font-bold text-[var(--domino-text)]">{uc.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-[var(--domino-text-muted)]">{uc.summary}</p>
                  </article>
                </StaggerItem>
              );
            })}
          </StaggerGroup>
        </section>

        {/* SECTION 5: TECHNOLOGY & RELIABILITY */}
        <section id="technology" className="mt-24 scroll-mt-24">
          <Reveal inView className="glass-panel-strong rounded-3xl p-6 sm:p-10">
            <div className="grid gap-8 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--domino-cyan)]">
                  Technology &amp; Reliability
                </p>
                <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[var(--domino-text)]">
                  Engineered for honesty, auditability, and graceful resilience
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-[var(--domino-text-muted)]">
                  Every layer of DOMINO is designed so you can inspect how conclusions were computed—without black-box
                  scores, hidden retries, or client-exposed secrets.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
                {[
                  {
                    icon: Layers,
                    title: 'Deterministic Graph Engine',
                    desc: 'Pure TypeScript BFS/DFS propagation, cycle handling, and separate structural severity vs uncertainty scoring.',
                  },
                  {
                    icon: Activity,
                    title: 'Live Multi-Provider Gateway',
                    desc: 'Automatic health-aware failover, circuit breakers, non-retryable timeout handling, and transparent diagnostics.',
                  },
                  {
                    icon: ShieldCheck,
                    title: 'Semantic & Security Validation',
                    desc: 'Deterministic checks validate entity grounding, relationship accuracy, and security boundaries before showing AI output.',
                  },
                  {
                    icon: Sparkles,
                    title: 'Private Cloud Persistence',
                    desc: 'Authenticated workspaces sync to Firebase Firestore with per-owner rules while the public demo remains isolated.',
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.title} className="glass-surface-subtle rounded-2xl p-4">
                      <Icon className="h-4 w-4 text-[var(--domino-accent)]" />
                      <h3 className="mt-2.5 font-display text-sm font-bold text-[var(--domino-text)]">{item.title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--domino-text-muted)]">{item.desc}</p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bottom Conversion Band */}
            <div className="mt-8 flex flex-col items-start justify-between gap-4 border-t border-[var(--domino-border)] pt-6 sm:flex-row sm:items-center">
              <div>
                <div className="font-display text-lg font-bold text-[var(--domino-text)]">
                  Ready to inspect downstream consequences before you ship?
                </div>
                <p className="text-xs text-[var(--domino-text-muted)]">
                  Start in the isolated interactive sandbox or sign in to persist your own workspaces.
                </p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => onNavigate('/demo')}
                  className="whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-4 py-2.5 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
                >
                  Explore Demo
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate(isAuthenticated ? '/app/overview' : '/register')}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--domino-accent)] px-4 py-2.5 text-xs font-semibold text-white transition hover:opacity-95"
                >
                  <span>{isAuthenticated ? 'Go to Workspace' : 'Create Account'}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </Reveal>
        </section>
      </main>

      {/* HONEST FOOTER */}
      <footer className="relative z-10 border-t border-[var(--domino-border)] bg-[var(--domino-surface-nav)]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-4 py-8 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="space-y-1.5">
            <DominoLogo size="sm" />
            <p className="text-xs text-[var(--domino-text-subtle)]">
              DOMINO — Consequence Intelligence Engine · See the consequences before they happen.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs font-medium text-[var(--domino-text-muted)]">
            <button type="button" onClick={() => onNavigate('/demo')} className="hover:text-[var(--domino-text)]">
              Interactive Demo
            </button>
            <button type="button" onClick={() => onNavigate('/login')} className="hover:text-[var(--domino-text)]">
              Sign In
            </button>
            <button type="button" onClick={() => onNavigate('/register')} className="hover:text-[var(--domino-text)]">
              Get Started
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('technology')}
              className="hover:text-[var(--domino-text)]"
            >
              Architecture
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
