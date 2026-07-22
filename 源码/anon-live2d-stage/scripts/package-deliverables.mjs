import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.dirname(root);
const stagingRoot = path.join(root, ".package-staging");
const codeStage = path.join(stagingRoot, "anon-live2d-stage-code-only");
const privateStage = path.join(stagingRoot, "anon-live2d-stage-private-preview");
const codeZip = path.join(dist, "anon-live2d-stage-code-only.zip");
const privateZip = path.join(dist, "anon-live2d-stage-private-preview.zip");

const commonExcludedDirectories = new Set([".git", "node_modules", ".npm-cache", ".package-staging", ".desktop-staging"]);
const codeOnlyExcludedDirectories = new Set([...commonExcludedDirectories, "assets-private"]);
const transientResearchFiles = new Set([
  ".tmp-bestdori-app.js",
  ".tmp-bestdori-assetcontent.js",
  ".tmp-bestdori-info.json",
  ".tmp-bestdori-tool.js",
]);
const derivedModelArtifacts = new Set([
  path.normalize("docs/preview.png"),
  path.normalize("docs/model-render.png"),
  path.normalize("docs/model-selector.png"),
  path.normalize("docs/acceptance-raw.json"),
]);
const postPackageMetadata = new Set([
  path.normalize("current-output.json"),
  path.normalize("docs/package-manifest.json"),
]);

async function copyTree(source, destination, privatePreview, relative = "") {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if ((privatePreview ? commonExcludedDirectories : codeOnlyExcludedDirectories).has(entry.name)) continue;
    if (!relative && transientResearchFiles.has(entry.name)) continue;
    const nextRelative = path.join(relative, entry.name);
    const normalized = path.normalize(nextRelative);
    if (postPackageMetadata.has(path.normalize(nextRelative))) continue;
    if (derivedModelArtifacts.has(normalized) || normalized === path.normalize("docs/models")) continue;
    if (privatePreview
      && normalized.startsWith(path.normalize("assets-private/models/"))
      && entry.isDirectory()
      && (entry.name === "raw" || entry.name === "runtime")) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(sourcePath, destinationPath, privatePreview, nextRelative);
    else if (entry.isFile()) await cp(sourcePath, destinationPath);
  }
}

async function sha256(filePath) {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

async function fileCount(directory) {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    count += entry.isDirectory() ? await fileCount(fullPath) : entry.isFile() ? 1 : 0;
  }
  return count;
}

async function zipDirectory(source, destination) {
  await rm(destination, { force: true });
  const result = spawnSync("tar.exe", ["-a", "-c", "-f", destination, "-C", source, "."], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`压缩失败：${result.stderr || result.stdout}`);
}

await rm(stagingRoot, { recursive: true, force: true });
await mkdir(stagingRoot, { recursive: true });
await copyTree(root, codeStage, false);
await copyTree(root, privateStage, true);
await zipDirectory(codeStage, codeZip);
await zipDirectory(privateStage, privateZip);

const packages = [];
for (const [kind, filePath, stagedDirectory] of [
  ["code_only", codeZip, codeStage],
  ["private_preview", privateZip, privateStage],
]) {
  const info = await stat(filePath);
  packages.push({
    kind,
    filename: path.basename(filePath),
    bytes: info.size,
    files: await fileCount(stagedDirectory),
    sha256: await sha256(filePath),
  });
}

const packageManifest = {
  generatedAt: new Date().toISOString(),
  packages,
  exclusions: {
    code_only: ["assets-private", "model-derived screenshots", "post-package manifests", "node_modules", "raw Live2D resources", "Cubism Core"],
    private_preview: ["model-derived screenshots", "assets-private/models/*/raw", "assets-private/models/*/runtime", "post-package manifests", "node_modules", "raw Live2D resources", "Cubism Core"],
  },
};
await writeFile(path.join(root, "docs", "package-manifest.json"), `${JSON.stringify(packageManifest, null, 2)}\n`, "utf8");
try {
  const currentOutputPath = path.join(root, "current-output.json");
  const currentOutput = JSON.parse(await readFile(currentOutputPath, "utf8"));
  currentOutput.packages = packages;
  currentOutput.packagedAt = packageManifest.generatedAt;
  await writeFile(currentOutputPath, `${JSON.stringify(currentOutput, null, 2)}\n`, "utf8");
} catch {
  // 浏览器验收尚未运行时仍允许先生成压缩包。
}
await rm(stagingRoot, { recursive: true, force: true });
console.log(JSON.stringify(packageManifest, null, 2));
