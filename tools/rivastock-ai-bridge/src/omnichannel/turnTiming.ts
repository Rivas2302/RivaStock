// Timing records contain stage names and durations only.
export class TurnTiming {
  private readonly start: number;
  private readonly stages: Record<string, number> = {};
  constructor(private readonly clock: () => number = () => performance.now()) { this.start = clock(); }
  async measure<T>(stage: string, work: () => Promise<T>): Promise<T> {
    const start = this.clock();
    try { return await work(); }
    finally { this.record(stage, this.clock() - start); }
  }
  record(stage: string, duration: number) {
    this.stages[stage] = (this.stages[stage] ?? 0) + Math.max(0, Math.round(duration));
  }
  report() {
    return { total_ms: Math.max(0, Math.round(this.clock() - this.start)), stages_ms: { ...this.stages } };
  }
}
