import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { PetBubble } from './PetBubble.js';

it('renders full live text without the reply typewriter or a reply test id', () => {
  const text = '立刻显示完整识别结果，不等待逐字动画。';
  const html = renderToStaticMarkup(
    <PetBubble state="listening" variant="transcript" label="实时识别" text={text} streaming />,
  );
  expect(html).toContain(text);
  expect(html).toContain('data-testid="pet-transcript"');
  expect(html).toContain('实时识别');
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toContain('pet-bubble__caret');
});
