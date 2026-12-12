import React, { useEffect, useMemo, useState } from 'react';
import { Command, CornerDownLeft, Search, X } from 'lucide-react';
import type { EntityNode, NavDestination } from '../../types/domino';

export interface CommandAction {
  id: string;
  label: string;
  section: string;
  hint?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (dest: NavDestination) => void;
  entities: EntityNode[];
  onInspectEntity: (entityId: string) => void;
  extraActions?: CommandAction[];
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onNavigate,
  entities,
  onInspectEntity,
  extraActions = [],
}) => {
  const [queryText, setQueryText] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQueryText('');
      setActiveIndex(0);
    }
  }, [open]);

  const actions = useMemo<CommandAction[]>(() => {
    const navItems: CommandAction[] = [
      { id: 'nav-overview', label: 'Go to Overview', section: 'Navigation', onSelect: () => onNavigate('overview') },
      { id: 'nav-workspaces', label: 'Go to Workspaces', section: 'Navigation', onSelect: () => onNavigate('workspaces') },
      { id: 'nav-repositories', label: 'Open Repository Intelligence', section: 'Navigation', onSelect: () => onNavigate('repositories') },
      { id: 'nav-graph', label: 'Open Consequence Graph Studio', section: 'Navigation', onSelect: () => onNavigate('graph') },
      { id: 'nav-sim', label: 'Open Simulation Laboratory', section: 'Navigation', onSelect: () => onNavigate('simulation') },
      { id: 'nav-kb', label: 'Open Knowledge Base', section: 'Navigation', onSelect: () => onNavigate('knowledge') },
      { id: 'nav-intel', label: 'Open Intelligence Centre', section: 'Navigation', onSelect: () => onNavigate('intelligence') },
      { id: 'nav-history', label: 'Open Analysis History', section: 'Navigation', onSelect: () => onNavigate('history') },
      { id: 'nav-diag', label: 'Open System Diagnostics', section: 'Navigation', onSelect: () => onNavigate('diagnostics') },
      { id: 'nav-settings', label: 'Open Settings', section: 'Navigation', onSelect: () => onNavigate('settings') },
    ];

    const entityItems: CommandAction[] = entities.slice(0, 30).map((entity) => ({
      id: `ent-${entity.id}`,
      label: `Inspect ${entity.name}`,
      section: 'Workspace Entities',
      hint: entity.criticality,
      onSelect: () => onInspectEntity(entity.id),
    }));

    return [...extraActions, ...navItems, ...entityItems];
  }, [entities, extraActions, onInspectEntity, onNavigate]);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return actions.slice(0, 14);
    return actions
      .filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          a.section.toLowerCase().includes(q) ||
          (a.hint && a.hint.toLowerCase().includes(q))
      )
      .slice(0, 14);
  }, [actions, queryText]);

  useEffect(() => {
    setActiveIndex(0);
  }, [queryText]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex].onSelect();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-slate-950/45 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="glass-panel-strong w-full max-w-xl rounded-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200/70 dark:border-slate-700/60">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Jump to view, inspect entity, or run command..."
            aria-label="Search commands and entities"
            className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="domino-scroll max-h-80 overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No matching commands or entities found.
            </p>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.onSelect();
                  onClose();
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`w-full px-4 py-2.5 flex items-center justify-between text-left transition-colors ${
                  idx === activeIndex
                    ? 'bg-[#5b52d6]/12 dark:bg-[#9b93ff]/15 text-slate-950 dark:text-white'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-900/5 dark:hover:bg-white/5'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate">{item.label}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{item.section}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs text-slate-400">
                  {item.hint && <span className="capitalize">{item.hint}</span>}
                  {idx === activeIndex && <CornerDownLeft className="w-3.5 h-3.5" />}
                </div>
              </button>
            ))
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Command className="w-3.5 h-3.5" />
            Navigate with Up/Down, Enter to execute, Esc to close
          </span>
          <span className="font-mono">Ctrl/Cmd + K</span>
        </div>
      </div>
    </div>
  );
};
