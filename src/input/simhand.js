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
 * @param {'sword'|'fist'|'palm'|'v'} [opt.gesture] 目标姿态；'v' = 食指+中指（应被判为无手势）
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
    v: [1, 1, 0, 0]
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
 * 创建一个「虚拟摄像头」：按节奏轮流摆出三种手势，供无摄像头环境验证。
 * @param {{switchMs?:number, noise?:number}} [opt]
 * @returns {{detect:(now:number)=>({id:number,landmarks:Array<{x:number,y:number,z:number}>,score:number,handCount:number,detectMs:number}|null), current:()=>string}}
 */
export function createSimHand(opt = {}) {
  const switchMs = opt.switchMs ?? 2400;
  const noise = opt.noise ?? 0.004;
  const seq = ['sword', 'v', 'fist', 'v', 'palm', 'v'];
  let id = 0;
  const t0 = performance.now();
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
        landmarks: makeHandLandmarks({
          gesture: seq[step],
          cx: 0.5 + Math.cos(phase * 0.9) * 0.13,
          cy: 0.52 + Math.sin(phase * 0.75) * 0.1,
          roll: Math.sin(phase * 0.5) * 0.22,
          noise
        }),
        score: 0.95,
        handCount: 1,
        detectMs: 1.2
      };
    },
    current: () => seq[lastIdx < 0 ? 0 : lastIdx]
  };
}
