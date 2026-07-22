import { describe, expect, it } from "vitest";
import {
  ActionLibrary,
  CLICK_ACTION_POOLS,
  CLICK_ANGER_THRESHOLDS,
  CLICK_REACTION_SEQUENCES,
  isNegativeAction,
  PERFORMANCE_INTENT_VERSION,
  StageSupervisor,
  type DiagnosticEvent,
  type HitAreaName,
} from "../src";
import { actionSet, FakeClock, FakePlayer } from "./helpers";

function setup() {
  const clock = new FakeClock();
  const player = new FakePlayer();
  const diagnostics: DiagnosticEvent[] = [];
  const library = new ActionLibrary(actionSet());
  const supervisor = new StageSupervisor({
    clock,
    player,
    library,
    onDiagnosticEvent: (event) => diagnostics.push(event),
  });
  return { clock, player, diagnostics, library, supervisor };
}

function hitEvents(diagnostics: DiagnosticEvent[], area?: HitAreaName) {
  return diagnostics.filter((event) => event.type === "hit.resolved"
    && (!area || event.detail.area === area));
}

const areas: HitAreaName[] = ["头", "双臂", "上半身", "下半身"];

describe("body-specific progressive click reactions", () => {
  it("defines four independent region archives and a non-happy recovery tail", () => {
    for (const area of areas) {
      const pools = CLICK_ACTION_POOLS[area];
      expect(CLICK_REACTION_SEQUENCES[area]).toContain("angry");
      expect(pools.angry.every((id) => id.startsWith("angry"))).toBe(true);
      expect(pools.recovery).not.toContain("smile01");
      expect(pools.recovery).not.toContain("smile02");
      expect(pools.recovery).not.toContain("smile03");
      expect(pools.recovery).not.toContain("smile04");
    }
  });

  it("keeps per-region counters across area changes and ordinary pauses", async () => {
    const { clock, diagnostics, supervisor } = setup();
    await supervisor.triggerHit("上半身");
    await clock.advance(20_000);
    await supervisor.triggerHit("头");
    await clock.advance(20_000);
    await supervisor.triggerHit("上半身");
    await clock.advance(20_000);
    await supervisor.triggerHit("双臂");
    await supervisor.triggerHit("上半身");
    const upper = hitEvents(diagnostics, "上半身");
    expect(upper.map((event) => event.detail.clickCount)).toEqual([1, 2, 3]);
    expect(hitEvents(diagnostics, "头")[0].detail.clickCount).toBe(1);
    expect(hitEvents(diagnostics, "双臂")[0].detail.clickCount).toBe(1);
  });

  it.each([
    ["头", 10],
    ["双臂", 10],
    ["上半身", 5],
    ["下半身", 3],
  ] as Array<[HitAreaName, number]>)(
    "%s reaches anger exactly on click %i and then recovers without happiness",
    async (area, threshold) => {
      const { diagnostics, library, supervisor } = setup();
      expect(CLICK_ANGER_THRESHOLDS[area]).toBe(threshold);
      for (let index = 0; index < threshold + 1; index += 1) await supervisor.triggerHit(area);
      const events = hitEvents(diagnostics, area);
      const angry = events[threshold - 1];
      const after = events[threshold];
      expect(angry.detail.reactionStage).toBe("angry");
      expect(isNegativeAction(library.get(String(angry.detail.actionId))!)).toBe(true);
      expect(after.detail.reactionStage).toBe("recovery");
      expect(library.get(String(after.detail.actionId))?.mood).not.toBe("happy");
      expect(supervisor.getState().mood).not.toBe("happy");
    },
  );

  it("biases head toward happiness, arms toward large motion, and torso toward shyness", async () => {
    const { diagnostics, library, supervisor } = setup();
    for (let index = 0; index < 9; index += 1) await supervisor.triggerHit("头");
    for (let index = 0; index < 9; index += 1) await supervisor.triggerHit("双臂");
    for (let index = 0; index < 4; index += 1) await supervisor.triggerHit("上半身");
    for (let index = 0; index < 2; index += 1) await supervisor.triggerHit("下半身");

    const moods = (area: HitAreaName) => hitEvents(diagnostics, area)
      .map((event) => library.get(String(event.detail.actionId))?.mood);
    const headMoods = moods("头");
    expect(headMoods.filter((mood) => mood === "happy").length).toBeGreaterThanOrEqual(6);

    const largeArmIds = new Set(["smile01", "smile03", "wink01", "kandou01", "smile04", "kandou02"]);
    const armActions = hitEvents(diagnostics, "双臂").map((event) => String(event.detail.actionId));
    expect(armActions.filter((id) => largeArmIds.has(id)).length).toBeGreaterThanOrEqual(6);

    expect(moods("上半身").filter((mood) => mood === "shy").length).toBeGreaterThanOrEqual(3);
    expect(moods("下半身").every((mood) => mood === "shy")).toBe(true);
  });
});

describe("negative emotion control", () => {
  it("softens ordinary low-intensity anger into a non-negative action", async () => {
    const { library, player, supervisor } = setup();
    await supervisor.submitPerformanceIntent({
      schemaVersion: PERFORMANCE_INTENT_VERSION,
      utteranceId: "soft-angry",
      emotion: "angry",
      intensity: 0.7,
      suggestedMotion: "angry01",
      suggestedExpression: "angry01",
      allowBodyText: true,
    });
    expect(isNegativeAction(library.get(player.motions[0])!)).toBe(false);
    expect(supervisor.getState().lastDegraded).toBe(true);
    expect(supervisor.getState().lastDegradeReason).toBe("negative-emotion-softened");
  });

  it("allows one explicit strong automatic negative action, then softens its repeat", async () => {
    const { library, player, supervisor } = setup();
    const intent = (utteranceId: string) => ({
      schemaVersion: PERFORMANCE_INTENT_VERSION,
      utteranceId,
      emotion: "angry" as const,
      intensity: 0.95,
      suggestedMotion: "angry01",
      suggestedExpression: "angry01",
      semanticTags: ["angry"],
      allowBodyText: true,
    });
    await supervisor.submitPerformanceIntent(intent("strong-1"));
    await supervisor.submitPerformanceIntent(intent("strong-2"));
    expect(player.motions[0]).toBe("angry01");
    expect(isNegativeAction(library.get(player.motions[1])!)).toBe(false);
  });

  it("does not restrict deliberate manual preview of a negative archive action", async () => {
    const { player, supervisor } = setup();
    expect(await supervisor.previewAction("angry02")).toBe(true);
    expect(player.motions.at(-1)).toBe("angry02");
  });
});
