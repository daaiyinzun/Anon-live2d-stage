# Anon Live2D Stage（爱音 Live2D）

这是一个面向千早爱音 Live2D 的四模型舞台：共享一套情绪、轮次与动作监督逻辑，支持安全的手动模型切换，以及头、双臂、上半身、下半身四类互斥点击区域。

当前版本为 **0.2.0**，健康标识为 `anon-live2d-four-regions-2026-07-22`。自动测试为 57/57；四模型浏览器验收、40 次切换与 40 次连续点击稳定性验收均已通过。

## 本机直接使用

Windows 用户可双击根目录的 `爱音Live2D.exe`。它会把“运行文件”同步到 `%LOCALAPPDATA%\爱音Live2D`，启动本地后端并打开 [http://127.0.0.1:4178](http://127.0.0.1:4178)。Node.js 20+ 需位于 PATH，或通过 `ANON_LIVE2D_NODE` 指定。

本仓库不包含模型资源。要显示模型，需要自行准备有权使用的本地 Live2D 文件，并按 `源码/anon-live2d-stage/config/model-registry.example.json` 创建被 Git 忽略的 `源码/anon-live2d-stage/assets-private/model-registry.private.json`。

## 开发与验证

```powershell
Set-Location .\源码\anon-live2d-stage
npm ci
npm test
npm run build
npm run preview
```

舞台地址为 [http://127.0.0.1:4178](http://127.0.0.1:4178)。完整源码说明见 `源码/anon-live2d-stage/README.md`。

## 版本检测与一键全量更新

- 双击 `检查版本.cmd`：比较本地 `version.json` 与 `origin/main`。
- 双击 `更新爱音Live2D.cmd`：执行安全快进更新、依赖安装、57 项测试、构建、可用时的私有浏览器验收、交付包生成、EXE 重编译、运行文件/README/验收结果/清单同步、公开边界审计，并修复项目内快捷方式。

更新器以 `managed-files.json` 为合同，不会只替换代码：README、文档、预构建页面、EXE、验收结果、校验值和压缩包属于同一版本面。Git 工作树有未提交改动时，联网更新会停止，避免静默覆盖用户修改。详细规则见 `UPDATE_CONTRACT.md`。

## 点击行为摘要

- 头部：快乐权重更高，第 10 次触发生气。
- 双臂：大幅度双臂动作权重更高，第 10 次触发生气。
- 上半身：害羞权重更高，第 5 次触发生气。
- 下半身：前两次以害羞为主，第 3 次触发生气。
- 生气后进入三步连续恢复，不会下一次立即跳回快乐。
- 动作结束或连续点击后恢复根位置，避免模型逐次下移出画。

## 发布与权利边界

公开仓库只发布代码、配置示例、文档、无私有模型字节的构建产物和未签名启动器。以下内容始终排除：原始/转换后的模型、贴图、动作、表情、Cubism Core、私有注册表、本机绝对路径、模型派生截图、private-preview 包和 `.lnk` 快捷方式。

四套本机模型仍标记为 `private_runtime_experiment`；“本机可加载”不代表获得再分发许可。本仓库暂未附加代码许可证，模型与角色相关权利仍归各自权利人所有。
