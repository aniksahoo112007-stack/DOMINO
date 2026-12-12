import type {
  ConstraintRecord,
  CriticalityLevel,
  EntityNode,
  RelationshipEdge,
  Scenario,
  ScenarioComparisonResult,
} from '../types/domino';
import { type GraphContext, runDeterministicAnalysis } from './graphEngine';

export interface MaterializedScenarioState {
  graph: GraphContext;
  changedEntityIds: string[];
  addedDependencies: string[];
  removedDependencies: string[];
  modifiedCriticalities: Array<{ relationshipId: string; from: CriticalityLevel; to: CriticalityLevel }>;
}

/**
 * Applies scenario operations to an immutable deep clone of the workspace graph.
 * Guarantees complete isolation: the original workspace graph is never mutated.
 */
export function applyScenarioToSnapshot(
  baseContext: GraphContext,
  scenario: Scenario
): MaterializedScenarioState {
  const entities: EntityNode[] = baseContext.entities.map((e) => ({
    ...e,
    tags: [...e.tags],
    position: { ...e.position },
    metadata: e.metadata ? { ...e.metadata } : undefined,
  }));

  let relationships: RelationshipEdge[] = baseContext.relationships.map((r) => ({
    ...r,
    evidenceIds: [...r.evidenceIds],
  }));

  const constraints: ConstraintRecord[] = (baseContext.constraints ?? []).map((c) => ({
    ...c,
    linkedEntityIds: [...c.linkedEntityIds],
  }));

  const changedEntityIds = new Set<string>();
  const addedDependencies: string[] = [];
  const removedDependencies: string[] = [];
  const modifiedCriticalities: Array<{ relationshipId: string; from: CriticalityLevel; to: CriticalityLevel }> = [];
  const now = new Date().toISOString();

  for (const op of scenario.operations) {
    switch (op.type) {
      case 'disable_service': {
        if (!op.targetEntityId) break;
        const target = entities.find((e) => e.id === op.targetEntityId);
        if (target) {
          target.status = 'disabled';
          changedEntityIds.add(target.id);
        }
        break;
      }

      case 'replace_provider': {
        if (!op.targetEntityId) break;
        const target = entities.find((e) => e.id === op.targetEntityId);
        if (target) {
          target.name = op.replacementName?.trim() || `${target.name} (Replacement)`;
          target.status = 'proposed';
          target.description = `${target.description} [Scenario replacement applied]`;
          changedEntityIds.add(target.id);
        }
        break;
      }

      case 'remove_dependency': {
        if (!op.targetRelationshipId) break;
        const existing = relationships.find((r) => r.id === op.targetRelationshipId);
        if (existing) {
          relationships = relationships.filter((r) => r.id !== op.targetRelationshipId);
          removedDependencies.push(existing.id);
          changedEntityIds.add(existing.sourceId);
          changedEntityIds.add(existing.targetId);
        }
        break;
      }

      case 'change_resource_availability': {
        if (!op.targetEntityId) break;
        const target = entities.find((e) => e.id === op.targetEntityId);
        if (target) {
          const factor = op.availabilityFactor ?? 0.5;
          target.status = factor <= 0.1 ? 'disabled' : factor < 0.85 ? 'degraded' : 'active';
          target.metadata = {
            ...(target.metadata ?? {}),
            availabilityFactor: String(factor),
          };
          changedEntityIds.add(target.id);
        }
        break;
      }

      case 'modify_constraint': {
        if (op.targetEntityId && op.constraintText) {
          constraints.push({
            id: `sim-constraint-${op.id}`,
            title: op.label || 'Scenario Constraint Modification',
            description: op.constraintText,
            severity: op.newCriticality ?? 'high',
            origin: 'user_assumption',
            linkedEntityIds: [op.targetEntityId],
            createdAt: now,
          });
          changedEntityIds.add(op.targetEntityId);
        }
        break;
      }

      case 'introduce_component': {
        if (op.newEntity) {
          const created: EntityNode = {
            ...op.newEntity,
            tags: [...op.newEntity.tags],
            position: { ...op.newEntity.position },
            updatedAt: now,
          };
          if (!entities.some((e) => e.id === created.id)) {
            entities.push(created);
          }
          changedEntityIds.add(created.id);
        }
        if (op.newRelationships && op.newRelationships.length > 0) {
          for (const rel of op.newRelationships) {
            if (!relationships.some((r) => r.id === rel.id)) {
              relationships.push({
                ...rel,
                evidenceIds: [...rel.evidenceIds],
                updatedAt: now,
              });
              addedDependencies.push(rel.id);
            }
          }
        }
        break;
      }

      case 'change_relationship_criticality': {
        if (!op.targetRelationshipId || !op.newCriticality) break;
        const rel = relationships.find((r) => r.id === op.targetRelationshipId);
        if (rel) {
          const prev = rel.criticality;
          rel.criticality = op.newCriticality;
          modifiedCriticalities.push({
            relationshipId: rel.id,
            from: prev,
            to: op.newCriticality,
          });
          changedEntityIds.add(rel.sourceId);
          changedEntityIds.add(rel.targetId);
        }
        break;
      }
    }
  }

  return {
    graph: {
      entities,
      relationships,
      evidence: baseContext.evidence ? [...baseContext.evidence] : [],
      assumptions: baseContext.assumptions ? [...baseContext.assumptions] : [],
      constraints,
    },
    changedEntityIds: Array.from(changedEntityIds),
    addedDependencies,
    removedDependencies,
    modifiedCriticalities,
  };
}

/**
 * Compares two isolated scenarios (or baseline vs proposed scenario) deterministically.
 */
export function compareScenarios(
  baseContext: GraphContext,
  scenarioA: Scenario,
  scenarioB: Scenario,
  options?: { traversalMode?: 'bfs' | 'dfs'; maxDepth?: number }
): ScenarioComparisonResult {
  const matA = applyScenarioToSnapshot(baseContext, scenarioA);
  const matB = applyScenarioToSnapshot(baseContext, scenarioB);

  const analysisA = runDeterministicAnalysis(matA.graph, {
    decisionTitle: scenarioA.name,
    changedEntityIds: matA.changedEntityIds,
    traversalMode: options?.traversalMode ?? 'bfs',
    maxDepth: options?.maxDepth ?? 5,
  });

  const analysisB = runDeterministicAnalysis(matB.graph, {
    decisionTitle: scenarioB.name,
    changedEntityIds: matB.changedEntityIds,
    traversalMode: options?.traversalMode ?? 'bfs',
    maxDepth: options?.maxDepth ?? 5,
  });

  const affectedA = new Set([
    ...analysisA.directlyAffected.map((a) => a.entityId),
    ...analysisA.indirectlyAffected.map((a) => a.entityId),
  ]);
  const affectedB = new Set([
    ...analysisB.directlyAffected.map((a) => a.entityId),
    ...analysisB.indirectlyAffected.map((a) => a.entityId),
  ]);

  const newlyAffectedEntityIds = Array.from(affectedB).filter((id) => !affectedA.has(id));
  const resolvedEntityIds = Array.from(affectedA).filter((id) => !affectedB.has(id));
  const persistingEntityIds = Array.from(affectedB).filter((id) => affectedA.has(id));

  const severityDelta =
    analysisB.riskSummary.overallSeverityScore - analysisA.riskSummary.overallSeverityScore;
  const evidenceQualityDelta =
    analysisB.riskSummary.evidenceQualityScore - analysisA.riskSummary.evidenceQualityScore;
  const uncertaintyDelta =
    analysisB.riskSummary.uncertaintyScore - analysisA.riskSummary.uncertaintyScore;

  let mitigationEffectivenessNote =
    'Both scenarios produce identical structural severity under the deterministic model.';
  if (severityDelta < 0) {
    mitigationEffectivenessNote = `"${scenarioB.name}" reduces structural severity by ${Math.abs(severityDelta)} points and shields ${resolvedEntityIds.length} downstream entit${resolvedEntityIds.length === 1 ? 'y' : 'ies'} relative to "${scenarioA.name}".`;
  } else if (severityDelta > 0) {
    mitigationEffectivenessNote = `"${scenarioB.name}" increases structural severity by ${severityDelta} points and introduces ${newlyAffectedEntityIds.length} newly affected entit${newlyAffectedEntityIds.length === 1 ? 'y' : 'ies'} relative to "${scenarioA.name}".`;
  }

  return {
    baselineScenarioName: scenarioA.name,
    proposedScenarioName: scenarioB.name,
    baselineAnalysis: analysisA,
    proposedAnalysis: analysisB,
    newlyAffectedEntityIds,
    resolvedEntityIds,
    persistingEntityIds,
    severityDelta,
    evidenceQualityDelta,
    uncertaintyDelta,
    addedDependencies: matB.addedDependencies,
    removedDependencies: matB.removedDependencies,
    modifiedCriticalities: matB.modifiedCriticalities,
    mitigationEffectivenessNote,
    origin: 'deterministic_graph',
  };
}
