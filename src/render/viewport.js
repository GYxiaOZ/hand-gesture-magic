import { CONFIG } from '../config.js';

/**
 * 逻辑分辨率 960×540。CSS 只负责等比缩放，画布内部统一按逻辑坐标绘制。
 */

/**
 * 根据 CSS 尺寸重设画布像素尺寸并返回逻辑坐标变换。
 * 返回的 k 是「1 逻辑像素 = k 设备像素」，用于 ctx.setTransform。
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2D} ctx
 * @returns {number} 逻辑→设备 的缩放系数
 */
export function prepareCanvas(canvas, ctx) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const k = w / CONFIG.view.w;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, CONFIG.view.w, CONFIG.view.h);
  return k;
}

/**
 * 摄像头 → 逻辑画布的坐标映射（cover 裁剪 + 水平镜像）。
 * @param {HTMLVideoElement|null} video
 * @returns {{map:(nx:number,ny:number)=>{x:number,y:number}, drawVideo:(ctx:CanvasRenderingContext2D)=>void, cover:Object}}
 */
export function createViewport(video) {
  const W = CONFIG.view.w;
  const H = CONFIG.view.h;

  /** 计算 cover 铺满参数；视频未就绪时按 16:9 假定。 */
  function cover() {
    const vw = video && video.videoWidth > 0 ? video.videoWidth : 1280;
    const vh = video && video.videoHeight > 0 ? video.videoHeight : 720;
    const s = Math.max(W / vw, H / vh);
    const dw = vw * s;
    const dh = vh * s;
    return { vw, vh, s, dw, dh, ox: (W - dw) / 2, oy: (H - dh) / 2 };
  }

  /**
   * 归一化关键点 → 逻辑画布坐标（已镜像：x 取反）。
   * @param {number} nx 归一化 x（MediaPipe 原始，未镜像）
   * @param {number} ny 归一化 y
   * @returns {{x:number,y:number}}
   */
  function map(nx, ny) {
    const c = cover();
    // 先映射到未镜像位置，再以画面中线镜像，保证与 drawVideo 的镜像变换一致
    const rawX = c.ox + nx * c.dw;
    return {
      x: W - rawX,
      y: c.oy + ny * c.dh
    };
  }

  /**
   * 绘制摄像头画面：镜像 + 压暗 + 轻微模糊。
   * 镜像方式：translate(W,0) + scale(-1,1)，与 map() 的 x 取反严格对应。
   * @param {CanvasRenderingContext2D} ctx
   * @returns {boolean} 是否成功绘制（视频未就绪返回 false）
   */
  function drawVideo(ctx) {
    if (!video || video.videoWidth === 0 || video.readyState < 2) return false;
    const c = cover();
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.filter = `brightness(${CONFIG.view.dim}) blur(${CONFIG.view.blur}px) saturate(0.9)`;
    ctx.drawImage(video, c.ox, c.oy, c.dw, c.dh);
    ctx.restore();
    return true;
  }

  return { map, drawVideo, cover };
}
