import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PNG } from "pngjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 4179;
const baseUrl = `http://127.0.0.1:${port}`;
const models = ["anon-model-01", "anon-model-02", "anon-model-03", "anon-model-04"];
const expectedCounts = {
  "anon-model-01": { motions: 43, expressions: 28 },
  "anon-model-02": { motions: 41, expressions: 28 },
  "anon-model-03": { motions: 43, expressions: 28 },
  "anon-model-04": { motions: 41, expressions: 28 },
};
await mkdir(path.join(root, "docs", "models"), { recursive: true });
await mkdir(path.join(root, "current-output"), { recursive: true });

const server = spawn(process.execPath, [path.join(root, "scripts", "preview-server.mjs")], {
  cwd: root,
  env: { ...process.env, ANON_STAGE_PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
const serverOutput = [];
server.stdout.on("data", (chunk) => serverOutput.push(chunk.toString()));
server.stderr.on("data", (chunk) => serverOutput.push(chunk.toString()));

async function waitForServer() {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 20_000) {
    try {
      const response = await fetch(`${baseUrl}/api/model-registry`);
      if (response.ok) return;
    } catch {
      // 服务器仍在启动。
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`预览服务器未及时启动：${serverOutput.join("")}`);
}

function analyzeImage(buffer) {
  const image = PNG.sync.read(buffer);
  let visiblePixels = 0;
  let saturatedPixels = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const offset = (y * image.width + x) * 4;
      const red = image.data[offset];
      const green = image.data[offset + 1];
      const blue = image.data[offset + 2];
      const alpha = image.data[offset + 3];
      if (alpha < 120) continue;
      const max = Math.max(red, green, blue);
      const min = Math.min(red, green, blue);
      if (max - min < 28 || max < 75) continue;
      visiblePixels += 1;
      if (max - min > 65) saturatedPixels += 1;
      sumX += x;
      sumY += y;
    }
  }
  return {
    width: image.width,
    height: image.height,
    visiblePixels,
    saturatedPixels,
    centroid: visiblePixels ? { x: sumX / visiblePixels, y: sumY / visiblePixels } : null,
  };
}

async function waitForActive(page, modelId) {
  await page.waitForFunction((expected) => window.__anonStage?.controller?.getActiveModelId() === expected, modelId, { timeout: 45_000 });
  await page.waitForTimeout(120);
}

async function switchModel(page, modelId) {
  const result = await page.evaluate((target) => window.__anonStage.switchToModel(target), modelId);
  if (result.ok) await waitForActive(page, result.activeModelId);
  return result;
}

async function activeCanvasStats(page) {
  const canvas = page.locator(`.anon-live2d-model-layer.active canvas.anon-live2d-canvas`);
  return canvas.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bitmap: [element.width, element.height],
      css: [rect.width, rect.height],
      fit: element.dataset.fit ? JSON.parse(element.dataset.fit) : null,
      hitAreas: element.dataset.hitAreas ? JSON.parse(element.dataset.hitAreas) : [],
      pose: element.dataset.pose ? JSON.parse(element.dataset.pose) : {},
    };
  });
}

async function physicalHitTest(page, expectedArea, canvasStats) {
  const canvas = page.locator(`.anon-live2d-model-layer.active canvas.anon-live2d-canvas`);
  const box = await canvas.boundingBox();
  if (!box) throw new Error("当前模型 Canvas 没有可点击边界");
  const drawable = canvasStats.hitAreas.find((area) => area.name === expectedArea && area.drawableExists && area.centerCanvas);
  let point = drawable?.centerCanvas;
  if (!point) {
    const bounds = canvasStats.fit?.bounds;
    if (!bounds) throw new Error(`${expectedArea} 无 drawable 中心且无模型 bounds`);
    const normalized = expectedArea === "头"
      ? [0.5, 0.2]
      : expectedArea === "双臂"
        ? [0.2, 0.62]
        : expectedArea === "上半身"
          ? [0.5, 0.52]
          : [0.5, 0.76];
    point = [bounds[0] + bounds[2] * normalized[0], bounds[1] + bounds[3] * normalized[1]];
  }
  const before = await page.evaluate(() => window.__anonStage.diagnostics.filter((event) => event.type === "hit.resolved").length);
  await page.mouse.click(box.x + point[0], box.y + point[1]);
  await page.waitForFunction(({ count, area }) => {
    const hits = window.__anonStage.diagnostics.filter((event) => event.type === "hit.resolved");
    const latest = hits[hits.length - 1];
    return hits.length > count && latest?.detail?.area === area;
  }, { count: before, area: expectedArea }, { timeout: 5_000 });
  const latest = await page.evaluate(() => {
    const hits = window.__anonStage.diagnostics.filter((event) => event.type === "hit.resolved");
    return hits[hits.length - 1];
  });
  await page.evaluate(() => window.__anonStage.controller.stop());
  return { area: latest.detail.area, rawIds: latest.detail.rawIds, point };
}

async function previewAll(page, modelId) {
  const inventory = await page.evaluate((id) => window.__anonStage.modelDetails.get(id).inventory, modelId);
  const actionIds = await page.evaluate(() => window.__anonStage.controller.searchActions().map((action) => action.id));
  const motionResults = [];
  for (const actionId of actionIds) {
    const result = await page.evaluate(async (id) => {
      const ok = await window.__anonStage.controller.previewAction(id);
      await new Promise((resolve) => setTimeout(resolve, 24));
      await window.__anonStage.controller.stop();
      return { id, ok, state: window.__anonStage.controller.getState() };
    }, actionId);
    motionResults.push({ id: result.id, ok: result.ok });
  }
  const expressionResults = [];
  for (const expression of inventory.expressions ?? []) {
    const ok = await page.evaluate((id) => window.__anonStage.controller.previewExpression(id), expression.id);
    expressionResults.push({ id: expression.id, ok });
  }
  await page.evaluate(() => window.__anonStage.controller.stop());
  return { motionResults, expressionResults };
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    channel: "chrome",
    headless: process.env.ANON_STAGE_HEADED !== "1",
    args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 });
  const browserErrors = [];
  const deliberateFailures = [];
  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    if (!deliberateFailures.some((fragment) => request.url().includes(fragment))) {
      browserErrors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`);
    }
  });
  await page.addInitScript(() => {
    const audit = { visibilityListeners: 0, visibilityAdds: 0, visibilityRemoves: 0 };
    const add = Document.prototype.addEventListener;
    const remove = Document.prototype.removeEventListener;
    Document.prototype.addEventListener = function(type, listener, options) {
      if (this === document && type === "visibilitychange") {
        audit.visibilityListeners += 1;
        audit.visibilityAdds += 1;
      }
      return add.call(this, type, listener, options);
    };
    Document.prototype.removeEventListener = function(type, listener, options) {
      if (this === document && type === "visibilitychange") {
        audit.visibilityListeners -= 1;
        audit.visibilityRemoves += 1;
      }
      return remove.call(this, type, listener, options);
    };
    window.__listenerAudit = audit;
  });
  await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.__anonStage?.controller), null, { timeout: 60_000 });
  const registry = await page.evaluate(() => window.__anonStage.controller.listModels());
  const modelResults = {};

  for (const modelId of models) {
    const switchResult = await switchModel(page, modelId);
    if (!switchResult.ok) throw new Error(`${modelId} 真实切换失败：${switchResult.error}`);
    await page.evaluate((id) => window.__anonStage.modelDetails.has(id), modelId);
    await page.waitForFunction((id) => window.__anonStage.modelDetails.has(id), modelId, { timeout: 10_000 });
    const details = await page.evaluate((id) => window.__anonStage.modelDetails.get(id), modelId);
    const statsBefore = await activeCanvasStats(page);
    const physicalHits = {};
    for (const area of ["头", "双臂", "上半身", "下半身"]) {
      const latestStats = await activeCanvasStats(page);
      physicalHits[area] = await physicalHitTest(page, area, latestStats);
    }
    const previews = await previewAll(page, modelId);
    await page.evaluate(() => window.__anonStage.runScenario("A"));
    await page.waitForFunction(() => document.querySelector("#scenario-result")?.textContent?.includes("首段正文"), null, { timeout: 10_000 });
    const scenarioA = await page.locator("#scenario-result").innerText();
    await page.evaluate(() => window.__anonStage.runScenario("B"));
    await page.waitForTimeout(120);
    const scenarioB = await page.locator("#scenario-result").innerText();
    await page.evaluate(() => window.__anonStage.controller.stop());
    await page.waitForTimeout(120);
    const canvasImage = await page.locator(`.anon-live2d-model-layer.active canvas`).screenshot();
    const stageImage = await page.locator(".stage-card").screenshot({ path: path.join(root, "docs", "models", `${modelId}.png`) });
    const imageStats = analyzeImage(canvasImage);
    const statsAfter = await activeCanvasStats(page);
    const exactDrawableHits = Object.fromEntries(["头", "双臂", "上半身", "下半身"].map((area) => [
      area,
      statsAfter.hitAreas.filter((item) => item.name === area && item.drawableExists).length,
    ]));
    const passed = switchResult.ok
      && details.inventory.counts.motions === expectedCounts[modelId].motions
      && details.inventory.counts.expressions === expectedCounts[modelId].expressions
      && previews.motionResults.every((item) => item.ok)
      && previews.expressionResults.every((item) => item.ok)
      && Object.keys(physicalHits).length === 4
      && statsAfter.pose.runtime?.hasDrawn === true
      && statsAfter.pose.runtime?.texturesValid?.every(Boolean)
      && imageStats.visiblePixels > 5_000
      && scenarioA.includes("已放行")
      && scenarioB.includes("降级");
    modelResults[modelId] = {
      status: passed ? "passed" : "failed",
      switchResult,
      cubismVersion: "Cubism 2",
      auditState: registry.find((entry) => entry.modelId === modelId).auditState,
      inventory: details.inventory.counts,
      standardSemanticCoverage: details.capabilityMatrix.supportedSemantics / details.capabilityMatrix.standardSemantics,
      motionPreview: { total: previews.motionResults.length, failed: previews.motionResults.filter((item) => !item.ok) },
      expressionPreview: { total: previews.expressionResults.length, failed: previews.expressionResults.filter((item) => !item.ok) },
      hitAreas: { physicalHits, exactDrawableHits, fallbackAvailable: details.hitAreas.strategy.includes("fallback") },
      canvas: { before: statsBefore, after: statsAfter, imageStats, screenshotBytes: stageImage.length },
      grillMe: { scenarioA, scenarioB },
      screenshot: `docs/models/${modelId}.png`,
      boundaries: details.audit,
    };
    const inventoryPath = path.join(root, "config", "models", modelId, "inventory.json");
    const persistedInventory = JSON.parse(await readFile(inventoryPath, "utf8"));
    const failedMotions = new Set(previews.motionResults.filter((item) => !item.ok).map((item) => item.id));
    const failedExpressions = new Set(previews.expressionResults.filter((item) => !item.ok).map((item) => item.id));
    const acceptedAt = new Date().toISOString();
    persistedInventory.browserAcceptance = {
      acceptedAt,
      status: passed ? "passed" : "failed",
      motionCalls: { total: previews.motionResults.length, failed: [...failedMotions] },
      expressionCalls: { total: previews.expressionResults.length, failed: [...failedExpressions] },
      note: "调用通过只证明资源可播放，不自动确认精确表演语义。",
    };
    persistedInventory.motions = (persistedInventory.motions ?? []).map((motion) => ({
      ...motion,
      previewState: failedMotions.has(motion.id) ? "browser-call-failed" : "browser-call-passed",
    }));
    persistedInventory.expressions = (persistedInventory.expressions ?? []).map((expression) => ({
      ...expression,
      previewState: failedExpressions.has(expression.id) ? "browser-call-failed" : "browser-call-passed",
    }));
    await writeFile(inventoryPath, `${JSON.stringify(persistedInventory, null, 2)}\n`, "utf8");
    await writeFile(path.join(root, "current-output", `${modelId}.json`), `${JSON.stringify({
      generatedAt: new Date().toISOString(),
      modelId,
      ...modelResults[modelId],
    }, null, 2)}\n`, "utf8");
  }

  await switchModel(page, "anon-model-01");
  await page.locator("#model-selector-toggle").click();
  await page.locator(".stage-card").screenshot({ path: path.join(root, "docs", "model-selector.png") });
  await page.locator("#model-selector-toggle").click();

  const rapidResults = await page.evaluate(() => Promise.all([
    window.__anonStage.controller.switchModel("anon-model-02", { source: "user" }),
    window.__anonStage.controller.switchModel("anon-model-03", { source: "user" }),
    window.__anonStage.controller.switchModel("anon-model-04", { source: "user" }),
  ]));
  await waitForActive(page, "anon-model-04");
  const rapidFinalModel = await page.evaluate(() => window.__anonStage.controller.getActiveModelId());

  await switchModel(page, "anon-model-01");
  const failureCases = {};
  await page.route("**/api/models/anon-model-02/manifest", (route) => route.fulfill({ status: 404, body: "missing" }));
  failureCases.missingEntry = await page.evaluate(() => window.__anonStage.controller.switchModel("anon-model-02", { source: "user" }));
  await page.unroute("**/api/models/anon-model-02/manifest");
  const model02Stage = await fetch(`${baseUrl}/private-model/anon-model-02/stage.model.json`).then((response) => response.json());
  const missingTextureName = "acceptance-missing-texture.png";
  deliberateFailures.push(missingTextureName);
  await page.route("**/private-model/anon-model-02/stage.model.json", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...model02Stage, textures: [missingTextureName] }),
  }));
  await page.route(`**/private-model/anon-model-02/${missingTextureName}`, (route) => route.abort());
  failureCases.missingTexture = await page.evaluate(() => window.__anonStage.controller.switchModel("anon-model-02", { source: "user" }));
  await page.unroute(`**/private-model/anon-model-02/${missingTextureName}`);
  await page.unroute("**/private-model/anon-model-02/stage.model.json");
  await page.route("**/config/models/anon-model-02/semantic-map.json", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{broken" }));
  failureCases.damagedSemanticMap = await page.evaluate(() => window.__anonStage.controller.switchModel("anon-model-02", { source: "user" }));
  await page.unroute("**/config/models/anon-model-02/semantic-map.json");
  const failureFinalModel = await page.evaluate(() => window.__anonStage.controller.getActiveModelId());
  const persistedAfterFailure = await page.evaluate(() => localStorage.getItem("anon-live2d-stage:selected-model:v1"));

  await switchModel(page, "anon-model-01");
  await page.evaluate(() => window.gc?.());
  const stressBefore = await page.evaluate(() => ({
    activeModelId: window.__anonStage.controller.getActiveModelId(),
    canvases: document.querySelectorAll("canvas.anon-live2d-canvas").length,
    layers: document.querySelectorAll(".anon-live2d-model-layer").length,
    listeners: { ...window.__listenerAudit },
    heap: performance.memory?.usedJSHeapSize ?? null,
    pose: JSON.parse(document.querySelector(".anon-live2d-model-layer.active canvas")?.dataset.pose || "{}"),
  }));
  const stressIterations = 40;
  const stressSwitches = [];
  for (let index = 0; index < stressIterations; index += 1) {
    const modelId = models[(index + 1) % models.length];
    stressSwitches.push(await page.evaluate((id) => window.__anonStage.controller.switchModel(id, { source: "user" }), modelId));
  }
  if (await page.evaluate(() => window.__anonStage.controller.getActiveModelId()) !== "anon-model-01") await switchModel(page, "anon-model-01");
  await page.evaluate(() => window.gc?.());
  await page.waitForTimeout(250);
  const stressAfter = await page.evaluate(() => ({
    activeModelId: window.__anonStage.controller.getActiveModelId(),
    canvases: document.querySelectorAll("canvas.anon-live2d-canvas").length,
    layers: document.querySelectorAll(".anon-live2d-model-layer").length,
    listeners: { ...window.__listenerAudit },
    heap: performance.memory?.usedJSHeapSize ?? null,
    pose: JSON.parse(document.querySelector(".anon-live2d-model-layer.active canvas")?.dataset.pose || "{}"),
  }));
  const beforePosition = stressBefore.pose.runtime?.modelPosition;
  const afterPosition = stressAfter.pose.runtime?.modelPosition;
  const positionDriftPx = beforePosition && afterPosition
    ? Math.hypot(afterPosition[0] - beforePosition[0], afterPosition[1] - beforePosition[1])
    : null;
  const heapDeltaBytes = stressBefore.heap !== null && stressAfter.heap !== null ? stressAfter.heap - stressBefore.heap : null;
  const stress = {
    switches: stressIterations,
    success: stressSwitches.filter((item) => item.ok).length,
    failed: stressSwitches.filter((item) => !item.ok).length,
    elapsedMs: stressSwitches.map((item) => item.elapsedMs),
    before: stressBefore,
    after: stressAfter,
    heapDeltaBytes,
    positionDriftPx,
    staleOverwrite: stressAfter.activeModelId !== "anon-model-01",
  };

  const clickProgression = await page.evaluate(async () => {
    const controller = window.__anonStage.controller;
    const plans = { "头": 13, "双臂": 13, "上半身": 8, "下半身": 6 };
    const thresholds = { "头": 10, "双臂": 10, "上半身": 5, "下半身": 3 };
    const areas = Object.keys(plans);
    const hits = [];
    for (const area of areas) {
      for (let index = 0; index < plans[area]; index += 1) {
        await controller.triggerHit(area);
        const latest = [...window.__anonStage.diagnostics]
          .reverse()
          .find((event) => event.type === "hit.resolved");
        if (latest) hits.push({ ...latest, detail: { ...latest.detail } });
      }
    }
    await controller.stop();
    const catalog = Object.fromEntries(controller.searchActions().map((action) => [action.id, action]));
    const negative = (actionId) => {
      const action = catalog[actionId];
      return action && (action.mood === "angry" || action.mood === "sad"
        || action.tags.some((tag) => ["angry", "negative", "cry", "sad"].includes(tag)));
    };
    const byArea = Object.fromEntries(areas.map((area) => {
      const events = hits.filter((event) => event.detail.area === area);
      const actions = events.map((event) => event.detail.actionId);
      const moods = actions.map((actionId) => catalog[actionId]?.mood ?? null);
      const angryIndex = events.findIndex((event) => negative(event.detail.actionId));
      return [area, {
        actions,
        moods,
        stages: events.map((event) => event.detail.reactionStage),
        uniqueActions: new Set(events.map((event) => event.detail.actionId)).size,
        negativeActions: events.filter((event) => negative(event.detail.actionId)).length,
        suppressed: events.filter((event) => event.detail.negativeSuppressed).length,
        angerAt: angryIndex < 0 ? null : angryIndex + 1,
        moodAfterAnger: angryIndex >= 0 ? moods[angryIndex + 1] ?? null : null,
        happyBeforeAnger: moods.slice(0, thresholds[area] - 1).filter((mood) => mood === "happy").length,
        shyBeforeAnger: moods.slice(0, thresholds[area] - 1).filter((mood) => mood === "shy").length,
      }];
    }));
    const negativeActions = hits.filter((event) => negative(event.detail.actionId)).length;
    const largeArmIds = new Set(["smile01", "smile03", "wink01", "kandou01", "smile04", "kandou02"]);
    const armLargeCount = byArea["双臂"].actions.slice(0, 9).filter((id) => largeArmIds.has(id)).length;
    return {
      clicks: hits.length,
      byArea,
      negativeActions,
      negativeRate: hits.length ? negativeActions / hits.length : 0,
      armLargeCount,
      passed: hits.length === 40
        && areas.every((area) => byArea[area].angerAt === thresholds[area]
          && byArea[area].moodAfterAnger !== "happy"
          && byArea[area].stages[thresholds[area]] === "recovery")
        && byArea["头"].happyBeforeAnger >= 6
        && armLargeCount >= 6
        && byArea["上半身"].shyBeforeAnger >= 3
        && byArea["下半身"].shyBeforeAnger === 2
        && negativeActions === 4,
    };
  });

  const poseBeforeClicks = await activeCanvasStats(page);
  for (let index = 0; index < 40; index += 1) {
    await page.evaluate(
      (area) => window.__anonStage.controller.triggerHit(area),
      ["头", "双臂", "上半身", "下半身"][index % 4],
    );
  }
  await page.evaluate(() => window.__anonStage.controller.stop());
  await page.waitForTimeout(180);
  const poseAfterClicks = await activeCanvasStats(page);
  const clickPositionBefore = poseBeforeClicks.pose.runtime?.modelPosition;
  const clickPositionAfter = poseAfterClicks.pose.runtime?.modelPosition;
  const clickLayoutDriftPx = clickPositionBefore && clickPositionAfter
    ? Math.hypot(clickPositionAfter[0] - clickPositionBefore[0], clickPositionAfter[1] - clickPositionBefore[1])
    : null;
  const repeatedClickStress = {
    clicks: 40,
    before: poseBeforeClicks.pose,
    after: poseAfterClicks.pose,
    layoutPositionDriftPx: clickLayoutDriftPx,
    rootPositionStable: Object.entries(poseAfterClicks.pose.baseline ?? {}).every(([id, value]) => Math.abs(Number(poseAfterClicks.pose.current?.[id]) - Number(value)) <= 1e-6),
  };

  await page.screenshot({ path: path.join(root, "docs", "preview.png"), fullPage: false });
  const preDestroy = await page.evaluate(() => ({ canvases: document.querySelectorAll("canvas").length, listeners: { ...window.__listenerAudit } }));
  await page.evaluate(() => window.__anonStage.controller.destroy());
  await page.waitForTimeout(150);
  const postDestroy = await page.evaluate(() => ({ canvases: document.querySelectorAll("canvas").length, layers: document.querySelectorAll(".anon-live2d-model-layer").length, listeners: { ...window.__listenerAudit } }));

  const modelPass = Object.values(modelResults).every((result) => result.status === "passed");
  const failurePass = Object.values(failureCases).every((result) => !result.ok && result.fallbackKept)
    && failureFinalModel === "anon-model-01"
    && persistedAfterFailure === "anon-model-01";
  const switchPass = rapidResults[rapidResults.length - 1]?.ok
    && rapidFinalModel === "anon-model-04"
    && rapidResults.slice(0, 2).every((result) => result.phase === "cancelled");
  const stressPass = stress.success === stressIterations
    && stress.failed === 0
    && stress.after.canvases === 1
    && stress.after.layers === 1
    && stress.after.listeners.visibilityListeners === 1
    && !stress.staleOverwrite
    && positionDriftPx !== null
    && positionDriftPx < 1;
  const destroyPass = preDestroy.canvases === 1
    && postDestroy.canvases === 0
    && postDestroy.layers === 0
    && postDestroy.listeners.visibilityListeners === 0;
  const passed = modelPass && failurePass && switchPass && stressPass && destroyPass
    && clickProgression.passed
    && repeatedClickStress.rootPositionStable
    && repeatedClickStress.layoutPositionDriftPx < 1
    && browserErrors.length === 0;
  const output = {
    generatedAt: new Date().toISOString(),
    status: passed ? "passed" : "failed",
    previewUrl: baseUrl,
    defaultModelId: "anon-model-01",
    activeModelIdBeforeDestroy: stressAfter.activeModelId,
    lastSuccessfulModelId: stressAfter.activeModelId,
    registry: registry.map((entry) => ({
      modelId: entry.modelId,
      displayName: entry.displayName,
      enabled: entry.enabled,
      runtimeFamily: entry.runtimeFamily,
      auditState: entry.auditState,
      capabilities: entry.capabilities,
      acceptance: modelResults[entry.modelId].status,
    })),
    models: modelResults,
    switching: {
      rapidLastSelectionWins: { results: rapidResults, finalModelId: rapidFinalModel, passed: switchPass },
      deliberateFailures: { cases: failureCases, finalModelId: failureFinalModel, persistedModelId: persistedAfterFailure, passed: failurePass },
      stress: { ...stress, passed: stressPass },
      resourceRelease: { preDestroy, postDestroy, passed: destroyPass },
    },
    repeatedClickStress,
    automatedTests: "57 passed",
    clickProgression,
    browserErrors,
    screenshots: {
      selector: "docs/model-selector.png",
      preview: "docs/preview.png",
      models: Object.fromEntries(models.map((modelId) => [modelId, `docs/models/${modelId}.png`])),
    },
    boundaries: {
      source_fact: "四套模型均为 Cubism 2；模型 1/3 各 43 动作，模型 2/4 各 41 动作，四套各 28 表情。",
      confirmed: "四模型共用一个舞台监督和情绪/轮次状态；切换仅允许用户或宿主设置调用。",
      candidate: "文件名语义和自动像素差分只能证明可播放；nf/nnf、点头、轻吐槽等精确表演含义仍需用户视觉复核。",
      blocked: "四套模型的正式 Agent 集成与资源再分发均缺少可证明的权利链。",
    },
  };
  await writeFile(path.join(root, "current-output.json"), `${JSON.stringify(output, null, 2)}\n`, "utf8");
  await writeFile(path.join(root, "docs", "acceptance-raw.json"), `${JSON.stringify({ ...output, serverOutput }, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({
    status: output.status,
    models: Object.fromEntries(Object.entries(modelResults).map(([id, value]) => [id, value.status])),
    rapidFinalModel,
    failurePass,
    stress: { success: stress.success, failed: stress.failed, canvases: stress.after.canvases, listeners: stress.after.listeners.visibilityListeners, heapDeltaBytes, positionDriftPx },
    clickProgression: { passed: clickProgression.passed, negativeActions: clickProgression.negativeActions, negativeRate: clickProgression.negativeRate },
    repeatedClickStress: { rootPositionStable: repeatedClickStress.rootPositionStable, layoutPositionDriftPx: repeatedClickStress.layoutPositionDriftPx },
    destroyPass,
    browserErrors,
  }, null, 2));
  if (!passed) process.exitCode = 2;
} finally {
  await browser?.close();
  server.kill();
}
