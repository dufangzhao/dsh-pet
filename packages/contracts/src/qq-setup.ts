import type { QQSourceView } from './companion-qq.js';
import type { DesktopLocalHostState } from './desktop-local-host.js';
import type { Result } from './errors.js';
import type { LocalHostConsoleTarget, LocalHostSourceReview } from './local-host-console.js';

export type QQClientChoice = 'official' | 'napcat' | 'snowluma' | 'existing';
export interface QQSetupOfficialSource
  extends
    LocalHostConsoleTarget,
    Pick<
      QQSourceView,
      'configRevision' | 'appliedRevision' | 'desiredEnabled' | 'credential' | 'phase' | 'error'
    > {
  readonly appId: string;
  readonly controlRevision: number;
}
export interface QQSetupProgress {
  readonly selection: QQClientChoice | null;
  readonly deferred: boolean;
}
export interface QQSetupState extends QQSetupProgress {
  readonly revision: number;
  readonly progressRevision: number;
  /** Configured Web UI of the selected client instance. */
  readonly managementUrl: string | null;
  /** Evidence of a QQ source in the local host or its installed dependencies. */
  readonly installed: boolean;
  readonly officialInstalled: boolean;
  readonly autoPrompt: boolean;
  readonly hostPhase: DesktopLocalHostState['phase'];
  readonly officialSource: QQSetupOfficialSource | null;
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
export type QQSetupOfficialTarget = LocalHostConsoleTarget & {
  readonly expectedProgressRevision: number;
};
export type QQSetupOfficialDraft = QQSetupOfficialTarget & {
  readonly expectedConfigRevision: number;
  readonly expectedCredentialVersion: string;
};
export type QQSetupOfficialCommand = QQSetupOfficialTarget &
  (
    | {
        readonly kind: 'save-app-id';
        readonly expectedConfigRevision: number;
        readonly appId: string;
      }
    | (QQSetupOfficialDraft & { readonly kind: 'set-secret'; readonly value: string })
    | (QQSetupOfficialDraft & {
        readonly kind: 'set-enabled';
        readonly expectedControlRevision: number;
        readonly enabled: boolean;
      })
    | {
        readonly kind: 'trust' | 'allow';
        readonly expectedDigest: string;
        readonly expectedPermissionEpoch: number;
      }
  );
export const QQ_SETUP_IPC = {
  getState: 'pet:qq-setup:state',
  updateProgress: 'pet:qq-setup:progress',
  prepare: 'pet:qq-setup:prepare',
  saveAccount: 'pet:qq-setup:account',
  saveManagementUrl: 'pet:qq-setup:management-url',
  openManagement: 'pet:qq-setup:open-management',
  reviewOfficial: 'pet:qq-setup:review-official',
  manageOfficial: 'pet:qq-setup:manage-official',
  changed: 'pet:qq-setup:changed',
} as const;
export interface QQSetupBridge {
  getState(): Promise<Result<QQSetupState>>;
  updateProgress(input: QQSetupProgress & { expectedRevision: number }): Promise<Result<null>>;
  prepare(input: { expectedRevision: number }): Promise<Result<null>>;
  saveAccount(input: QQSetupAccount): Promise<Result<null>>;
  saveManagementUrl(input: { expectedRevision: number; url: string | null }): Promise<Result<null>>;
  openManagement(input: { expectedRevision: number }): Promise<Result<null>>;
  reviewOfficial(input: QQSetupOfficialTarget): Promise<Result<LocalHostSourceReview>>;
  manageOfficial(input: QQSetupOfficialCommand): Promise<Result<null>>;
  onChanged(listener: () => void): () => void;
}
