/**
 * 采集「这不是浏览器」这件事的硬证据：
 *  - 系统/基础库版本（决定 tt.createHandDetector 1.66.0 是否可用）
 *  - 标准 WebAssembly / fetch / document 等是否存在（决定自托管 MediaPipe 是否彻底出局）
 *  - tt 上到底有哪些我们关心的接口
 *
 * 全部用 typeof 判断，避免在缺失标识符时抛 ReferenceError。
 */

function safe(fn, fallback) {
  try {
    return fn();
  } catch (e) {
    return fallback;
  }
}

/**
 * @returns {Object} 系统信息（失败时返回空对象，不阻断探针）
 */
function systemInfo() {
  return safe(function () {
    if (typeof tt.getSystemInfoSync === 'function') return tt.getSystemInfoSync() || {};
    return {};
  }, {});
}

/**
 * 浏览器/标准环境能力探测。key 即屏幕与日志里显示的字段名。
 * @returns {Array<{name: string, value: string}>}
 */
function globals() {
  var list = [
    ['WebAssembly', typeof WebAssembly],
    ['TTWebAssembly', typeof TTWebAssembly],
    ['fetch', typeof fetch],
    ['XMLHttpRequest', typeof XMLHttpRequest],
    ['document', typeof document],
    ['window', typeof window],
    ['GameGlobal', typeof GameGlobal],
    ['performance', typeof performance],
    ['URLSearchParams', typeof URLSearchParams],
    ['requestAnimationFrame', typeof requestAnimationFrame],
    ['Image', typeof Image],
    ['Worker', typeof Worker]
  ];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    out.push({ name: list[i][0], value: list[i][1] });
  }
  return out;
}

/**
 * tt 接口存在性探测。
 * @returns {Array<{name: string, value: string}>}
 */
function ttApis() {
  var names = [
    'createCamera',
    'createHandDetector',
    'createFaceDetector',
    'createCanvas',
    'createImage',
    'setKeepScreenOn',
    'setClipboardData',
    'getSystemInfoSync',
    'getSystemInfo',
    'onTouchStart',
    'onTouchMove',
    'onTouchEnd',
    'onShow',
    'onHide',
    'onError',
    'onUnhandledRejection'
  ];
  var out = [];
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var t = 'undefined';
    if (typeof tt !== 'undefined' && tt) t = typeof tt[name];
    out.push({ name: name, value: t });
  }
  return out;
}

/**
 * 一行摘要：机型 / 系统 / 基础库 / 平台。复制日志时放在最前面。
 * @param {Object} info tt.getSystemInfoSync() 的结果
 * @returns {string}
 */
function summaryLine(info) {
  var parts = [];
  parts.push('platform=' + (info.platform || '?'));
  parts.push('system=' + (info.system || '?'));
  parts.push('model=' + (info.model || '?'));
  parts.push('SDKVersion=' + (info.SDKVersion || '?'));
  parts.push('screen=' + (info.windowWidth || '?') + 'x' + (info.windowHeight || '?'));
  parts.push('pixelRatio=' + (info.pixelRatio || '?'));
  return parts.join(' | ');
}

module.exports = {
  safe: safe,
  systemInfo: systemInfo,
  globals: globals,
  ttApis: ttApis,
  summaryLine: summaryLine
};
