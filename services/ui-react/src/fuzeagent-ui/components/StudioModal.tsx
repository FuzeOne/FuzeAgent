import React, { useEffect, useId } from 'react';
import { X } from 'lucide-react';
import '../studio.css';

export interface StudioModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: number | string;
  footer?: React.ReactNode;
  closeOnBackdrop?: boolean;
  ariaLabel?: string;
  className?: string;
  children: React.ReactNode;
}

export const StudioModal: React.FC<StudioModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 560,
  footer,
  closeOnBackdrop = true,
  ariaLabel,
  className,
  children,
}) => {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fa-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(5, 8, 15, 0.72)',
        backdropFilter: 'blur(6px)',
        zIndex: 80,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-label={ariaLabel}
        className={['fa-modal-dialog', 'fa-card', 'fa-card-seam', className].filter(Boolean).join(' ')}
        style={{
          width: '100%',
          maxWidth: typeof maxWidth === 'number' ? `${maxWidth}px` : maxWidth,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--fa-shadow-elevated)',
          borderColor: 'var(--fa-border-strong)',
        }}
      >
        <header className="fa-modal-header">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2
              id={titleId}
              style={{
                margin: 0,
                fontSize: 16,
                fontWeight: 700,
                color: 'var(--fa-text-primary)',
                lineHeight: 1.3,
              }}
            >
              {title}
            </h2>
            {subtitle && (
              <p
                style={{
                  margin: '4px 0 0',
                  fontSize: 12.5,
                  color: 'var(--fa-text-secondary)',
                  lineHeight: 1.45,
                }}
              >
                {subtitle}
              </p>
            )}
          </div>

          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={onClose}
            aria-label="Close modal"
            style={{ padding: 6, flexShrink: 0 }}
          >
            <X size={16} />
          </button>
        </header>

        <div className="fa-modal-body">
          {children}
        </div>

        {footer && (
          <footer className="fa-modal-footer">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
};
