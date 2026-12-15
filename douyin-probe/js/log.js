/**
 * 滚动日志 + 计时工具。
 *
 * 真机上看不到 console，所以所有关键事件都必须落到屏幕上，并且能一键复制带回来。
 */

/** 单调时钟：优先 performance.now，缺失时退回 Date.now（小游戏上是否提供 performance 由 env.js 探测）。 */
function nowMs() {
  if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * 创建环形日志。
 * @param {number} limit 最多保留多少行
 * @returns {Object} 日志句柄
 */
function createLog(limit) {
  var lines = [];
  var max = limit || 200;

  /**
   * 追加一行。
   * @param {string} msg
   */
  function push(msg) {
    var stamp = (nowMs() / 1000).toFixed(3);
    lines.push('[' + stamp + '] ' + msg);
    while (lines.length > max) lines.shift();
  }

  return {
    push: push,
    /** @returns {string[]} 当前所有行（浅拷贝） */
    all: function () {
      return lines.slice();
    },
    /** @returns {string} 用换行拼起来的全文 */
    text: function () {
      return lines.join('\n');
    },
    clear: function () {
      lines = [];
    },
    count: function () {
      return lines.length;
    }
  };
}

/**
 * 安全 JSON：原生对象可能有循环引用或 getter，直接 stringify 会抛。
 * @param {any} value
 * @param {number} [maxLen] 超过则截断并标注
 * @returns {string}
 */
function safeStringify(value, maxLen) {
  var limit = maxLen || 4000;
  var seen = [];
  var out;
  try {
    out = JSON.stringify(value, function (key, val) {
      if (typeof val === 'function') return '[function]';
      if (val && typeof val === 'object') {
        if (seen.indexOf(val) !== -1) return '[circular]';
        seen.push(val);
      }
      return val;
    });
  } catch (e) {
    out = '[stringify 失败] ' + (e && e.message ? e.message : e);
  }
  if (typeof out !== 'string') out = String(out);
  if (out.length > limit) {
    return out.slice(0, limit) + ' …[截断，原长 ' + out.length + ']';
  }
  return out;
}

module.exports = {
  nowMs: nowMs,
  createLog: createLog,
  safeStringify: safeStringify
};
