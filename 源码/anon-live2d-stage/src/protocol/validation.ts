import {
  PERFORMANCE_INTENT_VERSION,
  type MoodName,
  type PerformanceIntent,
} from "./types";

const moods = new Set<MoodName>([
  "neutral",
  "happy",
  "sad",
  "angry",
  "shy",
  "thinking",
  "surprised",
]);

export interface IntentValidationResult {
  ok: boolean;
  value?: PerformanceIntent;
  errors: string[];
}

export function validatePerformanceIntent(input: unknown): IntentValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== "object") return { ok: false, errors: ["intent 必须是对象"] };
  const value = input as Partial<PerformanceIntent>;
  if (value.schemaVersion !== PERFORMANCE_INTENT_VERSION) errors.push("schemaVersion 不受支持");
  if (!value.utteranceId || typeof value.utteranceId !== "string") errors.push("utteranceId 缺失");
  if (!value.emotion || !moods.has(value.emotion)) errors.push("emotion 不受支持");
  if (typeof value.intensity !== "number" || value.intensity < 0 || value.intensity > 1) {
    errors.push("intensity 必须位于 0 到 1");
  }
  if (value.allowBodyText !== true) errors.push("首段正文前必须显式 allowBodyText=true");
  for (const key of ["suggestedMotion", "suggestedExpression"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") errors.push(`${key} 必须是字符串`);
  }
  for (const forbidden of ["modelId", "outfit", "switchModel"]) {
    if (Object.prototype.hasOwnProperty.call(value, forbidden)) errors.push(`PerformanceIntent 禁止包含 ${forbidden}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: value as PerformanceIntent, errors: [] };
}

const semanticConflictTable: Record<string, Set<string>> = {
  cry: new Set(["celebrate", "victory", "cheerful"]),
  sad: new Set(["celebrate", "victory"]),
  angry: new Set(["shy", "bashful"]),
};

export function findSemanticConflicts(tags: string[]): string[] {
  const normalized = new Set(tags.map((tag) => tag.toLowerCase()));
  const conflicts: string[] = [];
  for (const [left, forbidden] of Object.entries(semanticConflictTable)) {
    if (!normalized.has(left)) continue;
    for (const right of forbidden) {
      if (normalized.has(right)) conflicts.push(`${left}+${right}`);
    }
  }
  return conflicts;
}
