import React from 'react';

interface DominoLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
  compact?: boolean;
}

export function DominoLogo({ size = 'md', showTagline = false, compact = false }: DominoLogoProps) {
  const boxClass =
    size === 'sm' ? 'h-8 w-8 rounded-lg' : size === 'lg' ? 'h-11 w-11 rounded-2xl' : 'h-9 w-9 rounded-xl';
  const titleClass =
    size === 'sm' ? 'text-sm' : size === 'lg' ? 'text-xl' : 'text-[15px]';

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <div
        className={`${boxClass} relative flex shrink-0 items-center justify-center bg-gradient-to-br from-[#544bd4] via-[#4656d6] to-[#0b8398] text-white shadow-sm ring-1 ring-white/25`}
        aria-hidden="true"
      >
        <svg viewBox="0 0 36 36" className="h-[72%] w-[72%]" fill="none">
          <rect x="6" y="7" width="9" height="22" rx="2.6" fill="white" fillOpacity="0.96" />
          <circle cx="10.5" cy="13" r="1.7" fill="#544bd4" />
          <circle cx="10.5" cy="23" r="1.7" fill="#544bd4" />
          <rect
            x="20"
            y="9"
            width="9"
            height="20"
            rx="2.6"
            fill="white"
            fillOpacity="0.72"
            transform="rotate(14 24.5 19)"
          />
          <circle cx="24.5" cy="15.5" r="1.5" fill="#0b8398" />
        </svg>
      </div>
      {!compact && (
        <div className="min-w-0 leading-tight">
          <div className={`font-display font-bold tracking-[0.06em] text-[var(--domino-text)] ${titleClass}`}>
            DOMINO
          </div>
          {showTagline && (
            <div className="truncate text-[11px] font-medium text-[var(--domino-text-subtle)]">
              Consequence Intelligence
            </div>
          )}
        </div>
      )}
    </div>
  );
}
