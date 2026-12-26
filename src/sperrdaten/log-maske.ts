import { hashEmail, maskNumbersInText } from "../util.ts";
import { ersetzeLogGeheimnisse } from "../utils/log-geheimnisse.ts";
import { maskRestrictedText } from "../restricted-data.ts";

const VERBORGEN = "***";
const LOG_GEHEIMNIS =
  /\b((?:x-hermes-tool-token|xi-api-key|x-api-key|authorization)["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?|bearer\s+|whsec_)[^\s"'`,;{}[\]]+/gi;
const EMAIL_ADRESSE = /(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LOG_MASKE = Symbol("logMaske");

type Schreiber = ((this: unknown, stueck: unknown, ...rest: unknown[]) => unknown) & { [LOG_MASKE]?: true };

export function maskiereLogText(text: string): string {
  const ohneGeheimnisse = ersetzeLogGeheimnisse(text);
  const ohneToken = maskRestrictedText(ohneGeheimnisse.replace(LOG_GEHEIMNIS, `$1${VERBORGEN}`));
  return maskNumbersInText(ohneToken.replace(EMAIL_ADRESSE, (adresse: string) => `${VERBORGEN}@${hashEmail(adresse)}`));
}

export function mitLogMaske(schreibe: Schreiber, innen: (schreiber: Schreiber) => Schreiber = (schreiber) => schreiber): Schreiber {
  if (schreibe[LOG_MASKE]) return schreibe;
  const darunter = innen(schreibe);
  const gefiltert: Schreiber = function (this: unknown, stueck: unknown, ...rest: unknown[]) {
    return darunter.call(this, typeof stueck === "string" ? maskiereLogText(stueck) : stueck, ...rest);
  };
  gefiltert[LOG_MASKE] = true;
  return gefiltert;
}
