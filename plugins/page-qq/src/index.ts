import { definePlugin } from '@pet/plugin-sdk';

export default definePlugin({
  activate(context) {
    context.contribute('setup');
    context.contribute('invite', async (_task, input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
      if (
        input['installed'] === true &&
        input['deferred'] === false &&
        input['accountConfigured'] === false
      ) {
        return { text: '要在 QQ 上继续聊天吗？', actionLabel: '打开 QQ 接入设置' };
      }
      return null;
    });
  },
});
