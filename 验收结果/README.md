# 千早爱音 Live2D 四模型语义表演舞台

这是现有单模型舞台的兼容升级：一套共享的 `StageSupervisor`、心境与轮次状态，四份相互独立的模型档案，以及只能由用户或明确宿主设置调用的安全模型切换。它不是四套重复程序，也不会把服装当成四个人格。

当前本机私人预览已真实加载：

| modelId | 名称 | 动作 | 表情 | Cubism | 验收 |
|---|---|---:|---:|---|---|
| `anon-model-01` | 当前私有模型 | 43 | 28 | 2 | 通过 |
| `anon-model-02` | event 277 SR | 41 | 28 | 2 | 通过 |
| `anon-model-03` | event 253 UR | 43 | 28 | 2 | 通过 |
| `anon-model-04` | 默认演出服 | 41 | 28 | 2 | 通过 |

## 在当前机器打开

桌面交付版可直接双击 `爱音live2d/爱音Live2D.exe`。启动器会把后端安装或更新到 `%LOCALAPPDATA%\爱音Live2D`，等待四模型健康检查通过后打开浏览器。Node.js 可由 PATH 或 `ANON_LIVE2D_NODE` 环境变量提供。

源码开发方式：

```powershell
npm install
npm run prepare:models
npm run build
npm run preview
```

打开 `http://127.0.0.1:4178`。当前机器已有 Git 忽略的私有注册表和模型档案；启动只加载上次成功选择的模型，其他模型按需加载。

重新从 Bestdori 校验或下载用户指定资源时运行：

```powershell
npm run download:models
npm run prepare:models
```

下载器同时处理模型声明的 `037_general` 依赖，保护原始字节并写入逐文件 SHA-256。它不代表取得资源授权。

## 嵌入聊天面板

```ts
import { mountAnonLive2DStage } from "./src";

const stage = await mountAnonLive2DStage(container, {
  registry,
  initialModelId: "anon-model-01",
  onStateChange: renderStageState,
  onDiagnosticEvent: appendLocalDiagnostic,
  onModelSwitchStateChange: renderSwitchStatus,
});

// 只能由真实用户操作或明确宿主设置调用。
const result = await stage.switchModel("anon-model-02", { source: "user" });
if (!result.ok) showLocalStageError(result.error);

stage.beginTurn("utterance-1");
stage.markThinking("utterance-1");
await stage.submitPerformanceIntent({
  schemaVersion: "anon.performance-intent/v1",
  utteranceId: "utterance-1",
  emotion: "happy",
  intensity: 0.7,
  suggestedMotion: "anon_happy_small",
  suggestedExpression: "smile02",
  allowBodyText: true,
});

if (stage.assertBodyTextAllowed("utterance-1")) renderFirstBodyChunk();
```

`PerformanceIntent` 不含也不接受 `modelId`、`outfit`、`switchModel`。模型缺少动作时只在当前模型内选择近义安全动作或 `anon_safe_fallback`，绝不会自动换模型。

完整 API、宿主状态边界和简洁选择器接法见 [聊天面板接入说明](docs/聊天面板接入说明.md)。

## 切换保证

- 按需加载、旧模型继续显示、候选隐藏健康检查、成功后原子交换。
- 快速多选以最后一次为准；过期加载不能覆盖新选择。
- 只有成功切换才保存模型；失败返回结构化结果并保留旧模型。
- 保留心境、轮次和正文放行；清除原始动作、临时表情、pending、轮换游标、手动锁及旧播放器资源。
- 每模型独立动作库、表情、收藏、点击映射、能力矩阵和审计结论。
- 四类点击按头→双臂→上半身/下半身解析一次。头、双臂保留高优先级 ArtMesh 并集；中央身体区在模型可见高度 64% 处无缝切开，上侧归上半身、边界及下侧归下半身，不留分界死区也不双触发。
- 每个部位独立累计，切换点击部位和普通停顿都不会清零；模型切换才清空点击状态。头部以快乐动作为主，双臂提高真实手臂参数幅度较大动作的占比，上半身以害羞为主并在第 5 次生气，下半身前两次害羞并在第 3 次生气，头和双臂在第 10 次生气。
- 每次生气后固定进入三步克制/思考/害羞或中性恢复段，不会下一次直接回到快乐。点击阈值不受 120 秒负面冷却限制；普通自动生气/悲伤意图仍保留 120 秒冷却，手动动作库预览不受限制。
- 动作结束、抢占或连续点击后恢复 `PARAM_POSITION_X/Y`，不会把模型或舞台逐次推到画面外。

## 验证

```powershell
npm test -- --run
npm run build
npm run acceptance
npm run package
npm run desktop:package
```

当前结果：57/57 自动测试通过；四模型真实浏览器验收通过；40/40 次循环切换成功；每模型的头、双臂、上半身、下半身均完成真实画布点击。40 次递进验收精确在 10/10/5/3 次触发生气，头部前 9 次有 6 次快乐，双臂前 9 次有 6 次高幅度候选，上半身前 4 次有 3 次害羞，下半身前两次均害羞；四次生气后的下一次都不是快乐。40 次连续点击后根位移与布局漂移均为 0；销毁后 Canvas、模型层和监听器均为 0。机器可读结果见 [current-output.json](current-output.json)，逐模型结果在 `current-output/`，截图在 `docs/models/` 和 `docs/model-selector.png`。

## 许可边界

所有四套模型当前均标记为 `private_runtime_experiment`。本机可加载不等于正式 Agent 集成或再分发获准。代码包和私有预览包都不包含原始模型/贴图/动作/表情/Cubism Core；私有预览包只保留本机引用。详见 [资源许可与分发边界](docs/资源许可与分发边界.md)。
