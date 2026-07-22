import { ActionLibrary, type ActionSearchQuery } from "../action-library/ActionLibrary";
import type { MoodSnapshot } from "../mood/MoodEngine";
import { ModelLoaderFactory, type ModelPlayerFactory } from "../models/ModelLoaderFactory";
import { ModelManager, type ActiveModelRuntime, type ModelRuntimeStatus } from "../models/ModelManager";
import {
  HttpModelResourceLoader,
  ModelRegistry,
  type ModelResourceLoader,
} from "../models/ModelRegistry";
import { StageSupervisor } from "../supervisor/StageSupervisor";
import type {
  ActionDefinition,
  ActionPriority,
  DiagnosticEvent,
  HitAreaName,
  ModelManifest,
  ModelRegistryDefinition,
  ModelRegistryEntry,
  ModelResourceBundle,
  ModelSwitchResult,
  ModelSwitchSource,
  ModelSwitchState,
  PerformanceIntent,
  StageState,
} from "../protocol/types";

const MOOD_STORAGE_KEY = "anon-live2d-stage:mood-snapshot:v1";
const MODEL_STORAGE_KEY = "anon-live2d-stage:selected-model:v1";
const FAVORITE_PREFIX = "anon-live2d-stage:favorite:v1";

export interface MountAnonLive2DStageOptions {
  manifest?: ModelManifest;
  actions?: ActionDefinition[];
  registry?: ModelRegistryDefinition;
  initialModelId?: string;
  resourceLoader?: ModelResourceLoader;
  playerFactory?: ModelPlayerFactory;
  onStateChange?: (state: StageState) => void;
  onDiagnosticEvent?: (event: DiagnosticEvent) => void;
  onModelSwitchStateChange?: (state: ModelSwitchState) => void;
}

export interface AnonLive2DStageController {
  readonly ready: boolean;
  readonly loadError: string | null;
  getState(): StageState;
  listModels(): ModelRegistryEntry[];
  getActiveModelId(): string;
  getModelStatus(modelId: string): ModelRuntimeStatus | null;
  getModelSwitchState(): ModelSwitchState;
  switchModel(modelId: string, options: { source: ModelSwitchSource }): Promise<ModelSwitchResult>;
  beginTurn(utteranceId: string): void;
  markThinking(utteranceId: string): void;
  submitPerformanceIntent(intent: PerformanceIntent): Promise<boolean>;
  assertBodyTextAllowed(utteranceId: string): boolean;
  previewAction(actionId: string): Promise<boolean>;
  previewExpression(expressionId: string): Promise<boolean>;
  performAction(actionId: string, priority?: ActionPriority): Promise<boolean>;
  searchActions(query?: ActionSearchQuery): ActionDefinition[];
  setFavorite(actionId: string, favorite: boolean): boolean;
  triggerHit(area: HitAreaName): Promise<boolean>;
  noteQuietRound(): Promise<void>;
  setManualLock(locked: boolean): void;
  setVisible(visible: boolean): void;
  stop(): Promise<void>;
  destroy(): void;
}

class InlineModelResourceLoader implements ModelResourceLoader {
  constructor(private readonly resource: ModelResourceBundle) {}
  async load(): Promise<ModelResourceBundle> {
    return this.resource;
  }
}

function createLegacyRegistry(manifest: ModelManifest, actions: ActionDefinition[]): {
  registry: ModelRegistryDefinition;
  resource: ModelResourceBundle;
} {
  const modelId = manifest.modelId ?? "anon-model-01";
  const entry: ModelRegistryEntry = {
    modelId,
    displayName: manifest.modelLabel,
    enabled: true,
    runtimeFamily: manifest.runtimeFamily ?? "cubism2",
    manifestUrl: "inline://manifest",
    semanticMapUrl: "inline://semantic-map",
    inventoryUrl: "inline://inventory",
    hitAreasUrl: "inline://hit-areas",
    capabilityMatrixUrl: "inline://capabilities",
    auditUrl: "inline://audit",
    thumbnailUrl: "",
    auditState: manifest.licenseState === "redistributable"
      ? "redistributable_asset"
      : manifest.licenseState,
    capabilities: {
      motions: actions.length,
      expressions: new Set(actions.map((action) => action.expressionId).filter(Boolean)).size,
      standardSemantics: 0,
      supportedSemantics: 0,
      coverage: 0,
      hitAreas: ["头", "双臂", "上半身", "下半身"],
    },
  };
  const hitAreas = manifest.hitAreas ?? {
    schemaVersion: "anon.hit-areas/v1",
    strategy: "drawable-union-with-normalized-fallback" as const,
    priority: ["头", "双臂", "上半身", "下半身"] as HitAreaName[],
    areas: [
      { name: "头" as const, ids: ["D_PSD.00"], priority: 30 },
      { name: "双臂" as const, ids: ["D_PSD3.06", "D_PSD3.07"], priority: 20 },
      { name: "上半身" as const, ids: [], priority: 10 },
      { name: "下半身" as const, ids: [], priority: 5 },
    ],
    normalizedFallback: {
      headMaxY: 0.39,
      armLeftMaxX: 0.34,
      armRightMinX: 0.66,
      bodyMinX: 0.34,
      bodyMaxX: 0.66,
      bodySplitY: 0.64,
    },
    overlapPolicy: "highest-priority-only" as const,
  };
  manifest.hitAreas = hitAreas;
  return {
    registry: { schemaVersion: "anon.model-registry/v1", defaultModelId: modelId, models: [entry] },
    resource: {
      entry,
      manifest,
      semanticMap: { schemaVersion: "anon.semantic-action-map/v1", actions },
      inventory: { counts: { motions: actions.length } },
      hitAreas,
      capabilityMatrix: {},
      audit: {},
    },
  };
}

function readMoodSnapshot(): MoodSnapshot | undefined {
  try {
    const serialized = localStorage.getItem(MOOD_STORAGE_KEY);
    return serialized ? JSON.parse(serialized) as MoodSnapshot : undefined;
  } catch {
    return undefined;
  }
}

function favoriteStorageKey(modelId: string, actionId: string): string {
  return `${FAVORITE_PREFIX}:${modelId}:${actionId}`;
}

function initializeFavorites(modelId: string, library: ActionLibrary): void {
  for (const action of library.all()) {
    try {
      if (localStorage.getItem(favoriteStorageKey(modelId, action.id)) === "1") library.setFavorite(action.id, true);
    } catch {
      return;
    }
  }
}

export async function mountAnonLive2DStage(
  container: HTMLElement,
  options: MountAnonLive2DStageOptions,
): Promise<AnonLive2DStageController> {
  container.classList.add("anon-live2d-stage-root");
  const stack = document.createElement("div");
  stack.className = "anon-live2d-canvas-stack";
  while (container.firstChild) container.removeChild(container.firstChild);
  container.appendChild(stack);

  let registryDefinition = options.registry;
  let resourceLoader = options.resourceLoader ?? new HttpModelResourceLoader();
  if (!registryDefinition) {
    if (!options.manifest || !options.actions) throw new Error("必须提供 registry，或提供兼容模式的 manifest + actions");
    const legacy = createLegacyRegistry(options.manifest, options.actions);
    registryDefinition = legacy.registry;
    resourceLoader = new InlineModelResourceLoader(legacy.resource);
  }
  const registry = new ModelRegistry(registryDefinition);
  let persistedModelId: string | null = null;
  try { persistedModelId = localStorage.getItem(MODEL_STORAGE_KEY); } catch { persistedModelId = null; }
  const requestedInitial = options.initialModelId ?? persistedModelId ?? registry.defaultModelId;
  const initialEntry = registry.get(requestedInitial)?.enabled
    ? registry.get(requestedInitial)!
    : registry.get(registry.defaultModelId)!;
  const diagnostics = (event: DiagnosticEvent) => options.onDiagnosticEvent?.(event);
  const factory = options.playerFactory ?? new ModelLoaderFactory();
  let loadError: string | null = null;
  let resource: ModelResourceBundle;
  try {
    resource = await resourceLoader.load(initialEntry);
  } catch (error) {
    if (initialEntry.modelId === registry.defaultModelId) throw error;
    const fallback = registry.get(registry.defaultModelId)!;
    loadError = `上次模型启动失败，已回默认模型：${String(error)}`;
    resource = await resourceLoader.load(fallback);
  }
  const effectiveEntry = resource.entry;
  const initialLayer = document.createElement("div");
  initialLayer.className = "anon-live2d-model-layer active";
  initialLayer.dataset.modelId = effectiveEntry.modelId;
  stack.appendChild(initialLayer);
  const player = factory.create(initialLayer, effectiveEntry.runtimeFamily);
  let ready = false;
  try {
    await player.load(resource.manifest);
    ready = true;
    diagnostics({ at: Date.now(), type: "model.loaded", detail: { modelId: effectiveEntry.modelId, label: effectiveEntry.displayName } });
  } catch (error) {
    loadError = String(error);
    diagnostics({ at: Date.now(), type: "model.load-fallback", detail: { modelId: effectiveEntry.modelId, error: loadError } });
  }

  const library = new ActionLibrary(resource.semanticMap.actions);
  initializeFavorites(effectiveEntry.modelId, library);
  const supervisor = new StageSupervisor({
    player,
    library,
    moodSnapshot: readMoodSnapshot(),
    activeModelId: effectiveEntry.modelId,
    semanticBindings: resource.semanticMap.standardSemantics,
    safeFallback: resource.semanticMap.safeFallback,
    onStateChange: (state) => {
      options.onStateChange?.(state);
      try { localStorage.setItem(MOOD_STORAGE_KEY, JSON.stringify(supervisor.getMoodSnapshot())); } catch { /* 会话仍继续。 */ }
    },
    onDiagnosticEvent: diagnostics,
  });
  const active: ActiveModelRuntime = { entry: effectiveEntry, resource, player, library, layer: initialLayer };
  const manager = new ModelManager({
    stack,
    registry,
    resourceLoader,
    playerFactory: factory,
    supervisor,
    active,
    onDiagnosticEvent: diagnostics,
    onSwitchStateChange: options.onModelSwitchStateChange,
    initializeLibrary: initializeFavorites,
    persistSelection: (modelId) => {
      try { localStorage.setItem(MODEL_STORAGE_KEY, modelId); } catch { /* 私有设置不可写不影响舞台。 */ }
    },
  });

  const visibilityHandler = () => supervisor.setVisible(!document.hidden);
  document.addEventListener("visibilitychange", visibilityHandler);
  let destroyed = false;
  const controller: AnonLive2DStageController = {
    get ready() { return ready; },
    get loadError() { return loadError; },
    getState: () => supervisor.getState(),
    listModels: () => manager.listModels(),
    getActiveModelId: () => manager.getActiveModelId(),
    getModelStatus: (modelId) => manager.getModelStatus(modelId),
    getModelSwitchState: () => manager.getSwitchState(),
    switchModel: async (modelId, switchOptions) => {
      const result = await manager.switchModel(modelId, switchOptions);
      ready = result.ok || result.fallbackKept && ready;
      loadError = result.ok ? null : result.error ?? loadError;
      return result;
    },
    beginTurn: (utteranceId) => supervisor.beginTurn(utteranceId),
    markThinking: (utteranceId) => supervisor.markThinking(utteranceId),
    submitPerformanceIntent: (intent) => supervisor.submitPerformanceIntent(intent),
    assertBodyTextAllowed: (utteranceId) => supervisor.assertBodyTextAllowed(utteranceId),
    previewAction: (actionId) => supervisor.previewAction(actionId),
    previewExpression: (expressionId) => supervisor.previewExpression(expressionId),
    performAction: async (actionId, priority = "ordinary") => {
      const action = supervisor.searchActions().find((candidate) => candidate.id === actionId);
      if (!action) return false;
      return supervisor.requestAction({ action, source: "manual", priority });
    },
    searchActions: (query) => supervisor.searchActions(query),
    setFavorite: (actionId, favorite) => {
      const changed = supervisor.setFavorite(actionId, favorite);
      if (changed) {
        try {
          const key = favoriteStorageKey(manager.getActiveModelId(), actionId);
          if (favorite) localStorage.setItem(key, "1");
          else localStorage.removeItem(key);
        } catch { /* 收藏只影响本地偏好。 */ }
      }
      return changed;
    },
    triggerHit: (area) => supervisor.triggerHit(area),
    noteQuietRound: () => supervisor.noteQuietRound(),
    setManualLock: (locked) => supervisor.setManualLock(locked),
    setVisible: (visible) => supervisor.setVisible(visible),
    stop: () => supervisor.stop(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("visibilitychange", visibilityHandler);
      manager.destroy();
      while (container.firstChild) container.removeChild(container.firstChild);
    },
  };
  return controller;
}
