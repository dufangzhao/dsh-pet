import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly subtitle?: string | undefined;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

export interface SelectProps {
  readonly options: readonly SelectOption[];
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly searchable?: boolean;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
  readonly 'aria-describedby'?: string | undefined;
  readonly 'aria-invalid'?: boolean;
  readonly 'data-testid'?: string;
  readonly className?: string;
}

const GAP = 6;
const VIEWPORT_INSET = 8;
const MAX_POPOVER_HEIGHT = 260;

export function Select({
  options,
  value,
  onValueChange,
  placeholder = '请选择',
  searchable = true,
  disabled = false,
  id,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  'data-testid': testId,
  className,
}: SelectProps): JSX.Element {
  const listboxId = `${useId()}-options`;
  const triggerId = id ?? `${listboxId}-trigger`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const open = expanded && !disabled;
  const showSearch = searchable && options.length > 6;
  const selected = options.find((option) => option.value === value);
  const needle = showSearch ? query.trim().toLowerCase() : '';
  const visible = needle
    ? options.filter((option) =>
        [option.label, option.subtitle, option.value].some((part) =>
          part?.toLowerCase().includes(needle),
        ),
      )
    : options;
  const enabled = visible.filter((option) => !option.disabled);
  const active = enabled.find((option) => option.value === activeValue) ?? enabled[0];
  const optionId = (index: number): string => `${listboxId}-${index}`;
  const activeId = open && active ? optionId(visible.indexOf(active)) : undefined;

  useLayoutEffect(() => {
    if (!open) {
      if (expanded) setExpanded(false);
      return;
    }
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    const listbox = listboxRef.current;
    if (!trigger || !popover || !listbox) return;
    const doc = trigger.ownerDocument;
    const viewport = doc.documentElement;
    const win = doc.defaultView;
    // Keep the fixed popup in the trigger's DOM subtree so a modal dialog owns both.
    const position = (event?: Event): void => {
      if (event?.target instanceof Node && popover.contains(event.target)) return;
      const rect = trigger.getBoundingClientRect();
      const clip =
        event?.target instanceof Element && event.target.contains(trigger)
          ? event.target.getBoundingClientRect()
          : null;
      if (
        rect.bottom <= Math.max(0, clip?.top ?? 0) ||
        rect.top >= Math.min(viewport.clientHeight, clip?.bottom ?? viewport.clientHeight)
      ) {
        setExpanded(false);
        return;
      }
      const width = Math.min(rect.width, viewport.clientWidth - 2 * VIEWPORT_INSET);
      const left = Math.max(
        VIEWPORT_INSET,
        Math.min(rect.left, viewport.clientWidth - width - VIEWPORT_INSET),
      );
      popover.style.width = `${width}px`;
      popover.style.left = `${left}px`;
      const below = viewport.clientHeight - rect.bottom - GAP - VIEWPORT_INSET;
      const above = rect.top - GAP - VIEWPORT_INSET;
      const naturalHeight = listbox.scrollHeight + popover.offsetHeight - listbox.offsetHeight;
      const flip = below < Math.min(naturalHeight, MAX_POPOVER_HEIGHT) && above > below;
      popover.dataset['side'] = flip ? 'above' : 'below';
      popover.style.top = flip ? '' : `${rect.bottom + GAP}px`;
      popover.style.bottom = flip ? `${viewport.clientHeight - rect.top + GAP}px` : '';
      popover.style.maxHeight = `${Math.min(MAX_POPOVER_HEIGHT, Math.max(0, flip ? above : below))}px`;
    };
    position();
    searchRef.current?.focus({ preventScroll: true });

    function closeOutside(event: Event): void {
      if (
        event.target instanceof Node &&
        !triggerRef.current?.contains(event.target) &&
        !popoverRef.current?.contains(event.target)
      ) {
        setExpanded(false);
      }
    }

    doc.addEventListener('pointerdown', closeOutside, true);
    doc.addEventListener('focusin', closeOutside);
    win?.addEventListener('scroll', position, true);
    win?.addEventListener('resize', position);
    return () => {
      doc.removeEventListener('pointerdown', closeOutside, true);
      doc.removeEventListener('focusin', closeOutside);
      win?.removeEventListener('scroll', position, true);
      win?.removeEventListener('resize', position);
    };
  }, [open, expanded, showSearch]);

  useLayoutEffect(() => {
    if (activeId) {
      triggerRef.current?.ownerDocument
        .getElementById(activeId)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeId, active?.value]);

  function expand(): void {
    setQuery('');
    setActiveValue(selected && !selected.disabled ? value : null);
    setExpanded(true);
  }

  function closeAndFocus(): void {
    triggerRef.current?.focus({ preventScroll: true });
    setExpanded(false);
  }

  function choose(option: SelectOption): void {
    if (option.disabled) return;
    closeAndFocus();
    if (option.value !== value) onValueChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;
    if (!open) {
      if (!disabled && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(key)) {
        event.preventDefault();
        expand();
      }
      return;
    }
    if (key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      closeAndFocus();
      return;
    }
    if (key === 'Tab') {
      closeAndFocus();
      return;
    }
    if (key === 'Enter' || (key === ' ' && event.target !== searchRef.current)) {
      event.preventDefault();
      if (active) choose(active);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const index = active ? enabled.indexOf(active) : 0;
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? enabled.length - 1
          : key === 'ArrowUp'
            ? Math.max(0, index - 1)
            : Math.min(enabled.length - 1, index + 1);
    setActiveValue(enabled[next]?.value ?? null);
  }

  return (
    <div className="pk-select" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        className={className ? `pk-select__trigger ${className}` : 'pk-select__trigger'}
        id={triggerId}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeId}
        data-value={value}
        data-testid={testId}
        onClick={() => (open ? closeAndFocus() : expand())}
      >
        <span className="pk-select__text">
          {selected?.label ?? placeholder}
          {selected?.subtitle && (
            <span className="pk-select__subtitle" title={selected.subtitle}>
              {selected.subtitle}
            </span>
          )}
        </span>
        <svg
          className="pk-select__chevron"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="m4 6 4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
        </svg>
      </button>
      {open && (
        <div className="pk-select__popover" ref={popoverRef}>
          {showSearch && (
            <div className="pk-select__search">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path
                  d="m10 10 3 3"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeWidth="1.5"
                />
              </svg>
              <input
                ref={searchRef}
                type="text"
                role="combobox"
                tabIndex={-1}
                aria-label="搜索选项"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={listboxId}
                aria-activedescendant={activeId}
                placeholder="搜索选项"
                value={query}
                onChange={(event) => {
                  setActiveValue(null);
                  setQuery(event.target.value);
                }}
              />
              {query && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="清空搜索"
                  title="清空搜索"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setActiveValue(null);
                    setQuery('');
                    searchRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path
                      d="m3 3 6 6m0-6-6 6"
                      fill="none"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeWidth="1.5"
                    />
                  </svg>
                </button>
              )}
            </div>
          )}
          <div
            ref={listboxRef}
            id={listboxId}
            className="pk-select__listbox"
            role="listbox"
            aria-labelledby={labelledBy ?? (label ? undefined : triggerId)}
            aria-label={label}
          >
            {visible.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <div
                  key={option.value}
                  id={optionId(index)}
                  className="pk-select__option"
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={option.disabled || undefined}
                  data-value={option.value}
                  data-active={active === option}
                  data-subtitle={Boolean(option.subtitle)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                >
                  {option.icon && <span aria-hidden="true">{option.icon}</span>}
                  <span className="pk-select__text">
                    {option.label}
                    {option.subtitle && (
                      <span className="pk-select__subtitle" title={option.subtitle}>
                        {option.subtitle}
                      </span>
                    )}
                  </span>
                  {isSelected && (
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <path
                        d="m3.5 8 3 3 6-6"
                        fill="none"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.5"
                      />
                    </svg>
                  )}
                </div>
              );
            })}
          </div>
          {visible.length === 0 && (
            <p className="pk-select__empty" role="status">
              没有匹配的选项
            </p>
          )}
        </div>
      )}
    </div>
  );
}
