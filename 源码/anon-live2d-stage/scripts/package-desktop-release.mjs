import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.dirname(root);
const defaultReleaseRoot = path.join(dist, "爱音live2d");
const releaseRoot = path.resolve(process.env.ANON_DESKTOP_RELEASE_ROOT || defaultReleaseRoot);
const stagingRoot = path.join(root, ".desktop-staging");
const assembledRoot = path.join(stagingRoot, "爱音live2d");
const sourceRoot = path.join(assembledRoot, "源码", "anon-live2d-stage");
const runtimeRoot = path.join(assembledRoot, "运行文件");
const resultsRoot = path.join(assembledRoot, "验收结果");
const packagesRoot = path.join(assembledRoot, "交付包");
const csc = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";

const excludedDirectories = new Set([
  ".git",
  "node_modules",
  ".npm-cache",
  ".package-staging",
  ".desktop-staging",
  "assets-private",
  "preview-build",
]);
const excludedRootFiles = new Set([
  ".tmp-bestdori-app.js",
  ".tmp-bestdori-assetcontent.js",
  ".tmp-bestdori-info.json",
  ".tmp-bestdori-tool.js",
]);
const excludedDerived = new Set([
  path.normalize("docs/models"),
  path.normalize("docs/preview.png"),
  path.normalize("docs/model-render.png"),
  path.normalize("docs/model-selector.png"),
  path.normalize("docs/acceptance-raw.json"),
]);

async function copySourceTree(source, destination, relative = "") {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!relative && excludedRootFiles.has(entry.name)) continue;
    if (entry.isDirectory() && excludedDirectories.has(entry.name)) continue;
    const nextRelative = path.join(relative, entry.name);
    if (excludedDerived.has(path.normalize(nextRelative))) continue;
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copySourceTree(from, to, nextRelative);
    else if (entry.isFile()) await cp(from, to);
  }
}

async function sha256(filePath) {
  return createHash("sha256").update(await readFile(filePath)).digest("hex").toUpperCase();
}

async function countFiles(directory) {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    count += entry.isDirectory() ? await countFiles(full) : entry.isFile() ? 1 : 0;
  }
  return count;
}

async function copyIfFile(source, destination) {
  try {
    if ((await stat(source)).isFile()) await cp(source, destination);
  } catch {
    // 允许首次构建时尚无可选产物。
  }
}

async function replaceManagedDirectory(source, destination) {
  const temporary = `${destination}.update-${process.pid}`;
  await rm(temporary, { recursive: true, force: true });
  await cp(source, temporary, { recursive: true });
  await rm(destination, { recursive: true, force: true });
  await rename(temporary, destination);
}

function samePath(left, right) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

await rm(stagingRoot, { recursive: true, force: true });
await mkdir(sourceRoot, { recursive: true });
await mkdir(runtimeRoot, { recursive: true });
await mkdir(resultsRoot, { recursive: true });
await mkdir(packagesRoot, { recursive: true });

try {
  await copySourceTree(root, sourceRoot);

  await cp(path.join(root, "preview-build"), path.join(runtimeRoot, "preview-build"), { recursive: true });
  await cp(path.join(root, "config"), path.join(runtimeRoot, "config"), { recursive: true });
  await mkdir(path.join(runtimeRoot, "scripts"), { recursive: true });
  await cp(path.join(root, "scripts", "preview-server.mjs"), path.join(runtimeRoot, "scripts", "preview-server.mjs"));
  await cp(path.join(root, "runtime-version.json"), path.join(runtimeRoot, "runtime-version.json"));
  await mkdir(path.join(runtimeRoot, "assets-private"), { recursive: true });
  await cp(
    path.join(root, "assets-private", "model-registry.private.json"),
    path.join(runtimeRoot, "assets-private", "model-registry.private.json"),
  );
  await cp(path.join(root, "docs", "models"), path.join(runtimeRoot, "docs", "models"), { recursive: true });

  for (const filename of [
    "current-output.json",
    "README.md",
    "docs/Grill-Me功能验收报告.md",
    "docs/聊天面板接入说明.md",
    "docs/全面自检与连续点击修复报告.md",
  ]) {
    const source = path.join(root, filename);
    const target = path.join(resultsRoot, path.basename(filename));
    await cp(source, target);
  }

  for (const filename of [
    "anon-live2d-stage-code-only.zip",
    "anon-live2d-stage-private-preview.zip",
  ]) {
    await copyIfFile(path.join(dist, filename), path.join(packagesRoot, filename));
  }

  const launcherSource = path.join(root, "launcher", "AnonLive2DLauncher.cs");
  const launcherExe = path.join(assembledRoot, "爱音Live2D.exe");
  const compile = spawnSync(csc, [
    "/nologo",
    "/target:winexe",
    "/optimize+",
    `/out:${launcherExe}`,
    "/reference:System.dll",
    "/reference:System.Core.dll",
    "/reference:System.Windows.Forms.dll",
    launcherSource,
  ], { encoding: "utf8", windowsHide: true });
  if (compile.status !== 0) {
    throw new Error(`启动器编译失败：${compile.stderr || compile.stdout}`);
  }

  const readme = `# 爱音 Live2D

双击 **爱音Live2D.exe** 即可：

1. 将“运行文件”安装或更新到 \`%LOCALAPPDATA%\\爱音Live2D\`；
2. 检查本机 Node.js；
3. 在后台启动四模型 Live2D 服务；
4. 等待健康检查通过；
5. 自动打开 http://127.0.0.1:4178/。

## 文件夹说明

- \`爱音Live2D.exe\`：一键安装、启动后端并打开舞台。
- \`运行文件/\`：预构建页面、后端和本机私有资源引用。请与 EXE 一起保留。
- \`源码/\`：不含原始模型字节的完整舞台源码。
- \`验收结果/\`：最新自动测试、真实浏览器验收和接入文档。
- \`交付包/\`：公开代码包与本机私有预览配置包。
- \`更新爱音Live2D.cmd\`：检测版本并重建、同步整套交付物。

## 重要边界

四套模型仍属于 \`private_runtime_experiment\`。公开仓库不复制原始模型、贴图、动作、Cubism Core、私有注册表或模型派生截图；本机私有文件由 Git 忽略并在更新时保留。Node.js 可从 PATH 或 \`ANON_LIVE2D_NODE\` 环境变量提供。
`;
  await writeFile(path.join(assembledRoot, "使用说明.md"), readme, "utf8");

  await mkdir(releaseRoot, { recursive: true });
  const targetSourceRoot = path.join(releaseRoot, "源码", "anon-live2d-stage");
  if (!samePath(targetSourceRoot, root)) {
    await mkdir(path.dirname(targetSourceRoot), { recursive: true });
    await replaceManagedDirectory(sourceRoot, targetSourceRoot);
  }
  for (const directory of ["运行文件", "验收结果", "交付包"]) {
    await replaceManagedDirectory(path.join(assembledRoot, directory), path.join(releaseRoot, directory));
  }
  for (const filename of ["爱音Live2D.exe", "使用说明.md"]) {
    await cp(path.join(assembledRoot, filename), path.join(releaseRoot, filename));
  }

  let projectVersion = "0.2.0";
  try {
    projectVersion = JSON.parse(await readFile(path.join(releaseRoot, "version.json"), "utf8")).version;
  } catch {
    projectVersion = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    version: projectVersion,
    releaseId: "anon-live2d-four-regions-2026-07-22",
    launcher: {
      filename: "爱音Live2D.exe",
      bytes: (await stat(path.join(releaseRoot, "爱音Live2D.exe"))).size,
      sha256: await sha256(path.join(releaseRoot, "爱音Live2D.exe")),
    },
    files: (await countFiles(assembledRoot)) + 1,
    sourceContainsPrivateModelBytes: false,
    runtimeCopiesRawModelResources: false,
    privateRuntimeReferencesOnly: true,
    managedUpdateContract: "managed-files.json",
    requiredHealth: {
      url: "http://127.0.0.1:4178/api/health",
      models: 4,
      hitAreas: ["头", "双臂", "上半身", "下半身"],
    },
  };
  await writeFile(path.join(releaseRoot, "安装包清单.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(manifest, null, 2));
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
