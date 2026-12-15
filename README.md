# 手势魔法 · MVP

浏览器端体感手势游戏：摄像头识别单手 21 个关键点并叠加骨架线，保持手势 0.2 秒即施法，打退从画面四边逼近的「侵蚀魔像」。

## 启动

必须通过 http 服务打开（ES Modules 与 `getUserMedia` 在 `file://` 下都不可用），且需要 `localhost` 或 HTTPS。

```bash
cd hand-gesture-magic
./start.sh          # 默认端口 5173，等价于 PORT=5173 python3 -m http.server 5173
```

然后浏览器访问 **http://localhost:5173/**，点「开始游戏」并允许摄像头。

- 需要桌面版 Chrome / Edge，窗口 ≥ 1024×576。
- 依赖已全部自托管在 `vendor/`（MediaPipe Tasks Vision 的 wasm 与 hand_landmarker.task 模型），**无需联网、无需 npm install、无构建步骤**。
- 摄像头被拒绝或没有设备时会自动降级为键盘模式，游戏仍可完整进行。

## 三个调试地址

| 地址 | 用途 |
| --- | --- |
| http://localhost:5173/ | 正式入口，请求摄像头 |
| http://localhost:5173/?debug=1&simhand=1 | **无摄像头验证**：用合成关键点模拟三种手势，跑通骨架线 → 手势判定 → 施法 → 战斗全链路；左上角显示识别统计 |
| http://localhost:5173/?debug=1&keyonly=1 | **纯键盘模式**：`1`/`2`/`3` 施法，用于识别组件故障时排查或直接游玩 |

`?debug=1` 打开左上角调试面板，会打印 fps、渲染/识别耗时、当前手势、heldMs、quality、palmW、敌人数、冷却，以及手势统计（`none` 占比、剑指↔张掌翻转次数、歧义帧数、被防重触发闸门拦下的次数）——这些数据用于决定剑指判定是否需要改口径。

其它 URL 参数：`?delegate=CPU` 强制 CPU 推理；`?repeat=1` 开启「冷却结束自动连发」；`?hold=120` 修改保持阈值（毫秒）；`?spawn=2` 修改刷怪间隔（秒）。

## 玩法与数值

| 手势 | 法术 | 伤害 | 冷却 | 效果 |
| --- | --- | --- | --- | --- |
| ☝ 只伸食指 | 奥术飞弹 | 10 | 0.35s | 自动锁定最近敌人 |
| ✊ 握拳 | 烈焰冲击 | 25 | 1.2s | 掌心为圆心 180px，击退 120px |
| 🖐 张开手掌 | 霜之新星 | 6 | 4.0s | 全场，减速 50% 持续 2s |

- 敌人 30HP、80px/s 直线走向中央法阵核心；同屏上限 3 只，每 4 秒刷一只。
- 敌人抵达核心 → 扣 10 血并消失；血量 100，漏 10 只即失败。
- 结算后点「再来一局」或按空格重开，血量/敌人/冷却/计数全部复位。
- 无摄像头时用键盘 `1`/`2`/`3` 施法，施法原点固定在画面底部中央。

## 目录结构

```
index.html            三层容器：底图 canvas / 骨架 canvas / DOM HUD + 菜单、引导、结算
start.sh              本地静态服务器（python3 -m http.server）
vendor/mediapipe/     自托管识别依赖：vision_bundle.mjs、wasm/、hand_landmarker.task
src/main.js           装配 + 主循环 + 相位调度 + 输入汇聚
src/config.js         唯一数值来源（阈值、冷却、开关），支持 URL 覆盖
src/input/            camera（采集）/ tracker（30Hz 识别）/ gesture（手势判定）/ keyboard（兜底）/ simhand（调试用合成手部）
src/game/             state（状态机）/ enemy（生成与移动）/ spell（三法术结算）
src/render/           viewport（坐标映射与镜像）/ scene（核心与敌人）/ skeleton（骨架三态）/ fx（粒子与震动）
src/ui/hud.js         血条、法术冷却环、状态提示、结算面板、调试面板
src/util/math.js      clamp / lerp / dist / nearest 等
docs/                 两份原始设计文档（MVP 技术方案、MVP 设计稿）
```

## 已知环境限制

- 局域网 IP 走 http 拿不到摄像头，真机测试请用 HTTPS 隧道（`cloudflared tunnel --url http://localhost:5173`）或 `localhost`。
- 首次加载模型约 7.5MB，加载期间会有「正在加载识别组件…」提示。
- 单人单手上限：判定只取置信度最高的一只手。
