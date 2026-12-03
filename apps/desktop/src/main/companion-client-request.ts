import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  COMPANION_INPUT_MATERIAL_MAX,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_TYPES,
  makeError,
  isAvatarPromptVocab,
  isCompanionAudience,
  isCompanionMagpieSource,
  isCompanionRecordId,
  isSkillName,
  type DesktopCompanionBridge,
  type Result,
} from '@pet/contracts';
import {
  jsonPreflight,
  validateAgentApprovalDecisionCommand,
  validateAgentSkillToggleCommand,
  validateCompanionModelCredentialCommand,
  validateCompanionModelFetchCommand,
  validateCompanionModelSaveCommand,
  validateCompanionModelTestCommand,
  validateCompanionPetInteractionCommand,
  validateDesktopAgentPolicyUpdateCommand,
  validateDesktopAgentPromptAnswerCommand,
  validateDesktopMaterialUpload,
  validateDesktopWorkspacePickRequest,
  validateManualConnectionSettings,
} from '@pet/contracts/validation';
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
  stillTrusted: () => boolean = () => true,
): Promise<Result<unknown>> {
  if (!isTrustedPetSource(source)) return denied('permission-denied');
  const consoleRole = source.role === 'console';
  if (!consoleRole && source.role !== 'pet') return denied('permission-denied');
  if (
    [
      'reconnect',
      'disconnect',
      'saveProfile',
      'upsertFact',
      'forgetFact',
      'fetchModels',
      'writeModelCredential',
    ].includes(action) &&
    !consoleRole
  )
    return denied('permission-denied');
  if (action === 'getState')
    return args.length === 0 ? controller.getState(consoleRole) : denied('invalid-input');
  if (args.length !== 1) return denied('invalid-input');
  if (action === 'uploadMaterial') {
    const upload = validateDesktopMaterialUpload(args[0]);
    if (!upload.ok) return upload;
    const { mediaType, bytes } = upload.value;
    const image = COMPANION_MATERIAL_IMAGE_TYPES.some((type) => type === mediaType);
    if (image && bytes.byteLength > COMPANION_MATERIAL_IMAGE_MAX_BYTES)
      return denied('quota-exceeded');
    const kind = image ? 'image' : mediaType.startsWith('text/') ? 'text' : 'file';
    return controller.uploadMaterial(upload.value, kind);
  }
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
  if (action === 'recordPetInteraction') {
    if (source.role !== 'pet') return denied('permission-denied');
    if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
    const command = validateCompanionPetInteractionCommand(body['command']);
    return command.ok
      ? controller.recordPetInteraction({ ...target, command: command.value })
      : command;
  }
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
      'readSkills',
      'rescanSkills',
      'openUserSkillsDirectory',
      'readImageCatalog',
    ].includes(action)
  ) {
    if (!exactKeys(body, ['connectionId'])) return denied('invalid-input');
    switch (action) {
      case 'reconnect':
        return controller.reconnect(target, consoleRole);
      case 'disconnect':
        return controller.disconnect(target);
      case 'refresh':
        return controller.refresh(target, consoleRole);
      case 'openWeb':
        return controller.openWeb(target);
      case 'stopForeground':
        return controller.stopForeground(target);
      case 'readMemory':
        return controller.readMemory(target);
      case 'readProfile':
        return controller.readProfile(target);
      case 'readSkills':
        return controller.readSkills(target);
      case 'rescanSkills':
        return controller.rescanSkills(target);
      case 'openUserSkillsDirectory':
        return controller.openUserSkillsDirectory(target);
      case 'readImageCatalog':
        return controller.readImageCatalog(target);
    }
  }
  if (action === 'pickWorkspaceDirectory' || action === 'useDefaultWorkspace') {
    if (action === 'useDefaultWorkspace' && !exactKeys(body, ['connectionId', 'expectedRevision']))
      return denied('invalid-input');
    const input = validateDesktopWorkspacePickRequest(body);
    if (!input.ok) return input;
    return action === 'pickWorkspaceDirectory'
      ? controller.pickWorkspaceDirectory(input.value, source.senderId, stillTrusted)
      : controller.useDefaultWorkspace(input.value);
  }
  if (action === 'readAgentAudit') {
    const { cursor, limit } = body;
    if (
      !exactKeys(body, [
        'connectionId',
        ...(Object.hasOwn(body, 'cursor') ? ['cursor'] : []),
        ...(Object.hasOwn(body, 'limit') ? ['limit'] : []),
      ]) ||
      (cursor !== undefined &&
        cursor !== null &&
        (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(cursor))) ||
      (limit !== undefined && (!revision(limit) || limit < 1 || limit > 100))
    )
      return denied('invalid-input');
    return controller.readAgentAudit({
      ...target,
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
  }
  switch (action) {
    case 'updateAgentPolicy': {
      const { expectedAgentId, expectedEpoch } = body;
      if (
        !exactKeys(body, [
          'connectionId',
          'command',
          ...(expectedAgentId === undefined ? [] : ['expectedAgentId']),
          ...(expectedEpoch === undefined ? [] : ['expectedEpoch']),
        ]) ||
        (expectedAgentId !== undefined && typeof expectedAgentId !== 'string') ||
        (expectedEpoch !== undefined && typeof expectedEpoch !== 'string')
      )
        return denied('invalid-input');
      const result = validateDesktopAgentPolicyUpdateCommand(body['command']);
      return result.ok
        ? controller.updateAgentPolicy({
            ...target,
            command: result.value,
            ...(expectedAgentId === undefined ? {} : { expectedAgentId }),
            ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
          })
        : result;
    }
    case 'decideAgentApproval': {
      if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
      const result = validateAgentApprovalDecisionCommand(body['command']);
      return result.ok
        ? controller.decideAgentApproval({ ...target, command: result.value })
        : result;
    }
    case 'answerAgentPrompt': {
      if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
      const result = validateDesktopAgentPromptAnswerCommand(body['command']);
      if (!result.ok) return result;
      if (Object.keys(result.value).length !== 2) return denied('invalid-input');
      return controller.answerAgentPrompt({ ...target, command: result.value });
    }
    case 'toggleSkill': {
      if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
      const result = validateAgentSkillToggleCommand(body['command']);
      return result.ok ? controller.toggleSkill({ ...target, command: result.value }) : result;
    }
    case 'fetchModels': {
      if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
      const result = validateCompanionModelFetchCommand(body['command']);
      return result.ok ? controller.fetchModels({ ...target, command: result.value }) : result;
    }
    case 'writeModelCredential': {
      if (!exactKeys(body, ['connectionId', 'command'])) return denied('invalid-input');
      const result = validateCompanionModelCredentialCommand(body['command']);
      if (!result.ok) return result;
      if (result.value.connectorId !== COMPANION_MANUAL_CONNECTOR_ID)
        return denied('permission-denied');
      return controller.writeModelCredential({ ...target, command: result.value });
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
    const { avatarVocab, materialIds, skillHint } = body;
    if (
      !exactKeys(body, [
        'connectionId',
        'commandId',
        'text',
        ...(Object.hasOwn(body, 'avatarVocab') ? ['avatarVocab'] : []),
        ...(Object.hasOwn(body, 'materialIds') ? ['materialIds'] : []),
        ...(Object.hasOwn(body, 'skillHint') ? ['skillHint'] : []),
      ]) ||
      !id(body['commandId']) ||
      typeof body['text'] !== 'string' ||
      (avatarVocab !== undefined && !isAvatarPromptVocab(avatarVocab)) ||
      (materialIds !== undefined &&
        (!Array.isArray(materialIds) ||
          materialIds.length > COMPANION_INPUT_MATERIAL_MAX ||
          !materialIds.every(isCompanionRecordId) ||
          new Set(materialIds).size !== materialIds.length)) ||
      (skillHint !== undefined && !isSkillName(skillHint))
    )
      return denied('invalid-input');
    return controller.sendMessage({
      ...target,
      commandId: body['commandId'],
      text: body['text'],
      ...(avatarVocab === undefined ? {} : { avatarVocab }),
      ...(materialIds === undefined ? {} : { materialIds }),
      ...(skillHint === undefined ? {} : { skillHint }),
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
    if (
      !consoleRole &&
      command?.['connectorId'] !== COMPANION_MAGPIE_CONNECTOR_ID &&
      command?.['connectorId'] !== COMPANION_MANUAL_CONNECTOR_ID
    )
      return denied('permission-denied');
    if (
      !exactKeys(body, ['connectionId', 'command']) ||
      typeof command?.['connectorId'] !== 'string' ||
      command['connectorId'].length > 255 ||
      !/^[a-z][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(command['connectorId'])
    )
      return denied('invalid-input');
    if (action === 'testModel') {
      const checked = validateCompanionModelTestCommand(command);
      return checked.ok
        ? controller.testModel({ ...target, command: checked.value }, !consoleRole)
        : checked;
    }
    if (!consoleRole && command['activate'] === false) return denied('permission-denied');
    const checked = validateCompanionModelSaveCommand(command);
    if (!checked.ok) return checked;
    const { config, connectorId, mode } = checked.value;
    if (config) {
      if (connectorId === COMPANION_MANUAL_CONNECTOR_ID) {
        const validation = validateManualConnectionSettings(config);
        if (!validation.ok) return validation;
      } else if (
        !exactKeys(config, ['baseUrl', 'model', 'authMode']) ||
        typeof config['baseUrl'] !== 'string' ||
        typeof config['model'] !== 'string' ||
        !['local-client-id', 'gateway-key'].includes(config['authMode'] as string)
      )
        return denied('invalid-input');
    }
    if (
      !consoleRole &&
      (mode !== 'model' || (connectorId === COMPANION_MAGPIE_CONNECTOR_ID && config))
    )
      return denied('permission-denied');
    return controller.saveModel({ ...target, command: checked.value }, !consoleRole);
  }
  return denied('invalid-input');
}
