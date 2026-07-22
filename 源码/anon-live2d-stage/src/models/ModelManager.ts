import { ActionLibrary } from "../action-library/ActionLibrary";
import type { ModelPlayerFactory } from "./ModelLoaderFactory";
import { ModelRegistry, type ModelResourceLoader } from "./ModelRegistry";
import { StageSupervisor } from "../supervisor/StageSupervisor";
import type {
  DiagnosticEvent,
  ModelRegistryEntry,
  ModelResourceBundle,
  ModelSwitchResult,
  ModelSwitchSource,
  ModelSwitchState,
  StagePlayer,
} from "../protocol/types";

export interface ActiveModelRuntime {
  entry: ModelRegistryEntry;
  resource: ModelResourceBundle;
  player: StagePlayer;
  library: ActionLibrary;
  layer: HTMLElement;
}

export interface ModelRuntimeStatus {
  modelId: string;
  state: "available" | "active" | "loading" | "failed" | "disabled";
  lastLoadMs: number | null;
  lastError: string | null;
  successfulLoads: number;
  failedLoads: number;
}

export interface ModelManagerOptions {
  stack: HTMLElement;
  registry: ModelRegistry;
  resourceLoader: ModelResourceLoader;
  playerFactory: ModelPlayerFactory;
  supervisor: StageSupervisor;
  active: ActiveModelRuntime;
  loadTimeoutMs?: number;
  transitionMs?: number;
  now?: () => number;
  persistSelection?: (modelId: string) => void;
  onDiagnosticEvent?: (event: DiagnosticEvent) => void;
  onSwitchStateChange?: (state: ModelSwitchState) => void;
  initializeLibrary?: (modelId: string, library: ActionLibrary) => void;
}

const initialSwitchState = (): ModelSwitchState => ({
  requestId: 0,
  phase: "idle",
  fromModelId: null,
  targetModelId: null,
  latest: true,
  startedAt: null,
  elapsedMs: null,
  loaderType: null,
  atomicStage: "none",
  fallbackKept: false,
  error: null,
});

export class ModelManager {
  private active: ActiveModelRuntime;
  private latestRequestId = 0;
  private switchState = initialSwitchState();
  private readonly statuses = new Map<string, ModelRuntimeStatus>();
  private readonly pending = new Map<number, { controller: AbortController; player?: StagePlayer; layer?: HTMLElement }>();
  private destroyed = false;

  constructor(private readonly options: ModelManagerOptions) {
    this.active = options.active;
    for (const entry of options.registry.list()) {
      this.statuses.set(entry.modelId, {
        modelId: entry.modelId,
        state: entry.enabled ? "available" : "disabled",
        lastLoadMs: null,
        lastError: entry.unavailableReason ?? null,
        successfulLoads: 0,
        failedLoads: 0,
      });
    }
    const activeStatus = this.statuses.get(this.active.entry.modelId);
    if (activeStatus) activeStatus.state = "active";
  }

  listModels(): ModelRegistryEntry[] {
    return this.options.registry.list();
  }

  getActiveModelId(): string {
    return this.active.entry.modelId;
  }

  getActiveResource(): ModelResourceBundle {
    return this.active.resource;
  }

  getModelStatus(modelId: string): ModelRuntimeStatus | null {
    const status = this.statuses.get(modelId);
    return status ? { ...status } : null;
  }

  getSwitchState(): ModelSwitchState {
    return { ...this.switchState };
  }

  async switchModel(targetModelId: string, options: { source: ModelSwitchSource }): Promise<ModelSwitchResult> {
    const startedAt = this.now();
    const requestId = ++this.latestRequestId;
    if (this.destroyed) return this.result(false, "failed", requestId, targetModelId, startedAt, true, "舞台已销毁");
    if (!options || (options.source !== "user" && options.source !== "host-setting")) {
      return this.result(false, "failed", requestId, targetModelId, startedAt, true, "模型切换只接受用户或宿主设置调用");
    }
    const target = this.options.registry.get(targetModelId);
    if (!target || !target.enabled) {
      const error = target?.unavailableReason ?? `模型不存在或不可用：${targetModelId}`;
      this.publish({
        requestId,
        phase: "failed",
        fromModelId: this.active.entry.modelId,
        targetModelId,
        latest: true,
        startedAt,
        elapsedMs: this.now() - startedAt,
        loaderType: target?.runtimeFamily ?? null,
        atomicStage: "none",
        fallbackKept: true,
        error,
      });
      return this.result(false, "failed", requestId, targetModelId, startedAt, true, error);
    }
    if (targetModelId === this.active.entry.modelId) {
      this.publish({
        requestId,
        phase: "noop",
        fromModelId: this.active.entry.modelId,
        targetModelId,
        latest: true,
        startedAt,
        elapsedMs: this.now() - startedAt,
        loaderType: target.runtimeFamily,
        atomicStage: "none",
        fallbackKept: true,
        error: null,
      });
      return this.result(true, "noop", requestId, targetModelId, startedAt, true);
    }

    for (const [pendingId, pending] of this.pending) {
      if (pendingId < requestId) pending.controller.abort(`superseded-by-${requestId}`);
    }
    const controller = new AbortController();
    this.pending.set(requestId, { controller });
    const fromModelId = this.active.entry.modelId;
    this.publish({
      requestId,
      phase: "loading",
      fromModelId,
      targetModelId,
      latest: true,
      startedAt,
      elapsedMs: null,
      loaderType: target.runtimeFamily,
      atomicStage: "loading-hidden",
      fallbackKept: true,
      error: null,
    });
    this.updateStatus(targetModelId, { state: "loading", lastError: null });
    await this.options.supervisor.prepareModelSwitch(targetModelId);

    let layer: HTMLElement | undefined;
    let player: StagePlayer | undefined;
    try {
      const resource = await this.withTimeout(
        this.options.resourceLoader.load(target, controller.signal),
        this.options.loadTimeoutMs ?? 30_000,
        controller,
        `模型资源加载超时：${targetModelId}`,
      );
      if (!this.isLatest(requestId)) throw new Error("stale-model-load");
      layer = this.createLayer(targetModelId);
      player = this.options.playerFactory.create(layer, target.runtimeFamily);
      this.pending.set(requestId, { controller, player, layer });
      await this.withTimeout(
        player.load(resource.manifest),
        this.options.loadTimeoutMs ?? 30_000,
        controller,
        `模型渲染加载超时：${targetModelId}`,
      );
      this.assertPlayerHealthy(player, targetModelId);
      if (!this.isLatest(requestId)) throw new Error("stale-model-load");
      this.publish({ ...this.switchState, requestId, phase: "swapping", atomicStage: "health-checked", latest: true });

      const library = new ActionLibrary(resource.semanticMap.actions);
      this.options.initializeLibrary?.(targetModelId, library);
      const previous = this.active;
      this.options.supervisor.completeModelSwitch(
        player,
        library,
        targetModelId,
        resource.semanticMap.standardSemantics,
        resource.semanticMap.safeFallback,
      );
      this.active = { entry: target, resource, player, library, layer };
      layer.classList.remove("loading");
      layer.classList.add("active");
      previous.layer.classList.remove("active");
      previous.layer.classList.add("retiring");
      this.publish({ ...this.switchState, requestId, phase: "swapping", atomicStage: "rebound", latest: true });
      await this.delay(this.options.transitionMs ?? 180);
      previous.player.destroy();
      previous.layer.remove();
      this.emit("model.switch.old-player-destroyed", { requestId, modelId: previous.entry.modelId });
      const elapsedMs = this.now() - startedAt;
      this.updateStatus(previous.entry.modelId, { state: "available" });
      const status = this.statuses.get(targetModelId)!;
      this.updateStatus(targetModelId, {
        state: "active",
        lastLoadMs: elapsedMs,
        lastError: null,
        successfulLoads: status.successfulLoads + 1,
      });
      this.options.persistSelection?.(targetModelId);
      this.publish({
        requestId,
        phase: "succeeded",
        fromModelId,
        targetModelId,
        latest: true,
        startedAt,
        elapsedMs,
        loaderType: target.runtimeFamily,
        atomicStage: "old-destroyed",
        fallbackKept: false,
        error: null,
      });
      return this.result(true, "succeeded", requestId, targetModelId, startedAt, false);
    } catch (caught) {
      const abortReason = String(controller.signal.reason ?? "");
      const stale = !this.isLatest(requestId)
        || String(caught).includes("stale-model-load")
        || abortReason.startsWith("superseded-by-")
        || abortReason === "stage-destroyed";
      try { player?.destroy(); } catch { /* 清理失败不会覆盖原错误。 */ }
      layer?.remove();
      this.pending.delete(requestId);
      const error = stale ? "切换请求已被更新选择取消" : String(caught);
      if (stale) {
        this.emit("model.switch.cancelled-stale", { requestId, targetModelId, latestRequestId: this.latestRequestId });
        return this.result(false, "cancelled", requestId, targetModelId, startedAt, true, error);
      }
      const status = this.statuses.get(targetModelId)!;
      this.updateStatus(targetModelId, {
        state: "failed",
        lastLoadMs: this.now() - startedAt,
        lastError: error,
        failedLoads: status.failedLoads + 1,
      });
      this.options.supervisor.cancelModelSwitch(targetModelId, error);
      this.publish({
        requestId,
        phase: "failed",
        fromModelId,
        targetModelId,
        latest: true,
        startedAt,
        elapsedMs: this.now() - startedAt,
        loaderType: target.runtimeFamily,
        atomicStage: "none",
        fallbackKept: true,
        error,
      });
      return this.result(false, "failed", requestId, targetModelId, startedAt, true, error);
    } finally {
      this.pending.delete(requestId);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.latestRequestId += 1;
    for (const pending of this.pending.values()) {
      pending.controller.abort("stage-destroyed");
      try { pending.player?.destroy(); } catch { /* 最终清理继续。 */ }
      pending.layer?.remove();
    }
    this.pending.clear();
    this.options.supervisor.destroy();
  }

  private assertPlayerHealthy(player: StagePlayer, modelId: string): void {
    const runtime = player.getPoseDiagnostics?.().runtime;
    const textures = runtime?.texturesValid;
    if (Array.isArray(textures) && (textures.length === 0 || textures.some((valid) => valid !== true))) {
      throw new Error(`${modelId} 贴图未全部就绪`);
    }
  }

  private createLayer(modelId: string): HTMLElement {
    const layer = this.options.stack.ownerDocument.createElement("div");
    layer.className = "anon-live2d-model-layer loading";
    layer.dataset.modelId = modelId;
    this.options.stack.appendChild(layer);
    return layer;
  }

  private isLatest(requestId: number): boolean {
    return !this.destroyed && requestId === this.latestRequestId;
  }

  private now(): number {
    return (this.options.now ?? (() => Date.now()))();
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, controller: AbortController, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const handle = setTimeout(() => {
        controller.abort(message);
        reject(new Error(message));
      }, ms);
      promise.then(
        (value) => { clearTimeout(handle); resolve(value); },
        (error) => { clearTimeout(handle); reject(error); },
      );
    });
  }

  private publish(state: ModelSwitchState): void {
    this.switchState = { ...state };
    this.options.onSwitchStateChange?.(this.getSwitchState());
    this.emit(`model.switch.${state.phase}`, {
      requestId: state.requestId,
      fromModelId: state.fromModelId,
      targetModelId: state.targetModelId,
      latest: state.latest,
      elapsedMs: state.elapsedMs,
      loaderType: state.loaderType,
      atomicStage: state.atomicStage,
      fallbackKept: state.fallbackKept,
      error: state.error,
    });
  }

  private emit(type: string, detail: Record<string, unknown>): void {
    this.options.onDiagnosticEvent?.({ at: this.now(), type, detail });
  }

  private updateStatus(modelId: string, patch: Partial<ModelRuntimeStatus>): void {
    const current = this.statuses.get(modelId);
    if (current) this.statuses.set(modelId, { ...current, ...patch });
  }

  private result(
    ok: boolean,
    phase: ModelSwitchResult["phase"],
    requestId: number,
    targetModelId: string,
    startedAt: number,
    fallbackKept: boolean,
    error?: string,
  ): ModelSwitchResult {
    return {
      ok,
      phase,
      requestId,
      activeModelId: this.active.entry.modelId,
      targetModelId,
      elapsedMs: this.now() - startedAt,
      fallbackKept,
      ...(error ? { error } : {}),
    };
  }
}
