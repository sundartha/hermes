import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanAddress } from "../src/scripts/statistik-core.js";

const SITE = "https://sundartha.com";
const PIRSCH_MAX_LENGTH = 1_800;
const LONG_PATH = "a".repeat(PIRSCH_MAX_LENGTH);
const PATH_THAT_FITS = "a".repeat(PIRSCH_MAX_LENGTH - `${SITE}/`.length);
const LINKEDIN = "utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk";

for (const [what, address, sent] of [
  ["Kampagnen-Kürzel bleiben", `${SITE}/?${LINKEDIN}`, `${SITE}/?${LINKEDIN}`],
  ["Schlüssel, Mailadresse und Klick-Kennung fallen weg, das Kürzel daneben bleibt", `${SITE}/widerruf?token=geheim&email=a%40b.de&utm_source=mail&fbclid=123`, `${SITE}/widerruf?utm_source=mail`],
  ["Alles hinter # fällt weg", `${SITE}/#schluessel=41.geheim`, `${SITE}/`],
  ["Von der fremden Seite bleibt die Adresse ohne Suchwörter", "https://www.google.com/search?q=hermes", "https://www.google.com/search"],
  ["Wer die Adresse direkt eintippt, hat keine Herkunft", "", ""],
  ["Eine überlange Adresse endet nach 1.800 Zeichen, mehr nimmt Pirsch nicht an", `${SITE}/${LONG_PATH}`, `${SITE}/${PATH_THAT_FITS}`],
]) {
  test(`Pirsch bekommt gekürzte Adressen: ${what}`, () => {
    assert.equal(cleanAddress(address), sent);
  });
}
