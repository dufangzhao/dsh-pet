/**
 * 设置台外壳：四页日常 + 三个恢复入口，一份服务连接与一份本机呈现。
 *
 * 共享组合里不再有本地 Core、模型目录、录音会话或引导：那几条数据源在这里根本不挂，
 * 不是藏起来。导航仍是 React 状态——宿主按完整 URL 校验请求来源，改 hash 会让请求被拒。
 * 切页只清掉一次性回执，不碰任何页面自己的草稿。
 */
import type { ConsolePlugin, ConsolePluginAction, ConsoleSecurityChange } from '@pet/contracts';
import { useCallback, useEffect, useState, type JSX } from 'react';

import { Dialog, Toast, useToastStore } from '@pet/ui-kit';

import { Button } from './original-ui/kit.js';
import { Button as MinimalButton } from './minimal-ui/controls.js';

import { RECOVERY_ITEMS } from './app-views.js';
import {
  CONSOLE_VIEW_SUMMARY,
  consoleNavItems,
  consoleViewLabel,
  isConsoleView,
  resolveConsoleView,
  type ConsoleView,
} from './nav.js';
import { Icon } from './minimal-ui/icons.js';
import { ApprovalNotice } from './console-approvals.js';
import { COPY } from './copy.js';
import { AboutPage } from './pages/about.js';
import { AppearancePage } from './pages/appearance.js';
import { ConversationPage } from './pages/conversation.js';
import { ModelPage } from './pages/model.js';
import { PermissionsPage } from './pages/permissions.js';
import { PersonaPage } from './pages/persona.js';
import { PetPage } from './pages/pet.js';
import { PluginConfigPanel, PluginConfigSections } from './pages/plugin-config.js';
import { canOpenQQSettings, isDesktopQQPlugin, PluginsPage } from './pages/plugins.js';
import { QQSettingsPage } from './pages/qq.js';
import {
  pluginOwnerKey,
  pluginSectionKey,
  usePluginSettings,
  type PluginSectionKey,
} from '../shared/use-plugin-settings.js';
import { StartPage } from './pages/start.js';
import { AsrPage } from './pages/voice-settings.js';
import { TtsPage } from './pages/tts-settings.js';
import { MinimalShell as SettingsShell } from './minimal-ui/shell.js';
import { connectionView } from '../shared/companion-state.js';
import { useCompanion } from '../shared/use-companion.js';
import { useConsoleVoice } from './use-console-voice.js';
import { useLocalPresentation } from '../shared/use-local-presentation.js';
import { useAvatars } from '../shared/use-avatars.js';
import { useConsoleSnapshot } from './use-snapshot.js';
import { actionLabel, usePluginActions } from './use-plugin-actions.js';
import { useSecurity } from './use-security.js';
import { usePresentationTheme } from './use-presentation-theme.js';

const CANCEL = '取消';

/** 卸载之后共同的两件事：本机数据还在，信任却不会跟着回来。 */
const KEPT_AFTER_UNINSTALL =
  '配置、凭据和数据保留在本机；信任不随卸载保留，恢复或重装后仍要重新确认。';

/** 需要确认的动作：启用可逆，停用与卸载会改动安装结果，都要问一次。 */
const CONFIRM: Readonly<
  Record<
    'disable' | 'uninstall',
    {
      title: (name: string) => string;
      body: (builtin: boolean) => string;
      confirm: string;
    }
  >
> = {
  disable: {
    title: (name) => `停用 ${name}？`,
    body: () => '它注册的入口会立即消失，正在进行的本地工作会结束。配置、凭据和数据都保留在本机。',
    confirm: '确认停用',
  },
  uninstall: {
    title: (name) => `卸载 ${name}？`,
    body: (builtin) =>
      builtin
        ? `这是应用自带的功能。卸载结果会保存下来：它从当前和后续启动中移除，重启后也不会自己回来；应用代码仍在，之后可以在插件权限中恢复。${KEPT_AFTER_UNINSTALL}`
        : `这会删除它的代码包，不能撤销。${KEPT_AFTER_UNINSTALL}`,
    confirm: '确认卸载',
  },
};

/** 恢复入口的标题与说明。这一页可以出现技术词，日常页不出现。 */
const RECOVERY_TITLES: Readonly<Record<string, string>> = {
  plugins: '插件',
  permissions: '插件权限与来源',
  about: '关于',
};

const RECOVERY_SUMMARY: Readonly<Record<string, string>> = {
  plugins: '管理插件的安装和启停。',
  permissions: '信任确认、请求审批与本机数据的去向。',
  about: '版本与许可。',
};

const RECOVERY_VIEWS = ['plugins', 'permissions', 'about'] as const;
type RecoveryView = (typeof RECOVERY_VIEWS)[number];
type CoreView = ConsoleView | RecoveryView;
type Selection = CoreView | PluginSectionKey | 'qq';

/** 外壳状态：视图和盖在它上面的配置面板必须一起变。 */
export interface ConsoleShell {
  readonly view: Selection;
  readonly configuring: ConsolePlugin | null;
}

/**
 * 一次切页：配置面板只是盖在当前页上的浮层，不是另一个页面。
 *
 * 切页必须把它一起收掉，否则正文仍被旧面板占着；无法解析的目标不改变现状。
 */
export function jumpSelection(current: ConsoleShell, destination: string): ConsoleShell {
  const view = isCoreView(destination) ? destination : resolveConsoleView(destination);
  return view === null ? current : { view, configuring: null };
}

export function ConsoleApp(): JSX.Element {
  const { bridge: settingsBridge, sections } = usePluginSettings();
  const [shell, setShell] = useState<ConsoleShell>({ view: 'start', configuring: null });
  const view = shell.view;
  const configuring = shell.configuring;
  const selectedSection = sections?.find((section) =>
    view === 'qq' ? section.view === 'qq-setup' : pluginSectionKey(section) === view,
  );
  const sectionKey = selectedSection ? pluginSectionKey(selectedSection) : null;
  const coreView = isCoreView(view) ? view : 'plugins';
  useEffect(() => {
    if (view !== 'qq' || sections === null) return;
    const next = sectionKey ?? 'plugins';
    setShell((current) => (current.view === 'qq' ? { ...current, view: next } : current));
  }, [view, sections, sectionKey]);
  const [confirmAction, setConfirmAction] = useState<{
    plugin: ConsolePlugin;
    action: 'disable' | 'uninstall';
  } | null>(null);
  const toasts = useToastStore();
  const companion = useCompanion();
  // 语音 owner 挂在外壳上：换页不打断录音，页面只拿视图。
  const voice = useConsoleVoice(companion);
  const presentation = useLocalPresentation();
  // 形象包目录只有一个所有者：桌宠页拿它画卡片，预览拿它取帧图。
  const avatars = useAvatars();
  const snapshotState = useConsoleSnapshot();
  const qqOwnerKey =
    configuring && isDesktopQQPlugin(configuring) ? pluginOwnerKey(configuring.owner) : null;
  const managedQQ =
    qqOwnerKey !== null && snapshotState.error === null
      ? snapshotState.snapshot?.plugins.find(
          (plugin) => pluginOwnerKey(plugin.owner) === qqOwnerKey && canOpenQQSettings(plugin),
        )
      : undefined;
  const currentConfig = qqOwnerKey === null ? configuring : (managedQQ ?? null);
  useEffect(() => {
    if (configuring !== null && currentConfig === null) {
      setShell((current) =>
        current.configuring === configuring ? { ...current, configuring: null } : current,
      );
    }
  }, [configuring, currentConfig]);
  const securityState = useSecurity();
  const pluginActions = usePluginActions({
    applySnapshot: snapshotState.applySnapshot,
    markUncertain: snapshotState.markUncertain,
  });
  const presentationError = usePresentationTheme();

  const notify = useCallback(
    (message: string, tone: 'ok' | 'danger') => {
      toasts.push(message, tone);
    },
    [toasts],
  );

  const { clearNotice } = companion;
  const select = useCallback(
    (destination: string) => {
      clearNotice();
      setShell((current) => jumpSelection(current, destination));
    },
    [clearNotice],
  );

  useEffect(() => window.petSettings?.onNavigate((request) => select(request.view)), [select]);

  const runPluginAction = useCallback(
    async (plugin: ConsolePlugin, action: ConsolePluginAction) => {
      const outcome = await pluginActions.run(plugin, action);
      if (outcome.ok) {
        toasts.push(`已${actionLabel(action)} ${plugin.name}。`, 'ok');
        return;
      }
      toasts.push(`${actionLabel(action)} ${plugin.name}：${outcome.error}`, 'danger');
    },
    [pluginActions, toasts],
  );

  const requestPluginAction = useCallback(
    (plugin: ConsolePlugin, action: ConsolePluginAction) => {
      if (action === 'enable') {
        void runPluginAction(plugin, action);
        return;
      }
      setConfirmAction({ plugin, action });
    },
    [runPluginAction],
  );

  const confirmPluginAction = useCallback(async () => {
    const request = confirmAction;
    setConfirmAction(null);
    if (request !== null) await runPluginAction(request.plugin, request.action);
  }, [confirmAction, runPluginAction]);

  const shared = {
    snapshot: snapshotState.snapshot,
    loading: snapshotState.loading,
    error: snapshotState.error,
    available: snapshotState.available,
    onRetry: snapshotState.refresh,
  };

  // 顶部汇总：插件待审批 + Agent 待审批。停在任何设置页都能一键去处理。
  const agentPendingApprovals = companion.state?.snapshot?.pendingApprovals?.length ?? 0;
  const pluginPendingApprovals = securityState.security?.pending.length ?? 0;
  const pendingApprovals = pluginPendingApprovals + agentPendingApprovals;
  const items = [...consoleNavItems(sections ?? []), ...RECOVERY_ITEMS];
  const summary =
    managedQQ || selectedSection?.view === 'qq-setup'
      ? '服务里的 QQ 通道，以及这台机器上接入的 QQ 客户端。'
      : selectedSection
        ? undefined
        : isRecovery(coreView)
          ? RECOVERY_SUMMARY[coreView]
          : CONSOLE_VIEW_SUMMARY[coreView];
  const connection = companion.state === null ? null : connectionView(companion.state);
  const notice =
    pendingApprovals === 0 ? undefined : (
      <ApprovalNotice
        agentCount={agentPendingApprovals}
        pluginCount={pluginPendingApprovals}
        onOpenAgent={() => select('start')}
        onOpenPlugin={() => select('permissions')}
      />
    );

  return (
    <>
      <SettingsShell
        items={items}
        selected={sectionKey ?? coreView}
        onSelect={select}
        brand={COPY.appName}
        title={
          currentConfig?.name ??
          selectedSection?.title ??
          (isRecovery(coreView)
            ? (RECOVERY_TITLES[coreView] ?? COPY.appName)
            : consoleViewLabel(coreView))
        }
        summary={summary || undefined}
        notice={notice}
        footer={
          <div className="pb-run">
            <span className="pb-run__state" data-state={connection?.tone ?? 'offline'}>
              {connection === null ? '连接状态未读取' : connection.label}
            </span>
            {companion.state?.snapshot == null ? null : (
              // 完整名字留在 title 与可访问文本里；排版只负责省略。
              <span
                className="row__value pb-run__name"
                title={companion.state.snapshot.agent.name}
                data-testid="connection-name"
              >
                {companion.state.snapshot.agent.name}
              </span>
            )}
            <MinimalButton
              size="small"
              className="pb-run__button"
              data-testid="connection-refresh"
              aria-label="刷新连接状态"
              title="刷新连接状态"
              busy={companion.loading}
              onClick={companion.refresh}
            >
              {/* 折叠轨里只显示这一枚图标；宽窗口显示完整文字，图标不出现。 */}
              <Icon name="refresh" className="pb-run__icon" />
              <span className="pb-run__label">刷新连接</span>
            </MinimalButton>
          </div>
        }
      >
        {presentationError !== null && (view === 'appearance' || view === 'pet') ? (
          <p role="alert" className="minimal-error">
            {presentationError}
          </p>
        ) : null}
        <PluginConfigSections
          sections={sections}
          selected={currentConfig === null ? sectionKey : null}
          bridge={settingsBridge ?? null}
        />
        <div className="page__stack" hidden={coreView !== 'start' || currentConfig !== null}>
          <StartPage
            companion={companion}
            presentation={presentation}
            voice={voice.controller}
            notify={notify}
            active={coreView === 'start' && currentConfig === null}
          />
        </div>
        {renderBody()}
      </SettingsShell>

      <Dialog
        open={confirmAction !== null}
        title={
          confirmAction === null
            ? ''
            : CONFIRM[confirmAction.action].title(confirmAction.plugin.name)
        }
        onClose={() => setConfirmAction(null)}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirmAction(null)}>
              {CANCEL}
            </Button>
            <Button
              variant="danger"
              data-testid="plugin-action-confirm"
              onClick={() => void confirmPluginAction()}
            >
              {confirmAction === null ? '' : CONFIRM[confirmAction.action].confirm}
            </Button>
          </>
        }
      >
        {confirmAction === null
          ? null
          : CONFIRM[confirmAction.action].body(confirmAction.plugin.origin === 'builtin')}
      </Dialog>

      <Toast items={toasts.items} onDismiss={toasts.dismiss} />
    </>
  );

  function renderBody(): JSX.Element | null {
    if (managedQQ) {
      return (
        <QQSettingsPage
          key={qqOwnerKey}
          companion={companion}
          onBack={() => setShell((current) => ({ ...current, configuring: null }))}
        />
      );
    }
    if (currentConfig !== null) {
      return (
        <PluginConfigPanel
          key={pluginOwnerKey(currentConfig.owner)}
          owner={currentConfig.owner}
          backLabel={COPY.backToRecovery}
          onBack={() => setShell((current) => ({ ...current, configuring: null }))}
        />
      );
    }
    if (selectedSection) {
      return selectedSection.view === 'qq-setup' ? (
        <QQSettingsPage key={sectionKey} companion={companion} />
      ) : null;
    }
    switch (coreView) {
      case 'start':
        return null;
      case 'conversation':
        return (
          <ConversationPage
            companion={companion}
            notify={notify}
            voice={voice.controller}
            onGoToStart={() => select('start')}
            avatars={avatars}
          />
        );
      case 'persona':
        return <PersonaPage companion={companion} notify={notify} />;
      case 'appearance':
        return (
          <AppearancePage
            presentation={presentation}
            notify={notify}
            appVersion={snapshotState.snapshot?.app.version ?? null}
          />
        );
      case 'pet':
        return (
          <PetPage
            companion={companion}
            presentation={presentation}
            notify={notify}
            avatars={avatars}
          />
        );
      case 'model':
        return <ModelPage companion={companion} notify={notify} />;
      case 'asr':
        return (
          <AsrPage
            companion={companion}
            voice={voice.controller}
            notify={notify}
            onOpenModel={() => select('model')}
          />
        );
      case 'tts':
        return (
          <TtsPage
            companion={companion}
            presentation={presentation}
            onOpenModel={() => select('model')}
            onOpenPlugins={() => select('plugins')}
          />
        );
      case 'permissions':
        return (
          <PermissionsPage
            security={securityState.security}
            loading={shared.loading || securityState.loading}
            error={shared.error ?? securityState.error}
            available={shared.available}
            onRetry={() => {
              shared.onRetry();
              securityState.refresh();
            }}
            onApplyChange={(change: ConsoleSecurityChange) =>
              securityState.applySecurity(change.security)
            }
            onUncertain={() => securityState.markUncertain()}
            notify={notify}
          />
        );
      case 'about':
        return <AboutPage {...shared} />;
      default:
        return (
          <PluginsPage
            {...shared}
            onOpenConfig={(plugin) => setShell((current) => ({ ...current, configuring: plugin }))}
            onOpenPermissions={() => select('permissions')}
            pending={pluginActions.pending}
            onAction={requestPluginAction}
            companion={companion}
            notify={notify}
          />
        );
    }
  }
}

function isRecovery(value: string): value is RecoveryView {
  return (RECOVERY_VIEWS as readonly string[]).includes(value);
}

function isCoreView(value: string): value is CoreView {
  return isConsoleView(value) || isRecovery(value);
}
