import type {
  AffectedEntityResult,
  AssumptionRecord,
  ConstraintRecord,
  CriticalDependencyMetric,
  CriticalityLevel,
  DependencyPath,
  DeterministicAnalysisResult,
  EntityNode,
  EvidenceRecord,
  MissingInfoItem,
  MitigationOption,
  PropagationDirection,
  PropagationPathStep,
  RelationshipEdge,
  RelationshipType,
} from '../types/domino';

export interface AnalysisOptions {
  decisionTitle: string;
  changedEntityIds: string[];
  traversalMode?: 'bfs' | 'dfs';
  maxDepth?: number;
  maxSteps?: number;
  signal?: AbortSignal;
}

export interface GraphContext {
  entities: EntityNode[];
  relationships: RelationshipEdge[];
  evidence?: EvidenceRecord[];
  assumptions?: AssumptionRecord[];
  constraints?: ConstraintRecord[];
}

interface PropagationArc {
  fromId: string;
  toId: string;
  relationship: RelationshipEdge;
  effectiveStrength: number;
}

const CRITICALITY_WEIGHT: Record<CriticalityLevel, number> = {
  low: 0.35,
  medium: 0.6,
  high: 0.85,
  critical: 1.0,
};

/**
 * Explicit relationship-direction semantics.
 *
 * A relationship edge is stored as (sourceId --[type]--> targetId):
 * - depends_on: source depends on target => failure/change at TARGET propagates to SOURCE.
 * - authenticates_through: source authenticates through target => change at TARGET propagates to SOURCE.
 * - consumes_resources_from: source consumes resources from target => change at TARGET propagates to SOURCE.
 * - provides_service_to: source provides service to target => change at SOURCE propagates to TARGET.
 * - supplies_data_to: source supplies data to target => change at SOURCE propagates to TARGET.
 * - governs / blocks / triggers: change at SOURCE propagates to TARGET.
 * - communicates_with: bidirectional coupling with a 0.75 damping factor.
 * - custom: honors edge.propagationDirection (defaults to source_to_target).
 */
export function resolvePropagationDirection(edge: RelationshipEdge): PropagationDirection {
  switch (edge.type) {
    case 'depends_on':
    case 'authenticates_through':
    case 'consumes_resources_from':
      return 'target_to_source';
    case 'provides_service_to':
    case 'supplies_data_to':
    case 'governs':
    case 'blocks':
    case 'triggers':
      return 'source_to_target';
    case 'communicates_with':
      return 'bidirectional';
    case 'custom':
      return edge.propagationDirection ?? 'source_to_target';
    default:
      return 'source_to_target';
  }
}

export function buildPropagationAdjacency(
  entities: EntityNode[],
  relationships: RelationshipEdge[]
): Map<string, PropagationArc[]> {
  const entityIds = new Set(entities.map((e) => e.id));
  const adjacency = new Map<string, PropagationArc[]>();

  for (const id of entityIds) {
    adjacency.set(id, []);
  }

  for (const rel of relationships) {
    if (!entityIds.has(rel.sourceId) || !entityIds.has(rel.targetId)) {
      continue;
    }
    if (rel.sourceId === rel.targetId) {
      continue;
    }

    const direction = resolvePropagationDirection(rel);
    const clampedStrength = Math.max(0.1, Math.min(1, rel.strength));

    if (direction === 'source_to_target') {
      adjacency.get(rel.sourceId)!.push({
        fromId: rel.sourceId,
        toId: rel.targetId,
        relationship: rel,
        effectiveStrength: clampedStrength,
      });
    } else if (direction === 'target_to_source') {
      adjacency.get(rel.targetId)!.push({
        fromId: rel.targetId,
        toId: rel.sourceId,
        relationship: rel,
        effectiveStrength: clampedStrength,
      });
    } else {
      // Bidirectional communication propagates with damped coupling
      const damped = Math.max(0.1, Number((clampedStrength * 0.75).toFixed(3)));
      adjacency.get(rel.sourceId)!.push({
        fromId: rel.sourceId,
        toId: rel.targetId,
        relationship: rel,
        effectiveStrength: damped,
      });
      adjacency.get(rel.targetId)!.push({
        fromId: rel.targetId,
        toId: rel.sourceId,
        relationship: rel,
        effectiveStrength: damped,
      });
    }
  }

  return adjacency;
}

/**
 * Deterministic cycle detection on the directed propagation graph.
 * Deduplicates canonical rotations so each elementary cycle is reported once.
 */
export function detectPropagationCycles(
  entities: EntityNode[],
  relationships: RelationshipEdge[],
  maxCycles = 25
): string[][] {
  const adjacency = buildPropagationAdjacency(entities, relationships);
  const visited = new Set<string>();
  const stack: string[] = [];
  const inStack = new Set<string>();
  const seenCanonical = new Set<string>();
  const cycles: string[][] = [];

  const canonicalize = (cycle: string[]): string => {
    const core = cycle.slice(0, -1);
    if (core.length === 0) return '';
    let minIdx = 0;
    for (let i = 1; i < core.length; i++) {
      if (core[i] < core[minIdx]) minIdx = i;
    }
    const rotated = [...core.slice(minIdx), ...core.slice(0, minIdx)];
    return rotated.join('->');
  };

  const dfs = (nodeId: string) => {
    if (cycles.length >= maxCycles) return;
    visited.add(nodeId);
    stack.push(nodeId);
    inStack.add(nodeId);

    const neighbors = adjacency.get(nodeId) ?? [];
    for (const arc of neighbors) {
      if (cycles.length >= maxCycles) break;
      const next = arc.toId;
      if (inStack.has(next)) {
        const startIdx = stack.indexOf(next);
        if (startIdx !== -1) {
          const cycle = [...stack.slice(startIdx), next];
          // Exclude trivial 2-node cycles caused solely by a single bidirectional communicates_with edge
          if (cycle.length === 3 && arc.relationship.type === 'communicates_with') {
            continue;
          }
          const key = canonicalize(cycle);
          if (key && !seenCanonical.has(key)) {
            seenCanonical.add(key);
            cycles.push(cycle);
          }
        }
      } else if (!visited.has(next)) {
        dfs(next);
      }
    }

    stack.pop();
    inStack.delete(nodeId);
  };

  for (const entity of entities) {
    if (!visited.has(entity.id)) {
      dfs(entity.id);
    }
  }

  return cycles;
}

/**
 * Computes reachability from a set of source nodes using BFS or DFS,
 * reconstructing distinct acyclic propagation paths up to maxDepth.
 */
export function computeReachabilityPaths(
  adjacency: Map<string, PropagationArc[]>,
  startIds: string[],
  options: {
    traversalMode: 'bfs' | 'dfs';
    maxDepth: number;
    maxSteps: number;
    maxPathsPerEntity?: number;
    signal?: AbortSignal;
  }
): {
  pathsByTarget: Map<string, DependencyPath[]>;
  minDepthByTarget: Map<string, number>;
  maxDepthReached: number;
  aborted: boolean;
  stepLimitReached: boolean;
} {
  const maxPathsPerEntity = options.maxPathsPerEntity ?? 5;
  const pathsByTarget = new Map<string, DependencyPath[]>();
  const minDepthByTarget = new Map<string, number>();
  const seenPathSignatures = new Set<string>();

  interface FrontierState {
    currentId: string;
    entityIds: string[];
    steps: PropagationPathStep[];
    depth: number;
    weight: number;
  }

  const frontier: FrontierState[] = [];
  for (const id of startIds) {
    if (!adjacency.has(id)) continue;
    minDepthByTarget.set(id, 0);
    frontier.push({
      currentId: id,
      entityIds: [id],
      steps: [],
      depth: 0,
      weight: 1,
    });
  }

  let stepsExecuted = 0;
  let maxDepthReached = 0;
  let aborted = false;
  let stepLimitReached = false;

  while (frontier.length > 0) {
    if (options.signal?.aborted) {
      aborted = true;
      break;
    }
    if (stepsExecuted >= options.maxSteps) {
      stepLimitReached = true;
      break;
    }
    stepsExecuted++;

    const state = options.traversalMode === 'bfs' ? frontier.shift()! : frontier.pop()!;

    if (state.depth >= options.maxDepth) {
      continue;
    }

    const outgoing = adjacency.get(state.currentId) ?? [];
    for (const arc of outgoing) {
      // Prevent cycles in reconstructed path
      if (state.entityIds.includes(arc.toId)) {
        continue;
      }

      const nextDepth = state.depth + 1;
      const nextEntityIds = [...state.entityIds, arc.toId];
      const signature = `${nextEntityIds.join('>')}::${[...state.steps.map((s) => s.relationshipId), arc.relationship.id].join(',')}`;

      if (seenPathSignatures.has(signature)) {
        continue;
      }

      const existingPaths = pathsByTarget.get(arc.toId) ?? [];
      if (existingPaths.length >= maxPathsPerEntity) {
        continue;
      }

      seenPathSignatures.add(signature);

      const step: PropagationPathStep = {
        fromEntityId: arc.fromId,
        toEntityId: arc.toId,
        relationshipId: arc.relationship.id,
        relationshipType: arc.relationship.type,
        criticality: arc.relationship.criticality,
        strength: arc.effectiveStrength,
        evidenceIds: [...arc.relationship.evidenceIds],
        condition: arc.relationship.condition,
      };

      const nextSteps = [...state.steps, step];
      const critFactor = CRITICALITY_WEIGHT[arc.relationship.criticality];
      const nextWeight = Number((state.weight * arc.effectiveStrength * (0.65 + 0.35 * critFactor)).toFixed(4));
      const evidenceIds = Array.from(new Set(nextSteps.flatMap((s) => s.evidenceIds)));

      const depPath: DependencyPath = {
        id: `path-${nextEntityIds.join('-')}-${existingPaths.length + 1}`,
        targetEntityId: arc.toId,
        entityIds: nextEntityIds,
        steps: nextSteps,
        depth: nextDepth,
        pathWeight: nextWeight,
        evidenceIds,
      };

      existingPaths.push(depPath);
      pathsByTarget.set(arc.toId, existingPaths);

      const prevMin = minDepthByTarget.get(arc.toId);
      if (prevMin === undefined || nextDepth < prevMin) {
        minDepthByTarget.set(arc.toId, nextDepth);
      }

      if (nextDepth > maxDepthReached) {
        maxDepthReached = nextDepth;
      }

      frontier.push({
        currentId: arc.toId,
        entityIds: nextEntityIds,
        steps: nextSteps,
        depth: nextDepth,
        weight: nextWeight,
      });
    }
  }

  return {
    pathsByTarget,
    minDepthByTarget,
    maxDepthReached,
    aborted,
    stepLimitReached,
  };
}

/**
 * Identifies structurally critical dependencies across the graph by measuring
 * downstream reachability (blast radius) for each entity.
 */
export function identifyCriticalDependencies(
  entities: EntityNode[],
  relationships: RelationshipEdge[]
): CriticalDependencyMetric[] {
  const adjacency = buildPropagationAdjacency(entities, relationships);
  const totalOtherEntities = Math.max(1, entities.length - 1);

  return entities
    .map((entity) => {
      const visited = new Set<string>([entity.id]);
      const queue = [entity.id];
      let directDependents = 0;

      while (queue.length > 0) {
        const curr = queue.shift()!;
        const arcs = adjacency.get(curr) ?? [];
        for (const arc of arcs) {
          if (curr === entity.id) {
            directDependents++;
          }
          if (!visited.has(arc.toId)) {
            visited.add(arc.toId);
            queue.push(arc.toId);
          }
        }
      }

      const dependentCount = visited.size - 1;
      const blastRatio = dependentCount / totalOtherEntities;
      const critWeight = CRITICALITY_WEIGHT[entity.criticality];
      const structuralScore = Math.round(Math.min(100, (blastRatio * 65 + critWeight * 35)));
      const isSinglePointOfFailure =
        dependentCount >= 2 && (entity.criticality === 'critical' || entity.criticality === 'high' || directDependents >= 2);

      return {
        entityId: entity.id,
        entityName: entity.name,
        dependentCount,
        criticality: entity.criticality,
        isSinglePointOfFailure,
        structuralScore,
      };
    })
    .sort((a, b) => b.structuralScore - a.structuralScore || b.dependentCount - a.dependentCount);
}

/**
 * Main deterministic consequence intelligence engine entry point.
 * Completely independent of any LLM or external AI provider.
 */
export function runDeterministicAnalysis(
  context: GraphContext,
  options: AnalysisOptions
): DeterministicAnalysisResult {
  const startedAt = performance.now();
  const traversalMode = options.traversalMode ?? 'bfs';
  const maxDepth = Math.max(1, Math.min(10, options.maxDepth ?? 5));
  const maxSteps = Math.max(50, Math.min(20000, options.maxSteps ?? 4000));

  const entityMap = new Map(context.entities.map((e) => [e.id, e]));
  const evidenceList = context.evidence ?? [];
  const assumptionsList = context.assumptions ?? [];
  const constraintsList = context.constraints ?? [];

  const validChangedIds = Array.from(
    new Set(options.changedEntityIds.filter((id) => entityMap.has(id)))
  );

  const adjacency = buildPropagationAdjacency(context.entities, context.relationships);
  const cycles = detectPropagationCycles(context.entities, context.relationships);
  const criticalDependencies = identifyCriticalDependencies(context.entities, context.relationships);

  const traversal = computeReachabilityPaths(adjacency, validChangedIds, {
    traversalMode,
    maxDepth,
    maxSteps,
    signal: options.signal,
  });

  const cycleEntitySet = new Set(cycles.flat());
  const allAffectedMap: Record<string, AffectedEntityResult> = {};
  const directlyAffected: AffectedEntityResult[] = [];
  const indirectlyAffected: AffectedEntityResult[] = [];
  const allPaths: DependencyPath[] = [];

  // Record changed origin nodes
  for (const id of validChangedIds) {
    const entity = entityMap.get(id)!;
    const linkedEvidence = evidenceList.filter((ev) => ev.linkedEntityIds.includes(id));
    const linkedAssumptions = assumptionsList.filter((a) => a.linkedEntityIds.includes(id));
    const linkedConstraints = constraintsList.filter((c) => c.linkedEntityIds.includes(id));

    const evidenceQualityScore = linkedEvidence.length > 0
      ? Math.min(100, Math.round((linkedEvidence.filter((e) => e.confidence === 'verified').length * 55 + linkedEvidence.length * 25)))
      : 20;

    const unverifiedAssumptions = linkedAssumptions.filter((a) => !a.verified).length;
    const uncertaintyScore = Math.min(
      100,
      Math.max(10, 45 - Math.round(evidenceQualityScore * 0.3) + unverifiedAssumptions * 15 + (cycleEntitySet.has(id) ? 15 : 0))
    );

    const severityScore = Math.round(60 + CRITICALITY_WEIGHT[entity.criticality] * 40);

    allAffectedMap[id] = {
      entityId: id,
      entityName: entity.name,
      entityType: entity.type,
      impactKind: 'changed',
      minDepth: 0,
      paths: [],
      severityScore,
      evidenceQualityScore,
      uncertaintyScore,
      criticality: entity.criticality,
      origin: 'deterministic_graph',
      explanation: `Origin of proposed change (${entity.criticality} criticality).`,
      evidenceIds: linkedEvidence.map((e) => e.id),
      constraintIds: linkedConstraints.map((c) => c.id),
      assumptionIds: linkedAssumptions.map((a) => a.id),
    };
  }

  // Deduplicated consequence results for downstream affected nodes
  for (const [targetId, paths] of traversal.pathsByTarget.entries()) {
    if (validChangedIds.includes(targetId)) {
      continue;
    }
    const entity = entityMap.get(targetId);
    if (!entity) continue;

    allPaths.push(...paths);
    const minDepth = traversal.minDepthByTarget.get(targetId) ?? 1;
    const impactKind: 'direct' | 'indirect' = minDepth === 1 ? 'direct' : 'indirect';

    const strongestPathWeight = Math.max(...paths.map((p) => p.pathWeight));
    const depthAttenuation = Math.pow(0.84, minDepth - 1);
    const multiPathBonus = Math.min(12, (paths.length - 1) * 4);
    const entityCritScore = CRITICALITY_WEIGHT[entity.criticality] * 45;
    const severityScore = Math.round(
      Math.min(100, Math.max(10, entityCritScore + strongestPathWeight * 45 * depthAttenuation + multiPathBonus))
    );

    const pathEvidenceIds = Array.from(new Set(paths.flatMap((p) => p.evidenceIds)));
    const nodeEvidenceIds = evidenceList
      .filter((ev) => ev.linkedEntityIds.includes(targetId))
      .map((ev) => ev.id);
    const combinedEvidenceIds = Array.from(new Set([...pathEvidenceIds, ...nodeEvidenceIds]));

    const totalSteps = paths.reduce((acc, p) => acc + p.steps.length, 0);
    const stepsWithEvidence = paths.reduce(
      (acc, p) => acc + p.steps.filter((s) => s.evidenceIds.length > 0).length,
      0
    );
    const evidenceRatio = totalSteps > 0 ? stepsWithEvidence / totalSteps : 0;
    const evidenceQualityScore = Math.round(
      Math.min(100, evidenceRatio * 75 + (nodeEvidenceIds.length > 0 ? 25 : 0))
    );

    const linkedAssumptions = assumptionsList.filter((a) => a.linkedEntityIds.includes(targetId));
    const unverifiedCount = linkedAssumptions.filter((a) => !a.verified).length;
    const linkedConstraints = constraintsList.filter((c) => c.linkedEntityIds.includes(targetId));
    const hasConditionalEdge = paths.some((p) => p.steps.some((s) => Boolean(s.condition)));

    const uncertaintyScore = Math.round(
      Math.min(
        100,
        Math.max(
          8,
          (100 - evidenceQualityScore) * 0.5 +
            (minDepth - 1) * 8 +
            unverifiedCount * 14 +
            (hasConditionalEdge ? 10 : 0) +
            (cycleEntitySet.has(targetId) ? 14 : 0)
        )
      )
    );

    const primaryPathNames = paths[0].entityIds
      .map((eid) => entityMap.get(eid)?.name ?? eid)
      .join(' → ');

    const result: AffectedEntityResult = {
      entityId: targetId,
      entityName: entity.name,
      entityType: entity.type,
      impactKind,
      minDepth,
      paths,
      severityScore,
      evidenceQualityScore,
      uncertaintyScore,
      criticality: entity.criticality,
      origin: 'deterministic_graph',
      explanation: `${impactKind === 'direct' ? 'Directly' : `Indirectly (hop ${minDepth})`} reachable via ${paths.length} dependency path${paths.length === 1 ? '' : 's'}. Primary path: ${primaryPathNames}.`,
      evidenceIds: combinedEvidenceIds,
      constraintIds: linkedConstraints.map((c) => c.id),
      assumptionIds: linkedAssumptions.map((a) => a.id),
    };

    allAffectedMap[targetId] = result;
    if (impactKind === 'direct') {
      directlyAffected.push(result);
    } else {
      indirectlyAffected.push(result);
    }
  }

  directlyAffected.sort((a, b) => b.severityScore - a.severityScore);
  indirectlyAffected.sort((a, b) => b.severityScore - a.severityScore);

  const impactedIds = new Set(Object.keys(allAffectedMap));
  const triggeredConstraints = constraintsList.filter((c) =>
    c.linkedEntityIds.some((id) => impactedIds.has(id))
  );

  // Identify missing information that could materially alter the analysis
  const missingInformation: MissingInfoItem[] = [];
  for (const rel of context.relationships) {
    if (
      (impactedIds.has(rel.sourceId) || impactedIds.has(rel.targetId)) &&
      rel.evidenceIds.length === 0
    ) {
      const srcName = entityMap.get(rel.sourceId)?.name ?? rel.sourceId;
      const tgtName = entityMap.get(rel.targetId)?.name ?? rel.targetId;
      missingInformation.push({
        id: `missing-ev-${rel.id}`,
        relationshipId: rel.id,
        category: 'missing_evidence',
        message: `Relationship "${srcName} (${rel.type.replace(/_/g, ' ')}) ${tgtName}" has no attached evidence record.`,
        impactOnAnalysis: 'Propagation strength and criticality along this edge rely on user modeling rather than verified evidence.',
        origin: 'unknown',
      });
    }
  }

  for (const assumption of assumptionsList) {
    if (!assumption.verified && assumption.linkedEntityIds.some((id) => impactedIds.has(id))) {
      missingInformation.push({
        id: `missing-asmp-${assumption.id}`,
        entityId: assumption.linkedEntityIds[0],
        category: 'unverified_assumption',
        message: `Unverified assumption: "${assumption.statement}"`,
        impactOnAnalysis: 'If this assumption fails under the proposed change, downstream severity may increase.',
        origin: 'unknown',
      });
    }
  }

  for (const entity of context.entities) {
    if (impactedIds.has(entity.id) && (!entity.owner || entity.owner.trim() === '')) {
      missingInformation.push({
        id: `missing-owner-${entity.id}`,
        entityId: entity.id,
        category: 'missing_owner',
        message: `"${entity.name}" has no designated owner or accountable team.`,
        impactOnAnalysis: 'Incident response and mitigation ownership are unspecified for this affected entity.',
        origin: 'unknown',
      });
    }
  }

  if (cycles.length > 0) {
    missingInformation.push({
      id: 'missing-cycle-ambiguity',
      category: 'cycle_ambiguity',
      message: `${cycles.length} cyclic dependency loop${cycles.length === 1 ? '' : 's'} detected in the propagation graph.`,
      impactOnAnalysis: 'Feedback loops can amplify cascading degradation beyond first-pass structural reachability.',
      origin: 'unknown',
    });
  }

  // Deterministic mitigation proposals based on structural graph findings
  const mitigationOptions: MitigationOption[] = [];
  const topSpofs = criticalDependencies.filter(
    (d) => d.isSinglePointOfFailure && impactedIds.has(d.entityId)
  );

  for (const spof of topSpofs.slice(0, 3)) {
    mitigationOptions.push({
      id: `mit-spof-${spof.entityId}`,
      title: `Introduce redundancy or fallback path for ${spof.entityName}`,
      description: `${spof.entityName} propagates impact to ${spof.dependentCount} downstream entities. Decoupling direct dependents or introducing a failover mechanism reduces blast radius.`,
      targetEntityIds: [spof.entityId],
      estimatedRiskReduction: 'high',
      origin: 'deterministic_graph',
      rationale: `Structural fan-out analysis identifies ${spof.entityName} as a high-centrality single point of failure (structural score ${spof.structuralScore}/100).`,
    });
  }

  if (missingInformation.filter((m) => m.category === 'missing_evidence').length > 0) {
    mitigationOptions.push({
      id: 'mit-evidence-audit',
      title: 'Validate unverified dependency edges before execution',
      description: 'Attach operational evidence (architecture logs, contracts, or dependency traces) to unverified relationships on active impact paths.',
      targetEntityIds: validChangedIds,
      estimatedRiskReduction: 'moderate',
      origin: 'deterministic_graph',
      rationale: 'Evidence gaps elevate analysis uncertainty without changing underlying graph topology.',
    });
  }

  if (cycles.length > 0) {
    mitigationOptions.push({
      id: 'mit-break-cycles',
      title: 'Add circuit breakers across cyclic dependencies',
      description: 'Introduce timeout or circuit-breaker boundaries inside detected cyclic paths to prevent cascading retry amplification.',
      targetEntityIds: Array.from(cycleEntitySet).slice(0, 4),
      estimatedRiskReduction: 'moderate',
      origin: 'deterministic_graph',
      rationale: 'Detected directed cycles indicate mutual dependency amplification risk.',
    });
  }

  const allDownstream = [...directlyAffected, ...indirectlyAffected];
  const avgDownstreamSeverity =
    allDownstream.length > 0
      ? allDownstream.reduce((sum, item) => sum + item.severityScore, 0) / allDownstream.length
      : validChangedIds.length > 0
        ? allAffectedMap[validChangedIds[0]].severityScore * 0.5
        : 0;

  const blastRadiusFactor =
    context.entities.length > 1
      ? (allDownstream.length / (context.entities.length - 1)) * 28
      : 0;

  const overallSeverityScore = Math.round(
    Math.min(100, avgDownstreamSeverity * 0.72 + blastRadiusFactor + (cycles.length > 0 ? 6 : 0))
  );

  const affectedArray = Object.values(allAffectedMap);
  const evidenceQualityScore =
    affectedArray.length > 0
      ? Math.round(affectedArray.reduce((sum, a) => sum + a.evidenceQualityScore, 0) / affectedArray.length)
      : 0;

  const uncertaintyScore =
    affectedArray.length > 0
      ? Math.round(affectedArray.reduce((sum, a) => sum + a.uncertaintyScore, 0) / affectedArray.length)
      : 0;

  const executionDurationMs = Number((performance.now() - startedAt).toFixed(2));

  return {
    runId: `det-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    decisionTitle: options.decisionTitle,
    traversalMode,
    maxDepthConfigured: maxDepth,
    maxDepthReached: traversal.maxDepthReached,
    changedEntityIds: validChangedIds,
    directlyAffected,
    indirectlyAffected,
    allAffectedMap,
    dependencyPaths: allPaths,
    cycles,
    criticalDependencies,
    triggeredConstraints,
    missingInformation,
    mitigationOptions,
    riskSummary: {
      overallSeverityScore,
      evidenceQualityScore,
      uncertaintyScore,
      methodology:
        'Deterministic structural heuristic combining entity criticality, directed edge strength, hop-depth attenuation (0.84^depth), blast-radius ratio, evidence coverage, and cycle presence. This is NOT a statistically validated probability.',
      inputsUsed: {
        changedCount: validChangedIds.length,
        directImpactCount: directlyAffected.length,
        indirectImpactCount: indirectlyAffected.length,
        cycleCount: cycles.length,
        missingInfoCount: missingInformation.length,
        maxDepthReached: traversal.maxDepthReached,
      },
    },
    aborted: traversal.aborted,
    stepLimitReached: traversal.stepLimitReached,
    executionDurationMs,
    graphSize: {
      entities: context.entities.length,
      relationships: context.relationships.length,
    },
    executedAt: new Date().toISOString(),
    origin: 'deterministic_graph',
  };
}
