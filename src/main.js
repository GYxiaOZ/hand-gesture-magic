import { CONFIG } from './config.js';
import { createCamera } from './input/camera.js';
import { createTracker } from './input/tracker.js';
import { createGesture } from './input/gesture.js';
import { createKeyboard } from './input/keyboard.js';
import { createSimHand } from './input/simhand.js';
import { createState, startGame, damagePlayer } from './game/state.js';
import { updateEnemies } from './game/enemy.js';
import { cast, tickCooldowns } from './game/spell.js';
import { createFx } from './render/fx.js';
import { createViewport, prepareCanvas } from './render/viewport.js';
import { drawScene } from './render/scene.js';
import { createSkeleton } from './render/skeleton.js';
import { createHud } from './ui/hud.js';
import { clamp } from './util/math.js';

/**
 * 装配与主循环：唯一知道所有模块的地方。
 * 负责相位调度、dt 计算、识别分频、输入汇聚与异常兜底。
 */

const baseCanvas = document.getElementById('base');
const skelCanvas = document.getElementById('skeleton');
const baseCtx = baseCanvas.getContext('2d');
const skelCtx = skelCanvas.getContext('2d');

const startBtn = document.getElementById('startBtn');
const againBtn = document.getElementById('againBtn');
const guideEl = document.getElementById('guide');
const guideSkip = document.getElementById('guideSkip');
const guideNum = document.getElementById('guideNum');
const guideTitle = document.getElementById('guideTitle');
const guideDesc = document.getElementById('guideDesc');
const guideDots = document.getElementById('guideDots');

/** 剑指引导文案随方案切换（默认 strict；?sword=middle|v 时口径同步改，避免教错姿势） */
const SWORD_GUIDE = {
  strict: '只伸食指，中指 / 无名指 / 小指全部收起，保持 0.2 秒。飞弹自动锁定最近的敌人。嫌麻烦也可以直接按数字键 1。',
  middle: '伸出食指、中指自然弯曲即可（无名指 / 小指随意），保持 0.2 秒。飞弹自动锁定最近的敌人。也可以按数字键 1。',
  v: '食指与中指一起伸出（V 字），无名指 / 小指收起，保持 0.2 秒。飞弹自动锁定最近的敌人。也可以按数字键 1。'
};

/** 引导卡内容（设计稿 4.5：三步，每步 3s，可跳过） */
const GUIDE_CARDS = [
  {
    title: '把一只手放进画面',
    desc: '掌心朝向摄像头，距离一臂左右。画面里会出现你的手部骨架线，它就是你的法杖。'
  },
  {
    title: '食指伸出 → 奥术飞弹',
    desc: SWORD_GUIDE[CONFIG.gesture.swordMode] || SWORD_GUIDE.strict
  },
  {
    title: '握拳 → 烈焰冲击',
    desc: '四指握紧 0.2 秒，以掌心为圆心 180px 造成 25 伤害并击退，对着敌人才打得中。张掌则放全场霜之新星。'
  },
  {
    title: '双手张掌靠近 → 星陨',
    desc: '两只手都张开、掌心相对靠拢到一拳距离并停住；先冻结单手 0.4 秒确认，再蓄力 0.9 秒炸开全场。冷却 8 秒，也可以按 Q。'
  }
];

const G = createState();
const fx = createFx();
const hud = createHud();
const camera = createCamera();

let vp = null;
let tracker = null;
let sim = null;
let gesture = null;
let skeleton = null;
let keyboard = null;

/** @type {'camera'|'keyboard'|'sim'} 当前输入模式 */
let mode = 'keyboard';
/** 输入降级说明：摄像头/识别组件失败原因，HUD 底部常驻显示 */
let inputNote = '';
let lastFrame = null;
let lastDetectAt = 0;
let lastCastGlobal = -1e9;
let intents = [];
let starting = false;

/** 渲染层派生状态：最近一次施法（不写进 GameState） */
const view = { lastCastType: null, lastCastAt: -1e9 };

/** 引导状态 */
const guide = { active: false, idx: 0, t: 0 };
let guideSeen = false; // 引导只在首次进入时播放

let last = performance.now();
let fpsAcc = 0;
let fpsFrames = 0;
let fps = 60;
let renderMs = 0;
let detectMs = 0;
let loopCount = 0;

/** 启动装配。 */
function boot() {
  vp = createViewport(camera.video);
  gesture = createGesture({
    mapPoint: vp.map,
    // 识别降档后间隔会变化，手势模块的「丢帧」判定要跟着走
    getDetectInterval: () => (mode === 'camera' && tracker ? tracker.intervalMs() : CONFIG.tracker.detectIntervalMs)
  });
  skeleton = createSkeleton({ mapPoint: vp.map });
  keyboard = createKeyboard({
    onCast: (intent) => intents.push(intent),
    onRestart: () => beginRound(),
    isPlaying: () => G.phase === 'playing'
  });

  startBtn.addEventListener('click', beginGame);
  againBtn.addEventListener('click', beginRound);
  guideSkip.addEventListener('click', endGuide);

  // 切后台回来时 dt 会很大：直接重置时间基准，避免敌人瞬移
  document.addEventListener('visibilitychange', () => {
    last = performance.now();
  });

  if (CONFIG.simhand) {
    hud.setLoading('已启用合成手部（无摄像头验证模式），点击开始');
  }

  requestAnimationFrame(frame);
}

/**
 * 第一次开始：申请摄像头 / 加载识别组件，失败一律降级键盘模式。
 * @returns {Promise<void>}
 */
async function prepareInput() {
  if (CONFIG.simhand || CONFIG.simtwo) {
    sim = createSimHand({ twoHand: CONFIG.simtwo });
    mode = 'sim';
    return;
  }
  if (CONFIG.keyonly) {
    mode = 'keyboard';
    return;
  }
  hud.setLoading('正在请求摄像头权限…');
  try {
    await camera.start();
  } catch (err) {
    mode = 'keyboard';
    inputNote = camera.error || '摄像头不可用';
    hud.setLoading(inputNote);
    hud.toast(`${inputNote}（已切键盘模式：1 / 2 / 3 / Q 可用）`);
    return;
  }
  try {
    tracker = await createTracker((text) => hud.setLoading(text));
    mode = 'camera';
    inputNote = '';
    hud.setLoading(`识别组件就绪（${tracker.delegate}）`);
  } catch (err) {
    console.error('[main] 识别组件加载失败', err);
    mode = 'keyboard';
    inputNote = '识别组件加载失败';
    hud.toast('识别组件加载失败，已切键盘模式（1 / 2 / 3 / Q）');
  }
}

/** 开始按钮：加载输入 → 进入一局。 */
async function beginGame() {
  if (starting) return;
  starting = true;
  startBtn.disabled = true;
  try {
    await prepareInput();
  } finally {
    starting = false;
    startBtn.disabled = false;
  }
  beginRound();
}

/** 开新一局（也用于结算后重开）。 */
function beginRound() {
  startGame(G);
  fx.reset();
  gesture.reset();
  skeleton.reset();
  hud.invalidate();
  hud.showScreen('none');
  hud.showHud(true);
  view.lastCastType = null;
  view.lastCastAt = -1e9;
  lastCastGlobal = -1e9;
  intents = [];
  lastFrame = null;
  lastDetectAt = 0;
  if (guideSeen) {
    // 重开不再播引导，直接开打
    G.guide = false;
    guideEl.classList.remove('on');
    G.rng.spawnTimer = CONFIG.enemy.firstSpawnDelayMs / 1000;
    return;
  }
  showGuide();
}

/** 展示引导卡（期间战斗逻辑暂停）。 */
function showGuide() {
  guide.active = true;
  guide.idx = 0;
  guide.t = 0;
  G.guide = true;
  guideEl.classList.add('on');
  renderGuideCard();
}

/** 推进到下一张引导卡，最后一张结束后开打。 */
function nextGuideCard() {
  guide.idx++;
  guide.t = 0;
  if (guide.idx >= GUIDE_CARDS.length) {
    endGuide();
    return;
  }
  renderGuideCard();
}

/** 结束引导。 */
function endGuide() {
  guide.active = false;
  guideSeen = true;
  G.guide = false;
  guideEl.classList.remove('on');
  G.rng.spawnTimer = CONFIG.enemy.firstSpawnDelayMs / 1000;
}

/** 刷新引导卡 DOM。 */
function renderGuideCard() {
  const card = GUIDE_CARDS[guide.idx];
  guideNum.textContent = `0${guide.idx + 1} / 0${GUIDE_CARDS.length}`;
  guideTitle.textContent = card.title;
  guideDesc.textContent = card.desc;
  guideDots.innerHTML = GUIDE_CARDS
    .map((_, i) => `<i class="${i === guide.idx ? 'on' : ''}"></i>`)
    .join('');
}

/**
 * 统一施法入口（手势与键盘共用，含全局 150ms 间隔保护）。
 * @param {'sword'|'fist'|'palm'|'starfall'} type
 * @param {{x:number,y:number}} origin
 * @param {'gesture'|'keyboard'} source
 * @param {number} now
 */
function tryCast(type, origin, source, now) {
  if (now - lastCastGlobal < CONFIG.gesture.globalCastGapMs) return;
  const res = cast(G, { type, origin, source }, now, fx);
  if (res.ok) {
    lastCastGlobal = now;
    view.lastCastType = type;
    view.lastCastAt = now;
  }
}

/**
 * 敌人抵达核心：扣血 + 反馈；致死则进入冻结。
 * @param {import('./game/state.js').Enemy} enemy
 */
function onReach(enemy) {
  const now = performance.now();
  const dead = damagePlayer(G, CONFIG.enemy.coreDamage, now);
  fx.shake(CONFIG.fx.shakeOnHurt, 120);
  fx.sparks({ x: enemy.x, y: enemy.y }, '#ff5470', 14);
  fx.floatText(
    { x: CONFIG.view.w / 2, y: CONFIG.view.h / 2 - 26 },
    `-${CONFIG.enemy.coreDamage}`,
    '#ff8ea1'
  );
  if (dead && G.phase === 'playing') {
    G.phase = 'frozen';
    G.frozenLeft = CONFIG.player.freezeMs / 1000;
    fx.shake(10, 320);
  }
}

/**
 * 主循环：渲染 60Hz，识别按 detectIntervalMs 分频。
 * @param {number} now performance.now()
 */
function frame(now) {
  requestAnimationFrame(frame);
  loopCount++;

  const rawDt = (now - last) / 1000;
  last = now;
  const dt = clamp(rawDt, 0, 0.05);

  fpsAcc += rawDt;
  fpsFrames++;
  if (fpsAcc >= 0.5) {
    fps = fpsFrames / fpsAcc;
    fpsAcc = 0;
    fpsFrames = 0;
  }

  // ---- 识别（分频 + 自适应降档：双手推理更贵时自动放宽间隔，保住渲染帧率） ----
  const detectInterval = mode === 'camera' && tracker ? tracker.intervalMs() : CONFIG.tracker.detectIntervalMs;
  if (mode !== 'keyboard' && (now - lastDetectAt) >= detectInterval) {
    lastDetectAt = now;
    if (mode === 'camera' && tracker) lastFrame = tracker.detect(camera.video, now);
    else if (mode === 'sim' && sim) lastFrame = sim.detect(now);
    if (lastFrame) detectMs = lastFrame.detectMs;
  }

  // ---- 手势（每帧调用，heldMs 才平滑；gate 用于判断星陨冷却期不冻结单手） ----
  const gs = gesture.update(lastFrame, now, dt, {
    starfallCd: G.cooldowns.starfall,
    recovery: G.recoveryLeft
  });

  // ---- 引导 ----
  if (guide.active) {
    guide.t += dt;
    if (guide.t * 1000 >= CONFIG.guide.cardMs) nextGuideCard();
  }

  const running = G.phase === 'playing' && !G.guide;

  // ---- 输入汇聚 → 施法 ----
  if (running) {
    // 双手：蓄力完成 → 星陨；蓄力被中断 → 4s 半额冷却
    if (gs.two.fired) tryCast('starfall', gs.two.center, 'gesture', now);
    if (gs.two.cancelEvent) {
      G.cooldowns.starfall = Math.max(G.cooldowns.starfall, CONFIG.spell.starfall.cancelCd);
      fx.chargeCollapse(gs.two.center);
      hud.toast('星陨蓄力中断 · 冷却 4s');
    }
    if (gs.fired) tryCast(gs.name, gs.palmCenter, 'gesture', now);
    else if (
      CONFIG.gesture.holdToRepeat &&
      gs.name !== 'none' &&
      gs.heldMs >= CONFIG.gesture.holdMs &&
      G.cooldowns[gs.name] <= 0
    ) {
      // 设计稿「保持连发」口径：冷却结束瞬间手势仍在保持则自动再放
      tryCast(gs.name, gs.palmCenter, 'gesture', now);
    }
    while (intents.length) {
      const it = intents.shift();
      tryCast(it.type, it.origin, it.source, now);
    }
  } else {
    intents = [];
  }

  // 双手蓄力视觉：两掌间的光球从 20px 长到 120px
  fx.setCharge({
    active: running && gs.two.state === 'charge',
    x: gs.two.center.x,
    y: gs.two.center.y,
    r: 20 + 100 * gs.two.progress,
    a: gs.two.a,
    b: gs.two.b,
    progress: gs.two.progress
  });

  // ---- 战斗逻辑 ----
  if (running && !fx.isHitStopped()) {
    G.elapsed += dt;
    updateEnemies(G, dt, now, { onReach });
    tickCooldowns(G, dt);
  } else if (G.phase === 'frozen') {
    G.frozenLeft -= dt;
    if (G.frozenLeft <= 0) {
      G.phase = 'over';
      G.result = { kills: G.kills, seconds: G.elapsed };
      hud.showResult(G.result);
    }
  }

  fx.update(dt);

  // ---- 渲染 ----
  const r0 = performance.now();
  prepareCanvas(baseCanvas, baseCtx);
  prepareCanvas(skelCanvas, skelCtx);

  const shake = fx.shakeOffset();
  baseCtx.save();
  baseCtx.translate(shake.x, shake.y);
  drawScene(baseCtx, G, now, vp);
  fx.draw(baseCtx);
  baseCtx.restore();

  skelCtx.save();
  skelCtx.translate(shake.x, shake.y);
  skeleton.draw(skelCtx, lastFrame, gs, now, view);
  skelCtx.restore();
  renderMs = renderMs * 0.9 + (performance.now() - r0) * 0.1;

  // ---- HUD ----
  hud.update(G, gs, now, {
    mode,
    fps,
    renderMs,
    detectMs,
    intervalMs: detectInterval,
    stats: gesture.stats,
    note: inputNote
  });
}

boot();

// 供台架/现场排查使用（不参与玩法）
window.__handMagic = {
  CONFIG,
  state: G,
  gesture: () => gesture.state,
  stats: () => gesture.stats,
  mode: () => mode,
  fx,
  beginRound,
  get tracker() { return tracker; },
  diag: () => ({
    loopCount,
    fps,
    mode,
    phase: G.phase,
    guide: G.guide,
    elapsed: G.elapsed,
    lastFrame: lastFrame ? { id: lastFrame.id, hands: lastFrame.handCount, scores: lastFrame.hands.map((h) => +h.score.toFixed(2)) } : null,
    intervalMs: mode === 'camera' && tracker ? tracker.intervalMs() : CONFIG.tracker.detectIntervalMs,
    detectEma: tracker ? +tracker.getDetectEma().toFixed(1) : 0,
    two: {
      state: gesture.state.two.state,
      frozen: gesture.state.two.frozen,
      distRatio: +gesture.state.two.distRatio.toFixed(2),
      holdMs: +gesture.state.two.holdMs.toFixed(0),
      chargeMs: +gesture.state.two.chargeMs.toFixed(0),
      paused: gesture.state.two.paused
    },
    starfallCd: +G.cooldowns.starfall.toFixed(2),
    recovery: +G.recoveryLeft.toFixed(2),
    swordMode: CONFIG.gesture.swordMode,
    inputNote,
    signal: { ...gesture.state.signal },
    video: camera.video ? {
      w: camera.video.videoWidth,
      h: camera.video.videoHeight,
      readyState: camera.video.readyState,
      paused: camera.video.paused
    } : null,
    stats: gesture.stats,
    detectMs,
    renderMs
  })
};
