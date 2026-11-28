import { useEffect } from 'react';
import { SharedSpeechPlaybackOwner } from './stream-playback.js';

/**
 * 桌宠窗口里唯一的语音播放 owner，只挂一次。
 *
 * 桥缺失时什么都不做：这台机器没有语音通道，不是"静音"。
 */
export function SharedSpeechPlaybackMount(): null {
  useEffect(() => {
    const bridge = window.petSharedSpeech;
    if (!bridge) return;
    const owner = new SharedSpeechPlaybackOwner(bridge);
    const detach = bridge.onAudio((event, payload) => owner.receive(event, payload));
    return () => {
      detach();
      owner.close();
    };
  }, []);
  return null;
}
