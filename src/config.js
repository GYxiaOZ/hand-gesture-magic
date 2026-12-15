/**
 * 全局可调参数：所有阈值、数值、开关的唯一来源。
 * 业务代码禁止另写字面量阈值。
 *
 * URL 覆盖示例（启动时浅合并，现场调参不用改文件）：
 *   ?debug=1&hold=120&spawn=2&simhand=1&keyonly=1
 */

const params = typeof location !== 'undefined'
  ? new URLSearchParams(location.search)
  : new URLSearchParams();

/**
 * 读取数值型 URL 参数。
 * @param {string} key 参数名
 * @param {number} def 缺省值
 * @returns {number} 解析结果，非法值回落缺省
 */
function num(key, def) {
  if (!params.has(key)) return def;
  const v = Number(params.get(key));
  return Number.isFinite(v) ? v : def;
}

/**
 * 读取布尔型 URL 参数（出现即真）。
 * @param {string} key 参数名
 * @returns {boolean}
 */
function flag(key) {
  return params.has(key);
}

export const CONFIG = {
  view: { w: 960, h: 540, dim: 0.75, blur: 2 },
  camera: { width: 1280, height: 720, facing: 'user' },

  tracker: {
    numHands: 1,
    delegate: params.get('delegate') || 'GPU', // GPU 失败会自动回落 CPU，也可用 ?delegate=CPU 强制
    detectIntervalMs: num('detect', 33),
    scoreMin: 0.5
  },

  gesture: {
    holdMs: num('hold', 200),          // 保持时长即施法
    loseFrames: 2,                     // 允许连续丢 2 帧不重置
    voteWindow: 5,                     // 最近 5 次分类多数投票
    extendHi: 1.25,                    // 伸展比 ≥ 该值 → 伸展
    extendLo: 1.05,                    // 伸展比 ≤ 该值 → 弯曲（中间为不确定）
    minPalmSize: 0.08,                 // 手太远 → 不可信
    maxPalmSize: 0.55,                 // 手太近 → 不可信
    minQuality: 0.6,
    retriggerGuardMs: 400,             // 施法后同手势须离开再回的间隔
    globalCastGapMs: num('gap', 150),  // 任意两次施法的最小间隔
    trailHoldMs: 500,                  // 手丢失后保持上次手势显示的时长
    // 设计稿 2.3「保持连发」与技术方案 6.3「按住只放一次」冲突：
    // 默认按技术方案（false）。设为 true 则冷却结束瞬间手势仍在保持会自动再放。
    holdToRepeat: flag('repeat')
  },

  spell: {
    sword: { dmg: 10, cd: 0.35, speed: 900, radius: 12 },
    fist: { dmg: 25, cd: 1.2, radius: 180, knock: 120, knockTime: 0.18 },
    palm: { dmg: 6, cd: 4.0, slow: 0.5, slowMs: 2000 }
  },

  enemy: {
    hp: 30,
    speed: 80,
    maxAlive: 3,
    spawnIntervalMs: num('spawn', 4) * 1000,
    firstSpawnDelayMs: num('first', 2) * 1000,
    radius: 26,
    edgeOffset: 40,
    coreReach: 40,        // 抵达核心判定半径，与法阵核心半径一致（视觉上贴住核心即扣血）
    coreDamage: 10
  },

  player: { hp: 100, freezeMs: 500 },

  core: { radius: 40 },

  fx: { maxParticles: 120, shakeOnHit: 6, shakeOnHurt: 3, hitStopMs: 40 },

  guide: { cardMs: 3000 },

  debug: flag('debug'),
  simhand: flag('simhand'),   // 无摄像头环境的替代验证：合成手部关键点
  keyonly: flag('keyonly')
};

/**
 * 三种法术的展示元数据（HUD / 特效共用）。
 * @type {Record<'sword'|'fist'|'palm', {name:string, glyph:string, color:string, key:string}>}
 */
export const SPELL_META = {
  sword: { name: '奥术飞弹', glyph: '☝', color: '#c39bff', key: '1' },
  fist: { name: '烈焰冲击', glyph: '✊', color: '#ff9a3d', key: '2' },
  palm: { name: '霜之新星', glyph: '🖐', color: '#7fe3ff', key: '3' }
};
