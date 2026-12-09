import { schlafe } from "./zeitquelle.ts";

export function sleep(ms: number | undefined): Promise<void> {
  return schlafe(ms ?? 0);
}
