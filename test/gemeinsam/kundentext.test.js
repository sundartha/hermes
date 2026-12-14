import { test } from "node:test";
import assert from "node:assert/strict";

import { LOCALES } from "../../src/i18n/locales.ts";

const ladeKundentext = async () => {
  const modul = await import("../../src/i18n/kundentext.ts").catch((fehler) => assert.fail(`src/i18n/kundentext.ts mit kundentext fehlt: ${fehler.message}`));
  assert.equal(typeof modul.kundentext, "function", "src/i18n/kundentext.ts fuehrt kundentext aus");
  return modul.kundentext;
};

const titel = (paket) => paket.postCall.summaryTitle;
const ENGLISCH = LOCALES.en.postCall.summaryTitle;
const SPANISCH = "Nuevo resumen de la llamada";
const BESTAND = Object.freeze({ name: "kundentext-probe", schluessel: Object.freeze([ENGLISCH]) });

function uebersetzer(antwort) {
  const aufrufe = [];
  const fremdeTexte = async (bestand, sprache) => {
    aufrufe.push([bestand, sprache]);
    return antwort;
  };
  return { aufrufe, fremdeTexte };
}

test("kundentext: de-AT liefert den festen deutschen Text, fr-CA den festen franzoesischen", async () => {
  const kundentext = await ladeKundentext();
  assert.equal(kundentext("de-AT", titel), LOCALES.de.postCall.summaryTitle, "de-AT bekommt den deutschen Text");
  assert.equal(kundentext("fr-CA", titel), LOCALES.fr.postCall.summaryTitle, "fr-CA bekommt den franzoesischen Text");
});

test("kundentext: ein verbindlicher Text in es ohne feste Texte bleibt englisch", async () => {
  const kundentext = await ladeKundentext();
  assert.equal(kundentext("es", titel), ENGLISCH, "verbindlicher Text in es ist der englische Text");
});

test("kundentext: ein Bedientext in es kommt aus der KI-Uebersetzung, die genau einmal mit Bestand und es gefragt wird", async () => {
  const kundentext = await ladeKundentext();
  const { aufrufe, fremdeTexte } = uebersetzer({ [ENGLISCH]: SPANISCH });
  assert.equal(await kundentext("es", titel, { bestand: BESTAND, fremdeTexte }), SPANISCH, "Bedientext in es ist die spanische Uebersetzung");
  assert.deepEqual(aufrufe, [[BESTAND, "es"]], "der Uebersetzer wird genau einmal mit Bestand und es gefragt");
});

test("kundentext: ein Bedientext in de-CH oder en-US ist der feste Text, der Uebersetzer wird nie gefragt", async () => {
  const kundentext = await ladeKundentext();
  const { aufrufe, fremdeTexte } = uebersetzer({ [ENGLISCH]: SPANISCH });
  assert.equal(await kundentext("de-CH", titel, { bestand: BESTAND, fremdeTexte }), LOCALES.de.postCall.summaryTitle, "de-CH bekommt den festen deutschen Text");
  assert.equal(await kundentext("en-US", titel, { bestand: BESTAND, fremdeTexte }), ENGLISCH, "en-US bekommt den festen englischen Text");
  assert.deepEqual(aufrufe, [], "fuer Sprachen mit festen Texten wird nicht uebersetzt");
});

for (const [fall, antwort] of [
  ["ohne Uebersetzung", null],
  ["ohne den Schluessel", { "Ein anderer Text": "Otro texto" }],
]) {
  test(`kundentext: ein Bedientext in es ${fall} faellt auf den englischen Text zurueck`, async () => {
    const kundentext = await ladeKundentext();
    const { aufrufe, fremdeTexte } = uebersetzer(antwort);
    assert.equal(await kundentext("es", titel, { bestand: BESTAND, fremdeTexte }), ENGLISCH, `Bedientext ${fall} ist englisch`);
    assert.deepEqual(aufrufe, [[BESTAND, "es"]]);
  });
}

test("kundentext: ein verbindlicher Text in es kommt synchron und englisch, ohne Weg zu einem Uebersetzer", async () => {
  const kundentext = await ladeKundentext();
  const ergebnis = kundentext("es", titel);
  assert.ok(!(ergebnis instanceof Promise), "verbindlicher Text ist kein Promise");
  assert.equal(ergebnis, ENGLISCH);
});
