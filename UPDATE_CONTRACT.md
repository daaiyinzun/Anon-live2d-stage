# 全量更新合同

`更新爱音Live2D.cmd` 是本项目的唯一全量更新入口。目标不是只拉取 TypeScript 代码，而是让源码、文档、构建、启动器与交付清单始终属于同一个版本。

## 每次更新必须覆盖

1. 从 `origin` 获取版本，并且只允许 fast-forward 更新。
2. 安装锁定依赖，运行自动测试和 TypeScript/Vite 构建。
3. 本机私有注册表存在时运行四模型真实浏览器验收；不存在时明确跳过，不伪报通过。
4. 重新生成 code-only 与本机 private-preview 包。
5. 在临时 staging 中重建运行文件、验收结果、EXE、使用说明和安装包清单。
6. 依据 `managed-files.json` 同步受管目录；不得删除 `.git`、源码内的私有配置或未知用户文件。
7. 检查 README、版本文件、文档、构建、EXE、校验值与压缩包是否齐全。
8. 审计 Git 追踪内容，拒绝模型字节、私有路径、密钥、派生截图和 private-preview 包进入公开提交。
9. 更新项目目录旁的快捷方式，随后安装并打开最新本机舞台。

## 安全规则

- 联网更新前若 Git 工作树不干净，脚本立即停止；不会自动 reset、stash 或覆盖修改。
- 生成目录只在 staging 完成后替换，失败时保留上一版正式交付物。
- `源码/anon-live2d-stage` 是 Git 管理的真实源码，桌面打包器检测到目标正是该目录时不会删除或反向覆盖它。
- 私有资源只允许存在于 `.gitignore` 覆盖的路径；公开包只使用代码与示例配置。
- `version.json`、源码 `package.json` 与 `runtime-version.json` 必须保持一致。

## 发布前操作

维护者运行：

```powershell
.\tools\update-all.ps1 -SkipPull -SkipLaunch
.\tools\audit-public-tree.ps1
```

确认测试、构建、验收和审计均成功后，再提交 `managed-files.json` 列出的整套变更。这样未来的 Codex 更新不会遗漏 README、文档或二进制交付物。
