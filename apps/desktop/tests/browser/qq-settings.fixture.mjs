/* global window */
export const qqSettings = {
  owner: { pluginId: 'pet.page-qq', instanceId: 'default', generation: 1 },
  id: 'setup',
  section: 'qq',
  title: 'QQ 接入',
  view: 'qq-setup',
  bubble: true,
};

export function qqSettingsNav(page) {
  return page.getByRole('button', { name: qqSettings.title, exact: true });
}

export function installQQSettings(page) {
  return page.addInitScript((section) => {
    window.petPluginSettings = {
      listSections: async () => ({ ok: true, value: [section] }),
      onChanged: () => () => {},
    };
  }, qqSettings);
}
