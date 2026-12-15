/**
 * 探针主程序：装配 + 主循环 + 触摸交互。
 *
 * 设计约束（都是真机才成立的前提，别在云端当结论用）：
 *  - 小游戏只有一个上屏 Canvas，这里只用这一个，不做双缓冲
 *  - 没有 DOM，所有 UI 自己画
 *  - 相机与检测接口都可能不存在或抛错，任何一步失败都必须在屏幕上写清楚原因
 */

var env = require('./env.js');
var logMod = require('./log.js');
var camMod = require('./camera.js');
var detMod = require('./detector.js');
var statsMod = require('./stats.js');
var drawMod = require('./draw.js');

/** 画布是否按设备像素比放大（字体更清晰；如出现错位可改 false 再对比） */
var USE_DPR = true;

/** 检测节流：官方文档写「手势识别的检测频率为 4 帧一次」，默认照做，可切到每帧验证是否被平台节流 */
var DETECT_EVERY = 4;

var log = logMod.createLog(240);
var stats = statsMod.createStats(log);

var canvas = null;
var ctx = null;
var cssW = 960;
var cssH = 540;
var layout = null;

var cam = camMod.createCamera(log);
var det = null;

var S = {
  frame: 0,
  detectEveryFrame: false,
  mirror: false,
  mode: 'contain', // contain | cover（默认 contain：真机竖屏帧铺满横屏画布会裁掉 79%，只剩帧中央一条）
  rotate: 0, // 0 | 90
  rotateManual: false,
  lastRotate: 0,
  lastStrategy: '',
  lastDstBad: '',
  // 诊断用：检测频率、时钟自校准、actions 变化历史、22 点快照
  detectWindowAcc: 0,
  detectWindowN: 0,
  detectRate: 0,
  updateWindowN: 0,
  updateRate: 0,
  lastChangeAt: 0,
  changeIntervalEma: 0,
  calibPerf: -1,
  calibDate: -1,
  calibAcc: 0,
  lastActionStr: '',
  actionHistory: [],
  snapshot: null,
  snapshotTaken: false,
  clockWarned: false,
  buttons: [],
  lastDetect: null,
  lastSpace: null,
  lastDetectAt: 0,
  detectIntervalEma: 0,
  fps: 0,
  fpsAcc: 0,
  fpsFrames: 0,
  logScroll: 0,
  dragging: false,
  dragY: 0,
  fatal: '',
  booted: false
};

function now() {
  return logMod.nowMs();
}

/**
 * 入口。
 */
function boot() {
  try {
    setupCanvas();
    setupEvents();
    det = detMod.createDetector(log, now);
    det.init();

    log.push('[boot] 探针启动');
    log.push('[env] ' + env.summaryLine(env.systemInfo()));

    keepScreenOn();

    cam.start().then(function () {
      log.push('[boot] 相机流程结束，state=' + cam.state());
    });

    requestAnimationFrame(loop);
    S.booted = true;
  } catch (e) {
    S.fatal = '启动失败: ' + (e && e.stack ? e.stack : e);
    log.push('[error] ' + S.fatal);
    if (typeof console !== 'undefined' && console.error) console.error(S.fatal);
    drawFatal();
  }
}

function setupCanvas() {
  var info = env.systemInfo();
  cssW = info.windowWidth || 960;
  cssH = info.windowHeight || 540;
  layout = drawMod.layout(cssW, cssH);

  if (typeof tt === 'undefined' || !tt || typeof tt.createCanvas !== 'function') {
    throw new Error('tt.createCanvas 不存在，这不是小游戏环境');
  }

  canvas = tt.createCanvas();
  var dpr = USE_DPR ? Math.min(info.pixelRatio || 1, 2) : 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx = canvas.getContext('2d');
  if (dpr !== 1) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  log.push('[canvas] css ' + cssW + '×' + cssH + ' dpr=' + dpr);
}

function keepScreenOn() {
  try {
    if (typeof tt.setKeepScreenOn === 'function') {
      var p = tt.setKeepScreenOn({ keepScreenOn: true });
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          log.push('[warn] setKeepScreenOn({keepScreenOn:true}) 失败，可能签名不同');
        });
      }
    }
  } catch (e) {
    log.push('[warn] setKeepScreenOn 抛错: ' + (e && e.message ? e.message : e));
  }
}

function setupEvents() {
  if (typeof tt.onError === 'function') {
    tt.onError(function (err) {
      log.push('[error] tt.onError: ' + (err && err.message ? err.message : JSON.stringify(err)));
    });
  }
  if (typeof tt.onUnhandledRejection === 'function') {
    tt.onUnhandledRejection(function (res) {
      log.push('[error] unhandledRejection: ' + (res && res.reason ? res.reason : JSON.stringify(res)));
    });
  }
  if (typeof tt.onShow === 'function') {
    tt.onShow(function () {
      log.push('[life] onShow');
      // 回前台后重新起相机（部分机型会掉帧或断流）
      if (cam.state() !== 'on') cam.start();
    });
  }
  if (typeof tt.onHide === 'function') {
    tt.onHide(function () {
      log.push('[life] onHide');
    });
  }

  if (typeof tt.onTouchStart === 'function') {
    tt.onTouchStart(onTouchStart);
    tt.onTouchMove(onTouchMove);
    tt.onTouchEnd(onTouchEnd);
  } else {
    log.push('[warn] tt.onTouchStart 不存在，按钮不可用');
  }
}

function pointOf(e) {
  var t = e && e.touches && e.touches[0];
  if (!t) t = e && e.changedTouches && e.changedTouches[0];
  if (!t) return null;
  var x = t.clientX !== undefined ? t.clientX : t.pageX;
  var y = t.clientY !== undefined ? t.clientY : t.pageY;
  return { x: x, y: y };
}

function onTouchStart(e) {
  var p = pointOf(e);
  if (!p) return;
  var i;
  for (i = 0; i < S.buttons.length; i++) {
    var r = S.buttons[i].rect;
    if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) {
      onButton(S.buttons[i].id);
      return;
    }
  }
  // 落在日志区：开始拖动滚动
  var panel = layout.panel;
  if (p.x > panel.x && p.y > panel.y) {
    S.dragging = true;
    S.dragY = p.y;
  }
}

function onTouchMove(e) {
  if (!S.dragging) return;
  var p = pointOf(e);
  if (!p) return;
  var dy = p.y - S.dragY;
  var step = Math.round(layout.lineH * 0.7);
  if (step > 0 && Math.abs(dy) >= step) {
    var lines = Math.max(1, Math.round(dy / step));
    S.logScroll = Math.max(0, S.logScroll + lines);
    S.dragY = p.y;
  }
}

function onTouchEnd() {
  S.dragging = false;
}

function onButton(id) {
  if (id === 'copy') {
    copyReport();
  } else if (id === 'dump') {
    dumpFrame();
  } else if (id === 'snap') {
    takeSnapshot('manual');
  } else if (id === 'reset') {
    stats.reset();
    log.push('[ui] 计数已重置，请重新做手势');
  } else if (id === 'mirror') {
    S.mirror = !S.mirror;
    log.push('[ui] 镜像=' + S.mirror);
  } else if (id === 'mode') {
    S.mode = S.mode === 'cover' ? 'contain' : 'cover';
    log.push('[ui] 缩放模式=' + S.mode);
  } else if (id === 'rotate') {
    S.rotate = S.lastRotate === 90 ? 0 : 90;
    S.rotateManual = true;
    log.push('[ui] 旋转=' + S.rotate + '（手动，不再自动判断）');
  } else if (id === 'cadence') {
    S.detectEveryFrame = !S.detectEveryFrame;
    log.push('[ui] 检测频率=' + (S.detectEveryFrame ? '每帧' : '每4帧'));
  } else if (id === 'beautify') {
    var f = cam.flags();
    cam.restart({ beautify: !f.beautify });
  } else if (id === 'gesture') {
    var f2 = cam.flags();
    cam.restart({ gesture: !f2.gesture });
  } else if (id === 'logdown') {
    S.logScroll = 0;
  }
}

/**
 * 主循环。
 */
function loop() {
  requestAnimationFrame(loop);
  if (S.fatal) return;

  var t = now();
  var dt = t - S.lastTick;
  S.lastTick = t;
  S.frame++;

  // ---- fps ----
  if (dt > 0) {
    S.fpsAcc += dt;
    S.fpsFrames++;
    if (S.fpsAcc >= 500) {
      S.fps = Math.round((S.fpsFrames * 1000) / S.fpsAcc);
      S.fpsAcc = 0;
      S.fpsFrames = 0;
    }
  }

  // ---- 检测 ----
  var shouldDetect = S.detectEveryFrame || S.frame % DETECT_EVERY === 0;
  if (shouldDetect && cam.ready() && det && det.ok()) {
    var res = det.detect(cam.video());
    if (S.lastDetectAt > 0) {
      var iv = t - S.lastDetectAt;
      S.detectIntervalEma = S.detectIntervalEma === 0 ? iv : S.detectIntervalEma * 0.8 + iv * 0.2;
    }
    S.lastDetectAt = t;

    // 每秒实际调用次数 + 每秒真正发生变化的结果数（后者才是"有效更新率"）
    S.detectWindowAcc += dt;
    S.detectWindowN++;
    if (S.detectWindowAcc >= 1000) {
      S.detectRate = Math.round((S.detectWindowN * 1000) / S.detectWindowAcc);
      S.updateRate = Math.round((S.updateWindowN * 1000) / S.detectWindowAcc);
      S.detectWindowAcc = 0;
      S.detectWindowN = 0;
      S.updateWindowN = 0;
    }

    if (res.error) {
      log.push('[error] detect: ' + res.error);
    } else {
      var space = bestSpace(res);
      stats.observe(res, space);
      S.lastDetect = res;
      S.lastSpace = space;
      // 结果真的变了才算"有效更新"：这个数远远小于调用次数，就说明后面的调用是空转/取缓存
      if (res.delta !== null && res.delta > 0.01) {
        S.updateWindowN++;
        if (S.lastChangeAt > 0) {
          var ci = t - S.lastChangeAt;
          S.changeIntervalEma = S.changeIntervalEma === 0 ? ci : S.changeIntervalEma * 0.8 + ci * 0.2;
        }
        S.lastChangeAt = t;
      }
      watchAction(res, t);
      if (res.hands.length > 0 && stats.raw().framesWithHands === 1) {
        log.push('[first] 首次检测到手，已抓取完整字段，见下方 dump');
        dumpFrame();
      }
    }
  }

  // ---- 时钟自校准（判断 performance.now 是否被冻结/粗粒度）----
  if (S.frame === 3 || S.frame % 120 === 0) calibrate();

  // ---- 绘制 ----
  try {
    var V = buildViewModel();
    S.buttons = drawMod.draw(ctx, cssW, cssH, V);
  } catch (e) {
    log.push('[error] 绘制异常: ' + (e && e.message ? e.message : e));
  }
}
S.lastTick = now();

/**
 * 取点数最多的那只手判定坐标系（两只手坐标空间应当一致）。
 */
function bestSpace(res) {
  var best = null;
  for (var i = 0; i < res.hands.length; i++) {
    var h = res.hands[i];
    if (!best || h.points.length > best.points.length) best = h;
  }
  if (!best) return { space: 'unknown', maxAbs: 0 };
  return detMod.detectSpace(best.points);
}

/**
 * 组装视图模型。
 */
function buildViewModel() {
  var info = env.systemInfo();
  var prev = S.lastDetect;
  // 包围盒坐标系：与关键点分开判断，避免两者不同源时互相掩盖
  S.lastBboxSpace = prev && prev.hands.length ? bboxSpaceOf(prev.hands[0].bbox) : 'none';
  var videoInfo = buildVideoInfo();
  var infoLines = [];
  var raw = stats.raw();

  // 策略变化时落一条日志，复制报告里能直接看到"哪一刻换的"
  var strategyStr = videoInfo.ready
    ? videoInfo.mode + '/rot' + videoInfo.rotate + '(' + videoInfo.rotateWhy + ')'
    : 'n/a';
  S.lastRotate = videoInfo.ready ? videoInfo.rotate : 0;
  if (strategyStr !== S.lastStrategy) {
    S.lastStrategy = strategyStr;
    S.lastGeo = videoInfo.ready
      ? 'video=' + videoInfo.vw + 'x' + videoInfo.vh +
        ' canvas=' + cssW + 'x' + cssH +
        ' target=' + videoInfo.targetName +
        ' exp=(' + Math.round(videoInfo.expect.x) + ',' + Math.round(videoInfo.expect.y) + ',' +
        Math.round(videoInfo.expect.w) + ',' + Math.round(videoInfo.expect.h) + ')' +
        ' act=(' + Math.round(videoInfo.actual.x) + ',' + Math.round(videoInfo.actual.y) + ',' +
        Math.round(videoInfo.actual.w) + ',' + Math.round(videoInfo.actual.h) + ')' +
        ' ok=' + videoInfo.dstOk +
        ' frameAspect=' + videoInfo.frameAspect.toFixed(3) +
        ' dstAspect=' + videoInfo.dstAspect.toFixed(3)
      : '';
    log.push('[view] 绘制策略=' + strategyStr);
    if (videoInfo.ready) {
      log.push('[view] ' + S.lastGeo);
      if (!videoInfo.dstOk && strategyStr !== S.lastDstBad) {
        S.lastDstBad = strategyStr;
        log.push('[error] dst 与期望不一致：' + S.lastGeo);
      }
    }
  }

  infoLines.push({ text: '抖音小游戏手势探针 v4', color: 'accent', bold: true });
  infoLines.push({
    text:
      '机型 ' + (info.model || '?') + ' / ' + (info.system || '?') + ' · 基础库 ' +
      (info.SDKVersion || '?') + ' · 屏 ' + cssW + '×' + cssH,
    color: 'dim'
  });

  var g = env.globals();
  var ttList = env.ttApis();
  infoLines.push({
    text:
      '接口 cam=' + pickVal(ttList, 'createCamera') + ' hand=' + pickVal(ttList, 'createHandDetector') +
      ' clip=' + pickVal(ttList, 'setClipboardData'),
    color: 'text'
  });
  infoLines.push({
    text:
      '标准 API WebAssembly=' + pickVal(g, 'WebAssembly') + ' TTWebAssembly=' + pickVal(g, 'TTWebAssembly') +
      ' fetch=' + pickVal(g, 'fetch') + ' document=' + pickVal(g, 'document'),
    color: 'warn'
  });

  var f = cam.flags();
  infoLines.push({
    text:
      '相机 ' + cam.state() + ' · 美颜' + (f.beautify ? '开' : '关') + ' · gesture' + (f.gesture ? '开' : '关') +
      (cam.error() ? ' · ' + cam.error() : ''),
    color: cam.ready() ? 'ok' : 'err'
  });

  // ---- 画面几何：这是"比例不对"自查的第一现场 ----
  if (videoInfo.ready) {
    var e = videoInfo.expect;
    var a = videoInfo.actual;
    infoLines.push({
      text:
        '画布 ' + cssW + '×' + cssH + ' · video ' + videoInfo.vw + '×' + videoInfo.vh +
        ' · 有效(rot' + videoInfo.rotate + ') ' + videoInfo.ew + '×' + videoInfo.eh,
      color: 'text'
    });
    infoLines.push({
      text:
        '规则 ' + videoInfo.rule + '(' + videoInfo.mode + ') · 目标 ' + videoInfo.targetName +
        ' · 比例 ' + videoInfo.frameAspect.toFixed(3) + '/' + videoInfo.dstAspect.toFixed(3),
      color: Math.abs(videoInfo.frameAspect - videoInfo.dstAspect) < 0.01 ? 'ok' : 'err'
    });
    infoLines.push({
      text:
        '期望 dst(' + Math.round(e.x) + ',' + Math.round(e.y) + ',' + Math.round(e.w) + ',' +
        Math.round(e.h) + ')',
      color: 'dim'
    });
    infoLines.push({
      text:
        '实际 dst(' + Math.round(a.x) + ',' + Math.round(a.y) + ',' + Math.round(a.w) + ',' +
        Math.round(a.h) + ')' + (videoInfo.dstOk ? ' 一致' : ' ✗不一致'),
      color: videoInfo.dstOk ? 'ok' : 'err'
    });
    infoLines.push({
      text:
        'drawImage src(0,0,' + videoInfo.vw + ',' + videoInfo.vh + ') → (' +
        Math.round(videoInfo.drawX) + ',' + Math.round(videoInfo.drawY) + ',' +
        Math.round(videoInfo.drawW) + ',' + Math.round(videoInfo.drawH) + ')',
      color: 'dim'
    });
  } else {
    infoLines.push({ text: '画面不可用: ' + (videoInfo.note || ''), color: 'err' });
  }

  infoLines.push({
    text:
      'fps ' + S.fps + ' · 检测 ' + (S.detectEveryFrame ? '每帧' : '4帧/次') +
      ' · 间隔 ' + Math.round(S.detectIntervalEma) + 'ms',
    color: 'text'
  });

  // ---- 检测诊断：区分「没执行 / 计时不准 / 返回缓存」三种可能 ----
  if (det.ok()) {
    var perfCost = det.costEma();
    var dateCost = det.costDateEma();
    var vd = detectVerdict();
    infoLines.push({
      text: '检测 调用' + det.calls() + '次 · ' + S.detectRate + '/s · 有手帧' + det.nonEmptyFrames(),
      color: 'text'
    });
    infoLines.push({
      text:
        '有效更新 ' + S.updateRate + '/s · 变化间隔 ' +
        (S.changeIntervalEma ? Math.round(S.changeIntervalEma) + 'ms' : '—') +
        ' · 变化帧 ' + det.changedFrames() + '/' + det.nonEmptyFrames(),
      color: 'text'
    });
    infoLines.push({
      text:
        '耗时 perf=' + perfCost.toFixed(2) + 'ms date=' + dateCost.toFixed(2) +
        'ms · 同引用' + det.sameRefCount() + '次 · Δmax=' + det.deltaMax().toFixed(1),
      color: 'text'
    });
    infoLines.push({ text: '判定 ' + vd.text, color: vd.color });
    infoLines.push({ text: '建议节流 ' + vd.advice, color: 'dim' });
    infoLines.push({
      text:
        '自校准 空转1e6 perf=' + (S.calibPerf < 0 ? '—' : S.calibPerf.toFixed(2) + 'ms') +
        ' date=' + (S.calibDate < 0 ? '—' : S.calibDate + 'ms'),
      color: S.calibPerf >= 0 && S.calibPerf < 0.05 && S.calibDate >= 1 ? 'err' : 'dim'
    });
  }

  // ---- actions 变化历史（新→旧，最多 5 条）----
  if (S.actionHistory.length) {
    infoLines.push({ text: '手势历史(新→旧) 共' + S.actionHistory.length + '条', color: 'accent', bold: true });
    for (var hi = S.actionHistory.length - 1; hi >= 0 && hi > S.actionHistory.length - 6; hi--) {
      var ah = S.actionHistory[hi];
      infoLines.push({ text: '  ' + ah.at + ' ' + ah.text + ' 点' + ah.points + ' seq' + ah.seq, color: 'dim' });
    }
  }

  var res = S.lastDetect;
  if (!res) {
    infoLines.push({ text: '尚未产生检测结果（相机未就绪或 detector 不可用）', color: 'dim' });
  } else if (res.error) {
    infoLines.push({ text: 'detect 报错: ' + res.error, color: 'err' });
  } else {
    infoLines.push({
      text:
        '本帧 手数=' + res.hands.length + ' · 返回类型=' + res.rawType +
        ' · 坐标系=' + (S.lastSpace ? S.lastSpace.space : '?') +
        ' (' + (S.lastSpace ? S.lastSpace.maxAbs.toFixed(1) : '0') + ')',
      color: 'text'
    });

    for (var i = 0; i < res.hands.length && i < 2; i++) {
      var h = res.hands[i];
      infoLines.push({
        text:
          '手' + i + ' 点' + h.points.length + '(' + h.pointsField + ')' +
          ' 框' + (h.bbox ? '有' : '无') + '(' + h.bboxField + '/坐标系=' + bboxSpaceOf(h.bbox) + ')' +
          ' act=' + (h.actionsRaw === null ? '无' : JSON.stringify(h.actionsRaw)) + '(' + h.actionsType + ')' +
          ' seq=' + (h.seqAction === undefined ? '无' : h.seqAction),
        color: 'accent'
      });
      if (i === 0 && h.keys.length) {
        infoLines.push({ text: '字段名 keys=' + h.keys.join(','), color: 'dim' });
      }
      infoLines.push({ text: '样例 ' + samplePoints(h.points), color: 'dim' });
    }
  }

  var sl = stats.lines();
  for (var k = 0; k < sl.length; k++) {
    infoLines.push({ text: sl[k], color: k >= 6 ? 'warn' : 'text' });
  }
  infoLines.push({ text: '检测帧报错 ' + raw.detectErrors + '（其余统计见复制日志）', color: 'dim' });

  var banner = buildBanner(S.lastDetect);

  var buttons = [
    { id: 'copy', label: '复制日志' },
    { id: 'dump', label: '抓一帧' },
    { id: 'snap', label: '抓快照' },
    { id: 'reset', label: '重置计数' },
    { id: 'mirror', label: '镜像:' + (S.mirror ? '开' : '关'), active: S.mirror },
    { id: 'mode', label: '缩放:' + S.mode, active: S.mode === 'contain' },
    { id: 'rotate', label: '旋转:' + S.lastRotate, active: S.lastRotate === 90 },
    { id: 'cadence', label: S.detectEveryFrame ? '检测:每帧' : '检测:4帧', active: S.detectEveryFrame },
    { id: 'beautify', label: '美颜:' + (f.beautify ? '开' : '关'), active: f.beautify },
    { id: 'gesture', label: 'gesture:' + (f.gesture ? '开' : '关'), active: f.gesture },
    { id: 'logdown', label: '日志↓' }
  ];

  return {
    infoLines: infoLines,
    logLines: log.all(),
    logScroll: S.logScroll,
    banner: banner,
    video: videoInfo,
    hands: res && !res.error ? res.hands : [],
    buttons: buttons
  };
}

/**
 * 建议的调用节奏：以"有效更新率"为上限，而不是以帧率为上限。
 * @returns {string}
 */
function cadenceAdvice() {
  if (!S.updateRate || !S.fps) return '待测（先让手动起来）';
  var n = Math.max(1, Math.round(S.fps / S.updateRate));
  return '每 ' + n + ' 帧一次（' + S.updateRate + '/s 已是平台上限）';
}

/**
 * 把「调用次数 / 有效更新率 / 同引用 / 耗时」收敛成一句结论。
 * @returns {{text: string, color: string, advice: string}}
 */
function detectVerdict() {
  var calls = det.calls();
  var same = det.sameRefCount();
  if (calls < 5) return { text: '样本不足', color: 'dim', advice: '继续观察 2 秒' };
  if (same > calls * 0.9) {
    return { text: '缓存：同一结果对象被反复返回', color: 'err', advice: cadenceAdvice() };
  }
  if (S.updateRate > 0 && S.detectRate > 0 && S.updateRate < S.detectRate * 0.6) {
    return {
      text: '非逐次推理：有效 ' + S.updateRate + '/s < 调用 ' + S.detectRate + '/s',
      color: 'warn',
      advice: cadenceAdvice()
    };
  }
  if (S.updateRate === 0 && S.detectRate > 0) {
    return { text: '结果恒不变（手未动或全部被节流）', color: 'warn', advice: '让手在画面里移动后再看' };
  }
  return { text: '逐次有效', color: 'ok', advice: '可保持每帧调用' };
}

/**
 * 大字横幅：actions 原始值 + seq + 点数，放大显示，不用凑近读小字。
 * @param {Object|null} res
 * @returns {{text: string, color: string}}
 */
function buildBanner(res) {
  if (!res) return { text: '等待检测…', color: 'dim' };
  if (res.error) return { text: 'detect 报错: ' + res.error, color: 'err' };
  if (!res.hands.length) return { text: '无手 · 手数=0', color: 'dim' };
  var hand = res.hands[0];
  var raw = hand.actionsRaw === null ? 'null' : JSON.stringify(hand.actionsRaw);
  var isUnknown = String(raw).indexOf('unknown') !== -1 || String(raw) === 'null';
  return {
    text:
      'act=' + raw + '   seq=' + (hand.seqAction === undefined ? '-' : hand.seqAction) +
      '   点' + hand.points.length,
    color: isUnknown ? 'warn' : 'ok'
  };
}

function pickVal(list, name) {
  for (var i = 0; i < list.length; i++) {
    if (list[i].name === name) return list[i].value;
  }
  return '?';
}

/**
 * 相机画面绘制参数。
 *
 * 三条硬约束（上一版"比例不对"就是这里出的问题）：
 *  1. 目标矩形一律由「真实宽高比」算出，drawImage 只用 5 参数（源=整帧），
 *     不存在"9 参数不支持就退回拉伸"的失真路径；
 *  2. cover 的溢出交给画布边界与后面的面板遮住，不再用源矩形裁剪（少一次出错机会）；
 *  3. 旋转只依据 vw/vh 的实际数值判断，并把采用的策略写进返回值，面板与日志都显示。
 */
/**
 * 按数学定义算目标矩形。
 *
 * 定义（cover/contain 共同的判据）：结果矩形必须**有一边恰好等于目标的对应边**。
 *   cover  ：另一边 ≥ 目标边（铺满，允许裁切）
 *   contain：另一边 ≤ 目标边（完整，允许留黑边）
 *
 * @param {{x:number,y:number,w:number,h:number}} target 目标矩形（画布或视频栏）
 * @param {number} aspect 画面（旋转后）宽高比 ew/eh
 * @param {'cover'|'contain'} mode
 * @returns {{x:number,y:number,w:number,h:number}} 居中后的目标矩形
 */
function fitRect(target, aspect, mode) {
  var targetAspect = target.w / target.h;
  var widerThanTarget = aspect >= targetAspect;
  var w;
  var h;
  if (mode === 'cover') {
    if (widerThanTarget) {
      h = target.h;
      w = h * aspect;
    } else {
      w = target.w;
      h = w / aspect;
    }
  } else {
    if (widerThanTarget) {
      w = target.w;
      h = w / aspect;
    } else {
      h = target.h;
      w = h * aspect;
    }
  }
  return {
    x: target.x + (target.w - w) / 2,
    y: target.y + (target.h - h) / 2,
    w: w,
    h: h
  };
}

/**
 * 相机画面绘制参数。
 *
 * 规则（面板上会写明当前采用哪条）：
 *   contain「完整优先」（默认）→ 目标矩形 = **左侧视频栏**，一维恰等视频栏，另一维留黑边
 *   cover  「铺满优先」→ 目标矩形 = **整块画布**，一维恰等画布，另一维溢出（被面板遮住）
 *
 * 真机读数（画布 870×400，video 720×1568）说明 cover 的代价：dst 变成 870×1895、y=-747，
 * 只剩帧中央 21%（等效放大 4.7 倍），手被裁得只剩中间一段 —— 这才是"比例看着很奇怪"的原因，
 * 不是拉伸（比例两边相等）。所以默认走 contain，cover 留作对照。
 *
 * 另外同时算出「期望 dst」（按定义）与「实际 dst」（由真正传给 drawImage 的参数反推），
 * 两者不一致就说明代码里出现了不该有的偏移，面板会标红。
 */
function buildVideoInfo() {
  if (!cam.ready()) {
    return { ready: false, note: '相机未就绪：' + (cam.error() || cam.state()) };
  }
  var v = cam.video();
  var vw = v.videoWidth || v.width || 0;
  var vh = v.videoHeight || v.height || 0;
  if (!vw || !vh) {
    return { ready: false, note: 'video 尺寸读不到（videoWidth/width 均为 0）' };
  }

  // 方向：真机读数证明平台给的帧本身就是「显示方向」（rot0 时手是正的），
  // 所以不能再按 vw/vh 与画布方向去猜 90°（那个猜测会把画面转横，手反而躺倒）。
  // 需要旋转时点「旋转」按钮手动切，并且只依据 vw/vh 的实际数值算有效尺寸。
  var rotate = S.rotate;
  var rotateWhy = S.rotateManual ? '手动' : '默认0';

  var ew = rotate === 90 ? vh : vw;
  var eh = rotate === 90 ? vw : vh;
  var aspect = ew / eh;

  // 布局跟着画面比例走：竖向帧收窄视频栏，contain 时正好铺满高度（触摸命中也用这份）
  var L = drawMod.layout(cssW, cssH, aspect);
  layout = L;

  var vr = L.video;
  var target =
    S.mode === 'cover'
      ? { x: 0, y: 0, w: cssW, h: cssH }
      : { x: vr.x, y: vr.y, w: vr.w, h: vr.h };
  var targetName =
    S.mode === 'cover'
      ? '画布' + cssW + '×' + cssH
      : '视频栏' + Math.round(vr.w) + '×' + Math.round(vr.h);

  // 期望：直接按定义算
  var exp = fitRect(target, aspect, S.mode);

  // 实际：把「真正交给 drawImage 的参数」反推回屏幕矩形
  //   rot=0  ：drawImage 参数就是屏幕坐标
  //   rot=90 ：屏幕矩形 = (cx - dh/2, cy - dw/2, dw, dh)，与 draw 里的 translate(cx,cy)+rotate 一致
  var cx = exp.x + exp.w / 2;
  var cy = exp.y + exp.h / 2;
  var dw = exp.w;
  var dh = exp.h;

  var drawX = rotate === 90 ? -dh / 2 : exp.x;
  var drawY = rotate === 90 ? -dw / 2 : exp.y;
  var drawW = rotate === 90 ? dh : dw;
  var drawH = rotate === 90 ? dw : dh;

  var actual =
    rotate === 90
      ? { x: cx - drawY - drawH, y: cy + drawX, w: drawH, h: drawW }
      : { x: drawX, y: drawY, w: drawW, h: drawH };

  var tol = 0.6;
  var dstOk =
    Math.abs(actual.x - exp.x) <= tol &&
    Math.abs(actual.y - exp.y) <= tol &&
    Math.abs(actual.w - exp.w) <= tol &&
    Math.abs(actual.h - exp.h) <= tol;

  return {
    ready: true,
    source: v,
    vw: vw,
    vh: vh,
    ew: ew,
    eh: eh,
    mode: S.mode,
    rule: S.mode === 'cover' ? '铺满优先' : '完整优先',
    targetName: targetName,
    rotate: rotate,
    rotateWhy: rotateWhy,
    cx: cx,
    cy: cy,
    dw: dw,
    dh: dh,
    drawX: drawX,
    drawY: drawY,
    drawW: drawW,
    drawH: drawH,
    expect: exp,
    actual: actual,
    dstOk: dstOk,
    // 屏幕包络：rot=0 就是 exp；rot=90 时宽高互换后再居中
    frameX: rotate === 90 ? cx - dw / 2 : exp.x,
    frameY: rotate === 90 ? cy - dh / 2 : exp.y,
    frameW: dw,
    frameH: dh,
    frameAspect: aspect,
    dstAspect: dw / dh,
    targetAspect: target.w / target.h,
    mirror: S.mirror,
    mirrorAxis: vr.x + vr.w,
    space: S.lastSpace ? S.lastSpace.space : 'pixel',
    maxAbs: S.lastSpace ? S.lastSpace.maxAbs : 0,
    bboxSpace: S.lastBboxSpace || 'none'
  };
}

/**
 * 包围盒坐标系判断：绝对值都 ≤1.5 视为归一化，否则视为像素。
 * 包围盒与关键点可能不同源，必须分开判断后再画。
 * @param {Object|null} bbox
 * @returns {'pixel'|'normalized'|'none'}
 */
function bboxSpaceOf(bbox) {
  if (!bbox) return 'none';
  var m = Math.max(
    Math.abs(bbox.x || 0),
    Math.abs(bbox.y || 0),
    Math.abs(bbox.width || 0),
    Math.abs(bbox.height || 0)
  );
  return m <= 1.5 ? 'normalized' : 'pixel';
}

/**
 * 坐标样例：取几个有代表性的下标，屏幕上直接可见。
 */
function samplePoints(points) {
  if (!points || points.length === 0) return '（无点）';
  var idx = [0, 1, 2, 4, 8, 20];
  var parts = [];
  for (var i = 0; i < idx.length; i++) {
    var k = idx[i];
    if (k >= points.length) continue;
    var p = points[k];
    parts.push('#' + k + '(' + Math.round(p.x) + ',' + Math.round(p.y) + ')');
  }
  return parts.join(' ');
}

/**
 * 抓一帧：把当前帧的完整字段与全部关键点写进日志（屏幕上可翻，也能一起复制走）。
 */
function dumpFrame() {
  var res = S.lastDetect;
  if (!res) {
    log.push('[dump] 还没有检测结果');
    return;
  }
  log.push('[dump] === 开始 ===');
  log.push('[dump] rawType=' + res.rawType + ' hands=' + res.hands.length + ' cost=' + res.cost.toFixed(1) + 'ms');
  for (var i = 0; i < res.hands.length; i++) {
    var h = res.hands[i];
    log.push(
      '[dump] hand' + i + ' keys=[' + h.keys.join(',') + '] points=' + h.points.length +
      ' pointsField=' + h.pointsField + ' bboxField=' + h.bboxField +
      ' bbox=' + (h.bbox ? JSON.stringify(h.bbox) : 'null') +
      ' actionsRaw=' + JSON.stringify(h.actionsRaw) + ' type=' + h.actionsType +
      ' seq=' + (h.seqAction === undefined ? 'undefined' : h.seqAction)
    );
    var line = '';
    for (var k = 0; k < h.points.length; k++) {
      line += '#' + k + '(' + Math.round(h.points[k].x) + ',' + Math.round(h.points[k].y) + ') ';
      if ((k + 1) % 6 === 0) {
        log.push('[dump] ' + line);
        line = '';
      }
    }
    if (line) log.push('[dump] ' + line);
  }
  log.push('[dump] === 结束 ===');
}

/** 时间戳（用于 actions 历史与快照，方便和录屏对照） */
function stamp() {
  var d = new Date();
  function p(n, w) {
    var s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }
  return p(d.getHours(), 2) + ':' + p(d.getMinutes(), 2) + ':' + p(d.getSeconds(), 2) + '.' + p(d.getMilliseconds(), 3);
}

/**
 * 盯 actions：一旦原始值变化就落一行历史（带时间戳），并在首次出现非 unknown 时自动抓快照。
 * @param {Object} res detect 结果
 */
function watchAction(res) {
  var hand = res.hands.length ? res.hands[0] : null;
  var rawStr = hand ? JSON.stringify(hand.actionsRaw) : '(无手)';
  if (rawStr === S.lastActionStr) return;

  var entry = {
    at: stamp(),
    text: rawStr,
    points: hand ? hand.points.length : 0,
    seq: hand && hand.seqAction !== undefined ? hand.seqAction : '-'
  };
  S.actionHistory.push(entry);
  if (S.actionHistory.length > 40) S.actionHistory.shift();
  log.push('[action] ' + (S.lastActionStr || '空') + ' → ' + rawStr + ' (点' + entry.points + ', seq=' + entry.seq + ')');
  S.lastActionStr = rawStr;

  if (!S.snapshotTaken && hand && hand.points.length >= 22 && rawStr.indexOf('unknown') === -1) {
    takeSnapshot('auto:首次非unknown');
  }
}

/**
 * 22 点完整快照：把下标 → 坐标逐条写进日志，同时留在 S.snapshot 里供复制报告使用。
 * @param {string} tag 来源标记
 */
function takeSnapshot(tag) {
  var res = S.lastDetect;
  if (!res || !res.hands.length) {
    log.push('[snap] 当前没有手，无法快照');
    return;
  }
  var hands = [];
  var i;
  var k;
  for (i = 0; i < res.hands.length; i++) {
    var h = res.hands[i];
    var arr = [];
    for (k = 0; k < h.points.length; k++) {
      arr.push({
        i: k,
        x: Math.round(h.points[k].x * 10) / 10,
        y: Math.round(h.points[k].y * 10) / 10
      });
    }
    hands.push({
      n: h.points.length,
      pointsField: h.pointsField,
      keys: h.keys.slice(),
      bbox: h.bbox,
      actionsRaw: h.actionsRaw,
      seqAction: h.seqAction === undefined ? null : h.seqAction,
      points: arr
    });
  }
  S.snapshot = {
    at: stamp(),
    tag: tag || 'manual',
    space: S.lastSpace ? S.lastSpace.space : '?',
    maxAbs: S.lastSpace ? S.lastSpace.maxAbs : 0,
    hands: hands
  };
  S.snapshotTaken = true;

  log.push('[snap] === 快照 ' + S.snapshot.at + ' (' + S.snapshot.tag + ') 坐标系=' + S.snapshot.space + ' ===');
  for (i = 0; i < hands.length; i++) {
    log.push('[snap] hand' + i + ' 点=' + hands[i].n + ' 字段=' + hands[i].keys.join(','));
    var line = '';
    for (k = 0; k < hands[i].points.length; k++) {
      var p = hands[i].points[k];
      line += '#' + p.i + '(' + p.x + ',' + p.y + ') ';
      if ((k + 1) % 5 === 0) {
        log.push('[snap] h' + i + ' ' + line);
        line = '';
      }
    }
    if (line) log.push('[snap] h' + i + ' ' + line);
  }
  log.push('[snap] === 快照结束（可点复制日志带回）===');
}

/**
 * 时钟自校准：跑一段已知量级的空转，用两个时钟分别计时。
 * 如果 perf 读出 0 而 date 读出正数，就说明 performance.now 被冻结/粒度太粗，
 * 「耗时 0.0ms」是计时问题而不是检测没执行。
 */
function calibrate() {
  var p0 = now();
  var d0 = Date.now();
  var acc = 0;
  for (var i = 0; i < 1000000; i++) acc = (acc + (i % 7)) | 0;
  S.calibPerf = now() - p0;
  S.calibDate = Date.now() - d0;
  S.calibAcc = acc;

  if (S.calibPerf < 0.05 && S.calibDate >= 1 && !S.clockWarned) {
    S.clockWarned = true;
    log.push('[clock] perf 读不出空转耗时(0.00ms) 而 date=' + S.calibDate + 'ms → detect 耗时读数不可信，请以 date 为准');
  }
}

/**
 * 组装可复制的报告文本。
 */
function report() {
  var info = env.systemInfo();
  var g = env.globals();
  var ttList = env.ttApis();
  var f = cam.flags();
  var out = [];
  var i;

  out.push('=== 抖音小游戏手势探针 · 报告 ===');
  out.push('[env] ' + env.summaryLine(info));
  out.push('[env.brand] ' + (info.brand || '?') + ' / ' + (info.deviceType || '?') + ' / ' + (info.deviceOrientation || '?'));
  out.push('[globals] ' + joinPairs(g));
  out.push('[tt] ' + joinPairs(ttList));
  out.push(
    '[camera] state=' + cam.state() + ' beautify=' + f.beautify + ' gesture=' + f.gesture +
    ' error=' + (cam.error() || 'none')
  );
  if (cam.video()) {
    var v = cam.video();
    out.push('[video] videoWidth=' + v.videoWidth + ' videoHeight=' + v.videoHeight + ' width=' + v.width + ' height=' + v.height);
  }
  out.push('[perf] fps=' + S.fps + ' detectInterval=' + Math.round(S.detectIntervalEma) + 'ms detectCost=' + det.costEma().toFixed(1) + 'ms cadence=' + (S.detectEveryFrame ? 'everyFrame' : 'every4Frames'));
  out.push('[space] ' + (S.lastSpace ? S.lastSpace.space + ' maxAbs=' + S.lastSpace.maxAbs.toFixed(1) : 'unknown'));
  out.push('[view] ' + (S.lastStrategy || 'n/a') + ' | ' + (S.lastGeo || 'n/a'));
  out.push('[bbox] space=' + (S.lastBboxSpace || 'none'));
  out.push(
    '[detect] calls=' + det.calls() + ' rate=' + S.detectRate + '/s updateRate=' + S.updateRate +
    '/s changeInterval=' + (S.changeIntervalEma ? Math.round(S.changeIntervalEma) : 'n/a') +
    'ms interval=' + Math.round(S.detectIntervalEma) + 'ms costPerf=' + det.costEma().toFixed(2) +
    'ms costDate=' + det.costDateEma().toFixed(2) + 'ms nonEmptyFrames=' + det.nonEmptyFrames() +
    ' verdict=' + detectVerdict().text
  );
  out.push(
    '[clock] busyLoop1e6 perf=' + (S.calibPerf < 0 ? 'n/a' : S.calibPerf.toFixed(3) + 'ms') +
    ' date=' + (S.calibDate < 0 ? 'n/a' : S.calibDate + 'ms')
  );
  out.push(
    '[cache] sameRef=' + det.sameRefCount() + ' changed=' + det.changedFrames() + '/' +
    det.nonEmptyFrames() + ' deltaMax=' + det.deltaMax().toFixed(2)
  );

  out.push('[actions] history=' + S.actionHistory.length);
  for (i = 0; i < S.actionHistory.length; i++) {
    var ah = S.actionHistory[i];
    out.push('  ' + ah.at + ' ' + ah.text + ' points=' + ah.points + ' seq=' + ah.seq);
  }

  if (S.snapshot) {
    out.push(
      '[snapshot] at=' + S.snapshot.at + ' by=' + S.snapshot.tag +
      ' space=' + S.snapshot.space + ' maxAbs=' + S.snapshot.maxAbs
    );
    for (i = 0; i < S.snapshot.hands.length; i++) {
      var sh = S.snapshot.hands[i];
      out.push(
        '  hand' + i + ' n=' + sh.n + ' field=' + sh.pointsField +
        ' actions=' + JSON.stringify(sh.actionsRaw) +
        ' bbox=' + JSON.stringify(sh.bbox)
      );
      var sline = '';
      for (var si = 0; si < sh.points.length; si++) {
        sline += '#' + sh.points[si].i + '(' + sh.points[si].x + ',' + sh.points[si].y + ') ';
        if ((si + 1) % 6 === 0) {
          out.push('    ' + sline);
          sline = '';
        }
      }
      if (sline) out.push('    ' + sline);
    }
  } else {
    out.push('[snapshot] none（点「抓快照」或等首次非 unknown 手势）');
  }
  out.push('[stats]');
  var sl = stats.lines();
  for (i = 0; i < sl.length; i++) out.push('  ' + sl[i]);

  var res = S.lastDetect;
  out.push('[frame] ' + (res ? 'rawType=' + res.rawType + ' hands=' + res.hands.length : 'none'));
  if (res) {
    for (i = 0; i < res.hands.length; i++) {
      var h = res.hands[i];
      out.push(
        '  hand' + i + ' keys=[' + h.keys.join(',') + '] points=' + h.points.length +
        ' pointsField=' + h.pointsField + ' bboxField=' + h.bboxField +
        ' bbox=' + (h.bbox ? JSON.stringify(h.bbox) : 'null') +
        ' actions=' + JSON.stringify(h.actionsRaw) + ' actionsType=' + h.actionsType +
        ' seqAction=' + (h.seqAction === undefined ? 'undefined' : h.seqAction)
      );
      var line = '';
      for (var k = 0; k < h.points.length; k++) {
        line += '#' + k + '(' + Math.round(h.points[k].x) + ',' + Math.round(h.points[k].y) + ') ';
        if ((k + 1) % 6 === 0) {
          out.push('    ' + line);
          line = '';
        }
      }
      if (line) out.push('    ' + line);
    }
  }

  out.push('[log]');
  var logs = log.all();
  for (i = 0; i < logs.length; i++) out.push('  ' + logs[i]);

  var text = out.join('\n');
  if (text.length > 60000) text = text.slice(0, 60000) + '\n…[超长已截断]';
  return text;
}

function joinPairs(list) {
  var parts = [];
  for (var i = 0; i < list.length; i++) parts.push(list[i].name + '=' + list[i].value);
  return parts.join(' ');
}

function copyReport() {
  var text = report();
  if (typeof tt === 'undefined' || !tt || typeof tt.setClipboardData !== 'function') {
    log.push('[error] tt.setClipboardData 不存在，无法复制；请直接截图本页');
    return;
  }
  try {
    var p = tt.setClipboardData({ data: text });
    if (p && typeof p.then === 'function') {
      p.then(
        function () {
          log.push('[ui] 已复制 ' + text.length + ' 字符，请粘贴回传');
        },
        function (err) {
          log.push('[error] 复制失败: ' + (err && err.message ? err.message : JSON.stringify(err)));
        }
      );
    } else {
      log.push('[ui] 已调用 setClipboardData（' + text.length + ' 字符），请粘贴确认');
    }
  } catch (e) {
    log.push('[error] setClipboardData 抛错: ' + (e && e.message ? e.message : e));
  }
}

function drawFatal() {
  if (!ctx) return;
  ctx.fillStyle = '#1a0f14';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.fillStyle = '#ff6b81';
  ctx.font = '16px sans-serif';
  ctx.textBaseline = 'top';
  var y = 20;
  var lines = String(S.fatal).split('\n');
  for (var i = 0; i < lines.length && i < 20; i++) {
    ctx.fillText(lines[i], 16, y);
    y += 22;
  }
}

module.exports = { boot: boot, fitRect: fitRect };
