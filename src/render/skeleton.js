import { CONFIG } from '../config.js';
import { clamp } from '../util/math.js';

/**
 * 骨架绘制：21 关键点 + 连线，三态（待机 / 就绪 / 施法）。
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

/**
 * 创建骨架绘制器（内部持有平滑缓存）。
 * @param {{mapPoint:(nx:number,ny:number)=>{x:number,y:number}}} deps 坐标映射
 * @returns {{draw:(ctx:CanvasRenderingContext2D, frame:any, gesture:any, now:number, view:{lastCastType:string|null, lastCastAt:number})=>void, reset:()=>void}}
 */
export function createSkeleton({ mapPoint }) {
  /** @type {Array<{x:number,y:number}|null>} 平滑后的归一化点 */
  let smooth = null;
  const SMOOTH_ALPHA = 0.5;

  return {
    /**
     * 绘制骨架层。
     * @param {CanvasRenderingContext2D} ctx
     * @param {import('../input/tracker.js').HandFrame|null} frame 最新识别帧
     * @param {import('../input/gesture.js').GestureState} gesture 手势状态
     * @param {number} now performance.now()
     * @param {{lastCastType:string|null, lastCastAt:number}} view 最近一次施法（渲染层派生状态）
     */
    draw(ctx, frame, gesture, now, view) {
      if (!frame || !frame.landmarks) {
        smooth = null;
        return;
      }

      // EMA 平滑 21 点
      const L = frame.landmarks;
      if (!smooth) smooth = L.map((p) => ({ x: p.x, y: p.y }));
      else for (let i = 0; i < 21; i++) {
        smooth[i].x += (L[i].x - smooth[i].x) * SMOOTH_ALPHA;
        smooth[i].y += (L[i].y - smooth[i].y) * SMOOTH_ALPHA;
      }

      const pts = smooth.map((p) => mapPoint(p.x, p.y));
      const casting = now - view.lastCastAt < 180;
      const castColor = castColorOf(view.lastCastType);
      const ready = gesture.phase === 'ready';

      // 线宽/关节半径按掌宽缩放，远近手视觉粗细一致（上下限避免贴近镜头时过粗）
      const scale = clamp((gesture.palmW || 0.11) / 0.11, 0.65, 1.45);

      let color = 'rgba(160,240,255,0.55)';
      let lineW = 2.2;
      let jointR = 2.8;
      let alpha = 1;

      if (casting) {
        color = castColor;
        // 2.6px → 5.6px → 2.6px 的 120ms 脉冲（设计稿 3→7px 按 960 逻辑宽换算）
        const k = clamp((now - view.lastCastAt) / 180, 0, 1);
        lineW = 2.6 + 3.0 * Math.sin(k * Math.PI);
        jointR = 4.4;
        alpha = 1;
      } else if (ready) {
        color = '#ffffff';
        lineW = 2.6;
        jointR = 3.4;
        // progress 越高脉动越快：暗示「快成了」
        const speed = 6 + gesture.progress * 8;
        alpha = 0.75 + 0.25 * Math.abs(Math.sin((now / 1000) * speed));
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = lineW * scale;
      ctx.beginPath();
      for (const [a, b] of CONNECTIONS) {
        ctx.moveTo(pts[a].x, pts[a].y);
        ctx.lineTo(pts[b].x, pts[b].y);
      }
      ctx.stroke();

      // 掌心光斑
      const palm = mapPoint(smooth[9].x, smooth[9].y);
      const pr = clamp(26 * scale, 16, 70);
      const g = ctx.createRadialGradient(palm.x, palm.y, 0, palm.x, palm.y, pr);
      g.addColorStop(0, casting ? `${castColor}cc` : 'rgba(190,240,255,0.42)');
      g.addColorStop(1, 'rgba(120,180,255,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(palm.x, palm.y, pr, 0, Math.PI * 2);
      ctx.fill();

      // 关节
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = casting ? castColor : ready ? '#ffffff' : 'rgba(210,250,255,0.85)';
      for (let i = 0; i < 21; i++) {
        const isTip = TIPS.includes(i);
        const r = (isTip ? jointR * 1.25 : jointR) * (0.85 + 0.15 * scale);
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 指尖外发光
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = casting ? `${castColor}66` : 'rgba(160,230,255,0.28)';
      for (const i of TIPS) {
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, jointR * 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },

    /** 清空平滑缓存（重开一局 / 手离开）。 */
    reset() {
      smooth = null;
    }
  };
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
    default: return '#ffffff';
  }
}
