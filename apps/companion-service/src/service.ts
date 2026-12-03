import { mkdir, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeError,
  QQ_CODEC_PLUGIN_ID,
  QQ_OFFICIAL_PLUGIN_ID,
  QQ_ONEBOT_PLUGIN_ID,
  LOCAL_HOST_BRIDGE_PLUGIN_ID,
  type JsonObject,
  type PluginManifest,
  type QQInputReceipt,
  type KernelError,
} from '@pet/contracts';
import { validateManifest } from '@pet/contracts/validation';
import {
  CredentialBroker,
  FileCiphertextStore,
  FileConfigStore,
  KernelFault,
  SecretRedactor,
  type SecretCipher,
} from '@pet/host-kernel';
import { definePlugin } from '@pet/plugin-sdk';
import stateDefinition from '@pet/state-sqlite';
import { createCloudExecPlugin, parseConfig as parseExecutionConfig } from '@pet/cloud-exec';
import textDefinition from '@pet/text-client';
import { createCorticoPlugin, type ResponseClient } from '@pet/harness-cortico';
import {
  createMagpieConnectionPlugin,
  createMagpieImageProvider,
  createMagpieNativeProvider,
  describeMagpieConfig,
} from '@pet/model-connection-magpie';
import { createManualConnectionPlugin, describeManualConfig } from '@pet/model-connection-manual';
import { createSkillFilesystemPlugin } from '@pet/skill-filesystem';
import { createAgentToolsPlugin } from '@pet/agent-tools';
import { createAvatarToolsPlugin, type AvatarInstallPort } from '@pet/tool-avatar';
import {
  CompanionPluginHost,
  CompanionRuntime,
  companionHostDefinition,
  companionHostManifest,
  COMPANION_HOST_ID,
  documentExecutionDefinition,
  documentExecutionManifest,
  documentExecutionProvider,
  createFixturePlugin,
  fixtureManifest,
  createFixtureModelPlugin,
  describeFixtureModel,
  fixtureModelManifest,
  FIXTURE_MODEL_CONNECTION,
  MAGPIE_CONNECTION,
  type ModelConnectionPortsFor,
  type ModelConnectionRegistration,
  type ServicePluginRegistration,
} from '@pet/companion-runtime';
import { createMagpieAsrPlugin, parseMagpieAsrSettings } from '@pet/asr-magpie';
import { createSharedVoicePlugin } from '@pet/shared-voice';
import { type VoiceAsrRegistration, type VoiceAsrPortsFor } from '@pet/companion-runtime';
import { ModelConnectionController } from './model-controller.js';
import { VoiceController } from './voice-controller.js';
import { createMagpieSpeechPlugin, parseMagpieSpeechSettings } from '@pet/tts-magpie';
import { createSharedSpeechPlugin } from '@pet/shared-speech';
import type { SpeechTtsRegistration, SpeechTtsPortsFor } from '@pet/companion-runtime';
import { SpeechController } from './speech-controller.js';
import { serveText, type TextService } from './server.js';
import { createSharedQQPlugin } from '@pet/shared-qq';
import { createOfficialQqPlugin } from '@pet/qq-official';
import { createOneBotQqPlugin } from '@pet/qq-onebot';
import {
  createQqMediaCodecPlugin,
  parseCodecConfig,
  type CodecImagePin,
} from '@pet/qq-media-codec';
import { createMagpieConnectionPlugin as createQQJudgePlugin } from '@pet/qq-participation-magpie';
import { QQController, type QQControllerOptions } from './qq-controller.js';
import { QQIngress } from './qq-ingress.js';
import { QQJudgeController } from './qq-judge.js';
import { createQQJudgeNativeProvider } from './qq-judge-native.mjs';
import { QQAudio } from './qq-audio.js';
import { createMaterialStore, type HostMaterialStore } from './material-store.js';
import { createReplyMaterialResolver } from './reply-materials.js';
import { qqGroupSettings } from './qq-policy.js';
import { createQQMediaTransfer, type QQMediaTransfer } from './qq-media-transfer.js';
import { QQDeliveryController } from './qq-delivery.js';
import { createQQDeliverySource } from '@pet/local-host';
import { createLocalHostBridgePlugin } from '@pet/local-host-bridge';
import { QQLocalHostController } from './qq-local-host.js';
import { QQRemoteDelivery } from './qq-remote-delivery.js';
import { AgentController } from './agent-controller.js';
import { createCloudShellExecutor } from './agent-shell.js';

export interface CompanionServiceOptions {
  readonly dataDirectory: string;
  readonly token: string;
  readonly hostname?: string;
  readonly port?: number;
  readonly publicOrigin?: string;
  readonly projectRoot?: string;
  readonly image?: string;
  /** Trusted local composition selected by the desktop-owned service entry. */
  readonly desktopOwned?: boolean;
  readonly mode?: 'scripted' | 'model';
  readonly model?: string;
  readonly modelBaseUrl?: string;
  readonly modelApiKey?: string;
  readonly secretCipher?: SecretCipher;
  /** Set by the desktop-owned Agent launcher, or by an isolated service fixture. */
  readonly magpieHandoffPath?: string;
  readonly magpieSettingsPath?: string;
  readonly builtinSkillsDir?: string;
  readonly userSkillsDir?: string;
  readonly installAvatar?: AvatarInstallPort;
  /** Explicit synthetic composition seam, not proof of a live model connection. */
  readonly client?: ResponseClient;
  readonly connectionPlugins?: readonly ((
    portsFor: ModelConnectionPortsFor,
  ) => ModelConnectionRegistration)[];
  readonly voicePlugins?: readonly ((portsFor: VoiceAsrPortsFor) => VoiceAsrRegistration)[];
  readonly speechPlugins?: readonly ((portsFor: SpeechTtsPortsFor) => SpeechTtsRegistration)[];
  /** Host-only controlled composition seams; these are not Web configuration fields. */
  readonly qqController?: QQControllerOptions;
  readonly codecPin?: CodecImagePin;
  readonly onQQInputReceipt?: (receipt: QQInputReceipt) => void;
  readonly name?: string;
  readonly persona?: string;
  readonly onError?: (error: unknown) => void;
}
export interface CompanionService {
  readonly url: string;
  readonly runtime: CompanionRuntime;
  readonly host: CompanionPluginHost;
  readonly models: ModelConnectionController;
  readonly agent: AgentController;
  readonly voice: VoiceController;
  readonly speech: SpeechController;
  readonly qq: QQController;
  readonly ingress: QQIngress;
  readonly audio: QQAudio;
  readonly materials: HostMaterialStore;
  readonly delivery: QQDeliveryController;
  readonly localHost: QQLocalHostController;
  readonly remoteDelivery: QQRemoteDelivery;
  close(): Promise<void>;
}
async function manifest(directory: string): Promise<PluginManifest> {
  const value: unknown = JSON.parse(await readFile(path.join(directory, 'plugin.json'), 'utf8'));
  const result = validateManifest(value);
  if (!result.ok) throw new KernelFault(result.error.code);
  return result.value;
}

export async function createCompanionService(
  options: CompanionServiceOptions,
): Promise<CompanionService> {
  if (options.modelApiKey !== undefined && !options.modelBaseUrl)
    throw new KernelFault('invalid-input');
  const root = options.projectRoot ?? fileURLToPath(new URL('../../../', import.meta.url));
  const data = path.resolve(options.dataDirectory);
  const directories = {
    runtime: path.join(root, 'packages/companion-runtime'),
    state: path.join(root, 'plugins/state-sqlite'),
    cloud: path.join(root, 'plugins/cloud-exec'),
    harness: path.join(root, 'plugins/harness-cortico'),
    text: path.join(root, 'plugins/text-client'),
    magpie: path.join(root, 'plugins/model-connection-magpie'),
    manual: path.join(root, 'plugins/model-connection-manual'),
    skills: path.join(root, 'plugins/skill-filesystem'),
    agentTools: path.join(root, 'plugins/agent-tools'),
    avatarTools: path.join(root, 'plugins/tool-avatar'),
    voice: path.join(root, 'plugins/shared-voice'),
    asr: path.join(root, 'plugins/asr-magpie'),
    speech: path.join(root, 'plugins/shared-speech'),
    tts: path.join(root, 'plugins/tts-magpie'),
    qq: path.join(root, 'plugins/shared-qq'),
    qqOfficial: path.join(root, 'plugins/qq-official'),
    qqOnebot: path.join(root, 'plugins/qq-onebot'),
    qqJudge: path.join(root, 'plugins/qq-participation-magpie'),
    qqCodec: path.join(root, 'plugins/qq-media-codec'),
    localHost: path.join(root, 'plugins/local-host-bridge'),
  };
  const [
    stateManifest,
    cloudManifest,
    harnessManifest,
    textManifest,
    magpieManifest,
    manualManifest,
    skillManifest,
    agentToolsManifest,
    avatarToolsManifest,
    voiceManifest,
    asrManifest,
    speechManifest,
    ttsManifest,
    qqManifest,
    qqOfficialManifest,
    qqOnebotManifest,
    qqJudgeManifest,
    qqCodecManifest,
    localHostManifest,
  ] = await Promise.all([
    manifest(directories.state),
    manifest(directories.cloud),
    manifest(directories.harness),
    manifest(directories.text),
    manifest(directories.magpie),
    manifest(directories.manual),
    manifest(directories.skills),
    manifest(directories.agentTools),
    manifest(directories.avatarTools),
    manifest(directories.voice),
    manifest(directories.asr),
    manifest(directories.speech),
    manifest(directories.tts),
    manifest(directories.qq),
    manifest(directories.qqOfficial),
    manifest(directories.qqOnebot),
    manifest(directories.qqJudge),
    manifest(directories.qqCodec),
    manifest(directories.localHost),
  ]);
  const rawCodecLock: unknown = JSON.parse(
    await readFile(path.join(directories.qqCodec, 'codec-image.lock.json'), 'utf8'),
  );
  if (!rawCodecLock || typeof rawCodecLock !== 'object' || Array.isArray(rawCodecLock))
    throw new KernelFault('invalid-input');
  const codecLock = rawCodecLock as Record<string, unknown>;
  const codecPin = parseCodecConfig({
    imageId: String(codecLock['imageId']),
    manifestSha256: String(codecLock['manifestSha256']),
  });
  const hostDataDirectory = path.join(data, 'plugin-data', COMPANION_HOST_ID);
  const documentWork =
    options.desktopOwned === true && process.platform === 'win32' && process.arch === 'x64';
  const documentDataDirectory = path.join(data, 'plugin-data', documentExecutionManifest.id);
  const artifactRoots = new Map([
    [cloudManifest.id, path.join(data, 'plugin-data', cloudManifest.id, 'jobs')],
    [documentExecutionManifest.id, documentDataDirectory],
  ]);
  const configRoot = path.join(data, 'configuration');
  await mkdir(configRoot, { recursive: true, mode: 0o700 });
  const configStore = new FileConfigStore(configRoot);
  const redactor = new SecretRedactor();
  if (options.token) redactor.add(options.token);
  const imageProvider = createMagpieImageProvider({
    ...(options.magpieSettingsPath ? { settingsPath: options.magpieSettingsPath } : {}),
    redactor,
  });
  const savedProfile = await configStore.read({
    pluginId: COMPANION_HOST_ID,
    instanceId: 'default',
  });
  const savedDisabled = savedProfile ? savedProfile.data['disabledPlugins'] : [];
  if (
    !Array.isArray(savedDisabled) ||
    !savedDisabled.every((id): id is string => typeof id === 'string') ||
    (savedProfile && savedProfile.schemaVersion !== companionHostManifest.config?.version)
  )
    throw new KernelFault('not-ready');
  const disabled = new Set(savedDisabled);
  const savedExecution = await configStore.read({
    pluginId: cloudManifest.id,
    instanceId: 'default',
  });
  const savedImage = savedExecution?.data['image'];
  if (
    savedExecution?.data['workspaceDirectory'] !== undefined &&
    savedExecution.data['workspaceDirectory'] !== 'jobs'
  )
    throw new KernelFault('conflict');
  const executionEnabled =
    !disabled.has(cloudManifest.id) &&
    Boolean(
      options.image ??
      (typeof savedImage === 'string' && savedImage !== 'unconfigured' ? savedImage : undefined),
    );
  let runtime: CompanionRuntime | undefined;
  let host: CompanionPluginHost | undefined;
  let http: TextService | undefined;
  let models: ModelConnectionController | undefined;
  let modelCredentials: CredentialBroker | undefined;
  let agent: AgentController | undefined;
  let voice: VoiceController | undefined;
  let speech: SpeechController | undefined;
  let qq: QQController | undefined;
  let judge: QQJudgeController | undefined;
  let ingress: QQIngress | undefined;
  let audio: QQAudio | undefined;
  let materials: HostMaterialStore | undefined;
  let mediaTransfer: QQMediaTransfer | undefined;
  let delivery: QQDeliveryController | undefined;
  let localHost: QQLocalHostController | undefined;
  let remoteDelivery: QQRemoteDelivery | undefined;
  let offTerminal: (() => void) | undefined;
  const cleanup = async (): Promise<void> => {
    let failure: unknown;
    for (const close of [
      () => offTerminal?.(),
      () => http?.close(),
      () => agent?.close(),
      () => localHost?.close(),
      () => ingress?.close(),
      () => delivery?.close(),
      () => remoteDelivery?.close(),
      () => mediaTransfer?.close(),
      () => audio?.close(),
      () => qq?.close(),
      () => judge?.close(),
      () => speech?.close(),
      () => voice?.close(),
      () => runtime?.close(),
      () => materials?.close(),
      () => models?.close(),
      async () => {
        modelCredentials?.dispose();
        await modelCredentials?.drainUses();
        await modelCredentials?.drainWrites();
      },
      () => host?.close(),
    ]) {
      try {
        await close();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  };
  const requireLocalHost = (): QQLocalHostController => {
    if (!localHost) throw new KernelFault('not-ready');
    return localHost;
  };
  const requireQQ = (): QQController => {
    if (!qq) throw new KernelFault('not-ready');
    return qq;
  };
  const requireJudge = (): QQJudgeController => {
    if (!judge) throw new KernelFault('not-ready');
    return judge;
  };
  const requireAudio = (): QQAudio => {
    if (!audio) throw new KernelFault('not-ready');
    return audio;
  };
  const requireSpeech = (): SpeechController => {
    if (!speech) throw new KernelFault('not-ready');
    return speech;
  };
  const requireVoice = (): VoiceController => {
    if (!voice) throw new KernelFault('not-ready');
    return voice;
  };
  const requireRuntime = (): CompanionRuntime => {
    if (!runtime) throw new KernelFault('not-ready');
    return runtime;
  };
  const requireModels = (): ModelConnectionController => {
    if (!models) throw new KernelFault('not-ready');
    return models;
  };
  const requireAgent = (): AgentController => {
    if (!agent) throw new KernelFault('not-ready');
    return agent;
  };
  const portsFor: ModelConnectionPortsFor = (context) =>
    requireModels().connections.portsFor(context);
  const manualPorts: ModelConnectionPortsFor = (context) => {
    const ports = portsFor(context);
    return {
      ...ports,
      bind(binding) {
        const { model, client } = binding;
        if (model.length <= 128) return ports.bind(binding);
        // Manual providers have a wider wire ID than Cortico's local model label.
        return ports.bind({
          model: 'manual-' + createHash('sha256').update(model).digest('hex'),
          client: {
            respond: (request, options) => client.respond({ ...request, model }, options),
          },
        });
      },
    };
  };
  const corticoKey = `${harnessManifest.id}/cortico`;
  const fixtureKey = `${fixtureManifest.id}/fixture`;
  const profileOverrides: JsonObject = {};
  if (options.desktopOwned && !savedProfile) {
    profileOverrides['disabledPlugins'] = [voiceManifest.id, speechManifest.id];
  }
  if (options.name !== undefined) profileOverrides['name'] = options.name;
  if (options.persona !== undefined) profileOverrides['persona'] = options.persona;
  if (!options.desktopOwned && options.mode !== undefined)
    profileOverrides['modelMode'] = options.mode;
  if (options.client) profileOverrides['modelConnection'] = FIXTURE_MODEL_CONNECTION;
  const magpieOverrides: JsonObject = {};
  if (options.model !== undefined) magpieOverrides['model'] = options.model;
  if (options.modelBaseUrl !== undefined) {
    magpieOverrides['baseUrl'] = options.modelBaseUrl;
    let endpoint: URL;
    try {
      endpoint = new URL(options.modelBaseUrl);
    } catch {
      throw new KernelFault('invalid-input');
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
      magpieOverrides['authMode'] = 'gateway-key';
  }
  if (options.modelApiKey !== undefined) magpieOverrides['authMode'] = 'gateway-key';
  const fixtureModel = options.model ?? 'connection-fixture';
  const magpieDefinition = createMagpieConnectionPlugin(portsFor, imageProvider);
  const manualDefinition = createManualConnectionPlugin(manualPorts);
  const connections: ModelConnectionRegistration[] = [
    {
      manifest: magpieManifest,
      directory: directories.magpie,
      preset: 'allow',
      enabled: false,
      hostCredentials: ['model-api-key'],
      definition: definePlugin({
        activate(context) {
          // Image generation can be active independently of the selected text connector.
          return magpieDefinition.activate(
            requireModels().bindMagpieActivation(context.signal)
              ? context
              : { ...context, config: { ...context.config, model: '' } },
          );
        },
      }),
      connection: {
        providerId: 'magpie',
        describeConfig: describeMagpieConfig,
        nativeProvider: createMagpieNativeProvider,
      },
      ...(Object.keys(magpieOverrides).length ? { config: magpieOverrides } : {}),
    },
    {
      manifest: manualManifest,
      directory: directories.manual,
      preset: 'allow',
      enabled: false,
      hostCredentials: ['model-api-key'],
      definition: definePlugin({
        activate(context) {
          return manualDefinition.activate(
            requireModels().isApplyingManual()
              ? context
              : { ...context, config: { ...context.config, activeModelId: null } },
          );
        },
      }),
      connection: { providerId: 'manual', describeConfig: describeManualConfig },
    },
    {
      manifest: fixtureModelManifest,
      directory: directories.runtime,
      preset: 'allow',
      enabled: false,
      definition: createFixtureModelPlugin(portsFor, options.client, fixtureModel),
      connection: {
        providerId: 'fixture',
        describeConfig: (config) => describeFixtureModel(config, fixtureModel),
      },
    },
    {
      manifest: qqJudgeManifest,
      directory: directories.qqJudge,
      preset: 'allow',
      enabled: false,
      hostCredentials: ['model-api-key'],
      definition: createQQJudgePlugin(portsFor),
      connection: {
        providerId: 'magpie',
        purpose: 'qq-participation',
        describeConfig: describeMagpieConfig,
        nativeProvider: createQQJudgeNativeProvider,
      },
    },
    ...(options.connectionPlugins ?? []).map((create) => create(portsFor)),
  ];
  const asrPortsFor: VoiceAsrPortsFor = (context) => requireVoice().providers.portsFor(context);
  const asrRegistrations: VoiceAsrRegistration[] = [
    {
      manifest: asrManifest,
      directory: directories.asr,
      preset: 'allow',
      enabled: !disabled.has(asrManifest.id),
      hostCredentials: ['asr-api-key'],
      definition: createMagpieAsrPlugin(asrPortsFor),
      asr: {
        providerId: 'magpie',
        label: 'Magpie',
        synthetic: false,
        parseConfig: parseMagpieAsrSettings,
      },
    },
    ...(options.voicePlugins ?? []).map((create) => create(asrPortsFor)),
  ];
  const speechPortsFor: SpeechTtsPortsFor = (context) =>
    requireSpeech().providers.portsFor(context);
  const speechRegistrations: SpeechTtsRegistration[] = [
    {
      manifest: ttsManifest,
      directory: directories.tts,
      preset: 'allow',
      enabled: !disabled.has(ttsManifest.id),
      hostCredentials: ['tts-api-key'],
      definition: createMagpieSpeechPlugin(speechPortsFor),
      tts: {
        providerId: 'magpie',
        label: 'Magpie',
        synthetic: false,
        parseConfig: parseMagpieSpeechSettings,
      },
    },
    ...(options.speechPlugins ?? []).map((create) => create(speechPortsFor)),
  ];
  const registrations: ServicePluginRegistration[] = [
    {
      manifest: companionHostManifest,
      directory: directories.runtime,
      definition: companionHostDefinition,
      preset: 'allow',
      enabled: true,
      protected: true,
      dataDirectory: hostDataDirectory,
      ...(Object.keys(profileOverrides).length ? { config: profileOverrides } : {}),
    },
    {
      manifest: stateManifest,
      directory: directories.state,
      definition: stateDefinition,
      preset: 'allow',
      enabled: !disabled.has(stateManifest.id),
      dataDirectory: path.join(data, 'state'),
    },
    {
      manifest: cloudManifest,
      directory: directories.cloud,
      definition: createCloudExecPlugin({
        readMaterial: (request, consume) => requireRuntime().readWorkMaterial(request, consume),
      }),
      preset: 'allow',
      enabled: executionEnabled,
      initialConfig: { image: 'unconfigured', workspaceDirectory: 'jobs' },
      ...(options.image !== undefined ? { config: { image: options.image } } : {}),
      dataDirectory: path.join(data, 'plugin-data', cloudManifest.id),
    },
    ...(documentWork
      ? [
          {
            manifest: documentExecutionManifest,
            directory: directories.runtime,
            definition: documentExecutionDefinition,
            preset: 'allow' as const,
            enabled: !disabled.has(documentExecutionManifest.id),
            dataDirectory: documentDataDirectory,
          },
        ]
      : []),
    {
      manifest: harnessManifest,
      directory: directories.harness,
      preset: 'allow',
      enabled: false,
      definition: definePlugin({
        async activate(context) {
          const current = requireRuntime();
          const profile = await current.profile();
          const foreground = await requireModels().foreground(context.owner);
          return createCorticoPlugin(
            {
              name: profile.name,
              persona: profile.persona,
              profileRevision: profile.revision,
              documentWork,
              supportsImages: await current.modelSupportsImages(),
              ...(agent?.tools.listTools().length ? { rounds: { soft: 24, hard: 36 } } : {}),
              ...foreground,
            },
            current.harnessPorts(corticoKey, profile),
          ).activate(context);
        },
      }),
    },
    {
      manifest: fixtureManifest,
      directory: directories.runtime,
      preset: 'allow',
      enabled: false,
      definition: definePlugin({
        async activate(context) {
          const current = requireRuntime();
          return createFixturePlugin(
            current.harnessPorts(fixtureKey, await current.profile()),
          ).activate(context);
        },
      }),
    },
    {
      manifest: textManifest,
      directory: directories.text,
      definition: textDefinition,
      preset: 'allow',
      enabled: !disabled.has(textManifest.id),
    },
    ...connections,
    {
      manifest: skillManifest,
      directory: directories.skills,
      preset: 'allow',
      enabled: false,
      definition: definePlugin({
        async activate(context) {
          const current = requireAgent();
          context.effect(() => current.registerSkillRead());
          return createSkillFilesystemPlugin({
            userSkillsDir: current.userSkillsDir,
            builtinSkillsDir: current.builtinSkillsDir,
          }).activate(context);
        },
      }),
    },
    {
      manifest: agentToolsManifest,
      directory: directories.agentTools,
      preset: 'allow',
      enabled: false,
      definition: definePlugin({
        activate(context) {
          const current = requireAgent();
          return createAgentToolsPlugin(current.toolPorts, current.tools).activate(context);
        },
      }),
    },
    {
      manifest: avatarToolsManifest,
      directory: directories.avatarTools,
      preset: 'allow',
      enabled: false,
      definition: definePlugin({
        activate(context) {
          const provider = requireModels().imageProvider;
          return createAvatarToolsPlugin(
            {
              ...(provider ? { imageProvider: provider } : {}),
              ...(options.installAvatar ? { installAvatar: options.installAvatar } : {}),
            },
            requireAgent().tools,
          ).activate(context);
        },
      }),
    },
    {
      manifest: localHostManifest,
      directory: directories.localHost,
      preset: 'allow',
      enabled: false,
      definition: createLocalHostBridgePlugin((context) =>
        requireLocalHost().featurePorts(context),
      ),
    },
    {
      manifest: qqManifest,
      directory: directories.qq,
      preset: 'allow',
      enabled: false,
      definition: createSharedQQPlugin((context) => requireQQ().featurePorts(context)),
    },
    {
      manifest: qqOfficialManifest,
      directory: directories.qqOfficial,
      preset: 'allow',
      enabled: false,
      hostCredentials: ['qq-official-app-secret'],
      definition: definePlugin({
        async activate(context) {
          const controller = requireQQ();
          await controller.prepareSource(context);
          return createOfficialQqPlugin((source) => controller.officialPorts(source)).activate(
            context,
          );
        },
      }),
    },
    {
      manifest: qqOnebotManifest,
      directory: directories.qqOnebot,
      preset: 'allow',
      enabled: false,
      hostCredentials: ['qq-onebot-access-token'],
      definition: definePlugin({
        async activate(context) {
          const controller = requireQQ();
          await controller.prepareSource(context);
          return createOneBotQqPlugin((source) => controller.onebotPorts(source)).activate(context);
        },
      }),
    },
    {
      manifest: qqCodecManifest,
      directory: directories.qqCodec,
      preset: 'allow',
      enabled: false,
      initialConfig: { imageId: codecPin.imageId, manifestSha256: codecPin.manifestSha256 },
      ...(options.codecPin
        ? {
            config: {
              imageId: options.codecPin.imageId,
              manifestSha256: options.codecPin.manifestSha256,
            },
          }
        : {}),
      definition: createQqMediaCodecPlugin((context) => requireAudio().codecPorts(context)),
    },
    {
      manifest: voiceManifest,
      directory: directories.voice,
      preset: 'allow',
      enabled: false,
      definition: createSharedVoicePlugin((context) => requireVoice().featurePorts(context)),
    },
    {
      manifest: speechManifest,
      directory: directories.speech,
      preset: 'allow',
      enabled: false,
      definition: createSharedSpeechPlugin((context) => requireSpeech().featurePorts(context)),
    },
    ...speechRegistrations.map((registration) => ({
      ...registration,
      enabled: false,
      definition: definePlugin({
        async activate(context) {
          await requireSpeech().providerPorts(context);
          return registration.definition.activate(context);
        },
      }),
    })),
    ...asrRegistrations.map((registration) => ({
      ...registration,
      enabled: false,
      definition: definePlugin({
        async activate(context) {
          await requireVoice().providerPorts(context);
          return registration.definition.activate(context);
        },
      }),
    })),
  ];
  try {
    host = await CompanionPluginHost.create({
      dataDirectory: data,
      plugins: registrations,
      changed: () => runtime?.notify(),
    });
    const execution = await host.configs.get({ pluginId: cloudManifest.id, instanceId: 'default' });
    if (!execution.ok) throw new KernelFault(execution.error.code);
    const executionConfig = parseExecutionConfig(execution.value.data);
    if (!executionConfig.ok) throw new KernelFault(executionConfig.error.code);
    const profile = await host.configs.get({ pluginId: COMPANION_HOST_ID, instanceId: 'default' });
    if (!profile.ok) throw new KernelFault(profile.error.code);
    runtime = new CompanionRuntime(host, {
      mode:
        options.desktopOwned || profile.value.data['modelMode'] === 'model' ? 'model' : 'scripted',
      statePluginId: stateManifest.id,
      stateProviderId: 'sqlite',
      executionPluginId: documentWork ? documentExecutionManifest.id : cloudManifest.id,
      executionProviderId: documentWork ? documentExecutionProvider : 'docker',
      documentWork,
      executionTimeoutMs: executionConfig.value.timeoutMs,
      optionalPluginIds: [QQ_OFFICIAL_PLUGIN_ID, QQ_ONEBOT_PLUGIN_ID],
      profileOverrides: {
        name: options.name !== undefined,
        persona: options.persona !== undefined,
      },
    });
    if (options.secretCipher) {
      const vaultRoot = path.join(data, 'vault');
      await mkdir(vaultRoot, { recursive: true, mode: 0o700 });
      const { permissions } = host;
      modelCredentials = new CredentialBroker({
        cipher: options.secretCipher,
        store: new FileCiphertextStore(vaultRoot),
        authorize: async (request) => {
          const result = await permissions.authorize(
            request.owner,
            request.taskId,
            { kind: 'credentials', keys: ['model-api-key'] },
            request.signal,
          );
          return result.ok ? result.value : null;
        },
        redactor,
      });
    }
    models = new ModelConnectionController(
      host,
      runtime,
      connections,
      (owner, baseUrl) => requireJudge().transport(owner, baseUrl),
      {
        handoff: options.magpieHandoffPath,
        'local-gateway': options.magpieSettingsPath,
      },
      options.desktopOwned,
      redactor,
      imageProvider,
      modelCredentials && { broker: modelCredentials, store: configStore },
    );
    runtime.setModelControls(models);
    if (options.modelApiKey && options.modelBaseUrl)
      await models.seedEnvironment(MAGPIE_CONNECTION, options.modelApiKey, options.modelBaseUrl);
    agent = await AgentController.open({
      root,
      data,
      host,
      runtime,
      models,
      redactor,
      desktopOwned: options.desktopOwned === true,
      shellSandbox: createCloudShellExecutor(
        host,
        cloudManifest.id,
        executionConfig.value.timeoutMs,
      ),
      ...(options.builtinSkillsDir ? { builtinSkillsDir: options.builtinSkillsDir } : {}),
      ...(options.userSkillsDir ? { userSkillsDir: options.userSkillsDir } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
    });
    runtime.setAgentHost(agent);
    for (const { id } of [skillManifest, agentToolsManifest, avatarToolsManifest])
      if (!disabled.has(id) && !host.isUnavailable(id)) await host.setEnabled(id, true);
    await models.initialize();
    if (options.magpieSettingsPath && host.isEnabled(magpieManifest.id))
      await models.readImageCatalog();
    await runtime.initialize();
    voice = new VoiceController(host, runtime, asrRegistrations);
    await voice.initialize();
    speech = new SpeechController(host, runtime, speechRegistrations);
    await speech.initialize();
    materials = await createMaterialStore({ directory: hostDataDirectory, host, state: runtime });
    speech.setCanonicalTextResolver(materials.resolvePetCanonicalText);
    audio = new QQAudio({ host, runtime, voice, speech, materials });
    qq = new QQController(host, runtime, models.connections, options.qqController);
    judge = new QQJudgeController(host, runtime, models.connections, qq.judgePolicyPorts());
    qq.setJudge(judge);
    mediaTransfer = createQQMediaTransfer({
      host,
      runtime,
      qq,
      materials,
      audio,
      producerForObservedFile: async (input, observation, materialId, access) => {
        const bridge = requireLocalHost();
        if ((await bridge.view()).selection.mode === 'remote-host')
          return bridge.observedFileProducer(input, observation, materialId, access);
        if (!mediaTransfer) throw new KernelFault('not-ready');
        return mediaTransfer.producerFromNativeObservation(input, observation, materialId, access);
      },
    });
    ingress = new QQIngress(host, runtime, qq, {
      judge,
      prepareMedia: mediaTransfer.prepareInput,
      prepareProducedMedia: mediaTransfer.prepareProducedInput,
      ...(options.onQQInputReceipt ? { onReceipt: options.onQQInputReceipt } : {}),
    });
    const bridgeHost = host;
    localHost = new QQLocalHostController({
      host,
      runtime,
      ingress,
      beforeRemoteListen: async () => {
        for (const id of [QQ_OFFICIAL_PLUGIN_ID, QQ_ONEBOT_PLUGIN_ID]) {
          if (bridgeHost.isEnabled(id)) await requireQQ().setPlugin(id, false, randomUUID());
        }
      },
    });
    const activeLocalHost = localHost;
    remoteDelivery = new QQRemoteDelivery({
      host,
      runtime,
      capture: (account) => activeLocalHost.capture(account),
    });
    const activeRemoteDelivery = remoteDelivery;
    localHost.setDeliveryHooks({
      authority: (peer, input) => activeRemoteDelivery.authority(peer, input),
      report: (peer, input) => activeRemoteDelivery.report(peer, input),
    });
    qq.setIngress(ingress.handlers);
    qq.setCodecStatusProvider(() => requireAudio().codecStatus());
    const activeMaterials = materials;
    const activeQQ = qq;
    const activeIngress = ingress;
    runtime.setInputPorts({
      resolveInput: activeMaterials.resolveInput,
      storeFullText: activeMaterials.storeFullText,
      grantForWorkResult: (origin) => activeIngress.grantForWorkResult(origin),
      conversationWindow: (origin) => {
        const audience = origin.audience;
        if (audience.kind !== 'qq-group') throw new KernelFault('invalid-input');
        const group = qqGroupSettings(
          activeQQ.policy().settings,
          audience.account,
          audience.groupId,
        );
        return { maxMessages: group.contextMessages, maxAgeMs: group.contextMaxAgeMs };
      },
      prepareWork: mediaTransfer.prepareWork,
      readWorkMaterial: async (request, access, consume) => {
        try {
          await activeMaterials.withMaterial(
            request.selection.materialId,
            access,
            async (reference, chunks) => {
              await consume({
                sizeBytes: reference.sizeBytes,
                sha256: reference.sha256,
                chunks,
                check: () => access.check(),
              });
            },
          );
          return { ok: true, value: null };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof KernelFault ? error.error : makeError('internal', false),
          };
        }
      },
      resolveReplyAttachment: createReplyMaterialResolver({
        host,
        runtime,
        materials,
        artifactRoots,
      }),
    });
    delivery = new QQDeliveryController({
      host,
      runtime,
      materials,
      audio,
      policy: async () => activeQQ.policy(),
      sourceFor: (account) => createQQDeliverySource(activeQQ.sourceFor(account)),
      executionFor: async (account) =>
        (await activeLocalHost.view()).selection.mode === 'service-local'
          ? { kind: 'service-local' }
          : activeRemoteDelivery.executionFor(account),
      allowOfficialProactive: async (grant) => {
        if (grant.origin.kind !== 'qq-proactive' || grant.origin.audience.kind !== 'qq-group')
          return false;
        await grant.check();
        const audience = grant.origin.audience;
        return qqGroupSettings(activeQQ.policy().settings, audience.account, audience.groupId)
          .proactive.enabled;
      },
      ...(options.onError ? { onError: (error: KernelError) => options.onError?.(error) } : {}),
    });
    const activeDelivery = delivery;
    offTerminal = runtime.onInputTerminal((event) => activeDelivery.enqueue(event));
    await qq.initialize();
    await judge.initialize();
    await localHost.initialize(!disabled.has(LOCAL_HOST_BRIDGE_PLUGIN_ID));
    runtime.setQQStatusProvider(() => activeQQ.status());
    if (!disabled.has(QQ_CODEC_PLUGIN_ID) && !host.isUnavailable(QQ_CODEC_PLUGIN_ID))
      await host.setEnabled(QQ_CODEC_PLUGIN_ID, true);
    http = await serveText({
      runtime,
      host,
      models,
      agent,
      voice,
      speech,
      qq,
      localHost,
      materials,
      token: options.token,
      clientPluginId: textManifest.id,
      clientDirectory: path.join(directories.text, 'dist'),
      artifactRoots,
      ...(options.hostname ? { hostname: options.hostname } : {}),
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
    });
    let closing: Promise<void> | undefined;
    return {
      url: http.url,
      host,
      runtime,
      models,
      agent,
      voice,
      speech,
      qq,
      ingress,
      audio,
      materials,
      delivery,
      localHost,
      remoteDelivery,
      close() {
        return (closing ??= cleanup());
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
