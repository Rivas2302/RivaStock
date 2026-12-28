export interface CodexUsage {
  state: 'chatgpt' | 'signed_out' | 'api_key' | 'unavailable';
  email: string | null;
  plan: string | null;
  windows: Array<{ used_percent: number; window_minutes: number | null; resets_at: number | null }>;
  allowed: boolean | null;
}
export declare function codexCommand(override?: string): string;
export declare function codexEnvironment(home: string, source?: NodeJS.ProcessEnv): Record<string, string>;
export declare function readCodexUsage(options: { home: string; executable?: string; env?: NodeJS.ProcessEnv; timeout?: number }): Promise<CodexUsage>;
export declare function publicAccount(result: unknown): Pick<CodexUsage, 'state' | 'email' | 'plan'>;
export declare function publicLimits(result: unknown): Pick<CodexUsage, 'windows' | 'allowed'>;
