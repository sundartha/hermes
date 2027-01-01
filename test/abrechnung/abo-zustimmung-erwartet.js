import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { widerrufZustimmungText } from "../../src/i18n/eingang.ts";

const AGB_SATZ = Object.freeze({
  de: "Ich stimme den AGB mit Widerrufsbelehrung zu.",
  en: "I accept the terms and withdrawal policy.",
});

const KENNUNG_ZEICHEN = 16;

function kennungDerAgb(sprache) {
  const { title, sections } = JSON.parse(readFileSync(new URL(`../../apps/web/src/data/legal/terms.${sprache}.json`, import.meta.url), "utf8"));
  const inhalt = JSON.stringify([title, sections.map(({ heading, text }) => [heading, text])]);
  return createHash("sha256").update(inhalt).digest("hex").slice(0, KENNUNG_ZEICHEN);
}

export const festgehalteneZustimmung = (sprache) => `${AGB_SATZ[sprache]} (AGB-Fassung ${kennungDerAgb(sprache)}) ${widerrufZustimmungText(sprache)}`;
