import { loescheWecker, stelleWecker } from "./zeitquelle.ts";

export function innerhalbFrist<T>(versprechen: Promise<T>, fristMs: number, beiAblauf: () => void): Promise<T | false> {
  const { promise: abgelaufen, resolve } = Promise.withResolvers<false>();
  const uhr = stelleWecker(() => {
    beiAblauf();
    resolve(false);
  }, fristMs);
  return Promise.race([versprechen, abgelaufen]).finally(() => {
    loescheWecker(uhr);
  });
}
