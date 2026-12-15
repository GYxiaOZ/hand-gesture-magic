import { CONFIG } from '../config.js';

/**
 * 手势识别模块：封装 MediaPipe Tasks Vision HandLandmarker。
 * 只做「一帧识别 → HandFrame」，不做平滑、不做语义判定。
 *
 * 模型与 wasm 全部自托管在 vendor/mediapipe/ 下，不依赖 CDN。
 */

/**
 * @typedef {Object} HandFrame
 * @property {number} id 帧序号（gesture 用它去重投票）
 * @property {Array<{x:number,y:number,z:number}>} landmarks 21 个归一化关键点
 * @property {number} score 手部检测置信度 0..1
 * @property {number} handCount 本帧检测到的手数量（可能 >1）
 * @property {number} detectMs 本帧识别耗时（毫秒）
 */

/**
 * 初始化识别器。失败会抛出，由 main.js 降级键盘模式。
 * @param {(text:string)=>void} [onProgress] 加载进度回调
 * @returns {Promise<{detect:(video:HTMLVideoElement,now:number)=>HandFrame|null, delegate:string, dispose:()=>void}>}
 */
export async function createTracker(onProgress = () => {}) {
  onProgress('正在加载识别组件…');
  const mp = await import('../../vendor/mediapipe/vision_bundle.mjs');
  const fileset = await mp.FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');

  const create = (delegate) => mp.HandLandmarker.createFromOptions(fileset, {
    baseOptions: {
      modelAssetPath: './vendor/mediapipe/hand_landmarker.task',
      delegate
    },
    runningMode: 'VIDEO',
    numHands: CONFIG.tracker.numHands,
    minHandDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5
  });

  let landmarker;
  let delegate = CONFIG.tracker.delegate;
  onProgress('正在加载手部模型…');
  try {
    landmarker = await create(delegate);
  } catch (err) {
    // GPU delegate 不可用时回落 CPU（部分集显 / 移动端）
    delegate = 'CPU';
    onProgress('GPU 不可用，改用 CPU 推理…');
    landmarker = await create('CPU');
  }

  let seq = 0;

  /**
   * 识别一帧视频。
   * @param {HTMLVideoElement} video 已就绪的视频
   * @param {number} now performance.now()，必须递增（MediaPipe VIDEO 模式要求）
   * @returns {HandFrame|null} 没检测到手时返回 null
   */
  function detect(video, now) {
    if (!video || video.readyState < 2) return null;
    const t0 = performance.now();
    let result;
    try {
      result = landmarker.detectForVideo(video, now);
    } catch (err) {
      console.warn('[tracker] 识别异常', err);
      return null;
    }
    const detectMs = performance.now() - t0;
    const hands = result.landmarks || [];
    if (hands.length === 0) return null;

    // numHands=1 时一般只有一只；若真返回多只，取置信度最高者
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < hands.length; i++) {
      const s = result.handedness?.[i]?.[0]?.score ?? result.handednesses?.[i]?.[0]?.score ?? 0;
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    return {
      id: ++seq,
      landmarks: hands[bestIdx],
      score: bestScore < 0 ? 1 : bestScore,
      handCount: hands.length,
      detectMs
    };
  }

  return {
    detect,
    delegate,
    dispose() {
      try { landmarker.close(); } catch (_) { /* 忽略 */ }
    }
  };
}
