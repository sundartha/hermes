import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanPayload } from "../src/scripts/statistik-core.js";

const ORIGIN = "https://sundartha.com";

for (const [what, address, sent] of [
  ["Kampagnen-Kürzel bleiben", `${ORIGIN}/?utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk`, `${ORIGIN}/?utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk`],
  ["Schlüssel, Mailadresse und Klick-Kennung fallen weg, das Kürzel daneben bleibt", `${ORIGIN}/widerruf?token=geheim&email=a%40b.de&utm_source=mail&fbclid=123`, `${ORIGIN}/widerruf?utm_source=mail`],
  ["Alles hinter # fällt weg", `${ORIGIN}/#schluessel=41.geheim`, `${ORIGIN}/`],
  ["Die eigene vorige Seite steht nur als Pfad da und bleibt ein Pfad", "/kuendigen?token=geheim", "/kuendigen"],
  ["Von der fremden Seite bleibt die Adresse ohne Suchwörter", "https://www.google.com/search?q=hermes", "https://www.google.com/search"],
  ["Wer die Adresse direkt eintippt, hat keine Herkunft", "", ""],
]) {
  test(`Umami bekommt gekürzte Adressen: ${what}`, () => {
    assert.deepEqual(cleanPayload({ title: "Hermes", url: address, referrer: address }, ORIGIN), { title: "Hermes", url: sent, referrer: sent });
  });
}
