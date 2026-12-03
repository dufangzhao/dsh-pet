/**
 * 桌宠说话的一行：逐字揭示 + 不跳动的隐形占位层。
 *
 * 关键在 `.pet-speech__stage` 的单格网格：底层 `.pet-speech__sizer` 用
 * `color: transparent` 从第 0 帧就撑开最终文本高度，顶层 `.pet-speech__live`
 * 叠在同一格上逐字揭示。这样下方的输入框与按钮永远不会被“打到第二行”的
 * 瞬间顶下去，透明窗口也不必反复重算命中区。
 *
 * 揭示时钟直接复用 `useRevealedText`：与日常回复同一套 Intl.Segmenter 字素
 * 时钟、同一个 bubbleSpeed、同一条 reducedMotion 规则。
 */
import { useEffect } from 'react';

import { useRevealedText } from './use-bubble-motion.js';

export interface PetSpeechLineProps {
  text: string;
  /** 默认 false：隔离的 renderToStaticMarkup 单测同步输出全文，零回归。 */
  reveal?: boolean;
  speed?: number;
  /** 等待异步连接/目录：声点持续呼吸。 */
  waiting?: boolean;
  /** 语气；error 用 --pet-error 画声点。 */
  tone?: 'info' | 'error';
  onRevealProgress?: (revealedUtf16Length: number) => void;
}

export function PetSpeechLine({
  text,
  reveal = false,
  speed = 100,
  waiting = false,
  tone = 'info',
  onRevealProgress,
}: PetSpeechLineProps): React.JSX.Element {
  const shown = useRevealedText(text, reveal, speed, true);
  const typing = shown !== text;
  useEffect(() => {
    onRevealProgress?.(shown.length);
  }, [shown, onRevealProgress]);
  return (
    <p className="pet-speech" data-typing={typing ? 'true' : 'false'} data-tone={tone}>
      <span
        className="pet-speech__dot"
        aria-hidden="true"
        data-breathing={typing || waiting ? 'true' : 'false'}
      />
      <span className="pet-speech__stage">
        <span className="pet-speech__sizer" aria-hidden="true">
          {text}
        </span>
        <span
          className="pet-speech__live"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-busy={typing}
          aria-label={text}
        >
          <span aria-hidden="true">
            {shown}
            {typing ? <span className="pet-speech__caret" /> : null}
          </span>
        </span>
      </span>
    </p>
  );
}
