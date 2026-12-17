import React from 'react';
import '../studio.css';

export type StudioStatusValue =
  | 'active'
  | 'executing'
  | 'standby'
  | 'offline'
  | 'ready'
  | 'building'
  | 'online'
  | 'in-review'
  | 'away'
  | 'running'
  | 'completed'
  | 'failed';

export interface StatusBadgeProps {
  status: StudioStatusValue;
  label?: string;
  showDot?: boolean;
  pulse?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  style?: React.CSSProperties;
}

interface StatusVisualConfig {
  chipVariant: '' | 'success' | 'cyan' | 'warning' | 'danger' | 'accent';
  dotClass: '' | 'online' | 'executing' | 'standby' | 'offline';
  dotColor?: string;
  defaultLabel: string;
  defaultPulse: boolean;
}

const STATUS_VISUAL_MAP: Record<StudioStatusValue, StatusVisualConfig> = {
  active: {
    chipVariant: 'success',
    dotClass: 'online',
    defaultLabel: 'Active',
    defaultPulse: true,
  },
  online: {
    chipVariant: 'success',
    dotClass: 'online',
    defaultLabel: 'Online',
    defaultPulse: true,
  },
  ready: {
    chipVariant: 'success',
    dotClass: 'online',
    defaultLabel: 'Ready',
    defaultPulse: false,
  },
  completed: {
    chipVariant: 'success',
    dotClass: 'online',
    defaultLabel: 'Completed',
    defaultPulse: false,
  },
  executing: {
    chipVariant: 'cyan',
    dotClass: 'executing',
    defaultLabel: 'Executing',
    defaultPulse: true,
  },
  running: {
    chipVariant: 'cyan',
    dotClass: 'executing',
    defaultLabel: 'Running',
    defaultPulse: true,
  },
  building: {
    chipVariant: 'cyan',
    dotClass: 'executing',
    defaultLabel: 'Building',
    defaultPulse: true,
  },
  standby: {
    chipVariant: 'warning',
    dotClass: 'standby',
    defaultLabel: 'Standby',
    defaultPulse: false,
  },
  'in-review': {
    chipVariant: 'warning',
    dotClass: 'standby',
    defaultLabel: 'In Review',
    defaultPulse: false,
  },
  away: {
    chipVariant: 'warning',
    dotClass: 'standby',
    defaultLabel: 'Away',
    defaultPulse: false,
  },
  failed: {
    chipVariant: 'danger',
    dotClass: '',
    dotColor: 'var(--fa-danger)',
    defaultLabel: 'Failed',
    defaultPulse: false,
  },
  offline: {
    chipVariant: '',
    dotClass: 'offline',
    defaultLabel: 'Offline',
    defaultPulse: false,
  },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  label,
  showDot = true,
  pulse,
  size = 'md',
  className,
  style,
}) => {
  const cfg = STATUS_VISUAL_MAP[status] ?? STATUS_VISUAL_MAP.offline;
  const displayLabel = label ?? cfg.defaultLabel;
  const shouldPulse = pulse ?? cfg.defaultPulse;

  const chipClasses = ['fa-chip', cfg.chipVariant, className]
    .filter(Boolean)
    .join(' ');

  const dotClasses = ['fa-pulse-dot', cfg.dotClass].filter(Boolean).join(' ');

  return (
    <span
      role="status"
      aria-label={`Status: ${displayLabel}`}
      className={chipClasses}
      style={{
        padding: size === 'sm' ? '2px 7px' : undefined,
        fontSize: size === 'sm' ? '10.5px' : undefined,
        ...style,
      }}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className={dotClasses}
          style={{
            width: size === 'sm' ? 6 : 7,
            height: size === 'sm' ? 6 : 7,
            background: cfg.dotColor,
            animation: shouldPulse ? undefined : 'none',
          }}
        />
      )}
      <span>{displayLabel}</span>
    </span>
  );
};
