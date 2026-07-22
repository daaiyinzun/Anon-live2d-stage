import { ActionLibrary } from "../action-library/ActionLibrary";
import { chooseGentleAction, isNegativeAction } from "../action-library/actionSafety";
import type { ActionDefinition, HitAreaName } from "../protocol/types";

export const AUTOMATIC_NEGATIVE_COOLDOWN_MS = 120_000;

export type ClickReactionStage =
  | "happy"
  | "bashful"
  | "arms-large"
  | "playful"
  | "surprised"
  | "wary"
  | "angry"
  | "recovery";

type ClickPools = Record<ClickReactionStage, string[]>;

export const CLICK_ANGER_THRESHOLDS: Record<HitAreaName, number> = {
  头: 10,
  双臂: 10,
  上半身: 5,
  下半身: 3,
};

/**
 * 每个区域独立累计。生气之后的三个位置只使用克制、思考、害羞或中性动作，
 * 然后才进入下一轮，避免从生气直接跳回快乐。
 */
export const CLICK_REACTION_SEQUENCES: Record<HitAreaName, ClickReactionStage[]> = {
  头: [
    "happy", "happy", "happy", "bashful", "happy",
    "playful", "happy", "surprised", "wary", "angry",
    "recovery", "recovery", "recovery",
  ],
  双臂: [
    "arms-large", "arms-large", "arms-large", "arms-large", "bashful",
    "arms-large", "playful", "surprised", "wary", "angry",
    "recovery", "recovery", "recovery",
  ],
  上半身: [
    "bashful", "bashful", "playful", "bashful", "angry",
    "recovery", "recovery", "recovery",
  ],
  下半身: [
    "bashful", "bashful", "angry",
    "recovery", "recovery", "recovery",
  ],
};

export const CLICK_ACTION_POOLS: Record<HitAreaName, ClickPools> = {
  头: {
    happy: ["smile01", "smile02", "smile03", "smile04", "wink01", "kandou01"],
    bashful: ["shame02", "shame01"],
    "arms-large": ["smile01", "smile03", "wink01"],
    playful: ["wink01", "kime02", "kandou01", "smile04"],
    surprised: ["surprised01", "kandou02"],
    wary: ["thinking01", "serious02", "shame01"],
    angry: ["angry01", "angry02"],
    recovery: ["serious02", "thinking03", "shame01", "thinking01", "idle01"],
  },
  双臂: {
    happy: ["smile01", "smile03", "wink01", "kandou01"],
    bashful: ["shame01", "shame02"],
    // 根据四套 .mtn 的 PARAM_ARM / PARAM_HAND 变化幅度筛选。
    "arms-large": ["smile01", "smile03", "wink01", "kandou01"],
    playful: ["smile04", "kandou01", "kandou02", "wink01"],
    surprised: ["surprised01", "smile03"],
    wary: ["serious02", "thinking03", "shame01"],
    angry: ["angry03", "angry04"],
    recovery: ["serious02", "thinking03", "shame01", "thinking02", "idle01"],
  },
  上半身: {
    happy: ["smile02", "smile04", "kandou01"],
    bashful: ["shame01", "shame02"],
    "arms-large": ["smile01", "smile03", "wink01"],
    playful: ["smile04", "kandou02", "shame02"],
    surprised: ["surprised01", "shame01"],
    wary: ["serious01", "thinking02", "shame02"],
    angry: ["angry01", "angry02"],
    recovery: ["serious01", "thinking02", "shame02", "thinking01", "idle01"],
  },
  下半身: {
    happy: ["smile02", "smile04"],
    bashful: ["shame02", "shame01"],
    "arms-large": ["smile01", "smile03", "wink01"],
    playful: ["shame02", "kandou02"],
    surprised: ["surprised01", "shame01"],
    wary: ["serious02", "thinking03", "shame02"],
    angry: ["angry03", "angry04"],
    recovery: ["serious02", "thinking03", "shame02", "thinking02", "idle01"],
  },
};

export interface ClickActionSelection {
  action?: ActionDefinition;
  clickCount: number;
  sequencePosition: number;
  stage: ClickReactionStage;
  angerThreshold: number;
  configuredIds: string[];
  availableIds: string[];
  negativeSuppressed: boolean;
}

export function selectClickAction(
  library: ActionLibrary,
  area: HitAreaName,
  clickCount: number,
): ClickActionSelection {
  const sequence = CLICK_REACTION_SEQUENCES[area];
  const sequencePosition = ((Math.max(1, clickCount) - 1) % sequence.length) + 1;
  const stage = sequence[sequencePosition - 1];
  const configuredIds = CLICK_ACTION_POOLS[area][stage];
  const configured = configuredIds
    .map((id) => library.get(id))
    .filter((action): action is ActionDefinition => Boolean(action));
  const action = library.choose(configured)
    ?? chooseGentleAction(library, stage === "angry" ? "angry" : undefined)
    ?? library.get("idle01");

  return {
    action,
    clickCount,
    sequencePosition,
    stage,
    angerThreshold: CLICK_ANGER_THRESHOLDS[area],
    configuredIds,
    availableIds: configured.map((candidate) => candidate.id),
    negativeSuppressed: stage === "angry" && !action || Boolean(action && stage === "angry" && !isNegativeAction(action)),
  };
}
