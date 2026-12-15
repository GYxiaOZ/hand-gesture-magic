# 体感手势魔法游戏 · MVP 技术方案 v1.0

> 定位：开发可直接照做的施工图。玩法与数值以已确认 MVP 设计为准，本文件只解决「怎么做」，不改玩法。
> 阅读顺序：第 0 节结论 → 第 2 节目录 → 第 4 节实施顺序（开工就用）→ 第 5/6 节边写边核。

---

## 0. 结论速览

| 项目 | 选型 | 一句话理由 |
| --- | --- | --- |
| 手势识别 | MediaPipe Tasks Vision `HandLandmarker`（`numHands:1`、GPU delegate、VIDEO 模式），wasm 与 `.task` 模型自托管进 `vendor/` | 浏览器端开箱即用的 21 点模型，API 只有一个 `detectForVideo`，本地自托管可规避现场断网/CDN 版本漂移 |
| 渲染 | 原生 Canvas 2D，两层画布（底图+战斗 / 骨架线），逻辑分辨率固定 `960×540` | 全是线、光晕、粒子、文字，Three.js 只增加坐标系与材质复杂度，零收益 |
| HUD | DOM 覆盖层（血条、冷却环、结算面板） | 文本与进度环用 DOM 更省事，也方便无障碍与调试 |
| 构建 | **零构建**：原生 ES Modules + 静态服务器（`python3 -m http.server 5173`） | 第一版 ≤10 个文件，打包器只会多一个「跑不起来」的变量 |
| 主循环 | 单个 `requestAnimationFrame`，渲染 60Hz / 识别 30Hz 分频 | 单帧识别 ~8–15ms，按 60Hz 跑识别会挤爆主线程 |
| 状态 | 单一 `GameState` 对象 + 显式状态机 `menu / playing / frozen / over` | 三个状态够用，不上事件总线库 |
| 兜底 | 键盘 `1/2/3` 与手势共用同一个 `castSpell()` 入口 | 保证任意识别故障下也能完整打一局 |

**一句话架构**：`摄像头 → 关键点 → 手势状态 → 输入汇聚 → 施法结算 → 敌人/特效/HUD → 渲染`。识别层只产出「意图」，游戏层只认意图，渲染层只读状态。

---

## 1. 技术选型与理由

### 1.1 手势识别：MediaPipe Tasks Vision HandLandmarker

- **选中理由**
  - 直接给 21 个归一化关键点 + 世界坐标，单手单帧，正好匹配骨架线需求（不用自己做关键点）。
  - `runningMode: 'VIDEO'` 自带帧间追踪，比 `IMAGE` 模式抖动量明显小。
  - WebGL(GPU) 推理，桌面端单帧 8–15ms，30Hz 识别毫无压力；失败可回落 CPU delegate。
  - `numHands: 1` 时耗时随画面内容波动小，稳定可预期。
- **不选的理由**
  - TensorFlow.js 自训：要采集+标注+训练，MVP 阶段收益为零。
  - legacy `@mediapipe/hands`（solution 包）：需要 `solution_wasm` + 多 solution 组合加载，配置更绕，官方重心已迁移到 Tasks。
  - 云端识别：常开摄像头回传 + 网络延迟，隐私与体验都不可接受。
- **部署方式（重要）**
  - `vendor/mediapipe/tasks-vision/` 放 ESM 入口 + `wasm/` 目录；`vendor/mediapipe/hand_landmarker.task` 放模型。
  - 版本号写死在 `config.js`（`MP_VERSION`），升级只能人工改，禁止 `@latest`。
  - 首次联网下载一次后即本地引用，演示断网不影响。
- **关键参数**：`numHands: 1`、`runningMode: 'VIDEO'`、`delegate: 'GPU'`（初始化抛错则重试 `'CPU'`）、`minHandDetectionConfidence: 0.5`、`minTrackingConfidence: 0.5`。

### 1.2 渲染：Canvas 2D 双层 + DOM HUD

- `#base`：视频帧（镜像、cover 裁剪）+ 法阵核心 + 敌人 + 法术特效。
- `#skeleton`：21 点骨架线（三态）+ 掌心光斑，永远在最上层，保证手部线条不被特效遮住。
- `#hud`：DOM，血条 / 冷却环 / 击杀数 / 结算面板 / 手势提示。
- 逻辑分辨率 **恒定 960×540**：`ctx.setTransform(dpr*scale,0,0,dpr*scale,0,0)` 之后所有坐标按 960×540 写，CSS 只负责等比缩放与留黑边。设计要求里的 180px 半径、120px 击退、80px/s 速度全部按此逻辑像素定义，换屏幕不改数值。
- 光效统一 `globalCompositeOperation = 'lighter'`，粒子用对象池（上限 120），不用 `shadowBlur`（移动端极慢）。
- **性能预算**（每帧）：1 次 `drawImage(1280×720)` + ≤120 粒子 + 1 组骨架线 + ≤3 敌人，控制在 6ms 内。

### 1.3 构建与运行

- 不引入 Vite/webpack/npm 依赖。`index.html` 用 `<script type="module" src="./src/main.js">`。
- 本地运行：`python3 -m http.server 5173`（放在 `start.sh` 里）。**必须走 http 服务器，不能双击 `file://`**——ESM 与 `getUserMedia` 都会失败。
- 手机/局域网真机测试：局域网 IP 走 http 拿不到摄像头，必须 HTTPS。用 `cloudflared tunnel --url http://localhost:5173` 或 `mkcert` 本地证书。
- 后续要正式部署再迁 Vite：模块已全按 ESM 拆分，迁移只是加配置文件，不影响业务代码。

---

## 2. 模块划分与目录结构

```
/workspace
├── index.html               # 三层容器 + 开始/结算 DOM + 元素引用
├── start.sh                 # python3 -m http.server 5173
├── vendor/
│   └── mediapipe/           # tasks-vision ESM + wasm/ + hand_landmarker.task（自托管）
└── src/
    ├── main.js              # 装配 + 主循环 + 相位调度（唯一知道所有模块的地方）
    ├── config.js            # 全部可调参数（数值表、阈值、冷却、调试开关）
    ├── input/
    │   ├── camera.js        # getUserMedia → <video>，权限/无设备降级
    │   ├── tracker.js       # HandLandmarker 初始化与 30Hz 识别 → HandFrame
    │   ├── gesture.js       # HandFrame → 三类手势 + 保持计时 + 边沿触发
    │   └── keyboard.js      # 1/2/3 → 与手势同一 CastIntent
    ├── game/
    │   ├── state.js         # GameState 工厂、状态机流转、结算数据
    │   ├── enemy.js         # 生成、寻心移动、受击、减速、击退、死亡
    │   └── spell.js         # 三法术结算（伤害/锁定/范围/击退/减速/冷却）
    ├── render/
    │   ├── viewport.js      # 视频→画布坐标映射、cover 裁剪、镜像
    │   ├── scene.js         # 底图、法阵核心、敌人、血条绘制
    │   ├── skeleton.js      # 21 点骨架线三态 + 掌心光斑
    │   └── fx.js            # 粒子、飞弹、冲击波、命中火花、屏幕震动
    ├── ui/
    │   └── hud.js           # 血条/冷却环/击杀数/提示/结算面板
    └── util/
        └── math.js          # clamp/lerp/dist/角度/对象池
```

### 2.1 职责与接口（谁产出什么、谁消费什么）

| 模块 | 产出 | 消费 | 说明 |
| --- | --- | --- | --- |
| `camera.js` | `{ video, ready, error, stop() }` | 无 | 只负责拿到可播放的 `<video>`；分辨率约束 `ideal 1280×720` |
| `tracker.js` | `HandFrame \| null`（30Hz） | `video` | 单帧识别，不做平滑、不做语义 |
| `gesture.js` | `GestureState` | `HandFrame` | 唯一知道「什么姿势叫什么手势」的模块 |
| `keyboard.js` | `CastIntent` | 键盘事件 | 与手势输出同构，来源标记 `source:'keyboard'` |
| `game/spell.js` | 修改 `GameState`，返回 `CastResult` | `GameState`、`CastIntent` | 冷却校验、目标选择、伤害结算都在这里 |
| `game/enemy.js` | 修改 `GameState.enemies` | `GameState` | 生成计时、移动、抵达核心扣血 |
| `game/state.js` | `GameState` | 无 | 单一数据源；`reset()` 必须能造出干净一局 |
| `render/*` | 像素 | `GameState` + `GestureState` + `HandFrame` | **只读**，绝不修改游戏状态（插值缓存写在模块内部） |
| `ui/hud.js` | DOM | `GameState` + `GestureState` | 只在数值变化时写 DOM（比对缓存，避免每帧 reflow） |
| `main.js` | 调度 | 全部 | 相位切换、dt 计算、识别分频、异常兜底 |

### 2.2 数据流（一帧的完整链路）

```
rAF(now)
 ├─ dt = clamp(now - last, 0, 50ms)
 ├─ [每 2 帧/≥33ms] tracker.detect(video, now) → HandFrame{landmarks[21], palmSize, score}
 │      └─ gesture.update(handFrame, now) → GestureState{name, heldMs, progress, phase, fired}
 ├─ keyboard 事件 → CastIntent（异步写入待处理队列）
 ├─ 若 gesture.fired 或待处理 CastIntent → spell.cast(type, intent) → 修改 GameState
 ├─ enemy.update(dt, gameState) → 移动/抵达/扣血
 ├─ spell.tick(dt, gameState) → 减速计时、冷却递减
 ├─ fx.update(dt) / 检查相位流转（HP=0 → frozen 0.5s → over）
 └─ render：base(video→核心→敌人→fx) → skeleton → hud
```

### 2.3 关键数据结构

```js
// 一次施法意图（手势与键盘的唯一统一格式）
CastIntent = { type:'sword'|'fist'|'palm', origin:{x,y}, source:'gesture'|'keyboard', t }

// 手势状态（gesture.js 产出，渲染与 HUD 都要读）
GestureState = {
  name:'none'|'sword'|'fist'|'palm',
  heldMs:0,          // 当前手势连续保持时长
  progress:0,        // heldMs / holdThreshold，0..1，用于骨架脉动与 HUD 环
  phase:'idle'|'ready'|'casting',
  fired:false,       // 本帧是否跨过阈值（边沿触发，一帧最多一次）
  palmCenter:{x,y},  // 掌心画布坐标，供烈焰中心与骨架光斑（不要与手势名 'palm' 混用）
  palmW:0,           // 掌宽（归一化），用于骨架线宽/光斑半径的远近缩放
  quality:0..1       // 关键点可信度，低可信时不给 fired
}

// 全局游戏状态（唯一可变数据源）
GameState = {
  phase:'menu'|'playing'|'frozen'|'over',
  hp:100, maxHp:100,
  kills:0, elapsed:0,
  enemies:[{ id,x,y,hp:30,maxHp:30,speed:80,slowUntil:0,knock:{vx,vy,t},hitFlash:0 }],
  cooldowns:{ sword:0, fist:0, palm:0 },
  frozenLeft:0,
  rng:{ spawnTimer:0, nextId:1 },
  result:{ kills, seconds }   // over 时快照，重开前不清
}
```

---

## 3. 参数外置（config.js 是唯一数值来源）

```js
export const CONFIG = {
  view: { w:960, h:540, dpr:Math.min(devicePixelRatio,2) },
  camera: { width:1280, height:720, facing:'user' },
  tracker: { numHands:1, delegate:'GPU', detectIntervalMs:33, scoreMin:0.5 },

  gesture: {
    holdMs:200,            // 保持时长即施法
    loseFrames:2,          // 允许连续丢 2 帧不重置（抗单帧噪声）
    voteWindow:5,          // 最近 5 次分类多数投票
    extendRatio:1.12,      // 指尖到腕 / 指根到腕 的伸展判定系数
    minPalmSize:0.08,      // 归一化掌心尺寸下限（手太远 → 判不可信）
    maxPalmSize:0.55,      // 上限（手太近 → 判不可信）
    minQuality:0.6,
    cooldownRetriggerMs:400 // 施法后同手势必须「离开再回」的间隔
  },

  spell: {
    sword: { dmg:10, cd:0.35, speed:900, radius:12 },
    fist:  { dmg:25, cd:1.20, radius:180, knock:120, knockTime:0.18 },
    palm:  { dmg:6,  cd:4.00, slow:0.5, slowMs:2000 }
  },

  enemy: { hp:30, speed:80, maxAlive:3, spawnIntervalMs:4000, radius:26, edgeOffset:40, coreReach:26, coreDamage:10 },
  player: { hp:100, freezeMs:500 },

  fx: { maxParticles:120, shakeOnHit:4 },
  debug: new URLSearchParams(location.search).has('debug')
};
```

- 允许 URL 覆盖：`?hold=120&enemy=1&debug=1`，`main.js` 启动时浅合并，现场 5 秒调参不用改文件。
- 所有阈值必须从这里读，禁止在业务代码里写字面量。

---

## 4. 实施顺序（每步都有可验收的「完成」）

| 里程碑 | 做什么 | 完成标准（自测项） |
| --- | --- | --- |
| **M0 骨架**（0.5 天量级） | `index.html` 三层容器、`start.sh`、`main.js` 空主循环、`config.js`、`viewport.js` | localhost:5173 打开是黑色 16:9 画面，左上角 debug 显示 60fps |
| **M1 摄像头** | `camera.js`：`getUserMedia` + `playsinline/muted` + 点击开始后 `play()`；镜像显示；拒绝权限/无设备降级为纯键盘模式并提示 | 画面左右镜像正确；点「拒绝」后游戏仍能用 1/2/3 玩 |
| **M2 骨架线** | `tracker.js` 自托管模型加载、30Hz 识别；`skeleton.js` 画 21 点 + 连接线（先固定待机色） | 手在镜头前，线条跟手不飘；`detectMs` 打印 <15ms；识别 30Hz 达标 |
| **M3 手势判定**（可独立台架） | `gesture.js` 分类 + 投票 + 保持计时；`keyboard.js`；debug 面板显示 `name/heldMs/progress/quality` | 三个手势各保持 200ms 稳定识别率 ≥90%；键盘 1/2/3 打出同样的手势事件 |
| **M4 战斗闭环** | `state.js`、`enemy.js`、`scene.js`、`hud.js`；敌人四边生成、走向核心、扣血、HP 归零→冻结→结算→重开 | 不动手也能靠键盘被打死并重开一局，击杀数/存活时长正确 |
| **M5 法术** | `spell.js` 三法术结算 + 冷却；自动锁定最近敌人；击退/减速；`fx.js` 基础版（飞弹、冲击波、命中火花） | 三个法术伤害/冷却/范围与设计表一致；冷却期间不重复施法 |
| **M6 打磨** | 骨架三态切换与脉动、掌心施法光斑、屏幕震动、音效（可选）、难度与阈值调优 | 主观：施法「有手感」；客观：30fps 识别 + 60fps 渲染不掉帧 |

**顺序原则**：M3 结束前不要写任何特效；先让「手势 → 意图」这条链路在 debug 面板上完全可信，再谈表现。整个 MVP 的返工风险 80% 集中在 gesture.js，把它做成可单独台架调试的模块。

---

## 5. 技术风险与对策

| 风险 | 具体表现 | 对策 |
| --- | --- | --- |
| **安全上下文** | 局域网 IP 用 http 打开，`navigator.mediaDevices` 为 `undefined`，直接白屏 | 只在 `localhost/127.0.0.1` 或 HTTPS 下开发；启动时检测 `navigator.mediaDevices?.getUserMedia`，缺失则展示「请用 localhost 或 HTTPS 访问」并自动进入键盘模式；真机测试用 cloudflared/mkcert |
| **权限被拒 / 无设备** | `NotAllowedError` / `NotFoundError` / 设备被其他应用占用 | `try/catch` 分类提示；游戏主体不依赖摄像头，一律降级到键盘模式，不阻断开局 |
| **识别耗时** | 每帧 30–60ms 时主线程卡顿、动画掉帧 | 识别 30Hz 分频（`detectIntervalMs:33`），渲染仍 60Hz；GPU 失败回落 CPU 并自动把识别降到 15Hz + 分辨率 640×480；`detectForVideo` 用 `performance.now()` 时间戳，避免复用导致追踪器报错 |
| **识别抖动** | 手指微动造成手势名跳变、一秒放三个法术 | 三层过滤：① 最近 5 次分类多数投票；② 允许连续丢 2 帧不重置计时；③ 保持 200ms 才触发；④ 边沿触发——施法后必须手势变化或离线 ≥400ms 才能再次触发；⑤ 独立冷却兜底 |
| **误触** | 抬手/放下的过渡姿态被判成剑指 | 过渡姿态通常 <200ms，被 hold 过滤；另外要求 `quality ≥ 0.6`（掌心尺寸、关键点稳定性）才允许 `fired`；HUD 常驻显示当前识别到的手势名，用户能自我纠正 |
| **多手入镜** | 两个人/两只手导致骨架线乱跳 | `numHands:1`，但 API 仍可能返回多只手 → 取 `score` 最高者；兄弟/观众手入镜时在 HUD 提示「检测到多只手，请一人游戏」。不取「面积最大」是因为手靠近镜头会误判 |
| **手侧向/手背朝镜头** | 关键点重叠，伸展判定退化，握拳与剑指混淆 | 不依赖拇指、不依赖 handedness；用「距离比 + 关节角」判定；`quality` 低时不给触发，HUD 提示「请掌心朝向摄像头」 |
| **跨设备** | iOS Safari 不自动播放、GPU delegate 不支持、移动端分辨率过高 | `<video playsinline muted autoplay>`；`play()` 放在「开始游戏」点击回调里（同时满足用户手势与权限要求）；delegate 抛错回落 CPU；移动端 `ideal 640×480` + 识别 15Hz；布局用 `aspect-ratio` + `dvh`，不用 `100vh` |
| **切后台/失焦** | 回来时 `dt` 巨大，敌人瞬移到核心 | `dt = min(dt, 50ms)`；`visibilitychange` 隐藏时暂停识别与逻辑并清零计时 |
| **模型加载失败** | 首次打开白屏 10s+，无反馈 | 加载期显示 loading 与进度文案；失败提示「识别组件加载失败，可用键盘 1/2/3 游玩」并继续 |

---

## 6. 开发必须注意的实现细节

### 6.1 镜像与坐标映射（最容易出错，先写对再写别的）

- 摄像头画面做镜像（`ctx.translate(w,0); ctx.scale(-1,1)`），所以所有归一化 x 必须同时翻转：`x' = 1 - x`。**骨架线与视频必须用同一套变换**，否则线条左右反、和画面对不上。
- 视频是 `object-fit: cover` 语义（等比放大铺满、裁掉多余），所以不能简单乘系数。统一走 `viewport.js`：

```js
// 输入：归一化关键点 (nx, ny)；输出：960×540 逻辑画布坐标（已镜像）
function mapPoint(nx, ny) {
  const s = Math.max(CONFIG.view.w / video.videoWidth, CONFIG.view.h / video.videoHeight);
  const dw = video.videoWidth * s, dh = video.videoHeight * s;
  const ox = (CONFIG.view.w - dw) / 2, oy = (CONFIG.view.h - dh) / 2;
  return { x: CONFIG.view.w - (ox + nx * dw), y: oy + ny * dh };   // x 取反 = 镜像
}
```

- 约束摄像头为 `1280×720`（16:9）时裁剪量为 0，但**不要假设**实际一定 16:9（部分设备会给 4:3），始终走上面的公式。
- 骨架线宽、掌心光斑半径按「掌宽」缩放（`palmW = dist(landmark5, landmark17)`），远近手的视觉粗细才一致。
- 镜像后视觉上的「左手」与 `handedness` 相反，因此**任何逻辑都不得依赖 handedness**。

### 6.2 手势判定算法（不依赖拇指、不依赖左右手）

```js
const FINGERS = [[5,6,8],[9,10,12],[13,14,16],[17,18,20]];  // [mcp,pip,tip]
const palm = dist(L[0], L[9]);                              // 掌心基准长度

function extended(L, [mcp,pip,tip]) {
  return dist(L[tip], L[0]) > dist(L[pip], L[0]) * CFG.extendRatio;
}

function classify(L) {
  if (!L) return 'none';
  const [i, m, r, p] = FINGERS.map(f => extended(L, f));    // 食指/中指/无名指/小指
  if (i && !m && !r && !p) return 'sword';   // 剑指：只伸食指
  if (!i && !m && !r && !p) return 'fist';   // 握拳：四指全收
  if (i && m && (r || p)) return 'palm';     // 张掌：≥3 指伸展且含食指中指
  return 'none';                             // 中间态一律不认 → 天然防误触
}
```

- 「中间态返回 `none`」是关键设计：张掌的张开过程会经过剑指，`return 'none'` 让保持计时清零，`holdMs:200` 再挡一层。
- 判定用**距离比**（tip 到腕 / pip 到腕）而不是 y 坐标，手旋转、斜放都不受影响。
- `palm` 尺寸落在 `[0.08, 0.55]` 之外 → 直接丢弃该帧（手太远/太近），并在 HUD 提示。
- 平滑：输出的 `palmCenter` 做 EMA（`alpha 0.5`），只用于绘制与烈焰中心，不参与分类。

### 6.3 保持计时与边沿触发

```js
function update(handFrame, now, dt) {
  raw = classify(handFrame?.landmarks);
  votes.push(raw); if (votes.length > CFG.voteWindow) votes.shift();
  name = majority(votes);

  if (name === last.name) { heldMs += dt * 1000; miss = 0; }
  else if (++miss > CFG.loseFrames) { heldMs = 0; miss = 0; last.name = name; }

  const quality = handFrame ? qualityOf(handFrame) : 0;
  const cooled = now - lastCastAt[typeOf(name)] > CFG.retriggerGuard;
  fired = name !== 'none' && heldMs >= CFG.holdMs && !armed && cooled;
  if (fired) armed = true;              // 施法后置 armed，必须手势变化/离线才复位
  if (name !== last.name) armed = false;
  return { name, heldMs, progress: min(1, heldMs / CFG.holdMs), phase, fired, palmCenter, palmW, quality };
}
```

- 三个法术各自独立冷却，但**触发闸门（armed）按手势**：同一手势按住不放只放一次，避免「按住狂放」。
- 冷却中保持手势：骨架线进入就绪态（脉动），HUD 冷却环显示进度，`fired` 被冷却吞掉不报错。

### 6.4 法术结算（统一入口，手势与键盘同构）

```js
function cast(type, intent, G) {
  const s = CFG.spell[type];
  if (G.phase !== 'playing' || G.cooldowns[type] > 0) return { ok:false };
  G.cooldowns[type] = s.cd;

  if (type === 'sword') {                    // 自动锁定最近敌人
    const t = nearest(G.enemies, intent.origin);
    fx.bolt(intent.origin, t ? t.pos : aimDirectionFallback());
    if (t) damageEnemy(t, s.dmg);
  }
  if (type === 'fist') {                     // 掌心 180px 圆形范围
    for (const e of withinRadius(G.enemies, intent.origin, s.radius)) {
      damageEnemy(e, s.dmg);
      knockback(e, intent.origin, s.knock, s.knockTime);
    }
    fx.burst(intent.origin, s.radius);
    fx.shake(CFG.fx.shakeOnHit);
  }
  if (type === 'palm') {                     // 全场
    for (const e of G.enemies) { damageEnemy(e, s.dmg); e.slowUntil = now + s.slowMs; }
    fx.nova(s.radiusAllScreen);
  }
  return { ok:true };
}
```

- `intent.origin` 由输入层给：手势 → 掌心映射点；键盘/无手 → 底部中央锚点 `(480, 500)`。**游戏层不关心来源**，这保证两条输入路径行为完全一致。
- 飞弹为「视觉 + 即时伤害」：伤害在施法瞬间结算，飞弹只是 0.15s 的位移动画。理由：真实碰撞会引入命中失败，破坏「必中」手感并需要额外容错。
- 击退实现为短时速度脉冲（`knockTime 0.18s`，位移合计 120px），不要直接瞬移，否则敌人会穿出画面。
- 减速只影响 `speed`，不影响击退脉冲。
- 敌人抵达核心：`dist(enemy, core) < coreReach` → `hp -= 10`、移除敌人、震屏、飘字。

### 6.5 骨架线三态

| 状态 | 触发条件 | 表现 |
| --- | --- | --- |
| 待机 | 无手 / `name='none'` | 青白色 `rgba(160,240,255,0.55)`，线宽 2 |
| 就绪 | 有手且识别到合法手势 | 纯白，线宽 2.5，透明度 `0.75 + 0.25*sin(t*8)` 脉动；`progress` 越高脉动越快，用于暗示「快成了」 |
| 施法 | `fired` 后 180ms 内 | 该法术主色（奥术紫 / 烈焰橙 / 冰霜蓝），线宽 4，叠加掌心光斑与向外扩散的圆环 |

- 三态是**渲染层的视觉状态**，不要往 `GameState` 里塞；由 `gesture.phase` + 最近一次施法的法术类型推导。
- 用 `lineCap:'round'`、`lineJoin:'round'`，按掌宽缩放线宽，指尖画小圆点更容易看清。

### 6.6 其他必须遵守的约定

- 所有时间用 `performance.now()`，统一传 `now` 而不是各模块自己取，方便暂停与测试。
- `GameState.reset()` 必须重建数组与计时器，重开不能残留减速/击退/冷却（常见 bug）。
- 结算面板出现后，点击与空格都能重开；空格在 `playing` 相位不绑定任何功能，避免误触。
- 调试面板（`?debug=1`）：`fps / renderMs / detectMs / 手势名 / heldMs / palmSize / quality / 敌人数 / 冷却`。这是调阈值的唯一依据，M6 之前不要拆。
- HUD 写 DOM 前比对缓存值，只在变化时更新，避免每帧 reflow。
- 粒子用对象池，画完不 `push` 新数组；每帧最多 120 个。

---

## 7. 手势可靠性评估与替代方案

| 手势 | 可靠性 | 风险点 | 判定策略 | 不可靠时的替代（改 config 即可） |
| --- | --- | --- | --- | --- |
| 握拳 | 高 | 手太靠近镜头时关键点外扩，误判为「张掌」或丢失 | 四指全收 | 无需替代；靠 `maxPalmSize` 拦住过近的手 |
| 张掌 | 高 | 张开/收拢的过渡会短暂经过剑指姿态 | ≥3 指伸展且含食指+中指 | 若与剑指混淆频繁：要求 4 指全伸（更严），并在 HUD 强化提示 |
| 剑指 | **中**（唯一需要重点验证的） | 食指单伸时中指关节若被判为伸展 → 变成张掌/中间态；相机帧率低时指尖抖动 | 食指伸展 + 中指/无名指/小指均收缩 | ① 放宽为「食指伸展且中指收缩」（忽略无名指小指）；② 若仍不稳，改用 **V 字（食指+中指伸展，其余收缩）**——它与张掌的差别靠「无名指+小指是否收缩」区分，实测通常比单指更稳；③ 最后手段：食指伸展即算剑指，靠「张掌要求 4 指」来兜住，代价是剑指与张掌切换需完整收手 |

- **不建议**用捏合、画圈、挥手方向这类时序手势：需要轨迹缓存与更多阈值，MVP 阶段收益低于成本。
- 拇指在 21 点中遮挡最严重、抖动最大，**三个手势全部不依赖拇指**——这是本方案能稳的前提。
- 建议 M3 阶段做一个「手势统计」调试输出（每个手势的识别次数/被 hold 过滤次数/`none` 占比），用真实数据决定是否启用替代方案，而不是靠感觉。

---

## 8. 待与策划确认的 5 个实现口径（不影响玩法，只影响落地细节）

1. **施法原点**：手势施法是否从「掌心」发出（推荐，天然契合「掌心范围」），键盘施法从底部中央锚点 `(480,500)` 发出。
2. **敌人抵达核心后**是否消失（推荐消失，否则同屏计数会卡死）。
3. **玩家 HP 上限**：暂定 100（即挨 10 次），需确认。
4. **结算数据**是否包含「最高连击」「法术使用次数」——MVP 建议只做击杀数与存活时长。
5. **失焦/切后台**是否自动暂停（推荐暂停，不计入存活时长）。
