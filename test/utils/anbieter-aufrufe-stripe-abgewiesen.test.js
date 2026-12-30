import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";

import { stripeBilling } from "../../src/billing/eingang.ts";
import { config } from "../../src/config.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";
import { KEINE_TELEMETRIE, starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { messungenVon, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { STRIPE_ABO_MESSUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { messuhrAnhalten, messuhrVorstellen } from "../gemeinsam/simulierte-messuhr.js";
import { makeStripeStub } from "../helpers.js";
import { mitVergehendenPausen } from "../helpers/pausen-vergehen.js";

const ZEITGRENZE = Object.freeze({ timeout: 30_000 });

const mitStripe = makeStripeStub(config, STRIPE_ABO_MESSUNG_SCHLUESSEL);

const zuViele = () => Response.json({ error: { type: "invalid_request_error", message: "Too many requests" } }, { status: 429 });
const kasse = () => Response.json({ id: "cs_messung", client_secret: "cs_messung_secret_erfunden" });

function zweimalAbgewiesen(beiJederAntwort = () => {}) {
  const antworten = [zuViele, zuViele, kasse];
  return async () => {
    beiJederAntwort();
    return antworten.shift()();
  };
}

const oeffneKasse = (stripe) =>
  mitStripe(stripe, () =>
    mitVergehendenPausen(() => stripeBilling.createSubscriptionCheckoutSession({ priceId: "price_starter", planSlug: "starter", returnUrl: "https://hermes.test/zurueck" })),
  );

test("Weist Stripe das Öffnen der Kasse zweimal ab und nimmt es dann an, sieht der Betreiber in den Messwerten zwei Abweisungen und eine geöffnete Kasse", ZEITGRENZE, async () => {
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await oeffneKasse(zweimalAbgewiesen());
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });

  assert.deepEqual(punkte, [
    { anbieter: "stripe", vorgang: "checkout-abo-anlegen", ergebnis: "ok", wert: 1 },
    { anbieter: "stripe", vorgang: "wiederholung", ergebnis: "429", wert: 2 },
  ]);
});

test("Weist Stripe das Öffnen der Kasse zweimal nach je 100 ms ab, sieht der Betreiber in den Messwerten zwei Abweisungen mit zusammen 200 ms Wartezeit", ZEITGRENZE, async (t) => {
  let standMs = 5000;
  t.mock.method(performance, "now", () => standMs);
  const stripe = zweimalAbgewiesen(() => {
    standMs += 100;
  });

  const abweisungen = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await oeffneKasse(stripe);
    await telemetrie.spuele();
    return messungenVon(exporte, { anbieter: "stripe", vorgang: "wiederholung" });
  });

  assert.deepEqual(abweisungen, { aufrufe: { 429: 2 }, dauern: 2, dauerMs: 200 });
});

test("Scheitert das Erfassen der Messwerte, öffnet sich die Kasse nach zwei Abweisungen trotzdem", ZEITGRENZE, async (t) => {
  t.mock.method(console, "warn", () => {});

  const geoeffnet = await mitTelemetrie(starteTelemetrie, async ({ telemetrie }) => {
    mock.method(telemetrie, "messeAnbieter", () => {
      throw new Error("Erfassen kaputt");
    });
    return oeffneKasse(zweimalAbgewiesen());
  });

  assert.deepEqual(geoeffnet, { sessionId: "cs_messung", clientSecret: "cs_messung_secret_erfunden" });
});

test("Drei Antworten von Stripe zu je 100 ms, zwei davon Abweisungen, zählen in der Zeile [langsam] als 300 ms beim Anbieter und nicht doppelt", ZEITGRENZE, async () => {
  messuhrAnhalten();
  const zeilen = [];
  const messung = anfrageMessung(KEINE_TELEMETRIE, { schreibe: (zeile) => zeilen.push(zeile) });
  const res = Object.assign(new EventEmitter(), { statusCode: 200 });
  const stripe = zweimalAbgewiesen(() => messuhrVorstellen(100));

  await new Promise((fertig, scheitert) => {
    messung({ method: "POST", originalUrl: "/kasse" }, res, () => oeffneKasse(stripe).then(fertig, scheitert));
  });
  res.emit("close");

  assert.deepEqual(zeilen, ['[langsam] {"route":"/kasse","method":"POST","status":200,"dauerMs":300,"anbieterMs":300}']);
});
