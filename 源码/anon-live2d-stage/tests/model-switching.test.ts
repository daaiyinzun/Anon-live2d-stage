import { describe, expect, it } from "vitest";
import {
  ActionLibrary,
  ModelManager,
  ModelRegistry,
  PERFORMANCE_INTENT_VERSION,
  StageSupervisor,
  validatePerformanceIntent,
  type ActiveModelRuntime,
  type ModelPlayerFactory,
  type ModelRegistryDefinition,
  type ModelRegistryEntry,
  type ModelResourceBundle,
  type ModelResourceLoader,
  type RuntimeFamily,
  type StagePlayer,
} from "../src";
import { action, actionSet, FakePlayer } from "./helpers";

class FakeClassList {
  private values = new Set<string>();
  add(...names: string[]) { names.forEach((name) => this.values.add(name)); }
  remove(...names: string[]) { names.forEach((name) => this.values.delete(name)); }
  contains(name: string) { return this.values.has(name); }
}

class FakeLayer {
  className = "";
  classList = new FakeClassList();
  dataset: Record<string, string> = {};
  children: FakeLayer[] = [];
  parent: FakeLayer | null = null;
  ownerDocument: { createElement: () => FakeLayer };
  constructor() {
    this.ownerDocument = { createElement: () => new FakeLayer() };
  }
  appendChild(child: FakeLayer) { child.parent = this; this.children.push(child); return child; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
}

function entry(index: number, enabled = true): ModelRegistryEntry {
  const modelId = `anon-model-0${index}`;
  return {
    modelId,
    displayName: modelId,
    enabled,
    runtimeFamily: "cubism2",
    manifestUrl: `/manifest/${modelId}`,
    semanticMapUrl: `/semantic/${modelId}`,
    inventoryUrl: `/inventory/${modelId}`,
    hitAreasUrl: `/hits/${modelId}`,
    capabilityMatrixUrl: `/capabilities/${modelId}`,
    auditUrl: `/audit/${modelId}`,
    thumbnailUrl: `/thumb/${modelId}.png`,
    auditState: "private_runtime_experiment",
    capabilities: { motions: 12, expressions: 12, standardSemantics: 12, supportedSemantics: 12, coverage: 1, hitAreas: ["头", "双臂", "上半身", "下半身"] },
  };
}

function definition(disabledModelId?: string): ModelRegistryDefinition {
  return {
    schemaVersion: "anon.model-registry/v1",
    defaultModelId: "anon-model-01",
    models: [1, 2, 3, 4].map((index) => entry(index, `anon-model-0${index}` !== disabledModelId)),
  };
}

function bundle(modelEntry: ModelRegistryEntry, actions = actionSet()): ModelResourceBundle {
  return {
    entry: modelEntry,
    manifest: {
      modelId: modelEntry.modelId,
      modelUrl: `/private/${modelEntry.modelId}/stage.model.json`,
      cubism2CoreUrl: "/core.js",
      modelLabel: modelEntry.displayName,
      runtimeFamily: modelEntry.runtimeFamily,
      licenseState: "private_runtime_experiment",
    },
    semanticMap: {
      schemaVersion: "anon.semantic-action-map/v2",
      modelId: modelEntry.modelId,
      safeFallback: "anon_safe_fallback",
      standardSemantics: {
        anon_happy_small: { motionId: "smile02", expressionId: "smile02" },
        anon_safe_fallback: { motionId: "idle01", expressionId: "default" },
      },
      actions,
    },
    inventory: {},
    hitAreas: {
      schemaVersion: "anon.hit-areas/v1",
      strategy: "drawable-union-with-normalized-fallback",
      priority: ["头", "双臂", "上半身", "下半身"],
      areas: [
        { name: "头", ids: ["head"], priority: 30 },
        { name: "双臂", ids: ["arms"], priority: 20 },
        { name: "上半身", ids: ["upper-body"], priority: 10 },
        { name: "下半身", ids: ["lower-body"], priority: 5 },
      ],
      overlapPolicy: "highest-priority-only",
    },
    capabilityMatrix: {},
    audit: {},
  };
}

class FakeResourceLoader implements ModelResourceLoader {
  delays = new Map<string, number>();
  failures = new Map<string, string>();
  customActions = new Map<string, ReturnType<typeof actionSet>>();
  async load(modelEntry: ModelRegistryEntry, signal?: AbortSignal): Promise<ModelResourceBundle> {
    const delayMs = this.delays.get(modelEntry.modelId) ?? 0;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (signal?.aborted) throw new Error(String(signal.reason ?? "aborted"));
    const failure = this.failures.get(modelEntry.modelId);
    if (failure) throw new Error(failure);
    return bundle(modelEntry, this.customActions.get(modelEntry.modelId) ?? actionSet());
  }
}

class SwitchPlayer extends FakePlayer {
  destroyed = false;
  loadedModelId: string | null = null;
  texturesValid = true;
  loadFailure: string | null = null;
  async load(manifest: { modelId?: string } = {}) {
    this.loadedModelId = manifest.modelId ?? null;
    if (this.loadFailure) throw new Error(this.loadFailure);
  }
  getPoseDiagnostics() {
    return { baseline: {}, current: {}, resetCount: 0, runtime: { texturesValid: this.texturesValid ? [true, true] : [true, false] } };
  }
  destroy() { this.destroyed = true; super.destroy(); }
}

class FakeFactory implements ModelPlayerFactory {
  players: SwitchPlayer[] = [];
  textureFailures = new Set<string>();
  loadFailures = new Map<string, string>();
  create(_container: HTMLElement, _runtimeFamily: RuntimeFamily): StagePlayer {
    const player = new SwitchPlayer();
    const originalLoad = player.load.bind(player);
    player.load = async (manifest: { modelId?: string } = {}) => {
      player.texturesValid = !this.textureFailures.has(manifest.modelId ?? "");
      player.loadFailure = this.loadFailures.get(manifest.modelId ?? "") ?? null;
      await originalLoad(manifest);
    };
    this.players.push(player);
    return player;
  }
}

function setup(options: { disabledModelId?: string; timeout?: number } = {}) {
  const registry = new ModelRegistry(definition(options.disabledModelId));
  const stack = new FakeLayer();
  const initialLayer = new FakeLayer();
  initialLayer.classList.add("active");
  stack.appendChild(initialLayer);
  const initialEntry = registry.get("anon-model-01")!;
  const initialResource = bundle(initialEntry);
  const initialPlayer = new SwitchPlayer();
  const initialLibrary = new ActionLibrary(initialResource.semanticMap.actions);
  const supervisor = new StageSupervisor({
    player: initialPlayer,
    library: initialLibrary,
    activeModelId: initialEntry.modelId,
    semanticBindings: initialResource.semanticMap.standardSemantics,
  });
  const loader = new FakeResourceLoader();
  const factory = new FakeFactory();
  const persisted: string[] = [];
  const states: string[] = [];
  const active: ActiveModelRuntime = {
    entry: initialEntry,
    resource: initialResource,
    player: initialPlayer,
    library: initialLibrary,
    layer: initialLayer as unknown as HTMLElement,
  };
  const manager = new ModelManager({
    stack: stack as unknown as HTMLElement,
    registry,
    resourceLoader: loader,
    playerFactory: factory,
    supervisor,
    active,
    loadTimeoutMs: options.timeout ?? 100,
    transitionMs: 0,
    persistSelection: (modelId) => persisted.push(modelId),
    onSwitchStateChange: (state) => states.push(state.phase),
  });
  return { registry, stack, initialPlayer, supervisor, loader, factory, persisted, states, manager };
}

describe("four-model manual switching", () => {
  it("1. switches 1→2→3→4→1", async () => {
    const { manager } = setup();
    for (const id of ["anon-model-02", "anon-model-03", "anon-model-04", "anon-model-01"]) expect((await manager.switchModel(id, { source: "user" })).ok).toBe(true);
    expect(manager.getActiveModelId()).toBe("anon-model-01");
  });

  it("2. treats selecting the active model as a no-op", async () => {
    const { manager } = setup();
    expect((await manager.switchModel("anon-model-01", { source: "user" })).phase).toBe("noop");
  });

  it("3. makes the last rapid selection win", async () => {
    const { manager, loader } = setup();
    loader.delays.set("anon-model-02", 30);
    loader.delays.set("anon-model-03", 20);
    const results = await Promise.all([
      manager.switchModel("anon-model-02", { source: "user" }),
      manager.switchModel("anon-model-03", { source: "user" }),
      manager.switchModel("anon-model-04", { source: "user" }),
    ]);
    expect(results.map((result) => result.phase)).toEqual(["cancelled", "cancelled", "succeeded"]);
    expect(manager.getActiveModelId()).toBe("anon-model-04");
  });

  it("4. rejects a missing target entry", async () => {
    const { manager } = setup();
    const result = await manager.switchModel("anon-model-99", { source: "user" });
    expect(result.ok).toBe(false);
    expect(result.fallbackKept).toBe(true);
  });

  it("5. keeps the old model when the target entry file fails", async () => {
    const { manager, factory, initialPlayer } = setup();
    factory.loadFailures.set("anon-model-02", "entry file missing");
    expect((await manager.switchModel("anon-model-02", { source: "user" })).phase).toBe("failed");
    expect(manager.getActiveModelId()).toBe("anon-model-01");
    expect(initialPlayer.destroyed).toBe(false);
  });

  it("6. rejects a target with an invalid texture", async () => {
    const { manager, factory } = setup();
    factory.textureFailures.add("anon-model-02");
    expect((await manager.switchModel("anon-model-02", { source: "user" })).error).toContain("贴图");
  });

  it("7. keeps the old model when the runtime is missing", async () => {
    const { manager, factory } = setup();
    factory.loadFailures.set("anon-model-02", "Cubism runtime missing");
    const result = await manager.switchModel("anon-model-02", { source: "user" });
    expect(result.fallbackKept).toBe(true);
  });

  it("8. handles a damaged semantic map without throwing", async () => {
    const { manager, loader } = setup();
    loader.failures.set("anon-model-02", "semantic map damaged");
    await expect(manager.switchModel("anon-model-02", { source: "user" })).resolves.toMatchObject({ ok: false, phase: "failed" });
  });

  it("9. times out a slow target and retains the old model", async () => {
    const { manager, loader } = setup({ timeout: 5 });
    loader.delays.set("anon-model-02", 30);
    const result = await manager.switchModel("anon-model-02", { source: "user" });
    expect(result.phase).toBe("failed");
    expect(manager.getActiveModelId()).toBe("anon-model-01");
  });

  it("10. leaves the old model interactive after failure", async () => {
    const { manager, loader, supervisor, initialPlayer } = setup();
    loader.failures.set("anon-model-02", "failed");
    await manager.switchModel("anon-model-02", { source: "user" });
    await supervisor.triggerHit("头");
    expect(["smile01", "smile02", "smile03", "smile04", "wink01", "kandou01"]).toContain(initialPlayer.motions.at(-1));
  });

  it("11. does not persist a failed selection", async () => {
    const { manager, loader, persisted } = setup();
    loader.failures.set("anon-model-02", "failed");
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(persisted).toEqual([]);
  });

  it("12. persists only a successful selection", async () => {
    const { manager, persisted } = setup();
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(persisted).toEqual(["anon-model-02"]);
  });

  it("13. preserves mood baseline and intensity", async () => {
    const { manager, supervisor } = setup();
    await supervisor.submitPerformanceIntent({ schemaVersion: PERFORMANCE_INTENT_VERSION, utteranceId: "mood", emotion: "happy", intensity: 1, allowBodyText: true });
    const before = supervisor.getState();
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().mood).toBe(before.mood);
    expect(supervisor.getState().moodIntensity).toBe(before.moodIntensity);
  });

  it("14. clears a temporary expression on switch", async () => {
    const { manager, supervisor } = setup();
    await supervisor.previewExpression("shame02");
    expect(supervisor.getState().currentExpressionId).toBe("shame02");
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().currentExpressionId).not.toBe("shame02");
  });

  it("15. clears manual lock on switch", async () => {
    const { manager, supervisor } = setup();
    supervisor.setManualLock(true);
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().manualLock).toBe(false);
  });

  it("16. preserves listening macro state", async () => {
    const { manager, supervisor } = setup();
    supervisor.beginTurn("listen");
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().phase).toBe("listening");
  });

  it("17. preserves thinking macro state", async () => {
    const { manager, supervisor } = setup();
    supervisor.beginTurn("think");
    supervisor.markThinking("think");
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().phase).toBe("thinking");
  });

  it("18. preserves body-text authorization while streaming", async () => {
    const { manager, supervisor } = setup();
    await supervisor.submitPerformanceIntent({ schemaVersion: PERFORMANCE_INTENT_VERSION, utteranceId: "stream", emotion: "happy", intensity: 1, allowBodyText: true });
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.assertBodyTextAllowed("stream")).toBe(true);
  });

  it("19. switches while idle without replaying the old action", async () => {
    const { manager, supervisor, factory } = setup();
    await supervisor.stop();
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(factory.players.at(-1)?.motions).toEqual([]);
  });

  it("20. keeps the new player paused when switching while hidden", async () => {
    const { manager, supervisor, factory } = setup();
    supervisor.setVisible(false);
    await manager.switchModel("anon-model-02", { source: "user" });
    expect(supervisor.getState().phase).toBe("paused");
    expect(factory.players.at(-1)?.paused.at(-1)).toBe(true);
  });

  it("21. rebinds head, body and arms clicks to each new player", async () => {
    const { manager, supervisor, factory } = setup();
    for (const modelId of ["anon-model-02", "anon-model-03", "anon-model-04"]) {
      await manager.switchModel(modelId, { source: "user" });
      const player = factory.players.at(-1)!;
      player.emitHit({ rawIds: ["head"], area: "头" });
      await Promise.resolve();
      expect(supervisor.getState().lastHitArea).toBe("头");
    }
  });

  it("22. degrades inside the active model instead of switching", async () => {
    const { manager, loader, supervisor } = setup();
    loader.customActions.set("anon-model-02", [action("idle01", { expressionId: "default" })]);
    await manager.switchModel("anon-model-02", { source: "user" });
    await supervisor.submitPerformanceIntent({ schemaVersion: PERFORMANCE_INTENT_VERSION, utteranceId: "degrade", emotion: "happy", intensity: 1, suggestedMotion: "missing", allowBodyText: true });
    expect(manager.getActiveModelId()).toBe("anon-model-02");
    expect(supervisor.getState().lastDegraded).toBe(true);
  });

  it("23. rejects model control fields in PerformanceIntent", () => {
    expect(validatePerformanceIntent({ schemaVersion: PERFORMANCE_INTENT_VERSION, utteranceId: "llm", emotion: "happy", intensity: 1, allowBodyText: true, modelId: "anon-model-04" }).ok).toBe(false);
    expect(validatePerformanceIntent({ schemaVersion: PERFORMANCE_INTENT_VERSION, utteranceId: "llm", emotion: "happy", intensity: 1, allowBodyText: true, switchModel: true }).ok).toBe(false);
  });

  it("24. rejects a non-user/non-host switch source", async () => {
    const { manager } = setup();
    const result = await manager.switchModel("anon-model-02", { source: "llm" as any });
    expect(result.ok).toBe(false);
  });

  it("25. leaves exactly one layer after repeated switches", async () => {
    const { manager, stack } = setup();
    for (let index = 0; index < 12; index += 1) await manager.switchModel(`anon-model-0${index % 4 + 1}`, { source: "user" });
    expect(stack.children).toHaveLength(1);
  });

  it("26. destroys superseded players and prevents stale overwrite", async () => {
    const { manager, loader, factory } = setup();
    loader.delays.set("anon-model-02", 25);
    const first = manager.switchModel("anon-model-02", { source: "user" });
    const second = manager.switchModel("anon-model-04", { source: "user" });
    await Promise.all([first, second]);
    expect(manager.getActiveModelId()).toBe("anon-model-04");
    expect(factory.players.filter((player) => !player.destroyed)).toHaveLength(1);
  });

  it("27. records successful load status", async () => {
    const { manager } = setup();
    await manager.switchModel("anon-model-02", { source: "host-setting" });
    expect(manager.getModelStatus("anon-model-02")).toMatchObject({ state: "active", successfulLoads: 1, lastError: null });
  });

  it("28. rejects a disabled model without disturbing the old one", async () => {
    const { manager } = setup({ disabledModelId: "anon-model-03" });
    expect((await manager.switchModel("anon-model-03", { source: "user" })).ok).toBe(false);
    expect(manager.getActiveModelId()).toBe("anon-model-01");
  });

  it("29. does not persist a no-op", async () => {
    const { manager, persisted } = setup();
    await manager.switchModel("anon-model-01", { source: "user" });
    expect(persisted).toEqual([]);
  });

  it("30. destroys all active resources with the component", async () => {
    const { manager, initialPlayer } = setup();
    manager.destroy();
    await Promise.resolve();
    await Promise.resolve();
    expect(initialPlayer.destroyed).toBe(true);
  });
});

describe("model registry invariants", () => {
  it("rejects duplicate stable model IDs", () => {
    const invalid = definition();
    invalid.models.push({ ...invalid.models[0] });
    expect(() => new ModelRegistry(invalid)).toThrow("重复");
  });

  it("rejects a missing default model", () => {
    const invalid = definition();
    invalid.defaultModelId = "anon-model-99";
    expect(() => new ModelRegistry(invalid)).toThrow("默认模型不存在");
  });
});
