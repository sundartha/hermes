import { hash } from "node:crypto";
import { join, resolve } from "node:path";

export const WURZEL = resolve(import.meta.dirname, "..");
export const VORAB = join(WURZEL, ".vorab");
export const TYPEN = join(VORAB, "typen");
export const KOMPILIERT = join(VORAB, "kompiliert");

export function umgewandelteDatei(quelle) {
  return join(TYPEN, `${hash("sha256", quelle)}.js`);
}
