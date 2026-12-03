import type * as ReactModule from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Select } from '../console/minimal-ui/controls.js';
import { CustomSelect, type CustomSelectOption, type CustomSelectProps } from './CustomSelect.js';
import {
  byTestId,
  click,
  findAll,
  fire,
  flush,
  mount,
  rerender,
  root,
  textOf,
  type VNode,
} from './renderer-test-harness.js';

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('./renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

const options: readonly CustomSelectOption[] = [
  { value: 'alpha', label: 'Alpha', icon: <svg /> },
  { value: 'blocked', label: 'Blocked', disabled: true },
  { value: 'beta', label: 'Beta' },
  { value: 'gamma', label: 'Gamma', subtitle: 'provider/route-1' },
  { value: 'delta', label: 'Delta' },
  { value: 'epsilon', label: 'Epsilon' },
  { value: 'zeta', label: 'Zeta' },
];

function role(name: string): VNode {
  const found = findAll(root, (node) => node.props['role'] === name);
  expect(found).toHaveLength(1);
  return found[0]!;
}

function rows(): VNode[] {
  return findAll([role('listbox')], (node) => node.props['role'] === 'option');
}

function row(value: string): VNode {
  const entry = rows().find((node) => node.props['data-value'] === value);
  expect(entry).toBeDefined();
  return entry!;
}

function setup(overrides: Partial<CustomSelectProps> = {}) {
  const onChange = vi.fn();
  const onOpenChange = vi.fn();
  mount({
    type: CustomSelect,
    props: {
      surface: 'bubble',
      value: 'alpha',
      options,
      onChange,
      onOpenChange,
      labelId: 'label',
      testId: 'picker',
      ...overrides,
    },
  });
  return { onChange, onOpenChange };
}

async function press(key: string, node = byTestId('picker')) {
  const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  fire(node, 'onKeyDown', event);
  await flush();
  return event;
}

function active(): unknown {
  const activeRow = rows().find((node) => node.props['data-active'] === true);
  expect(byTestId('picker').props['aria-activedescendant']).toBe(activeRow?.props['id']);
  return activeRow?.props['data-value'];
}

describe('CustomSelect', () => {
  it('renders a labeled inline drawer, preserves the controlled value and ignores disabled rows', async () => {
    const { onChange } = setup();
    const trigger = byTestId('picker');
    expect(trigger.props).toMatchObject({
      type: 'button',
      role: 'combobox',
      'aria-expanded': false,
      'aria-labelledby': 'label',
      'data-value': 'alpha',
    });
    click(trigger);
    await flush();
    const [drawer] = findAll(root, (node) => node.props['className'] === 'cs-drawer');
    expect(drawer?.children).toContain(role('listbox'));
    expect(role('listbox').props['id']).toBe(trigger.props['aria-controls']);
    expect(row('alpha').props['aria-selected']).toBe(true);
    expect(row('blocked').props['aria-disabled']).toBe(true);
    click(row('blocked'));
    await flush();
    expect(onChange).not.toHaveBeenCalled();
    click(row('alpha'));
    await flush();
    expect(onChange).not.toHaveBeenCalled();
    click(byTestId('picker'));
    await flush();
    click(row('beta'));
    await flush();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('beta');
    expect(byTestId('picker').props).toMatchObject({
      'aria-expanded': false,
      'data-value': 'alpha',
    });
  });

  it('navigates enabled rows with arrows and Home/End, then selects with Enter', async () => {
    const { onChange } = setup({ surface: 'console', searchable: false, value: 'beta' });
    await press('ArrowUp');
    expect(active()).toBe('beta');
    expect(findAll(root, (node) => node.props['role'] === 'searchbox')).toHaveLength(0);
    await press('ArrowUp');
    expect(active()).toBe('alpha');
    await press('ArrowDown');
    expect(active()).toBe('beta');
    await press('End');
    expect(active()).toBe('zeta');
    await press('Home');
    expect(active()).toBe('alpha');
    await press('Enter');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('alpha');
    expect(byTestId('picker').props['aria-expanded']).toBe(false);
  });

  it.each(['Enter', ' ', 'ArrowDown', 'ArrowUp'])('opens from the trigger with %j', async (key) => {
    setup({ options: options.slice(0, 6) });
    const event = await press(key);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(byTestId('picker').props['aria-expanded']).toBe(true);
    expect(findAll(root, (node) => node.props['role'] === 'searchbox')).toHaveLength(0);
  });

  it('auto-searches catalogs over six entries and reports filter/visibility changes', async () => {
    const { onOpenChange } = setup();
    onOpenChange.mockClear();
    click(byTestId('picker'));
    await flush();
    expect(rows()).toHaveLength(7);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    const update = async (value: string) => {
      fire(role('searchbox'), 'onChange', { target: { value } });
      await flush();
    };
    onOpenChange.mockClear();
    await update(' ROUTE-1 ');
    expect(rows()).toHaveLength(1);
    expect(active()).toBe('gamma');
    expect(role('searchbox').props['aria-activedescendant']).toBe(row('gamma').props['id']);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    await update('不匹配');
    expect(rows()).toHaveLength(0);
    expect(byTestId('picker').props['aria-activedescendant']).toBeUndefined();
    expect(textOf(role('status').children)).toBe('没有匹配的选项');
    const [clear] = findAll(root, (node) => node.props['aria-label'] === '清空搜索');
    click(clear!);
    await flush();
    expect(rows()).toHaveLength(7);
    await press('Tab');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('consumes Escape from the open drawer and allows Tab to move on', async () => {
    const { onChange, onOpenChange } = setup();
    await press('Enter');
    const [drawer] = findAll(root, (node) => node.props['className'] === 'cs-drawer');
    const escape = await press('Escape', drawer!);
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onChange).not.toHaveBeenCalled();

    const closedEscape = await press('Escape');
    expect(closedEscape.stopPropagation).not.toHaveBeenCalled();
    await press('Enter');
    const tab = await press('Tab');
    expect(tab.preventDefault).not.toHaveBeenCalled();
    expect(byTestId('picker').props['aria-expanded']).toBe(false);
  });

  it('closes when disabled, and stays closed if re-enabled', async () => {
    const { onOpenChange } = setup();
    await press('Enter');
    rerender({ disabled: true });
    expect(byTestId('picker').props['aria-expanded']).toBe(false);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await press('Enter');
    rerender({ disabled: false });
    expect(byTestId('picker').props['aria-expanded']).toBe(false);
  });

  it('passes both legacy change targets and the value callback through the console adapter', async () => {
    const onChange = vi.fn();
    const onValueChange = vi.fn();
    mount({
      type: Select,
      props: {
        options,
        value: 'alpha',
        onChange,
        onValueChange,
        'data-testid': 'picker',
        'aria-describedby': 'hint error',
        'aria-invalid': true,
      },
    });
    expect(byTestId('picker').props).toMatchObject({
      'aria-describedby': 'hint error',
      'aria-invalid': true,
    });
    await press(' ');
    click(row('beta'));
    await flush();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      target: { value: 'beta' },
      currentTarget: { value: 'beta' },
    });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('beta');
  });
});
