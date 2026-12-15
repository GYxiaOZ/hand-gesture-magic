import { CONFIG } from '../config.js';
import { clamp, rand } from '../util/math.js';

/**
 * 特效系统：粒子池、飞弹拖尾、冲击波、全场波纹、飘字、掌法阵、屏幕震动、顿帧。
 * 只做视觉，不参与任何战斗结算（伤害在 spell.js 里即时结算）。
 */

/**
 * @typedef {Object} Particle
 * @property {boolean} active 是否占用（对象池标记）
 * @property {number} x
 * @property {number} y
 * @property {number} vx
 * @property {number} vy
 * @property {number} life 剩余秒
 * @property {number} max 总时长
 * @property {number} size 半径
 * @property {string} color
 * @property {number} drag 速度衰减系数
 * @property {boolean} spark 是否画成短线（拖尾粒子）
 */

/**
 * 创建特效系统。
 * @returns {Object} 特效 API
 */
export function createFx() {
  /** @type {Particle[]} */
  const particles = [];
  const bolts = [];
  const waves = [];
  const novas = [];
  const texts = [];
  const runes = [];
  const starRain = [];
  const shakeState = { mag: 0, left: 0, dur: 0 };
  let hitStopLeft = 0;
  /** 双手蓄力状态（每帧由 main 写入） */
  let chargeState = null;
  /** 蓄力电弧：每 80ms 重绘一次 */
  const chargeArc = { t: 0, lines: [] };
  /** 蓄力中断的回缩动画 */
  let collapseState = null;
  /** 星陨白闪 */
  let flashState = null;
  /** 星屑雨剩余时长 */
  let starRainLeft = 0;
  /** 降饱和剩余时长 */
  let desatLeft = 0;

  /**
   * 从池里取一个粒子，池满时复用最老的。
   * @returns {Particle}
   */
  function takeParticle() {
    for (const p of particles) if (!p.active) return p;
    if (particles.length < CONFIG.fx.maxParticles) {
      const p = { active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 2, color: '#fff', drag: 2, spark: false };
      particles.push(p);
      return p;
    }
    // 池满：复用剩余寿命最短的
    let oldest = particles[0];
    for (const p of particles) if (p.life < oldest.life) oldest = p;
    return oldest;
  }

  /**
   * 发射一簇粒子。
   * @param {{x:number,y:number}} pos 位置
   * @param {string} color 颜色
   * @param {number} n 数量
   * @param {Object} [opt]
   * @param {number} [opt.speed] 速度范围上限
   * @param {number} [opt.life] 寿命（秒）
   * @param {number} [opt.size] 半径
   * @param {boolean} [opt.spark] 是否画成短线
   */
  function emit(pos, color, n, opt = {}) {
    const speed = opt.speed ?? 160;
    const life = opt.life ?? 0.5;
    const size = opt.size ?? 2.4;
    for (let i = 0; i < n; i++) {
      const p = takeParticle();
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      p.active = true;
      p.x = pos.x;
      p.y = pos.y;
      p.vx = Math.cos(a) * v;
      p.vy = Math.sin(a) * v;
      p.life = life * (0.6 + Math.random() * 0.7);
      p.max = p.life;
      p.size = size * (0.6 + Math.random() * 0.8);
      p.color = color;
      p.drag = 2.6;
      p.spark = !!opt.spark;
    }
  }

  const api = {
    /** 屏幕震动。@param {number} mag 像素 @param {number} ms 时长 */
    shake(mag, ms) {
      shakeState.mag = Math.max(shakeState.mag, mag);
      shakeState.dur = ms / 1000;
      shakeState.left = Math.max(shakeState.left, ms / 1000);
    },

    /** 顿帧（命中停顿）。@param {number} ms */
    hitstop(ms) {
      hitStopLeft = Math.max(hitStopLeft, ms / 1000);
    },

    /** 是否处于顿帧中（逻辑帧可跳过推进）。@returns {boolean} */
    isHitStopped() {
      return hitStopLeft > 0;
    },

    /**
     * 施法飞弹：视觉位移，伤害已由 spell.js 结算。
     * @param {{x:number,y:number}} from
     * @param {{x:number,y:number}} to
     * @param {string} color
     * @param {number} speed px/s
     */
    bolt(from, to, color, speed) {
      const d = Math.hypot(to.x - from.x, to.y - from.y);
      bolts.push({ from, to, color, t: 0, dur: clamp(d / speed, 0.08, 0.5) });
    },

    /**
     * 范围爆发冲击波（烈焰）。
     * @param {{x:number,y:number}} pos
     * @param {number} radius
     * @param {string} color
     */
    burst(pos, radius, color) {
      waves.push({ x: pos.x, y: pos.y, r0: 20, r1: radius, t: 0, dur: 0.25, color, width: 7 });
      waves.push({ x: pos.x, y: pos.y, r0: 8, r1: radius * 0.7, t: 0, dur: 0.4, color: '#fff3c4', width: 2 });
      emit(pos, color, 34, { speed: 420, life: 0.5, size: 3.2 });
      emit(pos, '#fff2cf', 12, { speed: 300, life: 0.3, size: 2 });
    },

    /** 全场波纹（霜之新星）。@param {string} color */
    nova(color) {
      novas.push({ t: 0, dur: 0.55, color });
      emit({ x: CONFIG.view.w / 2, y: CONFIG.view.h / 2 }, color, 26, { speed: 520, life: 0.7, size: 2.6 });
    },

    /**
     * 命中溅射。
     * @param {{x:number,y:number}} pos
     * @param {string} color
     * @param {number} n
     */
    sparks(pos, color, n) {
      emit(pos, color, n, { speed: 230, life: 0.32, size: 2.2, spark: true });
    },

    /**
     * 击杀碎裂。
     * @param {{x:number,y:number}} pos
     * @param {string} color
     */
    killBurst(pos, color) {
      emit(pos, color, 16, { speed: 200, life: 0.4, size: 3.4 });
      emit(pos, '#ffffff', 8, { speed: 140, life: 0.22, size: 2 });
      waves.push({ x: pos.x, y: pos.y, r0: 4, r1: 44, t: 0, dur: 0.3, color, width: 3 });
    },

    /**
     * 伤害飘字。
     * @param {{x:number,y:number}} pos
     * @param {string} text
     * @param {string} color
     */
    floatText(pos, text, color) {
      texts.push({ x: pos.x + rand(-6, 6), y: pos.y - 10, text, color, t: 0, dur: 0.6 });
    },

    /**
     * 掌心法阵（三个法术共用的手部动效）。
     * @param {{x:number,y:number}} pos
     * @param {string} color
     */
    handRune(pos, color) {
      runes.push({ x: pos.x, y: pos.y, color, t: 0, dur: 0.35 });
    },

    /**
     * 双手蓄力的可视化状态（每帧写入；active=false 表示没有蓄力）。
     * @param {{active:boolean, x:number, y:number, r:number, a:{x:number,y:number}, b:{x:number,y:number}, progress:number}} info
     */
    setCharge(info) {
      chargeState = info && info.active ? info : null;
    },

    /**
     * 蓄力中断：光球快速回缩 + 灰白散粒（无音效版用视觉表示「熄灭」）。
     * @param {{x:number,y:number}} pos
     */
    chargeCollapse(pos) {
      const r = chargeState ? chargeState.r : 60;
      chargeState = null;
      collapseState = { x: pos.x, y: pos.y, r, t: 0, dur: 0.15 };
      emit(pos, '#cfd8e3', 14, { speed: 170, life: 0.35, size: 2.2 });
    },

    /**
     * 星陨释放：白闪 80ms + 全屏金波纹 120ms + 8px/250ms 震屏 + 星屑雨 + 短暂降饱和。
     * 与霜之新星（蓝色）刻意区分：金色 + 全屏 + 最强震感。
     * @param {{x:number,y:number}} center
     */
    starfall(center) {
      flashState = { t: 0, dur: 0.08, alpha: 0.4 };
      waves.push({ x: center.x, y: center.y, r0: 12, r1: 1400, t: 0, dur: 0.26, color: '#ffd66b', width: 16 });
      waves.push({ x: center.x, y: center.y, r0: 0, r1: 900, t: 0, dur: 0.16, color: '#fff6d0', width: 30 });
      emit(center, '#ffd66b', 40, { speed: 640, life: 0.7, size: 3.2 });
      emit(center, '#fff6d0', 18, { speed: 380, life: 0.45, size: 2.2 });
      this.shake(8, 250);
      this.hitstop(60);
      starRainLeft = 0.9;
      desatLeft = 0.25;
    },

    /**
     * 每帧推进。
     * @param {number} dt 帧间隔（秒，已 clamp）
     */
    update(dt) {
      hitStopLeft = Math.max(0, hitStopLeft - dt);

      if (flashState) {
        flashState.t += dt;
        if (flashState.t >= flashState.dur) flashState = null;
      }
      if (collapseState) {
        collapseState.t += dt;
        if (collapseState.t >= collapseState.dur) collapseState = null;
      }
      if (desatLeft > 0) desatLeft = Math.max(0, desatLeft - dt);

      // 星屑雨：400ms 附近密度最高，之后衰减
      if (starRainLeft > 0) {
        starRainLeft -= dt;
        const peak = clamp(1 - Math.abs(starRainLeft - 0.45) / 0.45, 0, 1);
        const n = Math.random() < 0.3 + peak * 0.7 ? 2 : 1;
        for (let i = 0; i < n && starRain.length < 90; i++) {
          starRain.push({
            x: Math.random() * CONFIG.view.w,
            y: -12,
            vy: 110 + Math.random() * 300,
            t: 0,
            life: 0.8 + Math.random() * 0.7,
            size: 1.1 + Math.random() * 1.9
          });
        }
      }
      for (let i = starRain.length - 1; i >= 0; i--) {
        const s = starRain[i];
        s.t += dt;
        s.y += s.vy * dt;
        if (s.t >= s.life) starRain.splice(i, 1);
      }

      // 蓄力：电弧每 80ms 重绘 + 向掌心吸附的粒子
      if (chargeState) {
        chargeArc.t += dt;
        if (chargeArc.t >= 0.08 || chargeArc.lines.length === 0) {
          chargeArc.t = 0;
          chargeArc.lines = makeArcs(chargeState.a, chargeState.b);
        }
        if (Math.random() < 0.5) {
          const to = Math.random() < 0.5 ? chargeState.a : chargeState.b;
          const ang = Math.random() * Math.PI * 2;
          const p = takeParticle();
          p.active = true;
          p.x = chargeState.x + Math.cos(ang) * 150;
          p.y = chargeState.y + Math.sin(ang) * 150;
          p.vx = (to.x - p.x) * 3.4;
          p.vy = (to.y - p.y) * 3.4;
          p.life = 0.3;
          p.max = 0.3;
          p.size = 2;
          p.color = '#ffe9a8';
          p.drag = 0;
          p.spark = false;
        }
      }

      if (shakeState.left > 0) {
        shakeState.left -= dt;
        if (shakeState.left <= 0) shakeState.mag = 0;
      }

      for (const p of particles) {
        if (!p.active) continue;
        p.life -= dt;
        if (p.life <= 0) { p.active = false; continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const damp = Math.max(0, 1 - p.drag * dt);
        p.vx *= damp;
        p.vy *= damp;
      }

      for (let i = bolts.length - 1; i >= 0; i--) {
        bolts[i].t += dt;
        if (bolts[i].t >= bolts[i].dur + 0.12) bolts.splice(i, 1);
      }
      for (let i = waves.length - 1; i >= 0; i--) {
        waves[i].t += dt;
        if (waves[i].t >= waves[i].dur) waves.splice(i, 1);
      }
      for (let i = novas.length - 1; i >= 0; i--) {
        novas[i].t += dt;
        if (novas[i].t >= novas[i].dur) novas.splice(i, 1);
      }
      for (let i = texts.length - 1; i >= 0; i--) {
        texts[i].t += dt;
        if (texts[i].t >= texts[i].dur) texts.splice(i, 1);
      }
      for (let i = runes.length - 1; i >= 0; i--) {
        runes[i].t += dt;
        if (runes[i].t >= runes[i].dur) runes.splice(i, 1);
      }
    },

    /**
     * 当前震动偏移（渲染时叠加到画布变换）。
     * @returns {{x:number,y:number}}
     */
    shakeOffset() {
      if (shakeState.left <= 0 || shakeState.dur <= 0) return { x: 0, y: 0 };
      const k = shakeState.mag * (shakeState.left / shakeState.dur);
      return { x: (Math.random() - 0.5) * 2 * k, y: (Math.random() - 0.5) * 2 * k };
    },

    /**
     * 绘制全部特效（在敌人之上）。
     * @param {CanvasRenderingContext2D} ctx
     */
    draw(ctx) {
      const W = CONFIG.view.w;
      const H = CONFIG.view.h;

      // 冲击波 / 波纹 / 光效统一叠加发光
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (const w of waves) {
        const k = w.t / w.dur;
        const r = w.r0 + (w.r1 - w.r0) * easeOut(k);
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = w.color;
        ctx.lineWidth = w.width * (1 - k * 0.6);
        ctx.beginPath();
        ctx.arc(w.x, w.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      for (const n of novas) {
        const k = n.t / n.dur;
        const r = 40 + (W * 0.75) * easeOut(k);
        ctx.globalAlpha = (1 - k) * 0.8;
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 10 * (1 - k);
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2);
        ctx.stroke();
        // 屏幕边缘蓝色渐入
        const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.85);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, n.color);
        ctx.globalAlpha = (1 - k) * 0.35;
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }

      // 飞弹：光球 + 0.2s 拖尾
      for (const b of bolts) {
        const k = clamp(b.t / b.dur, 0, 1);
        const px = b.from.x + (b.to.x - b.from.x) * k;
        const py = b.from.y + (b.to.y - b.from.y) * k;
        const fade = b.t > b.dur ? clamp(1 - (b.t - b.dur) / 0.12, 0, 1) : 1;
        for (let i = 1; i <= 5; i++) {
          const kk = clamp(k - i * 0.055, 0, 1);
          const tx = b.from.x + (b.to.x - b.from.x) * kk;
          const ty = b.from.y + (b.to.y - b.from.y) * kk;
          ctx.globalAlpha = fade * (0.5 - i * 0.08);
          ctx.fillStyle = b.color;
          ctx.beginPath();
          ctx.arc(tx, ty, 9 - i * 1.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = fade;
        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.arc(px, py, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // 粒子
      for (const p of particles) {
        if (!p.active) continue;
        const a = clamp(p.life / p.max, 0, 1);
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        if (p.spark) {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = p.size * 0.7;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.02, p.y - p.vy * 0.02);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // 掌心法阵：3 圈同心圆 + 旋转符文，0.35s 从 20px 扩到 90px 并淡出
      for (const r of runes) {
        const k = r.t / r.dur;
        const rad = 20 + 70 * easeOut(k);
        const a = 1 - k;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.translate(r.x, r.y);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(0, 0, rad * (1 - i * 0.22), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.rotate(r.t * 6);
        ctx.lineWidth = 3;
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * rad * 0.82, Math.sin(ang) * rad * 0.82);
          ctx.lineTo(Math.cos(ang) * rad * 0.95, Math.sin(ang) * rad * 0.95);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 飘字（普通混合，保证可读）
      ctx.save();
      for (const t of texts) {
        const k = t.t / t.dur;
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = t.color;
        ctx.font = '600 18px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(t.text, t.x, t.y - 34 * easeOut(k));
      }
      ctx.restore();

      // ---- 双手蓄力 / 星陨附加层 ----
      if (chargeState) drawCharge(ctx, chargeState, chargeArc);
      if (collapseState) drawCollapse(ctx, collapseState);

      // 星屑雨（金色，全场唯一）
      if (starRain.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = '#ffe9a8';
        for (const s of starRain) {
          ctx.globalAlpha = clamp(1 - s.t / s.life, 0, 1) * 0.9;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 释放瞬间白闪 80ms（峰值 40%）
      if (flashState) {
        const k = 1 - flashState.t / flashState.dur;
        ctx.save();
        ctx.globalAlpha = flashState.alpha * k;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }

      // 蓄力暗角 0→25%
      if (chargeState) {
        const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, H * 0.95);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${(0.25 * chargeState.progress).toFixed(3)})`);
        ctx.save();
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }

      // 释放后 0.25s 轻微降饱和 10%（「用力过猛」的余韵）
      if (desatLeft > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'saturation';
        ctx.globalAlpha = 0.1 * (desatLeft / 0.25);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
    },

    /** 清空所有特效（重开一局）。 */
    reset() {
      for (const p of particles) p.active = false;
      bolts.length = 0;
      waves.length = 0;
      novas.length = 0;
      texts.length = 0;
      runes.length = 0;
      starRain.length = 0;
      chargeState = null;
      chargeArc.lines = [];
      chargeArc.t = 0;
      collapseState = null;
      flashState = null;
      starRainLeft = 0;
      desatLeft = 0;
      shakeState.mag = 0;
      shakeState.left = 0;
      hitStopLeft = 0;
    },

    /** 是否处于顿帧（供主循环判断是否推进逻辑）。 */
    get hitStop() {
      return hitStopLeft;
    }
  };

  return api;
}

/**
 * 缓出曲线。
 * @param {number} k 0..1
 * @returns {number}
 */
function easeOut(k) {
  return 1 - Math.pow(1 - k, 3);
}

/**
 * 生成两掌之间的 3 条随机电弧（每 80ms 重绘一次实现抖动感）。
 * @param {{x:number,y:number}} a 左手掌心
 * @param {{x:number,y:number}} b 右手掌心
 * @returns {Array<Array<{x:number,y:number}>>} 3 条折线
 */
function makeArcs(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const lines = [];
  for (let l = 0; l < 3; l++) {
    const pts = [];
    const seg = 7;
    for (let i = 0; i <= seg; i++) {
      const t = i / seg;
      const amp = Math.sin(t * Math.PI) * (6 + Math.random() * 16) * (l === 1 ? -1 : 1);
      pts.push({ x: a.x + dx * t + nx * amp, y: a.y + dy * t + ny * amp });
    }
    lines.push(pts);
  }
  return lines;
}

/**
 * 绘制蓄力光球 + 电弧。
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number,r:number,progress:number}} c 蓄力状态
 * @param {{lines:Array<Array<{x:number,y:number}>>}} arc 电弧缓存
 */
function drawCharge(ctx, c, arc) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  ctx.strokeStyle = '#ffe9a8';
  ctx.lineWidth = 1.8;
  for (const line of arc.lines) {
    ctx.beginPath();
    line.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }

  const r = Math.max(1, c.r);
  const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
  g.addColorStop(0, 'rgba(255,255,235,0.95)');
  g.addColorStop(0.45, 'rgba(255,214,107,0.62)');
  g.addColorStop(1, 'rgba(255,180,40,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(255,236,170,${(0.5 + 0.4 * c.progress).toFixed(2)})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(c.x, c.y, r * 0.62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * 绘制蓄力中断的回缩（0.15s 收缩并变灰）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number,r:number,t:number,dur:number}} c 中断状态
 */
function drawCollapse(ctx, c) {
  const k = clamp(c.t / c.dur, 0, 1);
  const r = Math.max(1, c.r * (1 - k));
  ctx.save();
  ctx.globalAlpha = 1 - k;
  ctx.strokeStyle = '#cfd8e3';
  ctx.lineWidth = 3 * (1 - k) + 1;
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
