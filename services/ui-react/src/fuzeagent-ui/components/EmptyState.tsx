import React from 'react';
import '../studio.css';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionIcon?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon,
  secondaryAction,
  className,
  style,
}) => {
  return (
    <div
      className={['fa-card', className].filter(Boolean).join(' ')}
      style={{
        padding: '40px 24px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        ...style,
      }}
    >
      {icon && (
        <div
          aria-hidden="true"
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--fa-accent-soft)',
            border: '1px solid rgba(110, 92, 255, 0.3)',
            color: 'var(--fa-accent)',
            marginBottom: 4,
          }}
        >
          {icon}
        </div>
      )}

      <h3
        style={{
          margin: 0,
          fontSize: 16,
          fontWeight: 700,
          color: 'var(--fa-text-primary)',
        }}
      >
        {title}
      </h3>

      <p
        style={{
          margin: 0,
          maxWidth: 440,
          fontSize: 13,
          color: 'var(--fa-text-secondary)',
          lineHeight: 1.55,
        }}
      >
        {description}
      </p>

      {(actionLabel || secondaryAction) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            marginTop: 8,
            flexWrap: 'wrap',
          }}
        >
          {actionLabel && onAction && (
            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={onAction}
            >
              {actionIcon}
              <span>{actionLabel}</span>
            </button>
          )}
          {secondaryAction}
        </div>
      )}
    </div>
  );
};
