import type { ActionDefinition, MoodName } from "../protocol/types";

export interface ActionSearchQuery {
  text?: string;
  mood?: MoodName;
  tags?: string[];
}

export class ActionLibrary {
  private readonly actions = new Map<string, ActionDefinition>();
  private readonly useCount = new Map<string, number>();
  private readonly favorites = new Set<string>();
  private cursor = 0;

  constructor(actions: ActionDefinition[]) {
    for (const action of actions) this.actions.set(action.id, action);
  }

  get size(): number {
    return this.actions.size;
  }

  get(id: string): ActionDefinition | undefined {
    return this.actions.get(id);
  }

  all(): ActionDefinition[] {
    return [...this.actions.values()];
  }

  search(query: ActionSearchQuery = {}): ActionDefinition[] {
    const needle = query.text?.trim().toLowerCase();
    const requestedTags = new Set((query.tags ?? []).map((tag) => tag.toLowerCase()));
    return this.all().filter((action) => {
      if (query.mood && action.mood !== query.mood) return false;
      if (needle) {
        const haystack = [action.id, action.label, ...action.aliases, ...action.tags].join(" ").toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (requestedTags.size && ![...requestedTags].every((tag) => action.tags.includes(tag))) return false;
      return true;
    });
  }

  choose(candidates: ActionDefinition[]): ActionDefinition | undefined {
    if (!candidates.length) return undefined;
    const minUse = Math.min(...candidates.map((candidate) => this.useCount.get(candidate.id) ?? 0));
    const leastUsed = candidates.filter((candidate) => (this.useCount.get(candidate.id) ?? 0) === minUse);
    const favoriteTie = leastUsed.filter((candidate) => this.favorites.has(candidate.id));
    const pool = favoriteTie.length ? favoriteTie : leastUsed;
    const ordered = [...pool].sort((left, right) => left.id.localeCompare(right.id));
    const selected = ordered[this.cursor % ordered.length];
    this.cursor += 1;
    this.useCount.set(selected.id, (this.useCount.get(selected.id) ?? 0) + 1);
    return selected;
  }

  setFavorite(id: string, favorite: boolean): boolean {
    if (!this.actions.has(id)) return false;
    if (favorite) this.favorites.add(id);
    else this.favorites.delete(id);
    return true;
  }

  isFavorite(id: string): boolean {
    return this.favorites.has(id);
  }
}
