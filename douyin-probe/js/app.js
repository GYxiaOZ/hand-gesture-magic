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
  mode: 'cover', // cover | contain
  rotate: 0, // 0 | 90
  rotateManual: false,
  lastRotate: 0,
  lastStrategy: '',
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

    if (res.error) {
      log.push('[error] detect: ' + res.error);
    } else {
      var space = bestSpace(res);
      stats.observe(res, space);
      S.lastDetect = res;
      S.lastSpace = space;
      det.setCostEma(res.cost);
      if (res.hands.length > 0 && stats.raw().framesWithHands === 1) {
        log.push('[first] 首次检测到手，已抓取完整字段，见下方 dump');
        dumpFrame();
      }
    }
  }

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
        ' panel=' + Math.round(layout.video.w) + 'x' + Math.round(layout.video.h) +
        ' dst=' + Math.round(videoInfo.drawW) + 'x' + Math.round(videoInfo.drawH) +
        ' frameAspect=' + videoInfo.frameAspect.toFixed(3) +
        ' dstAspect=' + videoInfo.dstAspect.toFixed(3)
      : '';
    log.push('[view] 绘制策略=' + strategyStr);
    if (videoInfo.ready) {
      log.push('[view] ' + S.lastGeo);
    }
  }

  infoLines.push({ text: '抖音小游戏手势探针 v1', color: 'accent', bold: true });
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
    infoLines.push({
      text:
        '画布 ' + cssW + '×' + cssH + ' · video ' + videoInfo.vw + '×' + videoInfo.vh +
        ' · 有效 ' + videoInfo.ew + '×' + videoInfo.eh,
      color: 'text'
    });
    infoLines.push({
      text:
        '策略 ' + videoInfo.mode + ' · rot=' + videoInfo.rotate + '(' + videoInfo.rotateWhy + ')' +
        ' · 比例 ' + videoInfo.frameAspect.toFixed(3) + '/' + videoInfo.dstAspect.toFixed(3),
      color: Math.abs(videoInfo.frameAspect - videoInfo.dstAspect) < 0.01 ? 'ok' : 'err'
    });
    infoLines.push({
      text:
        'src(0,0,' + videoInfo.vw + ',' + videoInfo.vh + ') → dst(' +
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
      ' · 间隔 ' + Math.round(S.detectIntervalEma) + 'ms · 耗时 ' + det.costEma().toFixed(1) + 'ms',
    color: 'text'
  });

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

  var buttons = [
    { id: 'copy', label: '复制日志' },
    { id: 'dump', label: '抓一帧' },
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
    video: videoInfo,
    hands: res && !res.error ? res.hands : [],
    buttons: buttons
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

  var r = layout.video;
  var framePortrait = vh > vw;
  var panelPortrait = r.h > r.w;

  // 方向判断：只看实际数值。帧方向与面板方向不一致时，默认旋转 90° 把长边对上长边；
  // 用户一旦点过「旋转」按钮就改为手动，不再自动覆盖。
  var autoRotate = framePortrait !== panelPortrait;
  var rotate = S.rotateManual ? S.rotate : autoRotate ? 90 : 0;
  var rotateWhy = S.rotateManual ? '手动' : autoRotate ? '自动:帧/面板方向不符' : '自动:方向一致';

  var ew = rotate === 90 ? vh : vw;
  var eh = rotate === 90 ? vw : vh;

  var scale = S.mode === 'contain' ? Math.min(r.w / ew, r.h / eh) : Math.max(r.w / ew, r.h / eh);
  var dw = ew * scale;
  var dh = eh * scale;
  var cx = r.x + r.w / 2;
  var cy = r.y + r.h / 2;
  var dx = cx - dw / 2;
  var dy = cy - dh / 2;

  // drawImage 实际收到的矩形：旋转 90° 时是在「旋转后的局部坐标系」里给的，宽高互换
  var drawX = rotate === 90 ? -dh / 2 : dx;
  var drawY = rotate === 90 ? -dw / 2 : dy;
  var drawW = rotate === 90 ? dh : dw;
  var drawH = rotate === 90 ? dw : dh;

  return {
    ready: true,
    source: v,
    vw: vw,
    vh: vh,
    ew: ew,
    eh: eh,
    mode: S.mode,
    rotate: rotate,
    rotateWhy: rotateWhy,
    cx: cx,
    cy: cy,
    dx: dx,
    dy: dy,
    dw: dw,
    dh: dh,
    drawX: drawX,
    drawY: drawY,
    drawW: drawW,
    drawH: drawH,
    // 旋转后的屏幕包络（画边框用）
    frameX: rotate === 90 ? cx - dw / 2 : dx,
    frameY: rotate === 90 ? cy - dh / 2 : dy,
    frameW: dw,
    frameH: dh,
    frameAspect: ew / eh,
    dstAspect: dw / dh,
    mirror: S.mirror,
    mirrorAxis: r.x + r.w,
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

module.exports = { boot: boot };
