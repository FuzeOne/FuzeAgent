import React from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import '../studio.css';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

export interface ToastBannerProps {
  message: string | null;
  tone?: ToastTone;
  title?: string;
  onDismiss: () => void;
  className?: string;
}

const TONE_STYLES: Record<
  ToastTone,
  { accent: string; softBg: string; border: string }
> = {
  success: {
    accent: 'var(--fa-success)',
    softBg: 'var(--fa-success-soft)',
    border: 'rgba(52, 211, 153, 0.35)',
  },
  info: {
    accent: 'var(--fa-cyan)',
    softBg: 'var(--fa-cyan-soft)',
    border: 'rgba(41, 211, 230, 0.35)',
  },
  warning: {
    accent: 'var(--fa-warning)',
    softBg: 'var(--fa-warning-soft)',
    border: 'rgba(245, 166, 35, 0.35)',
  },
  error: {
    accent: 'var(--fa-danger)',
    softBg: 'var(--fa-danger-soft)',
    border: 'rgba(242, 107, 122, 0.35)',
  },
};

function renderToneIcon(tone: ToastTone): React.ReactNode {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={17} />;
    case 'warning':
      return <AlertTriangle size={17} />;
    case 'error':
      return <XCircle size={17} />;
    case 'info':
    default:
      return <Info size={17} />;
  }
}

export const ToastBanner: React.FC<ToastBannerProps> = ({
  message,
  tone = 'info',
  title,
  onDismiss,
  className,
}) => {
  if (!message) return null;

  const palette = TONE_STYLES[tone];

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={['fa-card', className].filter(Boolean).join(' ')}
      style={{
        position: 'fixed',
        right: 24,
        bottom: 24,
        zIndex: 100,
        width: 'calc(100vw - 48px)',
        maxWidth: 420,
        padding: '12px 14px',
        borderColor: palette.border,
        boxShadow: 'var(--fa-shadow-elevated)',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 11,
      }}
    >
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: 3,
          background: palette.accent,
        }}
      />

      <span
        aria-hidden="true"
        style={{
          width: 28,
          height: 28,
          borderRadius: 8,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: palette.softBg,
          color: palette.accent,
          flexShrink: 0,
          marginTop: 1,
        }}
      >
        {renderToneIcon(tone)}
      </span>

      <div style={{ flex: 1, minWidth: 0 }}>
        {title && (
          <div
            style={{
              fontSize: 12.5,
              fontWeight: 700,
              color: 'var(--fa-text-primary)',
              marginBottom: 2,
            }}
          >
            {title}
          </div>
        )}
        <div
          style={{
            fontSize: 12.5,
            color: title ? 'var(--fa-text-secondary)' : 'var(--fa-text-primary)',
            lineHeight: 1.45,
            wordBreak: 'break-word',
          }}
        >
          {message}
        </div>
      </div>

      <button
        type="button"
        className="fa-btn fa-btn-ghost fa-btn-sm"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        style={{ padding: 4, flexShrink: 0 }}
      >
        <X size={14} />
      </button>
    </div>
  );
};
