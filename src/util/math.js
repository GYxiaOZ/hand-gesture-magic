/** 数学与小工具（无副作用，浏览器与 Node 台架共用）。 */

/**
 * 把 v 夹在 [min, max]。
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * 线性插值。
 * @param {number} a 起点
 * @param {number} b 终点
 * @param {number} t 0..1
 * @returns {number}
 */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * 两点距离。
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @returns {number}
 */
export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 平移到目标点、长度 len 的单位向量分量。
 * @param {{x:number,y:number}} from
 * @param {{x:number,y:number}} to
 * @returns {{x:number,y:number}} 单位方向（重合时返回 {1,0}）
 */
export function dir(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: 1, y: 0 };
  return { x: dx / len, y: dy / len };
}

/**
 * 区间随机数。
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function rand(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * 从数组里取离 origin 最近的元素。
 * @template T
 * @param {T[]} list
 * @param {{x:number,y:number}} origin
 * @param {(item:T)=>{x:number,y:number}} getPos 取坐标
 * @returns {T|null}
 */
export function nearest(list, origin, getPos) {
  let best = null;
  let bestD = Infinity;
  for (const item of list) {
    const d = dist(getPos(item), origin);
    if (d < bestD) {
      bestD = d;
      best = item;
    }
  }
  return best;
}

/**
 * 指数平滑。
 * @param {number} prev 上一帧值
 * @param {number} next 本帧值
 * @param {number} alpha 0..1，越大越跟随
 * @returns {number}
 */
export function ema(prev, next, alpha) {
  return prev + (next - prev) * alpha;
}
