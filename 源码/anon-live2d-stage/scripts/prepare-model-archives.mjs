import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const privateRoot = path.join(root, "assets-private");
const privateModelsRoot = path.join(privateRoot, "models");
const configModelsRoot = path.join(root, "config", "models");
const legacyPrivateManifest = JSON.parse(await readFile(path.join(privateRoot, "model-manifest.private.json"), "utf8"));

const sourceModels = [
  {
    modelId: "anon-model-02",
    displayName: "爱音 · event 277 SR",
    sourcePath: "live2d/chara/037_live_event_277_sr",
  },
  {
    modelId: "anon-model-03",
    displayName: "爱音 · event 253 UR",
    sourcePath: "live2d/chara/037_live_event_253_ur",
  },
  {
    modelId: "anon-model-04",
    displayName: "爱音 · 默认演出服",
    sourcePath: "live2d/chara/037_live_default",
  },
];

const hitAreas = {
  schemaVersion: "anon.hit-areas/v1",
  strategy: "drawable-union-with-normalized-fallback",
  priority: ["头", "双臂", "上半身", "下半身"],
  areas: [
    { name: "头", ids: ["D_PSD.00"], priority: 30 },
    { name: "双臂", ids: ["D_PSD3.06", "D_PSD3.09", "D_PSD1.59", "D_PSD1.61", "D_PSD3.07", "D_PSD3.16", "D_PSD1.60", "D_PSD1.101"], priority: 20 },
    { name: "上半身", ids: [], priority: 10 },
    { name: "下半身", ids: [], priority: 5 },
  ],
  normalizedFallback: {
    headMaxY: 0.39,
    armLeftMaxX: 0.34,
    armRightMinX: 0.66,
    bodyMinX: 0.34,
    bodyMaxX: 0.66,
    bodySplitY: 0.64,
  },
  overlapPolicy: "highest-priority-only",
};

const semanticBindings = {
  anon_listen: { motionId: "serious01", expressionId: "serious01", confidence: "candidate" },
  anon_think: { motionId: "thinking02", expressionId: "thinking02", confidence: "candidate-filename-aligned" },
  anon_nod: { motionId: "nf01", expressionId: "default", confidence: "candidate-needs-visual-review" },
  anon_happy_small: { motionId: "smile02", expressionId: "smile02", confidence: "candidate-filename-aligned" },
  anon_smug_small: { motionId: "kime01", expressionId: "kime01", confidence: "candidate" },
  anon_shy_avoid: { motionId: "shame02", expressionId: "shame02", confidence: "candidate-filename-aligned" },
  anon_surprised: { motionId: "surprised01", expressionId: "surprised01", confidence: "candidate-filename-aligned" },
  anon_sad_close: { motionId: "sad02", expressionId: "sad02", confidence: "candidate-filename-aligned" },
  anon_tease_light: { motionId: "serious02", expressionId: "serious02", confidence: "candidate-needs-visual-review" },
  anon_celebrate: { motionId: "kandou02", expressionId: "kandou02", confidence: "candidate" },
  anon_idle_sway: { motionId: "idle01", expressionId: "idle01", confidence: "candidate-filename-aligned" },
  anon_safe_fallback: { motionId: "idle01", expressionId: "default", confidence: "confirmed-safe-default" },
};

const moodRules = [
  [/^angry/, "angry", ["angry", "negative", "high-arousal"]],
  [/^cry/, "sad", ["cry", "sad", "negative"]],
  [/^sad/, "sad", ["sad", "negative"]],
  [/^shame/, "shy", ["shy", "bashful"]],
  [/^serious/, "thinking", ["serious", "thinking"]],
  [/^thinking/, "thinking", ["thinking", "deliberate"]],
  [/^surprised/, "surprised", ["surprised", "high-arousal"]],
  [/^(smile|wink|bye|kandou|kime)/, "happy", ["happy", "positive"]],
  [/^gacha/, "surprised", ["surprised", "gacha", "manual-only"]],
  [/^(idle|nf|nnf)/, "neutral", ["neutral", "idle"]],
];

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

function stripBytes(filename) {
  return filename.replace(/\.bytes$/i, "");
}

function classifyAction(id) {
  const rule = moodRules.find(([pattern]) => pattern.test(id));
  const mood = rule?.[1] ?? "neutral";
  const tags = [...(rule?.[2] ?? ["neutral"]), ...(id === "wink01" ? ["cadence"] : [])];
  return { mood, tags: [...new Set(tags)] };
}

function parseMotion(text) {
  const fps = Number(text.match(/^\$fps=(\d+(?:\.\d+)?)/m)?.[1] ?? 30);
  const parameterLines = text.split(/\r?\n/).filter((line) => /^PARAM_[^=]+=/.test(line));
  let frames = 0;
  const parameters = [];
  for (const line of parameterLines) {
    const [id, values = ""] = line.split("=", 2);
    parameters.push(id);
    frames = Math.max(frames, values.split(",").length);
  }
  const channels = new Set();
  for (const id of parameters) {
    if (id.includes("EYE")) channels.add("eyes");
    if (id.includes("BROW")) channels.add("brows");
    if (id.includes("MOUTH")) channels.add("mouth");
    if (id.includes("ANGLE") || id.includes("HAIR")) channels.add("head");
    if (id.includes("BODY") || id.includes("BREATH") || id.includes("POSITION")) channels.add("body");
    if (id.includes("ARM") || id.includes("HAND")) channels.add("arms");
  }
  if (!channels.size) channels.add("body");
  return { fps, frames, durationMs: Math.max(900, Math.round((frames / fps) * 1000)), parameters, channels: [...channels] };
}

async function fileRecord(filePath, filename, origin) {
  const bytes = await readFile(filePath);
  return { filename, bytes: bytes.length, sha256: hash(bytes), origin };
}

async function copyResolvedFile(reference, ownSourcePath, ownRaw, runtimeRoot) {
  const filename = stripBytes(reference.fileName);
  const sourceRoot = reference.bundleName === ownSourcePath
    ? ownRaw
    : reference.bundleName === "live2d/chara/037_general"
      ? path.join(privateModelsRoot, "shared-037-general", "raw")
      : null;
  if (!sourceRoot) throw new Error(`未允许的跨归档引用：${reference.bundleName}/${reference.fileName}`);
  const source = path.join(sourceRoot, filename);
  const destination = path.join(runtimeRoot, filename);
  await cp(source, destination);
  return { filename, sourceBundle: reference.bundleName, sourceFile: reference.fileName };
}

function buildActions(motions, expressions) {
  const expressionIds = new Set(expressions.map((item) => item.id));
  return motions.map((motion) => {
    const { mood, tags } = classifyAction(motion.id);
    const expressionId = expressionIds.has(motion.id)
      ? motion.id
      : motion.id === "smile01_ingameV2" && expressionIds.has("smile01")
        ? "smile01"
        : undefined;
    return {
      id: motion.id,
      label: motion.id,
      motionGroup: motion.id,
      motionFile: motion.filename,
      expressionId,
      expressionFile: expressionId ? `${expressionId}.exp.json` : undefined,
      mood,
      intensity: tags.includes("high-arousal") ? 0.85 : mood === "neutral" ? 0.2 : 0.65,
      tags,
      aliases: [motion.filename, motion.id],
      channels: motion.channels,
      forbiddenTags: tags.includes("cry") ? ["celebrate", "victory"] : [],
      durationMs: motion.durationMs,
      loop: motion.id === "idle01",
      interruptible: true,
      automaticAllowed: !tags.includes("manual-only"),
    };
  });
}

function buildCapabilityMatrix(modelId, actionIds, expressionIds) {
  const rows = Object.entries(semanticBindings).map(([semanticId, binding]) => {
    const motionAvailable = actionIds.has(binding.motionId);
    const expressionAvailable = expressionIds.has(binding.expressionId);
    const fallback = semanticBindings.anon_safe_fallback;
    return {
      semanticId,
      requestedMotionId: binding.motionId,
      requestedExpressionId: binding.expressionId,
      motionAvailable,
      expressionAvailable,
      supported: motionAvailable,
      actualMotionId: motionAvailable ? binding.motionId : fallback.motionId,
      actualExpressionId: expressionAvailable ? binding.expressionId : fallback.expressionId,
      degraded: !motionAvailable || !expressionAvailable,
      confidence: binding.confidence,
      fallbackReason: motionAvailable ? (expressionAvailable ? null : "expression-missing") : "motion-missing",
    };
  });
  return {
    schemaVersion: "anon.capability-matrix/v1",
    modelId,
    standardSemantics: rows.length,
    supportedSemantics: rows.filter((row) => row.supported).length,
    fullySupportedSemantics: rows.filter((row) => row.supported && !row.degraded).length,
    safeFallback: "anon_safe_fallback",
    rows,
  };
}

async function writeModelConfig(modelId, inventory, actions, auditSummary) {
  const configRoot = path.join(configModelsRoot, modelId);
  await mkdir(configRoot, { recursive: true });
  const actionIds = new Set(actions.map((item) => item.id));
  const expressionIds = new Set(inventory.expressions.map((item) => item.id));
  const matrix = buildCapabilityMatrix(modelId, actionIds, expressionIds);
  const semanticMap = {
    schemaVersion: "anon.semantic-action-map/v2",
    modelId,
    generatedAt: inventory.generatedAt,
    safeFallback: "anon_safe_fallback",
    standardSemantics: Object.fromEntries(Object.entries(semanticBindings).map(([semanticId, binding]) => {
      const row = matrix.rows.find((item) => item.semanticId === semanticId);
      return [semanticId, { ...binding, actualMotionId: row.actualMotionId, actualExpressionId: row.actualExpressionId, degraded: row.degraded }];
    })),
    actions,
  };
  await writeFile(path.join(configRoot, "inventory.json"), `${JSON.stringify(inventory, null, 2)}\n`, "utf8");
  await writeFile(path.join(configRoot, "semantic-map.json"), `${JSON.stringify(semanticMap, null, 2)}\n`, "utf8");
  await writeFile(path.join(configRoot, "hit-areas.json"), `${JSON.stringify({ ...hitAreas, modelId }, null, 2)}\n`, "utf8");
  await writeFile(path.join(configRoot, "capability-matrix.json"), `${JSON.stringify(matrix, null, 2)}\n`, "utf8");
  await writeFile(path.join(configRoot, "audit-summary.json"), `${JSON.stringify(auditSummary, null, 2)}\n`, "utf8");
  return matrix;
}

async function prepareNewModel(model) {
  const modelRoot = path.join(privateModelsRoot, model.modelId);
  const ownRaw = path.join(modelRoot, "raw");
  const runtimeRoot = path.join(modelRoot, "runtime");
  await mkdir(runtimeRoot, { recursive: true });
  const buildDataPath = path.join(ownRaw, "buildData.asset");
  const buildData = JSON.parse(await readFile(buildDataPath, "utf8")).Base;
  const resolved = {
    model: await copyResolvedFile(buildData.model, model.sourcePath, ownRaw, runtimeRoot),
    physics: await copyResolvedFile(buildData.physics, model.sourcePath, ownRaw, runtimeRoot),
    textures: [],
    motions: [],
    expressions: [],
  };
  for (const reference of buildData.textures ?? []) resolved.textures.push(await copyResolvedFile(reference, model.sourcePath, ownRaw, runtimeRoot));
  for (const reference of buildData.motions ?? []) resolved.motions.push(await copyResolvedFile(reference, model.sourcePath, ownRaw, runtimeRoot));
  for (const reference of buildData.expressions ?? []) resolved.expressions.push(await copyResolvedFile(reference, model.sourcePath, ownRaw, runtimeRoot));

  const stageModel = {
    version: "2.1",
    model: resolved.model.filename,
    textures: resolved.textures.map((item) => item.filename),
    physics: resolved.physics.filename,
    motions: Object.fromEntries(resolved.motions.map((item) => [item.filename.replace(/\.mtn$/i, ""), [{ file: item.filename }]])),
    expressions: resolved.expressions.map((item) => ({ name: item.filename.replace(/\.exp\.json$/i, ""), file: item.filename })),
    hit_areas: hitAreas.areas.flatMap((area) => area.ids.map((id) => ({ id, name: area.name }))),
  };
  await writeFile(path.join(runtimeRoot, "stage.model.json"), `${JSON.stringify(stageModel, null, 2)}\n`, "utf8");

  const motions = [];
  for (const item of resolved.motions) {
    const motionPath = path.join(runtimeRoot, item.filename);
    const text = await readFile(motionPath, "utf8");
    motions.push({
      id: item.filename.replace(/\.mtn$/i, ""),
      ...(await fileRecord(motionPath, item.filename, item.sourceBundle)),
      ...parseMotion(text),
      previewState: "pending-real-browser-preview",
    });
  }
  const expressions = [];
  for (const item of resolved.expressions) {
    const expressionPath = path.join(runtimeRoot, item.filename);
    const data = JSON.parse(await readFile(expressionPath, "utf8"));
    expressions.push({
      id: item.filename.replace(/\.exp\.json$/i, ""),
      ...(await fileRecord(expressionPath, item.filename, item.sourceBundle)),
      parameterCount: Array.isArray(data.params) ? data.params.length : 0,
      previewState: "pending-real-browser-preview",
    });
  }
  const textureRecords = [];
  for (const item of resolved.textures) {
    const texturePath = path.join(runtimeRoot, item.filename);
    const bytes = await readFile(texturePath);
    const png = PNG.sync.read(bytes);
    textureRecords.push({ ...(await fileRecord(texturePath, item.filename, item.sourceBundle)), width: png.width, height: png.height });
  }
  const modelBytes = await readFile(path.join(runtimeRoot, resolved.model.filename));
  const inventory = {
    schemaVersion: "anon.model-inventory/v2",
    generatedAt: new Date().toISOString(),
    modelId: model.modelId,
    displayName: model.displayName,
    runtimeFamily: "cubism2",
    entryFile: "stage.model.json",
    moc: { ...(await fileRecord(path.join(runtimeRoot, resolved.model.filename), resolved.model.filename, model.sourcePath)), magicHex: modelBytes.subarray(0, 8).toString("hex").toUpperCase() },
    physics: await fileRecord(path.join(runtimeRoot, resolved.physics.filename), resolved.physics.filename, resolved.physics.sourceBundle),
    textures: textureRecords,
    motions,
    expressions,
    counts: { motions: motions.length, expressions: expressions.length, textures: textureRecords.length },
    dependencyResolution: resolved,
  };
  const actions = buildActions(motions, expressions);
  const auditSummary = {
    modelId: model.modelId,
    sourcePath: model.sourcePath,
    sourceFact: "Bestdori 公开资源索引与 buildData 声明可复核；原始字节保存在 Git 忽略目录。",
    auditState: "private_runtime_experiment",
    localRuntimeAllowed: "user-directed-private-experiment",
    formalAgentAsset: "blocked-no-rights-chain",
    repackaging: "blocked-no-redistribution-permission",
    redistribution: "blocked-no-redistribution-permission",
    suspiciousExecutables: [],
    encryptedOrObfuscated: false,
    externalRuntimeReferences: [],
    rawResourcesModified: false,
    runtimeArchiveDerivedByCopyOnly: true,
  };
  const matrix = await writeModelConfig(model.modelId, inventory, actions, auditSummary);
  await writeFile(path.join(modelRoot, "runtime-manifest.private.json"), `${JSON.stringify({
    schemaVersion: "anon.private-runtime-manifest/v1",
    generatedAt: inventory.generatedAt,
    modelId: model.modelId,
    runtimeDirectory: runtimeRoot,
    modelFile: "stage.model.json",
    cubism2CoreUrl: legacyPrivateManifest.cubism2CoreUrl,
    modelLabel: model.displayName,
    licenseState: "private_runtime_experiment",
    files: (await readdir(runtimeRoot)).sort(),
  }, null, 2)}\n`, "utf8");
  return { model, inventory, matrix };
}

async function prepareLegacyModel() {
  const legacyInventory = JSON.parse(await readFile(path.join(root, "config", "inventory.json"), "utf8"));
  const legacySemantic = JSON.parse(await readFile(path.join(root, "config", "anon-event313.semantic-map.json"), "utf8"));
  const inventory = {
    ...legacyInventory,
    schemaVersion: "anon.model-inventory/v2",
    modelId: "anon-model-01",
    displayName: "爱音 · 当前私有模型",
    runtimeFamily: "cubism2",
    entryFile: legacyPrivateManifest.modelFile,
    counts: legacyInventory.counts,
  };
  const auditSummary = {
    modelId: "anon-model-01",
    sourcePath: "existing-user-private-model",
    sourceFact: "沿用既有独立审计；43 个动作、28 个表情、13 个点击 ArtMesh。",
    auditState: "private_runtime_experiment",
    formalAgentAsset: "blocked-no-rights-chain",
    repackaging: "blocked-no-redistribution-permission",
    redistribution: "blocked-no-redistribution-permission",
  };
  const matrix = await writeModelConfig("anon-model-01", inventory, legacySemantic.actions, auditSummary);
  return { model: { modelId: "anon-model-01", displayName: "爱音 · 当前私有模型" }, inventory, matrix };
}

await mkdir(configModelsRoot, { recursive: true });
const prepared = [await prepareLegacyModel()];
for (const model of sourceModels) prepared.push(await prepareNewModel(model));

const registryModels = prepared.map(({ model, inventory, matrix }) => ({
  modelId: model.modelId,
  displayName: model.displayName,
  enabled: true,
  runtimeFamily: "cubism2",
  manifestUrl: `/api/models/${model.modelId}/manifest`,
  semanticMapUrl: `/config/models/${model.modelId}/semantic-map.json`,
  inventoryUrl: `/config/models/${model.modelId}/inventory.json`,
  hitAreasUrl: `/config/models/${model.modelId}/hit-areas.json`,
  capabilityMatrixUrl: `/config/models/${model.modelId}/capability-matrix.json`,
  auditUrl: `/config/models/${model.modelId}/audit-summary.json`,
  thumbnailUrl: `/private-thumbnails/${model.modelId}.png`,
  auditState: "private_runtime_experiment",
  capabilities: {
    motions: inventory.counts.motions,
    expressions: inventory.counts.expressions,
    standardSemantics: matrix.standardSemantics,
    supportedSemantics: matrix.supportedSemantics,
    coverage: matrix.standardSemantics ? matrix.supportedSemantics / matrix.standardSemantics : 0,
    hitAreas: ["头", "双臂", "上半身", "下半身"],
  },
}));
const publicRegistry = {
  schemaVersion: "anon.model-registry/v1",
  defaultModelId: "anon-model-01",
  models: registryModels,
  notice: "示例注册表不包含本机绝对路径或私有模型字节；运行时 manifest 由宿主私有配置提供。",
};
await writeFile(path.join(root, "config", "model-registry.example.json"), `${JSON.stringify(publicRegistry, null, 2)}\n`, "utf8");
await writeFile(path.join(privateRoot, "model-registry.private.json"), `${JSON.stringify({
  ...publicRegistry,
  generatedAt: new Date().toISOString(),
  models: registryModels.map((entry) => ({
    ...entry,
    privateRuntime: entry.modelId === "anon-model-01"
      ? {
          modelDirectory: legacyPrivateManifest.modelDirectory,
          modelFile: legacyPrivateManifest.modelFile,
          cubism2CoreUrl: legacyPrivateManifest.cubism2CoreUrl,
        }
      : {
          runtimeDirectory: path.join(privateModelsRoot, entry.modelId, "runtime"),
          modelFile: "stage.model.json",
          cubism2CoreUrl: legacyPrivateManifest.cubism2CoreUrl,
        },
  })),
}, null, 2)}\n`, "utf8");
console.log(JSON.stringify(registryModels.map((entry) => ({
  modelId: entry.modelId,
  motions: entry.capabilities.motions,
  expressions: entry.capabilities.expressions,
  coverage: entry.capabilities.coverage,
})), null, 2));
