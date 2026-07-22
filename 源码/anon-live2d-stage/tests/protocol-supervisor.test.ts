import { describe, expect, it } from "vitest";
import { ActionLibrary, PERFORMANCE_INTENT_VERSION, StageSupervisor } from "../src";
import { actionSet, FakeClock, FakePlayer } from "./helpers";

function setup() {
  const clock = new FakeClock();
  const player = new FakePlayer();
  const events: string[] = [];
  const supervisor = new StageSupervisor({
    clock,
    player,
    library: new ActionLibrary(actionSet()),
    onDiagnosticEvent: (event) => events.push(event.type),
  });
  return { clock, player, events, supervisor };
}

describe("StageSupervisor protocol", () => {
  it("blocks body text until one valid structured intent is accepted", async () => {
    const { supervisor } = setup();
    supervisor.beginTurn("u1");
    supervisor.markThinking("u1");
    expect(supervisor.assertBodyTextAllowed("u1")).toBe(false);
    expect(await supervisor.submitPerformanceIntent({
      schemaVersion: PERFORMANCE_INTENT_VERSION,
      utteranceId: "u1",
      emotion: "happy",
      intensity: 0.7,
      allowBodyText: true,
    })).toBe(true);
    expect(supervisor.assertBodyTextAllowed("u1")).toBe(true);
    expect(supervisor.assertBodyTextAllowed("other")).toBe(false);
  });

  it("degrades crying plus celebrate to a safe thinking performance", async () => {
    const { supervisor, player, events } = setup();
    await supervisor.submitPerformanceIntent({
      schemaVersion: PERFORMANCE_INTENT_VERSION,
      utteranceId: "u2",
      emotion: "sad",
      intensity: 0.9,
      semanticTags: ["cry", "celebrate"],
      suggestedMotion: "cry01",
      allowBodyText: true,
    });
    expect(supervisor.searchActions({ mood: "thinking" }).map((action) => action.id)).toContain(player.motions[0]);
    expect(events).toContain("intent.accepted");
  });

  it("keeps only the latest ordinary request while a system action blocks", async () => {
    const { supervisor, clock, player } = setup();
    const library = supervisor.searchActions();
    const get = (id: string) => library.find((item) => item.id === id)!;
    await supervisor.requestAction({ action: get("kime01"), source: "intent", priority: "system" });
    await supervisor.requestAction({ action: get("smile01"), source: "intent", priority: "ordinary" });
    await supervisor.requestAction({ action: get("smile03"), source: "intent", priority: "ordinary" });
    expect(supervisor.getState().pendingActionId).toBe("smile03");
    await clock.advance(1_000);
    expect(player.motions).toEqual(["kime01", "smile03"]);
    expect(player.normalizations).toBe(1);
  });

  it("normalizes the pose after natural completion and repeated click preemption", async () => {
    const { supervisor, clock, player } = setup();
    for (let index = 0; index < 20; index += 1) {
      await supervisor.triggerHit(index % 2 ? "双臂" : "上半身");
    }
    expect(supervisor.getState().currentActionId).not.toBeNull();
    await clock.advance(1_000);
    expect(supervisor.getState().currentActionId).toBeNull();
    expect(player.normalizations).toBe(20);
    expect(player.stops).toBe(0);
  });

  it("allows higher priority preemption and exposes manual lock and stop", async () => {
    const { supervisor, player, clock } = setup();
    const get = (id: string) => supervisor.searchActions().find((item) => item.id === id)!;
    await supervisor.requestAction({ action: get("thinking03"), source: "intent", priority: "ordinary" });
    await supervisor.requestAction({ action: get("surprised01"), source: "intent", priority: "system" });
    expect(player.normalizations).toBe(1);
    expect(player.stops).toBe(0);
    expect(supervisor.getState().currentActionId).toBe("surprised01");
    supervisor.setManualLock(true);
    expect(await supervisor.requestAction({ action: get("smile01"), source: "intent", priority: "ordinary" })).toBe(false);
    await supervisor.stop();
    expect(player.stops).toBe(1);
    expect(supervisor.getState().currentActionId).toBeNull();
    supervisor.setManualLock(false);
    await clock.advance(120_000);
    expect(player.motions.at(-1)).toBe("idle01");
  });
});
