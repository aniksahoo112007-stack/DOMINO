import { z } from 'zod';
import type { AiWorkflowPurpose, SafeSchemaDiagnosticMetadata } from '../../types/domino';
import {
  CriticalitySchema,
  EntityTypeSchema,
  ExplainResponseSchema,
  ExtractResponseSchema,
  MitigateResponseSchema,
  RelationshipTypeSchema,
  SimulationInterpretationSchema,
  TranslateDecisionResponseSchema,
} from './types';

export interface JsonSchemaObject {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  enum?: string[];
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, JsonSchemaObject>;
  items?: JsonSchemaObject;
}

export const StructuredProbeSchema = z.object({
  ok: z.boolean(),
  probeEcho: z.string().min(1).max(64).optional(),
});

export const ArchitectureExtractionSchema = z.object({
  summary: z.string().min(10).max(1600),
  repositoryDomain: z.string().min(2).max(120),
  components: z
    .array(
      z.object({
        name: z.string().min(2).max(120),
        type: EntityTypeSchema,
        criticality: CriticalitySchema,
        sourcePath: z.string().max(240).optional(),
        description: z.string().min(4).max(400),
      })
    )
    .max(30),
  dependencies: z
    .array(
      z.object({
        sourceName: z.string().min(2).max(120),
        targetName: z.string().min(2).max(120),
        type: RelationshipTypeSchema,
        criticality: CriticalitySchema,
        evidenceHint: z.string().min(3).max(240),
      })
    )
    .max(50),
  unverifiedAssumptions: z.array(z.string().min(4).max(300)).max(12),
});

export interface PurposeExecutionBudget {
  defaultTimeoutMs: number;
  providerTimeoutsMs: Partial<Record<string, number>>;
  workflowBudgetMs: number;
  minViableBudgetMs: number;
  maxOutputTokens: number;
  geminiThinkingLevel: 'LOW' | 'MEDIUM';
  allowSchemaCorrectionRetry: boolean;
}

export interface PurposeContract<T = unknown> {
  purpose: AiWorkflowPurpose;
  schemaName: string;
  responseMode: 'text' | 'json';
  schema?: z.ZodType<T>;
  jsonSchema?: JsonSchemaObject;
  requiredTopLevelFields: string[];
  compactSchemaHint: string;
  budget: PurposeExecutionBudget;
}

const ENTITY_TYPE_ENUM = [
  'service',
  'database',
  'application',
  'api',
  'person_role',
  'department',
  'resource',
  'business_process',
  'infrastructure',
  'external_provider',
  'policy',
  'custom',
];

const RELATIONSHIP_TYPE_ENUM = [
  'depends_on',
  'provides_service_to',
  'authenticates_through',
  'communicates_with',
  'supplies_data_to',
  'consumes_resources_from',
  'governs',
  'blocks',
  'triggers',
  'custom',
];

const CRITICALITY_ENUM = ['low', 'medium', 'high', 'critical'];

export const STRUCTURED_PROBE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', description: 'Must be true if structured JSON output succeeded.' },
  },
};

export const SIMULATION_INTERPRETATION_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'executiveSummary',
    'severityDeltaExplanation',
    'entityConsequences',
    'remainingRisks',
    'mitigationRecommendations',
    'missingInformation',
    'assumptions',
    'uncertaintyAndLimitations',
  ],
  properties: {
    executiveSummary: {
      type: 'string',
      description: 'Concise 2-3 sentence executive takeaway comparing Scenario A and Scenario B.',
    },
    severityDeltaExplanation: {
      type: 'string',
      description: 'Why the structural heuristic severity score changed and that it is NOT statistical probability.',
    },
    entityConsequences: {
      type: 'array',
      description: 'Per-entity impact delta list (max 8 items).',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['entityName', 'changeCategory', 'impactSummary', 'dependencyBasis'],
        properties: {
          entityName: { type: 'string', description: 'Exact entity name from validEntityNames.' },
          changeCategory: { type: 'string', enum: ['shielded', 'newly_exposed', 'persisting'] },
          impactSummary: { type: 'string' },
          dependencyBasis: { type: 'string' },
        },
      },
    },
    remainingRisks: {
      type: 'array',
      description: 'Concise remaining operational risks (max 6 items; [] only if genuinely none).',
      items: { type: 'string' },
    },
    mitigationRecommendations: {
      type: 'array',
      description: 'Concrete security-safe mitigations (max 5 items).',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'action', 'targetEntityNames', 'expectedEffect'],
        properties: {
          title: { type: 'string' },
          action: { type: 'string' },
          targetEntityNames: { type: 'array', items: { type: 'string' } },
          expectedEffect: { type: 'string' },
        },
      },
    },
    missingInformation: {
      type: 'array',
      description:
        'Additional unmodeled evidence gaps not already resolved by the graph (max 6 items; return [] ONLY if no additional gaps exist beyond authoritative graph gaps).',
      items: { type: 'string' },
    },
    assumptions: {
      type: 'array',
      description:
        'Key analytical assumptions relied upon in this interpretation (max 6 items; return [] ONLY if no additional assumptions apply).',
      items: { type: 'string' },
    },
    uncertaintyAndLimitations: {
      type: 'string',
      description: 'Explicit disclosure of structural heuristic limits and unmodeled runtime factors.',
    },
  },
};

export const EXPLAIN_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'plausibleConsequences', 'missingAssumptions'],
  properties: {
    summary: { type: 'string' },
    plausibleConsequences: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'detail', 'uncertaintyNote', 'affectedEntityNames'],
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          uncertaintyNote: { type: 'string' },
          affectedEntityNames: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    missingAssumptions: { type: 'array', items: { type: 'string' } },
  },
};

export const EXTRACT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'proposedEntities', 'proposedRelationships'],
  properties: {
    summary: { type: 'string' },
    proposedEntities: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'type', 'criticality', 'description'],
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ENTITY_TYPE_ENUM },
          criticality: { type: 'string', enum: CRITICALITY_ENUM },
          description: { type: 'string' },
        },
      },
    },
    proposedRelationships: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceName', 'targetName', 'type', 'criticality', 'rationale'],
        properties: {
          sourceName: { type: 'string' },
          targetName: { type: 'string' },
          type: { type: 'string', enum: RELATIONSHIP_TYPE_ENUM },
          criticality: { type: 'string', enum: CRITICALITY_ENUM },
          rationale: { type: 'string' },
        },
      },
    },
  },
};

export const MITIGATE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'mitigations'],
  properties: {
    summary: { type: 'string' },
    mitigations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'description', 'targetEntityNames', 'estimatedRiskReduction', 'rationale'],
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          targetEntityNames: { type: 'array', items: { type: 'string' } },
          estimatedRiskReduction: { type: 'string', enum: ['low', 'moderate', 'high'] },
          rationale: { type: 'string' },
        },
      },
    },
  },
};

export const TRANSLATE_DECISION_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'proposedOperations'],
  properties: {
    summary: { type: 'string' },
    proposedOperations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'label', 'rationale'],
        properties: {
          type: {
            type: 'string',
            enum: [
              'remove_dependency',
              'disable_service',
              'replace_provider',
              'change_resource_availability',
              'modify_constraint',
              'introduce_component',
              'change_relationship_criticality',
            ],
          },
          label: { type: 'string' },
          targetEntityName: { type: 'string' },
          replacementName: { type: 'string' },
          rationale: { type: 'string' },
        },
      },
    },
  },
};

export const ARCHITECTURE_EXTRACTION_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'repositoryDomain', 'components', 'dependencies', 'unverifiedAssumptions'],
  properties: {
    summary: { type: 'string' },
    repositoryDomain: { type: 'string' },
    components: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'type', 'criticality', 'description'],
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ENTITY_TYPE_ENUM },
          criticality: { type: 'string', enum: CRITICALITY_ENUM },
          sourcePath: { type: 'string' },
          description: { type: 'string' },
        },
      },
    },
    dependencies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceName', 'targetName', 'type', 'criticality', 'evidenceHint'],
        properties: {
          sourceName: { type: 'string' },
          targetName: { type: 'string' },
          type: { type: 'string', enum: RELATIONSHIP_TYPE_ENUM },
          criticality: { type: 'string', enum: CRITICALITY_ENUM },
          evidenceHint: { type: 'string' },
        },
      },
    },
    unverifiedAssumptions: { type: 'array', items: { type: 'string' } },
  },
};

export const PURPOSE_CONTRACTS: Record<AiWorkflowPurpose, PurposeContract> = {
  basic_connectivity: {
    purpose: 'basic_connectivity',
    schemaName: 'basic_connectivity_probe',
    responseMode: 'text',
    requiredTopLevelFields: [],
    compactSchemaHint: 'Plain text acknowledgement ("OK").',
    budget: {
      defaultTimeoutMs: 7_500,
      providerTimeoutsMs: {
        groq: 7_000,
        openrouter: 10_000,
        cloudflare: 8_000,
        gemini: 12_000,
      },
      workflowBudgetMs: 14_000,
      minViableBudgetMs: 2_500,
      maxOutputTokens: 256,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: false,
    },
  },
  structured_json_probe: {
    purpose: 'structured_json_probe',
    schemaName: 'structured_json_probe',
    responseMode: 'json',
    schema: StructuredProbeSchema,
    jsonSchema: STRUCTURED_PROBE_JSON_SCHEMA,
    requiredTopLevelFields: ['ok'],
    compactSchemaHint: '{"ok": true}',
    budget: {
      defaultTimeoutMs: 9_000,
      providerTimeoutsMs: {
        groq: 8_000,
        openrouter: 11_000,
        cloudflare: 9_000,
        gemini: 13_000,
      },
      workflowBudgetMs: 16_000,
      minViableBudgetMs: 3_000,
      maxOutputTokens: 256,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: false,
    },
  },
  interpret_simulation: {
    purpose: 'interpret_simulation',
    schemaName: 'domino_simulation_interpretation',
    responseMode: 'json',
    schema: SimulationInterpretationSchema,
    jsonSchema: SIMULATION_INTERPRETATION_JSON_SCHEMA,
    requiredTopLevelFields: SIMULATION_INTERPRETATION_JSON_SCHEMA.required ?? [],
    compactSchemaHint: JSON.stringify({
      executiveSummary: 'string (2-3 sentences)',
      severityDeltaExplanation: 'string (structural heuristic delta explanation)',
      entityConsequences: [
        {
          entityName: 'string (exact match from validEntityNames)',
          changeCategory: 'shielded | newly_exposed | persisting',
          impactSummary: 'string (1-2 sentences)',
          dependencyBasis: 'string (verified edge/path basis)',
        },
      ],
      remainingRisks: ['string (concise, max 6)'],
      mitigationRecommendations: [
        {
          title: 'string',
          action: 'string (security-safe)',
          targetEntityNames: ['string'],
          expectedEffect: 'string',
        },
      ],
      missingInformation: ['string (required array; [] only if no additional gaps beyond graph gaps)'],
      assumptions: ['string (required array; [] only if no additional assumptions apply)'],
      uncertaintyAndLimitations: 'string (concise disclosure of heuristic limits)',
    }),
    budget: {
      defaultTimeoutMs: 14_000,
      providerTimeoutsMs: {
        groq: 12_000,
        openrouter: 16_000,
        cloudflare: 16_000,
        gemini: 15_000,
      },
      workflowBudgetMs: 42_000,
      minViableBudgetMs: 5_000,
      maxOutputTokens: 2200,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
  explain: {
    purpose: 'explain',
    schemaName: 'domino_consequence_explanation',
    responseMode: 'json',
    schema: ExplainResponseSchema,
    jsonSchema: EXPLAIN_JSON_SCHEMA,
    requiredTopLevelFields: EXPLAIN_JSON_SCHEMA.required ?? [],
    compactSchemaHint:
      '{"summary": string, "plausibleConsequences": [{"title": string, "detail": string, "uncertaintyNote": string, "affectedEntityNames": string[]}], "missingAssumptions": string[]}',
    budget: {
      defaultTimeoutMs: 13_000,
      providerTimeoutsMs: {
        groq: 11_000,
        openrouter: 15_000,
        cloudflare: 15_000,
        gemini: 14_000,
      },
      workflowBudgetMs: 36_000,
      minViableBudgetMs: 4_500,
      maxOutputTokens: 1200,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
  extract: {
    purpose: 'extract',
    schemaName: 'domino_graph_extraction',
    responseMode: 'json',
    schema: ExtractResponseSchema,
    jsonSchema: EXTRACT_JSON_SCHEMA,
    requiredTopLevelFields: EXTRACT_JSON_SCHEMA.required ?? [],
    compactSchemaHint:
      '{"summary": string, "proposedEntities": [{"name": string, "type": "service|database|application|api|person_role|department|resource|business_process|infrastructure|external_provider|policy|custom", "criticality": "low|medium|high|critical", "description": string}], "proposedRelationships": [{"sourceName": string, "targetName": string, "type": "depends_on|provides_service_to|authenticates_through|communicates_with|supplies_data_to|consumes_resources_from|governs|blocks|triggers|custom", "criticality": "low|medium|high|critical", "rationale": string}]}',
    budget: {
      defaultTimeoutMs: 14_000,
      providerTimeoutsMs: {
        groq: 12_000,
        openrouter: 16_000,
        cloudflare: 16_000,
        gemini: 15_000,
      },
      workflowBudgetMs: 38_000,
      minViableBudgetMs: 4_500,
      maxOutputTokens: 1500,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
  mitigate: {
    purpose: 'mitigate',
    schemaName: 'domino_mitigation_proposals',
    responseMode: 'json',
    schema: MitigateResponseSchema,
    jsonSchema: MITIGATE_JSON_SCHEMA,
    requiredTopLevelFields: MITIGATE_JSON_SCHEMA.required ?? [],
    compactSchemaHint:
      '{"summary": string, "mitigations": [{"title": string, "description": string, "targetEntityNames": string[], "estimatedRiskReduction": "low|moderate|high", "rationale": string}]}',
    budget: {
      defaultTimeoutMs: 13_000,
      providerTimeoutsMs: {
        groq: 11_000,
        openrouter: 15_000,
        cloudflare: 15_000,
        gemini: 14_000,
      },
      workflowBudgetMs: 36_000,
      minViableBudgetMs: 4_500,
      maxOutputTokens: 1200,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
  translate_decision: {
    purpose: 'translate_decision',
    schemaName: 'domino_decision_translation',
    responseMode: 'json',
    schema: TranslateDecisionResponseSchema,
    jsonSchema: TRANSLATE_DECISION_JSON_SCHEMA,
    requiredTopLevelFields: TRANSLATE_DECISION_JSON_SCHEMA.required ?? [],
    compactSchemaHint:
      '{"summary": string, "proposedOperations": [{"type": "remove_dependency|disable_service|replace_provider|change_resource_availability|modify_constraint|introduce_component|change_relationship_criticality", "label": string, "targetEntityName": string?, "replacementName": string?, "rationale": string}]}',
    budget: {
      defaultTimeoutMs: 12_000,
      providerTimeoutsMs: {
        groq: 10_000,
        openrouter: 14_000,
        cloudflare: 14_000,
        gemini: 13_000,
      },
      workflowBudgetMs: 34_000,
      minViableBudgetMs: 4_000,
      maxOutputTokens: 1000,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
  architecture_extraction: {
    purpose: 'architecture_extraction',
    schemaName: 'domino_repository_architecture_extraction',
    responseMode: 'json',
    schema: ArchitectureExtractionSchema,
    jsonSchema: ARCHITECTURE_EXTRACTION_JSON_SCHEMA,
    requiredTopLevelFields: ARCHITECTURE_EXTRACTION_JSON_SCHEMA.required ?? [],
    compactSchemaHint:
      '{"summary": string, "repositoryDomain": string, "components": [{"name": string, "type": string, "criticality": string, "sourcePath": string?, "description": string}], "dependencies": [{"sourceName": string, "targetName": string, "type": string, "criticality": string, "evidenceHint": string}], "unverifiedAssumptions": string[]}',
    budget: {
      defaultTimeoutMs: 16_000,
      providerTimeoutsMs: {
        groq: 14_000,
        openrouter: 18_000,
        cloudflare: 18_000,
        gemini: 16_000,
      },
      workflowBudgetMs: 44_000,
      minViableBudgetMs: 5_000,
      maxOutputTokens: 1800,
      geminiThinkingLevel: 'LOW',
      allowSchemaCorrectionRetry: true,
    },
  },
};

export function getPurposeContract(purpose: AiWorkflowPurpose): PurposeContract {
  return PURPOSE_CONTRACTS[purpose];
}

export function getProviderTimeoutForPurpose(
  purpose: AiWorkflowPurpose,
  providerId: string,
  overridePerProviderTimeoutMs?: number
): number {
  if (overridePerProviderTimeoutMs !== undefined) {
    return overridePerProviderTimeoutMs;
  }
  const budget = PURPOSE_CONTRACTS[purpose].budget;
  return budget.providerTimeoutsMs[providerId] ?? budget.defaultTimeoutMs;
}

export function isTruncatedFinishReason(finishReason?: string | null): boolean {
  if (!finishReason) return false;
  const norm = finishReason.trim().toLowerCase();
  return norm === 'length' || norm === 'max_tokens' || norm === 'max_output_tokens';
}

/**
 * Extracts strictly safe structural metadata from a schema validation failure.
 * Never includes user prompts, secrets, or raw field values.
 */
export function buildSafeSchemaDiagnostics(params: {
  expectedFields: string[];
  parsedJson: unknown;
  zodError: z.ZodError;
  finishReason?: string;
}): {
  metadata: SafeSchemaDiagnosticMetadata;
  summaryMessage: string;
  validationPath: string;
  correctiveInstruction: string;
  recoverable: boolean;
} {
  const returnedFields =
    params.parsedJson && typeof params.parsedJson === 'object' && !Array.isArray(params.parsedJson)
      ? Object.keys(params.parsedJson as Record<string, unknown>).slice(0, 32)
      : [];

  const returnedSet = new Set(returnedFields);
  const missingFields = params.expectedFields.filter((f) => !returnedSet.has(f));
  const truncated = isTruncatedFinishReason(params.finishReason);

  const issues = params.zodError.issues.slice(0, 5);
  const firstIssue = issues[0];
  const validationPath = firstIssue?.path?.length ? firstIssue.path.join('.') : '(root)';
  const firstReason = firstIssue?.message ?? 'invalid schema shape';

  const issueLines = issues.map((iss) => {
    const p = iss.path.length ? iss.path.join('.') : '(root)';
    return `- Field "${p}": ${iss.message}`;
  });

  const missingNote =
    missingFields.length > 0 ? ` Missing required top-level key(s): ${missingFields.join(', ')}.` : '';

  const summaryMessage = truncated
    ? `Output truncated (${params.finishReason}) before completing required schema fields (${validationPath}: ${firstReason}).`
    : `Structured output failed schema validation (${validationPath}: ${firstReason}).${missingNote}`;

  const correctiveInstruction = [
    `Your previous JSON response failed strict schema validation.`,
    missingFields.length > 0
      ? `Required top-level field(s) omitted: ${missingFields.join(', ')}. You MUST include EVERY required top-level key (${params.expectedFields.join(', ')}).`
      : `Required top-level keys: ${params.expectedFields.join(', ')}.`,
    'Validation errors:',
    ...issueLines,
    truncated
      ? 'Your previous output hit the token limit and was truncated. Keep every string concise (1-2 sentences) and arrays to at most 5 items so the complete JSON object finishes well within the token budget.'
      : 'Return a single complete, concise JSON object satisfying every required key and type. Use [] for optional-content arrays ONLY when genuinely no additional items apply.',
  ].join('\n');

  const recoverable =
    !truncated || missingFields.length > 0 || issues.length > 0;

  return {
    metadata: {
      expectedFields: params.expectedFields,
      returnedFields,
      missingFields,
      validationPath,
      finishReason: params.finishReason,
      truncated,
    },
    summaryMessage,
    validationPath,
    correctiveInstruction,
    recoverable,
  };
}
