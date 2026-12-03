import { parseResponsesConnectionSettings } from '@pet/companion-runtime';
import type { ManualProviderProfile, ResponsesConnectionSettings } from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';

const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/iu;

export function connectionAuthMode(
  authMode: ManualProviderProfile['authMode'],
): ResponsesConnectionSettings['authMode'] {
  return authMode === 'api-key' ? 'gateway-key' : 'local-client-id';
}

export function manualBaseUrl(
  baseUrl: string,
  authMode: ManualProviderProfile['authMode'],
): string {
  if (
    !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/u.test(baseUrl) ||
    /[\s\\\uD800-\uDFFF]/u.test(baseUrl) ||
    ((!baseUrl.startsWith('https://') || authMode === 'none') && !loopback.test(baseUrl))
  )
    throw new KernelFault('invalid-input');
  return parseResponsesConnectionSettings({
    baseUrl,
    model: '',
    authMode: connectionAuthMode(authMode),
  }).baseUrl;
}
