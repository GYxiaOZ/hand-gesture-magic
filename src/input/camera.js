import { CONFIG } from '../config.js';

/**
 * 摄像头模块：只负责拿到一个「可播放、已就绪」的 <video>。
 * 权限被拒 / 无设备 / 非安全上下文 一律通过 error.code 抛出，由 main.js 降级到键盘模式。
 */

/**
 * @typedef {Object} CameraHandle
 * @property {HTMLVideoElement} video 已挂上流的视频元素
 * @property {boolean} ready 是否可播放
 * @property {string|null} error 人类可读的失败原因
 * @property {() => Promise<void>} start 请求权限并播放
 * @property {() => void} stop 关闭所有轨道
 */

/**
 * 创建摄像头句柄。
 * @returns {CameraHandle}
 */
export function createCamera() {
  const video = document.createElement('video');
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');

  const handle = {
    video,
    ready: false,
    error: null,
    mode: 'idle', // 'idle' | 'starting' | 'on' | 'off'
    async start() {
      if (handle.mode === 'on') return;
      handle.mode = 'starting';
      handle.error = null;

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        handle.mode = 'off';
        handle.error = '当前页面不是安全上下文（请用 localhost 或 HTTPS 打开）';
        throw Object.assign(new Error(handle.error), { code: 'insecure' });
      }

      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            width: { ideal: CONFIG.camera.width },
            height: { ideal: CONFIG.camera.height },
            facingMode: CONFIG.camera.facing
          }
        });
      } catch (err) {
        handle.mode = 'off';
        handle.error = describeError(err);
        throw err;
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch (err) {
        // 自动播放被拦（部分移动端）：留流不抛，等用户下一次交互
        handle.error = '视频自动播放被浏览器拦截';
      }
      await waitVideoReady(video);
      handle.ready = video.videoWidth > 0;
      handle.mode = handle.ready ? 'on' : 'off';
      if (!handle.ready) handle.error = '摄像头没有输出画面';
    },
    stop() {
      const stream = video.srcObject;
      if (stream && stream.getTracks) stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      handle.ready = false;
      handle.mode = 'off';
    }
  };

  return handle;
}

/**
 * 等待视频元数据就绪（videoWidth 可用）。
 * @param {HTMLVideoElement} video
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
function waitVideoReady(video, timeoutMs = 4000) {
  if (video.videoWidth > 0 || video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener('loadedmetadata', done);
      video.removeEventListener('canplay', done);
      resolve();
    };
    video.addEventListener('loadedmetadata', done);
    video.addEventListener('canplay', done);
    setTimeout(done, timeoutMs);
  });
}

/**
 * 把 getUserMedia 的异常翻译成中文提示。
 * @param {any} err 原始异常
 * @returns {string}
 */
function describeError(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '摄像头权限被拒绝，已切换为键盘模式（1 / 2 / 3）';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '没有检测到摄像头，已切换为键盘模式（1 / 2 / 3）';
    case 'NotReadableError':
      return '摄像头被其他程序占用，已切换为键盘模式（1 / 2 / 3）';
    default:
      return `摄像头不可用：${(err && err.message) || '未知错误'}，已切换为键盘模式`;
  }
}
