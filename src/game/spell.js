import { CONFIG, SPELL_META } from '../config.js';
import { dist, nearest } from '../util/math.js';
import { damageEnemy, knockback } from './enemy.js';

/**
 * 三法术结算：冷却校验、目标选择、伤害、击退、减速全部在这里。
 * 手势与键盘共用同一个 cast() 入口，游戏层不关心输入来源。
 */

/**
 * @typedef {Object} CastResult
 * @property {boolean} ok 是否成功施法
 * @property {'ok'|'phase'|'cooldown'} reason 失败原因：相位不对 / 冷却中
 * @property {number} [hit] 命中敌人数
 */

/**
 * 冷却递减。
 * @param {import('./state.js').GameState} G
 * @param {number} dt 帧间隔（秒）
 */
export function tickCooldowns(G, dt) {
  for (const k of Object.keys(G.cooldowns)) {
    if (G.cooldowns[k] > 0) G.cooldowns[k] = Math.max(0, G.cooldowns[k] - dt);
  }
}

/**
 * 施放法术。
 * @param {import('./state.js').GameState} G 全局状态
 * @param {{type:'sword'|'fist'|'palm', origin:{x:number,y:number}, source:'gesture'|'keyboard'}} intent 施法意图
 * @param {number} now performance.now()
 * @param {import('../render/fx.js').Fx} fx 特效系统
 * @returns {CastResult}
 */
export function cast(G, intent, now, fx) {
  if (G.phase !== 'playing' || G.guide) return { ok: false, reason: 'phase' };

  const type = intent.type;
  const conf = CONFIG.spell[type];
  if (!conf) return { ok: false, reason: 'phase' };
  if (G.cooldowns[type] > 0) return { ok: false, reason: 'cooldown' };

  G.cooldowns[type] = conf.cd;
  const color = SPELL_META[type].color;
  const origin = intent.origin;

  // 掌心法阵：三个法术都有手部动效
  fx.handRune(origin, color);

  if (type === 'sword') {
    // 单体：自动锁定最近敌人；若无敌人则朝画面上方射出
    const target = nearest(G.enemies, origin, (e) => ({ x: e.x, y: e.y }));
    const end = target ? { x: target.x, y: target.y } : { x: origin.x, y: -40 };
    fx.bolt(origin, end, color, CONFIG.spell.sword.speed);
    fx.hitstop(CONFIG.fx.hitStopMs);
    if (target) {
      const killed = damageEnemy(G, target, conf.dmg);
      fx.sparks(end, color, killed ? 18 : 8);
      fx.floatText(end, `-${conf.dmg}`, color);
      if (killed) fx.killBurst(end, color);
    }
    return { ok: true, reason: 'ok', hit: target ? 1 : 0 };
  }

  if (type === 'fist') {
    // 范围：以掌心为圆心 180px
    const victims = G.enemies.filter((e) => dist(origin, e) <= conf.radius);
    fx.burst(origin, conf.radius, color);
    fx.shake(CONFIG.fx.shakeOnHit, 180);
    fx.hitstop(CONFIG.fx.hitStopMs);
    for (const e of victims) {
      knockback(e, origin, conf.knock, conf.knockTime);
      const killed = damageEnemy(G, e, conf.dmg);
      fx.floatText({ x: e.x, y: e.y }, `-${conf.dmg}`, color);
      fx.sparks({ x: e.x, y: e.y }, color, 10);
      if (killed) fx.killBurst({ x: e.x, y: e.y }, color);
    }
    return { ok: true, reason: 'ok', hit: victims.length };
  }

  // palm：全场伤害 + 减速
  const all = [...G.enemies];
  for (const e of all) {
    e.slowUntil = now + conf.slowMs;
    const killed = damageEnemy(G, e, conf.dmg);
    fx.floatText({ x: e.x, y: e.y }, `-${conf.dmg}`, color);
    if (killed) fx.killBurst({ x: e.x, y: e.y }, color);
  }
  fx.nova(color);
  return { ok: true, reason: 'ok', hit: all.length };
}
