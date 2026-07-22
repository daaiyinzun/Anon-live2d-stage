import type { MoodName } from "../protocol/types";

export interface MoodVector {
  valence: number;
  arousal: number;
}

export interface MoodSnapshot {
  vector: MoodVector;
  signalAt: number;
  savedAt: number;
}

const prototypes: Record<MoodName, MoodVector> = {
  neutral: { valence: 0, arousal: 0 },
  happy: { valence: 0.9, arousal: 0.55 },
  sad: { valence: -0.75, arousal: -0.25 },
  angry: { valence: -0.85, arousal: 0.8 },
  shy: { valence: 0.3, arousal: 0.25 },
  thinking: { valence: 0, arousal: 0.2 },
  surprised: { valence: 0.15, arousal: 0.95 },
};

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

export class MoodEngine {
  private vector: MoodVector = { ...prototypes.neutral };
  private signalAt: number;

  constructor(private readonly now: () => number = () => Date.now(), snapshot?: MoodSnapshot) {
    this.signalAt = this.now();
    if (snapshot) this.restore(snapshot);
  }

  ingest(mood: MoodName, intensity: number): { mood: MoodName; intensity: number } {
    const target = prototypes[mood];
    const alpha = 0.22 + Math.max(0, Math.min(1, intensity)) * 0.48;
    this.vector = {
      valence: clamp(this.vector.valence * (1 - alpha) + target.valence * alpha),
      arousal: clamp(this.vector.arousal * (1 - alpha) + target.arousal * alpha),
    };
    this.signalAt = this.now();
    return this.current();
  }

  current(at = this.now()): { mood: MoodName; intensity: number; vector: MoodVector } {
    const vector = this.decayedVector(at);
    let mood: MoodName = "neutral";
    let distance = Number.POSITIVE_INFINITY;
    for (const [name, prototype] of Object.entries(prototypes) as [MoodName, MoodVector][]) {
      const nextDistance = Math.hypot(vector.valence - prototype.valence, vector.arousal - prototype.arousal);
      if (nextDistance < distance) {
        mood = name;
        distance = nextDistance;
      }
    }
    return {
      mood,
      intensity: Math.min(1, Math.hypot(vector.valence, vector.arousal)),
      vector,
    };
  }

  baselineExpression(at = this.now()): string {
    const mood = this.current(at).mood;
    return ({
      neutral: "default",
      happy: "smile01",
      sad: "sad01",
      angry: "angry01",
      shy: "shame01",
      thinking: "thinking01",
      surprised: "surprised01",
    } satisfies Record<MoodName, string>)[mood];
  }

  snapshot(): MoodSnapshot {
    return { vector: { ...this.vector }, signalAt: this.signalAt, savedAt: this.now() };
  }

  restore(snapshot: MoodSnapshot): void {
    const age = this.now() - snapshot.savedAt;
    if (!Number.isFinite(age) || age < 0 || age > 10 * 60_000) {
      this.vector = { ...prototypes.neutral };
      this.signalAt = this.now();
      return;
    }
    this.vector = { valence: clamp(snapshot.vector.valence), arousal: clamp(snapshot.vector.arousal) };
    this.signalAt = snapshot.signalAt;
  }

  private decayedVector(at: number): MoodVector {
    const quietFor = Math.max(0, at - this.signalAt);
    if (quietFor <= 5 * 60_000) return { ...this.vector };
    if (quietFor >= 10 * 60_000) return { ...prototypes.neutral };
    const remaining = 1 - (quietFor - 5 * 60_000) / (5 * 60_000);
    return { valence: this.vector.valence * remaining, arousal: this.vector.arousal * remaining };
  }
}
