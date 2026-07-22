import { describe, expect, it } from "vitest";
import { ActionLibrary, resolveHitArea, resolveNormalizedHitArea } from "../src";
import { action } from "./helpers";

describe("action library and hit regions", () => {
  it("rotates deterministically and uses favorites only as a tie-break", () => {
    const first = action("a");
    const second = action("b");
    const library = new ActionLibrary([first, second]);
    expect(library.choose([first, second])?.id).toBe("a");
    expect(library.choose([first, second])?.id).toBe("b");
    library.setFavorite("a", true);
    expect(library.choose([first, second])?.id).toBe("a");
  });

  it("searches by labels, aliases and tags", () => {
    const library = new ActionLibrary([
      action("smile", { label: "微笑", aliases: ["friendly"], tags: ["happy"] }),
      action("cry", { label: "哭泣", tags: ["sad"] }),
    ]);
    expect(library.search({ text: "friendly" }).map((item) => item.id)).toEqual(["smile"]);
    expect(library.search({ tags: ["sad"] }).map((item) => item.id)).toEqual(["cry"]);
  });

  it("merges both arms and resolves exact drawable overlap to one priority area", () => {
    expect(resolveHitArea(["D_PSD3.06"])).toBe("双臂");
    expect(resolveHitArea(["D_PSD1.101"])).toBe("双臂");
    expect(resolveHitArea(["上半身", "D_PSD3.09"])).toBe("双臂");
    expect(resolveHitArea(["D_PSD.00", "D_PSD3.09", "下半身"])).toBe("头");
    expect(resolveHitArea(["上半身"])).toBe("上半身");
    expect(resolveHitArea(["下半身"])).toBe("下半身");
    expect(resolveHitArea(["unknown"])).toBeNull();
  });

  it("splits the central body at one continuous non-overlapping 64% boundary", () => {
    expect(resolveNormalizedHitArea(0.5, 0.2)).toBe("头");
    expect(resolveNormalizedHitArea(0.2, 0.7)).toBe("双臂");
    expect(resolveNormalizedHitArea(0.5, 0.639_999)).toBe("上半身");
    expect(resolveNormalizedHitArea(0.5, 0.64)).toBe("下半身");
    expect(resolveNormalizedHitArea(0.5, 0.82)).toBe("下半身");
    expect(resolveNormalizedHitArea(-0.1, 0.7)).toBeNull();
  });
});
