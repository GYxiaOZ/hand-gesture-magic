import { CONFIG } from '../config.js';
import { clamp, dist } from '../util/math.js';

/**
 * 手势判定：HandFrame（0~2 只手） → GestureState。
 * 全项目唯一知道「什么姿势叫什么手势」的模块，可脱离渲染单独台架调试。
 *
 * 判定顺序（《双手术法设计》3.2）：先判双手合十 → 有资格就冻结单手 → 否则只取主手走单手逻辑。
 * 单手三法规的判定与阈值与 v0.1 完全一致，双手只是新增一层前置判断。
 */

/** [mcp, pip, tip]：食指 / 中指 / 无名指 / 小指 */
export const FINGERS = [
  [5, 6, 8],
  [9, 10, 12],
  [13, 14, 16],
  [17, 18, 20]
];

/** 双手判定用的掌心关键点 */
const PALM = 9;
/** 双手姿态小窗投票长度（双手专用，3 帧取 2，抵消 400ms 窗口内的抖动） */
const TWO_VOTE = 3;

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
 *
 * 剑指按 CONFIG.gesture.swordMode 取三档之一（伸指条件之外的逻辑完全一致）：
 *   strict → 食指伸 + 中指/无名指/小指屈
 *   middle → 食指伸 + 中指屈（无名指/小指不参与）
 *   v      → 食指+中指伸 + 无名指/小指屈
 *
 * @param {Array<{x:number,y:number}>} L 21 个归一化关键点
 * @param {{extendHi?:number,extendLo?:number,swordMode?:'strict'|'middle'|'v'}} [opt] 阈值/方案覆盖（默认取 CONFIG）
 * @returns {{name:'sword'|'fist'|'palm'|'none', ratios:number[], states:string[], palmW:number, ambiguous:boolean, dropped:boolean, shape:'exact'|'loose'|'v'|'other'}}
 */
export function classifyLandmarks(L, opt = {}) {
  const hi = opt.extendHi ?? CONFIG.gesture.extendHi;
  const lo = opt.extendLo ?? CONFIG.gesture.extendLo;
  const swordMode = opt.swordMode ?? CONFIG.gesture.swordMode;
  const pw = palmWidth(L);

  // 手太远 / 太近：关键点不可信，整帧作废
  const dropped = pw < CONFIG.gesture.minPalmSize || pw > CONFIG.gesture.maxPalmSize;
  const ratios = FINGERS.map((f) => fingerRatio(L, f));
  const states = ratios.map((r) => stateOf(r, hi, lo));

  // 伸展倾向（不确定算伸展）/ 弯曲倾向（不确定算弯曲）
  const isExt = (i) => states[i] !== 'cur';
  const isCur = (i) => states[i] !== 'ext';

  // 三种剑指形态（与当前方案无关，始终统计，供 debug 判断要不要切方案）
  const exact = isExt(0) && isCur(1) && isCur(2) && isCur(3);
  const indexMiddleCur = isExt(0) && isCur(1);
  const vShape = isExt(0) && isExt(1) && isCur(2) && isCur(3);
  const shape = exact ? 'exact' : indexMiddleCur ? 'loose' : vShape ? 'v' : 'other';

  const swordOk = swordMode === 'v' ? vShape : swordMode === 'middle' ? indexMiddleCur : exact;

  const matches = [];
  if (swordOk) matches.push('sword');
  if (isCur(0) && isCur(1) && isCur(2) && isCur(3)) matches.push('fist');
  const extCount = [0, 1, 2, 3].filter(isExt).length;
  if (isExt(0) && isExt(1) && extCount >= 3) matches.push('palm');

  const ambiguous = matches.length > 1;
  const name = dropped || ambiguous || matches.length === 0 ? 'none' : matches[0];
  return { name, ratios, states, palmW: pw, ambiguous, dropped, shape };
}

/**
 * 归一化坐标 → 各向同性空间（x 乘宽高比），保证距离/高度差不受画面比例拉伸影响。
 * @param {{x:number,y:number}} p 归一化坐标
 * @param {number} aspect 视频宽高比
 * @returns {{x:number,y:number}}
 */
function iso(p, aspect) {
  return { x: p.x * aspect, y: p.y };
}

/**
 * @typedef {Object} HandSlot
 * @property {Array<{x:number,y:number,z:number}>} landmarks 该手 21 点（原始未平滑）
 * @property {'Left'|'Right'|'Unknown'} label 镜像修正后的左右手（仅展示用）
 * @property {'none'|'sword'|'fist'|'palm'} name 该手手势
 * @property {boolean} isPalm 是否「张开手掌」（3 帧取 2 的双手专用投票结果）
 * @property {{x:number,y:number}} palmCenter 掌心画布坐标（EMA 平滑）
 * @property {number} palmW 掌宽（归一化），骨架线宽缩放用
 * @property {number} S 掌心尺度（手腕→中指根，各向同性），双手阈值归一化用
 * @property {number} quality 置信度
 * @property {boolean} visible 本帧是否检测到
 * @property {number} lostMs 已丢失时长（毫秒）
 */

/**
 * @typedef {Object} TwoHandState
 * @property {'idle'|'hover'|'confirm'|'charge'|'release'} state 双手状态机
 * @property {boolean} frozen 是否冻结单手施法
 * @property {number} distRatio 两掌距离 ÷ S；不足两只手时为 -1
 * @property {number} holdMs 合十确认已累计时长
 * @property {number} chargeMs 蓄力已累计时长
 * @property {number} progress 进度：hover/confirm 为 holdMs/confirmMs，charge 为 chargeMs/chargeMs
 * @property {{x:number,y:number}} center 两掌中点（画布坐标）
 * @property {{x:number,y:number}} a 左手掌心（画布坐标）
 * @property {{x:number,y:number}} b 右手掌心（画布坐标）
 * @property {boolean} paused 是否因丢手暂停计时
 * @property {number} missMs 丢手持续时长
 * @property {boolean} fired 本帧是否刚完成释放
 * @property {'lost'|'separated'|'pose'|null} cancelEvent 本帧的中断事件（由 main 施加半额冷却）
 * @property {boolean} bothPalm 两只手是否都是「张开手掌」
 * @property {boolean} aligned 高度与尺度是否对齐（排除两人的手）
 */

/**
 * @typedef {Object} SignalState
 * @property {number} noHandMs 连续无手时长（毫秒）
 * @property {number} lowQualityMs 质量低于 minQuality 的累计时长（毫秒）
 * @property {number} qualityEma 主手质量 EMA（0..1）
 * @property {number} qualityGate 当前生效的施法质量门槛（降级后取 coach.fallbackMin）
 * @property {boolean} degraded 是否处于「质量长期偏低 → 放宽门槛」降级态
 * @property {number} recoverMs 质量恢复计时（用于退出降级）
 * @property {'ok'|'no-hand'|'no-hand-long'|'too-far'|'too-near'|'low-quality'} hint 引导提示分级
 */

/**
 * @typedef {Object} GestureState
 * @property {'none'|'sword'|'fist'|'palm'} name 主手手势（冻结时为 none）
 * @property {number} heldMs 当前手势连续保持时长（毫秒）
 * @property {number} progress heldMs / holdMs，0..1
 * @property {'idle'|'ready'|'casting'} phase 渲染态：待机 / 就绪 / 施法瞬间
 * @property {boolean} fired 本帧是否刚跨过保持阈值（边沿触发，一帧最多一次）
 * @property {{x:number,y:number}} palmCenter 主手掌心画布坐标（EMA 平滑）
 * @property {number} palmW 主手掌宽（归一化）
 * @property {number} quality 主手关键点可信度 0..1
 * @property {string} rawName 主手本帧原始分类（未投票），供调试观察
 * @property {number} lastSeenAt 最近一次检测到任一手的时刻
 * @property {number} lastCastAt 最近一次手势施法的时刻
 * @property {(HandSlot|null)[]} hands 两只手槽（0=画面左，1=画面右）
 * @property {number} handCount 本帧手数
 * @property {TwoHandState} two 双手状态
 * @property {SignalState} signal 引导/降级信号（HUD 文案与质量门槛都读它）
 * @property {number} primaryIndex 主手槽位（-1 表示没有手）
 */

/**
 * @typedef {Object} GestureStats
 * @property {number} frames 已分类帧数（按手计）
 * @property {number} validFrames 掌宽在 [minPalmSize,maxPalmSize] 内的帧数（形态占比的分母）
 * @property {{exact:number,loose:number,v:number,other:number}} shapes 剑指形态计数（与当前方案无关）
 * @property {Record<string,number>} raw 原始分类分布
 * @property {Record<string,number>} fired 各手势触发的施法次数
 * @property {number} ambiguous 同时命中多个手势的帧数（误判风险指标）
 * @property {number} droppedSize 因掌宽超范围被丢弃的帧数
 * @property {number} droppedFar 其中「手太远」（palmW < minPalmSize）
 * @property {number} droppedNear 其中「手太近」（palmW > maxPalmSize）
 * @property {number} lowQualityFrames 质量低于 minQuality 的帧数
 * @property {number} qualityBlocked 达到保持时长但质量不足而未施法的次数
 * @property {number} holdBlocked 达到保持时长但被防重触发闸门拦下的次数
 * @property {number} flips 剑指↔张掌 相邻帧翻转次数（决定剑指方案的关键指标）
 * @property {number} noHandFrames 未检测到手的帧数
 * @property {number} twoFrames 两手掌都在场的帧数
 * @property {number[]} distBuckets 双手掌距分布：≤enter / enter~freeze / freeze~exit / >exit
 * @property {number} freezeFrames 单手被冻结的帧数
 * @property {number} twoConfirm 进入合十确认的次数
 * @property {number} twoCharge 进入蓄力的次数
 * @property {number} twoRelease 完成释放的次数
 * @property {{lost:number,separated:number,pose:number}} twoCancel 中断次数（按原因）
 * @property {number} twoPauseMs 丢手暂停累计时长
 */

/**
 * 创建手势状态机（每个游戏实例一份，reset 后统计清零）。
 * @param {Object} deps 依赖
 * @param {(nx:number,ny:number)=>{x:number,y:number}} deps.mapPoint 归一化坐标 → 逻辑画布坐标
 * @param {()=>number} [deps.getDetectInterval] 当前识别间隔（自适应降档后变化）
 * @returns {{state:GestureState, stats:GestureStats, update:Function, reset:Function, classify:Function}}
 */
export function createGesture({ mapPoint, getDetectInterval }) {
  const cfg = CONFIG.gesture;
  const twoCfg = CONFIG.twoHand;
  const detectInterval = getDetectInterval || (() => CONFIG.tracker.detectIntervalMs);

  /** @type {HandSlot[]} */
  const handSlots = [null, null];
  /** 每槽的「是否张开手掌」小窗投票 */
  const palmVotes = [[], []];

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
    lastCastAt: -1e9,
    hands: handSlots,
    handCount: 0,
    primaryIndex: -1,
    signal: {
      noHandMs: 0,
      lowQualityMs: 0,
      qualityEma: 0,
      qualityGate: cfg.minQuality,
      degraded: false,
      recoverMs: 0,
      hint: 'ok'
    },
    two: {
      state: 'idle',
      frozen: false,
      distRatio: -1,
      holdMs: 0,
      chargeMs: 0,
      progress: 0,
      center: { x: CONFIG.view.w / 2, y: CONFIG.view.h / 2 },
      a: { x: 0, y: 0 },
      b: { x: 0, y: 0 },
      paused: false,
      missMs: 0,
      fired: false,
      cancelEvent: null,
      bothPalm: false,
      aligned: false
    }
  };

  /** @type {GestureStats} */
  const stats = {
    frames: 0,
    validFrames: 0,
    shapes: { exact: 0, loose: 0, v: 0, other: 0 },
    raw: { none: 0, sword: 0, fist: 0, palm: 0 },
    fired: { sword: 0, fist: 0, palm: 0, starfall: 0 },
    ambiguous: 0,
    droppedSize: 0,
    droppedFar: 0,
    droppedNear: 0,
    lowQualityFrames: 0,
    qualityBlocked: 0,
    holdBlocked: 0,
    flips: 0,
    noHandFrames: 0,
    twoFrames: 0,
    distBuckets: [0, 0, 0, 0],
    freezeFrames: 0,
    twoConfirm: 0,
    twoCharge: 0,
    twoRelease: 0,
    twoCancel: { lost: 0, separated: 0, pose: 0 },
    twoPauseMs: 0
  };

  let votes = [];
  let lastFrameId = -1;
  let prevRaw = '';
  let missMs = 0;
  let armed = false;          // 施法后置位，手势变化才复位（防「按住狂放」）
  let blockedCounted = false;
  let qualityBlockedCounted = false;
  let quality = 0;
  let palmW = 0;
  let freezeElapsed = 0;      // 冻结已持续时长（超过 confirmMs 未确认则解除）
  let freezeLocked = false;   // 本轮冻结已放弃，需等条件解除后才允许再次冻结
  let lastPrimary = -1;
  let votedFrameId = -1;      // 单人投票去重：同一识别帧只投一票

  /**
   * 把手槽按「屏幕 x」归属到 0 / 1 槽位，避免单手进出时身份跳变。
   * @param {{hands:Array}} frame 识别帧
   * @returns {Array<{slot:number, hand:any}>} 本帧的归属结果
   */
  function assignSlots(frame) {
    const list = frame.hands.slice(0, 2);
    if (list.length === 2) {
      return [
        { slot: 0, hand: list[0] },
        { slot: 1, hand: list[1] }
      ];
    }
    // 单手：优先贴到上一帧最近的槽位；两槽都空则按画面左右决定
    const hand = list[0];
    const p = mapPoint(hand.landmarks[PALM].x, hand.landmarks[PALM].y);
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < 2; i++) {
      const s = handSlots[i];
      if (!s) continue;
      const d = dist(s.palmCenter, p);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) return [{ slot: best, hand }];
    return [{ slot: p.x < CONFIG.view.w / 2 ? 0 : 1, hand }];
  }

  /**
   * 汇总「看不到手 / 手太远太近 / 质量长期偏低」三类真机问题，产出可渲染的信号。
   * 只影响提示与施法质量门槛，不改变手势判定顺序、投票与保持机制。
   * @param {number} dt 帧间隔（秒）
   * @param {HandSlot|null} hand 主手槽
   */
  function updateSignal(dt, hand) {
    const sig = state.signal;
    const k = cfg.coach;
    const hasHand = state.handCount > 0;

    sig.noHandMs = hasHand ? 0 : missMs;

    if (hasHand && hand) {
      const q = clamp(hand.quality || 0, 0, 1);
      if (q > 0) {
        sig.qualityEma = sig.qualityEma > 0 ? sig.qualityEma + (q - sig.qualityEma) * 0.2 : q;
        if (q < cfg.minQuality) {
          // 低质量累加；回到门槛以上时按 2 倍速回退，避免抖动时长期停在降级态
          sig.lowQualityMs += dt * 1000;
          sig.recoverMs = 0;
        } else {
          sig.lowQualityMs = Math.max(0, sig.lowQualityMs - dt * 2000);
          sig.recoverMs += dt * 1000;
        }
      }
    } else {
      sig.qualityEma = 0;
      sig.lowQualityMs = 0;
      sig.recoverMs = 0;
    }

    // 降级：连续低质量 ≥ fallbackMs → 放宽施法质量门槛；恢复 ≥ recoverMs → 自动回到 minQuality
    if (!sig.degraded && sig.lowQualityMs >= k.fallbackMs) sig.degraded = true;
    if (sig.degraded && sig.recoverMs >= k.recoverMs) sig.degraded = false;
    sig.qualityGate = sig.degraded ? k.fallbackMin : cfg.minQuality;

    // 提示分级（优先级：无手 > 距离 > 质量）
    if (!hasHand) {
      sig.hint = sig.noHandMs >= k.keyboardMs ? 'no-hand-long'
        : sig.noHandMs >= k.noHandMs ? 'no-hand' : 'ok';
    } else if (hand && hand.palmW > 0 && hand.palmW < cfg.minPalmSize) {
      sig.hint = 'too-far';
    } else if (hand && hand.palmW > cfg.maxPalmSize) {
      sig.hint = 'too-near';
    } else if (sig.lowQualityMs >= k.lowQualityMs) {
      sig.hint = 'low-quality';
    } else {
      sig.hint = 'ok';
    }
  }

  /**
   * 每帧更新（渲染帧率调用；识别帧由 frame.id 去重后参与投票）。
   * @param {import('./tracker.js').HandFrame|null} frame 最新识别结果
   * @param {number} now performance.now()
   * @param {number} dt 帧间隔（秒）
   * @param {{starfallCd:number, recovery:number}} [gate] 星陨冷却与后摇（影响是否冻结单手）
   * @returns {GestureState}
   */
  function update(frame, now, dt, gate = {}) {
    const starCd = gate.starfallCd ?? 0;
    const two = state.two;
    two.fired = false;
    two.cancelEvent = null;
    state.fired = false;

    // ---- 逐手更新（只在新的识别帧上做分类） ----
    const alive = !!frame;
    if (alive && frame.id !== lastFrameId) {
      lastFrameId = frame.id;
      const assignments = assignSlots(frame);
      const seen = [false, false];

      for (const { slot, hand } of assignments) {
        seen[slot] = true;
        const L = hand.landmarks;
        const c = classifyLandmarks(L);
        const score = clamp(hand.score ?? 0, 0, 1);
        const p = mapPoint(L[PALM].x, L[PALM].y);
        const pIso = iso(L[PALM], frame.aspect || 1.7778);
        const sVal = dist(iso(L[0], frame.aspect || 1.7778), pIso);

        palmVotes[slot].push(c.name === 'palm' && !c.dropped);
        if (palmVotes[slot].length > TWO_VOTE) palmVotes[slot].shift();
        const palmCount = palmVotes[slot].filter(Boolean).length;

        const prev = handSlots[slot];
        handSlots[slot] = {
          landmarks: L,
          label: hand.label || 'Unknown',
          name: c.dropped ? 'none' : c.name,
          isPalm: !c.dropped && palmCount >= 2,
          palmCenter: prev
            ? { x: prev.palmCenter.x + (p.x - prev.palmCenter.x) * 0.5, y: prev.palmCenter.y + (p.y - prev.palmCenter.y) * 0.5 }
            : p,
          palmW: c.palmW,
          S: sVal,
          quality: c.dropped ? 0 : score,
          visible: true,
          lostMs: 0
        };

        if (c.dropped) {
          stats.droppedSize++;
          if (c.palmW < cfg.minPalmSize) stats.droppedFar++;
          else stats.droppedNear++;
        } else {
          stats.validFrames++;
          stats.shapes[c.shape]++;
          if (score < cfg.minQuality) stats.lowQualityFrames++;
        }
        if (c.ambiguous) stats.ambiguous++;
        stats.frames++;
        stats.raw[c.dropped ? 'none' : c.name]++;
        if ((prevRaw === 'sword' && c.name === 'palm') || (prevRaw === 'palm' && c.name === 'sword')) stats.flips++;
        prevRaw = c.name;
      }

      // 本帧没出现的手槽：标记为不可见，清空其投票
      for (let i = 0; i < 2; i++) {
        if (seen[i]) continue;
        if (handSlots[i]) handSlots[i].visible = false;
        palmVotes[i].length = 0;
      }
    }

    // 本帧完全没检测到手：所有手槽置为不可见
    if (!alive) {
      for (let i = 0; i < 2; i++) {
        if (handSlots[i]) handSlots[i].visible = false;
        palmVotes[i].length = 0;
      }
    }

    // 丢失计时：只要有手就归零，全无手则累加
    const visibleHands = handSlots.filter((s) => s && s.visible);
    const handCount = visibleHands.length;
    state.handCount = handCount;
    if (handCount > 0) {
      state.lastSeenAt = now;
      missMs = 0;
    } else {
      missMs += dt * 1000;
      stats.noHandFrames++;
    }

    // ---- 双手几何量 ----
    const [h0, h1] = handSlots;
    const twoVisible = !!(h0 && h0.visible && h1 && h1.visible);
    let distRatio = -1;
    let aligned = false;
    let bothPalm = false;
    if (twoVisible) {
      const S = (h0.S + h1.S) / 2;
      const aspect = frame ? frame.aspect || 1.7778 : 1.7778;
      const aIso = iso(h0.landmarks[PALM], aspect);
      const bIso = iso(h1.landmarks[PALM], aspect);
      distRatio = S > 1e-5 ? dist(aIso, bIso) / S : -1;
      const heightOk = Math.abs(aIso.y - bIso.y) <= twoCfg.heightAlign * S;
      const scaleOk = Math.abs(h0.S - h1.S) <= twoCfg.scaleDiff * Math.max(h0.S, h1.S);
      aligned = heightOk && scaleOk;
      bothPalm = h0.isPalm && h1.isPalm;
      two.a = { ...h0.palmCenter };
      two.b = { ...h1.palmCenter };
      two.center = { x: (two.a.x + two.b.x) / 2, y: (two.a.y + two.b.y) / 2 };
    } else if (handSlots[0]) {
      two.a = { ...handSlots[0].palmCenter };
      two.b = { ...handSlots[0].palmCenter };
    }
    two.distRatio = distRatio;
    two.bothPalm = twoVisible && bothPalm;
    two.aligned = twoVisible && aligned;
    if (twoVisible && bothPalm) stats.twoFrames++;
    // 掌距分布：调 1.8 / 2.2 / 2.4 三道门槛时看这四桶，而不是只看瞬时值
    if (twoVisible && bothPalm && aligned && distRatio >= 0) {
      const b = distRatio <= twoCfg.enterDist ? 0
        : distRatio <= twoCfg.freezeDist ? 1
          : distRatio <= twoCfg.exitDist ? 2 : 3;
      stats.distBuckets[b]++;
    }

    const candidate = twoVisible && bothPalm && aligned && distRatio >= 0 && distRatio <= twoCfg.freezeDist;

    // ---- 双手状态机（先判双手） ----
    const wasTwo = two.state === 'confirm' || two.state === 'charge';

    if (wasTwo && handCount < 2) {
      // 丢手：400ms 内暂停计时、保留光球；超时中断
      two.missMs += dt * 1000;
      stats.twoPauseMs += dt * 1000;
      two.paused = true;
      if (two.missMs > twoCfg.lostHoldMs) {
        fireCancel('lost');
      }
    } else if (wasTwo && twoVisible) {
      two.missMs = 0;
      two.paused = false;
      const broke = !bothPalm || !aligned || distRatio > twoCfg.exitDist;
      if (broke) fireCancel(bothPalm && aligned ? 'separated' : 'pose');
    } else {
      if (wasTwo) fireCancel('separated');
      two.missMs = 0;
      two.paused = false;
    }

    // 冻结 / 蓄力 / 悬停判定（先判双手，命中就冻结单手）
    const chargingOk = twoVisible && bothPalm && aligned && distRatio >= 0 &&
      distRatio <= twoCfg.exitDist && starCd <= 0 && (gate.recovery ?? 0) <= 0;
    const canFreeze = candidate && starCd <= 0 && (gate.recovery ?? 0) <= 0;

    if (two.state === 'charge' && chargingOk) {
      two.frozen = true;
      if (!two.paused) {
        two.chargeMs += dt * 1000;
        const total = CONFIG.spell.starfall.chargeMs;
        two.progress = clamp(two.chargeMs / total, 0, 1);
        if (two.chargeMs >= total) {
          two.state = 'idle';
          two.holdMs = 0;
          two.chargeMs = 0;
          two.progress = 1;
          two.frozen = false;
          two.fired = true;
          freezeLocked = true;
          stats.twoRelease++;
          stats.fired.starfall++;
        }
      }
    } else if (canFreeze && !freezeLocked) {
      two.frozen = true;
      stats.freezeFrames++;
      if (distRatio <= twoCfg.enterDist) {
        // 已经在"合十距离"内：清零悬停计时，正常累计确认时长
        freezeElapsed = 0;
        two.holdMs += dt * 1000;
        if (two.state === 'idle') {
          two.state = 'hover';
          stats.twoConfirm++;
        }
        if (two.holdMs >= twoCfg.confirmMs) {
          two.state = 'charge';
          two.chargeMs = 0;
          two.progress = 0;
          stats.twoCharge++;
        }
      } else {
        // 1.8~2.2×S 悬停：冻结但不计入确认；悬停满 400ms 仍未靠近 → 解除冻结
        two.holdMs = 0;
        freezeElapsed += dt * 1000;
        if (freezeElapsed >= twoCfg.confirmMs) {
          two.frozen = false;
          freezeLocked = true;
          two.state = 'idle';
          two.progress = 0;
        }
      }
      two.progress = two.state === 'charge'
        ? two.progress
        : clamp(two.holdMs / twoCfg.confirmMs, 0, 1);
    } else {
      two.frozen = false;
      // 悬停放弃后解锁：只要两掌真正进到合十距离内（或条件已不成立）就允许再次冻结，
      // 这样"远→凑近"的正常操作不会被上一次悬停的放弃状态挡住。
      if (!candidate || distRatio <= twoCfg.enterDist) freezeLocked = false;
      if (two.state !== 'charge') {
        two.state = 'idle';
        two.holdMs = 0;
        two.chargeMs = 0;
        two.progress = 0;
      }
    }

    // ---- 主手选择：面积（S）最大且置信度最高 ----
    let primaryIndex = -1;
    let bestScore = -1;
    for (let i = 0; i < 2; i++) {
      const s = handSlots[i];
      if (!s || !s.visible) continue;
      const score = s.S * s.quality;
      if (score > bestScore) {
        bestScore = score;
        primaryIndex = i;
      }
    }
    state.primaryIndex = primaryIndex;

    // ---- 引导信号：在冻结 / 彻底丢手的早退之前算，保证 HUD 任何时都有读数 ----
    updateSignal(dt, primaryIndex >= 0 ? handSlots[primaryIndex] : null);

    if (primaryIndex !== lastPrimary) {
      lastPrimary = primaryIndex;
      votes = [];
      armed = false;
      blockedCounted = false;
      qualityBlockedCounted = false;
      state.heldMs = 0;
    }

    // ---- 单手逻辑（与 v0.1 一致，仅在未冻结时推进） ----
    const primary = primaryIndex >= 0 ? handSlots[primaryIndex] : null;
    const lost = missMs > cfg.loseFrames * detectInterval();

    if (primary) {
      const rawName = primary.name === 'none' ? 'none' : primary.name;
      state.rawName = rawName;
      quality = primary.quality;
      palmW = primary.palmW;
      state.palmCenter = { ...primary.palmCenter };
    }

    if (two.frozen) {
      // 冻结期间两只手都不放单手术法，且不累积
      votes = [];
      state.name = 'none';
      state.heldMs = 0;
      state.progress = 0;
      armed = false;
      state.quality = primary ? primary.quality : 0;
      state.palmW = palmW;
      state.phase = two.state === 'charge' ? 'casting' : 'idle';
      return state;
    }

    if (primary && frame && frame.id !== votedFrameId) {
      // 同一识别帧只投票一次（渲染帧率高于识别帧率）
      votedFrameId = frame.id;
      const rawName = primary.name === 'none' ? 'none' : primary.name;
      votes.push(rawName);
      if (votes.length > cfg.voteWindow) votes.shift();
    }

    // 手丢失超过 trailHoldMs → 彻底清空
    if (!primary && missMs > cfg.trailHoldMs) {
      votes = [];
      prevRaw = '';
      armed = false;
      state.name = 'none';
      state.rawName = 'none';
      state.heldMs = 0;
      state.progress = 0;
      state.phase = 'idle';
      state.quality = 0;
      return state;
    }

    const name = majority(votes);
    if (name !== state.name) {
      state.name = name;
      state.heldMs = 0;
      armed = false;
      blockedCounted = false;
      qualityBlockedCounted = false;
    } else if (primary && !lost) {
      state.heldMs += dt * 1000;
    }

    state.quality = primary ? quality : 0;
    state.palmW = palmW;
    state.progress = clamp(state.heldMs / cfg.holdMs, 0, 1);

    // 边沿触发：跨过 holdMs 的那一帧产生一次 fired
    const nearReady = !!primary && !lost && name !== 'none' && state.heldMs >= cfg.holdMs;
    if (nearReady && !armed) {
      if (state.quality < state.signal.qualityGate) {
        // 质量不足：不施法，单独计数（区分「环境差」与「防重触发闸门」两类拦截）
        if (!qualityBlockedCounted) {
          qualityBlockedCounted = true;
          stats.qualityBlocked++;
        }
      } else if (now - state.lastCastAt >= cfg.retriggerGuardMs) {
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

  /**
   * 中断双手流程。蓄力阶段中断才罚半额冷却（确认阶段没放出去，不罚）。
   * @param {'lost'|'separated'|'pose'} reason
   */
  function fireCancel(reason) {
    const two = state.two;
    const wasCharging = two.state === 'charge';
    if (wasCharging) stats.twoCancel[reason] = (stats.twoCancel[reason] || 0) + 1;
    two.state = 'idle';
    two.holdMs = 0;
    two.chargeMs = 0;
    two.progress = 0;
    two.missMs = 0;
    two.paused = false;
    two.frozen = false;
    freezeLocked = true;
    if (wasCharging) two.cancelEvent = reason;
  }

  /** 重置到干净状态（重开一局用）。 */
  function reset() {
    votes = [];
    lastFrameId = -1;
    prevRaw = '';
    missMs = 0;
    armed = false;
    blockedCounted = false;
    qualityBlockedCounted = false;
    quality = 0;
    palmW = 0;
    freezeElapsed = 0;
    freezeLocked = false;
    lastPrimary = -1;
    handSlots[0] = null;
    handSlots[1] = null;
    palmVotes[0].length = 0;
    palmVotes[1].length = 0;

    Object.assign(state, {
      name: 'none',
      heldMs: 0,
      progress: 0,
      phase: 'idle',
      fired: false,
      palmW: 0,
      quality: 0,
      rawName: 'none',
      lastCastAt: -1e9,
      handCount: 0,
      primaryIndex: -1
    });
    Object.assign(state.two, {
      state: 'idle',
      frozen: false,
      distRatio: -1,
      holdMs: 0,
      chargeMs: 0,
      progress: 0,
      paused: false,
      missMs: 0,
      fired: false,
      cancelEvent: null
    });
    Object.assign(state.signal, {
      noHandMs: 0,
      lowQualityMs: 0,
      qualityEma: 0,
      qualityGate: cfg.minQuality,
      degraded: false,
      recoverMs: 0,
      hint: 'ok'
    });

    stats.frames = 0;
    stats.validFrames = 0;
    for (const k of Object.keys(stats.shapes)) stats.shapes[k] = 0;
    for (const k of Object.keys(stats.raw)) stats.raw[k] = 0;
    for (const k of Object.keys(stats.fired)) stats.fired[k] = 0;
    stats.ambiguous = 0;
    stats.droppedSize = 0;
    stats.droppedFar = 0;
    stats.droppedNear = 0;
    stats.lowQualityFrames = 0;
    stats.qualityBlocked = 0;
    stats.holdBlocked = 0;
    stats.flips = 0;
    stats.noHandFrames = 0;
    stats.twoFrames = 0;
    stats.distBuckets[0] = 0;
    stats.distBuckets[1] = 0;
    stats.distBuckets[2] = 0;
    stats.distBuckets[3] = 0;
    stats.freezeFrames = 0;
    stats.twoConfirm = 0;
    stats.twoCharge = 0;
    stats.twoRelease = 0;
    stats.twoCancel.lost = 0;
    stats.twoCancel.separated = 0;
    stats.twoCancel.pose = 0;
    stats.twoPauseMs = 0;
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
