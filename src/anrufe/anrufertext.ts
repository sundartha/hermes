import { config } from "../config.ts";

export function isSubstantialCallerText(text: unknown): boolean {
  return typeof text === "string" && text.trim().length >= config.voice.callerSubstanceMinLen;
}
