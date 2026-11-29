import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  makeError,
  isAvatarPromptVocab,
  isCompanionAudience,
  isCompanionMagpieSource,
  type DesktopCompanionBridge,
  type Result,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import { exactKeys, record } from '@pet/host-kernel';
import { isTrustedPetSource, type RequestSource } from './ipc-request.js';
import type { DesktopCompanionController } from './companion-client-controller.js';
import type { DeploymentAction } from './deployment-request.js';

export type DesktopCompanionAction = Exclude<
  keyof DesktopCompanionBridge,
  'version' | 'onChanged' | 'onDeploymentChoiceChanged' | DeploymentAction
>;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const denied = (code: Parameters<typeof makeError>[0]): Result<never> => ({
  ok: false,
  error: makeError(code, false),
});

/** A closed method table, exact current file frames and role checks precede all native I/O. */
export async function handleDesktopCompanionRequest(
  source: RequestSource,
  action: DesktopCompanionAction,
  args: readonly unknown[],
  controller: DesktopCompanionController,
): Promise<Result<unknown>> {
  if (!isTrustedPetSource(source)) return denied('permission-denied');
  if (
    (action === 'openWeb' || action === 'connect') &&
    source.role !== 'console' &&
    source.role !== 'pet'
  )
    return denied('permission-denied');
  if (
    ['reconnect', 'disconnect', 'saveProfile', 'upsertFact', 'forgetFact'].includes(action) &&
    source.role !== 'console'
  )
    return denied('permission-denied');
  if (action === 'getState')
    return args.length === 0 ? controller.getState() : denied('invalid-input');
  if (args.length !== 1) return denied('invalid-input');
  const checked = jsonPreflight(args[0]);
  const body = checked.ok ? record(checked.value) : null;
  if (!body) return denied('invalid-input');
  if (action === 'connect') {
    if (
      !exactKeys(body, ['expectedRevision', 'baseUrl', 'token']) ||
      !revision(body['expectedRevision']) ||
      typeof body['baseUrl'] !== 'string' ||
      typeof body['token'] !== 'string'
    )
      return denied('invalid-input');
    return controller.connect(
      {
        expectedRevision: body['expectedRevision'],
        baseUrl: body['baseUrl'],
        token: body['token'],
      },
      source.role === 'pet',
    );
  }
  if (!id(body['connectionId'])) return denied('invalid-input');
  const target = { connectionId: body['connectionId'] };
  if (action === 'readMagpieCatalog') {
    if (exactKeys(body, ['connectionId'])) return controller.readMagpieCatalog(target);
    if (!exactKeys(body, ['connectionId', 'source']) || !isCompanionMagpieSource(body['source']))
      return denied('invalid-input');
    return controller.readMagpieCatalog({ ...target, source: body['source'] });
  }
  if (
    [
      'reconnect',
      'disconnect',
      'refresh',
      'openWeb',
      'stopForeground',
      'readProfile',
      'readMemory',
    ].includes(action)
  ) {
    if (!exactKeys(body, ['connectionId'])) return denied('invalid-input');
    switch (action) {
      case 'reconnect':
        return controller.reconnect(target);
      case 'disconnect':
        return controller.disconnect(target);
      case 'refresh':
        return controller.refresh(target);
      case 'openWeb':
        return controller.openWeb(target);
      case 'stopForeground':
        return controller.stopForeground(target);
      case 'readMemory':
        return controller.readMemory(target);
      case 'readProfile':
        return controller.readProfile(target);
    }
  }
  if (action === 'saveProfile' || action === 'upsertFact' || action === 'forgetFact') {
    const command = record(body['command'] ?? null);
    if (!exactKeys(body, ['connectionId', 'command']) || !command) return denied('invalid-input');
    if (action === 'saveProfile') {
      if (
        !exactKeys(command, ['expectedProfileRevision', 'name', 'persona']) ||
        !revision(command['expectedProfileRevision']) ||
        typeof command['name'] !== 'string' ||
        typeof command['persona'] !== 'string'
      )
        return denied('invalid-input');
      return controller.saveProfile({
        ...target,
        command: {
          expectedProfileRevision: command['expectedProfileRevision'],
          name: command['name'],
          persona: command['persona'],
        },
      });
    }
    if (
      !exactKeys(command, [
        'commandId',
        'expectedMemoryRevision',
        'expectedFactRevision',
        'key',
        ...(action === 'upsertFact' ? ['value'] : []),
        ...(Object.hasOwn(command, 'audience') ? ['audience'] : []),
      ]) ||
      !id(command['commandId']) ||
      !revision(command['expectedMemoryRevision']) ||
      !revision(command['expectedFactRevision']) ||
      typeof command['key'] !== 'string' ||
      (Object.hasOwn(command, 'audience') && !isCompanionAudience(command['audience']))
    )
      return denied('invalid-input');
    const base = {
      ...(Object.hasOwn(command, 'audience') && isCompanionAudience(command['audience'])
        ? { audience: command['audience'] }
        : {}),
      commandId: command['commandId'],
      expectedMemoryRevision: command['expectedMemoryRevision'],
      expectedFactRevision: command['expectedFactRevision'],
      key: command['key'],
    };
    if (action === 'forgetFact') return controller.forgetFact({ ...target, command: base });
    if (typeof command['value'] !== 'string') return denied('invalid-input');
    return controller.upsertFact({ ...target, command: { ...base, value: command['value'] } });
  }
  if (action === 'sendMessage') {
    const avatarVocab = body['avatarVocab'];
    const hasAvatarVocab = Object.hasOwn(body, 'avatarVocab');
    if (
      !exactKeys(body, [
        'connectionId',
        'commandId',
        'text',
        ...(hasAvatarVocab ? ['avatarVocab'] : []),
      ]) ||
      !id(body['commandId']) ||
      typeof body['text'] !== 'string' ||
      (avatarVocab !== undefined && !isAvatarPromptVocab(avatarVocab))
    )
      return denied('invalid-input');
    return controller.sendMessage({
      ...target,
      commandId: body['commandId'],
      text: body['text'],
      ...(avatarVocab === undefined ? {} : { avatarVocab }),
    });
  }
  if (action === 'stopTask') {
    if (
      !exactKeys(body, ['connectionId', 'commandId', 'taskId']) ||
      !id(body['commandId']) ||
      !id(body['taskId'])
    )
      return denied('invalid-input');
    return controller.stopTask({ ...target, commandId: body['commandId'], taskId: body['taskId'] });
  }
  if (action === 'readTask') {
    if (!exactKeys(body, ['connectionId', 'taskId']) || !id(body['taskId']))
      return denied('invalid-input');
    return controller.readTask({ ...target, taskId: body['taskId'] });
  }
  if (action === 'saveArtifact') {
    if (!exactKeys(body, ['connectionId', 'artifactId']) || !id(body['artifactId']))
      return denied('invalid-input');
    return controller.saveArtifact({ ...target, artifactId: body['artifactId'] }, source.senderId);
  }
  if (action === 'saveMaterial') {
    if (!exactKeys(body, ['connectionId', 'materialId']) || !id(body['materialId']))
      return denied('invalid-input');
    return controller.saveMaterial({ ...target, materialId: body['materialId'] }, source.senderId);
  }
  if (action === 'saveModel' || action === 'testModel') {
    const command = record(body['command'] ?? null);
    const hasMagpie = command !== null && Object.hasOwn(command, 'magpie');
    if (
      source.role === 'pet' &&
      (command?.['connectorId'] !== COMPANION_MAGPIE_CONNECTOR_ID ||
        (action === 'saveModel' && !hasMagpie))
    )
      return denied('permission-denied');
    if (
      !exactKeys(body, ['connectionId', 'command']) ||
      !command ||
      !id(command['commandId']) ||
      typeof command['connectorId'] !== 'string' ||
      command['connectorId'].length > 255 ||
      !/^[a-z][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(command['connectorId']) ||
      !revision(command['expectedConfigRevision'])
    )
      return denied('invalid-input');
    if (action === 'testModel') {
      if (
        !exactKeys(command, [
          'commandId',
          'connectorId',
          'expectedConfigRevision',
          'expectedCredentialVersion',
        ]) ||
        typeof command['expectedCredentialVersion'] !== 'string'
      )
        return denied('invalid-input');
      return controller.testModel(
        {
          ...target,
          command: {
            commandId: command['commandId'],
            connectorId: command['connectorId'] as string,
            expectedConfigRevision: command['expectedConfigRevision'],
            expectedCredentialVersion: command['expectedCredentialVersion'],
          },
        },
        source.role === 'pet',
      );
    }
    if (
      !exactKeys(command, [
        'commandId',
        'expectedProfileRevision',
        'connectorId',
        'expectedConfigRevision',
        'mode',
        ...(Object.hasOwn(command, 'config') ? ['config'] : []),
        ...(hasMagpie ? ['magpie'] : []),
      ]) ||
      !revision(command['expectedProfileRevision']) ||
      !['scripted', 'model'].includes(command['mode'] as string)
    )
      return denied('invalid-input');
    const config = command['config'] === undefined ? undefined : record(command['config']);
    if (config === null || (config && hasMagpie)) return denied('invalid-input');
    const selection = hasMagpie ? record(command['magpie'] ?? null) : null;
    const catalogRevision = selection?.['catalogRevision'];
    const modelId = selection?.['modelId'];
    const magpieSource = selection?.['source'];
    const hasMagpieSource = selection !== null && Object.hasOwn(selection, 'source');
    if (
      hasMagpie &&
      (!selection ||
        !exactKeys(selection, [
          'catalogRevision',
          'modelId',
          ...(hasMagpieSource ? ['source'] : []),
        ]) ||
        (hasMagpieSource && !isCompanionMagpieSource(magpieSource)) ||
        command['connectorId'] !== COMPANION_MAGPIE_CONNECTOR_ID ||
        command['mode'] !== 'model' ||
        typeof catalogRevision !== 'string' ||
        !catalogRevision ||
        catalogRevision.length > 128 ||
        typeof modelId !== 'string' ||
        !modelId ||
        modelId.length > 128)
    )
      return denied('invalid-input');
    if (
      config &&
      (!exactKeys(config, ['baseUrl', 'model', 'authMode']) ||
        typeof config['baseUrl'] !== 'string' ||
        typeof config['model'] !== 'string' ||
        !['local-client-id', 'gateway-key'].includes(config['authMode'] as string))
    )
      return denied('invalid-input');
    return controller.saveModel({
      ...target,
      command: {
        commandId: command['commandId'],
        expectedProfileRevision: command['expectedProfileRevision'],
        connectorId: command['connectorId'] as string,
        expectedConfigRevision: command['expectedConfigRevision'],
        mode: command['mode'] as 'model' | 'scripted',
        ...(config ? { config } : {}),
        ...(typeof catalogRevision === 'string' && typeof modelId === 'string'
          ? {
              magpie: {
                catalogRevision,
                modelId,
                ...(isCompanionMagpieSource(magpieSource) ? { source: magpieSource } : {}),
              },
            }
          : {}),
      },
    });
  }
  return denied('invalid-input');
}
