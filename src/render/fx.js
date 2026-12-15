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
  const shakeState = { mag: 0, left: 0, dur: 0 };
  let hitStopLeft = 0;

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
     * 每帧推进。
     * @param {number} dt 帧间隔（秒，已 clamp）
     */
    update(dt) {
      hitStopLeft = Math.max(0, hitStopLeft - dt);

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
    },

    /** 清空所有特效（重开一局）。 */
    reset() {
      for (const p of particles) p.active = false;
      bolts.length = 0;
      waves.length = 0;
      novas.length = 0;
      texts.length = 0;
      runes.length = 0;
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
