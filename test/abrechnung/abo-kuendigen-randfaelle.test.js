import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import {
  FOLGEPERIODE,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, ZWEITER_KUNDE } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFTRAG, phase } from "../helpers/stripe-mit-gedaechtnis.js";

const KUENDIGEN = "/api/self-service/billing/subscription/cancel";
const ERLEDIGT = { status: 200, body: { status: "done" } };
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const WECHSELRECHNUNG = "in_wechsel";
const OFFENER_WECHSEL_ZU_PRO = Object.freeze({
  pending_update: { expires_at: FOLGEPERIODE.beginn, subscription_items: [{ id: "si_kunde", price: PRO, quantity: 1 }] },
  latest_invoice: WECHSELRECHNUNG,
});

const offeneWechselrechnung = () =>
  rechnung({ id: WECHSELRECHNUNG, status: "open", total: PRO_MIT_STEUER, amount_due: PRO_MIT_STEUER });
const meldetFehler = async () => Response.json({ error: { message: "kaputt" } }, { status: 500 });

function betreiberLog(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  return { zeilenMit: (...teile) => zeilen.filter((zeile) => teile.every((teil) => zeile.includes(teil))), zeilen };
}

function pruefeEineZeile({ zeilenMit, zeilen }, teile, wozu) {
  assert.equal(zeilenMit(...teile).length, 1, `${wozu}: genau eine Zeile mit ${teile.join(", ")}, im Log steht: ${JSON.stringify(zeilen)}`);
}

test("Stripe löst den vorgemerkten Wechsel beim Kündigen nicht (HTTP 500): 502, Hermes versucht keine Änderung am Abo, das Log nennt den gescheiterten Vorgang", async (t) => {
  const log = betreiberLog(t);
  const stripe = stripeMit({
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
    stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: meldetFehler },
  });
  await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, planSlug: "business" } }, async ({ sende }) => {
    assert.deepEqual(await sende(KUENDIGEN), NICHT_VERFUEGBAR);
  });
  assert.deepEqual(
    stripe.schreibzugriffe().map(({ name }) => name),
    [STRIPE_AUFTRAG.ZEITPLAN_LOESEN],
    "solange der vorgemerkte Wechsel am Abo hängt, ändert Hermes das Abo nicht",
  );
  assert.notEqual(
    log.zeilenMit("releaseSubscriptionSchedule", "HTTP 500").length,
    0,
    `der Betreiber sieht, welcher Vorgang bei Stripe scheiterte, im Log steht: ${JSON.stringify(log.zeilen)}`,
  );
});

test("Stripe storniert die offene Wechselrechnung beim Kündigen nicht (HTTP 500): der Kunde bekommt Erfolg, das Log nennt Kunde und Vorgang, weil die Rechnung noch abgebucht werden kann", async (t) => {
  const log = betreiberLog(t);
  const stripe = stripeMit({
    abos: [abo(OFFENER_WECHSEL_ZU_PRO)],
    rechnungen: [offeneWechselrechnung()],
    stoerung: { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: meldetFehler },
  });
  await mitKunde({ stripe }, async ({ sende }) => {
    assert.deepEqual(await sende(KUENDIGEN), ERLEDIGT);
  });
  pruefeEineZeile(log, [`tenant=${KUNDE.tenant}`, "voidInvoice", "HTTP 500"], "der Betreiber erfährt von der offenen Rechnung");
});

test("Nach der Kündigung scheitert der Abgleich, weil die Bereitstellung der Nummer wirft: der Kunde bekommt Erfolg, das Log nennt Kunde und Grund", async (t) => {
  const log = betreiberLog(t);
  const grund = "Nummernbestand nicht erreichbar";
  const provision = async () => {
    throw new Error(grund);
  };
  const stripe = stripeMit({ abos: [abo()] });
  await mitKunde({ stripe, provision }, async ({ sende }) => {
    assert.deepEqual(await sende(KUENDIGEN), ERLEDIGT);
  });
  assert.equal(stripe.objekt(KUNDE.abo).cancel_at_period_end, true, "die Kündigung steht bei Stripe");
  pruefeEineZeile(log, [`tenant=${KUNDE.tenant}`, grund], "der Betreiber erfährt vom gescheiterten Abgleich");
});

test("Die Kündigung eines Kunden hängt bei Stripe: ein anderer Kunde kann trotzdem sofort kündigen, danach wird auch die erste fertig", async () => {
  const haengt = Promise.withResolvers();
  const freigabe = Promise.withResolvers();
  const haeltErstenKundenAuf = async (adresse, _optionen, antworten) => {
    if (String(adresse).endsWith(`/${KUNDE.abo}`)) {
      haengt.resolve("hängt bei Stripe");
      await freigabe.promise;
    }
    return antworten();
  };
  const stripe = stripeMit({
    abos: [abo(), abo({ id: ZWEITER_KUNDE.abo, customer: ZWEITER_KUNDE.stripe })],
    objekte: [{ ...stripeKunde(), id: ZWEITER_KUNDE.stripe }],
    stoerung: { [STRIPE_AUFTRAG.ABO_AENDERN]: haeltErstenKundenAuf },
  });
  const zweiteKopie = { ...LAUFENDE_KOPIE, subscriptionId: ZWEITER_KUNDE.abo };
  await mitKunde({ stripe, zweiteKopie }, async ({ sende }) => {
    const erste = sende(KUENDIGEN);
    try {
      assert.equal(await Promise.race([haengt.promise, erste]), "hängt bei Stripe");
      assert.deepEqual(await sende(KUENDIGEN, { als: ZWEITER_KUNDE }), ERLEDIGT, "der zweite Kunde wartet nicht auf den ersten");
      assert.equal(stripe.objekt(ZWEITER_KUNDE.abo).cancel_at_period_end, true, "die Kündigung des zweiten Kunden steht bei Stripe");
      assert.equal(stripe.objekt(KUNDE.abo).cancel_at_period_end, false, "die Kündigung des ersten Kunden hängt noch");
    } finally {
      freigabe.resolve();
      await Promise.allSettled([erste]);
    }
    assert.deepEqual(await erste, ERLEDIGT, "sobald Stripe antwortet, ist auch der erste Kunde fertig");
  });
});

test("Messwerte: Zeitplan lösen, Kündigung setzen und Wechselrechnung stornieren zählen beim Kündigen je einmal unter ihrem Namen", async () => {
  const vorgaenge = ["abo-kuendigung-aendern", "rechnung-stornieren", "zeitplan-loesen"];
  const stripe = stripeMit({
    abos: [abo({ ...OFFENER_WECHSEL_ZU_PRO, schedule: ZEITPLAN })],
    rechnungen: [offeneWechselrechnung()],
    objekte: [zeitplan([phase(STARTER, PERIODE)])],
  });
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitKunde({ stripe }, async ({ sende }) => {
      assert.deepEqual(await sende(KUENDIGEN), ERLEDIGT);
    });
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });
  assert.deepEqual(
    punkte.filter(({ vorgang }) => vorgaenge.includes(vorgang)),
    vorgaenge.map((vorgang) => ({ anbieter: "stripe", vorgang, ergebnis: "ok", wert: 1 })),
    `der Export enthält: ${JSON.stringify(punkte)}`,
  );
});
