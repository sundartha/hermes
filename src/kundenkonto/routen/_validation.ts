import { TEXT_LIMITS, type TextName } from "../../begriffe/eingang.ts";

export const IDENTITY_MAX_LEN = 254;
export const validIdentity = (kennung: unknown): boolean =>
  typeof kennung === "string" && kennung.length > 0 && kennung.length <= IDENTITY_MAX_LEN && !/\s/.test(kennung);

const C0_LETZTER = 0x1f;
const DEL = 0x7f;
const C1_LETZTER = 0x9f;

function steuerzeichen(codePoint: number): boolean {
  return codePoint <= C0_LETZTER || (codePoint >= DEL && codePoint <= C1_LETZTER);
}

export function promptLineRejection(name: TextName, value: unknown): "too_long" | "control_chars" | null {
  if (typeof value !== "string") return null;
  if (Array.from(value).length > TEXT_LIMITS[name]) return "too_long";
  if (Array.from(value).some((zeichen) => steuerzeichen(zeichen.charCodeAt(0)))) return "control_chars";
  return null;
}
