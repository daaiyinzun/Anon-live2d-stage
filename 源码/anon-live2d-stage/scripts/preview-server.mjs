import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildRoot = path.join(root, "preview-build");
const privateRegistryPath = path.join(root, "assets-private", "model-registry.private.json");
const privateRegistry = JSON.parse(await readFile(privateRegistryPath, "utf8"));
const runtimeVersion = JSON.parse(await readFile(path.join(root, "runtime-version.json"), "utf8"));
const port = Number(process.env.ANON_STAGE_PORT || 4178);
const modelById = new Map(privateRegistry.models.map((entry) => [entry.modelId, entry]));
const runtimeFilesById = new Map();

for (const entry of privateRegistry.models) {
  const runtime = entry.privateRuntime;
  const runtimeRoot = path.resolve(runtime.runtimeDirectory ?? runtime.modelDirectory);
  const files = new Set((await readdir(runtimeRoot)).filter((name) => /\.(?:moc3?|mtn|json|png)$/i.test(name)));
  runtimeFilesById.set(entry.modelId, { root: runtimeRoot, files });
}

const publicRegistry = {
  schemaVersion: privateRegistry.schemaVersion,
  defaultModelId: privateRegistry.defaultModelId,
  models: privateRegistry.models.map(({ privateRuntime: _privateRuntime, ...entry }) => entry),
  notice: "运行时私有路径只保留在服务器端，不返回浏览器，也不进入语言模型上下文。",
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".moc": "application/octet-stream",
  ".moc3": "application/octet-stream",
  ".mtn": "text/plain; charset=utf-8",
};

function send(response, status, body, contentType = "text/plain; charset=utf-8") {
  response.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-store" });
  response.end(body);
}

async function buildLegacyStageModel(entry) {
  const { root: modelRoot, files } = runtimeFilesById.get(entry.modelId);
  const original = JSON.parse(await readFile(path.join(modelRoot, entry.privateRuntime.modelFile), "utf8"));
  const motionFiles = [...files].filter((name) => name.endsWith(".mtn")).sort();
  const expressionFiles = [...files].filter((name) => name.endsWith(".exp.json")).sort();
  return {
    ...original,
    motions: Object.fromEntries(motionFiles.map((filename) => [filename.replace(/\.mtn$/, ""), [{ file: filename }]])),
    expressions: expressionFiles.map((filename) => ({ name: filename.replace(/\.exp\.json$/, ""), file: filename })),
  };
}

async function serveFile(response, filePath) {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return send(response, 404, "Not found");
    const bytes = await readFile(filePath);
    send(response, 200, bytes, mimeTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream");
  } catch {
    send(response, 404, "Not found");
  }
}

function privateManifest(entry) {
  const runtime = entry.privateRuntime;
  return {
    modelId: entry.modelId,
    modelUrl: `/private-model/${entry.modelId}/stage.model.json`,
    cubism2CoreUrl: runtime.cubism2CoreUrl,
    cubismCoreUrl: runtime.cubismCoreUrl,
    modelLabel: entry.displayName,
    runtimeFamily: entry.runtimeFamily,
    licenseState: entry.auditState === "redistributable_asset" ? "redistributable" : entry.auditState,
  };
}

async function serveThumbnail(response, modelId) {
  const screenshot = path.join(root, "docs", "models", `${modelId}.png`);
  try {
    if ((await stat(screenshot)).isFile()) return serveFile(response, screenshot);
  } catch {
    // 首次验收前使用纹理占位，验收后自动使用真实加载截图。
  }
  const entry = modelById.get(modelId);
  if (!entry) return send(response, 404, "Not found");
  const runtime = runtimeFilesById.get(modelId);
  const textures = [...runtime.files].filter((name) => /^texture_.*\.png$/i.test(name)).sort();
  const texture = textures[textures.length - 1];
  return texture ? serveFile(response, path.join(runtime.root, texture)) : send(response, 404, "Not found");
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "127.0.0.1"}`);
  if (url.pathname === "/api/runtime-config") {
    return send(response, 200, JSON.stringify({
      registry: publicRegistry,
      initialModelId: publicRegistry.defaultModelId,
      privateModelConfigured: true,
    }), mimeTypes[".json"]);
  }
  if (url.pathname === "/api/health") {
    return send(response, 200, JSON.stringify({
      status: "ok",
      releaseId: runtimeVersion.releaseId,
      models: publicRegistry.models.length,
      hitAreas: runtimeVersion.hitAreas,
    }), mimeTypes[".json"]);
  }
  if (url.pathname === "/api/model-registry") {
    return send(response, 200, JSON.stringify(publicRegistry), mimeTypes[".json"]);
  }
  const manifestMatch = url.pathname.match(/^\/api\/models\/(anon-model-0[1-4])\/manifest$/);
  if (manifestMatch) {
    const entry = modelById.get(manifestMatch[1]);
    return entry
      ? send(response, 200, JSON.stringify(privateManifest(entry)), mimeTypes[".json"])
      : send(response, 404, "Not found");
  }
  const privateMatch = url.pathname.match(/^\/private-model\/(anon-model-0[1-4])\/([^/]+)$/);
  if (privateMatch) {
    const [, modelId, encodedFilename] = privateMatch;
    const entry = modelById.get(modelId);
    const runtime = runtimeFilesById.get(modelId);
    const filename = decodeURIComponent(encodedFilename);
    if (!entry || !runtime || path.basename(filename) !== filename) return send(response, 403, "Forbidden");
    if (filename === "stage.model.json" && modelId === "anon-model-01") {
      return send(response, 200, JSON.stringify(await buildLegacyStageModel(entry)), mimeTypes[".json"]);
    }
    if (!runtime.files.has(filename)) return send(response, 403, "Forbidden");
    return serveFile(response, path.join(runtime.root, filename));
  }
  const thumbnailMatch = url.pathname.match(/^\/private-thumbnails\/(anon-model-0[1-4])\.png$/);
  if (thumbnailMatch) return serveThumbnail(response, thumbnailMatch[1]);
  const modelConfigMatch = url.pathname.match(/^\/config\/models\/(anon-model-0[1-4])\/(inventory|semantic-map|hit-areas|capability-matrix|audit-summary)\.json$/);
  if (modelConfigMatch) {
    return serveFile(response, path.join(root, "config", "models", modelConfigMatch[1], `${modelConfigMatch[2]}.json`));
  }
  if (url.pathname.startsWith("/config/")) {
    const filename = path.basename(url.pathname);
    if (!new Set(["anon-event313.semantic-map.json", "inventory.json", "model-registry.example.json"]).has(filename)) {
      return send(response, 403, "Forbidden");
    }
    return serveFile(response, path.join(root, "config", filename));
  }
  const relative = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  const resolved = path.resolve(buildRoot, relative);
  if (!resolved.startsWith(`${buildRoot}${path.sep}`) && resolved !== path.join(buildRoot, "index.html")) return send(response, 403, "Forbidden");
  return serveFile(response, resolved);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Anon Live2D Stage: http://127.0.0.1:${port}`);
  console.log("Four private model archives are streamed locally; absolute paths are never returned to the browser.");
});
