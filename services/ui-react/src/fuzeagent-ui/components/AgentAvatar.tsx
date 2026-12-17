import React, { useMemo } from 'react';
import { buildAgentAvatarSvg } from '../studioTypes';
import type { StudioAgent } from '../studioTypes';
import '../studio.css';

export type AgentAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface AgentAvatarProps {
  name: string;
  paletteIndex?: number;
  idSeed?: string;
  size?: AgentAvatarSize;
  status?: StudioAgent['status'];
  customSvg?: string;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
}

const SIZE_MAP: Record<AgentAvatarSize, number> = {
  xs: 24,
  sm: 32,
  md: 44,
  lg: 56,
  xl: 72,
};

const DOT_SIZE_MAP: Record<AgentAvatarSize, number> = {
  xs: 7,
  sm: 8,
  md: 10,
  lg: 12,
  xl: 14,
};

const STATUS_DOT_CLASS: Record<StudioAgent['status'], string> = {
  active: 'online',
  executing: 'executing',
  standby: 'standby',
  offline: 'offline',
};

const STATUS_ARIA_LABEL: Record<StudioAgent['status'], string> = {
  active: 'Active',
  executing: 'Executing',
  standby: 'Standby',
  offline: 'Offline',
};

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  name,
  paletteIndex = 0,
  idSeed,
  size = 'md',
  status,
  customSvg,
  alt,
  className,
  style,
}) => {
  const px = SIZE_MAP[size];
  const dotPx = DOT_SIZE_MAP[size];

  const dataUri = useMemo(() => {
    const rawSvg =
      customSvg && customSvg.trim().length > 0
        ? customSvg
        : buildAgentAvatarSvg(name || 'Agent', paletteIndex, idSeed || name || 'agent');
    return `data:image/svg+xml;utf8,${encodeURIComponent(rawSvg)}`;
  }, [customSvg, idSeed, name, paletteIndex]);

  return (
    <span
      className={className}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: px,
        height: px,
        flexShrink: 0,
        borderRadius: '50%',
        ...style,
      }}
    >
      <img
        src={dataUri}
        alt={alt ?? `${name} avatar`}
        width={px}
        height={px}
        decoding="async"
        style={{
          width: px,
          height: px,
          borderRadius: '50%',
          display: 'block',
          objectFit: 'cover',
          userSelect: 'none',
        }}
      />
      {status && (
        <span
          className={`fa-pulse-dot ${STATUS_DOT_CLASS[status]}`}
          title={STATUS_ARIA_LABEL[status]}
          aria-label={`Agent status: ${STATUS_ARIA_LABEL[status]}`}
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: dotPx,
            height: dotPx,
            border: '2px solid var(--fa-bg-surface)',
            boxSizing: 'content-box',
          }}
        />
      )}
    </span>
  );
};
