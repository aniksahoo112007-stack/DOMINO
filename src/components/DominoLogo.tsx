import React from 'react';

interface DominoLogoProps {
  size?: number;
  className?: string;
}

/**
 * Original DOMINO geometric brand mark representing three cascading,
 * interconnected domino tiles propagating impact across a system.
 */
export const DominoLogo: React.FC<DominoLogoProps> = ({ size = 28, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="dominoTileA" x1="4" y1="4" x2="16" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8B82FF" />
          <stop offset="100%" stopColor="#5B52D6" />
        </linearGradient>
        <linearGradient id="dominoTileB" x1="12" y1="6" x2="26" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#65D1E4" />
          <stop offset="100%" stopColor="#0E8FA3" />
        </linearGradient>
      </defs>
      {/* Tile 1: Upright origin tile */}
      <rect
        x="4"
        y="6"
        width="9"
        height="24"
        rx="2.5"
        fill="url(#dominoTileA)"
        fillOpacity="0.92"
      />
      <circle cx="8.5" cy="12" r="1.4" fill="#FFFFFF" />
      <circle cx="8.5" cy="24" r="1.4" fill="#FFFFFF" fillOpacity="0.85" />
      <line x1="6" y1="18" x2="11" y2="18" stroke="#FFFFFF" strokeOpacity="0.45" strokeWidth="1" />

      {/* Tile 2: Tilting propagation tile */}
      <g transform="rotate(14 19 18)">
        <rect
          x="14.5"
          y="6.5"
          width="8.5"
          height="23"
          rx="2.4"
          fill="url(#dominoTileB)"
          fillOpacity="0.9"
        />
        <circle cx="18.75" cy="12.5" r="1.3" fill="#FFFFFF" />
        <line x1="16.5" y1="18" x2="21" y2="18" stroke="#FFFFFF" strokeOpacity="0.45" strokeWidth="1" />
      </g>

      {/* Tile 3: Downstream consequence node */}
      <g transform="rotate(28 28 21)">
        <rect
          x="24.5"
          y="9.5"
          width="7.5"
          height="21"
          rx="2.2"
          stroke="currentColor"
          strokeWidth="1.7"
          fill="currentColor"
          fillOpacity="0.12"
        />
        <circle cx="28.25" cy="15" r="1.2" fill="currentColor" />
      </g>
    </svg>
  );
};
