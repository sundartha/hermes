import { once } from "node:events";
import { fristSignal } from "../utils/zeitquelle.ts";

export function ergebnisOderNull<T>(
  versprechen: Promise<T>,
  ms: number,
): Promise<Awaited<T> | null> {
  const frist = once(fristSignal(Math.max(0, ms)), "abort").then(() => null);
  return Promise.race([versprechen, frist]);
}
