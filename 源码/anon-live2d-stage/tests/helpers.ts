import type {
  ActionDefinition,
  PlayerHitEvent,
  StageClock,
  StagePlayer,
} from "../src";

export class FakeClock implements StageClock {
  time = 0;
  private id = 0;
  private timers = new Map<number, { at: number; callback: () => void }>();

  now = () => this.time;
  setTimeout = (callback: () => void, delayMs: number) => {
    const id = ++this.id;
    this.timers.set(id, { at: this.time + delayMs, callback });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  clearTimeout = (handle: ReturnType<typeof setTimeout>) => {
    this.timers.delete(handle as unknown as number);
  };

  async advance(ms: number) {
    const end = this.time + ms;
    while (true) {
      const next = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!next) break;
      this.time = next[1].at;
      this.timers.delete(next[0]);
      next[1].callback();
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    }
    this.time = end;
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  }
}

export class FakePlayer implements StagePlayer {
  motions: string[] = [];
  expressions: string[] = [];
  stops = 0;
  normalizations = 0;
  paused: boolean[] = [];
  private handlers = new Set<(event: PlayerHitEvent) => void>();
  async load(_manifest?: unknown) {}
  async playMotion(action: ActionDefinition) { this.motions.push(action.id); }
  async setExpression(expressionId: string) { this.expressions.push(expressionId); }
  async resetExpression(expressionId: string) { this.expressions.push(`reset:${expressionId}`); }
  async normalizePose() { this.normalizations += 1; }
  async stop() { this.stops += 1; }
  setPaused(paused: boolean) { this.paused.push(paused); }
  onHit(handler: (event: PlayerHitEvent) => void) { this.handlers.add(handler); return () => this.handlers.delete(handler); }
  emitHit(event: PlayerHitEvent) { for (const handler of this.handlers) handler(event); }
  destroy() { this.handlers.clear(); }
}

export function action(id: string, overrides: Partial<ActionDefinition> = {}): ActionDefinition {
  return {
    id,
    label: id,
    motionGroup: id,
    motionFile: `${id}.mtn`,
    expressionId: id === "idle01" ? "default" : id,
    expressionFile: `${id}.exp.json`,
    mood: "neutral",
    intensity: 0.3,
    tags: [],
    aliases: [],
    channels: ["body"],
    durationMs: 1_000,
    loop: false,
    interruptible: true,
    ...overrides,
  };
}

export function actionSet(): ActionDefinition[] {
  return [
    action("idle01", { tags: ["neutral", "idle"], mood: "neutral" }),
    action("thinking01", { tags: ["thinking"], mood: "thinking" }),
    action("thinking02", { tags: ["thinking"], mood: "thinking" }),
    action("thinking03", { tags: ["thinking"], mood: "thinking" }),
    action("smile01", { tags: ["happy"], mood: "happy" }),
    action("smile02", { tags: ["happy"], mood: "happy" }),
    action("smile03", { tags: ["happy"], mood: "happy" }),
    action("smile04", { tags: ["happy"], mood: "happy" }),
    action("kandou01", { tags: ["happy", "positive"], mood: "happy" }),
    action("kandou02", { tags: ["happy", "positive"], mood: "happy" }),
    action("kime02", { tags: ["happy", "positive"], mood: "happy" }),
    action("cry01", { tags: ["cry", "sad"], mood: "sad" }),
    action("shame01", { tags: ["shy"], mood: "shy" }),
    action("shame02", { tags: ["shy"], mood: "shy" }),
    action("surprised01", { tags: ["surprised"], mood: "surprised" }),
    action("serious01", { tags: ["serious", "thinking"], mood: "thinking" }),
    action("serious02", { tags: ["serious", "thinking"], mood: "thinking" }),
    action("angry01", { tags: ["angry", "negative"], mood: "angry", intensity: 0.85 }),
    action("angry02", { tags: ["angry", "negative"], mood: "angry", intensity: 0.85 }),
    action("angry03", { tags: ["angry", "negative"], mood: "angry", intensity: 0.85 }),
    action("angry04", { tags: ["angry", "negative"], mood: "angry", intensity: 0.85 }),
    action("wink01", { tags: ["happy", "cadence"], mood: "happy" }),
    action("kime01", { tags: ["happy"], mood: "happy", interruptible: false }),
  ];
}
