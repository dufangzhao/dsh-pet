import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Select, type SelectProps } from './select.js';

// Render the component and drive its handlers without introducing a DOM dependency.
// The text-client Edge suite also exercises real focus and dialog behavior.
const hooks = vi.hoisted(() => ({
  slot: 0,
  state: [] as unknown[],
  effects: [] as React.EffectCallback[],
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useId: () => 'test-select',
  useRef: () => ({ current: null }),
  useLayoutEffect: (effect: React.EffectCallback) => hooks.effects.push(effect),
  useState: (initial: unknown) => {
    const index = hooks.slot++;
    if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (next: unknown) => (hooks.state[index] = next)];
  },
}));

interface Props {
  [attribute: string]: unknown;
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
}

function elements(node: ReactNode): ReactElement<Props>[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<Props>(child) ? [child, ...elements(child.props.children)] : [],
  );
}

function tree(props: Partial<SelectProps> = {}) {
  hooks.slot = 0;
  hooks.effects = [];
  const onValueChange = props.onValueChange ?? vi.fn();
  const result = Select({
    value: 'b',
    options: [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta', subtitle: 'provider/beta' },
      { value: 'c', label: 'Unavailable', disabled: true },
      { value: 'd', label: 'Delta' },
    ],
    onValueChange,
    ...props,
  });
  const nodes = elements(result);
  const roles = (role: string) => nodes.filter(({ props }) => props['role'] === role);
  const trigger = roles('combobox').find((node) => node.type === 'button')!;
  const onKeyDown = (result.props as { onKeyDown: (event: unknown) => void }).onKeyDown;
  return {
    nodes,
    roles,
    trigger: trigger.props,
    press(key: string) {
      const event = { key, nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      onKeyDown(event);
      return event;
    },
  };
}

describe('Select', () => {
  beforeEach(() => {
    hooks.state = [];
  });

  it('renders the controlled value and subtitle on a labelled trigger', () => {
    const view = tree({
      id: 'model',
      'aria-labelledby': 'model-label',
      'aria-describedby': 'model-hint',
      'aria-invalid': true,
      'data-testid': 'model-select',
      className: 'extra',
    });
    expect(view.trigger).toMatchObject({
      id: 'model',
      type: 'button',
      'aria-labelledby': 'model-label',
      'aria-describedby': 'model-hint',
      'aria-invalid': true,
      'aria-haspopup': 'listbox',
      'aria-expanded': false,
      'data-testid': 'model-select',
      'data-value': 'b',
      className: 'pk-select__trigger extra',
    });
    expect(view.nodes.find(({ props }) => props['title'] === 'provider/beta')?.props.children).toBe(
      'provider/beta',
    );
    expect(view.roles('listbox')).toHaveLength(0);
  });

  it.each(['Enter', ' ', 'ArrowDown', 'ArrowUp'])(
    'opens on %s with the selected option active',
    (key) => {
      tree().press(key);
      const view = tree();
      const listbox = view.roles('listbox')[0]!;
      const options = view.roles('option');
      expect(view.trigger['aria-controls']).toBe(listbox.props['id']);
      expect(view.trigger['aria-activedescendant']).toBe(options[1]?.props['id']);
      expect(options[1]?.props).toMatchObject({ 'aria-selected': true, 'data-active': true });
      expect(options[2]?.props['aria-disabled']).toBe(true);
    },
  );

  it('skips disabled options and commits only on Enter or an enabled click', () => {
    const onValueChange = vi.fn();
    const props = { onValueChange };
    tree(props).press('Enter');
    tree(props).roles('option')[2]!.props.onClick?.();
    expect(onValueChange).not.toHaveBeenCalled();
    tree(props).press('ArrowDown');
    expect(tree(props).roles('option')[3]!.props['data-active']).toBe(true);
    tree(props).press('Home');
    expect(tree(props).roles('option')[0]!.props['data-active']).toBe(true);
    tree(props).press('End');
    tree(props).press('ArrowUp');
    tree(props).press('ArrowUp');
    tree(props).press('Enter');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('a');
    expect(tree(props).trigger['aria-expanded']).toBe(false);
    expect(tree(props).trigger['data-value']).toBe('b');
  });

  it('consumes Escape when open so the event cannot reach or dismiss the enclosing dialog', () => {
    tree().press('Enter');
    const event = tree().press('Escape');
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(tree().trigger['aria-expanded']).toBe(false);
    expect(tree().press('Escape').preventDefault).not.toHaveBeenCalled();
  });

  it('lets Tab move focus and rejects opening a disabled trigger', () => {
    tree({ disabled: true }).press('ArrowDown');
    expect(tree().trigger['aria-expanded']).toBe(false);
    tree().press('Enter');
    expect(tree().press('Tab').preventDefault).not.toHaveBeenCalled();
    expect(tree().trigger['aria-expanded']).toBe(false);
  });

  it('dismisses on focus moving outside both the trigger and the popover', () => {
    class FocusTarget {}
    vi.stubGlobal('Node', FocusTarget);
    vi.stubGlobal('Element', FocusTarget);
    const doc = Object.assign(new EventTarget(), {
      documentElement: { clientWidth: 640, clientHeight: 480 },
      defaultView: null,
    });
    const removeListener = vi.spyOn(doc, 'removeEventListener');
    const trigger = Object.assign(new FocusTarget(), {
      ownerDocument: doc,
      contains: (target: unknown) => target === trigger,
      getBoundingClientRect: () => ({ bottom: 40, top: 20, width: 120, left: 20 }),
    });
    const listbox = Object.assign(new FocusTarget(), { scrollHeight: 80, offsetHeight: 80 });
    const popover = {
      contains: (target: unknown) => target === listbox,
      offsetHeight: 80,
      style: {},
      dataset: {},
    };
    const focus = (target: FocusTarget) => {
      const event = new Event('focusin', { bubbles: true });
      Object.defineProperty(event, 'target', { value: target });
      doc.dispatchEvent(event);
    };

    try {
      tree().press('Enter');
      const view = tree();
      const panel = view.nodes.find(({ props }) => props['className'] === 'pk-select__popover')!;
      (view.trigger['ref'] as React.RefObject<typeof trigger>).current = trigger;
      (panel.props['ref'] as React.RefObject<typeof popover>).current = popover;
      (view.roles('listbox')[0]!.props['ref'] as React.RefObject<typeof listbox>).current = listbox;
      const cleanup = hooks.effects[0]!();

      focus(trigger);
      focus(listbox);
      expect(tree().trigger['aria-expanded']).toBe(true);
      focus(new FocusTarget());
      expect(tree().trigger['aria-expanded']).toBe(false);
      cleanup?.();
      expect(removeListener).toHaveBeenCalledWith('focusin', expect.any(Function));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('filters by label, subtitle, or value and announces an empty result', () => {
    const options = [
      { value: 'label-match', label: 'Alpha' },
      { value: 'subtitle-match', label: 'Beta', subtitle: 'provider/ALPHA' },
      { value: 'alpha-id', label: 'Gamma' },
      ...Array.from({ length: 4 }, (_, index) => ({
        value: String(index),
        label: `Option ${index}`,
      })),
    ];
    const props = { options };
    tree(props).press('Enter');
    const search = tree(props)
      .roles('combobox')
      .find((node) => node.type === 'input');
    expect(search?.props['aria-activedescendant']).toBe(
      tree(props).trigger['aria-activedescendant'],
    );
    search!.props.onChange?.({ target: { value: 'AlPhA' } });
    expect(
      tree(props)
        .roles('option')
        .map(({ props }) => props['data-value']),
    ).toEqual(['label-match', 'subtitle-match', 'alpha-id']);
    search!.props.onChange?.({ target: { value: 'absent' } });
    expect(tree(props).roles('status')[0]?.props.children).toBe('没有匹配的选项');
    expect(tree({ options: options.slice(0, 6) }).roles('combobox')).toHaveLength(1);
    expect(tree({ ...props, searchable: false }).roles('option')).toHaveLength(7);
  });
});
