import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const SEKUNDE_MS = 1000;
const MINUTE_MS = 60 * SEKUNDE_MS;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / SEKUNDE_MS;
const AUSFALL_MINUTEN = 24 * 60;
const STUNDE_UND_EIN_LAUF_MINUTEN = 61;

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });

async function kaufen(hermes, id) {
  const abo = gekauftesAbo({ id, abgeschlossen: KAUF_S });
  hermes.stripeMeldet([abo]);
  const antwort = await hermes.sende(aboAngelegt(abo));
  assert.equal(antwort.status, HTTP_OK, "Testaufbau: Stripe bekommt 200 auf den Kauf");
}

async function jedeMinuteEinLauf(hermes, minuten) {
  for (let minute = 0; minute < minuten; minute += 1) {
    vorstellen(MINUTE_MS);
    await hermes.erste.lauf("kundenmail");
  }
}

function minutenSeitDemErstenVersuch({ anbieter }) {
  const [erster] = anbieter.brevoAnfragen;
  return anbieter.brevoAnfragen.map(({ zeitMs }) => (zeitMs - erster.zeitMs) / MINUTE_MS);
}

for (const { alter, alterMinuten, abstandMinuten } of [
  { alter: "3 Minuten", alterMinuten: 3, abstandMinuten: 5 },
  { alter: "20 Minuten", alterMinuten: 20, abstandMinuten: 20 },
  { alter: "60 Minuten", alterMinuten: 60, abstandMinuten: 60 },
  { alter: "2 Stunden", alterMinuten: 120, abstandMinuten: 60 },
  { alter: "24 Stunden", alterMinuten: 1440, abstandMinuten: 60 },
]) {
  test(`Scheitert der Versand einer ${alter} alten Kundenmail, versucht Hermes es nach genau ${abstandMinuten} Minuten wieder und nicht früher`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    steuereTestUhr({ art: "anhalten" });
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await hermes.anmelden();
      await kaufen(hermes, "sub_abstand");
      vorstellen(alterMinuten * MINUTE_MS);
      hermes.anbieter.brevoScheitert("serverfehler");
      await hermes.erste.lauf("kundenmail");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 1, "Testaufbau: der erste Versuch ist gelaufen");
      assert.equal(hermes.mailsAnKunden().length, 0, "Testaufbau: der erste Versuch ist gescheitert");

      vorstellen(abstandMinuten * MINUTE_MS - SEKUNDE_MS);
      await hermes.erste.lauf("kundenmail");
      vorstellen(SEKUNDE_MS);
      await hermes.erste.lauf("kundenmail");

      assert.deepEqual(minutenSeitDemErstenVersuch(hermes), [0, abstandMinuten], "Anfragen an Brevo in Minuten seit dem gescheiterten Versuch");
      assert.equal(hermes.mailsAnKunden().length, 1, "der zweite Versuch bringt die Mail zum Kunden");
    });
  });
}

test("Fällt Brevo 24 Stunden aus, kommt jede wartende Kundenmail spätestens eine Stunde und einen Lauf nach dem Ende des Ausfalls genau einmal an", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await hermes.anmelden();
    const ausfallBeenden = hermes.anbieter.brevoFaelltAus();
    await kaufen(hermes, "sub_ausfall_beginn");
    await jedeMinuteEinLauf(hermes, AUSFALL_MINUTEN / 2);
    await kaufen(hermes, "sub_ausfall_mitte");
    await jedeMinuteEinLauf(hermes, AUSFALL_MINUTEN / 2 - 10);
    await kaufen(hermes, "sub_ausfall_ende");
    await jedeMinuteEinLauf(hermes, 10);
    assert.equal(hermes.mailsAnKunden().length, 0, "Testaufbau: während des Ausfalls kommt keine Mail an");

    ausfallBeenden();
    await jedeMinuteEinLauf(hermes, STUNDE_UND_EIN_LAUF_MINUTEN);

    const zugestellt = (await hermes.zeilen()).map((zeile) => [zeile.abo_kennung, zeile.versendet_at !== null]);
    assert.deepEqual(
      zugestellt,
      [["sub_ausfall_beginn", true], ["sub_ausfall_mitte", true], ["sub_ausfall_ende", true]],
      "eine Stunde und einen Lauf nach dem Ausfall ist jede Mail zugestellt",
    );
    await jedeMinuteEinLauf(hermes, STUNDE_UND_EIN_LAUF_MINUTEN);
    assert.equal(hermes.mailsAnKunden().length, 3, "drei Käufe ergeben genau drei Mails, auch nach weiteren Läufen");
  });
});
