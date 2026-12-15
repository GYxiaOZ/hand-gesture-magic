import { CONFIG } from '../config.js';

/**
 * 场景绘制：背景视频、法阵核心、敌人。
 * 只读 GameState，绝不修改。
 */

/**
 * 绘制背景与核心。必须在敌人之前调用。
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('../game/state.js').GameState} G
 * @param {number} now performance.now()
 * @param {{drawVideo:(c:CanvasRenderingContext2D)=>boolean}} vp 视口
 */
export function drawScene(ctx, G, now, vp) {
  const W = CONFIG.view.w;
  const H = CONFIG.view.h;

  ctx.save();
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, W, H);

  // 摄像头画面（已镜像 + 压暗 + 模糊）
  const drawn = vp.drawVideo(ctx);
  if (!drawn) {
    // 无画面时的暗底纹路，避免纯黑
    const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, H * 0.72);
    g.addColorStop(0, 'rgba(58,40,96,0.55)');
    g.addColorStop(1, 'rgba(5,7,12,0.98)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // 暗角，让中心更聚焦
  const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.86);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.62)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  drawCore(ctx, G, now);
  drawEnemies(ctx, G, now);
  ctx.restore();
}

/**
 * 法阵核心：呼吸光晕 + 三层旋转符文环，受伤时泛红。
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('../game/state.js').GameState} G
 * @param {number} now
 */
function drawCore(ctx, G, now) {
  const W = CONFIG.view.w;
  const H = CONFIG.view.h;
  const t = now / 1000;
  const hurt = now - G.lastHurtAt < 200;
  const pulse = 1 + Math.sin(t * 2.2) * 0.045;
  const R = CONFIG.core.radius * pulse;

  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.globalCompositeOperation = 'lighter';

  // 中心光核
  const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, R * 2.6);
  glow.addColorStop(0, hurt ? 'rgba(255,110,130,0.85)' : 'rgba(150,215,255,0.75)');
  glow.addColorStop(0.45, hurt ? 'rgba(180,40,70,0.22)' : 'rgba(110,150,255,0.2)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, R * 2.6, 0, Math.PI * 2);
  ctx.fill();

  // 符文环（交替方向旋转）
  const rings = [
    { r: R, speed: 0.35, seg: 24, w: 2.4, color: 'rgba(190,225,255,0.85)' },
    { r: R * 1.38, speed: -0.22, seg: 3, w: 1.6, color: 'rgba(160,140,255,0.6)' },
    { r: R * 1.8, speed: 0.14, seg: 48, w: 1, color: 'rgba(120,200,255,0.32)' }
  ];
  for (const ring of rings) {
    ctx.save();
    ctx.rotate(t * ring.speed);
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = ring.w;
    ctx.beginPath();
    ctx.arc(0, 0, ring.r, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < ring.seg; i++) {
      const a = (i / ring.seg) * Math.PI * 2;
      const r1 = ring.r;
      const r2 = ring.r + (i % 3 === 0 ? 9 : 4);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 内圈六芒星结界（两个正三角形叠加）
  ctx.strokeStyle = 'rgba(220,240,255,0.42)';
  ctx.lineWidth = 1.4;
  ctx.rotate(-t * 0.5);
  for (let tri = 0; tri < 2; tri++) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + tri * (Math.PI / 3) + (i / 3) * Math.PI * 2;
      const x = Math.cos(a) * R * 0.62;
      const y = Math.sin(a) * R * 0.62;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 敌人：旋转的暗紫多面体 + 血条；受击白闪、减速结霜。
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('../game/state.js').GameState} G
 * @param {number} now
 */
function drawEnemies(ctx, G, now) {
  const R = CONFIG.enemy.radius;
  for (const e of G.enemies) {
    const slowed = now < e.slowUntil;
    const flash = e.hitFlash > 0;
    ctx.save();
    ctx.translate(e.x, e.y);

    // 外发光
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, R * 2.1);
    const tone = slowed ? 'rgba(110,220,255,0.5)' : 'rgba(190,90,255,0.42)';
    glow.addColorStop(0, tone);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, R * 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 内核多面体
    ctx.rotate(e.spin);
    ctx.beginPath();
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const r = R * (i % 2 === 0 ? 1 : 0.78);
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = flash ? 'rgba(255,255,255,0.95)' : slowed ? 'rgba(30,72,108,0.92)' : 'rgba(42,20,62,0.92)';
    ctx.fill();
    ctx.strokeStyle = flash ? '#ffffff' : slowed ? '#8fe8ff' : '#c58bff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 内核裂纹
    ctx.strokeStyle = flash ? 'rgba(255,255,255,0.9)' : slowed ? 'rgba(190,240,255,0.7)' : 'rgba(220,160,255,0.65)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-R * 0.42, -R * 0.2);
    ctx.lineTo(R * 0.1, R * 0.12);
    ctx.lineTo(-R * 0.12, R * 0.5);
    ctx.moveTo(R * 0.1, R * 0.12);
    ctx.lineTo(R * 0.5, -R * 0.18);
    ctx.stroke();
    ctx.restore();

    // 血条
    const bw = 42;
    const pct = Math.max(0, e.hp / e.maxHp);
    ctx.save();
    ctx.translate(e.x, e.y - R - 14);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(-bw / 2 - 1, -1, bw + 2, 5);
    ctx.fillStyle = slowed ? '#7fe3ff' : '#ff6f8f';
    ctx.fillRect(-bw / 2, 0, bw * pct, 3);
    ctx.restore();
  }
}
