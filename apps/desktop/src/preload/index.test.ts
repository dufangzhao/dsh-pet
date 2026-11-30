import { expect, it, vi } from 'vitest';
import { PET_IPC, type PetPrototypeBridge } from '@pet/contracts';
import { contextBridge, ipcRenderer } from 'electron';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on: vi.fn(), removeListener: vi.fn() },
}));

it('exposes a frozen gaze subscription with unsubscribe and unload cleanup', async () => {
  const owner = new EventTarget();
  vi.stubGlobal('window', owner);
  try {
    await import('./index.js');
    const pet = vi
      .mocked(contextBridge.exposeInMainWorld)
      .mock.calls.find(([name]) => name === 'pet')?.[1] as PetPrototypeBridge;
    expect(Object.isFrozen(pet)).toBe(true);
    const listener = vi.fn();
    const off = pet.onGaze?.(listener);
    const [channel, receive] = vi.mocked(ipcRenderer.on).mock.calls[0]!;
    expect(channel).toBe(PET_IPC.gaze);
    const event = {} as Electron.IpcRendererEvent;
    receive(event, { x: 0.5, y: -0.5 });
    receive(event, null);
    expect(listener.mock.calls).toEqual([[{ x: 0.5, y: -0.5 }], [null]]);
    off?.();
    expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(PET_IPC.gaze, receive);

    pet.onGaze?.(listener);
    const [, secondReceive] = vi.mocked(ipcRenderer.on).mock.calls[1]!;
    owner.dispatchEvent(new Event('unload'));
    expect(ipcRenderer.removeListener).toHaveBeenCalledTimes(2);
    expect(ipcRenderer.removeListener).toHaveBeenLastCalledWith(PET_IPC.gaze, secondReceive);
  } finally {
    vi.unstubAllGlobals();
  }
});
