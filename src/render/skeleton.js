import { CONFIG } from '../config.js';
import { clamp, dist } from '../util/math.js';

/**
 * 骨架绘制：最多两只手，各 21 关键点 + 连线。
 * 三态沿用（待机青白 / 就绪纯白脉动 / 施法法术色），并叠加双手专属状态：
 * - 双手在场且掌心 ≤2.2×S：两掌之间淡金色虚线（"快要连上"的预告）
 * - 合十确认 / 蓄力：两手骨架同步转金色 #FFD66B，线宽 3.5px
 * - 释放瞬间：线宽 3→9px（80ms）后回落
 *
 * 绘制用平滑后的坐标，判定用原始坐标（平滑只在本模块内部，避免污染逻辑）。
 */

/** 标准手部连接关系（21 条线：掌心 5 边 + 五指各 3~4 段） */
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

/** 指尖关键点 */
const TIPS = [4, 8, 12, 16, 20];

/** 双手金色 */
const GOLD = '#ffd66b';

/**
 * 创建骨架绘制器（内部持有每只手的平滑缓存）。
 * @param {{mapPoint:(nx:number,ny:number)=>{x:number,y:number}}} deps 坐标映射
 * @returns {{draw:Function, reset:()=>void}}
 */
export function createSkeleton({ mapPoint }) {
  /** 两个手槽的平滑缓存（0=画面左，1=画面右） */
  const smoothSlots = [null, null];
  const SMOOTH_ALPHA = 0.5;

  /**
   * 平滑一只手的关键点并映射到画布坐标。
   * @param {number} slot 槽位
   * @param {Array<{x:number,y:number}>} L 该手 21 点
   * @returns {Array<{x:number,y:number}>} 画布坐标
   */
  function smoothAndMap(slot, L) {
    let s = smoothSlots[slot];
    if (!s) s = L.map((p) => ({ x: p.x, y: p.y }));
    else for (let i = 0; i < 21; i++) {
      s[i].x += (L[i].x - s[i].x) * SMOOTH_ALPHA;
      s[i].y += (L[i].y - s[i].y) * SMOOTH_ALPHA;
    }
    smoothSlots[slot] = s;
    return s.map((p) => mapPoint(p.x, p.y));
  }

  return {
    /**
     * 绘制骨架层。
     * @param {CanvasRenderingContext2D} ctx
     * @param {import('../input/tracker.js').HandFrame|null} frame 最新识别帧
     * @param {import('../input/gesture.js').GestureState} gs 手势状态
     * @param {number} now performance.now()
     * @param {{lastCastType:string|null, lastCastAt:number}} view 最近一次施法
     */
    draw(ctx, frame, gs, now, view) {
      const hands = gs.hands || [];
      const present = hands.filter((h) => h && h.visible);

      if (present.length === 0) {
        smoothSlots[0] = null;
        smoothSlots[1] = null;
        return;
      }

      const casting = now - view.lastCastAt < 180;
      const castColor = castColorOf(view.lastCastType);
      const charging = gs.two.state === 'charge';
      const starPulse = view.lastCastType === 'starfall' && now - view.lastCastAt < 90;

      // 双手距离足够近但仍未蓄力：两掌之间画淡金色虚线预告
      const both = present.length === 2;
      if (both && gs.two.distRatio > 0 && gs.two.distRatio <= CONFIG.twoHand.freezeDist && !charging) {
        drawLink(ctx, gs.two.a, gs.two.b, 'rgba(255,214,107,0.5)', now);
      }
      if (both && charging) {
        drawLink(ctx, gs.two.a, gs.two.b, 'rgba(255,214,107,0.85)', now);
      }

      for (let slot = 0; slot < 2; slot++) {
        const h = hands[slot];
        if (!h || !h.visible || !h.landmarks) {
          smoothSlots[slot] = null;
          continue;
        }
        const pts = smoothAndMap(slot, h.landmarks);
        const scale = clamp((h.palmW || 0.11) / 0.11, 0.65, 1.45);
        const isPrimary = slot === gs.primaryIndex;
        const ready = isPrimary && gs.phase === 'ready' && !charging;

        let color = 'rgba(160,240,255,0.55)';
        let lineW = 2.2;
        let jointR = 2.8;
        let alpha = 1;

        if (charging) {
          // 合十确认 / 蓄力：两手同步金色
          color = GOLD;
          lineW = 3.5;
          jointR = 4;
          alpha = 0.9 + 0.1 * Math.sin((now / 1000) * 14);
        } else if (casting) {
          color = castColor;
          const k = clamp((now - view.lastCastAt) / 180, 0, 1);
          lineW = starPulse ? 3 + 6 * Math.sin(Math.min(1, (now - view.lastCastAt) / 80) * Math.PI) : 2.6 + 3 * Math.sin(k * Math.PI);
          jointR = 4.4;
        } else if (ready) {
          color = '#ffffff';
          lineW = 2.6;
          jointR = 3.4;
          const speed = 6 + gs.progress * 8;
          alpha = 0.75 + 0.25 * Math.abs(Math.sin((now / 1000) * speed));
        }

        drawHand(ctx, pts, color, lineW * scale, jointR, alpha, scale, casting ? castColor : null);
      }
    },

    /** 清空平滑缓存（重开一局 / 手离开）。 */
    reset() {
      smoothSlots[0] = null;
      smoothSlots[1] = null;
    }
  };
}

/**
 * 绘制单只手的骨架、掌心光斑、关节与指尖辉光。
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{x:number,y:number}>} pts 21 个画布坐标
 * @param {string} color 线条颜色
 * @param {number} lineW 线宽（已含远近缩放）
 * @param {number} jointR 关节半径基准
 * @param {number} alpha 整体透明度
 * @param {number} scale 远近缩放
 * @param {string|null} glowColor 施法时的掌心辉光色
 */
function drawHand(ctx, pts, color, lineW, jointR, alpha, scale, glowColor) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = lineW;
  ctx.beginPath();
  for (const [a, b] of CONNECTIONS) {
    ctx.moveTo(pts[a].x, pts[a].y);
    ctx.lineTo(pts[b].x, pts[b].y);
  }
  ctx.stroke();

  // 掌心光斑
  const palm = pts[9];
  const pr = clamp(26 * scale, 16, 70);
  const g = ctx.createRadialGradient(palm.x, palm.y, 0, palm.x, palm.y, pr);
  g.addColorStop(0, glowColor ? `${glowColor}cc` : color.replace(/[\d.]+\)$/, '0.42)'));
  g.addColorStop(1, 'rgba(120,180,255,0)');
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(palm.x, palm.y, pr, 0, Math.PI * 2);
  ctx.fill();

  // 关节
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = color;
  for (let i = 0; i < 21; i++) {
    const isTip = TIPS.includes(i);
    const r = (isTip ? jointR * 1.25 : jointR) * (0.85 + 0.15 * scale);
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 指尖外发光
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha * 0.5;
  for (const i of TIPS) {
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, jointR * 1.9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * 两掌之间的金色虚线（预告 / 蓄力连接）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} a 左手掌心
 * @param {{x:number,y:number}} b 右手掌心
 * @param {string} color 线条颜色
 * @param {number} now performance.now()（用于虚线的流动）
 */
function drawLink(ctx, a, b, color, now) {
  const len = dist(a, b);
  if (len > 900) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 8]);
  ctx.lineDashOffset = -((now / 40) % 18);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.restore();
}

/**
 * 法术主色。
 * @param {string|null} type 法术类型
 * @returns {string}
 */
function castColorOf(type) {
  switch (type) {
    case 'sword': return '#c39bff';
    case 'fist': return '#ff9a3d';
    case 'palm': return '#7fe3ff';
    case 'starfall': return GOLD;
    default: return '#ffffff';
  }
}
