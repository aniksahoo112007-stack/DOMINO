import type { DiagnosticsSnapshot, ProviderHealthEntry, RequestTraceEntry } from '../types/domino';

const MAX_TRACES = 60;

class DiagnosticsStore {
  private readonly startedAt = new Date();
  private totalRequests = 0;
  private failedRequests = 0;
  private latencySamples: number[] = [];
  private lastAnalysisDurationMs: number | null = null;
  private lastGraphSize: { entities: number; relationships: number } | null = null;
  private traces: RequestTraceEntry[] = [];

  recordTrace(trace: RequestTraceEntry): void {
    this.totalRequests += 1;
    if (trace.statusCode >= 400) {
      this.failedRequests += 1;
    }
    this.latencySamples.push(trace.durationMs);
    if (this.latencySamples.length > 200) {
      this.latencySamples.shift();
    }
    this.traces.unshift(trace);
    if (this.traces.length > MAX_TRACES) {
      this.traces.length = MAX_TRACES;
    }
  }

  recordAnalysis(durationMs: number, entities: number, relationships: number): void {
    this.lastAnalysisDurationMs = durationMs;
    this.lastGraphSize = { entities, relationships };
  }

  getSnapshot(providers: ProviderHealthEntry[], providerOrder: string[]): DiagnosticsSnapshot {
    const avgLatency =
      this.latencySamples.length > 0
        ? Number(
            (
              this.latencySamples.reduce((acc, v) => acc + v, 0) / this.latencySamples.length
            ).toFixed(2)
          )
        : null;

    const rssBytes = process.memoryUsage().rss;
    const memoryRssMb = Number((rssBytes / (1024 * 1024)).toFixed(1));

    return {
      serverHealthy: true,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt.getTime()) / 1000),
      startedAt: this.startedAt.toISOString(),
      nodeVersion: process.version,
      memoryRssMb,
      totalRequests: this.totalRequests,
      failedRequests: this.failedRequests,
      averageLatencyMs: avgLatency,
      lastAnalysisDurationMs: this.lastAnalysisDurationMs,
      lastGraphSize: this.lastGraphSize,
      providers,
      recentTraces: [...this.traces],
      providerOrder: [...providerOrder],
    };
  }
}

export const diagnosticsStore = new DiagnosticsStore();
