import { expect, it, vi } from 'vitest';
import { CONSOLE_IPC, pluginSectionKey, type SettingsDestination } from '@pet/contracts';
import { ConsoleWindow } from './windows/console-window.js';
import { handleSettingsOpenRequest } from './settings-open-request.js';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      send: vi.fn(),
    });
    #visible = false;

    isDestroyed = () => false;
    isMinimized = () => false;
    isVisible = () => this.#visible;
    show = () => (this.#visible = true);
    hide = () => (this.#visible = false);
    focus = () => {};
    close = () => this.emit('close', { preventDefault() {} });
    async loadFile() {
      this.emit('ready-to-show');
    }
  }
  return { BrowserWindow };
});

const source = {
  senderId: 7,
  expectedId: 7,
  mainFrame: true,
  frameUrl: 'file:///pet/index.html',
  expectedUrl: 'file:///pet/index.html',
};
it('waits for the existing Console to open before navigating to a fixed destination', async () => {
  let finish = () => {};
  const opened = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const open = vi.fn(() => opened),
    navigate = vi.fn();
  const waiting = handleSettingsOpenRequest(source, [{ view: 'appearance' }], open, navigate);
  expect(open).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  finish();
  expect(await waiting).toEqual({ ok: true, value: null });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ view: 'appearance' });
});
it('keeps the current view when no destination is supplied', async () => {
  const open = vi.fn(),
    navigate = vi.fn();
  expect(await handleSettingsOpenRequest(source, [], open, navigate)).toEqual({
    ok: true,
    value: null,
  });
  expect(open).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
});
it.each<SettingsDestination>([
  'start',
  'persona',
  'appearance',
  'pet',
  'conversation',
  'model',
  'voice',
  'qq',
  'plugins',
  'permissions',
  'about',
])('accepts the %s destination', async (view) => {
  const navigate = vi.fn();
  expect(await handleSettingsOpenRequest(source, [{ view }], () => {}, navigate)).toEqual({
    ok: true,
    value: null,
  });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ view });
});
it('normalizes the model section before navigation', async () => {
  const navigate = vi.fn();
  expect(
    await handleSettingsOpenRequest(source, [{ section: 'model' }], () => {}, navigate),
  ).toEqual({ ok: true, value: null });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ view: 'model' });
});
it('navigates a reopened settings window and preserves selection for a plain reopen', async () => {
  const settings = new ConsoleWindow('console.html', 'preload.js');
  const view = pluginSectionKey({
    owner: { pluginId: 'example.settings', instanceId: 'Studio_1', generation: 12 },
    id: 'editor.options',
  });
  const open = (args: readonly unknown[]) =>
    handleSettingsOpenRequest(
      source,
      args,
      () => settings.open(),
      (request) => settings.current!.webContents.send(CONSOLE_IPC.navigate, request),
      (key) => key === view,
    );

  await settings.open(false);
  const target = settings.current!;
  expect(target.isVisible()).toBe(false);
  expect(await open([{ view }])).toEqual({ ok: true, value: null });
  expect(target.isVisible()).toBe(true);
  expect(target.webContents.send).toHaveBeenCalledExactlyOnceWith(CONSOLE_IPC.navigate, { view });

  target.close();
  expect(target.isVisible()).toBe(false);
  expect(await open([])).toEqual({ ok: true, value: null });
  expect(settings.current).toBe(target);
  expect(target.isVisible()).toBe(true);
  expect(target.webContents.send).toHaveBeenCalledOnce();

  target.close();
  expect(await open([{ view }])).toEqual({ ok: true, value: null });
  expect(target.isVisible()).toBe(true);
  expect(target.webContents.send).toHaveBeenNthCalledWith(2, CONSOLE_IPC.navigate, { view });
});
it('rejects untrusted senders before opening or navigating', async () => {
  const open = vi.fn(),
    navigate = vi.fn();
  for (const changed of [
    { senderId: 8 },
    { mainFrame: false },
    { frameUrl: 'file:///plugin/index.html' },
    { frameUrl: 'https://example.com', expectedUrl: 'https://example.com' },
  ])
    expect(
      await handleSettingsOpenRequest(
        { ...source, ...changed },
        [{ view: 'voice' }],
        open,
        navigate,
      ),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  expect(open).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
it('accepts only zero arguments or one exact destination object', async () => {
  const open = vi.fn(),
    navigate = vi.fn();
  const getter = Object.defineProperty({}, 'view', {
    enumerable: true,
    get() {
      throw new Error('do not invoke');
    },
  });
  for (const args of [
    [undefined],
    [null],
    ['voice'],
    [[]],
    [{}],
    [{ view: 'unknown' }],
    [{ view: 'agent-permissions' }],
    [{ view: 'https://example.com/settings' }],
    [{ view: 'plugin:pet.page-qq/default/1' }],
    [{ view: 'plugin:pet.page-qq/default/1/setup/extra' }],
    [{ view: 'plugin:pet.page-qq/../1/setup' }],
    [{ view: 'plugin:pet.page-qq/default/1/%2Fsetup' }],
    [{ view: 'plugin:pet.page-qq/default/1/setup\n' }],
    [{ view: 'plugin:pet.page-qq/default/0/setup' }],
    [{ view: 'plugin:pet.page-qq/default/1e2/setup' }],
    [{ view: 'plugin:pet.page-qq/default/9007199254740992/setup' }],
    [{ view: 'voice', url: 'x' }],
    [{ view: 'voice' }, {}],
    [getter],
  ])
    expect(await handleSettingsOpenRequest(source, args, open, navigate)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  expect(open).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
it('returns fixed failure when opening or navigating fails', async () => {
  const fail = () => {
    throw new Error('PRIVATE_NATIVE_PATH');
  };
  const navigate = vi.fn();
  const failedOpen = await handleSettingsOpenRequest(source, [{ view: 'voice' }], fail, navigate);
  expect(navigate).not.toHaveBeenCalled();
  const failedNavigate = await handleSettingsOpenRequest(
    source,
    [{ view: 'voice' }],
    () => {},
    fail,
  );
  for (const result of [failedOpen, failedNavigate]) {
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_NATIVE_PATH');
  }
});
