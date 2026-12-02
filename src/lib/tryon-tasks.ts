/**
 * In-memory registry of active try-on tasks — 2026-11-10.
 *
 * Moved OUT of src/app/api/tryon/generate/route.ts: Next.js App Router
 * route files may only export HTTP handlers + config; extra exports break
 * the generated type check (.next/types constraint error).
 *
 * Used by /api/tryon/generate, /api/tryon/cancel and /api/tryon/status.
 *
 * IMPORTANT: We attach these Maps to `globalThis` so they persist
 * across Next.js dev-mode module reloads. Without this, polling
 * would always see empty Maps because the module gets re-instantiated.
 */

export interface ActiveTask {
  id: string;
  abort: AbortController;
  startedAt: number;
  sourcePath: string;
  garmentPath: string;
}

export interface GenerationResult {
  success: boolean;
  results?: Array<{
    path: string;
    url: string;
    width: number;
    height: number;
    seedUsed: string;
    quality?: unknown;
  }>;
  errorKey?: string;
  errorMessage?: string;
  generationMs?: number;
  modelUsed?: string;
  steps: Array<{ stage: string; percent: number; labelKey: string; detail?: string; ts: number }>;
}

type GlobalState = {
  activeTasks?: Map<string, ActiveTask>;
  generationProgress?: Map<string, GenerationResult["steps"]>;
  generationResults?: Map<string, GenerationResult>;
};

const g = globalThis as unknown as GlobalState;
if (!g.activeTasks) g.activeTasks = new Map();
if (!g.generationProgress) g.generationProgress = new Map();
if (!g.generationResults) g.generationResults = new Map();

export const activeTasks: Map<string, ActiveTask> = g.activeTasks;
export const generationProgress: Map<string, GenerationResult["steps"]> = g.generationProgress;
export const generationResults: Map<string, GenerationResult> = g.generationResults;

export function getActiveTask(id: string): ActiveTask | undefined {
  return activeTasks.get(id);
}

export function cancelActiveTask(id: string): boolean {
  const t = activeTasks.get(id);
  if (!t) return false;
  t.abort.abort();
  activeTasks.delete(id);
  return true;
}
