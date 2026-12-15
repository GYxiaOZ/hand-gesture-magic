/**
 * 手部检测封装 + 返回值归一化。
 *
 * 为什么要归一化：官方文档自身就不一致 ——
 *  - 正文写「22 个手部关键点」，代码示例却按 0~20 循环；
 *  - 示例代码读 handInfo[i].keyPoints，结果说明里写的是 HandInfo.key_points；
 *  - boundingBox 同理可能存在 bounding_box 变体；
 *  - actions 在示例里直接字符串拼接（暗示是 string），但也没写清是否可能是数组。
 * 所以这里把「实际读到什么」全部记录下来，屏幕与复制日志里都能看到，而不是替平台猜。
 */

var LOG_TAG = '[detector]';

/**
 * 取对象上的第一个存在的字段（兼容 snake_case / camelCase）。
 * @param {Object} obj
 * @param {string[]} names
 * @returns {{name: string, value: any}}
 */
function pickField(obj, names) {
  for (var i = 0; i < names.length; i++) {
    var n = names[i];
    if (obj && obj[n] !== undefined && obj[n] !== null) {
      return { name: n, value: obj[n] };
    }
  }
  return { name: 'none', value: null };
}

/**
 * actions 归一化成字符串数组。
 * @param {any} raw
 * @returns {string[]}
 */
function normalizeActions(raw) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') {
    return raw
      .split(/[,|\s]+/)
      .map(function (s) {
        return s.trim();
      })
      .filter(function (s) {
        return s.length > 0;
      });
  }
  if (typeof raw === 'object' && raw.length !== undefined) {
    var out = [];
    for (var i = 0; i < raw.length; i++) out.push(String(raw[i]));
    return out;
  }
  return [String(raw)];
}

/**
 * 归一化单只手。
 * @param {Object} hand 原始的 handInfo[i]
 * @param {number} i 下标
 * @returns {Object}
 */
function normalizeHand(hand, i) {
  var keys = [];
  try {
    keys = Object.keys(hand || {});
  } catch (e) {
    keys = [];
  }

  var pointsField = pickField(hand, ['keyPoints', 'key_points', 'keypoints']);
  var points = [];
  if (pointsField.value && pointsField.value.length !== undefined) {
    for (var k = 0; k < pointsField.value.length; k++) {
      var p = pointsField.value[k];
      points.push({ x: p && p.x, y: p && p.y });
    }
  }

  var bboxField = pickField(hand, ['boundingBox', 'bounding_box', 'box']);
  var bbox = null;
  if (bboxField.value) {
    var b = bboxField.value;
    bbox = { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  var actionsRaw = hand && hand.actions !== undefined ? hand.actions : null;
  var actionsType = Array.isArray(actionsRaw) ? 'array' : typeof actionsRaw;
  var seqRaw = hand && hand.seqAction !== undefined ? hand.seqAction : undefined;

  return {
    index: i,
    keys: keys,
    pointsField: pointsField.name,
    points: points,
    bboxField: bboxField.name,
    bbox: bbox,
    actionsRaw: actionsRaw,
    actionsType: actionsType,
    actions: normalizeActions(actionsRaw),
    seqAction: seqRaw
  };
}

/**
 * 判断关键点坐标系：归一化(0~1) 还是视频像素。
 * 依据：官方示例用 scalar = canvas.width / video.videoWidth 去乘关键点坐标，
 * 说明坐标应当是「视频像素」；但这仍是示例推断，所以这里用实测绝对值反推，
 * 并在屏幕上同时显示两种解释的结果。
 * @param {Array<{x:number,y:number}>} points
 * @returns {{space: string, maxAbs: number}}
 */
function detectSpace(points) {
  var maxAbs = 0;
  for (var i = 0; i < points.length; i++) {
    var p = points[i];
    if (p && typeof p.x === 'number') maxAbs = Math.max(maxAbs, Math.abs(p.x));
    if (p && typeof p.y === 'number') maxAbs = Math.max(maxAbs, Math.abs(p.y));
  }
  return { space: maxAbs <= 1.5 ? 'normalized' : 'pixel', maxAbs: maxAbs };
}

/**
 * @param {Object} log 日志
 * @param {() => number} clock 单调时钟（detect 是同步调用，耗时在内层测最准）
 * @returns {Object} 检测器句柄
 */
function createDetector(log, clock) {
  var detector = null;
  var ok = false;
  var error = '';
  var calls = 0;
  var costEma = 0;
  var lastErrorAt = 0;

  function init() {
    if (typeof tt === 'undefined' || !tt || typeof tt.createHandDetector !== 'function') {
      ok = false;
      error = 'tt.createHandDetector 不存在（需基础库 1.66.0+，且开发者工具不支持）';
      log.push(LOG_TAG + ' ' + error);
      return false;
    }
    try {
      detector = tt.createHandDetector();
      ok = true;
      error = '';
      log.push(LOG_TAG + ' createHandDetector 成功, typeof=' + typeof detector);
      if (detector) {
        log.push(LOG_TAG + ' detector keys=' + Object.keys(detector).join(','));
      }
    } catch (e) {
      ok = false;
      error = 'createHandDetector 抛错: ' + (e && e.message ? e.message : e);
      log.push(LOG_TAG + ' ' + error);
    }
    return ok;
  }

  /**
   * 检测一帧。
   * @param {Object} video
   * @returns {{hands: Object[], cost: number, error: string, rawType: string}}
   */
  function detect(video) {
    var result = { hands: [], cost: 0, error: '', rawType: '' };
    if (!ok || !detector) {
      result.error = 'detector 未初始化';
      return result;
    }
    if (!video) {
      result.error = 'video 为空';
      return result;
    }

    var t0 = clock();
    var raw;
    try {
      raw = detector.detect(video);
    } catch (e) {
      // 节流报错：同一条错误每秒只记一次，避免刷屏把日志顶爆
      var now = clock();
      if (now - lastErrorAt > 1000) {
        lastErrorAt = now;
        log.push(LOG_TAG + ' detect 抛错: ' + (e && e.message ? e.message : e));
      }
      result.error = e && e.message ? e.message : String(e);
      return result;
    }
    result.cost = clock() - t0;
    result.rawType = Array.isArray(raw) ? 'array' : typeof raw;

    calls++;
    result.hands = [];
    if (raw && raw.length !== undefined) {
      for (var i = 0; i < raw.length; i++) {
        result.hands.push(normalizeHand(raw[i], i));
      }
    }
    return result;
  }

  return {
    init: init,
    detect: detect,
    ok: function () {
      return ok;
    },
    error: function () {
      return error;
    },
    calls: function () {
      return calls;
    },
    setCostEma: function (v) {
      costEma = costEma === 0 ? v : costEma * 0.8 + v * 0.2;
    },
    costEma: function () {
      return costEma;
    }
  };
}

module.exports = {
  createDetector: createDetector,
  normalizeHand: normalizeHand,
  normalizeActions: normalizeActions,
  detectSpace: detectSpace
};
