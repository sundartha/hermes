import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";

const SPRACHANGABE_FORM = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/;
const RUECKFALL_SPRACHE = "en";

export function sprachangabeOf(angabe: unknown): Ergebnis<string> {
  if (typeof angabe !== "string") return fehler("kein-text");
  const code = angabe.trim().toLowerCase();
  return SPRACHANGABE_FORM.test(code) ? ok(code) : fehler("ungueltige-form");
}

export function spracheVon(angabe: unknown): string {
  const code = sprachangabeOf(angabe);
  if (!code.ok) return RUECKFALL_SPRACHE;
  return code.wert.split("-")[0] ?? RUECKFALL_SPRACHE;
}

export function anrufSpracheVon(angabe: unknown): string {
  return angabe ? spracheVon(angabe) : STARTSPRACHE;
}
