import { CONFIG } from '../config.js';

/**
 * 手势识别模块：封装 MediaPipe Tasks Vision HandLandmarker（numHands=2）。
 * 只做「一帧识别 → HandFrame」，不做平滑、不做语义判定。
 *
 * 左右手说明：MediaPipe 的 handedness 按「镜像自拍图」约定输出，而我们传入的是摄像头
 * 原始帧（镜像只发生在绘制层），因此标签与实际左右相反，需要翻转。
 * 但玩法不依赖左右手：两只手按「镜像后的屏幕 x」排序，保证帧间身份稳定。
 *
 * 模型与 wasm 全部自托管在 vendor/mediapipe/ 下，不依赖 CDN。
 */

/**
 * @typedef {Object} HandInFrame
 * @property {Array<{x:number,y:number,z:number}>} landmarks 21 个归一化关键点
 * @property {number} score 该手检测置信度 0..1
 * @property {'Left'|'Right'|'Unknown'} label 已按镜像约定翻转后的左右手
 */

/**
 * @typedef {Object} HandFrame
 * @property {number} id 帧序号（gesture 用它去重投票）
 * @property {HandInFrame[]} hands 按镜像后屏幕 x 从左到右排序的手（0~2 只）
 * @property {number} handCount 本帧手数
 * @property {number} aspect 视频宽高比（用于把归一化坐标换算成各向同性的距离）
 * @property {number} detectMs 本帧识别耗时（毫秒）
 */

/**
 * 初始化识别器。失败会抛出，由 main.js 降级键盘模式。
 * @param {(text:string)=>void} [onProgress] 加载进度回调
 * @returns {Promise<{detect:Function, intervalMs:()=>number, getDetectEma:()=>number, delegate:string, dispose:()=>void}>}
 */
export async function createTracker(onProgress = () => {}) {
  onProgress('正在加载识别组件…');
  // 用 .js 而不是 .mjs：静态托管（如本项目的部署环境）会把 .mjs 当 binary/octet-stream 返回，
  // 浏览器会拒绝把它当模块执行（"Expected a JavaScript-or-Wasm module script"）。
  const mp = await import('../../vendor/mediapipe/vision_bundle.js');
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
  let detEma = 0;                                  // detectMs 的指数平滑值
  let interval = CONFIG.tracker.detectIntervalMs;   // 当前识别间隔（降档后变大）

  /**
   * 依据实测耗时给出下一次识别间隔（双手推理更贵，超预算就降频，保证渲染不掉帧）。
   * 带滞回：只有平滑耗时明显低于 recoverBelow 才回到 33ms。
   * @returns {number} 建议的识别间隔（毫秒）
   */
  function intervalMs() {
    const a = CONFIG.tracker.adaptive;
    if (!a.enabled || detEma <= 0) return CONFIG.tracker.detectIntervalMs;
    if (detEma > a.worstAbove) interval = a.worstMs;
    else if (detEma > a.slowerAbove) interval = a.slowMs;
    else if (detEma > a.slowAbove) interval = a.midMs;
    else if (detEma < a.recoverBelow) interval = CONFIG.tracker.detectIntervalMs;
    return interval;
  }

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
    const a = CONFIG.tracker.adaptive;
    detEma = detEma > 0 ? detEma + (detectMs - detEma) * a.ema : detectMs;

    const hands = result.landmarks || [];
    if (hands.length === 0) return null;

    const aspect = (video.videoWidth || 1280) / (video.videoHeight || 720);
    const list = [];
    for (let i = 0; i < hands.length; i++) {
      const cat = result.handedness?.[i]?.[0] ?? result.handednesses?.[i]?.[0] ?? null;
      let label = cat?.categoryName === 'Left' || cat?.categoryName === 'Right' ? cat.categoryName : 'Unknown';
      // 输入是未镜像的原始帧，标签取反才是玩家真实的左右手
      if (CONFIG.gesture.flipHandedness && label !== 'Unknown') {
        label = label === 'Left' ? 'Right' : 'Left';
      }
      list.push({ landmarks: hands[i], score: cat?.score ?? 1, label });
    }

    // 按镜像后的屏幕 x 排序（x 取反）：手在画面内左右移动时身份才不会跳变
    list.sort((p, q) => (1 - p.landmarks[9].x) - (1 - q.landmarks[9].x));
    if (list.length > 2) list.length = 2;

    return {
      id: ++seq,
      hands: list,
      handCount: list.length,
      aspect,
      detectMs
    };
  }

  return {
    detect,
    intervalMs,
    getDetectEma: () => detEma,
    delegate,
    dispose() {
      try { landmarker.close(); } catch (_) { /* 忽略 */ }
    }
  };
}
