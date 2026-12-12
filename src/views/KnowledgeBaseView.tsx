import React, { useMemo, useState } from 'react';
import { Check, Plus, Search, Trash2 } from 'lucide-react';
import type {
  AssumptionRecord,
  ConstraintRecord,
  CriticalityLevel,
  EvidenceRecord,
  InformationOrigin,
  WorkspaceDocument,
} from '../types/domino';
import {
  ENTITY_TYPE_LABELS,
  ORIGIN_LABELS,
  RELATIONSHIP_TYPE_LABELS,
  criticalityTextClass,
  makeClientId,
  originTextClass,
} from '../utils/formatters';

interface KnowledgeBaseViewProps {
  workspace: WorkspaceDocument;
  onUpdateKnowledge: (patch: {
    evidence?: EvidenceRecord[];
    assumptions?: AssumptionRecord[];
    constraints?: ConstraintRecord[];
  }, auditAction: string) => void;
  onOpenEntityInGraph: (entityId: string) => void;
}

type KbTab = 'entities' | 'relationships' | 'evidence' | 'assumptions' | 'constraints';

export const KnowledgeBaseView: React.FC<KnowledgeBaseViewProps> = ({
  workspace,
  onUpdateKnowledge,
  onOpenEntityInGraph,
}) => {
  const [tab, setTab] = useState<KbTab>('entities');
  const [search, setSearch] = useState('');

  // Quick Add Forms
  const [evTitle, setEvTitle] = useState('');
  const [evSummary, setEvSummary] = useState('');
  const [evSource, setEvSource] = useState('');
  const [evConfidence, setEvConfidence] = useState<'verified' | 'partial' | 'unverified'>('verified');
  const [evEntityId, setEvEntityId] = useState(workspace.entities[0]?.id ?? '');

  const [asmpStatement, setAsmpStatement] = useState('');
  const [asmpRationale, setAsmpRationale] = useState('');
  const [asmpEntityId, setAsmpEntityId] = useState(workspace.entities[0]?.id ?? '');

  const [conTitle, setConTitle] = useState('');
  const [conDesc, setConDesc] = useState('');
  const [conSeverity, setConSeverity] = useState<CriticalityLevel>('high');
  const [conEntityId, setConEntityId] = useState(workspace.entities[0]?.id ?? '');

  const entityName = useMemo(
    () => (id: string) => workspace.entities.find((e) => e.id === id)?.name ?? id,
    [workspace.entities]
  );

  const q = search.trim().toLowerCase();

  const handleAddEvidence = (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    const record: EvidenceRecord = {
      id: makeClientId('ev'),
      title: evTitle.trim(),
      summary: evSummary.trim(),
      sourceReference: evSource.trim() || 'User-provided reference',
      origin: 'user_fact',
      confidence: evConfidence,
      linkedEntityIds: evEntityId ? [evEntityId] : [],
      linkedRelationshipIds: [],
      createdAt: new Date().toISOString(),
    };
    onUpdateKnowledge({ evidence: [record, ...workspace.evidence] }, `Added evidence "${record.title}"`);
    setEvTitle('');
    setEvSummary('');
    setEvSource('');
  };

  const handleAddAssumption = (e: React.FormEvent) => {
    e.preventDefault();
    if (!asmpStatement.trim()) return;
    const record: AssumptionRecord = {
      id: makeClientId('asmp'),
      statement: asmpStatement.trim(),
      rationale: asmpRationale.trim(),
      origin: 'user_assumption',
      verified: false,
      linkedEntityIds: asmpEntityId ? [asmpEntityId] : [],
      createdAt: new Date().toISOString(),
    };
    onUpdateKnowledge(
      { assumptions: [record, ...workspace.assumptions] },
      `Recorded assumption "${record.statement.slice(0, 60)}"`
    );
    setAsmpStatement('');
    setAsmpRationale('');
  };

  const handleAddConstraint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!conTitle.trim()) return;
    const record: ConstraintRecord = {
      id: makeClientId('con'),
      title: conTitle.trim(),
      description: conDesc.trim(),
      severity: conSeverity,
      origin: 'user_fact' as InformationOrigin,
      linkedEntityIds: conEntityId ? [conEntityId] : [],
      createdAt: new Date().toISOString(),
    };
    onUpdateKnowledge({ constraints: [record, ...workspace.constraints] }, `Added constraint "${record.title}"`);
    setConTitle('');
    setConDesc('');
  };

  const tabs: Array<{ id: KbTab; label: string; count: number }> = [
    { id: 'entities', label: 'Entities', count: workspace.entities.length },
    { id: 'relationships', label: 'Relationships', count: workspace.relationships.length },
    { id: 'evidence', label: 'Evidence', count: workspace.evidence.length },
    { id: 'assumptions', label: 'Assumptions', count: workspace.assumptions.length },
    { id: 'constraints', label: 'Constraints', count: workspace.constraints.length },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">Knowledge Base</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Structured registry of entities, directed dependencies, supporting evidence, unverified assumptions, and operational constraints.
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search knowledge records..."
            aria-label="Search knowledge base"
            className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Segmented Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl glass-surface-subtle w-fit">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap tabular-metric ${
              tab === t.id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {t.label} ({t.count})
          </button>
        ))}
      </div>

      {/* Entities Table */}
      {tab === 'entities' && (
        <div className="glass-panel domino-scroll rounded-2xl overflow-x-auto">
          {workspace.entities.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">
              No entities recorded yet. Create entities in Consequence Graph Studio.
            </p>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200/70 dark:border-slate-700/60 text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Entity</th>
                  <th className="py-3 px-4 font-medium">Type</th>
                  <th className="py-3 px-4 font-medium">Criticality</th>
                  <th className="py-3 px-4 font-medium">Owner</th>
                  <th className="py-3 px-4 font-medium">Origin</th>
                  <th className="py-3 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-slate-700/50">
                {workspace.entities
                  .filter(
                    (e) =>
                      !q ||
                      e.name.toLowerCase().includes(q) ||
                      e.description.toLowerCase().includes(q) ||
                      (e.owner ?? '').toLowerCase().includes(q)
                  )
                  .map((e) => (
                    <tr key={e.id} className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{e.name}</div>
                        <div className="text-slate-500 dark:text-slate-400 truncate max-w-xs">{e.description}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{ENTITY_TYPE_LABELS[e.type]}</td>
                      <td className={`py-3 px-4 font-medium capitalize ${criticalityTextClass(e.criticality)}`}>
                        {e.criticality}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{e.owner || 'Unassigned'}</td>
                      <td className={`py-3 px-4 ${originTextClass(e.origin)}`}>{ORIGIN_LABELS[e.origin]}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenEntityInGraph(e.id)}
                          className="font-medium text-[#5b52d6] dark:text-[#9b93ff] hover:underline whitespace-nowrap"
                        >
                          Inspect on Graph
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Relationships Table */}
      {tab === 'relationships' && (
        <div className="glass-panel domino-scroll rounded-2xl overflow-x-auto">
          {workspace.relationships.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">
              No directed relationships defined yet.
            </p>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200/70 dark:border-slate-700/60 text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Source → Target</th>
                  <th className="py-3 px-4 font-medium">Relationship</th>
                  <th className="py-3 px-4 font-medium">Criticality</th>
                  <th className="py-3 px-4 font-medium text-right">Strength</th>
                  <th className="py-3 px-4 font-medium text-right">Evidence</th>
                  <th className="py-3 px-4 font-medium">Origin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-slate-700/50">
                {workspace.relationships
                  .filter(
                    (r) =>
                      !q ||
                      entityName(r.sourceId).toLowerCase().includes(q) ||
                      entityName(r.targetId).toLowerCase().includes(q) ||
                      r.type.includes(q)
                  )
                  .map((r) => (
                    <tr key={r.id} className="hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                        {entityName(r.sourceId)} → {entityName(r.targetId)}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        {RELATIONSHIP_TYPE_LABELS[r.type]}
                        {r.condition && <div className="text-[11px] text-slate-500">Condition: {r.condition}</div>}
                      </td>
                      <td className={`py-3 px-4 font-medium capitalize ${criticalityTextClass(r.criticality)}`}>
                        {r.criticality}
                      </td>
                      <td className="py-3 px-4 text-right tabular-metric text-slate-700 dark:text-slate-200">
                        {r.strength.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right tabular-metric text-slate-600 dark:text-slate-300">
                        {r.evidenceIds.length}
                      </td>
                      <td className={`py-3 px-4 ${originTextClass(r.origin)}`}>{ORIGIN_LABELS[r.origin]}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Evidence Tab */}
      {tab === 'evidence' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleAddEvidence} className="glass-panel rounded-2xl p-5 space-y-3 h-fit">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Record Supporting Evidence</h2>
            <input
              type="text"
              required
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder="Evidence title (e.g., Auth Service Runbook)"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              value={evSource}
              onChange={(e) => setEvSource(e.target.value)}
              placeholder="Source reference (ticket, spec, log ID)"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <textarea
              rows={2}
              value={evSummary}
              onChange={(e) => setEvSummary(e.target.value)}
              placeholder="What does this evidence verify?"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={evConfidence}
                onChange={(e) => setEvConfidence(e.target.value as 'verified' | 'partial' | 'unverified')}
                className="px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="verified">Verified</option>
                <option value="partial">Partial</option>
                <option value="unverified">Unverified</option>
              </select>
              <select
                value={evEntityId}
                onChange={(e) => setEvEntityId(e.target.value)}
                className="px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="">No linked entity</option>
                {workspace.entities.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Evidence
            </button>
          </form>

          <div className="lg:col-span-2 glass-panel rounded-2xl p-5 divide-y divide-slate-200/70 dark:divide-slate-700/60">
            {workspace.evidence.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No evidence records yet.</p>
            ) : (
              workspace.evidence
                .filter((ev) => !q || ev.title.toLowerCase().includes(q) || ev.summary.toLowerCase().includes(q))
                .map((ev) => (
                  <div key={ev.id} className="py-3.5 flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{ev.title}</div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">{ev.summary}</p>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Source: {ev.sourceReference} · Confidence: <span className="capitalize">{ev.confidence}</span> ·{' '}
                        <span className={originTextClass(ev.origin)}>{ORIGIN_LABELS[ev.origin]}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateKnowledge(
                          { evidence: workspace.evidence.filter((i) => i.id !== ev.id) },
                          `Removed evidence "${ev.title}"`
                        )
                      }
                      aria-label={`Delete evidence ${ev.title}`}
                      className="p-1.5 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* Assumptions Tab */}
      {tab === 'assumptions' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleAddAssumption} className="glass-panel rounded-2xl p-5 space-y-3 h-fit">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Record Assumption</h2>
            <textarea
              rows={2}
              required
              value={asmpStatement}
              onChange={(e) => setAsmpStatement(e.target.value)}
              placeholder="Assumption statement (e.g., Fallback queue buffers 30m of requests)"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              value={asmpRationale}
              onChange={(e) => setAsmpRationale(e.target.value)}
              placeholder="Rationale / context"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <select
              value={asmpEntityId}
              onChange={(e) => setAsmpEntityId(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            >
              <option value="">No linked entity</option>
              {workspace.entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Assumption
            </button>
          </form>

          <div className="lg:col-span-2 glass-panel rounded-2xl p-5 divide-y divide-slate-200/70 dark:divide-slate-700/60">
            {workspace.assumptions.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No assumptions recorded yet.</p>
            ) : (
              workspace.assumptions
                .filter((a) => !q || a.statement.toLowerCase().includes(q))
                .map((a) => (
                  <div key={a.id} className="py-3.5 flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{a.statement}</div>
                      {a.rationale && <p className="text-xs text-slate-600 dark:text-slate-300">{a.rationale}</p>}
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Status:{' '}
                        <span className={a.verified ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                          {a.verified ? 'Verified' : 'Unverified (elevates uncertainty)'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateKnowledge(
                            {
                              assumptions: workspace.assumptions.map((item) =>
                                item.id === a.id ? { ...item, verified: !item.verified } : item
                              ),
                            },
                            `Toggled verification on assumption`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs glass-surface-subtle text-slate-700 dark:text-slate-200 hover:bg-slate-900/5"
                      >
                        <Check className="w-3 h-3" />
                        {a.verified ? 'Mark Unverified' : 'Verify'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateKnowledge(
                            { assumptions: workspace.assumptions.filter((item) => item.id !== a.id) },
                            'Removed assumption'
                          )
                        }
                        aria-label="Delete assumption"
                        className="p-1.5 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* Constraints Tab */}
      {tab === 'constraints' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleAddConstraint} className="glass-panel rounded-2xl p-5 space-y-3 h-fit">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Add Constraint / Policy</h2>
            <input
              type="text"
              required
              value={conTitle}
              onChange={(e) => setConTitle(e.target.value)}
              placeholder="Constraint title (e.g., SOC2 Audit Continuity)"
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <textarea
              rows={2}
              value={conDesc}
              onChange={(e) => setConDesc(e.target.value)}
              placeholder="Describe the rule, SLA, or regulatory boundary..."
              className="w-full px-3 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={conSeverity}
                onChange={(e) => setConSeverity(e.target.value as CriticalityLevel)}
                className="px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
              <select
                value={conEntityId}
                onChange={(e) => setConEntityId(e.target.value)}
                className="px-2.5 py-2 rounded-xl text-xs bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="">No linked entity</option>
                {workspace.entities.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#5b52d6] text-white hover:bg-[#4e46c2]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Constraint
            </button>
          </form>

          <div className="lg:col-span-2 glass-panel rounded-2xl p-5 divide-y divide-slate-200/70 dark:divide-slate-700/60">
            {workspace.constraints.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No constraints recorded yet.</p>
            ) : (
              workspace.constraints
                .filter((c) => !q || c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
                .map((c) => (
                  <div key={c.id} className="py-3.5 flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{c.title}</span>
                        <span className={`text-xs font-medium capitalize ${criticalityTextClass(c.severity)}`}>
                          · {c.severity}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">{c.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateKnowledge(
                          { constraints: workspace.constraints.filter((item) => item.id !== c.id) },
                          `Removed constraint "${c.title}"`
                        )
                      }
                      aria-label={`Delete constraint ${c.title}`}
                      className="p-1.5 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
