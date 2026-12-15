/**
 * 相机封装：对应浏览器版的 src/input/camera.js，但接口完全不同。
 *
 * 官方签名：Camera.start(face, beautify, option) -> Promise<video>
 *   option.gesture = true 时才开启「手势识别能力」（Camera.start 文档 1.40.0）
 *
 * 这里刻意把 beautify 和 gesture 都做成可切换，因为文档存在两个疑点：
 *  1) 开手势是否必须同时开美颜（官方示例传了 beautify=true，但没解释原因）；
 *  2) 不传 {gesture:true} 时 tt.createHandDetector().detect() 是否还能用。
 * 真机上各跑一遍就能把这两条钉死。
 */

var LOG_TAG = '[camera]';

/**
 * @param {Object} log createLog() 的实例
 * @returns {Object} 相机句柄
 */
function createCamera(log) {
  var camera = null;
  var video = null;
  var state = 'idle'; // idle | starting | on | off
  var error = '';
  var beautify = false;
  var gesture = true;

  function pushState() {
    log.push(
      LOG_TAG +
        ' state=' +
        state +
        ' beautify=' +
        beautify +
        ' gesture=' +
        gesture +
        (error ? ' error=' + error : '')
    );
  }

  function destroy() {
    if (camera && typeof camera.destroy === 'function') {
      try {
        camera.destroy();
      } catch (e) {
        log.push(LOG_TAG + ' destroy 抛错: ' + (e && e.message ? e.message : e));
      }
    }
    camera = null;
    video = null;
    state = 'off';
  }

  /**
   * 启动相机（会调起系统相机授权弹窗）。
   * @returns {Promise<Object|null>} 成功时 resolve video 对象
   */
  function start() {
    if (typeof tt === 'undefined' || !tt || typeof tt.createCamera !== 'function') {
      state = 'off';
      error = 'tt.createCamera 不存在（基础库过低或非小游戏环境）';
      log.push(LOG_TAG + ' ' + error);
      pushState();
      return Promise.resolve(null);
    }

    destroy();
    state = 'starting';
    error = '';
    pushState();

    try {
      camera = tt.createCamera();
    } catch (e) {
      state = 'off';
      error = 'tt.createCamera() 抛错: ' + (e && e.message ? e.message : e);
      log.push(LOG_TAG + ' ' + error);
      return Promise.resolve(null);
    }

    var p;
    try {
      // 第三个参数是「摄像头可选参数」，不传就取默认值
      p = camera.start('front', beautify, gesture ? { gesture: true } : undefined);
    } catch (e) {
      state = 'off';
      error = 'camera.start() 同步抛错: ' + (e && e.message ? e.message : e);
      log.push(LOG_TAG + ' ' + error);
      return Promise.resolve(null);
    }

    if (!p || typeof p.then !== 'function') {
      state = 'off';
      error = 'camera.start() 没有返回 Promise（与文档不一致）';
      log.push(LOG_TAG + ' ' + error);
      return Promise.resolve(null);
    }

    return p.then(
      function (v) {
        video = v;
        state = 'on';
        error = '';
        pushState();
        // 把 video 上能读到的尺寸/方法名打出来：不同版本字段名不一致的情况要留证据
        log.push(LOG_TAG + ' video typeof=' + typeof v + ' keys=' + Object.keys(v || {}).join(','));
        log.push(
          LOG_TAG +
            ' video.videoWidth=' +
            (v && v.videoWidth) +
            ' videoHeight=' +
            (v && v.videoHeight) +
            ' width=' +
            (v && v.width) +
            ' height=' +
            (v && v.height)
        );
        log.push(
          LOG_TAG +
            ' video.focus=' +
            typeof (v && v.focus) +
            ' paintTo=' +
            typeof (v && v.paintTo)
        );
        return v;
      },
      function (err) {
        state = 'off';
        error = 'camera.start 失败: ' + (err && err.message ? err.message : JSON.stringify(err));
        log.push(LOG_TAG + ' ' + error);
        pushState();
        return null;
      }
    );
  }

  /**
   * 重启相机（用于切换美颜 / gesture 开关，验证文档疑点）。
   * @param {Object} [next] { beautify?: boolean, gesture?: boolean }
   * @returns {Promise<Object|null>}
   */
  function restart(next) {
    if (next) {
      if (typeof next.beautify === 'boolean') beautify = next.beautify;
      if (typeof next.gesture === 'boolean') gesture = next.gesture;
    }
    log.push(LOG_TAG + ' 重启相机');
    return start();
  }

  return {
    start: start,
    restart: restart,
    destroy: destroy,
    video: function () {
      return video;
    },
    state: function () {
      return state;
    },
    error: function () {
      return error;
    },
    ready: function () {
      return state === 'on' && !!video;
    },
    flags: function () {
      return { beautify: beautify, gesture: gesture };
    }
  };
}

module.exports = { createCamera: createCamera };
