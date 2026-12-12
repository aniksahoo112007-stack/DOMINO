import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  FileSearch,
  GitPullRequest,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { ApiClientError, apiClient } from '../services/apiClient';
import type {
  AiAnalysisArtifact,
  DeterministicAnalysisResult,
  EntityNode,
  ProviderAttemptDiagnostic,
  RelationshipEdge,
  Scenario,
  WorkspaceDocument,
} from '../types/domino';
import {
  ENTITY_TYPE_LABELS,
  RELATIONSHIP_TYPE_LABELS,
  criticalityTextClass,
  makeClientId,
} from '../utils/formatters';

interface IntelligenceCentreViewProps {
  workspace: WorkspaceDocument;
  activeAnalysis: DeterministicAnalysisResult | null;
  preferredProviderId: string;
  onAcceptProposedGraphItems: (
    newEntities: EntityNode[],
    newRelationships: RelationshipEdge[],
    auditAction: string
  ) => void;
  onAcceptTranslatedScenario: (scenario: Scenario) => void;
  onAttachAiArtifactToLatestRun: (artifact: AiAnalysisArtifact) => void;
  onNotify: (tone: 'success' | 'error' | 'info' | 'warning', title: string, description?: string) => void;
}

type IntelTab = 'explain' | 'extract' | 'mitigate' | 'translate';

export const IntelligenceCentreView: React.FC<IntelligenceCentreViewProps> = ({
  workspace,
  activeAnalysis,
  preferredProviderId,
  onAcceptProposedGraphItems,
  onAcceptTranslatedScenario,
  onAttachAiArtifactToLatestRun,
  onNotify,
}) => {
  const [tab, setTab] = useState<IntelTab>('explain');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorAttempts, setErrorAttempts] = useState<ProviderAttemptDiagnostic[]>([]);
  const [artifact, setArtifact] = useState<AiAnalysisArtifact | null>(null);

  const [decisionInput, setDecisionInput] = useState(
    'Migrate our authentication system from Firebase Authentication to another identity provider.'
  );
  const [extractText, setExtractText] = useState(
    'Our university student portal connects to an SSO Identity Service and a Course Enrollment API. The Enrollment API writes to the Academic Records Database and triggers billing updates in the Tuition Billing Service, which notifies students through the Campus Email Gateway.'
  );

  // Pending review queue for AI-proposed graph additions
  const [reviewedEntities, setReviewedEntities] = useState<Record<number, 'accepted' | 'rejected'>>({});

  const latestDeterministic =
    activeAnalysis ?? workspace.analysisRuns[0]?.deterministicResult ?? null;

  const resetCallState = () => {
    setLoading(true);
    setErrorMsg(null);
    setErrorAttempts([]);
    setArtifact(null);
    setReviewedEntities({});
  };

  const handleFailure = (err: unknown) => {
    if (err instanceof ApiClientError) {
      setErrorMsg(err.message);
      setErrorAttempts(err.attempts ?? []);
    } else {
      setErrorMsg(err instanceof Error ? err.message : 'AI request failed.');
    }
  };

  const handleExplain = async () => {
    if (!latestDeterministic) return;
    resetCallState();
    try {
      const res = await apiClient.explainWithAi({
        decisionPrompt: decisionInput.trim() || latestDeterministic.decisionTitle,
        preferredProviderId,
        deterministicResult: latestDeterministic,
        entities: workspace.entities,
      });
      setArtifact(res.artifact);
      onAttachAiArtifactToLatestRun(res.artifact);
      onNotify('success', 'AI explanation generated', `Served by ${res.artifact.provider} (${res.artifact.model})`);
    } catch (err) {
      handleFailure(err);
    } finally {
      setLoading(false);
    }
  };

  const handleExtract = async () => {
    if (extractText.trim().length < 10) return;
    resetCallState();
    try {
      const res = await apiClient.extractFromDescription({
        description: extractText.trim(),
        domain: workspace.domain,
        preferredProviderId,
      });
      setArtifact(res.artifact);
      onNotify('info', 'Proposals ready for review', 'Approve AI-extracted entities before adding them to your graph.');
    } catch (err) {
      handleFailure(err);
    } finally {
      setLoading(false);
    }
  };

  const handleMitigate = async () => {
    if (!latestDeterministic) return;
    resetCallState();
    try {
      const res = await apiClient.proposeMitigations({
        decisionPrompt: decisionInput.trim() || latestDeterministic.decisionTitle,
        preferredProviderId,
        deterministicResult: latestDeterministic,
      });
      setArtifact(res.artifact);
      onNotify('success', 'Mitigation proposals generated', `Served by ${res.artifact.provider}`);
    } catch (err) {
      handleFailure(err);
    } finally {
      setLoading(false);
    }
  };

  const handleTranslate = async () => {
    if (decisionInput.trim().length < 5) return;
    resetCallState();
    try {
      const res = await apiClient.translateDecision({
        decisionPrompt: decisionInput.trim(),
        preferredProviderId,
        entities: workspace.entities.map((e) => ({ id: e.id, name: e.name, type: e.type })),
      });
      setArtifact(res.artifact);
      onNotify('info', 'Decision translated for review', 'Review proposed scenario operations before saving.');
    } catch (err) {
      handleFailure(err);
    } finally {
      setLoading(false);
    }
  };

  const handleCommitExtractedToGraph = () => {
    if (!artifact?.proposedEntities) return;
    const now = new Date().toISOString();
    const existingByName = new Map(workspace.entities.map((e) => [e.name.toLowerCase(), e.id]));
    const newEntities: EntityNode[] = [];

    artifact.proposedEntities.forEach((pe, idx) => {
      if (reviewedEntities[idx] === 'rejected') return;
      if (existingByName.has(pe.name.toLowerCase())) return;
      const id = makeClientId('ent');
      existingByName.set(pe.name.toLowerCase(), id);
      newEntities.push({
        id,
        name: pe.name,
        type: pe.type,
        description: pe.description,
        criticality: pe.criticality,
        status: 'active',
        tags: ['ai-reviewed'],
        origin: 'ai_inference',
        position: {
          x: 120 + ((workspace.entities.length + idx) % 4) * 260,
          y: 100 + Math.floor((workspace.entities.length + idx) / 4) * 160,
        },
        updatedAt: now,
      });
    });

    const newRelationships: RelationshipEdge[] = [];
    (artifact.proposedRelationships ?? []).forEach((pr) => {
      const srcId = existingByName.get(pr.sourceName.toLowerCase());
      const tgtId = existingByName.get(pr.targetName.toLowerCase());
      if (!srcId || !tgtId || srcId === tgtId) return;
      newRelationships.push({
        id: makeClientId('rel'),
        sourceId: srcId,
        targetId: tgtId,
        type: pr.type,
        strength: 0.75,
        criticality: pr.criticality,
        evidenceIds: [],
        origin: 'ai_inference',
        description: pr.rationale,
        updatedAt: now,
      });
    });

    onAcceptProposedGraphItems(
      newEntities,
      newRelationships,
      `Accepted ${newEntities.length} AI-extracted entities and ${newRelationships.length} relationships`
    );
    onNotify(
      'success',
      'Reviewed proposals merged',
      `Added ${newEntities.length} entities and ${newRelationships.length} relationships tagged as AI Inference.`
    );
  };

  const handleAcceptTranslatedScenario = () => {
    if (!artifact?.proposedOperations) return;
    const now = new Date().toISOString();
    const byName = new Map(workspace.entities.map((e) => [e.name.toLowerCase(), e.id]));
    const operations = artifact.proposedOperations.map((op) => ({
      id: makeClientId('op'),
      type: op.type,
      label: op.label,
      targetEntityId: op.targetEntityName ? byName.get(op.targetEntityName.toLowerCase()) : workspace.entities[0]?.id,
      replacementName: op.replacementName,
    }));

    const scenario: Scenario = {
      id: makeClientId('scen'),
      name: `AI Proposal: ${decisionInput.slice(0, 52)}`,
      description: artifact.summary,
      decisionPrompt: decisionInput.trim(),
      baseGraphVersion: workspace.graphVersion,
      operations,
      createdAt: now,
      updatedAt: now,
      origin: 'ai_inference',
    };
    onAcceptTranslatedScenario(scenario);
    onNotify('success', 'Scenario saved for simulation', 'Open Simulation Laboratory to compare it deterministically.');
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">Intelligence Centre</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
          Server-side, provider-independent AI assistance with schema validation, provenance tracking, and mandatory human review before modifying workspace data.
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl glass-surface-subtle w-fit">
        {[
          { id: 'explain', label: 'Explain Deterministic Analysis' },
          { id: 'extract', label: 'Extract Entities & Edges' },
          { id: 'mitigate', label: 'Mitigation Proposals' },
          { id: 'translate', label: 'Translate Decision to Scenario' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id as IntelTab);
              setArtifact(null);
              setErrorMsg(null);
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Action Panel */}
      <section className="glass-panel rounded-2xl p-6 space-y-4">
        {tab === 'extract' ? (
          <>
            <div className="space-y-1.5">
              <label htmlFor="extract-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                System Architecture or Organizational Description (treated strictly as untrusted data)
              </label>
              <textarea
                id="extract-desc"
                rows={4}
                value={extractText}
                onChange={(e) => setExtractText(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Extracted entities and relationships appear in a review queue and never overwrite your graph automatically.
              </p>
              <button
                type="button"
                disabled={loading || extractText.trim().length < 10}
                onClick={() => void handleExtract()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-45 whitespace-nowrap"
              >
                <FileSearch className="w-3.5 h-3.5" />
                {loading ? 'Extracting via Gateway...' : 'Extract Candidate Graph'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <label htmlFor="decision-prompt" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Proposed Decision Statement
              </label>
              <textarea
                id="decision-prompt"
                rows={3}
                value={decisionInput}
                onChange={(e) => setDecisionInput(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            {(tab === 'explain' || tab === 'mitigate') && !latestDeterministic && (
              <div className="glass-surface-subtle rounded-xl p-3.5 text-xs text-amber-700 dark:text-amber-300">
                Run a deterministic propagation check in Consequence Graph Studio first so AI explanations are grounded in verified graph paths.
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {latestDeterministic
                  ? `Grounded on deterministic run: "${latestDeterministic.decisionTitle}" (${latestDeterministic.directlyAffected.length} direct, ${latestDeterministic.indirectlyAffected.length} indirect affected)`
                  : 'Deterministic engine operates independently even if every AI provider is offline.'}
              </p>

              {tab === 'explain' && (
                <button
                  type="button"
                  disabled={loading || !latestDeterministic}
                  onClick={() => void handleExplain()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-45 whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {loading ? 'Generating Explanation...' : 'Explain Results with AI'}
                </button>
              )}
              {tab === 'mitigate' && (
                <button
                  type="button"
                  disabled={loading || !latestDeterministic}
                  onClick={() => void handleMitigate()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-45 whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {loading ? 'Generating Mitigations...' : 'Propose Mitigations'}
                </button>
              )}
              {tab === 'translate' && (
                <button
                  type="button"
                  disabled={loading || decisionInput.trim().length < 5}
                  onClick={() => void handleTranslate()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] hover:bg-[#4e46c2] text-white disabled:opacity-45 whitespace-nowrap"
                >
                  <GitPullRequest className="w-3.5 h-3.5" />
                  {loading ? 'Translating Decision...' : 'Translate to Scenario Operations'}
                </button>
              )}
            </div>
          </>
        )}
      </section>

      {/* Honest Degraded Mode / Error Disclosure */}
      {errorMsg && (
        <section className="glass-panel rounded-2xl p-5 space-y-2 border border-rose-500/30">
          <div className="flex items-center gap-2 text-sm font-semibold text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-4 h-4" />
            AI Gateway Degraded Mode — Real Error Reported
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">{errorMsg}</p>
          {errorAttempts.length > 0 && (
            <div className="pt-2 space-y-1 text-xs font-mono text-slate-500 dark:text-slate-400">
              {errorAttempts.map((a, idx) => (
                <div key={idx}>
                  Attempt {idx + 1} [{a.providerName} · {a.errorCode}
                  {a.httpStatus ? ` · HTTP ${a.httpStatus}` : ''} · {a.durationMs} ms]: {a.safeMessage}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Structured AI Output + Review Queue */}
      {artifact && (
        <section className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-700/60 text-xs">
            <span className="font-semibold text-violet-700 dark:text-violet-300">
              Origin: AI Inference (Advisory — Not a Guaranteed Outcome)
            </span>
            <span className="font-mono text-slate-500 dark:text-slate-400 tabular-metric">
              {artifact.provider} · {artifact.resolvedModel && artifact.resolvedModel !== artifact.model ? `${artifact.model} → ${artifact.resolvedModel}` : artifact.model} · {artifact.latencyMs} ms · fallbacks: {artifact.fallbackAttempts}
              {artifact.tokenUsage?.totalTokens ? ` · ${artifact.tokenUsage.totalTokens} tokens` : ''}
            </span>
          </div>

          <p className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed">{artifact.summary}</p>

          {/* Plausible Consequences */}
          {artifact.plausibleConsequences && artifact.plausibleConsequences.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Plausible Cascading Consequences
              </h2>
              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {artifact.plausibleConsequences.map((c, idx) => (
                  <div key={idx} className="py-3 space-y-1">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{c.title}</div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{c.detail}</p>
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      Uncertainty: {c.uncertaintyNote}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Missing Assumptions */}
          {artifact.missingAssumptions && artifact.missingAssumptions.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Potentially Missing Assumptions
              </h2>
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-200 list-disc pl-5">
                {artifact.missingAssumptions.map((m, idx) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Mitigations */}
          {artifact.mitigations && artifact.mitigations.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Proposed Mitigation Strategies
              </h2>
              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {artifact.mitigations.map((m) => (
                  <div key={m.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{m.title}</span>
                      <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 capitalize">
                        Estimated reduction: {m.estimatedRiskReduction}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300">{m.description}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Rationale: {m.rationale}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Extracted Graph Review Queue */}
          {artifact.proposedEntities && artifact.proposedEntities.length > 0 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Review Queue: Candidate Entities ({artifact.proposedEntities.length}) & Relationships (
                  {artifact.proposedRelationships?.length ?? 0})
                </h2>
                <button
                  type="button"
                  onClick={handleCommitExtractedToGraph}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  Approve Selected into Workspace Graph
                </button>
              </div>

              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {artifact.proposedEntities.map((pe, idx) => {
                  const rejected = reviewedEntities[idx] === 'rejected';
                  return (
                    <div
                      key={idx}
                      className={`py-2.5 flex items-center justify-between gap-3 ${rejected ? 'opacity-45' : ''}`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {pe.name} ·{' '}
                          <span className="text-xs font-normal text-slate-500">
                            {ENTITY_TYPE_LABELS[pe.type]}
                          </span>{' '}
                          ·{' '}
                          <span className={`text-xs capitalize ${criticalityTextClass(pe.criticality)}`}>
                            {pe.criticality}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300">{pe.description}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setReviewedEntities((prev) => ({
                            ...prev,
                            [idx]: prev[idx] === 'rejected' ? 'accepted' : 'rejected',
                          }))
                        }
                        className="px-2.5 py-1 rounded-lg text-xs glass-surface-subtle text-slate-700 dark:text-slate-200 shrink-0"
                      >
                        {rejected ? 'Include' : 'Exclude'}
                      </button>
                    </div>
                  );
                })}
              </div>

              {artifact.proposedRelationships && artifact.proposedRelationships.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Proposed Directed Relationships
                  </div>
                  {artifact.proposedRelationships.map((pr, idx) => (
                    <div key={idx} className="text-xs text-slate-600 dark:text-slate-300">
                      • {pr.sourceName} <strong>{RELATIONSHIP_TYPE_LABELS[pr.type]}</strong> {pr.targetName} — {pr.rationale}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Translated Scenario Operations Review */}
          {artifact.proposedOperations && artifact.proposedOperations.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Proposed Scenario Operations ({artifact.proposedOperations.length})
                </h2>
                <button
                  type="button"
                  onClick={handleAcceptTranslatedScenario}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  Save as Draft Scenario
                </button>
              </div>
              <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
                {artifact.proposedOperations.map((op, idx) => (
                  <div key={idx} className="py-2.5 text-xs space-y-0.5">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {op.label} <span className="text-slate-500">({op.type})</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{op.rationale}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setArtifact(null)}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
              Dismiss Output
            </button>
          </div>
        </section>
      )}
    </div>
  );
};
