import { mountAnonLive2DStage, type AnonLive2DStageController } from "../src";
import type {
  ActionDefinition,
  DiagnosticEvent,
  ModelRegistryEntry,
  ModelSwitchState,
  PerformanceIntent,
  RuntimeConfig,
  StageState,
} from "../src";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_DIAGNOSTICS = 100;
const diagnostics: DiagnosticEvent[] = [];
const modelDetails = new Map<string, {
  inventory: any;
  capabilityMatrix: any;
  hitAreas: any;
  audit: any;
}>();
let controller: AnonLive2DStageController;
let manualLocked = false;
let latestSwitch: ModelSwitchState | null = null;

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function renderState(state: StageState) {
  $("#current-summary").innerHTML = [
    ["模型", state.activeModelId ?? "—"],
    ["阶段", state.phase],
    ["心境", `${state.mood} · ${state.moodIntensity.toFixed(2)}`],
    ["动作", state.currentActionId ?? "—"],
    ["语义", state.currentSemanticId ?? "—"],
    ["降级", state.lastDegraded ? state.lastDegradeReason ?? "是" : "否"],
    ["表情", state.currentExpressionId],
    ["点击", state.lastHitArea ?? "—"],
  ].map(([label, value]) => `<div class="metric"><small>${label}</small><strong>${escapeHtml(String(value))}</strong></div>`).join("");
  $("#current-json").textContent = JSON.stringify(state, null, 2);
}

function renderDiagnostics() {
  $("#diagnostic-log").innerHTML = diagnostics.slice(-MAX_DIAGNOSTICS).reverse().map((event) => {
    const time = new Date(event.at).toLocaleTimeString("zh-CN", { hour12: false });
    return `<li><time>${time}</time><code>${event.type} ${escapeHtml(JSON.stringify(event.detail))}</code></li>`;
  }).join("");
}

function record(event: DiagnosticEvent) {
  diagnostics.push(event);
  if (diagnostics.length > MAX_DIAGNOSTICS) diagnostics.splice(0, diagnostics.length - MAX_DIAGNOSTICS);
  renderDiagnostics();
}

function intent(overrides: Partial<PerformanceIntent> = {}): PerformanceIntent {
  return {
    schemaVersion: "anon.performance-intent/v1",
    utteranceId: `preview-${Date.now()}`,
    emotion: "happy",
    intensity: 0.68,
    suggestedMotion: "anon_happy_small",
    suggestedExpression: "smile02",
    semanticTags: ["happy", "friendly"],
    priority: "ordinary",
    allowBodyText: true,
    ...overrides,
  };
}

async function runScenario(id: string) {
  const result = $("#scenario-result");
  result.textContent = `场景 ${id} 执行中…`;
  if (id === "A") {
    const utteranceId = `two-stage-${Date.now()}`;
    controller.beginTurn(utteranceId);
    await delay(350);
    controller.markThinking(utteranceId);
    await delay(350);
    const accepted = await controller.submitPerformanceIntent(intent({ utteranceId }));
    const bodyAllowed = controller.assertBodyTextAllowed(utteranceId);
    result.textContent = `A：结构化意图 ${accepted ? "已接受" : "失败"}；首段正文 ${bodyAllowed ? "已放行" : "被拦截"}。`;
  } else if (id === "B") {
    const accepted = await controller.submitPerformanceIntent(intent({
      utteranceId: `conflict-${Date.now()}`,
      emotion: "sad",
      suggestedMotion: "anon_sad_close",
      suggestedExpression: "cry01",
      semanticTags: ["cry", "celebrate"],
    }));
    result.textContent = `B：冲突意图${accepted ? "已由本地规则接受并降级" : "被拒绝"}，应看到 thinking 安全动作。`;
  } else if (id === "C") {
    await controller.performAction("thinking03", "ordinary");
    await delay(280);
    await controller.performAction("surprised01", "system");
    result.textContent = "C：system 优先级已抢占普通 thinking03。";
  } else if (id === "D") {
    await controller.performAction("kime01", "system");
    await controller.performAction("smile01", "ordinary");
    await controller.performAction("smile03", "ordinary");
    result.textContent = "D：阻塞期间 smile01 已被 smile03 覆盖；诊断中只保留最新 pending。";
  } else if (id === "E") {
    await controller.noteQuietRound();
    await controller.noteQuietRound();
    await controller.noteQuietRound();
    result.textContent = "E：第三轮安静回合已触发 cadence 动作，并将计数归零。";
  } else if (id === "F") {
    await controller.performAction("idle01", "ordinary");
    result.textContent = "F：已直接演示两分钟无交互后使用的可中断 idle01。";
  } else if (id === "G") {
    await controller.submitPerformanceIntent(intent({
      utteranceId: `expression-${Date.now()}`,
      emotion: "shy",
      suggestedMotion: "anon_shy_avoid",
      suggestedExpression: "shame02",
    }));
    result.textContent = "G：临时 shame02 已设置；约 30 秒后将按届时心境回到基线。";
  } else if (id === "H") {
    controller.setVisible(false);
    await delay(900);
    controller.setVisible(true);
    result.textContent = "H：已模拟隐藏/恢复；隐藏期队列被丢弃，没有追赶播放。";
  } else if (id === "I") {
    await controller.triggerHit("头");
    await delay(220);
    await controller.triggerHit("双臂");
    await delay(220);
    await controller.triggerHit("上半身");
    await delay(220);
    await controller.triggerHit("下半身");
    result.textContent = "I：头、双臂、上半身、下半身已分别解析；每次只产生一次区域事件。";
  }
}

function renderActions(actions: ActionDefinition[], totalExpressions: number) {
  $("#library-eyebrow").textContent = `${controller.getActiveModelId().toUpperCase()} / MODEL-SPECIFIC ARCHIVE`;
  $("#library-stats").textContent = `${actions.length} 个动作 · ${totalExpressions} 个表情 · ★ 仅保存到当前 modelId`;
  $("#action-list").innerHTML = actions.map((action) => `
    <article class="action-row" data-action-id="${escapeHtml(action.id)}">
      <div class="action-copy"><strong>${escapeHtml(action.label)}</strong><small>${escapeHtml(action.id)} · ${action.mood} · ${(action.durationMs / 1000).toFixed(1)}s</small></div>
      <div class="action-buttons"><button data-favorite="${escapeHtml(action.id)}" title="收藏">☆</button><button data-preview="${escapeHtml(action.id)}" title="预览">▶</button></div>
    </article>`).join("");
}

async function fetchModelDetails(entry: ModelRegistryEntry) {
  const existing = modelDetails.get(entry.modelId);
  if (existing) return existing;
  const [inventory, capabilityMatrix, hitAreas, audit] = await Promise.all([
    fetch(entry.inventoryUrl).then((response) => response.json()),
    fetch(entry.capabilityMatrixUrl).then((response) => response.json()),
    fetch(entry.hitAreasUrl).then((response) => response.json()),
    fetch(entry.auditUrl).then((response) => response.json()),
  ]);
  const details = { inventory, capabilityMatrix, hitAreas, audit };
  modelDetails.set(entry.modelId, details);
  return details;
}

async function renderActiveModelDetails() {
  const entry = controller.listModels().find((candidate) => candidate.modelId === controller.getActiveModelId())!;
  const details = await fetchModelDetails(entry);
  $("#active-model-summary").innerHTML = `
    <img src="${entry.thumbnailUrl}" alt="${escapeHtml(entry.displayName)} 真实加载缩略图">
    <h3>${escapeHtml(entry.displayName)}</h3>
    <p>${entry.modelId} · ${entry.runtimeFamily}</p>
    <p>${entry.capabilities.motions} 动作 / ${entry.capabilities.expressions} 表情 / ${(entry.capabilities.coverage * 100).toFixed(0)}% 标准语义覆盖</p>
    <p>审计：${entry.auditState}</p>`;
  $("#model-capabilities").textContent = JSON.stringify({
    counts: details.inventory.counts,
    standardSemantics: details.capabilityMatrix.standardSemantics,
    supportedSemantics: details.capabilityMatrix.supportedSemantics,
    safeFallback: details.capabilityMatrix.safeFallback,
    rows: details.capabilityMatrix.rows,
  }, null, 2);
  $("#model-audit").textContent = JSON.stringify({
    hitAreas: details.hitAreas,
    audit: details.audit,
    runtimeStatus: controller.getModelStatus(entry.modelId),
    lastSwitch: controller.getModelSwitchState(),
  }, null, 2);
  const expressions = details.inventory.expressions ?? [];
  $("#expression-list").innerHTML = expressions.map((expression: any) => `
    <button class="expression-chip" data-expression="${escapeHtml(expression.id)}"><span>${escapeHtml(expression.id)}</span><span>${expression.parameterCount ?? "?"} 参数 · 预览</span></button>`).join("");
  renderActions(controller.searchActions(), expressions.length);
}

function renderModelCards() {
  const activeId = controller.getActiveModelId();
  const loadingId = latestSwitch?.phase === "loading" || latestSwitch?.phase === "swapping" ? latestSwitch.targetModelId : null;
  $("#model-grid").innerHTML = controller.listModels().map((entry) => {
    const selected = entry.modelId === activeId;
    const status = controller.getModelStatus(entry.modelId);
    return `<button class="model-card${selected ? " selected" : ""}${loadingId === entry.modelId ? " loading" : ""}" data-model-id="${entry.modelId}" ${entry.enabled ? "" : "disabled"}>
      <img src="${entry.thumbnailUrl}" alt="${escapeHtml(entry.displayName)}">
      <span><strong>${escapeHtml(entry.displayName)}${selected ? " · 当前" : ""}</strong>
      <small>${entry.capabilities.motions} 动作 / ${entry.capabilities.expressions} 表情 / ${(entry.capabilities.coverage * 100).toFixed(0)}% 语义覆盖</small>
      <small class="audit-badge">${entry.auditState} · ${status?.state ?? "unknown"}</small></span>
    </button>`;
  }).join("");
}

function renderSwitchState(state: ModelSwitchState) {
  latestSwitch = state;
  $("#switch-summary").textContent = state.phase === "idle"
    ? "尚未切换"
    : `#${state.requestId} ${state.fromModelId ?? "—"} → ${state.targetModelId ?? "—"} · ${state.phase} · ${state.elapsedMs ?? "…"} ms${state.fallbackKept ? " · 旧模型保留" : ""}${state.error ? ` · ${state.error}` : ""}`;
  renderModelCards();
}

async function switchToModel(modelId: string) {
  const result = await controller.switchModel(modelId, { source: "user" });
  const entry = controller.listModels().find((candidate) => candidate.modelId === controller.getActiveModelId())!;
  const status = $("#model-status");
  status.textContent = result.ok ? `${entry.displayName} 已加载` : `切换失败 · ${entry.displayName} 保留`;
  status.className = result.ok ? "status-pill ready" : "status-pill error";
  renderModelCards();
  await renderActiveModelDetails();
  return result;
}

async function bootstrap() {
  const runtime = await fetch("/api/runtime-config").then((response) => response.json()) as RuntimeConfig;
  if (!runtime.registry) throw new Error("私有预览没有返回四模型注册表");
  controller = await mountAnonLive2DStage($("#live2d-stage"), {
    registry: runtime.registry,
    initialModelId: undefined,
    onStateChange: renderState,
    onDiagnosticEvent: record,
    onModelSwitchStateChange: renderSwitchState,
  });
  renderState(controller.getState());
  const modelStatus = $("#model-status");
  const active = controller.listModels().find((entry) => entry.modelId === controller.getActiveModelId())!;
  if (controller.ready) {
    modelStatus.textContent = `${active.displayName} 已加载`;
    modelStatus.className = "status-pill ready";
  } else {
    modelStatus.textContent = "模型降级模式";
    modelStatus.className = "status-pill error";
    $("#fallback-note").hidden = false;
    record({ at: Date.now(), type: "preview.fallback-visible", detail: { error: controller.loadError } });
  }
  renderModelCards();
  renderSwitchState(controller.getModelSwitchState());
  await renderActiveModelDetails();

  $("#model-selector-toggle").addEventListener("click", () => {
    const selector = $("#model-selector") as HTMLDivElement;
    selector.hidden = !selector.hidden;
  });
  $("#model-grid").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-model-id]");
    if (button) void switchToModel(button.dataset.modelId!);
  });
  $("#batch-switch").addEventListener("click", async () => {
    const sequence = ["anon-model-01", "anon-model-02", "anon-model-03", "anon-model-04", "anon-model-01"];
    for (const modelId of sequence) await switchToModel(modelId);
  });
  $("#scenario-grid").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-scenario]");
    if (button) void runScenario(button.dataset.scenario!);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-hit]").forEach((button) => {
    button.addEventListener("click", () => void controller.triggerHit(
      button.dataset.hit as "头" | "双臂" | "上半身" | "下半身",
    ));
  });
  $("#action-list").addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!target) return;
    if (target.dataset.preview) void controller.previewAction(target.dataset.preview);
    if (target.dataset.favorite) {
      const active = !target.classList.contains("active");
      controller.setFavorite(target.dataset.favorite, active);
      target.classList.toggle("active", active);
      target.textContent = active ? "★" : "☆";
    }
  });
  $("#expression-list").addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-expression]");
    if (target) void controller.previewExpression(target.dataset.expression!);
  });
  $("#action-search").addEventListener("input", async (event) => {
    const text = (event.target as HTMLInputElement).value;
    const details = await fetchModelDetails(controller.listModels().find((entry) => entry.modelId === controller.getActiveModelId())!);
    renderActions(controller.searchActions({ text }), details.inventory.expressions?.length ?? 0);
  });
  $("#manual-lock").addEventListener("click", () => {
    manualLocked = !manualLocked;
    controller.setManualLock(manualLocked);
    $("#manual-lock").textContent = manualLocked ? "解锁" : "锁定";
  });
  $("#stop-action").addEventListener("click", () => void controller.stop());
  $("#clear-diagnostics").addEventListener("click", () => { diagnostics.length = 0; renderDiagnostics(); });
  (window as any).__anonStage = {
    controller,
    diagnostics,
    modelDetails,
    switchToModel,
    runScenario,
  };
}

bootstrap().catch((error) => {
  $("#model-status").textContent = "预览启动失败";
  $("#model-status").className = "status-pill error";
  $("#fallback-note").hidden = false;
  record({ at: Date.now(), type: "preview.bootstrap.failed", detail: { error: String(error) } });
});
