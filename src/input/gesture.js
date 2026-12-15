import { CONFIG } from '../config.js';
import { clamp, dist } from '../util/math.js';

/**
 * 手势判定：HandFrame → GestureState。
 * 全项目唯一知道「什么姿势叫什么手势」的模块，可脱离渲染单独台架调试。
 *
 * 判定不依赖拇指、不依赖左右手（镜像后 handedness 与视觉相反）。
 */

/** [mcp, pip, tip]：食指 / 中指 / 无名指 / 小指 */
export const FINGERS = [
  [5, 6, 8],
  [9, 10, 12],
  [13, 14, 16],
  [17, 18, 20]
];

/**
 * 掌心基准长度（关键点 5 与 17 的归一化距离），用于手远近距离归一。
 * @param {Array<{x:number,y:number}>} L 21 个归一化关键点
 * @returns {number}
 */
export function palmWidth(L) {
  return dist(L[5], L[17]);
}

/**
 * 单根手指的伸展比 = 指尖到腕距离 ÷ 第二关节到腕距离。
 * @param {Array<{x:number,y:number}>} L 关键点
 * @param {number[]} finger [mcp,pip,tip] 关键点下标
 * @returns {number} 伸展比（>1 表示指尖比第二关节更远离手腕）
 */
export function fingerRatio(L, finger) {
  const wrist = L[0];
  const dPip = dist(L[finger[1]], wrist);
  if (dPip < 1e-6) return 0;
  return dist(L[finger[2]], wrist) / dPip;
}

/**
 * 把伸展比映射为三态。
 * @param {number} r 伸展比
 * @param {number} hi 高阈（≥ 判伸展）
 * @param {number} lo 低阈（≤ 判弯曲）
 * @returns {'ext'|'cur'|'unc'} ext=伸展，cur=弯曲，unc=不确定
 */
function stateOf(r, hi, lo) {
  if (r >= hi) return 'ext';
  if (r <= lo) return 'cur';
  return 'unc';
}

/**
 * 单手关键点分类。
 * 规则见设计稿 2.2：不确定态按「宽松侧」计入条件；同时命中多个手势视为歧义 → none。
 * @param {Array<{x:number,y:number}>} L 21 个归一化关键点
 * @param {{extendHi?:number,extendLo?:number}} [opt] 阈值覆盖（默认取 CONFIG）
 * @returns {{name:'sword'|'fist'|'palm'|'none', ratios:number[], states:string[], palmW:number, ambiguous:boolean, dropped:boolean}}
 */
export function classifyLandmarks(L, opt = {}) {
  const hi = opt.extendHi ?? CONFIG.gesture.extendHi;
  const lo = opt.extendLo ?? CONFIG.gesture.extendLo;
  const pw = palmWidth(L);

  // 手太远 / 太近：关键点不可信，整帧作废
  const dropped = pw < CONFIG.gesture.minPalmSize || pw > CONFIG.gesture.maxPalmSize;
  const ratios = FINGERS.map((f) => fingerRatio(L, f));
  const states = ratios.map((r) => stateOf(r, hi, lo));

  // 伸展倾向（不确定算伸展）/ 弯曲倾向（不确定算弯曲）
  const isExt = (i) => states[i] !== 'cur';
  const isCur = (i) => states[i] !== 'ext';

  const matches = [];
  if (isExt(0) && isCur(1) && isCur(2) && isCur(3)) matches.push('sword');
  if (isCur(0) && isCur(1) && isCur(2) && isCur(3)) matches.push('fist');
  const extCount = [0, 1, 2, 3].filter(isExt).length;
  if (isExt(0) && isExt(1) && extCount >= 3) matches.push('palm');

  const ambiguous = matches.length > 1;
  const name = dropped || ambiguous || matches.length === 0 ? 'none' : matches[0];
  return { name, ratios, states, palmW: pw, ambiguous, dropped };
}

/**
 * @typedef {Object} GestureState
 * @property {'none'|'sword'|'fist'|'palm'} name 投票后的手势名
 * @property {number} heldMs 当前手势连续保持时长（毫秒）
 * @property {number} progress heldMs / holdMs，0..1
 * @property {'idle'|'ready'|'casting'} phase 渲染态：待机 / 就绪 / 施法瞬间
 * @property {boolean} fired 本帧是否刚跨过保持阈值（边沿触发，一帧最多一次）
 * @property {{x:number,y:number}} palmCenter 掌心画布坐标（EMA 平滑）
 * @property {number} palmW 掌宽（归一化），用于骨架线宽与光斑半径的远近缩放
 * @property {number} quality 关键点可信度 0..1
 * @property {string} rawName 本帧原始分类（未投票），供调试观察
 * @property {number} lastSeenAt 最近一次检测到手的时刻
 * @property {number} lastCastAt 最近一次手势施法的时刻
 */

/**
 * @typedef {Object} GestureStats
 * @property {number} frames 已分类帧数
 * @property {Record<string,number>} raw 原始分类分布
 * @property {Record<string,number>} fired 各手势触发的施法次数
 * @property {number} ambiguous 同时命中多个手势的帧数（误判风险指标）
 * @property {number} droppedSize 因掌宽超范围被丢弃的帧数
 * @property {number} multiHand 多只手入镜的帧数
 * @property {number} holdBlocked 达到保持时长但被防重触发闸门拦下的次数
 * @property {number} flips 剑指↔张掌 相邻帧翻转次数（决定剑指方案的关键指标）
 * @property {number} noHandFrames 未检测到手的帧数
 */

/**
 * 创建手势状态机（每个游戏实例一份，reset 后统计清零）。
 * @param {{mapPoint:(nx:number,ny:number)=>{x:number,y:number}}} deps 坐标映射
 * @returns {{state:GestureState, stats:GestureStats, update:Function, reset:Function, classify:Function}}
 */
export function createGesture({ mapPoint }) {
  const cfg = CONFIG.gesture;

  /** @type {GestureState} */
  const state = {
    name: 'none',
    heldMs: 0,
    progress: 0,
    phase: 'idle',
    fired: false,
    palmCenter: { x: CONFIG.view.w / 2, y: CONFIG.view.h / 2 },
    palmW: 0,
    quality: 0,
    rawName: 'none',
    lastSeenAt: -1e9,
    lastCastAt: -1e9
  };

  /** @type {GestureStats} */
  const stats = {
    frames: 0,
    raw: { none: 0, sword: 0, fist: 0, palm: 0 },
    fired: { sword: 0, fist: 0, palm: 0 },
    ambiguous: 0,
    droppedSize: 0,
    multiHand: 0,
    holdBlocked: 0,
    flips: 0,
    noHandFrames: 0
  };

  let votes = [];
  let lastFrameId = -1;
  let prevRaw = '';
  let missMs = 0;
  let armed = false;          // 施法后置位，手势变化才复位（防「按住狂放」）
  let blockedCounted = false;
  let quality = 0;
  let palmW = 0;
  let emaPt = null;           // 掌心归一化坐标的 EMA 缓存

  /**
   * 每帧更新（渲染帧率调用；识别帧由 frame.id 去重后参与投票）。
   * @param {import('./tracker.js').HandFrame|null} frame 最新识别结果
   * @param {number} now performance.now()
   * @param {number} dt 帧间隔（秒）
   * @returns {GestureState}
   */
  function update(frame, now, dt) {
    const alive = !!frame;
    missMs = alive ? 0 : missMs + dt * 1000;
    if (alive) state.lastSeenAt = now;
    else stats.noHandFrames++;

    // 丢帧超过 loseFrames 个识别周期 → 视为「无手」（但保留显示，见下方 trailHoldMs）
    const lost = missMs > cfg.loseFrames * CONFIG.tracker.detectIntervalMs;

    if (alive && frame.id !== lastFrameId) {
      lastFrameId = frame.id;
      if (frame.handCount > 1) stats.multiHand++;

      const c = classifyLandmarks(frame.landmarks);
      const rawName = c.dropped ? 'none' : c.name;
      state.rawName = rawName;

      if (c.dropped) stats.droppedSize++;
      if (c.ambiguous) stats.ambiguous++;
      if (!c.dropped) palmW = c.palmW;
      quality = c.dropped ? 0 : clamp(frame.score ?? 0, 0, 1);

      // 掌心中线：用关键点 9（掌心）做 EMA，只影响绘制与烈焰中心，不参与分类
      const p = mapPoint(frame.landmarks[9].x, frame.landmarks[9].y);
      emaPt = emaPt ? { x: emaPt.x + (p.x - emaPt.x) * 0.5, y: emaPt.y + (p.y - emaPt.y) * 0.5 } : p;
      state.palmCenter = { ...emaPt };

      // 多数投票
      votes.push(rawName);
      if (votes.length > cfg.voteWindow) votes.shift();

      stats.frames++;
      stats.raw[rawName]++;
      if ((prevRaw === 'sword' && rawName === 'palm') || (prevRaw === 'palm' && rawName === 'sword')) {
        stats.flips++;
      }
      prevRaw = rawName;
    }

    // 手丢失超过 trailHoldMs → 彻底清空（设计稿 2.3）
    if (!alive && missMs > cfg.trailHoldMs) {
      votes = [];
      prevRaw = '';
      emaPt = null;
      armed = false;
      state.name = 'none';
      state.rawName = 'none';
      state.heldMs = 0;
      state.progress = 0;
      state.phase = 'idle';
      state.fired = false;
      state.quality = 0;
      return state;
    }

    const name = majority(votes);

    // 手势变化 → 重新计时并复位防重触发闸门
    if (name !== state.name) {
      state.name = name;
      state.heldMs = 0;
      armed = false;
      blockedCounted = false;
    } else if (alive && !lost) {
      state.heldMs += dt * 1000;
    }

    state.quality = alive ? quality : 0;
    state.palmW = palmW;
    state.progress = clamp(state.heldMs / cfg.holdMs, 0, 1);

    // 边沿触发：跨过 holdMs 的那一帧产生一次 fired
    state.fired = false;
    const nearReady = alive && !lost && name !== 'none' && state.heldMs >= cfg.holdMs;
    if (nearReady && !armed && state.quality >= cfg.minQuality) {
      if (now - state.lastCastAt >= cfg.retriggerGuardMs) {
        state.fired = true;
        armed = true;
        state.lastCastAt = now;
        stats.fired[name]++;
      } else if (!blockedCounted) {
        blockedCounted = true;
        stats.holdBlocked++;
      }
    }

    state.phase = state.fired || now - state.lastCastAt < 180
      ? 'casting'
      : (name !== 'none' && state.heldMs >= cfg.holdMs ? 'ready' : 'idle');

    return state;
  }

  /** 重置到干净状态（重开一局用）。 */
  function reset() {
    votes = [];
    lastFrameId = -1;
    prevRaw = '';
    missMs = 0;
    armed = false;
    blockedCounted = false;
    quality = 0;
    palmW = 0;
    emaPt = null;
    state.name = 'none';
    state.heldMs = 0;
    state.progress = 0;
    state.phase = 'idle';
    state.fired = false;
    state.palmW = 0;
    state.quality = 0;
    state.rawName = 'none';
    state.lastCastAt = -1e9;
    stats.frames = 0;
    for (const k of Object.keys(stats.raw)) stats.raw[k] = 0;
    for (const k of Object.keys(stats.fired)) stats.fired[k] = 0;
    stats.ambiguous = 0;
    stats.droppedSize = 0;
    stats.multiHand = 0;
    stats.holdBlocked = 0;
    stats.flips = 0;
    stats.noHandFrames = 0;
  }

  return { state, stats, update, reset, classify: classifyLandmarks };
}

/**
 * 投票数组的多数结果。
 * @param {string[]} votes
 * @returns {'none'|'sword'|'fist'|'palm'}
 */
function majority(votes) {
  if (votes.length === 0) return 'none';
  const count = { none: 0, sword: 0, fist: 0, palm: 0 };
  for (const v of votes) count[v] = (count[v] || 0) + 1;
  let best = 'none';
  let bestN = -1;
  for (const k of Object.keys(count)) {
    if (count[k] > bestN) {
      bestN = count[k];
      best = k;
    }
  }
  return best;
}
