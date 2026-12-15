import { CONFIG } from '../config.js';
import { dir, dist } from '../util/math.js';

/**
 * 敌人「侵蚀魔像」：四边生成 → 直线走向法阵核心 → 抵达扣血消失。
 * 只修改 GameState.enemies；视觉反馈通过 hooks 回传给调用方。
 */

/**
 * 法阵核心位置（逻辑坐标）= 画面正中。
 * @returns {{x:number,y:number}}
 */
export function corePos() {
  return { x: CONFIG.view.w / 2, y: CONFIG.view.h / 2 };
}

/**
 * 在画面四边随机一点生成敌人（向内缩进 edgeOffset）。
 * @param {import('./state.js').GameState} G
 * @returns {import('./state.js').Enemy}
 */
export function spawnEnemy(G) {
  const { w, h } = CONFIG.view;
  const off = CONFIG.enemy.edgeOffset;
  const side = Math.floor(Math.random() * 4);
  let x = 0;
  let y = 0;
  if (side === 0) { x = Math.random() * w; y = off; }
  else if (side === 1) { x = w - off; y = Math.random() * h; }
  else if (side === 2) { x = Math.random() * w; y = h - off; }
  else { x = off; y = Math.random() * h; }

  const enemy = {
    id: G.rng.nextId++,
    x,
    y,
    hp: CONFIG.enemy.hp,
    maxHp: CONFIG.enemy.hp,
    speed: CONFIG.enemy.speed,
    slowUntil: 0,
    knock: { vx: 0, vy: 0, t: 0 },
    hitFlash: 0,
    spin: Math.random() * Math.PI * 2
  };
  G.enemies.push(enemy);
  return enemy;
}

/**
 * 每帧推进敌人：击退脉冲 → 减速修正 → 朝核心移动 → 抵达判定。
 * @param {import('./state.js').GameState} G
 * @param {number} dt 帧间隔（秒）
 * @param {number} now performance.now()
 * @param {{onReach:(enemy:import('./state.js').Enemy)=>void}} hooks 抵达核心回调
 */
export function updateEnemies(G, dt, now, hooks) {
  const core = corePos();

  // 生成计时
  if (G.enemies.length < CONFIG.enemy.maxAlive) {
    G.rng.spawnTimer -= dt;
    if (G.rng.spawnTimer <= 0) {
      spawnEnemy(G);
      G.rng.spawnTimer = CONFIG.enemy.spawnIntervalMs / 1000;
    }
  }

  const reach = [];
  for (const e of G.enemies) {
    // 击退是短时速度脉冲，不直接瞬移（否则会穿出画面）
    if (e.knock.t > 0) {
      e.x += e.knock.vx * dt;
      e.y += e.knock.vy * dt;
      e.knock.t -= dt;
      e.x = Math.max(-40, Math.min(CONFIG.view.w + 40, e.x));
      e.y = Math.max(-40, Math.min(CONFIG.view.h + 40, e.y));
    }

    const slowed = now < e.slowUntil;
    const speed = slowed ? e.speed * (1 - CONFIG.spell.palm.slow) : e.speed;
    const d = dir(e, core);
    e.x += d.x * speed * dt;
    e.y += d.y * speed * dt;
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    e.spin += dt * 0.6;

    if (dist(e, core) < CONFIG.enemy.coreReach) reach.push(e);
  }

  // 抵达核心：扣血、移除、回调做表现
  for (const e of reach) {
    removeEnemy(G, e);
    hooks.onReach(e);
  }
}

/**
 * 移除敌人（不增加击杀数）。
 * @param {import('./state.js').GameState} G
 * @param {import('./state.js').Enemy} enemy
 * @returns {boolean} 是否真的移除了
 */
export function removeEnemy(G, enemy) {
  const i = G.enemies.indexOf(enemy);
  if (i < 0) return false;
  G.enemies.splice(i, 1);
  return true;
}

/**
 * 结算一次伤害。致死时从场上移除并累加击杀数。
 * @param {import('./state.js').GameState} G
 * @param {import('./state.js').Enemy} enemy
 * @param {number} dmg 伤害值
 * @returns {boolean} 是否击杀
 */
export function damageEnemy(G, enemy, dmg) {
  if (!G.enemies.includes(enemy)) return false;
  enemy.hp -= dmg;
  enemy.hitFlash = 0.08;
  if (enemy.hp <= 0) {
    removeEnemy(G, enemy);
    G.kills++;
    return true;
  }
  return false;
}

/**
 * 沿方向施加击退脉冲。
 * @param {import('./state.js').Enemy} enemy
 * @param {{x:number,y:number}} from 冲击原点
 * @param {number} totalPx 期望总位移（像素）
 * @param {number} seconds 脉冲持续时间（秒）
 */
export function knockback(enemy, from, totalPx, seconds) {
  const d = dir(from, enemy);
  enemy.knock.vx = (d.x * totalPx) / seconds;
  enemy.knock.vy = (d.y * totalPx) / seconds;
  enemy.knock.t = seconds;
}
