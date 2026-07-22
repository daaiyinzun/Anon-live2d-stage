import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const privateModelsRoot = path.join(root, "assets-private", "models");
const origin = "https://bestdori.com";
const allowedExtensions = new Set([".moc", ".json", ".asset", ".bundle", ".png", ".mtn"]);
const models = [
  {
    modelId: "shared-037-general",
    sourcePath: "live2d/chara/037_general",
    label: "千早爱音 · Bestdori 037 通用依赖",
    dependencyOnly: true,
  },
  {
    modelId: "anon-model-02",
    sourcePath: "live2d/chara/037_live_event_277_sr",
    label: "千早爱音 · event 277 SR",
  },
  {
    modelId: "anon-model-03",
    sourcePath: "live2d/chara/037_live_event_253_ur",
    label: "千早爱音 · event 253 UR",
  },
  {
    modelId: "anon-model-04",
    sourcePath: "live2d/chara/037_live_default",
    label: "千早爱音 · live default",
  },
];

function assertSafeFilename(filename) {
  if (
    typeof filename !== "string"
    || filename.length === 0
    || filename !== path.basename(filename)
    || filename.includes("..")
    || !allowedExtensions.has(path.extname(filename).toLowerCase())
  ) {
    throw new Error(`Bestdori 清单包含不允许的文件名：${String(filename)}`);
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

async function fetchBytes(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": "anon-live2d-stage-private-audit/1.0" },
    redirect: "follow",
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function downloadModel(model) {
  const listUrl = `${origin}/api/explorer/jp/assets/${model.sourcePath}.json`;
  const listResponse = await fetch(listUrl, {
    headers: { "User-Agent": "anon-live2d-stage-private-audit/1.0" },
  });
  if (!listResponse.ok) throw new Error(`${listResponse.status} ${listResponse.statusText}: ${listUrl}`);
  const filenames = await listResponse.json();
  if (!Array.isArray(filenames) || filenames.length === 0) {
    throw new Error(`Bestdori 返回了空清单：${model.sourcePath}`);
  }
  filenames.forEach(assertSafeFilename);

  const modelRoot = path.join(privateModelsRoot, model.modelId);
  const rawRoot = path.join(modelRoot, "raw");
  await mkdir(rawRoot, { recursive: true });
  let priorFiles = new Map();
  try {
    const priorManifest = JSON.parse(await readFile(path.join(modelRoot, "source-manifest.private.json"), "utf8"));
    priorFiles = new Map((priorManifest.files ?? []).map((file) => [file.filename, file]));
  } catch {
    priorFiles = new Map();
  }
  const files = [];
  for (const filename of filenames) {
    const assetUrl = `${origin}/assets/jp/${model.sourcePath}_rip/${encodeURIComponent(filename)}`;
    const destination = path.join(rawRoot, filename);
    const temporary = `${destination}.download`;
    let bytes;
    const prior = priorFiles.get(filename);
    try {
      const existing = await readFile(destination);
      if (prior?.sha256 && existing.length > 0 && sha256(existing) === prior.sha256) bytes = existing;
    } catch {
      bytes = undefined;
    }
    if (!bytes) {
      bytes = await fetchBytes(assetUrl);
      if (bytes.length === 0) throw new Error(`下载结果为空：${assetUrl}`);
      await writeFile(temporary, bytes);
      await rename(temporary, destination);
    }
    const info = await stat(destination);
    files.push({ filename, bytes: info.size, sha256: sha256(bytes), sourceUrl: assetUrl });
    process.stdout.write(`${model.modelId} ${files.length}/${filenames.length} ${filename} ${info.size}${prior ? " cached" : ""}\n`);
  }

  const manifest = {
    schemaVersion: "anon.private-source-manifest/v1",
    generatedAt: new Date().toISOString(),
    modelId: model.modelId,
    label: model.label,
    sourcePath: model.sourcePath,
    explorerUrl: `${origin}/tool/explorer/asset/jp/${model.sourcePath}`,
    listUrl,
    licenseState: "private_runtime_experiment",
    redistributionAllowed: false,
    rawFilesUnmodified: true,
    dependencyOnly: model.dependencyOnly === true,
    files,
  };
  await writeFile(
    path.join(modelRoot, "source-manifest.private.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

await mkdir(privateModelsRoot, { recursive: true });
const manifests = [];
for (const model of models) manifests.push(await downloadModel(model));
await writeFile(
  path.join(privateModelsRoot, "bestdori-download-summary.private.json"),
  `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: origin,
    models: manifests.map((manifest) => ({
      modelId: manifest.modelId,
      sourcePath: manifest.sourcePath,
      files: manifest.files.length,
      bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
    })),
  }, null, 2)}\n`,
  "utf8",
);

for (const manifest of manifests) {
  for (const file of manifest.files) {
    const bytes = await readFile(path.join(privateModelsRoot, manifest.modelId, "raw", file.filename));
    if (sha256(bytes) !== file.sha256) throw new Error(`落盘哈希复核失败：${manifest.modelId}/${file.filename}`);
  }
}
console.log(`Downloaded and verified ${manifests.length} Bestdori model directories.`);
