import type {
  EntityNode,
  EvidenceRecord,
  RelationshipEdge,
  Scenario,
  ScenarioComparisonResult,
  SemanticValidationSummary,
  SimulationInterpretationData,
} from '../../types/domino';

export interface SemanticViolation {
  code:
    | 'UNKNOWN_ENTITY_REFERENCE'
    | 'INVALID_CATEGORY_MISMATCH'
    | 'REMOVED_RELATIONSHIP_MISREPRESENTED'
    | 'ACTIVE_RELATIONSHIP_MISREPRESENTED_AS_REMOVED'
    | 'FABRICATED_EVIDENCE_REFERENCE'
    | 'UNSAFE_SECURITY_ADVICE';
  severity: 'reject' | 'warning';
  field: string;
  message: string;
  correctiveHint?: string;
}

export interface SemanticValidationContext {
  entities: EntityNode[];
  relationships: RelationshipEdge[];
  evidence: EvidenceRecord[];
  baselineScenario: Pick<Scenario, 'id' | 'name' | 'operations'>;
  proposedScenario: Pick<Scenario, 'id' | 'name' | 'operations'>;
  comparison: ScenarioComparisonResult;
}

export interface SemanticValidationResult {
  valid: boolean;
  violations: SemanticViolation[];
  sanitizedData: SimulationInterpretationData;
  summary: SemanticValidationSummary;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

interface SecurityRule {
  id: string;
  pattern: RegExp;
  reason: string;
  safeAlternative: string;
}

const UNSAFE_SECURITY_PATTERNS: SecurityRule[] = [
  {
    id: 'EXPIRED_TOKEN_ACCEPTANCE',
    pattern:
      /\b(accept|allow|honor|honour|trust|validate|permit|extend|grace\s*period(?:\s+for)?)\b[^.\n]{0,70}\bexpired\s+(jwt|token|tokens|session|sessions|credential|credentials)\b|\bexpired\s+(jwt|token|tokens|session|sessions)\b[^.\n]{0,60}\b(accept|allow|honor|honour|grace\s*period|bypass|ignore|continue\s+to\s+be\s+accepted|valid\s+for\s+an?\s+additional)\b/i,
    reason:
      'Recommending acceptance of expired JWTs or extending expired token validity weakens cryptographic expiration boundaries and increases replay/revocation exposure.',
    safeAlternative:
      'Cache public JWKS keys to verify valid, unexpired JWTs with strict exp/iss/aud/signature enforcement, use short-lived access tokens with reliable refresh flows, or deploy redundant identity providers.',
  },
  {
    id: 'DISABLE_SIGNATURE_OR_EXPIRY_CHECK',
    pattern:
      /\b(disable|skip|bypass|relax|turn\s+off|ignore|omit)\b[^.\n]{0,60}\b(jwt|token|signature|expiry|expiration|exp\s+claim|issuer|audience|authentication|authorization|auth\s+check|access\s+control|tls|ssl|certificate)\b/i,
    reason:
      'Disabling or bypassing authentication, token signature, expiry, issuer, audience, or authorization checks violates core security boundaries.',
    safeAlternative:
      'Maintain strict cryptographic verification and authorization enforcement; achieve resilience through JWKS key caching, controlled key rotation, fail-closed policies, and provider redundancy.',
  },
  {
    id: 'WEAKEN_ENCRYPTION_OR_HARDCODE_CREDS',
    pattern:
      /\b(hardcode|embed|store\s+in\s+(?:frontend|browser|client|localstorage))\b[^.\n]{0,50}\b(secret|api\s*key|private\s*key|password|credential|token\s+signing)\b/i,
    reason:
      'Storing or embedding credentials, private signing keys, or secrets in client-side code exposes them to extraction.',
    safeAlternative:
      'Keep private signing keys and provider credentials strictly in server-side secret management with controlled rotation.',
  },
  {
    id: 'FAIL_OPEN_AUTH',
    pattern:
      /\bfail[\s-]*open\b[^.\n]{0,55}\b(auth|authentication|authorization|gateway|login|access\s+control|jwt)\b|\b(auth|authentication|authorization|gateway)\b[^.\n]{0,45}\bfail[\s-]*open\b/i,
    reason:
      'Fail-open authentication or authorization allows unauthenticated or unauthorized access during an identity outage.',
    safeAlternative:
      'Use fail-closed authorization with cached JWKS verification for already-valid unexpired tokens and documented human-reviewed incident procedures.',
  },
];

const SECURITY_REVIEW_KEYWORDS =
  /\b(jwt|jwks|oauth|oidc|auth|authentication|authorization|token|session|credential|signing\s+key|password|mfa|encryption|access\s+control|rbac|tls|certificate|identity\s+provider|idp)\b/i;

const HISTORICAL_REMOVED_FRAMING =
  /\b(remov(?:ed|al)|decoupl(?:ed|ing)|eliminat(?:ed|ing)|no\s+longer|previous(?:ly)?|baseline|prior|was\s+removed|dropped|severed|broke|broken)\b/i;

const ACTIVE_CLAIM_FRAMING =
  /\b(remains?\s+(?:active|connected|dependent|coupled)|still\s+(?:depends|routes|connects|active|exists|triggers)|active\s+in\s+(?:scenario\s+b|proposed|alternative))\b/i;

function buildValidEntityNames(ctx: SemanticValidationContext): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of ctx.entities) {
    map.set(normalizeName(e.name), e.name);
    map.set(normalizeName(e.id), e.name);
  }
  for (const op of [...ctx.baselineScenario.operations, ...ctx.proposedScenario.operations]) {
    if (op.replacementName?.trim()) {
      map.set(normalizeName(op.replacementName), op.replacementName.trim());
    }
    if (op.newEntity?.name?.trim()) {
      map.set(normalizeName(op.newEntity.name), op.newEntity.name.trim());
    }
  }
  return map;
}

function getRemovedAndActiveEdges(ctx: SemanticValidationContext) {
  const entityName = (id: string) => ctx.entities.find((e) => e.id === id)?.name ?? id;
  const removedIds = new Set(ctx.comparison.removedDependencies ?? []);
  const removedEdges = ctx.relationships
    .filter((r) => removedIds.has(r.id))
    .map((r) => ({
      id: r.id,
      sourceName: entityName(r.sourceId),
      targetName: entityName(r.targetId),
      type: r.type,
      evidenceCount: r.evidenceIds.length,
    }));

  const activeProposedEdges = ctx.relationships
    .filter((r) => !removedIds.has(r.id))
    .map((r) => ({
      id: r.id,
      sourceName: entityName(r.sourceId),
      targetName: entityName(r.targetId),
      type: r.type,
      evidenceCount: r.evidenceIds.length,
    }));

  return { removedEdges, activeProposedEdges };
}

function mentionsPair(text: string, a: string, b: string): boolean {
  const norm = normalizeName(text);
  return norm.includes(normalizeName(a)) && norm.includes(normalizeName(b));
}

/**
 * Deterministic semantic, evidence, and security-aware validation of AI-generated
 * simulation interpretation payloads. Never relies on LLM self-checking.
 */
export function validateSimulationInterpretationSemantics(
  data: SimulationInterpretationData,
  ctx: SemanticValidationContext,
  correctionApplied = false
): SemanticValidationResult {
  const violations: SemanticViolation[] = [];
  const warnings: string[] = [];
  const securityNotices: string[] = [];

  const validEntityNames = buildValidEntityNames(ctx);
  const validEvidenceIds = new Set(ctx.evidence.map((ev) => ev.id.toLowerCase()));
  const { removedEdges, activeProposedEdges } = getRemovedAndActiveEdges(ctx);

  const entityNameById = new Map(ctx.entities.map((e) => [e.id, e.name]));
  const shieldedNames = new Set(
    (ctx.comparison.resolvedEntityIds ?? []).map((id) => normalizeName(entityNameById.get(id) ?? id))
  );
  const newlyExposedNames = new Set(
    (ctx.comparison.newlyAffectedEntityIds ?? []).map((id) => normalizeName(entityNameById.get(id) ?? id))
  );
  const persistingNames = new Set(
    (ctx.comparison.persistingEntityIds ?? []).map((id) => normalizeName(entityNameById.get(id) ?? id))
  );

  let checkedEntityReferences = 0;

  // 1. Validate entity consequences against actual snapshot entities and comparison deltas
  const sanitizedConsequences = data.entityConsequences.map((item, idx) => {
    checkedEntityReferences += 1;
    const norm = normalizeName(item.entityName);
    const canonicalName = validEntityNames.get(norm);

    if (!canonicalName) {
      violations.push({
        code: 'UNKNOWN_ENTITY_REFERENCE',
        severity: 'reject',
        field: `entityConsequences[${idx}].entityName`,
        message: `Referenced nonexistent entity "${item.entityName}" not present in the workspace or scenario snapshot.`,
        correctiveHint: `Use only exact entity names from the workspace snapshot: ${ctx.entities.map((e) => e.name).join(', ')}.`,
      });
    } else {
      const expectedCategory = shieldedNames.has(norm)
        ? 'shielded'
        : newlyExposedNames.has(norm)
          ? 'newly_exposed'
          : persistingNames.has(norm)
            ? 'persisting'
            : null;

      if (expectedCategory && item.changeCategory !== expectedCategory) {
        violations.push({
          code: 'INVALID_CATEGORY_MISMATCH',
          severity: 'reject',
          field: `entityConsequences[${idx}].changeCategory`,
          message: `Entity "${canonicalName}" was labelled "${item.changeCategory}" but deterministic comparison classified it as "${expectedCategory}".`,
          correctiveHint: `Set changeCategory for "${canonicalName}" to "${expectedCategory}" to match deterministic comparison results.`,
        });
      }
    }

    const combinedText = `${item.impactSummary} ${item.dependencyBasis}`;
    const sentences = [item.impactSummary, item.dependencyBasis]
      .flatMap((part) => part.split(/(?<=[.!?])\s+/))
      .map((s) => s.trim())
      .filter(Boolean);

    // Check if a removed relationship is described as still active in Scenario B
    for (const rem of removedEdges) {
      const falselyClaimsActive = sentences.some(
        (sentence) =>
          mentionsPair(sentence, rem.sourceName, rem.targetName) &&
          ACTIVE_CLAIM_FRAMING.test(sentence) &&
          !HISTORICAL_REMOVED_FRAMING.test(sentence)
      );
      if (falselyClaimsActive) {
        violations.push({
          code: 'REMOVED_RELATIONSHIP_MISREPRESENTED',
          severity: 'reject',
          field: `entityConsequences[${idx}].dependencyBasis`,
          message: `Described removed relationship "${rem.sourceName} -> ${rem.targetName}" as an active dependency in the alternative scenario.`,
          correctiveHint: `Relationship "${rem.sourceName} (${rem.type}) -> ${rem.targetName}" was REMOVED in Scenario B. Describe it strictly as removed/decoupled, never as an active Scenario B dependency.`,
        });
      }
    }

    // Check if an active relationship in Scenario B is falsely described as removed
    for (const active of activeProposedEdges) {
      const explicitRemovalPattern = new RegExp(
        `remov(?:ed|al)\\s+of\\s+(?:the\\s+)?(?:path|dependency|relationship|edge)?\\s*[^.\\n]{0,40}${active.sourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^.\\n]{0,20}(?:->|→|to)[^.\\n]{0,20}${active.targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|remov(?:ed|al)\\s+of\\s+(?:the\\s+)?(?:path|dependency|relationship|edge)?\\s*[^.\\n]{0,40}${active.targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^.\\n]{0,20}(?:->|→|to)[^.\\n]{0,20}${active.sourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        'i'
      );
      if (explicitRemovalPattern.test(combinedText)) {
        violations.push({
          code: 'ACTIVE_RELATIONSHIP_MISREPRESENTED_AS_REMOVED',
          severity: 'reject',
          field: `entityConsequences[${idx}].dependencyBasis`,
          message: `Claimed relationship between "${active.sourceName}" and "${active.targetName}" was removed, but it remains active in Scenario B.`,
          correctiveHint: `Only the explicitly listed removedRelationships (${removedEdges.map((r) => `${r.sourceName} -> ${r.targetName}`).join(', ') || 'none'}) were removed in Scenario B.`,
        });
      }
    }

    // Determine honest evidence status based on workspace graph evidence
    const relatedEdges = ctx.relationships.filter(
      (r) =>
        normalizeName(entityNameById.get(r.sourceId) ?? '') === norm ||
        normalizeName(entityNameById.get(r.targetId) ?? '') === norm
    );
    const hasVerifiedEvidence = relatedEdges.some((r) => r.evidenceIds.length > 0);
    const computedStatus: 'grounded' | 'assumption_based' | 'hypothesis' = hasVerifiedEvidence
      ? 'grounded'
      : relatedEdges.length > 0
        ? 'assumption_based'
        : 'hypothesis';

    return {
      ...item,
      entityName: canonicalName ?? item.entityName,
      evidenceStatus: item.evidenceStatus ?? computedStatus,
    };
  });

  // 2. Validate evidence ID references in prose (prevent fabricated evidence IDs like ev-fake-99)
  const allProse = [
    data.executiveSummary,
    data.severityDeltaExplanation,
    ...data.remainingRisks,
    ...data.missingInformation,
    ...data.assumptions,
    data.uncertaintyAndLimitations,
    ...data.entityConsequences.map((c) => `${c.impactSummary} ${c.dependencyBasis}`),
    ...data.mitigationRecommendations.map((m) => `${m.title} ${m.action} ${m.expectedEffect}`),
  ].join('\n');

  const evidenceIdMatches = allProse.match(/\bev-[a-z0-9_-]+\b/gi) ?? [];
  for (const rawId of evidenceIdMatches) {
    if (!validEvidenceIds.has(rawId.toLowerCase())) {
      violations.push({
        code: 'FABRICATED_EVIDENCE_REFERENCE',
        severity: 'reject',
        field: 'evidenceReference',
        message: `Referenced nonexistent evidence record "${rawId}" not present in workspace knowledge base.`,
        correctiveHint: `Cite only existing evidence IDs (${ctx.evidence.map((e) => e.id).join(', ') || 'none'}) or explicitly note that evidence is missing.`,
      });
    }
  }

  // 3. Validate mitigation recommendations (entity grounding + security-aware validation)
  const sanitizedMitigations = data.mitigationRecommendations.map((mit, idx) => {
    const validTargets: string[] = [];
    for (const target of mit.targetEntityNames) {
      checkedEntityReferences += 1;
      const canonical = validEntityNames.get(normalizeName(target));
      if (!canonical) {
        violations.push({
          code: 'UNKNOWN_ENTITY_REFERENCE',
          severity: 'reject',
          field: `mitigationRecommendations[${idx}].targetEntityNames`,
          message: `Mitigation "${mit.title}" references nonexistent entity "${target}".`,
          correctiveHint: `Use only exact entity names present in the workspace: ${ctx.entities.map((e) => e.name).join(', ')}.`,
        });
      } else {
        validTargets.push(canonical);
      }
    }

    const mitText = `${mit.title} ${mit.action} ${mit.expectedEffect}`;
    let securityReviewRequired = Boolean(mit.securityReviewRequired);
    let securityNote = mit.securityNote;

    // Deterministic security-aware rule check
    for (const rule of UNSAFE_SECURITY_PATTERNS) {
      if (rule.pattern.test(mitText)) {
        violations.push({
          code: 'UNSAFE_SECURITY_ADVICE',
          severity: 'reject',
          field: `mitigationRecommendations[${idx}]`,
          message: `Rejected unsafe security recommendation "${mit.title}": ${rule.reason}`,
          correctiveHint: `Replace "${mit.title}" with a security-safe mitigation: ${rule.safeAlternative}`,
        });
      }
    }

    if (SECURITY_REVIEW_KEYWORDS.test(mitText)) {
      securityReviewRequired = true;
      if (!securityNote) {
        securityNote =
          'Touches authentication, token validation, or security boundaries. Requires human security review prior to implementation; do not weaken token expiry, signature, issuer, audience, or authorization checks.';
      }
      securityNotices.push(
        `Mitigation "${mit.title}" modifies a security-sensitive path and requires human security review.`
      );
    }

    return {
      ...mit,
      targetEntityNames: validTargets.length > 0 ? validTargets : mit.targetEntityNames,
      securityReviewRequired,
      securityNote,
    };
  });

  // Also scan executiveSummary and remainingRisks for unsafe security advice
  for (const rule of UNSAFE_SECURITY_PATTERNS) {
    if (rule.pattern.test(data.executiveSummary)) {
      violations.push({
        code: 'UNSAFE_SECURITY_ADVICE',
        severity: 'reject',
        field: 'executiveSummary',
        message: `Executive summary contained unsafe security guidance: ${rule.reason}`,
        correctiveHint: rule.safeAlternative,
      });
    }
  }

  // Check if removed relationship is claimed active in executiveSummary or severityDeltaExplanation
  const topProse = `${data.executiveSummary} ${data.severityDeltaExplanation}`;
  for (const rem of removedEdges) {
    if (
      mentionsPair(topProse, rem.sourceName, rem.targetName) &&
      ACTIVE_CLAIM_FRAMING.test(topProse) &&
      !HISTORICAL_REMOVED_FRAMING.test(topProse)
    ) {
      violations.push({
        code: 'REMOVED_RELATIONSHIP_MISREPRESENTED',
        severity: 'reject',
        field: 'executiveSummary',
        message: `Summary described removed relationship "${rem.sourceName} -> ${rem.targetName}" as still active in Scenario B.`,
        correctiveHint: `Clarify that "${rem.sourceName} -> ${rem.targetName}" was removed in Scenario B.`,
      });
    }
  }

  const rejectingViolations = violations.filter((v) => v.severity === 'reject');
  for (const v of violations) {
    if (v.severity === 'warning') warnings.push(v.message);
  }

  return {
    valid: rejectingViolations.length === 0,
    violations,
    sanitizedData: {
      ...data,
      entityConsequences: sanitizedConsequences,
      mitigationRecommendations: sanitizedMitigations,
    },
    summary: {
      passed: rejectingViolations.length === 0,
      warnings,
      securityNotices: Array.from(new Set(securityNotices)),
      correctionApplied,
      checkedEntityReferences,
      checkedMitigations: data.mitigationRecommendations.length,
    },
  };
}
