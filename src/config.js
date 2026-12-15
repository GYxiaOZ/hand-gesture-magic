/**
 * 全局可调参数：所有阈值、数值、开关的唯一来源。
 * 业务代码禁止另写字面量阈值。
 *
 * URL 覆盖示例（启动时浅合并，现场调参不用改文件）：
 *   ?debug=1&hold=120&spawn=2&simhand=1&keyonly=1
 *   ?sword=middle  → 剑指改用「食指伸 + 中指屈」方案（默认 strict）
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

/** 剑指判定的三档合法取值（顺序即推荐程度）。 */
export const SWORD_MODES = ['strict', 'middle', 'v'];

/** 现场手滑写法 → 合法档位（只做别名，不做模糊匹配）。 */
const SWORD_ALIAS = { loose: 'middle', index: 'strict', vhand: 'v' };

/**
 * 解析剑指方案：只允许 SWORD_MODES 里的值，非法值静默回落 strict。
 * 例：?sword=middle / ?sword=v / ?sword=strict
 * @returns {'strict'|'middle'|'v'}
 */
function readSwordMode() {
  const raw = (params.get('sword') || '').trim().toLowerCase();
  const mode = SWORD_ALIAS[raw] || raw;
  return SWORD_MODES.includes(mode) ? mode : 'strict';
}

export const CONFIG = {
  view: { w: 960, h: 540, dim: 0.75, blur: 2 },
  camera: { width: 1280, height: 720, facing: 'user' },

  tracker: {
    numHands: 2,                       // 双手术法需要两只手，识别上限固定 2
    delegate: params.get('delegate') || 'GPU', // GPU 失败会自动回落 CPU，也可用 ?delegate=CPU 强制
    detectIntervalMs: num('detect', 33),
    scoreMin: 0.5,
    /**
     * 识别降档：双手推理约 1.3~2 倍开销，按实测 detectMs 自适应放宽识别间隔。
     * 目标：detectMs 超过阈值就降频（宁可 20Hz 也不能让渲染掉帧），恢复时回到 33ms。
     * 用 ?noadapt=1 可关闭。
     */
    adaptive: {
      enabled: !flag('noadapt'),
      midMs: num('adaptMid', 50),      // detectMs > slowAbove → 50ms（20Hz）
      slowMs: num('adaptSlow', 66),    // detectMs > slowerAbove → 66ms（15Hz）
      worstMs: 100,                    // detectMs > worstAbove → 100ms（10Hz，保渲染优先）
      slowAbove: 22,
      slowerAbove: 32,
      worstAbove: 50,
      recoverBelow: 14,                // detectMs 持续低于该值 → 回 33ms
      ema: 0.25                        // detectMs 平滑系数
    }
  },

  gesture: {
    holdMs: num('hold', 200),          // 保持时长即施法
    loseFrames: 2,                     // 允许连续丢 2 帧不重置
    voteWindow: 5,                     // 最近 5 次分类多数投票
    extendHi: 1.25,                    // 伸展比 ≥ 该值 → 伸展
    extendLo: 1.05,                    // 伸展比 ≤ 该值 → 弯曲（中间为不确定）
    /**
     * 剑指判定方案（本项目唯一开关，也可用 ?sword= 覆盖，默认 strict 保持现状）：
     * - 'strict'：食指伸 + 中指/无名指/小指全屈。区分度最高；食指单独伸出时只要有一根手指
     *   在低帧率下被判成伸展就掉进 none，是三者里最容易漏识别的一档。
     * - 'middle'：食指伸 + 中指屈，不要求无名指/小指。漏识别明显减少；代价是「张掌收拢中」
     *   的过渡帧更容易被判成剑指，剑指与张掌的边界只剩「中指是否屈」这一条。
     * - 'v'：食指+中指伸（V 字）+ 无名指/小指屈。两指一起伸比单指抗抖动，实测通常更稳；
     *   代价是玩家要改姿势，且与张掌的区分完全落在无名指/小指（张掌要求 ≥3 指伸，不会与 V 冲突）。
     * 三档只改剑指的成立条件；握拳、张掌、双手星陨的判定完全不变。
     */
    swordMode: readSwordMode(),
    minPalmSize: 0.08,                 // 手太远 → 不可信
    maxPalmSize: 0.55,                 // 手太近 → 不可信
    minQuality: 0.6,
    /**
     * 真机引导与降级（只影响提示文案与质量门槛，不动玩法数值）。
     * 无手 / 手太远太近 / 质量长期偏低都会被 gesture 汇总成 signal.hint，
     * HUD 只负责把 hint 渲染成文案；阈值全部在这里调。
     */
    coach: {
      noHandMs: num('coachNoHand', 1500),   // 连续无手多久 → 提示「把手放进画面」
      keyboardMs: num('coachKb', 8000),     // 连续无手多久 → 明确提示键盘兜底（1/2/3/Q）
      lowQualityMs: num('coachLq', 2500),   // 质量低于 minQuality 累计多久 → 提示光线/姿态
      fallbackMs: num('qfallback', 4000),   // 连续低质量多久 → 放宽施法质量门槛
      fallbackMin: num('qfallbackMin', 0.4),// 放宽后的施法质量门槛
      recoverMs: 1500                       // 质量回到 minQuality 以上多久 → 取消放宽
    },
    retriggerGuardMs: 400,             // 施法后同手势须离开再回的间隔
    globalCastGapMs: num('gap', 150),  // 任意两次施法的最小间隔
    trailHoldMs: 500,                  // 手丢失后保持上次手势显示的时长
    // 设计稿 2.3「保持连发」与技术方案 6.3「按住只放一次」冲突：
    // 默认按技术方案（false）。设为 true 则冷却结束瞬间手势仍在保持会自动再放。
    holdToRepeat: flag('repeat'),
    // 镜像修正：我们传给模型的是摄像头原始帧（未镜像），而 MediaPipe 的左右手标签
    // 按「镜像自拍」约定给出，因此标签需取反才是玩家真实的左右手。
    // 玩法不依赖左右手（距离/高度/尺度都是左右无关量），该值只影响 debug 显示与排序兜底。
    flipHandedness: !flag('nohandflip')
  },

  /** 双手星陨的空间/时序门槛（设计稿《双手术法设计》1.1 / 2 / 3.2） */
  twoHand: {
    confirmMs: 400,        // 合十确认时长
    freezeDist: 2.2,       // 两掌 ≤2.2×S → 冻结单手（先判双手）
    enterDist: 1.8,        // 两掌 ≤1.8×S → 计入合十确认
    exitDist: 2.4,         // >2.4×S → 退出（滞回，防抖）
    heightAlign: 0.8,      // 两掌垂直差 ≤0.8×S
    scaleDiff: 0.35,       // 两手尺度 S 相差 ≤35%
    lostHoldMs: 400        // 单/双手丢失容忍：内计时暂停，超过则中断
  },

  spell: {
    sword: { dmg: 10, cd: 0.35, speed: 900, radius: 12 },
    fist: { dmg: 25, cd: 1.2, radius: 180, knock: 120, knockTime: 0.18 },
    palm: { dmg: 6, cd: 4.0, slow: 0.5, slowMs: 2000 },
    // 星陨：45 全场伤害 + 200px 击退；8s 冷却从释放瞬间起算；0.9s 前摇 / 0.25s 后摇；中断罚 4s
    starfall: {
      dmg: 45,
      cd: num('sfcd', 8),
      knock: 200,
      knockTime: 0.25,
      chargeMs: 900,
      recoveryMs: 250,
      cancelCd: 4
    }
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
  simtwo: flag('simtwo'),     // 合成双手：验证合十/蓄力/中断全流程
  keyonly: flag('keyonly')
};

/**
 * 法术展示元数据（HUD / 特效共用）。
 * @type {Record<'sword'|'fist'|'palm'|'starfall', {name:string, glyph:string, color:string, key:string}>}
 */
export const SPELL_META = {
  sword: { name: '奥术飞弹', glyph: '☝', color: '#c39bff', key: '1' },
  fist: { name: '烈焰冲击', glyph: '✊', color: '#ff9a3d', key: '2' },
  palm: { name: '霜之新星', glyph: '🖐', color: '#7fe3ff', key: '3' },
  starfall: { name: '星陨', glyph: '✷', color: '#ffd66b', key: 'Q' }
};
