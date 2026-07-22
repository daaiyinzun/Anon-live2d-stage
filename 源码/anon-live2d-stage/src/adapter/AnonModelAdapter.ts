import { ActionLibrary } from "../action-library/ActionLibrary";
import { chooseGentleAction, isNegativeAction } from "../action-library/actionSafety";
import { findSemanticConflicts } from "../protocol/validation";
import type {
  ActionDefinition,
  PerformanceIntent,
  StandardSemanticBinding,
} from "../protocol/types";

export interface AdaptedPerformance {
  action?: ActionDefinition;
  expressionId: string;
  conflicts: string[];
  degraded: boolean;
  requestedSemanticId?: string;
  degradeReason?: string;
}

export class AnonModelAdapter {
  constructor(
    private readonly library: ActionLibrary,
    private readonly semanticBindings: Record<string, StandardSemanticBinding> = {},
    private readonly safeFallback = "anon_safe_fallback",
  ) {}

  adapt(intent: PerformanceIntent): AdaptedPerformance {
    const tags = [intent.emotion, ...(intent.semanticTags ?? [])].map((tag) => tag.toLowerCase());
    const conflicts = findSemanticConflicts(tags);
    if (conflicts.length) {
      const fallback = this.library.choose(this.library.search({ mood: "thinking" }));
      return {
        action: fallback,
        expressionId: "thinking01",
        conflicts,
        degraded: true,
      };
    }

    const semanticBinding = intent.suggestedMotion
      ? this.semanticBindings[intent.suggestedMotion]
      : undefined;
    const fallbackBinding = this.semanticBindings[this.safeFallback];
    const requestedMotionId = semanticBinding?.actualMotionId ?? semanticBinding?.motionId ?? intent.suggestedMotion;
    const exactCandidate = requestedMotionId ? this.library.get(requestedMotionId) : undefined;
    const asksForNegative = intent.emotion === "angry"
      || intent.emotion === "sad"
      || tags.some((tag) => ["angry", "negative", "cry", "sad"].includes(tag));
    const explicitStrongNegative = Boolean(
      intent.suggestedMotion
      && exactCandidate
      && isNegativeAction(exactCandidate)
      && asksForNegative
      && intent.intensity >= 0.9,
    );
    if (asksForNegative && !explicitStrongNegative) {
      const softened = chooseGentleAction(this.library, intent.emotion);
      return {
        action: softened,
        expressionId: softened?.expressionId ?? fallbackBinding?.expressionId ?? "default",
        conflicts: [],
        degraded: true,
        requestedSemanticId: semanticBinding ? intent.suggestedMotion : undefined,
        degradeReason: "negative-emotion-softened",
      };
    }

    const exact = exactCandidate && (!isNegativeAction(exactCandidate) || explicitStrongNegative)
      ? exactCandidate
      : undefined;
    const candidates = this.library.all().filter((action) => {
      if (isNegativeAction(action) && !explicitStrongNegative) return false;
      if (exact && action.id === exact.id) return true;
      if (action.mood === intent.emotion) return true;
      return tags.some((tag) => action.tags.includes(tag));
    });
    const fallback = fallbackBinding
      ? this.library.get(fallbackBinding.actualMotionId ?? fallbackBinding.motionId)
      : this.library.get("idle01");
    const action = exact ?? this.library.choose(candidates) ?? fallback;
    const expressionId = semanticBinding
      ? semanticBinding.actualExpressionId ?? semanticBinding.expressionId
      : intent.suggestedExpression || action?.expressionId || fallbackBinding?.expressionId || "default";
    const degraded = Boolean(semanticBinding?.degraded) || !exact && Boolean(intent.suggestedMotion) || !action;
    return {
      action,
      expressionId,
      conflicts: [],
      degraded,
      requestedSemanticId: semanticBinding ? intent.suggestedMotion : undefined,
      degradeReason: degraded
        ? semanticBinding?.degraded
          ? "model-capability-fallback"
          : exact
            ? undefined
            : "requested-motion-unavailable"
        : undefined,
    };
  }
}
