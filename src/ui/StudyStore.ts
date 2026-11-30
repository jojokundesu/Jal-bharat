export interface StudyData {
  version: number;
  mastered: Record<string, boolean>;
  bookmarks: Record<string, boolean>;
  notes: Record<string, string>;
  quizStats: {
    played: number;
    correct: number;
    bestStreak: number;
  };
}

const STORAGE_KEY = "jal_bharat_study_v1";

function defaultStudyData(): StudyData {
  return {
    version: 1,
    mastered: {},
    bookmarks: {},
    notes: {},
    quizStats: { played: 0, correct: 0, bestStreak: 0 },
  };
}

export class StudyStore {
  private data: StudyData;
  private listeners = new Set<() => void>();

  constructor() {
    this.data = this.load();
  }

  private load(): StudyData {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultStudyData();
      const parsed = JSON.parse(raw) as Partial<StudyData>;
      return {
        version: 1,
        mastered: parsed.mastered && typeof parsed.mastered === "object" ? { ...parsed.mastered } : {},
        bookmarks: parsed.bookmarks && typeof parsed.bookmarks === "object" ? { ...parsed.bookmarks } : {},
        notes: parsed.notes && typeof parsed.notes === "object" ? { ...parsed.notes } : {},
        quizStats: {
          played: Number(parsed.quizStats?.played) || 0,
          correct: Number(parsed.quizStats?.correct) || 0,
          bestStreak: Number(parsed.quizStats?.bestStreak) || 0,
        },
      };
    } catch {
      return defaultStudyData();
    }
  }

  private save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore quota errors cleanly
    }
    for (const cb of this.listeners) cb();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  isMastered(id: string): boolean {
    return Boolean(this.data.mastered[id]);
  }

  toggleMastered(id: string): boolean {
    const next = !this.data.mastered[id];
    if (next) this.data.mastered[id] = true;
    else delete this.data.mastered[id];
    this.save();
    return next;
  }

  getMasteredCount(): number {
    return Object.values(this.data.mastered).filter(Boolean).length;
  }

  isBookmarked(id: string): boolean {
    return Boolean(this.data.bookmarks[id]);
  }

  toggleBookmark(id: string): boolean {
    const next = !this.data.bookmarks[id];
    if (next) this.data.bookmarks[id] = true;
    else delete this.data.bookmarks[id];
    this.save();
    return next;
  }

  getNote(id: string): string {
    return this.data.notes[id] || "";
  }

  setNote(id: string, text: string): void {
    const clean = text.trim();
    if (clean) this.data.notes[id] = clean;
    else delete this.data.notes[id];
    this.save();
  }

  recordQuizAttempt(correct: boolean, currentStreak: number): void {
    this.data.quizStats.played += 1;
    if (correct) this.data.quizStats.correct += 1;
    if (currentStreak > this.data.quizStats.bestStreak) {
      this.data.quizStats.bestStreak = currentStreak;
    }
    this.save();
  }

  getQuizStats(): StudyData["quizStats"] {
    return { ...this.data.quizStats };
  }

  exportBackup(): string {
    return JSON.stringify(
      {
        app: "jal-bharat",
        exportedAt: new Date().toISOString(),
        ...this.data,
      },
      null,
      2
    );
  }

  importBackup(rawJson: string): { ok: boolean; error?: string; importedCount?: number } {
    try {
      const parsed = JSON.parse(rawJson) as Partial<StudyData>;
      if (!parsed || typeof parsed !== "object") {
        return { ok: false, error: "Invalid JSON object" };
      }
      const next = defaultStudyData();
      if (parsed.mastered && typeof parsed.mastered === "object") {
        for (const [k, v] of Object.entries(parsed.mastered)) {
          if (v) next.mastered[k] = true;
        }
      }
      if (parsed.bookmarks && typeof parsed.bookmarks === "object") {
        for (const [k, v] of Object.entries(parsed.bookmarks)) {
          if (v) next.bookmarks[k] = true;
        }
      }
      if (parsed.notes && typeof parsed.notes === "object") {
        for (const [k, v] of Object.entries(parsed.notes)) {
          if (typeof v === "string" && v.trim()) next.notes[k] = v.trim();
        }
      }
      if (parsed.quizStats && typeof parsed.quizStats === "object") {
        next.quizStats = {
          played: Number(parsed.quizStats.played) || 0,
          correct: Number(parsed.quizStats.correct) || 0,
          bestStreak: Number(parsed.quizStats.bestStreak) || 0,
        };
      }
      this.data = next;
      this.save();
      const count =
        Object.keys(next.mastered).length +
        Object.keys(next.bookmarks).length +
        Object.keys(next.notes).length;
      return { ok: true, importedCount: count };
    } catch {
      return { ok: false, error: "Could not parse backup JSON" };
    }
  }
}
