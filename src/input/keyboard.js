import { CONFIG } from '../config.js';

/**
 * 键盘兜底输入：1 / 2 / 3 → 与手势完全同构的 CastIntent。
 * 识别不可用时也必须能完整打完一局（设计稿兜底原则）。
 */

/** 键位 → 法术类型（Q 为双手星陨的兜底键） */
const KEY_MAP = { 1: 'sword', 2: 'fist', 3: 'palm', q: 'starfall' };

/**
 * @typedef {Object} CastIntent
 * @property {'sword'|'fist'|'palm'|'starfall'} type 法术类型
 * @property {{x:number,y:number}} origin 施法原点（逻辑坐标）
 * @property {'gesture'|'keyboard'} source 输入来源
 * @property {number} t 触发时刻 performance.now()
 */

/**
 * 绑定键盘事件。
 * @param {{onCast:(intent:CastIntent)=>void, onRestart?:()=>void, isPlaying?:()=>boolean}} handlers
 * @returns {{dispose:()=>void}}
 */
export function createKeyboard({ onCast, onRestart, isPlaying = () => true }) {
  /**
   * 键盘无手可用，施法原点固定为底部中央锚点（设计稿 4.5 / 技术方案 6.4）。
   * @returns {{x:number,y:number}}
   */
  const anchor = () => ({ x: CONFIG.view.w / 2, y: CONFIG.view.h - 40 });

  function onKeyDown(e) {
    if (e.repeat) return;
    const type = KEY_MAP[String(e.key).toLowerCase()];
    if (type) {
      e.preventDefault();
      onCast({ type, origin: anchor(), source: 'keyboard', t: performance.now() });
      return;
    }
    // 空格：仅在非战斗相位重开，避免误触
    if (e.code === 'Space') {
      if (!isPlaying()) {
        e.preventDefault();
        if (onRestart) onRestart();
      }
      return;
    }
    if (e.key === 'Escape') {
      // 预留：暂停。MVP 不做暂停面板
    }
  }

  window.addEventListener('keydown', onKeyDown);
  return {
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
    }
  };
}
