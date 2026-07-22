import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const privateManifestPath = path.join(root, "assets-private", "model-manifest.private.json");
const privateManifest = JSON.parse(await readFile(privateManifestPath, "utf8"));
const modelDirectory = privateManifest.modelDirectory;

const moodRules = [
  [/^angry/, "angry", ["angry", "negative", "high-arousal"]],
  [/^cry/, "sad", ["cry", "sad", "negative"]],
  [/^sad/, "sad", ["sad", "negative"]],
  [/^shame/, "shy", ["shy", "bashful"]],
  [/^serious/, "thinking", ["serious", "thinking"]],
  [/^thinking/, "thinking", ["thinking", "deliberate"]],
  [/^surprised/, "surprised", ["surprised", "high-arousal"]],
  [/^(smile|wink|bye|kandou|kime)/, "happy", ["happy", "positive"]],
  [/^gacha/, "surprised", ["surprised", "gacha"]],
  [/^(idle|nf|nnf)/, "neutral", ["neutral", "idle"]],
];

const labelRules = {
  angry: "生气",
  bye: "挥别",
  cry: "哭泣",
  gacha: "惊喜抽取",
  idle: "待机",
  kandou: "感动",
  kime: "得意定格",
  nf: "自然动作",
  nnf: "自然动作变体",
  sad: "难过",
  serious: "认真",
  shame: "害羞",
  smile: "微笑",
  surprised: "惊讶",
  thinking: "思考",
  wink: "眨眼",
};

function classify(id) {
  const rule = moodRules.find(([pattern]) => pattern.test(id));
  const mood = rule?.[1] ?? "neutral";
  const tags = [...(rule?.[2] ?? ["neutral"]), ...(id === "wink01" ? ["cadence"] : [])];
  const prefix = Object.keys(labelRules).find((key) => id.startsWith(key)) ?? id;
  const suffix = id.slice(prefix.length).replace(/^0/, "") || "";
  return { mood, tags: [...new Set(tags)], label: `${labelRules[prefix] ?? id}${suffix}` };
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
    if (id.includes("BODY") || id.includes("BREATH")) channels.add("body");
    if (id.includes("ARM") || id.includes("HAND")) channels.add("arms");
  }
  if (!channels.size) channels.add("body");
  return { fps, frames, durationMs: Math.max(900, Math.round((frames / fps) * 1000)), parameters, channels: [...channels] };
}

async function hashFile(filePath) {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

const names = await readdir(modelDirectory);
const motionNames = names.filter((name) => name.toLowerCase().endsWith(".mtn")).sort((a, b) => a.localeCompare(b));
const expressionNames = names.filter((name) => name.toLowerCase().endsWith(".exp.json")).sort((a, b) => a.localeCompare(b));
const expressionIds = new Set(expressionNames.map((name) => name.replace(/\.exp\.json$/i, "")));
const motions = [];

for (const filename of motionNames) {
  const id = filename.replace(/\.mtn$/i, "");
  const filePath = path.join(modelDirectory, filename);
  const text = await readFile(filePath, "utf8");
  const parsed = parseMotion(text);
  const classified = classify(id);
  const expressionId = expressionIds.has(id) ? id : id === "smile01_ingameV2" ? "smile01" : undefined;
  const info = await stat(filePath);
  motions.push({
    id,
    filename,
    bytes: info.size,
    sha256: await hashFile(filePath),
    ...parsed,
    ...classified,
    expressionId,
    expressionFile: expressionId ? `${expressionId}.exp.json` : undefined,
    loop: id === "idle01",
    interruptible: true,
    confidence: /^(nf|nnf)/.test(id) ? "candidate" : "candidate-filename-and-parameters-aligned",
  });
}

const expressions = [];
for (const filename of expressionNames) {
  const filePath = path.join(modelDirectory, filename);
  const info = await stat(filePath);
  const data = JSON.parse(await readFile(filePath, "utf8"));
  expressions.push({
    id: filename.replace(/\.exp\.json$/i, ""),
    filename,
    bytes: info.size,
    sha256: await hashFile(filePath),
    parameterCount: Array.isArray(data.params) ? data.params.length : 0,
  });
}

const inventory = {
  generatedAt: new Date().toISOString(),
  sourceDirectoryLabel: "本机私有模型目录（绝对路径仅保留在 private manifest）",
  counts: { motions: motions.length, expressions: expressions.length },
  motions,
  expressions,
};

const semanticMap = {
  schemaVersion: "anon.semantic-action-map/v1",
  generatedAt: inventory.generatedAt,
  actions: motions.map((motion) => ({
    id: motion.id,
    label: motion.label,
    motionGroup: motion.id,
    motionFile: motion.filename,
    expressionId: motion.expressionId,
    expressionFile: motion.expressionFile,
    mood: motion.mood,
    intensity: motion.tags.includes("high-arousal") ? 0.85 : motion.mood === "neutral" ? 0.2 : 0.65,
    tags: motion.tags,
    aliases: [motion.filename, motion.label],
    channels: motion.channels,
    forbiddenTags: motion.tags.includes("cry") ? ["celebrate", "victory"] : [],
    durationMs: motion.durationMs,
    loop: motion.loop,
    interruptible: motion.interruptible,
  })),
};

await writeFile(path.join(root, "config", "inventory.json"), `${JSON.stringify(inventory, null, 2)}\n`, "utf8");
await writeFile(path.join(root, "config", "anon-event313.semantic-map.json"), `${JSON.stringify(semanticMap, null, 2)}\n`, "utf8");
const inventoryMarkdown = [
  "# 当前资源与动作清单",
  "",
  `生成时间：${inventory.generatedAt}`,
  "",
  "> 本清单只记录本机私有目录中的技术元数据，不复制任何模型、贴图、动作或表情文件。文件名能支持的含义标为已确认；`nf/nnf` 的精确语义仅为候选。",
  "",
  `- 动作：${motions.length}`,
  `- 表情：${expressions.length}`,
  "- 模型格式：Cubism 2 (`.moc` / `.mtn` / `.exp.json`)",
  "",
  "## 43 个动作",
  "",
  "| ID | 中文标签 | 心境 | 时长 | 通道 | 表情 | 证据状态 |",
  "|---|---|---:|---:|---|---|---|",
  ...motions.map((motion) => `| \`${motion.id}\` | ${motion.label} | ${motion.mood} | ${(motion.durationMs / 1000).toFixed(2)}s | ${motion.channels.join(", ")} | ${motion.expressionId ?? "—"} | ${motion.confidence} |`),
  "",
  "## 28 个表情",
  "",
  "| ID | 文件 | 参数数 | SHA-256 |",
  "|---|---|---:|---|",
  ...expressions.map((expression) => `| \`${expression.id}\` | \`${expression.filename}\` | ${expression.parameterCount} | \`${expression.sha256}\` |`),
  "",
  "## 点击区域并集",
  "",
  "| 区域 | ArtMesh ID | 优先级 |",
  "|---|---|---:|",
  "| 头 | `D_PSD.00` | 30 |",
  "| 双臂 | `D_PSD3.06`, `D_PSD3.09`, `D_PSD1.59`, `D_PSD1.61`, `D_PSD3.07`, `D_PSD3.16`, `D_PSD1.60`, `D_PSD1.101` | 20 |",
  "| 上半身 | 中央身体区，模型可见高度 `0.39–0.64` | 10 |",
  "| 下半身 | 中央身体区，模型可见高度 `0.64–1.00`，覆盖小腹与裙摆 | 5 |",
  "",
  "播放器实现头部和双臂多网格并集；中央身体区以 0.64 的连续水平线切成上、下半身。边界使用单侧归属且每次只解析一个最高优先级区域，因此不重叠、不双触发。",
  "",
].join("\n");
await writeFile(path.join(root, "docs", "当前资源与动作清单.md"), inventoryMarkdown, "utf8");
console.log(`Inventory generated: ${motions.length} motions, ${expressions.length} expressions.`);
