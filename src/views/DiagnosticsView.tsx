import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FlaskConical,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { firestoreConnectionState } from '../firebase';
import type {
  CapabilityHealthRecord,
  CapabilityStatus,
  DiagnosticsSnapshot,
  ProviderHealthEntry,
  ProviderOverallStatus,
} from '../types/domino';
import { formatShortDate } from '../utils/formatters';
import { AnimatedNumber } from '../components/motion/MotionPrimitives';

interface DiagnosticsViewProps {
  diagnostics: DiagnosticsSnapshot | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
}

type ProbeScope = 'basic' | 'structured' | 'full_simulation';

const STATUS_LABEL: Record<ProviderOverallStatus, string> = {
  operational: 'Operational',
  configured_untested: 'Not Yet Verified',
  unconfigured: 'Unconfigured',
  degraded: 'Degraded',
  purpose_failed: 'Purpose-Specific Failure',
  rate_limited: 'Rate Limited',
  temporarily_unavailable: 'Temporarily Unavailable',
  circuit_open: 'Circuit Open',
};

const CAPABILITY_LABEL: Record<CapabilityStatus, string> = {
  operational: 'Verified',
  not_yet_verified: 'Untested',
  purpose_failed: 'Failed',
  rate_limited: 'Rate Limited',
  temporarily_unavailable: 'Unavailable',
  circuit_open: 'Circuit Open',
  unconfigured: 'Unconfigured',
};

function statusToneClass(status: ProviderOverallStatus | CapabilityStatus): string {
  switch (status) {
    case 'operational':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'configured_untested':
    case 'not_yet_verified':
      return 'text-[var(--domino-cyan)]';
    case 'purpose_failed':
    case 'rate_limited':
      return 'text-amber-600 dark:text-amber-400';
    case 'degraded':
    case 'temporarily_unavailable':
    case 'circuit_open':
      return 'text-rose-600 dark:text-rose-400';
    default:
      return 'text-[var(--domino-text-subtle)]';
  }
}

function capabilityBadgeSurface(status: CapabilityStatus): string {
  switch (status) {
    case 'operational':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'purpose_failed':
    case 'rate_limited':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'temporarily_unavailable':
    case 'circuit_open':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    default:
      return 'border-[var(--domino-border)] bg-[var(--domino-surface-subtle)] text-[var(--domino-text-muted)]';
  }
}

export const DiagnosticsView: React.FC<DiagnosticsViewProps> = ({
  diagnostics,
  loading,
  onRefresh,
  onNotify,
}) => {
  const [activeProbe, setActiveProbe] = useState<{ providerId: string; scope: ProbeScope } | null>(null);
  const [reordering, setReordering] = useState(false);
  const [expandedProviderId, setExpandedProviderId] = useState<string | null>(null);
  const lastProbeTimestampRef = useRef<Record<string, number>>({});

  const handleRunProbe = async (providerId: string, scope: ProbeScope) => {
    if (activeProbe) return;
    const cooldownKey = `${providerId}:${scope}`;
    const now = Date.now();
    const lastRun = lastProbeTimestampRef.current[cooldownKey] ?? 0;
    if (now - lastRun < 2000) {
      onNotify('info', 'Probe cooldown active', 'Wait a moment before repeating the same diagnostic check.');
      return;
    }

    lastProbeTimestampRef.current[cooldownKey] = now;
    setActiveProbe({ providerId, scope });
    try {
      const res = await apiClient.testProvider(providerId, scope);
      await onRefresh();
      const cap: CapabilityHealthRecord | undefined =
        scope === 'basic'
          ? res.provider.capabilities?.basicConnectivity
          : scope === 'structured'
            ? res.provider.capabilities?.structuredJson
            : res.provider.capabilities?.simulationInterpretation;

      const scopeTitle =
        scope === 'basic'
          ? 'Basic connectivity'
          : scope === 'structured'
            ? 'Structured JSON'
            : 'Full simulation';

      if (cap?.status === 'operational') {
        onNotify(
          'success',
          `${res.provider.name} · ${scopeTitle} verified`,
          `Completed in ${cap.lastActualDurationMs ?? res.provider.lastLatencyMs ?? 0} ms.`
        );
      } else {
        setExpandedProviderId(providerId);
        onNotify(
          'warning',
          `${res.provider.name} · ${scopeTitle} failed`,
          cap?.lastError || res.provider.lastError || `Status: ${cap?.status ?? res.provider.status}`
        );
      }
    } catch (err) {
      onNotify('error', 'Diagnostic probe failed', err instanceof Error ? err.message : String(err));
    } finally {
      setActiveProbe(null);
    }
  };

  const handleMovePriority = async (index: number, delta: -1 | 1) => {
    if (!diagnostics) return;
    const nextOrder = [...diagnostics.providerOrder];
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= nextOrder.length) return;
    [nextOrder[index], nextOrder[targetIdx]] = [nextOrder[targetIdx], nextOrder[index]];
    setReordering(true);
    try {
      await apiClient.updateProviderOrder(nextOrder);
      await onRefresh();
      onNotify('info', 'Failover order updated', `Priority order: ${nextOrder.slice(0, 4).join(' → ')}`);
    } catch (err) {
      onNotify('error', 'Could not update provider order', err instanceof Error ? err.message : String(err));
    } finally {
      setReordering(false);
    }
  };

  const configuredProviders = diagnostics?.providers.filter((p) => p.configured) ?? [];
  const operationalProviders = configuredProviders.filter((p) => p.operational);

  const renderCapabilityDetailCard = (title: string, cap: CapabilityHealthRecord) => (
    <div className="glass-surface-subtle min-w-0 space-y-1.5 rounded-2xl p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-[var(--domino-text)]">{title}</span>
        <span className={`font-mono text-[11px] font-semibold ${statusToneClass(cap.status)}`}>
          {CAPABILITY_LABEL[cap.status]}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--domino-text-muted)] tabular-metric">
        <div>
          <span className="text-[var(--domino-text-subtle)]">Timeout:</span>{' '}
          {cap.configuredTimeoutMs !== null ? `${cap.configuredTimeoutMs} ms` : '—'}
        </div>
        <div>
          <span className="text-[var(--domino-text-subtle)]">Duration:</span>{' '}
          {cap.lastActualDurationMs !== null ? `${cap.lastActualDurationMs} ms` : '—'}
        </div>
        <div className="col-span-2 truncate" title={cap.lastSuccessAt ?? undefined}>
          <span className="text-[var(--domino-text-subtle)]">Last OK:</span>{' '}
          {cap.lastSuccessAt ? formatShortDate(cap.lastSuccessAt) : 'Not verified'}
        </div>
        <div className="col-span-2 truncate" title={cap.lastFailureAt ?? undefined}>
          <span className="text-[var(--domino-text-subtle)]">Last Fail:</span>{' '}
          {cap.lastFailureAt ? formatShortDate(cap.lastFailureAt) : 'None'}
        </div>
      </div>

      {cap.lastErrorCode && (
        <div className="space-y-1 border-t border-[var(--domino-border)] pt-2 font-mono text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 text-rose-600 dark:text-rose-400">
            <span className="font-semibold">{cap.lastErrorCode}</span>
            {cap.validationPath && <span>· path: {cap.validationPath}</span>}
            {cap.schemaDiagnostics?.finishReason && (
              <span>· finish: {cap.schemaDiagnostics.finishReason}</span>
            )}
          </div>
          {cap.schemaDiagnostics?.missingFields && cap.schemaDiagnostics.missingFields.length > 0 && (
            <div className="break-words text-amber-700 dark:text-amber-300">
              Missing keys: {cap.schemaDiagnostics.missingFields.join(', ')}
            </div>
          )}
          {cap.schemaDiagnostics?.returnedFields && cap.schemaDiagnostics.returnedFields.length > 0 && (
            <div className="break-words text-[var(--domino-text-subtle)]">
              Returned keys: {cap.schemaDiagnostics.returnedFields.join(', ')}
            </div>
          )}
          {cap.lastError && (
            <p className="break-words font-sans text-[11px] leading-relaxed text-rose-600 dark:text-rose-400">
              {cap.lastError}
            </p>
          )}
        </div>
      )}
    </div>
  );

  const renderProviderRow = (p: ProviderHealthEntry, idx: number) => {
    const expanded = expandedProviderId === p.id;
    const isThisProbing = activeProbe?.providerId === p.id;
    const caps = p.capabilities;

    const circuitLabel =
      p.circuitBreakerState === 'open_transport'
        ? p.circuitOpenUntil
          ? `Transport circuit open until ${formatShortDate(p.circuitOpenUntil)}`
          : 'Transport circuit open'
        : p.circuitBreakerState === 'degraded_purpose'
          ? `Purpose degraded (${p.consecutivePurposeFailures} contract failure${p.consecutivePurposeFailures === 1 ? '' : 's'})`
          : p.configured
            ? 'Circuit closed'
            : 'Auto-skipped';

    return (
      <div
        key={p.id}
        data-testid={`provider-row-${p.id}`}
        className="glass-surface-subtle min-w-0 rounded-2xl p-4 transition hover:border-[var(--domino-border-strong)]"
      >
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          {/* Left: Rank + Identity + Model */}
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex shrink-0 flex-col items-center gap-0.5 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2 py-1.5 tabular-metric">
              <span className="font-mono text-xs font-bold text-[var(--domino-text)]">#{p.priority}</span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  disabled={reordering || idx === 0}
                  onClick={() => void handleMovePriority(idx, -1)}
                  aria-label={`Raise ${p.name} priority`}
                  className="rounded p-0.5 text-[var(--domino-text-subtle)] hover:text-[var(--domino-text)] disabled:opacity-25"
                >
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={reordering || idx === (diagnostics?.providers.length ?? 1) - 1}
                  onClick={() => void handleMovePriority(idx, 1)}
                  aria-label={`Lower ${p.name} priority`}
                  className="rounded p-0.5 text-[var(--domino-text-subtle)] hover:text-[var(--domino-text)] disabled:opacity-25"
                >
                  <ArrowDown className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-sm font-bold text-[var(--domino-text)]">{p.name}</h3>
                <span className="font-mono text-[11px] text-[var(--domino-text-subtle)]">
                  {p.isLocalAdapter ? 'Local' : 'Cloud'}
                </span>
                <span className={`text-xs font-semibold ${statusToneClass(p.status)}`}>
                  {STATUS_LABEL[p.status]}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[var(--domino-text-muted)]">
                <span className="max-w-full break-all" title={p.model}>
                  {p.model}
                </span>
                {p.resolvedModel && p.resolvedModel !== p.model && (
                  <span className="break-all text-[var(--domino-cyan)]" title={`Resolved model: ${p.resolvedModel}`}>
                    → {p.resolvedModel}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--domino-text-subtle)] tabular-metric">
                <span>{circuitLabel}</span>
                {p.lastLatencyMs !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[var(--domino-text-muted)]">{p.lastLatencyMs} ms</span>
                  </>
                )}
                {p.lastConfiguredTimeoutMs !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">Budget {p.lastConfiguredTimeoutMs} ms</span>
                  </>
                )}
                {p.lastErrorCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">
                      {p.lastErrorCode}
                      {p.lastValidationPath ? ` (${p.lastValidationPath})` : ''}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Right: Capability Badges + Bounded Test Actions */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center xl:justify-end">
            {/* Capability Matrix Chips */}
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${capabilityBadgeSurface(caps.basicConnectivity.status)}`}
                title={`Basic Connectivity: ${CAPABILITY_LABEL[caps.basicConnectivity.status]}`}
              >
                {caps.basicConnectivity.status === 'operational' ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3 opacity-70" />
                )}
                <span>Basic</span>
                {caps.basicConnectivity.lastLatencyMs !== null && (
                  <span className="opacity-80">{Math.round(caps.basicConnectivity.lastLatencyMs)}ms</span>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${capabilityBadgeSurface(caps.structuredJson.status)}`}
                title={`Structured JSON: ${CAPABILITY_LABEL[caps.structuredJson.status]}`}
              >
                {caps.structuredJson.status === 'operational' ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3 opacity-70" />
                )}
                <span>JSON</span>
                {caps.structuredJson.lastLatencyMs !== null && (
                  <span className="opacity-80">{Math.round(caps.structuredJson.lastLatencyMs)}ms</span>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${capabilityBadgeSurface(caps.simulationInterpretation.status)}`}
                title={`Full Simulation: ${CAPABILITY_LABEL[caps.simulationInterpretation.status]}`}
              >
                {caps.simulationInterpretation.status === 'operational' ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3 opacity-70" />
                )}
                <span>Sim</span>
                {caps.simulationInterpretation.lastLatencyMs !== null && (
                  <span className="opacity-80">{Math.round(caps.simulationInterpretation.lastLatencyMs)}ms</span>
                )}
              </span>
            </div>

            {/* Bounded Per-Scope Probe Controls */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!p.configured || activeProbe !== null}
                onClick={() => void handleRunProbe(p.id, 'basic')}
                aria-label={`Test basic connectivity for ${p.name}`}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2 py-1 text-[11px] font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-cyan)] disabled:opacity-35"
              >
                {isThisProbing && activeProbe?.scope === 'basic' ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--domino-cyan)]" />
                ) : (
                  <Wifi className="h-3 w-3 text-[var(--domino-cyan)]" />
                )}
                <span>Basic</span>
              </button>

              <button
                type="button"
                disabled={!p.configured || activeProbe !== null}
                onClick={() => void handleRunProbe(p.id, 'structured')}
                aria-label={`Test structured JSON for ${p.name}`}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] bg-[var(--domino-surface-strong)] px-2 py-1 text-[11px] font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)] disabled:opacity-35"
              >
                {isThisProbing && activeProbe?.scope === 'structured' ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--domino-accent)]" />
                ) : (
                  <ShieldCheck className="h-3 w-3 text-[var(--domino-accent)]" />
                )}
                <span>JSON</span>
              </button>

              <button
                type="button"
                disabled={!p.configured || activeProbe !== null}
                onClick={() => void handleRunProbe(p.id, 'full_simulation')}
                aria-label={`Test full simulation interpretation for ${p.name}`}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-2 py-1 text-[11px] font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)] disabled:opacity-35"
              >
                {isThisProbing && activeProbe?.scope === 'full_simulation' ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--domino-accent)]" />
                ) : (
                  <FlaskConical className="h-3 w-3 text-[var(--domino-accent)]" />
                )}
                <span>Full Sim</span>
              </button>

              <button
                type="button"
                onClick={() => setExpandedProviderId(expanded ? null : p.id)}
                aria-expanded={expanded}
                aria-label={`Inspect diagnostics details for ${p.name}`}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--domino-border)] px-2 py-1 text-[11px] font-medium text-[var(--domino-text-muted)] transition hover:text-[var(--domino-text)]"
              >
                {p.lastError && <AlertCircle className="h-3 w-3 text-rose-500" />}
                <span>Details</span>
                {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            </div>
          </div>
        </div>

        {/* Expandable Capability & Attempt Diagnostics Drawer */}
        {expanded && (
          <div className="mt-4 space-y-3 border-t border-[var(--domino-border)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--domino-text-subtle)] tabular-metric">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Creds: <strong className="text-[var(--domino-text)]">{p.configured ? 'Configured' : 'Missing'}</strong>
                </span>
                <span>
                  Transport:{' '}
                  <strong className="text-[var(--domino-text)]">
                    {p.verification.transportReachable ? 'Reachable' : 'Unverified'}
                  </strong>
                </span>
                {p.lastHttpStatus !== null && <span>HTTP {p.lastHttpStatus}</span>}
                {p.lastTotalWorkflowDurationMs !== null && (
                  <span>Workflow Total: {p.lastTotalWorkflowDurationMs} ms</span>
                )}
                {p.lastRequestId && <span>Req: {p.lastRequestId}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Last OK: {p.lastSuccessAt ? formatShortDate(p.lastSuccessAt) : '—'}</span>
                <span>Last Fail: {p.lastFailureAt ? formatShortDate(p.lastFailureAt) : '—'}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              {renderCapabilityDetailCard('1. Basic Connectivity', caps.basicConnectivity)}
              {renderCapabilityDetailCard('2. Structured JSON', caps.structuredJson)}
              {renderCapabilityDetailCard('3. Full Simulation', caps.simulationInterpretation)}
            </div>

            {p.recentAttempts && p.recentAttempts.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-[var(--domino-border)] bg-[var(--domino-surface-strong)]/60 p-3">
                <div className="text-[11px] font-semibold text-[var(--domino-text)]">
                  Recent Provider Attempt History ({p.recentAttempts.length})
                </div>
                <div className="space-y-1 font-mono text-[11px] text-[var(--domino-text-muted)]">
                  {p.recentAttempts.map((a, i) => (
                    <div key={`${a.timestamp}-${i}`} className="break-words leading-relaxed">
                      <span
                        className={
                          a.outcome === 'succeeded'
                            ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                            : 'font-semibold text-rose-600 dark:text-rose-400'
                        }
                      >
                        [{a.attemptKind ?? 'initial'} · {a.outcome}]
                      </span>{' '}
                      {a.purpose ?? 'structured'} · {a.resolvedModel || a.model} · {a.errorCode}
                      {a.validationPath ? ` (${a.validationPath})` : ''} · {a.durationMs} ms
                      {a.configuredTimeoutMs ? ` / ${a.configuredTimeoutMs} ms` : ''} — {a.safeMessage}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-[var(--domino-text)]">System Diagnostics</h1>
          <p className="mt-1 text-sm text-[var(--domino-text-muted)]">
            Capability-aware provider health, purpose-specific contracts, execution budgets, scoped circuit breakers, and
            correlated request traces.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={loading}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-[var(--domino-border-strong)] bg-[var(--domino-surface-strong)] px-4 py-2 text-xs font-semibold text-[var(--domino-text)] transition hover:border-[var(--domino-accent)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Snapshot</span>
        </button>
      </div>

      {/* Real Runtime Metrics */}
      <section className="grid grid-cols-1 gap-4 tabular-metric sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-card min-w-0 rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Backend Process</div>
          <div className="mt-2 text-lg font-bold text-[var(--domino-text)]">
            {diagnostics ? (diagnostics.serverHealthy ? 'Healthy' : 'Unreachable') : 'Unavailable'}
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)]">
            {diagnostics ? `Uptime ${diagnostics.uptimeSeconds}s · ${diagnostics.memoryRssMb} MB RSS` : 'Not measured'}
          </div>
        </div>

        <div className="glass-card min-w-0 rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Average API Latency</div>
          <div className="mt-2 text-lg font-bold text-[var(--domino-text)]">
            {diagnostics?.averageLatencyMs !== null && diagnostics?.averageLatencyMs !== undefined ? (
              <AnimatedNumber value={diagnostics.averageLatencyMs} suffix=" ms" decimals={1} />
            ) : (
              'Unavailable'
            )}
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)]">
            {diagnostics ? `${diagnostics.totalRequests} requests · ${diagnostics.failedRequests} errors` : 'No traffic'}
          </div>
        </div>

        <div className="glass-card min-w-0 rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Configured Cloud AI</div>
          <div className="mt-2 text-lg font-bold text-[var(--domino-text)]">
            <AnimatedNumber value={operationalProviders.length} />
            <span className="text-sm font-normal text-[var(--domino-text-subtle)]">
              {' '}
              / {configuredProviders.length} operational
            </span>
          </div>
          <div className="mt-1 truncate text-xs text-[var(--domino-text-muted)]">
            {diagnostics?.providerOrder.slice(0, 4).join(' → ') ?? 'Loading priority...'}
          </div>
        </div>

        <div className="glass-card min-w-0 rounded-2xl p-5">
          <div className="text-xs text-[var(--domino-text-subtle)]">Cloud Firestore Link</div>
          <div className="mt-2 text-lg font-bold capitalize text-[var(--domino-text)]">
            {firestoreConnectionState === 'idle' ? 'Standby (Sandbox)' : firestoreConnectionState}
          </div>
          <div className="mt-1 text-xs text-[var(--domino-text-muted)]">
            Node {diagnostics?.nodeVersion ?? 'unavailable'}
          </div>
        </div>
      </section>

      {/* AI Provider Adapters & Capability-Aware Health (Responsive Zero-Overflow Layout) */}
      <section className="glass-panel min-w-0 rounded-3xl p-5 sm:p-6">
        <div className="flex flex-col justify-between gap-2 border-b border-[var(--domino-border)] pb-4 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-[var(--domino-text)]">
              AI Provider Gateway &amp; Capability-Aware Health
            </h2>
            <p className="mt-0.5 text-xs text-[var(--domino-text-muted)]">
              Basic connectivity, minimal structured JSON, and full simulation compatibility are verified independently so
              a complex schema failure never erases verified basic inference.
            </p>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[var(--domino-text-subtle)]">
            Server-side credentials only
          </span>
        </div>

        <div className="mt-4 space-y-3">
          {(diagnostics?.providers ?? []).map((p, idx) => renderProviderRow(p, idx))}
        </div>
      </section>

      {/* Real Request Traces (Responsive Zero-Overflow Layout) */}
      <section className="glass-panel min-w-0 rounded-3xl p-5 sm:p-6">
        <h2 className="font-display text-base font-bold text-[var(--domino-text)]">
          Recent Backend Request Traces ({diagnostics?.recentTraces.length ?? 0})
        </h2>
        {!diagnostics || diagnostics.recentTraces.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--domino-text-muted)]">
            No API traces recorded yet. Execute an analysis or provider probe to populate live server traces.
          </p>
        ) : (
          <div className="mt-4 space-y-2 tabular-metric">
            {diagnostics.recentTraces.slice(0, 20).map((t) => (
              <div
                key={t.requestId + t.timestamp}
                className="glass-surface-subtle flex flex-col gap-1.5 rounded-xl px-3.5 py-2.5 text-xs md:flex-row md:items-center md:justify-between"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span
                    className={`font-mono font-bold ${
                      t.statusCode >= 500
                        ? 'text-rose-600 dark:text-rose-400'
                        : t.statusCode >= 400
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {t.statusCode}
                  </span>
                  <span className="break-all font-mono font-medium text-[var(--domino-text)]">
                    {t.method} {t.path}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--domino-text-subtle)]">{t.requestId}</span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--domino-text-muted)] md:justify-end">
                  <span className="break-words">
                    {[
                      t.provider,
                      t.outcome,
                      t.fallbackAttempts && t.fallbackAttempts > 0 ? `${t.fallbackAttempts} fallback` : null,
                      t.validationFailed ? 'validation_flagged' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </span>
                  <span className="font-mono font-semibold text-[var(--domino-text)]">{t.durationMs} ms</span>
                  <span className="font-mono text-[var(--domino-text-subtle)]">{formatShortDate(t.timestamp)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
