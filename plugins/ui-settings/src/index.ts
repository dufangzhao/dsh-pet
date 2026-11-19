import { definePlugin } from '@pet/plugin-sdk';

export default definePlugin({
  activate(context) {
    context.contribute('sidebar');
    context.contribute('bubble');
  },
});
