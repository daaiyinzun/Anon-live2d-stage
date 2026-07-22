import { ActionLibrary, type ActionSearchQuery } from "../action-library/ActionLibrary";
import { chooseGentleAction, isNegativeAction } from "../action-library/actionSafety";
import { AnonModelAdapter } from "../adapter/AnonModelAdapter";
import { MoodEngine, type MoodSnapshot } from "../mood/MoodEngine";
import { validatePerformanceIntent } from "../protocol/validation";
import {
  AUTOMATIC_NEGATIVE_COOLDOWN_MS,
  selectClickAction,
} from "./ClickActionPolicy";
import {
  type ActionDefinition,
  type ActionPriority,
  type ActionRequest,
  type DiagnosticEvent,
  type HitAreaName,
  type PerformanceIntent,
  type StageClock,
  type StagePlayer,
  type StageState,
  type StandardSemanticBinding,
  systemClock,
} from "../protocol/types";

const priorityRank: Record<ActionPriority, number> = { ordinary: 1, high: 2, user: 3, system: 4 };

export interface StageSupervisorOptions {
  player: StagePlayer;
  library: ActionLibrary;
  clock?: StageClock;
  moodSnapshot?: MoodSnapshot;
  expressionResetMs?: number;
  idleDelayMs?: number;
  onStateChange?: (state: StageState) => void;
  onDiagnosticEvent?: (event: DiagnosticEvent) => void;
  semanticBindings?: Record<string, StandardSemanticBinding>;
  safeFallback?: string;
  activeModelId?: string;
}

export class StageSupervisor {
  private readonly clock: StageClock;
  private player: StagePlayer;
  private library: ActionLibrary;
  private adapter: AnonModelAdapter;
  private readonly mood: MoodEngine;
  private readonly expressionResetMs: number;
  private readonly idleDelayMs: number;
  private readonly stateListener?: (state: StageState) => void;
  private readonly diagnosticListener?: (event: DiagnosticEvent) => void;
  private state: StageState = {
    phase: "idle",
    mood: "neutral",
    moodIntensity: 0,
    currentActionId: null,
    currentExpressionId: "default",
    pendingActionId: null,
    manualLock: false,
    visible: true,
    quietRounds: 0,
    acceptedIntentForUtterance: null,
    bodyTextAllowed: false,
    lastError: null,
    activeModelId: null,
    currentSemanticId: null,
    lastDegraded: false,
    lastDegradeReason: null,
    lastHitArea: null,
  };
  private currentRequest: ActionRequest | null = null;
  private pendingRequest: ActionRequest | null = null;
  private actionTimer?: ReturnType<typeof setTimeout>;
  private expressionTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private expressionVersion = 0;
  private actionGeneration = 0;
  private transitionQueue: Promise<void> = Promise.resolve();
  private destroyed = false;
  private unsubscribeHit?: () => void;
  private modelSwitching = false;
  private phaseBeforeModelSwitch: StageState["phase"] = "idle";
  private readonly hitSequenceCounts = new Map<HitAreaName, number>();
  private lastAutomaticNegativeAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: StageSupervisorOptions) {
    this.clock = options.clock ?? systemClock;
    this.player = options.player;
    this.library = options.library;
    this.adapter = new AnonModelAdapter(this.library, options.semanticBindings, options.safeFallback);
    this.mood = new MoodEngine(() => this.clock.now(), options.moodSnapshot);
    this.expressionResetMs = options.expressionResetMs ?? 30_000;
    this.idleDelayMs = options.idleDelayMs ?? 120_000;
    this.stateListener = options.onStateChange;
    this.diagnosticListener = options.onDiagnosticEvent;
    this.state.activeModelId = options.activeModelId ?? null;
    this.bindHitHandler();
    this.armIdleTimer();
  }

  getState(): StageState {
    return { ...this.state };
  }

  getMoodSnapshot(): MoodSnapshot {
    return this.mood.snapshot();
  }

  async prepareModelSwitch(targetModelId: string): Promise<void> {
    if (this.destroyed) return;
    if (!this.modelSwitching) {
      this.phaseBeforeModelSwitch = this.state.phase === "listening" || this.state.phase === "thinking"
        ? this.state.phase
        : "idle";
    }
    this.modelSwitching = true;
    this.actionGeneration += 1;
    this.expressionVersion += 1;
    this.clearActionTimer();
    this.clearExpressionTimer();
    this.clearIdleTimer();
    this.pendingRequest = null;
    this.currentRequest = null;
    this.resetHitSequence();
    this.update({
      currentActionId: null,
      pendingActionId: null,
      manualLock: false,
      currentSemanticId: null,
      lastHitArea: null,
    });
    await this.serializeTransition(async () => {
      try {
        await this.player.stop();
      } catch (error) {
        this.emit("model.switch.old-player-quiet.failed", { targetModelId, error: String(error) });
      }
    });
    this.emit("model.switch.supervisor-frozen", { targetModelId, preservedPhase: this.phaseBeforeModelSwitch });
  }

  completeModelSwitch(
    player: StagePlayer,
    library: ActionLibrary,
    modelId: string,
    semanticBindings: Record<string, StandardSemanticBinding> = {},
    safeFallback = "anon_safe_fallback",
  ): void {
    this.unsubscribeHit?.();
    this.player = player;
    this.library = library;
    this.adapter = new AnonModelAdapter(library, semanticBindings, safeFallback);
    this.bindHitHandler();
    this.modelSwitching = false;
    const baseline = this.mood.baselineExpression(this.clock.now());
    this.update({
      activeModelId: modelId,
      phase: this.state.visible ? this.phaseBeforeModelSwitch : "paused",
      currentActionId: null,
      pendingActionId: null,
      manualLock: false,
      currentExpressionId: baseline,
      currentSemanticId: null,
      lastDegraded: false,
      lastDegradeReason: null,
      lastHitArea: null,
      lastError: null,
    });
    this.player.setPaused(!this.state.visible);
    if (this.state.visible && this.phaseBeforeModelSwitch === "idle") this.armIdleTimer();
    this.emit("model.switch.supervisor-rebound", { modelId, preservedPhase: this.phaseBeforeModelSwitch });
  }

  cancelModelSwitch(targetModelId: string, error: string): void {
    this.modelSwitching = false;
    this.update({
      phase: this.state.visible ? this.phaseBeforeModelSwitch : "paused",
      manualLock: false,
      lastError: error,
    });
    if (this.state.visible && this.phaseBeforeModelSwitch === "idle") this.armIdleTimer();
    this.emit("model.switch.supervisor-restored-old", { targetModelId, error });
  }

  beginTurn(utteranceId: string): void {
    this.clearIdleTimer();
    this.update({
      phase: "listening",
      acceptedIntentForUtterance: null,
      bodyTextAllowed: false,
      lastError: null,
    });
    this.emit("turn.listening", { utteranceId });
  }

  markThinking(utteranceId: string): void {
    this.update({ phase: "thinking" });
    this.emit("turn.thinking", { utteranceId });
  }

  async submitPerformanceIntent(input: unknown): Promise<boolean> {
    const validation = validatePerformanceIntent(input);
    if (!validation.ok || !validation.value) {
      this.fail("表演意图校验失败", { errors: validation.errors });
      return false;
    }
    const intent = validation.value;
    const adapted = this.adapter.adapt(intent);
    const mood = this.mood.ingest(intent.emotion, intent.intensity);
    this.update({
      mood: mood.mood,
      moodIntensity: mood.intensity,
      acceptedIntentForUtterance: intent.utteranceId,
      bodyTextAllowed: true,
      lastError: null,
    });
    this.emit("intent.accepted", {
      utteranceId: intent.utteranceId,
      actionId: adapted.action?.id ?? null,
      expressionId: adapted.expressionId,
      conflicts: adapted.conflicts,
      degraded: adapted.degraded,
      requestedSemanticId: adapted.requestedSemanticId ?? null,
      degradeReason: adapted.degradeReason ?? null,
    });
    this.update({
      currentSemanticId: adapted.requestedSemanticId ?? intent.suggestedMotion ?? null,
      lastDegraded: adapted.degraded,
      lastDegradeReason: adapted.degradeReason ?? null,
    });
    if (adapted.action) {
      await this.requestAction({
        action: adapted.action,
        source: "intent",
        priority: intent.priority ?? "ordinary",
        expressionOverride: adapted.expressionId,
        semanticId: adapted.requestedSemanticId,
        degraded: adapted.degraded,
        degradeReason: adapted.degradeReason,
      });
    } else {
      await this.setTemporaryExpression(adapted.expressionId);
    }
    return true;
  }

  assertBodyTextAllowed(utteranceId: string): boolean {
    const allowed = this.state.bodyTextAllowed && this.state.acceptedIntentForUtterance === utteranceId;
    this.emit(allowed ? "body.allowed" : "body.blocked", { utteranceId });
    return allowed;
  }

  requestAction(request: ActionRequest): Promise<boolean> {
    return this.serializeTransition(() => this.requestActionNow(request));
  }

  private async requestActionNow(request: ActionRequest): Promise<boolean> {
    if (this.destroyed || this.modelSwitching) {
      if (this.modelSwitching) this.emit("action.blocked.model-switch", { actionId: request.action.id });
      return false;
    }
    if (this.state.manualLock && request.source !== "manual" && request.priority !== "system") {
      this.emit("action.blocked.manual-lock", { actionId: request.action.id, source: request.source });
      return false;
    }
    if (!this.state.visible) {
      this.emit("action.skipped.hidden", { actionId: request.action.id });
      return false;
    }
    const safeRequest = this.applyAutomaticNegativeCooldown(request);
    if (!safeRequest) return false;
    request = safeRequest;
    if (this.currentRequest) {
      const canPreempt = priorityRank[request.priority] > priorityRank[this.currentRequest.priority]
        || (priorityRank[request.priority] === priorityRank[this.currentRequest.priority]
          && this.currentRequest.action.interruptible);
      if (canPreempt) {
        await this.stopCurrent("preempted");
      } else {
        this.pendingRequest = request;
        this.update({ pendingActionId: request.action.id });
        this.emit("action.pending.latest-only", { actionId: request.action.id });
        return true;
      }
    }
    return this.startAction(request);
  }

  async previewAction(actionId: string): Promise<boolean> {
    const action = this.library.get(actionId);
    if (!action) {
      this.fail("预览动作不存在", { actionId });
      return false;
    }
    return this.requestAction({ action, source: "preview", priority: "user" });
  }

  async previewExpression(expressionId: string): Promise<boolean> {
    if (this.destroyed || this.modelSwitching || !this.state.visible) return false;
    const applied = await this.setTemporaryExpression(expressionId);
    this.emit("expression.preview", { expressionId, applied });
    return applied;
  }

  searchActions(query: ActionSearchQuery = {}): ActionDefinition[] {
    return this.library.search(query);
  }

  setFavorite(actionId: string, favorite: boolean): boolean {
    const changed = this.library.setFavorite(actionId, favorite);
    this.emit("library.favorite", { actionId, favorite, changed });
    return changed;
  }

  async triggerHit(area: HitAreaName, rawIds: string[] = []): Promise<boolean> {
    const now = this.clock.now();
    const clickCount = (this.hitSequenceCounts.get(area) ?? 0) + 1;
    this.hitSequenceCounts.set(area, clickCount);
    const selection = selectClickAction(
      this.library,
      area,
      clickCount,
    );
    const action = selection.action;
    const mood = action ? this.mood.ingest(action.mood, action.intensity) : this.mood.current(now);
    if (action && isNegativeAction(action)) this.lastAutomaticNegativeAt = now;
    this.update({
      lastHitArea: area,
      mood: mood.mood,
      moodIntensity: mood.intensity,
    });
    this.emit("hit.resolved", {
      area,
      rawIds,
      actionId: action?.id ?? null,
      clickCount: selection.clickCount,
      sequencePosition: selection.sequencePosition,
      reactionStage: selection.stage,
      angerThreshold: selection.angerThreshold,
      configuredIds: selection.configuredIds,
      availableIds: selection.availableIds,
      negativeSuppressed: selection.negativeSuppressed,
    });
    if (!action) return false;
    return this.requestAction({ action, source: "click", priority: "user" });
  }

  async noteQuietRound(): Promise<void> {
    const quietRounds = this.state.quietRounds + 1;
    this.update({ quietRounds });
    if (quietRounds < 3) return;
    this.update({ quietRounds: 0 });
    const action = this.library.choose(this.library.search({ tags: ["cadence"] }))
      ?? this.library.get("wink01");
    if (action) await this.requestAction({ action, source: "cadence", priority: "ordinary" });
  }

  setManualLock(locked: boolean): void {
    this.update({ manualLock: locked });
    if (locked) this.clearIdleTimer();
    else this.armIdleTimer();
    this.emit("manual.lock", { locked });
  }

  async stop(): Promise<void> {
    this.actionGeneration += 1;
    await this.serializeTransition(async () => {
      this.pendingRequest = null;
      this.update({ pendingActionId: null });
      await this.stopCurrent("manual-stop");
    });
  }

  setVisible(visible: boolean): void {
    if (visible === this.state.visible) return;
    if (!visible) {
      this.actionGeneration += 1;
      void this.serializeTransition(() => this.player.stop());
    }
    this.player.setPaused(!visible);
    this.clearIdleTimer();
    if (!visible) {
      this.clearActionTimer();
      this.pendingRequest = null;
      this.currentRequest = null;
      this.update({ visible, phase: "paused", currentActionId: null, pendingActionId: null });
      this.emit("visibility.paused.no-catch-up", {});
      return;
    }
    this.update({ visible, phase: "idle" });
    this.armIdleTimer();
    this.emit("visibility.resumed.fresh", {});
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.actionGeneration += 1;
    this.clearActionTimer();
    this.clearExpressionTimer();
    this.clearIdleTimer();
    this.unsubscribeHit?.();
    void this.serializeTransition(async () => {
      try {
        await this.player.stop();
      } finally {
        this.player.destroy();
      }
    });
  }

  private async startAction(request: ActionRequest): Promise<boolean> {
    if (this.destroyed || !this.state.visible) return false;
    const generation = ++this.actionGeneration;
    this.currentRequest = request;
    this.update({ phase: "performing", currentActionId: request.action.id, pendingActionId: null });
    this.emit("action.started", { actionId: request.action.id, source: request.source, priority: request.priority });
    try {
      if (request.expressionOverride || request.action.expressionId) {
        await this.setTemporaryExpression(request.expressionOverride ?? request.action.expressionId!);
      }
      if (!this.isCurrentAction(request, generation)) return false;
      await this.player.playMotion(request.action);
      if (!this.isCurrentAction(request, generation)) {
        await this.player.stop();
        return false;
      }
      this.clearActionTimer();
      this.actionTimer = this.clock.setTimeout(
        () => void this.serializeTransition(() => this.completeAction(request.action.id, generation)),
        request.action.durationMs,
      );
      return true;
    } catch (error) {
      this.currentRequest = null;
      this.fail("动作播放失败，舞台已安全降级", { actionId: request.action.id, error: String(error) });
      this.armIdleTimer();
      return false;
    }
  }

  private async completeAction(actionId: string, generation = this.actionGeneration): Promise<void> {
    if (generation !== this.actionGeneration || this.currentRequest?.action.id !== actionId) return;
    try {
      await this.player.normalizePose();
    } catch (error) {
      this.emit("player.normalize.failed", { actionId, error: String(error) });
    }
    this.currentRequest = null;
    this.update({ phase: "idle", currentActionId: null });
    this.emit("action.completed", { actionId });
    const pending = this.pendingRequest;
    this.pendingRequest = null;
    this.update({ pendingActionId: null });
    if (pending) await this.startAction(pending);
    else this.armIdleTimer();
  }

  private async stopCurrent(reason: string): Promise<void> {
    this.actionGeneration += 1;
    this.clearActionTimer();
    const actionId = this.currentRequest?.action.id ?? null;
    this.currentRequest = null;
    try {
      if (reason === "preempted") await this.player.normalizePose();
      else await this.player.stop();
    } catch (error) {
      this.emit(reason === "preempted" ? "player.normalize.failed" : "player.stop.failed", {
        actionId,
        error: String(error),
      });
    }
    this.update({ phase: "idle", currentActionId: null });
    this.emit("action.stopped", { actionId, reason });
  }

  private async setTemporaryExpression(expressionId: string): Promise<boolean> {
    const version = ++this.expressionVersion;
    this.clearExpressionTimer();
    try {
      await this.player.setExpression(expressionId);
      this.update({ currentExpressionId: expressionId });
    } catch (error) {
      this.emit("expression.failed", { expressionId, error: String(error) });
      return false;
    }
    this.expressionTimer = this.clock.setTimeout(async () => {
      if (version !== this.expressionVersion) return;
      const baseline = this.mood.baselineExpression(this.clock.now());
      try {
        await this.player.resetExpression(baseline);
        this.update({ currentExpressionId: baseline });
        this.emit("expression.reset-to-mood", { baseline });
      } catch (error) {
        this.emit("expression.reset.failed", { baseline, error: String(error) });
      }
    }, this.expressionResetMs);
    return true;
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.state.visible || this.state.manualLock) return;
    this.idleTimer = this.clock.setTimeout(() => {
      const action = this.library.get("idle01");
      if (action) void this.requestAction({ action, source: "idle", priority: "ordinary" });
    }, this.idleDelayMs);
  }

  private clearActionTimer(): void {
    if (this.actionTimer) this.clock.clearTimeout(this.actionTimer);
    this.actionTimer = undefined;
  }

  private clearExpressionTimer(): void {
    if (this.expressionTimer) this.clock.clearTimeout(this.expressionTimer);
    this.expressionTimer = undefined;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private applyAutomaticNegativeCooldown(request: ActionRequest): ActionRequest | null {
    // 点击生气由各区域自己的明确阈值控制，不再被全局自动负面冷却吞掉。
    const automatic = request.source === "intent"
      || request.source === "cadence"
      || request.source === "idle";
    if (!automatic || !isNegativeAction(request.action)) return request;

    const now = this.clock.now();
    if (now - this.lastAutomaticNegativeAt >= AUTOMATIC_NEGATIVE_COOLDOWN_MS) {
      this.lastAutomaticNegativeAt = now;
      return request;
    }

    const replacement = chooseGentleAction(this.library, request.action.mood) ?? this.library.get("idle01");
    if (!replacement || isNegativeAction(replacement)) {
      this.emit("action.negative-blocked", { actionId: request.action.id, source: request.source });
      return null;
    }
    this.emit("action.negative-softened", {
      requestedActionId: request.action.id,
      actualActionId: replacement.id,
      source: request.source,
      cooldownMs: AUTOMATIC_NEGATIVE_COOLDOWN_MS,
    });
    return {
      ...request,
      action: replacement,
      expressionOverride: replacement.expressionId,
      degraded: true,
      degradeReason: "negative-action-cooldown",
    };
  }

  private resetHitSequence(): void {
    this.hitSequenceCounts.clear();
  }

  private update(patch: Partial<StageState>): void {
    this.state = { ...this.state, ...patch };
    this.stateListener?.(this.getState());
  }

  private emit(type: string, detail: Record<string, unknown>): void {
    this.diagnosticListener?.({ at: this.clock.now(), type, detail });
  }

  private fail(message: string, detail: Record<string, unknown>): void {
    this.update({ phase: "error", lastError: message });
    this.emit("stage.error", { message, ...detail });
  }

  private isCurrentAction(request: ActionRequest, generation: number): boolean {
    return !this.destroyed
      && this.state.visible
      && generation === this.actionGeneration
      && this.currentRequest === request;
  }

  private bindHitHandler(): void {
    this.unsubscribeHit = this.player.onHit((event) => {
      if (event.area) void this.triggerHit(event.area, event.rawIds);
    });
  }

  private serializeTransition<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.transitionQueue.then(operation, operation);
    this.transitionQueue = result.then(() => undefined, () => undefined);
    return result;
  }
}
