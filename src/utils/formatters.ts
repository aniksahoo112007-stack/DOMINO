import type {
  CriticalityLevel,
  EntityType,
  InformationOrigin,
  RelationshipType,
  WorkspaceDomain,
} from '../types/domino';

export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  service: 'Service',
  database: 'Database',
  application: 'Application',
  api: 'API',
  person_role: 'Person / Role',
  department: 'Department',
  resource: 'Resource',
  business_process: 'Business Process',
  infrastructure: 'Infrastructure',
  external_provider: 'External Provider',
  policy: 'Policy',
  custom: 'Custom Entity',
};

export const RELATIONSHIP_TYPE_LABELS: Record<RelationshipType, string> = {
  depends_on: 'Depends on',
  provides_service_to: 'Provides service to',
  authenticates_through: 'Authenticates through',
  communicates_with: 'Communicates with',
  supplies_data_to: 'Supplies data to',
  consumes_resources_from: 'Consumes resources from',
  governs: 'Governs',
  blocks: 'Blocks',
  triggers: 'Triggers',
  custom: 'Custom relationship',
};

export const ORIGIN_LABELS: Record<InformationOrigin, string> = {
  user_fact: 'User Fact',
  imported_evidence: 'Imported Evidence',
  deterministic_graph: 'Deterministic Graph',
  ai_inference: 'AI Inference',
  user_assumption: 'User Assumption',
  unknown: 'Unverified / Unknown',
};

export const DOMAIN_LABELS: Record<WorkspaceDomain, string> = {
  software_infrastructure: 'Software & Infrastructure',
  business_operations: 'Business Operations',
  supply_chain: 'Supply Chain',
  education: 'Educational Institution',
  project_management: 'Project Management',
  general_organization: 'Organisational Decision-Making',
};

export function criticalityTextClass(level: CriticalityLevel): string {
  switch (level) {
    case 'critical':
      return 'text-rose-600 dark:text-rose-400';
    case 'high':
      return 'text-amber-600 dark:text-amber-400';
    case 'medium':
      return 'text-cyan-700 dark:text-cyan-400';
    case 'low':
      return 'text-slate-600 dark:text-slate-400';
  }
}

export function originTextClass(origin: InformationOrigin): string {
  switch (origin) {
    case 'user_fact':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'imported_evidence':
      return 'text-cyan-700 dark:text-cyan-400';
    case 'deterministic_graph':
      return 'text-indigo-700 dark:text-indigo-300';
    case 'ai_inference':
      return 'text-violet-700 dark:text-violet-300';
    case 'user_assumption':
      return 'text-amber-700 dark:text-amber-400';
    case 'unknown':
      return 'text-rose-700 dark:text-rose-400';
  }
}

export function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function makeClientId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}
