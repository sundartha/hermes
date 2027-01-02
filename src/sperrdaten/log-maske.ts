import { hashEmail, maskNumbersInText, ersetzeLogGeheimnisse } from "../utils/eingang.ts";
import { maskRestrictedText } from "./restricted-data.ts";

const VERBORGEN = "***";
const LOG_GEHEIMNIS =
  /\b((?:x-hermes-tool-token|xi-api-key|x-api-key|authorization)["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?|bearer\s+|whsec_)[^\s"'`,;{}[\]]+/gi;
const EMAIL_ADRESSE = /(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LOG_MASKE = Symbol("logMaske");

type Schreiber = ((this: unknown, stueck: unknown, ...rest: unknown[]) => unknown) & { [LOG_MASKE]?: true };
type StromSchreiber = { schreibe(this: unknown, stueck: unknown, ...rest: unknown[]): unknown }["schreibe"];
type Huelle = (schreiber: Schreiber) => Schreiber;

export function maskiereLogText(text: string): string {
  const ohneGeheimnisse = ersetzeLogGeheimnisse(text);
  const ohneToken = maskRestrictedText(ohneGeheimnisse.replace(LOG_GEHEIMNIS, `$1${VERBORGEN}`));
  return maskNumbersInText(ohneToken.replace(EMAIL_ADRESSE, (adresse: string) => `${VERBORGEN}@${hashEmail(adresse)}`));
}

export function mitLogMaske(schreibe: Schreiber, innen: Huelle = (schreiber) => schreiber): Schreiber {
  if (schreibe[LOG_MASKE]) return schreibe;
  const darunter = innen(schreibe);
  const gefiltert: Schreiber = function (this: unknown, stueck: unknown, ...rest: unknown[]) {
    return darunter.call(this, typeof stueck === "string" ? maskiereLogText(stueck) : stueck, ...rest);
  };
  gefiltert[LOG_MASKE] = true;
  return gefiltert;
}

export function maskiereStrom(strom: { write: StromSchreiber }, innen: Huelle): void {
  Object.assign(strom, { write: mitLogMaske(strom.write, innen) });
}
