import type { QQSourceView } from './companion-qq.js';
import type { DesktopLocalHostState } from './desktop-local-host.js';
import type { Result } from './errors.js';
import type { LocalHostConsoleTarget } from './local-host-console.js';

export type QQClientChoice = 'napcat' | 'snowluma' | 'existing';
export interface QQSetupProgress {
  readonly selection: QQClientChoice | null;
  readonly deferred: boolean;
}
export interface QQSetupState extends QQSetupProgress {
  readonly revision: number;
  readonly progressRevision: number;
  /** Evidence of the OneBot plugin in the local host, independent of any QQ client. */
  readonly installed: boolean;
  readonly autoPrompt: boolean;
  readonly hostPhase: DesktopLocalHostState['phase'];
  readonly source:
    | (LocalHostConsoleTarget & {
        readonly configRevision: number;
        readonly appliedRevision: number | null;
        readonly accountId: string;
        readonly reverseUrl: string;
        readonly phase: QQSourceView['phase'];
      })
    | null;
}
export interface QQSetupAccount extends LocalHostConsoleTarget {
  readonly expectedProgressRevision: number;
  readonly expectedConfigRevision: number;
  readonly accountId: string;
}
export const QQ_SETUP_IPC = {
  getState: 'pet:qq-setup:state',
  updateProgress: 'pet:qq-setup:progress',
  prepare: 'pet:qq-setup:prepare',
  saveAccount: 'pet:qq-setup:account',
  changed: 'pet:qq-setup:changed',
} as const;
export interface QQSetupBridge {
  getState(): Promise<Result<QQSetupState>>;
  updateProgress(input: QQSetupProgress & { expectedRevision: number }): Promise<Result<null>>;
  prepare(input: { expectedRevision: number }): Promise<Result<null>>;
  saveAccount(input: QQSetupAccount): Promise<Result<null>>;
  onChanged(listener: () => void): () => void;
}
