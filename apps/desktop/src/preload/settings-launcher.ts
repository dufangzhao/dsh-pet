import {
  CONSOLE_IPC,
  isSettingsOpenRequest,
  isSettingsSectionOpenRequest,
  makeError,
  type Result,
  type SettingsLauncher,
  type SettingsLauncherOpenRequest,
  type SettingsOpenRequest,
} from '@pet/contracts';

export function createSettingsLauncher(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  subscribeNavigate: (listener: (request: unknown) => void) => () => void,
): SettingsLauncher {
  return Object.freeze({
    async open(...args: unknown[]): Promise<Result<null>> {
      let request: SettingsLauncherOpenRequest | undefined;
      if (args.length !== 0) {
        const [input] = args;
        if (args.length === 1 && isSettingsSectionOpenRequest(input))
          request = { section: input.section };
        else if (args.length === 1 && isSettingsOpenRequest(input)) request = { view: input.view };
        else return { ok: false, error: makeError('invalid-input', false) };
      }
      try {
        return (
          request ? await invoke(CONSOLE_IPC.open, request) : await invoke(CONSOLE_IPC.open)
        ) as Result<null>;
      } catch {
        return { ok: false, error: makeError('unavailable', false) };
      }
    },
    onNavigate(...args: unknown[]) {
      if (args.length !== 1 || typeof args[0] !== 'function')
        throw new TypeError('Expected settings navigation callback');
      const listener = args[0] as (request: SettingsOpenRequest) => void;
      return subscribeNavigate((request) => {
        if (isSettingsOpenRequest(request)) listener({ view: request.view });
      });
    },
  });
}
