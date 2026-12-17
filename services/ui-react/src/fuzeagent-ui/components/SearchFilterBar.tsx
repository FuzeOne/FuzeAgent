import React from 'react';
import { Search, X } from 'lucide-react';
import '../studio.css';

export interface SearchFilterOption {
  id: string;
  label: string;
  count?: number;
}

export interface SearchFilterBarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  filters?: SearchFilterOption[];
  activeFilter?: string;
  onFilterChange?: (filterId: string) => void;
  rightSlot?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

export const SearchFilterBar: React.FC<SearchFilterBarProps> = ({
  searchQuery,
  onSearchChange,
  searchPlaceholder = 'Search...',
  filters,
  activeFilter,
  onFilterChange,
  rightSlot,
  className,
  style,
}) => {
  return (
    <div
      className={['fa-card', className].filter(Boolean).join(' ')}
      style={{
        padding: '12px 14px',
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 12,
        ...style,
      }}
    >
      <div
        style={{
          position: 'relative',
          flex: '1 1 240px',
          minWidth: 200,
          maxWidth: 420,
        }}
      >
        <Search
          size={15}
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 11,
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'var(--fa-text-muted)',
            pointerEvents: 'none',
          }}
        />
        <input
          type="text"
          className="fa-input"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          style={{
            paddingLeft: 34,
            paddingRight: searchQuery ? 32 : 12,
          }}
        />
        {searchQuery.length > 0 && (
          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            style={{
              position: 'absolute',
              right: 4,
              top: '50%',
              transform: 'translateY(-50%)',
              padding: 4,
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>

      {filters && filters.length > 0 && onFilterChange && (
        <div
          className="fa-tabs"
          role="group"
          aria-label="Filter options"
        >
          {filters.map((option) => {
            const isActive = activeFilter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                className={isActive ? 'fa-tab active' : 'fa-tab'}
                aria-pressed={isActive}
                onClick={() => onFilterChange(option.id)}
              >
                <span>{option.label}</span>
                {typeof option.count === 'number' && (
                  <span
                    className="fa-mono"
                    style={{
                      fontSize: 10.5,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: isActive
                        ? 'var(--fa-accent-soft)'
                        : 'var(--fa-bg-surface)',
                      color: isActive ? 'var(--fa-accent)' : 'var(--fa-text-muted)',
                    }}
                  >
                    {option.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {rightSlot && (
        <div
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {rightSlot}
        </div>
      )}
    </div>
  );
};
