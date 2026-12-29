import assert from "node:assert/strict";
import { after, test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mitVergehendenPausen } from "../helpers/pausen-vergehen.js";
import { KASSE_OEFFNEN } from "./bezahlseite-ablauf.js";
import { kurz, starteKaufOhneAnmeldung, STRIPE_GESTOERT } from "./kauf-ohne-anmeldung-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const KUERZESTE_PAUSE_MS = 250;
const LAENGSTE_PAUSE_MS = 4000;

const { kassenZahl, nachbau, neuerBrowser } = await starteKaufOhneAnmeldung({ after });

const stripeAntwortetMit = (status, anzahl = 1) =>
  nachbau.bestelle({ ...KASSE_OEFFNEN, status, anzahl, inhalt: JSON.stringify({ error: { type: "invalid_request_error", message: "interner Text von Stripe" } }) });

async function beiStripeEntsteht(arbeit) {
  const [kassenVorher, anfragenVorher] = [await kassenZahl(), (await nachbau.anfragen(KASSE_OEFFNEN)).length];
  const ergebnis = await arbeit();
  const anfragen = (await nachbau.anfragen(KASSE_OEFFNEN)).slice(anfragenVorher);
  return { ergebnis, versuche: anfragen.length, kassen: (await kassenZahl()) - kassenVorher, schluessel: anfragen.map(({ kopf }) => kopf["idempotency-key"]) };
}

test("Weist Stripe das Öffnen der Kasse viermal wegen zu vieler Aufrufe ab, bekommt der Besucher seine Kasse trotzdem, und bei Stripe gibt es genau eine", ZEITGRENZE, async () => {
  await stripeAntwortetMit(429, 4);

  const { ergebnis, versuche, kassen } = await beiStripeEntsteht(() => mitVergehendenPausen(() => neuerBrowser().oeffne()));

  assert.equal(ergebnis.status, 200, `die Kasse öffnet beim fünften Versuch, Antwort: ${ergebnis.roh}`);
  assert.deepEqual({ versuche, kassen }, { versuche: 5, kassen: 1 });
});

test("Weist Stripe das Öffnen der Kasse auch beim fünften Mal ab, bekommt der Besucher 502 billing_unavailable, und Hermes fragt kein sechstes Mal", ZEITGRENZE, async () => {
  const bestellung = await stripeAntwortetMit(429, "alle");

  const { ergebnis, versuche, kassen } = await beiStripeEntsteht(() => mitVergehendenPausen(() => neuerBrowser().oeffne()));
  await nachbau.nimmZurueck(bestellung);

  assert.deepEqual(kurz(ergebnis), STRIPE_GESTOERT);
  assert.deepEqual({ versuche, kassen }, { versuche: 5, kassen: 0 });
});

test("Alle Versuche für eine Kasse tragen denselben Idempotency-Key, der nächste Klick einen neuen", ZEITGRENZE, async () => {
  const browser = neuerBrowser();
  await stripeAntwortetMit(429, 2);

  const ersterKlick = await beiStripeEntsteht(() => mitVergehendenPausen(() => browser.oeffne()));
  const zweiterKlick = await beiStripeEntsteht(() => browser.oeffne());

  const [schluessel] = ersterKlick.schluessel;
  assert.ok(schluessel, "Hermes schickt beim Öffnen der Kasse einen Idempotency-Key mit");
  assert.deepEqual(ersterKlick.schluessel, [schluessel, schluessel, schluessel]);
  assert.equal(zweiterKlick.schluessel.length, 1);
  assert.ok(zweiterKlick.schluessel[0], "auch der zweite Klick trägt einen Idempotency-Key");
  assert.notEqual(zweiterKlick.schluessel[0], schluessel);
});

test("Nach einer Abweisung wartet Hermes mindestens 250 ms, bevor er Stripe wieder fragt", ZEITGRENZE, async () => {
  await stripeAntwortetMit(429);
  const vorher = (await nachbau.anfragen(KASSE_OEFFNEN)).length;
  let versucheKurzVorPausenende;

  await mitVergehendenPausen(
    () => neuerBrowser().oeffne(),
    async () => {
      steuereTestUhr({ art: "vorstellen", ms: KUERZESTE_PAUSE_MS - 1 });
      versucheKurzVorPausenende = (await nachbau.anfragen(KASSE_OEFFNEN)).length - vorher;
      steuereTestUhr({ art: "vorstellen", ms: LAENGSTE_PAUSE_MS });
    },
  );

  assert.equal((await nachbau.anfragen(KASSE_OEFFNEN)).length - vorher, 2, "Hermes fragt nach der Pause noch einmal");
  assert.equal(versucheKurzVorPausenende, 1, "nach 249 ms gibt es erst den einen, abgewiesenen Versuch");
});

for (const status of [400, 402, 500]) {
  test(`Antwortet Stripe beim Öffnen der Kasse mit ${status}, fragt Hermes nicht noch einmal, und der Besucher bekommt 502 billing_unavailable`, ZEITGRENZE, async () => {
    await stripeAntwortetMit(status);

    const { ergebnis, versuche } = await beiStripeEntsteht(() => mitVergehendenPausen(() => neuerBrowser().oeffne()));

    assert.equal(versuche, 1, "Hermes fragt Stripe genau einmal");
    assert.deepEqual(kurz(ergebnis), STRIPE_GESTOERT);
  });
}
