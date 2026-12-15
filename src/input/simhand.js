/**
 * 合成手部关键点生成器（仅调试用，不参与正式玩法）。
 *
 * 用途：当前预览环境没有摄像头，用它在浏览器里跑通「关键点 → 分类 → 施法 → 战斗」全链路，
 * 并提供可复现的手势样本给 Node 台架做识别率/误判统计。
 */

/** 四指参数：[MCP 的 x 偏移, 三节指骨长度] */
const FINGER_GEO = [
  [-0.055, [0.042, 0.030, 0.024]], // 食指
  [-0.018, [0.046, 0.033, 0.026]], // 中指
  [0.018, [0.043, 0.031, 0.024]],  // 无名指
  [0.052, [0.035, 0.026, 0.020]]   // 小指
];

/** 伸展时三节指骨的角度（相对竖直向上） */
const EXT_ANGLES = [0, 0, 0];
/** 弯曲时三节指骨的累计角度（弧度），折回掌心 */
const CUR_ANGLES = [55, 130, 205].map((d) => (d * Math.PI) / 180);

/**
 * 生成一只合成手的 21 个归一化关键点。
 * @param {Object} opt
 * @param {'sword'|'fist'|'palm'|'v'|'loose'} [opt.gesture] 目标姿态；
 *   'v' = 食指+中指（验证 ?sword=v）；'loose' = 食指伸+中指屈+无名小指伸（验证 ?sword=middle）
 * @param {number} [opt.cx] 掌心归一化 x
 * @param {number} [opt.cy] 掌心归一化 y
 * @param {number} [opt.roll] 手部旋转（弧度）
 * @param {number} [opt.scale] 手部尺寸缩放（模拟远近）
 * @param {number} [opt.noise] 每个关键点的高斯抖动幅度（归一化）
 * @returns {Array<{x:number,y:number,z:number}>} 21 个关键点，index 与 MediaPipe 一致
 */
export function makeHandLandmarks(opt = {}) {
  const { gesture = 'sword', cx = 0.5, cy = 0.55, roll = 0, scale = 1, noise = 0 } = opt;
  const open = {
    sword: [1, 0, 0, 0],
    fist: [0, 0, 0, 0],
    palm: [1, 1, 1, 1],
    v: [1, 1, 0, 0],
    // 食指伸 + 中指屈 + 无名指/小指伸：strict 下应为 none，middle 下应为 sword（用来对比三档方案）
    loose: [1, 0, 1, 1]
  }[gesture] || [0, 0, 0, 0];

  const pts = new Array(21);
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);

  /**
   * 局部坐标 → 归一化坐标（绕掌心旋转 + 缩放 + 平移）。
   * @param {number} x
   * @param {number} y
   * @returns {{x:number,y:number,z:number}}
   */
  const put = (x, y) => ({
    x: cx + (x * cos - y * sin) * scale,
    y: cy + (x * sin + y * cos) * scale,
    z: 0
  });

  // 0 腕
  pts[0] = put(0, 0.12);

  // 1-4 拇指（不参与判定，只保证骨架形状合理）
  pts[1] = put(-0.075, 0.075);
  pts[2] = put(-0.1, 0.045);
  pts[3] = put(-0.115, 0.015);
  pts[4] = put(-0.12, -0.01);

  // 5-20 四指：MCP / PIP / DIP / TIP
  FINGER_GEO.forEach((geo, fi) => {
    const [dx, lens] = geo;
    const angles = open[fi] ? EXT_ANGLES : CUR_ANGLES;
    let base = 5 + fi * 4;
    let px = dx;
    let py = 0.03;
    pts[base] = put(px, py);
    for (let s = 0; s < 3; s++) {
      px += Math.sin(angles[s]) * lens[s];
      py -= Math.cos(angles[s]) * lens[s];
      pts[base + 1 + s] = put(px, py);
    }
  });

  if (noise > 0) {
    for (const p of pts) {
      p.x += (Math.random() - 0.5) * 2 * noise;
      p.y += (Math.random() - 0.5) * 2 * noise;
    }
  }
  return pts;
}

/**
 * 双手术法验证时间轴（秒）：远 → 靠近 → 合十保持（确认 0.4 + 蓄力 0.9 → 释放）→ 分开
 * → 单手拳 → 单手掌 → 2.0×S 悬停（测冻结不触发）→ 合十后丢一只手（测中断）→ 空场。
 * 一圈约 13.3s，星陨冷却 8s，下一圈必然已冷却完毕。
 */
const TWO_SEGMENTS = [
  { dur: 2.0, mode: 'far' },
  { dur: 0.7, mode: 'approach' },
  { dur: 2.2, mode: 'hold' },
  { dur: 0.9, mode: 'separate' },
  { dur: 1.8, mode: 'single-fist' },
  { dur: 1.3, mode: 'single-palm' },
  { dur: 1.6, mode: 'hover' },
  { dur: 1.8, mode: 'lost' },
  { dur: 1.0, mode: 'none' }
];

/**
 * 创建一个「虚拟摄像头」：单手模式按节奏轮流摆出三种手势；双手模式按时间轴摆合十流程。
 * @param {{switchMs?:number, noise?:number, twoHand?:boolean}} [opt]
 * @returns {{detect:(now:number)=>Object|null, current:()=>string}}
 */
export function createSimHand(opt = {}) {
  const noise = opt.noise ?? 0.004;
  let id = 0;
  const t0 = performance.now();
  let lastTag = '';

  if (opt.twoHand) {
    const aspect = 16 / 9;
    const scale = 0.9;
    const cycle = TWO_SEGMENTS.reduce((sum, s) => sum + s.dur, 0);

    /**
     * 按「两掌距离 = ratio × S」摆出双手。
     * @param {number} ratio 两掌距离 / S
     * @param {string[]} gestures 两只手的姿态（左、右）
     * @param {number} dropAfter 丢掉右手的时间（秒），<=0 表示不丢
     * @param {number} local 段内已过时间（秒）
     * @returns {Array<Array<{x:number,y:number,z:number}>>}
     */
    const twoHands = (ratio, gestures, dropAfter, local) => {
      const sample = makeHandLandmarks({ gesture: 'palm', cx: 0, cy: 0, scale });
      const isoA = { x: sample[0].x * aspect, y: sample[0].y };
      const isoB = { x: sample[9].x * aspect, y: sample[9].y };
      const S = Math.hypot(isoA.x - isoB.x, isoA.y - isoB.y);
      const dx = (ratio * S) / aspect;
      const hands = [
        makeHandLandmarks({ gesture: gestures[0], cx: 0.5 - dx / 2, cy: 0.45, scale, noise }),
        makeHandLandmarks({ gesture: gestures[1], cx: 0.5 + dx / 2, cy: 0.45, scale, noise })
      ];
      if (dropAfter > 0 && local >= dropAfter) hands.pop();
      return hands;
    };

    return {
      detect(now) {
        const t = ((now - t0) / 1000) % cycle;
        let acc = 0;
        let seg = TWO_SEGMENTS[0];
        let local = 0;
        for (const s of TWO_SEGMENTS) {
          if (t < acc + s.dur) {
            seg = s;
            local = t - acc;
            break;
          }
          acc += s.dur;
        }
        const p = local / seg.dur;

        let hands = [];
        switch (seg.mode) {
          case 'far':
            hands = twoHands(3.2, ['palm', 'palm']);
            break;
          case 'approach':
            hands = twoHands(3.2 + (1.55 - 3.2) * p, ['palm', 'palm']);
            break;
          case 'hold':
            hands = twoHands(1.55, ['palm', 'palm']);
            break;
          case 'separate':
            hands = twoHands(1.55 + (3.4 - 1.55) * p, ['palm', 'palm']);
            break;
          case 'hover':
            // 实测比例约为标称的 0.93 倍，取 2.05 让它落在 1.8~2.2 的悬停带里
            hands = twoHands(2.05, ['palm', 'palm']);
            break;
          case 'lost':
            hands = twoHands(1.55, ['palm', 'palm'], 0.9, local);
            break;
          case 'single-fist':
            hands = [makeHandLandmarks({ gesture: 'fist', cx: 0.5, cy: 0.45, scale, noise })];
            break;
          case 'single-palm':
            hands = [makeHandLandmarks({ gesture: 'palm', cx: 0.5, cy: 0.45, scale, noise })];
            break;
          default:
            hands = [];
        }

        const tag = `${seg.mode}`;
        if (tag !== lastTag) {
          lastTag = tag;
          console.info(`[simtwo] 段：${tag}`);
        }
        if (hands.length === 0) return null;

        // 与 tracker 一致：按「镜像后的屏幕 x」排序，保证槽位语义相同
        const list = hands.map((landmarks, i) => ({
          landmarks,
          score: 0.95,
          label: i === 0 ? 'Left' : 'Right'
        }));
        list.sort((m, n) => (1 - n.landmarks[9].x) - (1 - m.landmarks[9].x));
        return { id: ++id, hands: list, handCount: list.length, aspect, detectMs: 2.1 };
      },
      current: () => lastTag
    };
  }

  const switchMs = opt.switchMs ?? 2400;
  // 'v' 与 'loose' 是两档替代方案的样本：strict 下都判 none，?sword=v / ?sword=middle 下应变为 sword
  const seq = ['sword', 'v', 'fist', 'loose', 'palm', 'v'];
  let lastIdx = -1;

  return {
    detect(now) {
      const step = Math.floor((now - t0) / switchMs) % seq.length;
      if (step !== lastIdx) {
        lastIdx = step;
        console.info(`[simhand] 切到姿态：${seq[step]}`);
      }
      const phase = (now - t0) / 1000;
      return {
        id: ++id,
        hands: [{
          landmarks: makeHandLandmarks({
            gesture: seq[step],
            cx: 0.5 + Math.cos(phase * 0.9) * 0.13,
            cy: 0.52 + Math.sin(phase * 0.75) * 0.1,
            roll: Math.sin(phase * 0.5) * 0.22,
            noise
          }),
          score: 0.95,
          label: 'Right'
        }],
        handCount: 1,
        aspect: 16 / 9,
        detectMs: 1.2
      };
    },
    current: () => seq[lastIdx < 0 ? 0 : lastIdx]
  };
}
