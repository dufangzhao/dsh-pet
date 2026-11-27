const CLIENT_ID = 'magpie-dsh-pet';
const LOOPBACK_V1 = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::([0-9]{1,5}))?\/v1\/?$/;

export const agent = {
  id: 'dsh-pet',
  name: 'Pet Agent',
  config: '~/.config/dsh-pet/magpie-agent.json',
  dir: '~',
};

export function connect({ gateway, models }) {
  if (gateway?.key !== CLIENT_ID) {
    throw new Error("Pet Agent requires Magpie's public loopback client ID.");
  }

  // The embedded Magpie engine has no Web URL API.
  const baseUrl = gateway.v1;
  const match = typeof baseUrl === 'string' && LOOPBACK_V1.exec(baseUrl);
  if (!match || (match[1] && (Number(match[1]) < 1 || Number(match[1]) > 65535))) {
    throw new Error('Pet Agent requires a local HTTP Magpie gateway ending in /v1.');
  }

  if (!Array.isArray(models)) {
    throw new Error('Magpie did not provide the Pet Agent model catalog.');
  }

  return {
    version: 1,
    baseUrl: baseUrl.replace(/\/$/, ''),
    clientId: CLIENT_ID,
    models: models.map(({ id, name }) => ({ id, label: name || id })),
  };
}
