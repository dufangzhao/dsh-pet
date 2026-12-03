import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AriaAttributes,
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

export interface CustomSelectOption {
  readonly value: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

export interface CustomSelectProps {
  id?: string | undefined;
  labelId?: string | undefined;
  ariaLabel?: string | undefined;
  ariaDescribedBy?: string | undefined;
  ariaInvalid?: AriaAttributes['aria-invalid'];
  value: string;
  options: readonly CustomSelectOption[];
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  surface: 'bubble' | 'console';
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  testId?: string | undefined;
  className?: string | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  onChange(value: string): void;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

const POPUP_GAP = 6;
const VIEWPORT_INSET = 8;
const MAX_POPOVER_HEIGHT = 280;

function popoverPosition(
  trigger: HTMLButtonElement,
  panel: HTMLDivElement,
  listbox: HTMLDivElement,
): CSSProperties | undefined {
  const rect = trigger.getBoundingClientRect();
  const { clientWidth, clientHeight } = trigger.ownerDocument.documentElement;
  if (rect.width === 0 || clientWidth === 0 || clientHeight === 0) return undefined;
  const below = Math.max(0, clientHeight - rect.bottom - POPUP_GAP - VIEWPORT_INSET);
  const above = Math.max(0, rect.top - POPUP_GAP - VIEWPORT_INSET);
  const height = Math.min(
    MAX_POPOVER_HEIGHT,
    panel.offsetHeight - listbox.clientHeight + listbox.scrollHeight,
  );
  const flip = below < height && above > below;
  const width = Math.min(rect.width, Math.max(0, clientWidth - 2 * VIEWPORT_INSET));
  return {
    position: 'fixed',
    left: Math.max(VIEWPORT_INSET, Math.min(rect.left, clientWidth - width - VIEWPORT_INSET)),
    width,
    maxHeight: Math.min(MAX_POPOVER_HEIGHT, flip ? above : below),
    ...(flip ? { bottom: clientHeight - rect.top + POPUP_GAP } : { top: rect.bottom + POPUP_GAP }),
  };
}

export function CustomSelect({
  id,
  labelId,
  ariaLabel,
  ariaDescribedBy,
  ariaInvalid,
  value,
  options,
  placeholder = '请选择',
  disabled = false,
  surface,
  searchable = options.length > 6,
  searchPlaceholder = '搜索选项…',
  emptyText = '没有匹配的选项',
  testId,
  className,
  triggerRef,
  onChange,
  onOpenChange,
}: CustomSelectProps): JSX.Element {
  const baseId = useId();
  const listboxId = baseId + '-listbox';
  const localTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? localTrigger;
  const panel = useRef<HTMLDivElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const notify = useRef(onOpenChange);
  const lastOpen = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedValue, setHighlightedValue] = useState<string | null>(null);
  const [position, setPosition] = useState<CSSProperties>();
  const open = expanded && !disabled;
  const term = searchable ? query.trim().toLowerCase() : '';
  const visible = term
    ? options.filter((option) =>
        [option.label, option.subtitle, option.value].some((text) =>
          text?.toLowerCase().includes(term),
        ),
      )
    : options;
  const enabled = visible.filter((option) => !option.disabled);
  const active = enabled.find((option) => option.value === highlightedValue) ?? enabled[0];
  const optionId = (index: number) => listboxId + '-' + index;
  const activeId = open && active ? optionId(visible.indexOf(active)) : undefined;
  const selected = options.find((option) => option.value === value);
  const triggerNode = open ? trigger.current : null;
  const portalTarget =
    surface === 'console' && triggerNode && typeof document !== 'undefined'
      ? (triggerNode.closest('dialog') ?? document.body)
      : null;

  function close(restoreFocus = false): void {
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
    setExpanded(false);
    setQuery('');
  }

  function show(): void {
    if (disabled) return;
    setHighlightedValue(value);
    setExpanded(true);
  }

  function choose(option: CustomSelectOption): void {
    if (!open || option.disabled) return;
    close(true);
    if (option.value !== value) onChange(option.value);
  }

  function filter(next: string): void {
    setQuery(next);
    setHighlightedValue(null);
  }

  function handleKey(event: KeyboardEvent<HTMLElement>, inSearch: boolean): void {
    const { key } = event;
    if (open && key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      close(true);
      return;
    }
    if (disabled || event.nativeEvent?.isComposing) return;
    if (!open) {
      if (key === 'Enter' || key === ' ' || key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        show();
      }
      return;
    }
    if (key === ' ' && inSearch) return;

    switch (key) {
      case 'Tab':
        // The search field may live in a portal. Continue tabbing from the trigger's place.
        close(inSearch);
        break;
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Home':
      case 'End': {
        event.preventDefault();
        const index = active === undefined ? -1 : enabled.indexOf(active);
        const next =
          key === 'Home'
            ? 0
            : key === 'End'
              ? enabled.length - 1
              : index + (key === 'ArrowDown' ? 1 : -1);
        setHighlightedValue(
          enabled[Math.min(Math.max(next, 0), enabled.length - 1)]?.value ?? null,
        );
        break;
      }
      case ' ':
      case 'Enter':
        event.preventDefault();
        if (active) choose(active);
        break;
    }
  }

  useLayoutEffect(() => {
    notify.current = onOpenChange;
  }, [onOpenChange]);

  useLayoutEffect(() => {
    const changed = lastOpen.current !== open;
    lastOpen.current = open;
    if (changed || open) notify.current?.(open);
  }, [open, searchable, query, visible.length]);

  useEffect(() => {
    if (disabled && expanded) {
      setExpanded(false);
      setQuery('');
    }
  }, [disabled, expanded]);

  useLayoutEffect(() => {
    if (open && searchable) search.current?.focus({ preventScroll: true });
  }, [open, searchable, portalTarget]);

  useLayoutEffect(() => {
    if (!open || !portalTarget || !triggerNode || typeof window === 'undefined') return;
    const place = (): void => {
      if (panel.current && listbox.current)
        setPosition(popoverPosition(triggerNode, panel.current, listbox.current));
    };
    const repositionOnScroll = (event: Event): void => {
      if (event.target !== listbox.current) place();
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(triggerNode);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', repositionOnScroll, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', repositionOnScroll, true);
    };
  }, [open, portalTarget, triggerNode, searchable, query, visible.length]);

  useLayoutEffect(() => {
    if (activeId)
      listbox.current
        ?.querySelector('[data-active="true"]')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, active, query, portalTarget]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const dismiss = (event: Event): void => {
      const target = event.target as Node | null;
      if (trigger.current?.contains(target) || panel.current?.contains(target)) return;
      setExpanded(false);
      setQuery('');
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open, trigger]);

  const listLabelId = labelId ?? triggerNode?.labels?.[0]?.id;
  const popup = open ? (
    <div
      ref={panel}
      className={surface === 'bubble' ? 'cs-drawer' : 'cs-popover'}
      style={portalTarget ? position : undefined}
      data-placement={position?.bottom === undefined ? 'below' : 'above'}
      onKeyDown={(event) => handleKey(event, true)}
    >
      {searchable && (
        <div className="cs-search">
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <circle cx="6.75" cy="6.75" r="4.25" />
            <path d="m10 10 3.5 3.5" />
          </svg>
          <input
            ref={search}
            type="text"
            role="searchbox"
            aria-label={searchPlaceholder}
            aria-controls={listboxId}
            aria-activedescendant={activeId}
            autoComplete="off"
            placeholder={searchPlaceholder}
            value={query}
            onChange={(event) => filter(event.target.value)}
          />
          {query !== '' && (
            <button
              type="button"
              className="cs-clear"
              tabIndex={-1}
              aria-label="清空搜索"
              title="清空搜索"
              onClick={() => {
                filter('');
                search.current?.focus();
              }}
            >
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <path d="m4 4 8 8m0-8-8 8" />
              </svg>
            </button>
          )}
        </div>
      )}
      <div
        ref={listbox}
        id={listboxId}
        className="cs-listbox"
        role="listbox"
        aria-labelledby={listLabelId || undefined}
        aria-label={listLabelId ? undefined : (ariaLabel ?? '选项')}
      >
        {visible.map((option, index) => (
          <div
            key={option.value}
            id={optionId(index)}
            className="cs-option"
            role="option"
            aria-label={option.subtitle ? `${option.label} ${option.subtitle}` : undefined}
            aria-selected={option.value === value}
            aria-disabled={option.disabled || undefined}
            data-value={option.value}
            data-active={option === active}
            onClick={() => choose(option)}
          >
            {option.icon && (
              <span className="cs-icon" aria-hidden="true">
                {option.icon}
              </span>
            )}
            <span className="cs-option__text">
              <span className="cs-label" title={option.label}>
                {option.label}
              </span>
              {option.subtitle && (
                <span className="cs-subtitle" title={option.subtitle}>
                  {option.subtitle}
                </span>
              )}
            </span>
            {option.value === value && (
              <svg
                className="cs-check"
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3 8 3 3 7-7" />
              </svg>
            )}
          </div>
        ))}
      </div>
      {visible.length === 0 && (
        <p className="cs-empty" role="status">
          {emptyText}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div className="cs" data-surface={surface}>
      <button
        id={id ?? baseId}
        ref={trigger}
        type="button"
        className={className ? 'cs-trigger ' + className : 'cs-trigger'}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeId}
        aria-labelledby={labelId}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        data-value={value}
        data-placeholder={selected === undefined}
        data-testid={testId}
        disabled={disabled}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => handleKey(event, false)}
      >
        {selected?.icon && (
          <span className="cs-icon" aria-hidden="true">
            {selected.icon}
          </span>
        )}
        <span className="cs-label" title={selected?.label}>
          {selected?.label ?? placeholder}
        </span>
        <svg
          className="cs-chevron"
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 16 16"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {popup && portalTarget ? createPortal(popup, portalTarget) : popup}
    </div>
  );
}
