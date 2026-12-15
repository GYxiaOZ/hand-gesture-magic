import { CONFIG } from '../config.js';

/**
 * 游戏状态：单一可变数据源。渲染层只读，HUD 只读，逻辑层写。
 */

/**
 * @typedef {Object} Enemy
 * @property {number} id
 * @property {number} x
 * @property {number} y
 * @property {number} hp
 * @property {number} maxHp
 * @property {number} speed 基础速度 px/s
 * @property {number} slowUntil 减速结束时刻（performance.now 时间轴）
 * @property {{vx:number,vy:number,t:number}} knock 击退速度脉冲
 * @property {number} hitFlash 受击白闪剩余时长（秒）
 * @property {number} spin 外观旋转相位
 */

/**
 * @typedef {Object} GameState
 * @property {'menu'|'playing'|'frozen'|'over'} phase 相位
 * @property {number} hp 玩家血量
 * @property {number} maxHp 玩家血量上限
 * @property {number} kills 击杀数
 * @property {number} elapsed 本局已进行时长（秒，不含暂停与引导）
 * @property {Enemy[]} enemies 场上敌人
 * @property {{sword:number,fist:number,palm:number,starfall:number}} cooldowns 各法术剩余冷却（秒）
 * @property {number} recoveryLeft 后摇剩余时长（秒），>0 时禁止任何施法
 * @property {number} frozenLeft 冻结剩余时长（秒）
 * @property {{spawnTimer:number,nextId:number}} rng 生成计时与 id 递增
 * @property {{kills:number,seconds:number}} result 结算快照
 * @property {boolean} guide 是否处于引导阶段（暂停战斗逻辑）
 * @property {number} lastHurtAt 最近受伤时刻
 */

/**
 * 创建全局状态对象。
 * @returns {GameState}
 */
export function createState() {
  /** @type {GameState} */
  const G = {
    phase: 'menu',
    hp: CONFIG.player.hp,
    maxHp: CONFIG.player.hp,
    kills: 0,
    elapsed: 0,
    enemies: [],
    cooldowns: { sword: 0, fist: 0, palm: 0, starfall: 0 },
    recoveryLeft: 0,
    frozenLeft: 0,
    rng: { spawnTimer: CONFIG.enemy.firstSpawnDelayMs / 1000, nextId: 1 },
    result: { kills: 0, seconds: 0 },
    guide: false,
    lastHurtAt: -1e9
  };
  return G;
}

/**
 * 复位到干净一局：数组、计时器、冷却、减速/击退全部重建，避免残留。
 * @param {GameState} G
 */
export function resetState(G) {
  G.hp = G.maxHp;
  G.kills = 0;
  G.elapsed = 0;
  G.enemies = [];
  G.cooldowns.sword = 0;
  G.cooldowns.fist = 0;
  G.cooldowns.palm = 0;
  G.cooldowns.starfall = 0;
  G.recoveryLeft = 0;
  G.frozenLeft = 0;
  G.rng.spawnTimer = CONFIG.enemy.firstSpawnDelayMs / 1000;
  G.rng.nextId = 1;
  G.result.kills = 0;
  G.result.seconds = 0;
  G.guide = false;
  G.lastHurtAt = -1e9;
}

/**
 * 开始新一局。
 * @param {GameState} G
 */
export function startGame(G) {
  resetState(G);
  G.phase = 'playing';
}

/**
 * 记录一次玩家受伤。
 * @param {GameState} G
 * @param {number} amount 伤害值
 * @param {number} now performance.now()
 * @returns {boolean} 是否致死（血量归零）
 */
export function damagePlayer(G, amount, now) {
  G.hp = Math.max(0, G.hp - amount);
  G.lastHurtAt = now;
  return G.hp <= 0;
}
