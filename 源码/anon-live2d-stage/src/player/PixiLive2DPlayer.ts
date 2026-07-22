import { Application, Point, Ticker } from "pixi.js";
import type {
  ActionDefinition,
  HitAreaProfile,
  HitAreaName,
  ModelManifest,
  PlayerHitEvent,
  StagePlayer,
} from "../protocol/types";

const hitAreaIds: Record<HitAreaName, Set<string>> = {
  头: new Set(["头", "head", "D_PSD.00"]),
  双臂: new Set([
    "双臂",
    "arms",
    "D_PSD3.06",
    "D_PSD3.09",
    "D_PSD1.59",
    "D_PSD1.61",
    "D_PSD3.07",
    "D_PSD3.16",
    "D_PSD1.60",
    "D_PSD1.101",
  ]),
  上半身: new Set(["上半身", "upper-body"]),
  下半身: new Set(["下半身", "lower-body"]),
};

const defaultHitAreaProfile: HitAreaProfile = {
  schemaVersion: "anon.hit-areas/v1",
  strategy: "drawable-union-with-normalized-fallback",
  priority: ["头", "双臂", "上半身", "下半身"],
  areas: Object.entries(hitAreaIds).map(([name, ids], index) => ({
    name: name as HitAreaName,
    ids: [...ids],
    priority: 30 - index * 10,
  })),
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

export function resolveHitArea(rawIds: string[], profile = defaultHitAreaProfile): HitAreaName | null {
  for (const area of profile.priority) {
    const ids = new Set(profile.areas.find((candidate) => candidate.name === area)?.ids ?? []);
    ids.add(area);
    if (rawIds.some((id) => ids.has(id))) return area;
  }
  return null;
}

export function resolveNormalizedHitArea(
  x: number,
  y: number,
  fallback: NonNullable<HitAreaProfile["normalizedFallback"]> = defaultHitAreaProfile.normalizedFallback!,
): HitAreaName | null {
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  if (y <= fallback.headMaxY) return "头";
  if (x < fallback.armLeftMaxX || x > fallback.armRightMinX) return "双臂";
  if (x >= fallback.bodyMinX && x <= fallback.bodyMaxX) {
    return y < fallback.bodySplitY ? "上半身" : "下半身";
  }
  return null;
}

export class PixiLive2DPlayer implements StagePlayer {
  private static readonly ROOT_POSITION_PARAMETERS = ["PARAM_POSITION_X", "PARAM_POSITION_Y"] as const;
  private readonly app: Application;
  private model: any;
  private readonly rootPositionBaseline = new Map<string, number>();
  private poseResetCount = 0;
  private readonly hitHandlers = new Set<(event: PlayerHitEvent) => void>();
  private resizeObserver?: ResizeObserver;
  private scriptPromise?: Promise<void>;
  private hitAreaProfile = defaultHitAreaProfile;
  private destroyed = false;

  constructor(private readonly container: HTMLElement) {
    this.app = new Application({
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      resizeTo: container,
    });
    const canvas = this.app.view as HTMLCanvasElement;
    canvas.className = "anon-live2d-canvas";
    canvas.setAttribute("aria-label", "千早爱音 Live2D 舞台");
    this.container.appendChild(canvas);
  }

  async load(manifest: ModelManifest): Promise<void> {
    this.hitAreaProfile = manifest.hitAreas ?? defaultHitAreaProfile;
    const runtimeFamily = manifest.runtimeFamily ?? "cubism2";
    const module = runtimeFamily === "cubism2"
      ? await this.loadCubism2(manifest.cubism2CoreUrl)
      : await this.loadCubism3OrLater(manifest.cubismCoreUrl ?? manifest.cubism2CoreUrl);
    module.Live2DModel.registerTicker(Ticker);
    this.model = await module.Live2DModel.from(manifest.modelUrl, {
      autoHitTest: false,
      autoFocus: false,
      ticker: this.app.ticker,
    });
    this.captureRootPositionBaseline();
    this.app.stage.addChild(this.model);
    this.model.eventMode = "static";
    this.model.cursor = "pointer";
    this.model.on("pointertap", (event: { global: { x: number; y: number } }) => {
      const rawIds = this.hitTestMerged(event.global.x, event.global.y);
      const resolved: PlayerHitEvent = {
        rawIds,
        area: resolveHitArea(rawIds, this.hitAreaProfile)
          ?? this.hitTestNormalized(event.global.x, event.global.y),
      };
      for (const handler of this.hitHandlers) handler(resolved);
    });
    this.fitModel();
    this.model.update(1000 / 60);
    this.app.renderer.render(this.app.stage);
    this.resizeObserver = new ResizeObserver(() => this.fitModel());
    this.resizeObserver.observe(this.container);
  }

  async playMotion(action: ActionDefinition): Promise<void> {
    if (!this.model) return;
    await this.model.motion(action.motionGroup, 0, 3);
  }

  async setExpression(expressionId: string): Promise<void> {
    if (!this.model) return;
    await this.model.expression(expressionId);
  }

  async resetExpression(expressionId: string): Promise<void> {
    if (!this.model) return;
    await this.model.expression(expressionId);
  }

  async normalizePose(): Promise<void> {
    this.restoreRootPositionBaseline();
  }

  async stop(): Promise<void> {
    const manager = this.model?.internalModel?.motionManager;
    manager?.stopAllMotions?.();
    this.restoreRootPositionBaseline();
  }

  getPoseDiagnostics(): {
    baseline: Record<string, number>;
    current: Record<string, number>;
    resetCount: number;
    runtime: Record<string, unknown>;
  } {
    const coreModel = this.model?.internalModel?.coreModel;
    const internalModel = this.model?.internalModel;
    const firstHitArea = internalModel?.getHitAreaDefs?.()?.[0];
    const firstBounds = firstHitArea?.index >= 0
      ? internalModel.getDrawableBounds(firstHitArea.index, {})
      : null;
    let firstHitCenter: [number, number] | null = null;
    if (firstBounds) {
      const modelCenter = new Point(
        firstBounds.x + firstBounds.width / 2,
        firstBounds.y + firstBounds.height / 2,
      );
      const localCenter = internalModel.localTransform.apply(modelCenter, new Point());
      const worldCenter = this.model.toGlobal(localCenter, new Point());
      firstHitCenter = [worldCenter.x, worldCenter.y];
    }
    return {
      baseline: Object.fromEntries(this.rootPositionBaseline),
      current: Object.fromEntries(
        [...this.rootPositionBaseline.keys()].map((id) => [id, Number(coreModel?.getParamFloat?.(id) ?? 0)]),
      ),
      resetCount: this.poseResetCount,
      runtime: {
        containerSize: [this.container.clientWidth, this.container.clientHeight],
        modelOpacity: Number(coreModel?.getModelOpacity?.() ?? 1),
        modelPosition: this.model ? [this.model.position.x, this.model.position.y] : null,
        modelScale: this.model ? [this.model.scale.x, this.model.scale.y] : null,
        modelPivot: this.model ? [this.model.pivot.x, this.model.pivot.y] : null,
        internalTransform: internalModel ? {
          a: internalModel.localTransform.a,
          b: internalModel.localTransform.b,
          c: internalModel.localTransform.c,
          d: internalModel.localTransform.d,
          tx: internalModel.localTransform.tx,
          ty: internalModel.localTransform.ty,
        } : null,
        firstHitCenter,
        hasDrawn: Boolean(internalModel?.hasDrawn),
        texturesValid: this.model?.textures?.map((texture: { valid: boolean }) => texture.valid) ?? [],
        tickerStarted: this.app.ticker.started,
      },
    };
  }

  setPaused(paused: boolean): void {
    if (paused) this.app.ticker.stop();
    else this.app.ticker.start();
  }

  onHit(handler: (event: PlayerHitEvent) => void): () => void {
    this.hitHandlers.add(handler);
    return () => this.hitHandlers.delete(handler);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizeObserver?.disconnect();
    this.hitHandlers.clear();
    this.model?.destroy?.({ children: true });
    this.model = undefined;
    this.app.destroy(true, { children: true, texture: true, baseTexture: true });
  }

  private fitModel(): void {
    if (this.destroyed || !this.model || !this.app.view) return;
    const width = this.container.clientWidth || 720;
    const height = this.container.clientHeight || 760;
    const originalWidth = this.model.internalModel?.originalWidth || this.model.width || width;
    const originalHeight = this.model.internalModel?.originalHeight || this.model.height || height;
    const scale = Math.min(width / originalWidth, height / originalHeight) * 0.92;
    this.model.scale.set(scale);
    this.model.anchor?.set?.(0.5, 0.5);
    this.model.position.set(width / 2, height * 0.52);
    const bounds = this.model.getBounds?.();
    const canvas = this.app.view as HTMLCanvasElement;
    canvas.dataset.fit = JSON.stringify({
      container: [width, height],
      original: [originalWidth, originalHeight],
      scale,
      position: [this.model.position.x, this.model.position.y],
      rendered: [this.model.width, this.model.height],
      bounds: bounds ? [bounds.x, bounds.y, bounds.width, bounds.height] : null,
      visible: this.model.visible,
      renderable: this.model.renderable,
      alpha: this.model.alpha,
      worldAlpha: this.model.worldAlpha,
    });
    const drawableIds = new Set<string>(this.model.internalModel.getDrawableIDs?.() ?? []);
    canvas.dataset.hitAreas = JSON.stringify(
      (this.model.internalModel.getHitAreaDefs?.() ?? []).map((definition: { id: string; name: string; index: number }) => {
        const areaBounds = definition.index >= 0
          ? this.model.internalModel.getDrawableBounds(definition.index, {})
          : null;
        let centerCanvas: [number, number] | null = null;
        if (areaBounds) {
          const modelCenter = new Point(
            areaBounds.x + areaBounds.width / 2,
            areaBounds.y + areaBounds.height / 2,
          );
          const localCenter = this.model.internalModel.localTransform.apply(modelCenter, new Point());
          const worldCenter = this.model.toGlobal(localCenter, new Point());
          centerCanvas = [worldCenter.x, worldCenter.y];
        }
        return {
          ...definition,
          drawableExists: drawableIds.has(definition.id),
          bounds: areaBounds,
          centerCanvas,
        };
      }),
    );
    this.updatePoseDataset();
  }

  private captureRootPositionBaseline(): void {
    const coreModel = this.model?.internalModel?.coreModel;
    if (!coreModel) return;
    for (const id of PixiLive2DPlayer.ROOT_POSITION_PARAMETERS) {
      const value = Number(coreModel.getParamFloat?.(id));
      if (Number.isFinite(value)) this.rootPositionBaseline.set(id, value);
    }
    this.updatePoseDataset();
  }

  private restoreRootPositionBaseline(): void {
    const coreModel = this.model?.internalModel?.coreModel;
    if (!coreModel || !this.rootPositionBaseline.size) return;
    for (const [id, value] of this.rootPositionBaseline) coreModel.setParamFloat(id, value);
    coreModel.saveParam?.();
    this.poseResetCount += 1;
    this.updatePoseDataset();
    requestAnimationFrame(() => this.updatePoseDataset());
  }

  private updatePoseDataset(): void {
    if (this.destroyed || !this.app.view) return;
    const canvas = this.app.view as HTMLCanvasElement;
    canvas.dataset.pose = JSON.stringify(this.getPoseDiagnostics());
  }

  private async loadCubism2(url: string): Promise<typeof import("pixi-live2d-display/cubism2")> {
    await this.ensureCoreScript(url, "Live2D");
    return import("pixi-live2d-display/cubism2");
  }

  private async loadCubism3OrLater(url: string): Promise<typeof import("pixi-live2d-display/cubism4")> {
    await this.ensureCoreScript(url, "Live2DCubismCore");
    return import("pixi-live2d-display/cubism4");
  }

  private ensureCoreScript(url: string, globalName: "Live2D" | "Live2DCubismCore"): Promise<void> {
    if ((window as unknown as Record<string, unknown>)[globalName]) return Promise.resolve();
    if (this.scriptPromise) return this.scriptPromise;
    this.scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`${globalName} runtime 加载失败：${url}`));
      document.head.appendChild(script);
    });
    return this.scriptPromise;
  }

  private hitTestMerged(worldX: number, worldY: number): string[] {
    if (!this.model) return [];
    const modelPoint = this.model.toModelPosition(new Point(worldX, worldY), new Point());
    const definitions = this.model.internalModel.getHitAreaDefs?.() ?? [];
    const matchedNames = new Set<string>();
    for (const definition of definitions as Array<{ id: string; name: string; index: number }>) {
      if (definition.index < 0) continue;
      const bounds = this.model.internalModel.getDrawableBounds(definition.index, {});
      if (
        bounds.x <= modelPoint.x
        && modelPoint.x <= bounds.x + bounds.width
        && bounds.y <= modelPoint.y
        && modelPoint.y <= bounds.y + bounds.height
      ) {
        matchedNames.add(definition.name);
      }
    }
    return [...matchedNames];
  }

  private hitTestNormalized(worldX: number, worldY: number): HitAreaName | null {
    if (!this.model || this.hitAreaProfile.strategy !== "drawable-union-with-normalized-fallback") return null;
    const fallback = this.hitAreaProfile.normalizedFallback;
    if (!fallback) return null;
    const bounds = this.model.getBounds?.();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    const x = (worldX - bounds.x) / bounds.width;
    const y = (worldY - bounds.y) / bounds.height;
    return resolveNormalizedHitArea(x, y, fallback);
  }
}
