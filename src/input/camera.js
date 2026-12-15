import { CONFIG } from '../config.js';

/**
 * 摄像头模块：只负责拿到一个「可播放、已就绪」的 <video>。
 * 权限被拒 / 无设备 / 非安全上下文 一律通过 error.code 抛出，由 main.js 降级到键盘模式。
 * 这里只产出「可执行的下一步」文案（GUIDE），"已切键盘模式"之类的结果由 main 追加。
 */

/** 失败原因 → 可执行的下一步（HUD 直接展示，不写抽象错误码） */
const GUIDE = {
  insecure: '当前不是安全上下文：请用 http://localhost 或 HTTPS 打开（file:// 无法授权摄像头）',
  denied: '摄像头权限被拒绝：点地址栏左侧的摄像头/站点图标 → 允许 → 刷新页面',
  notfound: '没有检测到摄像头：接上 USB 摄像头，或改用带摄像头的设备',
  busy: '摄像头被其他程序占用：关掉会议 / 录屏软件后刷新页面',
  novideo: '摄像头没有输出画面：换一个摄像头或刷新页面',
  blocked: '视频播放被浏览器拦截：点击画面任意位置后重试',
  unknown: '摄像头不可用'
};

/**
 * getUserMedia 异常 → GUIDE 键。
 * @param {any} err 原始异常
 * @returns {keyof typeof GUIDE}
 */
function codeOf(err) {
  switch (err && err.name) {
    case 'NotAllowedError': return 'denied';
    case 'SecurityError': return 'insecure';
    case 'NotFoundError':
    case 'OverconstrainedError': return 'notfound';
    case 'NotReadableError':
    case 'TrackStartError': return 'busy';
    default: return 'unknown';
  }
}

/**
 * @typedef {Object} CameraHandle
 * @property {HTMLVideoElement} video 已挂上流的视频元素
 * @property {boolean} ready 是否可播放
 * @property {string|null} error 人类可读的失败原因
 * @property {keyof typeof GUIDE|null} errorCode 失败分类（便于台架统计降级原因）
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
    errorCode: null,
    mode: 'idle', // 'idle' | 'starting' | 'on' | 'off'
    async start() {
      if (handle.mode === 'on') return;
      handle.mode = 'starting';
      handle.error = null;
      handle.errorCode = null;

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        handle.mode = 'off';
        handle.errorCode = 'insecure';
        handle.error = GUIDE.insecure;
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
        const code = codeOf(err);
        handle.mode = 'off';
        handle.errorCode = code;
        handle.error = code === 'unknown'
          ? `${GUIDE.unknown}：${(err && err.message) || '未知错误'}`
          : GUIDE[code];
        throw Object.assign(new Error(handle.error), { code, cause: err });
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch (err) {
        // 自动播放被拦（部分移动端）：留流不抛，等用户下一次交互
        handle.errorCode = 'blocked';
        handle.error = GUIDE.blocked;
      }
      await waitVideoReady(video);
      handle.ready = video.videoWidth > 0;
      handle.mode = handle.ready ? 'on' : 'off';
      if (handle.ready) {
        handle.error = null;
        handle.errorCode = null;
      } else {
        handle.errorCode = 'novideo';
        handle.error = GUIDE.novideo;
      }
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

