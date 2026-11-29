import type { JsonObject } from './json.js';
import {
  PET_PREFERENCE_DEFAULTS,
  PET_PREFERENCE_PROPERTIES,
  type PetPreferences,
} from './pet-preferences.js';

export const APPLICATION_PLUGIN_IDS = {
  profile: 'pet.profile',
  start: 'pet.page-start',
  persona: 'pet.page-persona',
  appearance: 'pet.page-appearance',
  conversation: 'pet.page-conversation',
} as const;
export const APPLICATION_PROFILE_MAX_PROMPT = 16384;
export const BUILTIN_SVG_FIGURES = ['minimal', 'round'] as const;
export type BuiltinSvgFigure = (typeof BUILTIN_SVG_FIGURES)[number];
/**
 * Persisted speech selection of a `pet.profile` v2 document. Kept inline so the
 * stored schema keeps validating every field existing profiles already carry.
 */
export interface SpeechOutputProviderSelection extends JsonObject {
  pluginId: string;
  instanceId: string;
  providerId: string;
}
export interface ApplicationPreferences extends PetPreferences {
  speechEnabled: boolean;
  speechProvider: SpeechOutputProviderSelection | null;
  speechVoice: string | null;
  speechRate: number;
  speechVolume: number;
  petName: string;
  userName: string;
  replyLanguage: 'zh-CN' | 'en';
  style: 'quiet' | 'natural' | 'lively';
  personaPrompt: string;
  figure: string;
  palette: 'morning' | 'lavender' | 'pine' | 'orange';
  size: 'small' | 'normal' | 'large';
  visible: boolean;
  alwaysOnTop: boolean;
  draggable: boolean;
  reducedMotion: boolean;
  voiceEnabled: boolean;
}
export const APPLICATION_DEFAULTS: Readonly<ApplicationPreferences> = Object.freeze({
  ...PET_PREFERENCE_DEFAULTS,
  speechEnabled: true,
  // Retired provider selection kept as the stored v2 default; existing profiles keep validating.
  speechProvider: { pluginId: 'pet.system-tts', instanceId: 'default', providerId: 'system' },
  speechVoice: null,
  speechRate: 0,
  speechVolume: 85,
  petName: '小蓝',
  userName: '你',
  replyLanguage: 'zh-CN',
  style: 'natural',
  personaPrompt:
    'You are a desktop companion. Be attentive, clear and useful. Respond through the available pet tools. Describe only actions that actually succeeded. Ask for missing information when necessary. Respect the human choices and permissions.',
  figure: 'dafeiyu',
  palette: 'morning',
  size: 'normal',
  visible: true,
  alwaysOnTop: true,
  draggable: true,
  reducedMotion: false,
  voiceEnabled: true,
});
export const APPLICATION_PROFILE_SCHEMA: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: Object.keys(APPLICATION_DEFAULTS),
  properties: {
    ...PET_PREFERENCE_PROPERTIES,
    speechEnabled: { type: 'boolean', default: true, title: '说话' },
    speechProvider: {
      type: ['object', 'null'],
      title: '语音输出提供者',
      additionalProperties: false,
      required: ['pluginId', 'instanceId', 'providerId'],
      properties: {
        pluginId: { type: 'string', minLength: 1, maxLength: 128 },
        instanceId: { type: 'string', minLength: 1, maxLength: 128 },
        providerId: { type: 'string', minLength: 1, maxLength: 128 },
      },
      default: APPLICATION_DEFAULTS.speechProvider,
    },
    speechVoice: { type: ['string', 'null'], maxLength: 256, default: null, title: '声线' },
    speechRate: { type: 'integer', minimum: -10, maximum: 10, default: 0, title: '语速' },
    speechVolume: { type: 'integer', minimum: 0, maximum: 100, default: 85, title: '说话音量' },
    petName: {
      type: 'string',
      title: '桌宠名字',
      minLength: 1,
      maxLength: 40,
      default: APPLICATION_DEFAULTS.petName,
    },
    userName: {
      type: 'string',
      title: '称呼你',
      minLength: 1,
      maxLength: 40,
      default: APPLICATION_DEFAULTS.userName,
    },
    replyLanguage: {
      type: 'string',
      title: '回复语言',
      enum: ['zh-CN', 'en'],
      default: APPLICATION_DEFAULTS.replyLanguage,
    },
    style: {
      type: 'string',
      title: '表达方式',
      enum: ['quiet', 'natural', 'lively'],
      default: APPLICATION_DEFAULTS.style,
    },
    personaPrompt: {
      type: 'string',
      title: '完整人设提示词',
      minLength: 1,
      maxLength: APPLICATION_PROFILE_MAX_PROMPT,
      default: APPLICATION_DEFAULTS.personaPrompt,
    },
    figure: {
      type: 'string',
      title: '形象',
      minLength: 1,
      maxLength: 64,
      default: APPLICATION_DEFAULTS.figure,
    },
    palette: {
      type: 'string',
      title: '配色',
      enum: ['morning', 'lavender', 'pine', 'orange'],
      default: APPLICATION_DEFAULTS.palette,
    },
    size: {
      type: 'string',
      title: '大小',
      enum: ['small', 'normal', 'large'],
      default: APPLICATION_DEFAULTS.size,
    },
    visible: { type: 'boolean', title: '在桌面显示', default: true },
    alwaysOnTop: { type: 'boolean', title: '保持置顶', default: true },
    draggable: { type: 'boolean', title: '允许拖动', default: true },
    reducedMotion: { type: 'boolean', title: '减少动画', default: false },
    voiceEnabled: { type: 'boolean', title: '语音输入', default: true },
  },
};
