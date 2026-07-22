import { ActionLibrary } from "./ActionLibrary";
import type { ActionDefinition, MoodName } from "../protocol/types";

const NEGATIVE_MOODS = new Set<MoodName>(["angry", "sad"]);
const NEGATIVE_TAGS = new Set(["angry", "negative", "cry", "sad"]);

const GENTLE_ACTION_IDS: Record<"angry" | "sad" | "general", string[]> = {
  angry: ["surprised01", "serious02", "thinking03", "shame01", "smile03", "idle01"],
  sad: ["shame02", "thinking01", "serious01", "idle01", "smile01"],
  general: ["smile02", "shame02", "thinking01", "surprised01", "idle01"],
};

export function isNegativeAction(action: ActionDefinition): boolean {
  return NEGATIVE_MOODS.has(action.mood)
    || action.tags.some((tag) => NEGATIVE_TAGS.has(tag.toLowerCase()));
}

export function chooseGentleAction(
  library: ActionLibrary,
  requestedMood?: MoodName,
): ActionDefinition | undefined {
  const key = requestedMood === "angry" ? "angry" : requestedMood === "sad" ? "sad" : "general";
  const preferred = GENTLE_ACTION_IDS[key]
    .map((id) => library.get(id))
    .filter((action): action is ActionDefinition => Boolean(action) && !isNegativeAction(action!));
  if (preferred.length) return library.choose(preferred);

  const safe = library.all().filter((action) => !isNegativeAction(action) && !action.tags.includes("manual-only"));
  return library.choose(safe) ?? library.get("idle01");
}
