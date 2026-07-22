export const PERFORMANCE_INTENT_VERSION = "anon.performance-intent/v1" as const;

export type MoodName =
  | "neutral"
  | "happy"
  | "sad"
  | "angry"
  | "shy"
  | "thinking"
  | "surprised";

export type StagePhase = "idle" | "listening" | "thinking" | "performing" | "paused" | "error";
export type ActionPriority = "ordinary" | "high" | "user" | "system";
export type ActionChannel = "eyes" | "brows" | "mouth" | "face" | "head" | "body" | "arms";
export type HitAreaName = "头" | "双臂" | "上半身" | "下半身";
export type RuntimeFamily = "cubism2" | "cubism3-or-later";
export type ModelAuditState =
  | "reference_only"
  | "private_runtime_experiment"
  | "formal_agent_asset_candidate"
  | "redistributable_asset";

export interface PerformanceIntent {
  schemaVersion: typeof PERFORMANCE_INTENT_VERSION;
  utteranceId: string;
  emotion: MoodName;
  intensity: number;
  suggestedMotion?: string;
  suggestedExpression?: string;
  semanticTags?: string[];
  priority?: ActionPriority;
  allowBodyText: boolean;
}

export interface ActionDefinition {
  id: string;
  label: string;
  motionGroup: string;
  motionFile: string;
  expressionId?: string;
  expressionFile?: string;
  mood: MoodName;
  intensity: number;
  tags: string[];
  aliases: string[];
  channels: ActionChannel[];
  forbiddenTags?: string[];
  durationMs: number;
  loop: boolean;
  interruptible: boolean;
}

export interface ModelManifest {
  modelId?: string;
  modelUrl: string;
  cubism2CoreUrl: string;
  modelLabel: string;
  runtimeFamily?: RuntimeFamily;
  cubismCoreUrl?: string;
  licenseState: "reference_only" | "private_runtime_experiment" | "redistributable";
  hitAreas?: HitAreaProfile;
}

export interface HitAreaProfile {
  schemaVersion: string;
  modelId?: string;
  strategy: "drawable-union" | "drawable-union-with-normalized-fallback";
  priority: HitAreaName[];
  areas: Array<{ name: HitAreaName; ids: string[]; priority: number }>;
  normalizedFallback?: {
    headMaxY: number;
    armLeftMaxX: number;
    armRightMinX: number;
    bodyMinX: number;
    bodyMaxX: number;
    bodySplitY: number;
  };
  overlapPolicy: "highest-priority-only";
}

export interface StandardSemanticBinding {
  motionId: string;
  expressionId: string;
  actualMotionId?: string;
  actualExpressionId?: string;
  degraded?: boolean;
  confidence?: string;
}

export interface ModelSemanticMap {
  schemaVersion: string;
  modelId?: string;
  safeFallback?: string;
  standardSemantics?: Record<string, StandardSemanticBinding>;
  actions: ActionDefinition[];
}

export interface ModelCapabilities {
  motions: number;
  expressions: number;
  standardSemantics: number;
  supportedSemantics: number;
  coverage: number;
  hitAreas: HitAreaName[];
}

export interface ModelRegistryEntry {
  modelId: string;
  displayName: string;
  enabled: boolean;
  runtimeFamily: RuntimeFamily;
  manifestUrl: string;
  semanticMapUrl: string;
  inventoryUrl: string;
  hitAreasUrl: string;
  capabilityMatrixUrl: string;
  auditUrl: string;
  thumbnailUrl: string;
  auditState: ModelAuditState;
  capabilities: ModelCapabilities;
  unavailableReason?: string;
}

export interface ModelRegistryDefinition {
  schemaVersion: "anon.model-registry/v1";
  defaultModelId: string;
  models: ModelRegistryEntry[];
  notice?: string;
}

export interface ModelResourceBundle {
  entry: ModelRegistryEntry;
  manifest: ModelManifest;
  semanticMap: ModelSemanticMap;
  inventory: Record<string, unknown>;
  hitAreas: HitAreaProfile;
  capabilityMatrix: Record<string, unknown>;
  audit: Record<string, unknown>;
}

export type ModelSwitchSource = "user" | "host-setting";
export type ModelSwitchPhase = "idle" | "loading" | "swapping" | "succeeded" | "failed" | "cancelled" | "noop";

export interface ModelSwitchState {
  requestId: number;
  phase: ModelSwitchPhase;
  fromModelId: string | null;
  targetModelId: string | null;
  latest: boolean;
  startedAt: number | null;
  elapsedMs: number | null;
  loaderType: RuntimeFamily | null;
  atomicStage: "none" | "loading-hidden" | "health-checked" | "rebound" | "old-destroyed";
  fallbackKept: boolean;
  error: string | null;
}

export interface ModelSwitchResult {
  ok: boolean;
  phase: "succeeded" | "failed" | "cancelled" | "noop";
  requestId: number;
  activeModelId: string;
  targetModelId: string;
  elapsedMs: number;
  fallbackKept: boolean;
  error?: string;
}

export interface ActionRequest {
  action: ActionDefinition;
  source: "intent" | "click" | "cadence" | "idle" | "preview" | "manual";
  priority: ActionPriority;
  expressionOverride?: string;
  semanticId?: string;
  degraded?: boolean;
  degradeReason?: string;
}

export interface PlayerHitEvent {
  rawIds: string[];
  area: HitAreaName | null;
}

export interface StagePlayer {
  load(manifest: ModelManifest): Promise<void>;
  playMotion(action: ActionDefinition): Promise<void>;
  setExpression(expressionId: string): Promise<void>;
  resetExpression(expressionId: string): Promise<void>;
  normalizePose(): Promise<void>;
  stop(): Promise<void>;
  getPoseDiagnostics?(): {
    baseline: Record<string, number>;
    current: Record<string, number>;
    resetCount: number;
    runtime?: Record<string, unknown>;
  };
  setPaused(paused: boolean): void;
  onHit(handler: (event: PlayerHitEvent) => void): () => void;
  destroy(): void;
}

export interface StageState {
  phase: StagePhase;
  mood: MoodName;
  moodIntensity: number;
  currentActionId: string | null;
  currentExpressionId: string;
  pendingActionId: string | null;
  manualLock: boolean;
  visible: boolean;
  quietRounds: number;
  acceptedIntentForUtterance: string | null;
  bodyTextAllowed: boolean;
  lastError: string | null;
  activeModelId: string | null;
  currentSemanticId: string | null;
  lastDegraded: boolean;
  lastDegradeReason: string | null;
  lastHitArea: HitAreaName | null;
}

export interface DiagnosticEvent {
  at: number;
  type: string;
  detail: Record<string, unknown>;
}

export interface RuntimeConfig {
  registry?: ModelRegistryDefinition;
  initialModelId?: string;
  manifest?: ModelManifest;
  semanticMapUrl?: string;
  inventoryUrl?: string;
  privateModelConfigured: boolean;
}

export interface StageClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export const systemClock: StageClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle),
};
