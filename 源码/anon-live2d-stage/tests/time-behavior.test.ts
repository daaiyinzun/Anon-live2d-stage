import { describe, expect, it } from "vitest";
import { ActionLibrary, MoodEngine, StageSupervisor } from "../src";
import { actionSet, FakeClock, FakePlayer } from "./helpers";

function setup() {
  const clock = new FakeClock();
  const player = new FakePlayer();
  const supervisor = new StageSupervisor({
    clock,
    player,
    library: new ActionLibrary(actionSet()),
  });
  return { clock, player, supervisor };
}

describe("real-time behavior", () => {
  it("triggers cadence on the third quiet round", async () => {
    const { supervisor, player } = setup();
    await supervisor.noteQuietRound();
    await supervisor.noteQuietRound();
    expect(player.motions).toHaveLength(0);
    await supervisor.noteQuietRound();
    expect(player.motions).toEqual(["wink01"]);
    expect(supervisor.getState().quietRounds).toBe(0);
  });

  it("starts interruptible idle at about two minutes", async () => {
    const { supervisor, player, clock } = setup();
    await clock.advance(119_999);
    expect(player.motions).toHaveLength(0);
    await clock.advance(1);
    expect(player.motions).toEqual(["idle01"]);
    expect(supervisor.getState().currentActionId).toBe("idle01");
  });

  it("resets temporary expression to the current mood baseline after 30 seconds", async () => {
    const { supervisor, player, clock } = setup();
    await supervisor.submitPerformanceIntent({
      schemaVersion: "anon.performance-intent/v1",
      utteranceId: "expression",
      emotion: "shy",
      intensity: 1,
      suggestedMotion: "shame02",
      suggestedExpression: "shame02",
      allowBodyText: true,
    });
    expect(player.expressions[0]).toBe("shame02");
    await clock.advance(29_999);
    expect(player.expressions).toHaveLength(1);
    await clock.advance(1);
    expect(player.expressions.at(-1)).toBe("reset:shame01");
  });

  it("does not catch up actions queued while hidden", async () => {
    const { supervisor, player, clock } = setup();
    supervisor.setVisible(false);
    await clock.advance(5 * 60_000);
    expect(player.motions).toHaveLength(0);
    supervisor.setVisible(true);
    expect(player.paused).toEqual([true, false]);
    await clock.advance(119_999);
    expect(player.motions).toHaveLength(0);
    await clock.advance(1);
    expect(player.motions).toEqual(["idle01"]);
  });

  it("keeps mood for five minutes then deterministically decays by ten minutes", () => {
    let now = 0;
    const mood = new MoodEngine(() => now);
    mood.ingest("happy", 1);
    const atStart = mood.current().intensity;
    now = 5 * 60_000;
    expect(mood.current().intensity).toBeCloseTo(atStart);
    now = 7.5 * 60_000;
    expect(mood.current().intensity).toBeCloseTo(atStart / 2);
    now = 10 * 60_000;
    expect(mood.current().mood).toBe("neutral");
    expect(mood.current().intensity).toBe(0);
  });

  it("restores a short restart but rejects a snapshot older than ten minutes", () => {
    let now = 0;
    const original = new MoodEngine(() => now);
    original.ingest("angry", 1);
    const snapshot = original.snapshot();
    now = 60_000;
    expect(new MoodEngine(() => now, snapshot).current().mood).toBe("angry");
    now = 11 * 60_000;
    expect(new MoodEngine(() => now, snapshot).current().mood).toBe("neutral");
  });
});
