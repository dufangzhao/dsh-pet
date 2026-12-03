import {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  protocol,
  session,
  safeStorage,
  dialog,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import path from 'node:path';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PET_IPC,
  HOST_IPC,
  CONSOLE_IPC,
  PRESENTATION_IPC,
  DESKTOP_SPEECH_IPC,
  SPEECH_FEATURE_PLUGIN_ID,
  DESKTOP_COMPANION_IPC,
  DESKTOP_COMPANION_AGENT_IPC,
  DESKTOP_LOCAL_HOST_IPC,
  QQ_SETUP_IPC,
  QQ_SETTINGS_PLUGIN_ID,
  SETTINGS_UI_PLUGIN_ID,
  PLUGIN_SETTINGS_IPC,
  DESKTOP_VOICE_IPC,
  VOICE_CAPTURE_PLUGIN_ID,
  DESKTOP_PRESENTATION_IPC,
  DESKTOP_AVATAR_IPC,
  DESKTOP_COMPANION_PLUGIN_ID,
  APPLICATION_PLUGIN_IDS,
  APPLICATION_DEFAULTS,
  type DesktopPresentationPreferences,
  type PetSnapshot,
} from '@pet/contracts';
import {
  createSafeStorageCipher,
  FileConfigStore,
  KernelFault,
  type SecretCipher,
} from '@pet/host-kernel';
import { hasQQSource } from '../local-host/source-package.js';
import { QQSetupController } from './qq-setup.js';
import { handleQQSetupRequest } from './qq-setup-request.js';
import {
  handlePluginSettingsRequest,
  hasSidebarSettingsSection,
  qqSetupAvailable,
} from './plugin-settings-request.js';
import { DesktopHost } from './desktop-host.js';
import { DesktopCompanionController } from './companion-client-controller.js';
import { DesktopLocalHostController } from './local-host-controller.js';
import {
  handleDesktopLocalHostRequest,
  type DesktopLocalHostAction,
} from './local-host-request.js';
import {
  attachLocalHost,
  startOrAttachLocalHost,
  localHostEnvironment,
  resolveLocalHostExecutable,
} from '../local-host/client.js';
import { LocalAgentLifecycle } from './local-agent-lifecycle.js';
import { startLocalAgent } from './local-agent-process.js';
import { DeploymentChoiceController } from './deployment-choice.js';
import { handleDeploymentRequest } from './deployment-request.js';
import { DesktopCompanionHostAdapter } from './companion-client-host.js';
import { handleDesktopCompanionRequest } from './companion-client-request.js';
import {
  LocalPresentationController,
  desktopWindowSnapshot,
  handleDesktopPresentationRequest,
  showPetFromTray,
} from './local-presentation-controller.js';
import { mvpReadiness } from './mvp-readiness.js';
import { ConsoleWindow } from './windows/console-window.js';
import { createPetWindow, type PetWindowController } from './windows/pet-window.js';
import { footInsetDip } from './windows/pet-foot-inset.js';
import type { GroundedPetPosition, SavedPetPosition } from './windows/pet-geometry.js';
import { groundedPetPosition, parsePetPosition } from './windows/pet-position.js';
import {
  handlePetRequest,
  isTrustedPetSource,
  readPetRequestSource,
  sendPetCursor,
  sendPetGaze,
  type PetRequestSource,
} from './ipc-request.js';
import { handleSettingsOpenRequest } from './settings-open-request.js';
import { HostStatusRequests } from './host-request.js';
import { consoleSnapshot } from './console-snapshot.js';
import { handleConsoleRequest } from './console-request.js';
import { handleConsoleConfigRequest } from './console-config-request.js';
import { ConsolePluginRequests } from './console-plugin-request.js';
import { ConsoleSecurityRequests } from './console-security-request.js';
import { PresentationController, handlePresentationRequest } from './presentation-controller.js';
import { SharedSpeechController } from './shared-speech-controller.js';
import { SharedSpeechHost } from './shared-speech-host.js';
import { handleDesktopSpeechRequest, type DesktopSpeechAction } from './shared-speech-request.js';
import { createDemoTray } from './demo-tray.js';
import { readSplitUserDataDir, resolveDevUserDataDir } from './dev-user-data-dir.js';

import { SharedVoiceController } from './shared-voice-controller.js';
import { SharedVoiceCaptureHost } from './shared-voice-capture-host.js';
import { handleDesktopVoiceRequest, type DesktopVoiceAction } from './shared-voice-request.js';
import { installSharedVoicePermission } from './shared-voice-permission.js';
import { AVATAR_SCHEME, AvatarRegistry } from './avatar-registry.js';
import { sandboxWebpDecoder } from './avatar-image.js';
import { handleAvatarRequest, type DesktopAvatarAction } from './avatar-request.js';

protocol.registerSchemesAsPrivileged([
  {
    scheme: AVATAR_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false },
  },
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const petEntry = path.resolve(here, '../renderer/pet/index.html');
const consoleEntry = path.resolve(here, '../renderer/console/index.html');
const petUrl = pathToFileURL(petEntry).href;
const consoleUrl = pathToFileURL(consoleEntry).href;
const preload = path.resolve(here, '../preload/index.cjs');
let host: DesktopHost | undefined;
let companion: DesktopCompanionController | undefined;
let localPlugins: DesktopLocalHostController | undefined;
let localAgent: LocalAgentLifecycle | undefined;
let voice: SharedVoiceController | undefined;
let local: LocalPresentationController | undefined;
let speech: SharedSpeechController | undefined;
let pet: PetWindowController | undefined;
let window: BrowserWindow | undefined;
let tray: ReturnType<typeof createDemoTray> | undefined;
let preferences: DesktopPresentationPreferences | null = null;
let quitting = false;
let petBudgetStart = performance.now();
let petRequests = 0;
let pendingPetPosition: {
  position: GroundedPetPosition;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

function applyPetWindowPreferences(
  next: Readonly<DesktopPresentationPreferences>,
  avatars: AvatarRegistry,
): void {
  if (!pet) return;
  pet.setGroundInset(footInsetDip(next, avatars.list().packs));
  pet.setReducedMotion(next.reducedMotion);
  pet.setTopmostPolicy({
    alwaysOnTop: next.alwaysOnTop,
    allowOverFullscreen: !next.hideInFullscreen,
  });
}

function petPositionPath(): string {
  return path.join(app.getPath('userData'), 'pet-position.json');
}

function loadPetPosition(): SavedPetPosition | null {
  if (preferences?.rememberPosition === false) return null;
  try {
    return parsePetPosition(JSON.parse(readFileSync(petPositionPath(), 'utf8')));
  } catch {
    // A missing or unreadable position should not prevent desktop startup.
  }
  return null;
}

function flushPetPosition(current: GroundedPetPosition | null = null): void {
  const pending = pendingPetPosition;
  clearTimeout(pending?.timer);
  pendingPetPosition = null;
  const grounded = current ?? pending?.position;
  if (!grounded || preferences?.rememberPosition === false) return;
  const position = petPositionPath();
  const temporary = `${position}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(grounded));
    renameSync(temporary, position);
  } catch (error) {
    console.error('Pet position save failed', error);
  }
}

function saveGroundedPosition(position: GroundedPetPosition): void {
  if (quitting || preferences?.rememberPosition === false) return;
  const pending = pendingPetPosition?.position;
  if (pending?.x === position.x && pending.displayId === position.displayId) return;
  clearTimeout(pendingPetPosition?.timer);
  pendingPetPosition = { position, timer: setTimeout(flushPetPosition, 200) };
}

function watchVoiceOwner(owner: BrowserWindow): void {
  const contents = owner.webContents;
  let documentFrame = contents.mainFrame;
  owner.on('hide', () => voice?.ownerHidden(documentFrame));
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) voice?.ownerHidden(documentFrame);
  });
  contents.on('did-navigate', () => {
    voice?.ownerGone(documentFrame);
    documentFrame = contents.mainFrame;
  });
  contents.on('render-process-gone', () => voice?.ownerGone(documentFrame));
  contents.once('destroyed', () => voice?.ownerGone(documentFrame));
}
const settings = new ConsoleWindow(
  consoleEntry,
  preload,
  () => presentation.ownerClosed(),
  watchVoiceOwner,
);
function isVisibleVoiceFrame(frame: object): boolean {
  return (
    voiceFrameMatches(window, petUrl, frame) ||
    voiceFrameMatches(settings.current, consoleUrl, frame)
  );
}
function voiceFrameMatches(owner: BrowserWindow | undefined, url: string, frame: object): boolean {
  if (!owner || owner.isDestroyed() || !owner.isVisible()) return false;
  const contents = owner.webContents;
  return !contents.isDestroyed() && contents.mainFrame === frame && contents.getURL() === url;
}
function liveWebContents(target: BrowserWindow | undefined) {
  if (!target || target.isDestroyed()) return undefined;
  const contents = target.webContents;
  return contents.isDestroyed() ? undefined : contents;
}
const petWebContents = () => liveWebContents(window);
const broadcast = (channel: string): void => {
  for (const target of [window, settings.current]) liveWebContents(target)?.send(channel);
};
const presentation = new PresentationController(
  () => broadcast(PRESENTATION_IPC.changed),
  (request) => {
    if (!settings.current || settings.current.isDestroyed())
      throw new Error('Settings unavailable');
    settings.current.webContents.send(PRESENTATION_IPC.appearanceRequested, request);
  },
);
function sourceFor(
  event: IpcMainInvokeEvent,
  target: BrowserWindow | undefined,
  expectedUrl: string,
): PetRequestSource {
  return readPetRequestSource(event, target, expectedUrl).source;
}
function requestWithFrame(event: IpcMainInvokeEvent) {
  const consoleRequest = readPetRequestSource(event, settings.current, consoleUrl);
  if (isTrustedPetSource(consoleRequest.source))
    return { ...consoleRequest, source: { ...consoleRequest.source, role: 'console' as const } };
  const petRequest = readPetRequestSource(event, window, petUrl);
  return { ...petRequest, source: { ...petRequest.source, role: 'pet' as const } };
}
function requestSource(event: IpcMainInvokeEvent) {
  return requestWithFrame(event).source;
}
function syncPet(): void {
  if (!window || window.isDestroyed() || !host) return;
  const avatar = host.manager.get({ pluginId: 'pet.avatar-default', instanceId: 'default' });
  const client = host.manager.get({ pluginId: DESKTOP_COMPANION_PLUGIN_ID, instanceId: 'default' });
  // The lawful Linux text composition renders the existing pure SVG, not a Windows avatar plugin.
  const available =
    process.platform === 'win32'
      ? !!avatar && host.manager.isActive(avatar.owner)
      : !!client && host.manager.isActive(client.owner);
  const visible = available && (preferences?.visible ?? true);
  if (visible && !window.isVisible()) window.showInactive();
  if (!visible && window.isVisible()) window.hide();
}
function refreshSpeech(): void {
  void speech?.refreshSource().catch(() => console.error('Speech source refresh failed'));
}
function stopSpeech(): void {
  const current = speech;
  if (!current) return;
  void current
    .getState()
    .then(async (state) => {
      if (!state.ok) throw new KernelFault(state.error.code);
      if (!state.value.connectionId) return;
      const result = await current.stop({ connectionId: state.value.connectionId });
      if (!result.ok && result.error.code !== 'stale-owner')
        throw new KernelFault(result.error.code);
    })
    .catch(() => console.error('Speech stop failed'));
}
async function quit(exitCode = 0): Promise<void> {
  if (quitting) return;
  quitting = true;
  flushPetPosition(
    preferences?.rememberPosition !== false && pet && !pet.window.isDestroyed()
      ? groundedPetPosition(pet.getSnapshot())
      : null,
  );
  localPlugins?.beginClose();
  tray?.destroy();
  presentation.ownerClosed();
  // The Pet frame and live connection remain available for speech release acknowledgments.
  await speech?.close().catch(() => {
    exitCode = 1;
  });
  settings.close();
  pet?.dispose();
  for (const close of [
    () => localAgent?.close(),
    () => localPlugins?.close(),
    async () => {
      const stopped = await host?.shutdown();
      if (stopped && !stopped.exitConfirmed) exitCode = 1;
    },
    () => voice?.close(),
    () => companion?.close(),
  ]) {
    try {
      await close();
    } catch {
      exitCode = 1;
    }
  }
  app.exit(exitCode);
}
if (!app.isPackaged) {
  let profile = resolveDevUserDataDir(process.argv, here);
  // Chromium only reads the equals form before Electron sets its userData path.
  if (profile === null && !app.commandLine.getSwitchValue('user-data-dir')) {
    const splitDir = readSplitUserDataDir(process.argv);
    if (splitDir) profile = path.resolve(splitDir);
  }
  mkdirSync(profile ?? app.getPath('userData'), { recursive: true });
  if (profile !== null) app.setPath('userData', profile);
}
if (!app.requestSingleInstanceLock()) app.exit(0);
const localRoles = [
  SETTINGS_UI_PLUGIN_ID,
  QQ_SETTINGS_PLUGIN_ID,
  DESKTOP_COMPANION_PLUGIN_ID,
  VOICE_CAPTURE_PLUGIN_ID,
  SPEECH_FEATURE_PLUGIN_ID,
  APPLICATION_PLUGIN_IDS.profile,
  APPLICATION_PLUGIN_IDS.start,
  APPLICATION_PLUGIN_IDS.persona,
  APPLICATION_PLUGIN_IDS.appearance,
  APPLICATION_PLUGIN_IDS.conversation,
  'pet.avatar-default',
];
const startup = app
  .whenReady()
  .then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) =>
      respond(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    const decoderUrl = `${AVATAR_SCHEME}://decoder/`;
    const decodeWebp = sandboxWebpDecoder(() => {
      const partition = session.fromPartition('avatar-image-validation');
      // Serve a fixed secure document so WebCodecs is available in the sandbox.
      if (!partition.protocol.isProtocolRegistered(AVATAR_SCHEME))
        partition.protocol.registerBufferProtocol(AVATAR_SCHEME, (request, respond) => {
          if (request.url !== decoderUrl) {
            respond({ error: -6 });
            return;
          }
          respond({ mimeType: 'text/html', data: Buffer.from('<!doctype html>') });
        });
      return new WebContentsView({ webPreferences: { session: partition, sandbox: true } });
    }, decoderUrl);
    const avatars = new AvatarRegistry(
      path.join(app.getPath('userData'), 'avatars'),
      app.isPackaged
        ? [path.join(process.resourcesPath, 'avatars')]
        : [path.resolve(here, '../avatars'), path.resolve(here, '../../assets/avatars')],
      () => {
        applyPetWindowPreferences(preferences ?? APPLICATION_DEFAULTS, avatars);
        broadcast(DESKTOP_AVATAR_IPC.changed);
      },
      { decodeWebp },
    );
    await avatars.refresh();
    session.defaultSession.protocol.handle(AVATAR_SCHEME, (request) =>
      avatars.serve(request.url, request.method),
    );
    for (const [action, channel] of Object.entries(DESKTOP_AVATAR_IPC)) {
      if (action === 'changed') continue;
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        const { source, frame } = requestWithFrame(event);
        const owner = settings.current;
        return handleAvatarRequest(source, action as DesktopAvatarAction, args, avatars, {
          async select(kind) {
            if (!owner || owner.isDestroyed()) return undefined;
            const selected = await dialog.showOpenDialog(
              owner,
              kind === 'folder'
                ? { properties: ['openDirectory'] }
                : { properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] },
            );
            return selected.canceled ? undefined : selected.filePaths[0];
          },
          open: (directory) => shell.openPath(directory),
          stillTrusted: () => {
            const current = requestWithFrame(event);
            return (
              current.frame === frame &&
              current.source.role === source.role &&
              isTrustedPetSource(current.source)
            );
          },
        });
      });
    }
    let cipher: SecretCipher | undefined;
    try {
      cipher = createSafeStorageCipher(safeStorage);
    } catch {
      /* Existing encrypted storage is optional; service tokens remain process-only. */
    }
    host = await DesktopHost.create({
      executable:
        app.isPackaged && process.platform === 'linux'
          ? path.join(path.dirname(process.execPath), 'pet-worker')
          : process.execPath,
      workerEntry: path.resolve(here, '../runtime/worker.cjs'),
      builtinDirectory: app.isPackaged
        ? path.join(process.resourcesPath, 'plugins')
        : path.resolve(here, '../../../../plugins'),
      userDirectory: path.join(app.getPath('userData'), 'plugins'),
      sharedCompanion: true,
      applicationRoles: localRoles,
      companionLifecycle: {
        sourcePluginId: DESKTOP_COMPANION_PLUGIN_ID,
        stopFor: async (owner) => {
          await companion?.retireSource(owner);
          localAgent?.select('unset');
        },
      },
      captureLifecycle: {
        sourcePluginId: VOICE_CAPTURE_PLUGIN_ID,
        stopFor: async (owner) => {
          await voice?.retireSource(owner);
        },
      },
      speechLifecycle: {
        sourcePluginId: SPEECH_FEATURE_PLUGIN_ID,
        stopFor: async (owner) => {
          await speech?.stopFor(owner);
        },
      },
      adapters: mvpReadiness(true),
      onChanged: () => {
        broadcast(PLUGIN_SETTINGS_IPC.changed);
        refreshSpeech();
        void local?.refresh();
      },
      onConfigCommitted: (pluginId) => {
        if (
          host?.manager
            .contributions()
            .some(
              (item) => item.owner.pluginId === pluginId && item.declaration.kind === 'settings',
            )
        )
          broadcast(PLUGIN_SETTINGS_IPC.changed);
      },
      media: {
        input: (_reference, writer) => writer.cancel(),
        output: (_reference, reader) => reader.cancel(),
      },
      ...(cipher ? { cipher } : {}),
    });
    const activeHost = host;
    const userSkillsDir = path.join(app.getPath('userData'), 'skills');
    companion = new DesktopCompanionController(
      new DesktopCompanionHostAdapter(activeHost),
      {
        choose: async (name, senderId, signal) => {
          const owner = BrowserWindow.fromWebContents(webContentsFor(senderId));
          if (!owner || owner.isDestroyed() || signal.aborted) return null;
          const selected = await dialog.showSaveDialog(owner, {
            defaultPath: path.basename(name),
            properties: ['showOverwriteConfirmation'],
          });
          return selected.canceled || signal.aborted ? null : (selected.filePath ?? null);
        },
      },
      () => {
        broadcast(DESKTOP_COMPANION_IPC.changed);
      },
      (url) => shell.openExternal(url),
      {
        defaultWorkspace: path.join(app.getPath('userData'), 'workspace'),
        userSkills: userSkillsDir,
        async pickWorkspace(senderId) {
          const parent = BrowserWindow.fromWebContents(webContentsFor(senderId));
          if (!parent || parent.isDestroyed()) throw new KernelFault('permission-denied');
          const selected = await dialog.showOpenDialog(parent, {
            properties: ['openDirectory', 'createDirectory'],
          });
          return selected.canceled ? null : (selected.filePaths[0] ?? null);
        },
        openDirectory: (directory) => shell.openPath(directory),
      },
    );
    voice = new SharedVoiceController(
      companion,
      new SharedVoiceCaptureHost(activeHost),
      isVisibleVoiceFrame,
      () => broadcast(DESKTOP_VOICE_IPC.changed),
    );
    installSharedVoicePermission(session.defaultSession, voice);
    const activeVoice = voice;
    const voiceService = companion;
    for (const [action, channel] of Object.entries(DESKTOP_VOICE_IPC))
      if (action !== 'changed')
        ipcMain.handle(channel, async (event, ...args: unknown[]) => {
          const { source, frame } = requestWithFrame(event);
          const result = await handleDesktopVoiceRequest(
            source,
            frame,
            action as DesktopVoiceAction,
            args,
            activeVoice,
            voiceService,
          );
          if (
            result.ok &&
            ['setVoiceEnabled', 'saveVoiceSettings', 'saveAsrProvider'].includes(action)
          )
            broadcast(DESKTOP_VOICE_IPC.changed);
          return result;
        });
    local = new LocalPresentationController(
      activeHost,
      () => desktopWindowSnapshot(window),
      () => broadcast(DESKTOP_PRESENTATION_IPC.changed),
      (next) => {
        const wasSoundEnabled = preferences?.soundEnabled;
        const wasRememberingPosition = preferences?.rememberPosition;
        preferences = next;
        applyPetWindowPreferences(next, avatars);
        if (!next.draggable) pet?.endDrag();
        if (!next.rememberPosition) flushPetPosition();
        else if (wasRememberingPosition === false && pet && !pet.window.isDestroyed()) {
          const position = groundedPetPosition(pet.getSnapshot());
          if (position) saveGroundedPosition(position);
        }
        if (wasSoundEnabled !== false && !next.soundEnabled) stopSpeech();
        refreshSpeech();
        syncPet();
      },
    );
    await activeHost.startApplicationRoles();
    await companion.initialize();
    const localPluginProfile = path.join(app.getPath('userData'), 'local-plugin-host');
    const qqSetupChanged = () => {
      broadcast(QQ_SETUP_IPC.changed);
      broadcast(PLUGIN_SETTINGS_IPC.changed);
    };
    localPlugins = new DesktopLocalHostController({
      companion,
      attach: (signal) => attachLocalHost(localPluginProfile, app.getVersion(), signal),
      start: async (signal, beforeStart) => {
        const executablePath = await resolveLocalHostExecutable(process.execPath);
        signal.throwIfAborted();
        return startOrAttachLocalHost({
          profileDirectory: localPluginProfile,
          packageVersion: app.getVersion(),
          signal,
          ...(beforeStart ? { beforeStart } : {}),
          launch: {
            executablePath,
            entryPath: path.resolve(here, '../local-host-app'),
            ...(process.platform === 'linux' && app.isPackaged
              ? {
                  environment: {
                    ...localHostEnvironment(),
                    LD_LIBRARY_PATH: [
                      path.join(path.dirname(executablePath), 'lib'),
                      path.join(path.dirname(executablePath), 'lib/browser'),
                    ].join(path.delimiter),
                  },
                }
              : {}),
            // 在开发模式或明确传入 --no-sandbox 时禁用沙箱
            // 生产模式下保持沙箱启用以确保安全性
            ...(!app.isPackaged || app.commandLine.hasSwitch('no-sandbox')
              ? { noSandbox: true }
              : {}),
          },
        });
      },
      recordFirstInvitation: (signal) => qqSetup.recordFirstInvitation(signal),
      changed: (state) => {
        void qqSetup.observeLocalHost(state).catch(() => {
          console.error('QQ first invitation retirement failed');
        });
        broadcast(DESKTOP_LOCAL_HOST_IPC.changed);
        qqSetupChanged();
      },
    });
    const activeLocalPlugins = localPlugins;
    const activeCompanion = companion;
    const activeLocal = local;
    const ownedAgent = new LocalAgentLifecycle(
      activeCompanion,
      (signal, secretCipher) =>
        startLocalAgent(
          {
            executable:
              app.isPackaged && process.platform === 'linux'
                ? path.join(path.dirname(process.execPath), 'pet-worker')
                : process.execPath,
            entry: path.resolve(here, '../local-agent/main.mjs'),
            projectRoot: app.isPackaged ? process.resourcesPath : path.resolve(here, '../../../..'),
            dataDirectory: path.join(app.getPath('userData'), 'companion-agent'),
            builtinSkillsDir: app.isPackaged
              ? path.join(process.resourcesPath, 'skills')
              : path.join(here, '../skills'),
            userSkillsDir,
            ...(secretCipher ? { secretCipher } : {}),
            onAvatarInstall: ({ packDir, activate }, requestSignal) =>
              activeCompanion.withOwnedWorkspace(
                requestSignal,
                async (workspaceRoot, check, signal) => {
                  const imported = await avatars.importDirectory(packDir, workspaceRoot, check);
                  if (!imported.ok) return imported;
                  const avatarId = imported.value;
                  if (activate) {
                    const { revision, error } = await activeLocal.snapshot();
                    if (error) return { ok: false, error };
                    await check();
                    const applied = await activeLocal.save(revision, { figure: avatarId }, signal);
                    if (!applied.ok) return applied;
                    broadcast(DESKTOP_AVATAR_IPC.changed);
                  }
                  return { ok: true, value: { avatarId, activated: activate } };
                },
              ),
            magpieHandoffPath:
              process.env['PET_MAGPIE_HANDOFF_PATH'] ||
              path.join(app.getPath('home'), '.config', 'dsh-pet', 'magpie-agent.json'),
            magpieSettingsPath: path.join(
              process.env['XDG_CONFIG_HOME'] || path.join(app.getPath('home'), '.config'),
              'magpie',
              'settings.json',
            ),
          },
          signal,
        ),
      cipher,
    );
    localAgent = ownedAgent;
    const savedEndpoint = await companion.getState();
    const activeDeployment = await DeploymentChoiceController.create(
      app.getPath('userData'),
      savedEndpoint.ok ? savedEndpoint.value.baseUrl : '',
      {
        apply: (mode) => {
          if (!quitting) ownedAgent.select(mode, true);
        },
        changed: () => broadcast(DESKTOP_COMPANION_IPC.deploymentChoiceChanged),
      },
    );
    const syncDeployment = async () => {
      const state = await companion?.getState();
      if (!quitting)
        ownedAgent.select(
          state?.ok && state.value.source === 'ready' ? activeDeployment.read() : 'unset',
        );
    };
    const [packageInstalled, officialPackageInstalled] = await Promise.all([
      hasQQSource('onebot-v11'),
      hasQQSource('official'),
    ]);
    const qqSetup: QQSetupController = new QQSetupController({
      store: new FileConfigStore(path.join(app.getPath('userData'), 'host-settings')),
      host: activeLocalPlugins,
      packageInstalled,
      officialPackageInstalled,
      openExternal: (url) => shell.openExternal(url),
      freshProfile: () =>
        lstatSync(path.join(localPluginProfile, 'plugin-data'), { throwIfNoEntry: false }) ===
        undefined,
      changed: qqSetupChanged,
    });
    const securityChanged = () => {
      broadcast(CONSOLE_IPC.securityChanged);
      broadcast(PLUGIN_SETTINGS_IPC.changed);
      refreshSpeech();
      syncPet();
    };
    const consoleView = () =>
      consoleSnapshot(
        activeHost.status(),
        activeHost.manager.list(),
        {
          name: 'AI 桌宠',
          version: app.getVersion(),
          electron: process.versions.electron ?? '',
          node: process.versions.node,
          platform: `${process.platform}-${process.arch}`,
        },
        activeHost.manager.contributions(),
      );
    const security = new ConsoleSecurityRequests(activeHost, consoleView, securityChanged);
    const plugins = new ConsolePluginRequests(activeHost, consoleView, (pluginId, enabled) =>
      activeHost.recordApplicationRole(pluginId, enabled),
    );
    for (const action of ['listSections', 'inspectConfig', 'saveConfig'] as const)
      ipcMain.handle(PLUGIN_SETTINGS_IPC[action], (event, ...args: unknown[]) =>
        handlePluginSettingsRequest(requestSource(event), action, args, activeHost, qqSetup),
      );
    for (const action of [
      'getState',
      'updateProgress',
      'prepare',
      'saveAccount',
      'saveManagementUrl',
      'openManagement',
      'reviewOfficial',
      'manageOfficial',
    ] as const)
      ipcMain.handle(QQ_SETUP_IPC[action], (event, ...args: unknown[]) => {
        const source = requestSource(event);
        const controller = qqSetupAvailable(activeHost, source.role) ? qqSetup : null;
        return handleQQSetupRequest(source, action, args, controller);
      });
    for (const [action, channel] of Object.entries(DESKTOP_LOCAL_HOST_IPC))
      if (action !== 'changed')
        ipcMain.handle(channel, (event, ...args: unknown[]) =>
          handleDesktopLocalHostRequest(
            requestSource(event),
            action as DesktopLocalHostAction,
            args,
            activeLocalPlugins,
          ),
        );
    const companionChannels = { ...DESKTOP_COMPANION_IPC, ...DESKTOP_COMPANION_AGENT_IPC };
    for (const action of Object.keys(companionChannels) as (keyof typeof companionChannels)[]) {
      if (action === 'changed' || action === 'deploymentChoiceChanged') continue;
      ipcMain.handle(companionChannels[action], (event, ...args: unknown[]) => {
        const { source, frame } = requestWithFrame(event);
        if (
          action === 'getDeploymentChoice' ||
          action === 'setDeploymentChoice' ||
          action === 'completeAgentSetup' ||
          action === 'completeLocalWorkspaceSetup' ||
          action === 'completeLocalVoiceSetup'
        )
          return handleDeploymentRequest(source, action, args, activeDeployment, activeCompanion);
        return handleDesktopCompanionRequest(source, action, args, activeCompanion, () => {
          const current = requestWithFrame(event);
          return (
            current.frame === frame &&
            current.source.role === source.role &&
            isTrustedPetSource(current.source)
          );
        });
      });
    }
    for (const action of ['snapshot', 'save'] as const)
      ipcMain.handle(DESKTOP_PRESENTATION_IPC[action], (event, ...args: unknown[]) =>
        handleDesktopPresentationRequest(requestSource(event), action, args, activeLocal),
      );
    for (const [action, channel] of Object.entries(PRESENTATION_IPC))
      if (!['changed', 'appearanceRequested'].includes(action))
        ipcMain.handle(channel, (event, ...args: unknown[]) =>
          handlePresentationRequest(
            requestSource(event),
            action as 'snapshot' | 'publish' | 'setAppearance' | 'completeAppearance',
            args,
            presentation,
          ),
        );
    speech = new SharedSpeechController(
      activeCompanion,
      new SharedSpeechHost(activeHost),
      () => {
        const contents = petWebContents();
        return contents?.getURL() === petUrl ? contents.mainFrame : null;
      },
      () => broadcast(DESKTOP_SPEECH_IPC.changed),
      (frame, event, payload) => {
        const contents = petWebContents();
        if (contents && contents.mainFrame === frame && contents.getURL() === petUrl)
          contents.send(DESKTOP_SPEECH_IPC.audio, event, payload);
      },
      async () => {
        if (!preferences?.soundEnabled) throw new KernelFault('not-ready');
        return preferences.speechVolume;
      },
    );
    const activeSpeech = speech;
    const setPlaybackEnabled: Parameters<typeof handleDesktopSpeechRequest>[6] = async (
      source,
      targetSession,
      enabled,
    ) => {
      const entry = activeHost.manager.get({
        pluginId: SPEECH_FEATURE_PLUGIN_ID,
        instanceId: 'default',
      });
      if (!entry) throw new KernelFault('not-ready');
      const changed = await plugins.handle(
        source,
        [{ owner: entry.owner, action: enabled ? 'enable' : 'disable' }],
        targetSession.isCurrent,
      );
      if (!changed.ok) return changed;
      if (changed.value.operationError) return { ok: false, error: changed.value.operationError };
      await activeSpeech.refreshSource();
      if (!(await targetSession.isCurrent())) throw new KernelFault('stale-owner');
      return activeSpeech.getState();
    };
    let settingSpeechEnabled = false;
    for (const [action, channel] of Object.entries(DESKTOP_SPEECH_IPC))
      if (!['changed', 'audio'].includes(action))
        ipcMain.handle(channel, async (event, ...args: unknown[]) => {
          const { source, frame } = requestWithFrame(event);
          const result = await handleDesktopSpeechRequest(
            source,
            frame,
            action as DesktopSpeechAction,
            args,
            activeSpeech,
            activeCompanion,
            setPlaybackEnabled,
            async (source, target, enabled) => {
              if (settingSpeechEnabled) throw new KernelFault('conflict');
              settingSpeechEnabled = true;
              try {
                const service = await target.setEnabled(enabled);
                if (!service.ok) return service;
                const playback = await setPlaybackEnabled(source, target, enabled);
                if (!playback.ok) return playback;
                if (playback.value.source !== (enabled ? 'ready' : 'disabled'))
                  throw new KernelFault('not-ready');
                return service;
              } finally {
                settingSpeechEnabled = false;
                broadcast(DESKTOP_SPEECH_IPC.changed);
              }
            },
          );
          if (result.ok && action === 'saveTtsProvider') broadcast(DESKTOP_SPEECH_IPC.changed);
          return result;
        });
    ipcMain.handle(CONSOLE_IPC.snapshot, (event, ...args: unknown[]) =>
      handleConsoleRequest(sourceFor(event, settings.current, consoleUrl), args, consoleView),
    );
    ipcMain.handle(CONSOLE_IPC.open, (event, ...args: unknown[]) =>
      handleSettingsOpenRequest(
        sourceFor(event, window, petUrl),
        args,
        () => settings.open(),
        (request) => {
          const target = settings.current;
          if (!target || target.isDestroyed()) throw new Error('Settings unavailable');
          target.webContents.send(CONSOLE_IPC.navigate, request);
        },
        (view) => hasSidebarSettingsSection(activeHost, view),
      ),
    );
    ipcMain.handle(CONSOLE_IPC.stopAll, (event, ...args: unknown[]) =>
      handleConsoleRequest(sourceFor(event, settings.current, consoleUrl), args, () => {
        stopSpeech();
        return activeHost.status();
      }),
    );
    ipcMain.handle(CONSOLE_IPC.pluginAction, async (event, ...args: unknown[]) => {
      const result = await plugins.handle(sourceFor(event, settings.current, consoleUrl), args);
      if (result.ok) {
        await activeCompanion.initialize();
        await syncDeployment();
        await activeLocal.refresh();
        securityChanged();
      }
      return result;
    });
    for (const [channel, action] of [
      [CONSOLE_IPC.inspectConfig, 'inspect'],
      [CONSOLE_IPC.saveConfig, 'save'],
    ] as const)
      ipcMain.handle(channel, (event, ...args: unknown[]) =>
        handleConsoleConfigRequest(
          sourceFor(event, settings.current, consoleUrl),
          action,
          args,
          activeHost,
        ),
      );
    for (const [channel, action] of [
      [CONSOLE_IPC.security, 'get'],
      [CONSOLE_IPC.trust, 'trust'],
      [CONSOLE_IPC.preset, 'preset'],
      [CONSOLE_IPC.approval, 'approval'],
      [CONSOLE_IPC.audit, 'audit'],
      [CONSOLE_IPC.restoreBuiltin, 'restore'],
    ] as const)
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        const result = await security.handle(
          sourceFor(event, settings.current, consoleUrl),
          action,
          args,
        );
        await activeCompanion.initialize();
        await syncDeployment();
        return result;
      });
    activeHost.approvals.subscribe(securityChanged);
    const status = new HostStatusRequests(() => activeHost.status());
    ipcMain.handle(HOST_IPC.status, (event, ...args: unknown[]) =>
      status.handle(sourceFor(event, window, petUrl), HOST_IPC.status, args),
    );
    for (const channel of [
      PET_IPC.snapshot,
      PET_IPC.interaction,
      PET_IPC.dragStart,
      PET_IPC.dragEnd,
      PET_IPC.walkTo,
      PET_IPC.stopWalk,
      PET_IPC.preview,
      PET_IPC.quit,
    ])
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        const currentPet = pet;
        if (!currentPet) return { ok: false, error: 'unavailable' };
        const now = performance.now();
        if (now - petBudgetStart >= 1000) {
          petBudgetStart = now;
          petRequests = 0;
        }
        if (++petRequests > 240) return { ok: false, error: 'unavailable' };
        return handlePetRequest(sourceFor(event, window, petUrl), channel, args, {
          getSnapshot: () => currentPet.getSnapshot(),
          setInteraction: (value) => currentPet.setInteraction(value),
          beginDrag: () => {
            if (preferences?.draggable !== false) currentPet.beginDrag();
          },
          endDrag: () => currentPet.endDrag(),
          walkTo: (target, speed) => currentPet.walkTo(target, speed),
          stopWalk: () => currentPet.stopWalk(),
          setState: (value) => currentPet.setState(value),
          quit: () => {
            app.quit();
          },
        });
      });
    await activeLocal.refresh();
    const initialPreferences = preferences ?? APPLICATION_DEFAULTS;
    pet = createPetWindow(
      {
        preloadPath: preload,
        rendererPath: petEntry,
        onSnapshot: (snapshot: PetSnapshot) => petWebContents()?.send(PET_IPC.changed, snapshot),
        onCursor: (point) => sendPetCursor(petWebContents(), petUrl, point),
        onGaze: (gaze) => sendPetGaze(petWebContents(), petUrl, gaze),
        onGroundedPosition: saveGroundedPosition,
        shouldShowOnReady: () => preferences?.visible !== false,
      },
      {
        savedPosition: loadPetPosition(),
        footInsetDip: footInsetDip(initialPreferences, avatars.list().packs),
      },
    );
    if (!(pet.window instanceof BrowserWindow)) throw new Error('Invalid pet window');
    window = pet.window;
    applyPetWindowPreferences(initialPreferences, avatars);
    watchVoiceOwner(window);
    let speechFrame = window.webContents.mainFrame;
    window.webContents.on('did-navigate', () => {
      speech?.ownerGone(speechFrame);
      const contents = petWebContents();
      if (contents) speechFrame = contents.mainFrame;
      refreshSpeech();
    });
    window.webContents.on('render-process-gone', () => speech?.ownerGone(speechFrame));
    window.webContents.once('destroyed', () => speech?.ownerGone(speechFrame));
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-redirect', (event) => event.preventDefault());
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    await settings.open(false);
    await speech.refreshSource();
    syncPet();
    tray = createDemoTray({
      stopLabel: '停止本地播放',
      showPet: () => {
        void showPetFromTray(local, syncPet).catch((error) =>
          console.error('Pet visibility restore failed', error),
        );
      },
      showSettings: () => {
        void settings.open();
      },
      stop: () => {
        stopSpeech();
      },
      quit: () => app.quit(),
    });
    if (!quitting) {
      await syncDeployment();
      void activeLocalPlugins
        .initialize()
        .catch(() => console.error('Local plugin host attach failed'));
    }
  })
  .catch(() => {
    console.error('Shared desktop startup failed');
    void quit(1);
  });
function webContentsFor(senderId: number) {
  const petContents = petWebContents();
  if (petContents?.id === senderId) return petContents;
  const target = settings.current;
  if (target && !target.isDestroyed() && target.webContents.id === senderId)
    return target.webContents;
  throw new Error('Window unavailable');
}
app.on('second-instance', () => {
  void startup.then(() => settings.open());
});
if (process.argv.includes('--show-settings')) void startup.then(() => settings.open());
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  event.preventDefault();
  void quit();
});
