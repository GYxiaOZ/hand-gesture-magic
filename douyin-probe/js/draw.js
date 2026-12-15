/**
 * 全部绘制都在这一个文件里。
 *
 * 刻意避开小游戏 2D 上下文「明确不支持」的能力：
 *  - 不用 ctx.clip()（改用 drawImage 的源矩形裁剪实现 cover）
 *  - 不用 lineDashOffset / setLineDash 做流动虚线
 *  - 不用 ctx.filter 做模糊
 * 不支持的清单见官方 Canvas.getContext 文档。
 */

var COLORS = {
  bg: '#0a0e16',
  panel: '#111827',
  panelLine: '#1f2a3d',
  text: '#d7e2f4',
  dim: '#7d8aa0',
  accent: '#5fd0ff',
  ok: '#4ade80',
  warn: '#ffb454',
  err: '#ff6b81',
  bone: 'rgba(95,208,255,0.85)',
  joint: '#ffffff',
  bbox: 'rgba(255,180,84,0.9)'
};

/** 21 点骨架连线（MediaPipe 约定）。点数是 22 时，本表仍只描述 0~20。 */
var SEGMENTS21 = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

function font(ctx, size, bold) {
  ctx.font = (bold ? 'bold ' : '') + Math.round(size) + 'px sans-serif';
}

/**
 * 圆角矩形（不用 roundRect，避免版本差异）。
 */
function roundRect(ctx, x, y, w, h, r) {
  if (typeof ctx.arcTo !== 'function') {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    return;
  }
  var rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/**
 * 文本按宽度折行。
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxW
 * @returns {string[]}
 */
function wrap(ctx, text, maxW) {
  if (!text) return [''];
  var out = [];
  var line = '';
  for (var i = 0; i < text.length; i++) {
    var ch = text.charAt(i);
    var test = line + ch;
    if (ctx.measureText(test).width > maxW && line) {
      out.push(line);
      line = ch;
    } else {
      line = test;
    }
  }
  out.push(line);
  return out;
}

/**
 * 计算布局。app.js 用返回的 rect 做触摸命中。
 * @param {number} W 画布宽（CSS px）
 * @param {number} H 画布高（CSS px）
 * @param {number} [frameAspect] 画面有效宽高比（旋转后的 ew/eh）；不传按横屏画面处理
 * @returns {Object}
 */
function layout(W, H, frameAspect) {
  var pad = Math.max(6, Math.round(H * 0.018));
  var leftW = Math.round(W * 0.56);
  // 竖向画面（aspect<1）时按画面宽度收窄视频栏：高度铺满后两侧不再留大片黑边。
  // 横向画面沿用 56% 宽；下限 12% 防止极端窄帧把视频栏压成一条缝。
  if (frameAspect && frameAspect < 1) {
    var fitW = Math.round((H - pad * 2) * frameAspect) + pad * 2;
    leftW = Math.max(Math.round(W * 0.12), Math.min(leftW, fitW));
  }
  var base = Math.max(11, Math.min(15, Math.round(H * 0.030)));
  var lineH = Math.round(base * 1.34);
  return {
    pad: pad,
    base: base,
    lineH: lineH,
    video: { x: pad, y: pad, w: leftW - pad * 2, h: H - pad * 2 },
    panel: { x: leftW + pad, y: pad, w: W - leftW - pad * 2, h: H - pad * 2 }
  };
}

/**
 * 主绘制。
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} W
 * @param {number} H
 * @param {Object} V 视图模型（由 app.js 组装）
 * @returns {Array<Object>} 按钮矩形 + id，供触摸命中
 */
function draw(ctx, W, H, V) {
  // 布局必须与 app.js 的 buildVideoInfo() 用同一个宽高比算，否则触摸命中的面板区会错位
  var L = layout(W, H, V.video && V.video.ready ? V.video.frameAspect : 0);
  var btnH = Math.max(26, Math.round(L.lineH * 1.9));
  var btnGap = Math.round(L.pad * 0.8);
  var btnCols = 3;
  var btnRows = Math.max(1, Math.ceil(V.buttons.length / btnCols));
  var btnAreaH = btnRows * btnH + (btnRows - 1) * btnGap;
  var logBottom = L.panel.y + L.panel.h - btnAreaH - btnGap;

  // 背景
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'top';

  drawVideo(ctx, L, V);

  // 面板底
  ctx.fillStyle = COLORS.panel;
  roundRect(ctx, L.panel.x, L.panel.y, L.panel.w, L.panel.h, 6);
  ctx.fill();

  var x = L.panel.x + L.pad;
  var innerW = L.panel.w - L.pad * 2;
  var y = L.panel.y + L.pad;

  // ---- 大字横幅：actions 原始值（不用凑近读小字）----
  if (V.banner) {
    var banH = Math.round(L.base * 2.5);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    roundRect(ctx, x - 2, y, innerW + 4, banH, 4);
    ctx.fill();
    ctx.fillStyle = COLORS.panelLine;
    ctx.lineWidth = 1;
    ctx.stroke();

    var bColor = COLORS.text;
    if (V.banner.color === 'err') bColor = COLORS.err;
    else if (V.banner.color === 'warn') bColor = COLORS.warn;
    else if (V.banner.color === 'ok') bColor = COLORS.ok;
    else if (V.banner.color === 'dim') bColor = COLORS.dim;

    var bigFs = Math.round(L.base * 1.75);
    font(ctx, bigFs, true);
    var bText = String(V.banner.text);
    var bW = ctx.measureText(bText).width;
    if (bW > innerW - 8) {
      bigFs = Math.max(9, Math.floor((bigFs * (innerW - 8)) / bW));
      font(ctx, bigFs, true);
    }
    ctx.fillStyle = bColor;
    ctx.fillText(bText, x + 2, y + Math.round((banH - bigFs) / 2));
    y += banH + Math.round(L.pad * 0.6);
  }

  // ---- 信息区 ----
  font(ctx, L.base, false);
  for (var i = 0; i < V.infoLines.length; i++) {
    var item = V.infoLines[i];
    var color = COLORS.text;
    if (item.color === 'err') color = COLORS.err;
    else if (item.color === 'warn') color = COLORS.warn;
    else if (item.color === 'dim') color = COLORS.dim;
    else if (item.color === 'ok') color = COLORS.ok;
    else if (item.color === 'accent') color = COLORS.accent;

    font(ctx, L.base, !!item.bold);
    ctx.fillStyle = color;
    var parts = wrap(ctx, item.text, innerW);
    for (var p = 0; p < parts.length; p++) {
      if (y + L.lineH > logBottom) break;
      ctx.fillText(parts[p], x, y);
      y += L.lineH;
    }
    if (y + L.lineH > logBottom) break;
  }

  // ---- 日志区 ----
  var logTop = y + Math.round(L.lineH * 0.4);
  drawLog(ctx, L, x, logTop, innerW, logBottom - logTop, V);

  // ---- 按钮区 ----
  var buttons = [];
  var btnW = Math.floor((innerW - btnGap * (btnCols - 1)) / btnCols);
  var by = L.panel.y + L.panel.h - btnAreaH;
  for (var b = 0; b < V.buttons.length; b++) {
    var row = Math.floor(b / btnCols);
    var col = b % btnCols;
    var rect = {
      x: x + col * (btnW + btnGap),
      y: by + row * (btnH + btnGap),
      w: btnW,
      h: btnH
    };
    drawButton(ctx, L, rect, V.buttons[b]);
    buttons.push({ id: V.buttons[b].id, rect: rect });
  }

  return buttons;
}

/**
 * 画相机画面（cover 裁剪，不依赖 clip）。
 */
function drawVideo(ctx, L, V) {
  var r = L.video;
  ctx.fillStyle = '#000';
  ctx.fillRect(r.x, r.y, r.w, r.h);

  var info = V.video;
  if (!info || !info.ready) {
    font(ctx, L.base, false);
    ctx.fillStyle = COLORS.dim;
    ctx.fillText(info && info.note ? info.note : '等待相机…', r.x + 8, r.y + 8);
    return;
  }

  // 只用 5 参数 drawImage：源=整帧，目标矩形由 app.js 按真实宽高比算好，
  // 因此不存在"9 参数不支持就退回拉伸"的失真路径。
  ctx.save();
  if (info.mirror) {
    ctx.translate(info.mirrorAxis, 0);
    ctx.scale(-1, 1);
  }
  try {
    if (info.rotate === 90) {
      ctx.translate(info.cx, info.cy);
      ctx.rotate(Math.PI / 2);
    }
    ctx.drawImage(info.source, info.drawX, info.drawY, info.drawW, info.drawH);
  } catch (e) {
    ctx.restore();
    font(ctx, L.base, false);
    ctx.fillStyle = COLORS.err;
    ctx.fillText('drawImage 失败: ' + (e && e.message ? e.message : e), r.x + 8, r.y + 8);
    return;
  }
  // 画面真实包络（cover 会溢出，用框标出边界，便于判断画面被裁掉多少）
  ctx.strokeStyle = 'rgba(95,208,255,0.5)';
  ctx.lineWidth = 1;
  ctx.strokeRect(info.frameX, info.frameY, info.frameW, info.frameH);
  ctx.restore();

  // 骨架与画面共用 info 里的同一套变换（draw.js 内唯一的坐标映射实现）
  for (var h = 0; h < V.hands.length; h++) {
    drawHand(ctx, L, info, V.hands[h]);
  }

  // 左上角标签：竖向帧下视频栏只有 177px 宽，写成 3 行短句，避免被右侧面板盖掉半截
  font(ctx, L.base, false);
  var tagLines = [
    'video ' + info.vw + '×' + info.vh,
    info.mode + ' · rot' + info.rotate,
    info.space + ' · maxAbs=' + info.maxAbs.toFixed(1)
  ];
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  roundRect(ctx, r.x + 6, r.y + 6, r.w - 12, tagLines.length * L.lineH + 8, 4);
  ctx.fill();
  ctx.fillStyle = COLORS.accent;
  for (var t = 0; t < tagLines.length; t++) {
    ctx.fillText(tagLines[t], r.x + 12, r.y + 10 + t * L.lineH);
  }
}

/**
 * 画单手关键点 + 下标 + 包围盒。坐标一律经 mapPoint()，与画面同源。
 */
function drawHand(ctx, L, info, hand) {
  var pts = hand.points;
  var i;

  // 包围盒：按自己的坐标系判断结果换算，不和关键点混用
  if (hand.bbox) {
    var bs = info.bboxSpace || 'pixel';
    var b = mapPoint(info, hand.bbox.x, hand.bbox.y, bs);
    var b2 = mapPoint(info, hand.bbox.x + hand.bbox.width, hand.bbox.y + hand.bbox.height, bs);
    ctx.strokeStyle = COLORS.bbox;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.min(b.x, b2.x), Math.min(b.y, b2.y), Math.abs(b2.x - b.x), Math.abs(b2.y - b.y));
  }

  // 骨架线（只在点数 >= 21 时按 MediaPipe 表连；否则只画点，避免画出误导性的线）
  if (pts.length >= 21) {
    ctx.strokeStyle = COLORS.bone;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (i = 0; i < SEGMENTS21.length; i++) {
      var a = mapPoint(info, pts[SEGMENTS21[i][0]].x, pts[SEGMENTS21[i][0]].y);
      var c = mapPoint(info, pts[SEGMENTS21[i][1]].x, pts[SEGMENTS21[i][1]].y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
    }
    ctx.stroke();
  }

  // 点 + 下标（下标是判断"22 点顺序"的唯一依据，字号不能再小）
  var labelFont = Math.max(10, Math.round(L.base * 0.95));
  font(ctx, labelFont, false);
  for (i = 0; i < pts.length; i++) {
    var p = mapPoint(info, pts[i].x, pts[i].y);
    ctx.fillStyle = COLORS.joint;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    ctx.fill();

    var label = String(i);
    var lw = ctx.measureText(label).width;
    // 深色底衬 + 高对比字，保证在任何画面背景下都能读
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fillRect(p.x + 3, p.y - labelFont - 2, lw + 4, labelFont + 3);
    // 下标 >=21 的点用洋红标出（文档只说 21 个，多出来的正是要确认的那个）
    ctx.fillStyle = i >= 21 ? '#ff4fd8' : '#8ee6ff';
    ctx.fillText(label, p.x + 5, p.y - labelFont - 1);
  }
}

/**
 * 视频坐标 → 画布坐标。画面绘制与关键点叠加共用这一份映射。
 *
 * 关键在于顺序：drawImage 是把「源」画进一个局部矩形，之后才由 ctx.rotate 整体旋转。
 * 所以先做和 drawImage 完全相同的线性映射（源 → 局部矩形），再套同一个旋转矩阵：
 *   ctx.rotate(π/2) 的矩阵等价于 (u,v) → (-v, u)（u 是局部 x，v 是局部 y）
 * 这样画面怎么转，点就怎么转，不存在两套坐标。
 *
 * @param {Object} info buildVideoInfo() 的返回值
 * @param {number} px
 * @param {number} py
 * @param {'pixel'|'normalized'} [space] 覆盖坐标系判断（包围盒用）
 * @returns {{x: number, y: number}}
 */
function mapPoint(info, px, py, space) {
  var sp = space || info.space;
  var vx = sp === 'normalized' ? px * info.vw : px;
  var vy = sp === 'normalized' ? py * info.vh : py;

  // 第一步：与 drawImage 完全一致的源 → 局部矩形映射
  var u = info.drawX + (vx / info.vw) * info.drawW;
  var v = info.drawY + (vy / info.vh) * info.drawH;

  // 第二步：与 ctx.rotate(Math.PI/2) 一致的旋转（仅在旋转模式下）
  var x;
  var y;
  if (info.rotate === 90) {
    x = info.cx - v;
    y = info.cy + u;
  } else {
    x = u;
    y = v;
  }

  if (info.mirror) x = info.mirrorAxis - x;
  return { x: x, y: y };
}

function drawLog(ctx, L, x, y, w, h, V) {
  if (h <= L.lineH) return;

  ctx.strokeStyle = COLORS.panelLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.stroke();

  var top = y + Math.round(L.pad * 0.6);
  var maxLines = Math.max(1, Math.floor((y + h - top) / L.lineH));
  var lines = V.logLines;
  var end = Math.max(0, lines.length - V.logScroll);
  var start = Math.max(0, end - maxLines);

  font(ctx, Math.max(9, L.base * 0.82), false);
  var ty = top;
  for (var i = start; i < end; i++) {
    var text = lines[i];
    ctx.fillStyle = text.indexOf('[error]') === 0 ? COLORS.err : COLORS.dim;
    ctx.fillText(text.length > 120 ? text.slice(0, 120) + '…' : text, x, ty);
    ty += L.lineH;
  }

  // 滚动提示
  if (V.logScroll > 0) {
    ctx.fillStyle = COLORS.warn;
    ctx.fillText('↑ 已上翻 ' + V.logScroll + ' 行（点 [日志↓] 回到底部）', x, y + h - L.lineH);
  }
}

function drawButton(ctx, L, rect, btn) {
  var bg = btn.active ? '#1d4ed8' : '#1b2434';
  if (btn.danger) bg = '#4a1f2a';
  ctx.fillStyle = bg;
  roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 5);
  ctx.fill();
  ctx.strokeStyle = btn.active ? COLORS.accent : COLORS.panelLine;
  ctx.lineWidth = 1;
  ctx.stroke();

  font(ctx, L.base, false);
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = 'center';
  var tw = ctx.measureText(btn.label).width;
  var tx = rect.x + rect.w / 2;
  if (tw > rect.w - 8) {
    // 太长就缩字号，不要溢出按钮
    font(ctx, Math.max(9, L.base * (rect.w - 8) / tw), false);
  }
  ctx.fillText(btn.label, tx, rect.y + (rect.h - L.base) / 2);
  ctx.textAlign = 'left';
}

module.exports = {
  draw: draw,
  layout: layout,
  mapPoint: mapPoint,
  COLORS: COLORS,
  SEGMENTS21: SEGMENTS21
};
