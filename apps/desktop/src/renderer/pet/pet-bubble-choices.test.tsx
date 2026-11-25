import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { PetBubble, type PetBubbleChoice } from './PetBubble.js';
import { PET_COPY } from './copy.js';

const choices: readonly PetBubbleChoice[] = [
  { key: 'local', label: PET_COPY.deploymentLocal, onActivate: vi.fn() },
  {
    key: 'remote',
    label: PET_COPY.deploymentRemote,
    busy: true,
    disabled: true,
    onActivate: vi.fn(),
  },
];

describe('PetBubble choices', () => {
  it('offers each option as its own button under the line', () => {
    const html = renderToStaticMarkup(
      <PetBubble
        state="idle"
        text={PET_COPY.deploymentQuestion}
        lifetimeMs={null}
        choices={choices}
      />,
    );
    expect(html).toContain(PET_COPY.deploymentQuestion);
    expect(html.match(/class="pet-bubble__choice"/g)).toHaveLength(2);
    expect(html).toContain(PET_COPY.deploymentLocal);
    expect(html).toContain(PET_COPY.deploymentRemote);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('role="alert"');
  });

  it('shows a failed pick as an alert', () => {
    const html = renderToStaticMarkup(
      <PetBubble
        state="idle"
        text={PET_COPY.deploymentQuestion}
        choices={choices}
        choicesError="没能保存你的选择，请再试一次。"
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('没能保存你的选择，请再试一次。');
  });

  it('adds no choice row to an ordinary bubble', () => {
    expect(renderToStaticMarkup(<PetBubble state="idle" text="你好" />)).not.toContain(
      'pet-bubble__choices',
    );
  });
});
