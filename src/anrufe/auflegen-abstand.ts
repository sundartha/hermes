import { MS_PER_MINUTE } from "../utils/eingang.ts";

const GRENZE_ERNEUT_MS = MS_PER_MINUTE;
const VERDOPPLUNG = 2;

export function naechsterVersuchInMs({ erneutMs, versuche }: { erneutMs: number; versuche: number }): number {
  return Math.min(erneutMs * VERDOPPLUNG ** (versuche - 1), GRENZE_ERNEUT_MS);
}
