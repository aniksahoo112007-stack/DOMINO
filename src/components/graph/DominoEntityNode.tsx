import React, { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { AffectedEntityResult, EntityNode } from '../../types/domino';
import { ENTITY_TYPE_LABELS, criticalityTextClass } from '../../utils/formatters';

export interface DominoFlowNodeData extends Record<string, unknown> {
  entity: EntityNode;
  impact?: AffectedEntityResult;
  dimmed?: boolean;
}

export const DominoEntityNode = memo(({ data, selected }: NodeProps) => {
  const nodeData = data as DominoFlowNodeData;
  const { entity, impact, dimmed } = nodeData;

  const impactRing =
    impact?.impactKind === 'changed'
      ? 'ring-2 ring-rose-500 border-rose-500/70'
      : impact?.impactKind === 'direct'
        ? 'ring-2 ring-amber-500 border-amber-500/70'
        : impact?.impactKind === 'indirect'
          ? 'ring-2 ring-cyan-500 border-cyan-500/70'
          : selected
            ? 'ring-2 ring-[#5b52d6] dark:ring-[#9b93ff] border-[#5b52d6]/60'
            : 'border-slate-300/70 dark:border-slate-700/70';

  const statusTone =
    entity.status === 'disabled'
      ? 'text-rose-600 dark:text-rose-400'
      : entity.status === 'degraded'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-500 dark:text-slate-400';

  return (
    <div
      className={`glass-panel-strong rounded-xl w-[224px] px-3.5 py-3 transition-[border-color,box-shadow,opacity] duration-150 select-none ${impactRing} ${
        dimmed ? 'opacity-35' : 'opacity-100'
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2.5 !h-2.5 !bg-[#5b52d6] dark:!bg-[#9b93ff] !border-2 !border-white dark:!border-slate-900"
      />

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-slate-500 dark:text-slate-400 truncate">
          {entity.type === 'custom' && entity.customTypeLabel
            ? entity.customTypeLabel
            : ENTITY_TYPE_LABELS[entity.type]}
        </span>
        <span className={`font-semibold capitalize shrink-0 ${criticalityTextClass(entity.criticality)}`}>
          {entity.criticality}
        </span>
      </div>

      <div
        title={entity.name}
        className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50 leading-snug truncate"
      >
        {entity.name}
      </div>

      <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-slate-500 dark:text-slate-400 truncate">
          {entity.owner || 'Unassigned'}
        </span>
        {entity.status !== 'active' && (
          <span className={`capitalize shrink-0 font-medium ${statusTone}`}>{entity.status}</span>
        )}
      </div>

      {impact && (
        <div className="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between text-[11px] tabular-metric">
          <span
            className={
              impact.impactKind === 'changed'
                ? 'font-semibold text-rose-600 dark:text-rose-400'
                : impact.impactKind === 'direct'
                  ? 'font-semibold text-amber-600 dark:text-amber-400'
                  : 'font-semibold text-cyan-700 dark:text-cyan-400'
            }
          >
            {impact.impactKind === 'changed'
              ? 'Changed Origin'
              : impact.impactKind === 'direct'
                ? 'Direct · Hop 1'
                : `Indirect · Hop ${impact.minDepth}`}
          </span>
          <span className="font-mono text-slate-700 dark:text-slate-200">
            Sev {impact.severityScore}
          </span>
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="!w-2.5 !h-2.5 !bg-[#0e8fa3] dark:!bg-[#56c2d6] !border-2 !border-white dark:!border-slate-900"
      />
    </div>
  );
});

DominoEntityNode.displayName = 'DominoEntityNode';
