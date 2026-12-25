import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FOLGEPERIODE,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  STARTER_MIT_STEUER,
  ZEITPLAN,
  abo,
  mitKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE } from "../helpers/abo-verwalten-server.js";
import { phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { NEUER_ZEITPLAN } from "../helpers/stripe-zeitplaene.js";

const STAND = "/api/self-service/billing/subscription";
const ZU_STARTER = `${STAND}/downgrade`;
const BEI_PRO_BLEIBEN = `${STAND}/keep-pro`;

const ERLEDIGT = { status: 200, body: { status: "done" } };
const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business" });
const UNBEKANNT = Object.freeze({ ...STARTER, id: "price_unbekannt" });
const MITTE_DES_MONATS_MS = ((PERIODE.beginn + PERIODE.ende) / 2) * 1000;

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: MITTE_DES_MONATS_MS });

const stripeMitPro = (felder, objekte = []) =>
  stripeMit({
    abos: [abo({ preis: PRO, ...felder })],
    naechsterBetrag: {
      [KUNDE.abo]: { amount_due: PRO_MIT_STEUER },
      [ZEITPLAN]: { amount_due: PRO_MIT_STEUER },
      [NEUER_ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
    },
    objekte,
  });

const proUndDanach = (preis) => {
  const phasen = [phase(PRO, PERIODE), phase(preis, FOLGEPERIODE)].map((angaben) => ({ ...angaben, automatic_tax: { enabled: true } }));
  return stripeMitPro({ schedule: ZEITPLAN }, [UNBEKANNT, zeitplan(phasen)]);
};

async function proLaeuftOhneVormerkung(h) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, cancelAt, scheduledChange } = body.subscription;
  assert.deepEqual({ planSlug, cancelAt, scheduledChange }, { planSlug: "business", cancelAt: null, scheduledChange: null }, "Tarif und Vormerkungen im Stand");
}

for (const liftsCancellation of ["ja", 1, null]) {
  test(`Pro, Wechsel zu Starter mit ungültigem liftsCancellation ${JSON.stringify(liftsCancellation)}: 400 invalid_body, danach läuft nichts weiter, Pro bleibt ohne Vormerkung, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitPro();
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER, { body: { liftsCancellation } }), { status: 400, body: { error: "invalid_body" } });
      assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), ERLEDIGT, "ein gültiger Auftrag danach, er läuft hinter allem, was der abgewiesene noch täte");
      await proLaeuftOhneVormerkung(h);
    });
    assert.deepEqual(stripe.schreibzugriffe(), [], "der abgewiesene Auftrag schreibt nichts bei Stripe");
  });
}

test("Pro mit einem Zeitplan, in dem danach ein unbekannter Preis steht, „Bei Pro bleiben“: 409 subscription_unclear statt einer Erfolgsmeldung, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const stripe = proUndDanach(UNBEKANNT);
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), { status: 409, body: { error: "subscription_unclear" } });
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

test("Pro mit einem Zeitplan, in dem auch der nächste Monat Pro ist, „Bei Pro bleiben“: erledigt, Pro läuft weiter, der Zeitplan bleibt am Abo", async (t) => {
  haltUhrAn(t);
  const stripe = proUndDanach(PRO);
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
    await proLaeuftOhneVormerkung(h);
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
  assert.equal(stripe.objekt(KUNDE.abo).schedule, ZEITPLAN, "der Zeitplan hängt weiter am Abo");
});
