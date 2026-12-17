import { test } from "node:test";
import assert from "node:assert/strict";

import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { withFetch } from "../helpers.js";
import {
  BESTELLANTWORT,
  BESTELLSTATUS,
  kundenreferenz,
  telnyxMitBestellungen,
} from "../helpers/telnyx-bestellungen.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-kauf-aufgegeben";

const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher } = await oeffneFassadeAufPglite();
const { NUMBER_STATUS } = speicher;

const AUFGEGEBEN_ZAEHLER = "hermes.number_order.given_up";
const GESCHEITERTE_BESTELLUNGEN_BIS_AUFGABE = 3;
const EXPORT_INTERVALL_MS = 60_000;
const KANDIDATEN = ["+12025550100", "+12025550101", "+12025550102", "+12025550103", "+12025550104"];
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const TENANT = "t_kauf_aufgegeben";
const STILL = { log: () => {}, warn: () => {} };

function angefragteNummer(numberId) {
  const state = speicher.load();
  if (!state.tenants.some((tenant) => tenant.id === TENANT)) state.tenants.push({ id: TENANT, status: "active" });
  state.numbers.push({
    id: numberId,
    e164: null,
    tenantId: TENANT,
    provider: "telnyx",
    country: "US",
    language: "en",
    status: NUMBER_STATUS.PROVISIONING,
    providerNumberId: null,
  });
  return state;
}

const nummerVon = (state, numberId) => state.numbers.find((nummer) => nummer.id === numberId);

const gescheitert = (numberId, anzahl) =>
  Array.from({ length: anzahl }, (_, stelle) => ({
    referenz: kundenreferenz(numberId),
    status: BESTELLSTATUS.GESCHEITERT,
    e164: KANDIDATEN[stelle],
  }));

async function kaufLauf(telnyx, state, numberId) {
  let ergebnis;
  await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      ergebnis = await handleProvisionJob(
        state,
        { payload: { numberId } },
        { provisioner: numberProvisioning(), logger: STILL, opts: ARGS },
      ).then(
        (wert) => ({ wert }),
        (fehler) => ({ fehler }),
      );
    }),
  );
  return ergebnis;
}

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const zahl = (punkt) => Number(punkt.asInt ?? punkt.asDouble);

async function aufgegebenGezaehlt({ telemetrie, empfaenger }) {
  await telemetrie.spuele();
  const letzter = empfaenger.exporte.at(-1) ?? { resourceMetrics: [] };
  return metrikenVon(letzter)
    .filter((metrik) => metrik.name === AUFGEGEBEN_ZAEHLER && metrik.sum)
    .flatMap((metrik) => metrik.sum.dataPoints)
    .reduce((summe, punkt) => summe + zahl(punkt), 0);
}

async function mitMessung(lauf) {
  const empfaenger = await startEmpfaenger();
  try {
    const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: EXPORT_INTERVALL_MS });
    try {
      return await lauf({ telemetrie, empfaenger });
    } finally {
      await telemetrie.stoppe();
    }
  } finally {
    await empfaenger.stop();
  }
}

test("Drei Bestellungen der Kundenreferenz sind bei Telnyx gescheitert: kein vierter Kauf, Nummer failed mit Kennzeichnung Kauf aufgegeben, Zähler steigt um 1", async () => {
  await mitMessung(async (messung) => {
    const state = angefragteNummer("num_drei_gescheitert");
    const telnyx = telnyxMitBestellungen({
      e164: KANDIDATEN[0],
      kandidaten: KANDIDATEN,
      vorhandene: gescheitert("num_drei_gescheitert", GESCHEITERTE_BESTELLUNGEN_BIS_AUFGABE),
    });
    const vorher = await aufgegebenGezaehlt(messung);

    await kaufLauf(telnyx, state, "num_drei_gescheitert");

    assert.equal(telnyx.bestellungen.length, 0, "nach drei gescheiterten Bestellungen der Kundenreferenz bestellt Hermes kein viertes Mal");
    const nummer = nummerVon(state, "num_drei_gescheitert");
    assert.equal(nummer.status, NUMBER_STATUS.FAILED);
    assert.ok(nummer.kaufAufgegebenAt, "der Nummernsatz trägt die Kennzeichnung Kauf aufgegeben");
    assert.equal(await aufgegebenGezaehlt(messung), vorher + 1, `${AUFGEGEBEN_ZAEHLER} steigt beim Aufgeben um genau 1`);

    await kaufLauf(telnyx, state, "num_drei_gescheitert");
    assert.equal(telnyx.bestellungen.length, 0, "ein weiterer Lauf für die aufgegebene Nummer kauft nicht");
  });
});

for (const [beiTelnyxGescheitert, erwarteteBestellungen] of [
  [0, 3],
  [1, 2],
  [2, 1],
]) {
  test(`${beiTelnyxGescheitert} Bestellungen bei Telnyx gescheitert, jede neue wird sofort abgelehnt: Hermes bestellt ${erwarteteBestellungen}-mal mit der Kundenreferenz und gibt nach der dritten gescheiterten auf`, async () => {
    await mitMessung(async (messung) => {
      const numberId = `num_abgelehnt_${beiTelnyxGescheitert}`;
      const state = angefragteNummer(numberId);
      const telnyx = telnyxMitBestellungen({
        e164: KANDIDATEN[0],
        kandidaten: KANDIDATEN,
        vorhandene: gescheitert(numberId, beiTelnyxGescheitert),
      });
      telnyx.bestellantwort = BESTELLANTWORT.ABGELEHNT;
      const vorher = await aufgegebenGezaehlt(messung);

      await kaufLauf(telnyx, state, numberId);

      assert.equal(
        telnyx.bestellungen.length,
        erwarteteBestellungen,
        "Hermes bestellt neu, bis drei Bestellungen der Kundenreferenz gescheitert sind, und nicht öfter",
      );
      assert.ok(
        telnyx.bestellungen.every((bestellung) => bestellung.koerper.customer_reference === kundenreferenz(numberId)),
        "jede Bestellung trägt die Kundenreferenz der Nummer",
      );
      const nummer = nummerVon(state, numberId);
      assert.equal(nummer.status, NUMBER_STATUS.FAILED);
      assert.ok(nummer.kaufAufgegebenAt, "der Nummernsatz trägt die Kennzeichnung Kauf aufgegeben");
      assert.equal(await aufgegebenGezaehlt(messung), vorher + 1, `${AUFGEGEBEN_ZAEHLER} steigt beim Aufgeben um genau 1`);
    });
  });
}

test("Nur das Aufgeben nach drei gescheiterten Bestellungen kennzeichnet und zählt: eine leere Suche lässt die Nummer failed ohne Kennzeichnung und ohne Zähler", async () => {
  await mitMessung(async (messung) => {
    const leer = angefragteNummer("num_leere_suche");
    const ohneKandidaten = telnyxMitBestellungen({ e164: KANDIDATEN[0], kandidaten: [] });
    const vorher = await aufgegebenGezaehlt(messung);

    await kaufLauf(ohneKandidaten, leer, "num_leere_suche");

    assert.equal(nummerVon(leer, "num_leere_suche").status, NUMBER_STATUS.FAILED);
    assert.ok(!nummerVon(leer, "num_leere_suche").kaufAufgegebenAt, "eine leere Suche ist kein Aufgeben des Kaufs");
    assert.equal(await aufgegebenGezaehlt(messung), vorher, "eine leere Suche zählt nicht als aufgegebener Kauf");

    const aufgegeben = angefragteNummer("num_nach_leerer_suche");
    const telnyx = telnyxMitBestellungen({
      e164: KANDIDATEN[0],
      kandidaten: KANDIDATEN,
      vorhandene: gescheitert("num_nach_leerer_suche", GESCHEITERTE_BESTELLUNGEN_BIS_AUFGABE),
    });
    await kaufLauf(telnyx, aufgegeben, "num_nach_leerer_suche");

    assert.ok(nummerVon(aufgegeben, "num_nach_leerer_suche").kaufAufgegebenAt, "drei gescheiterte Bestellungen kennzeichnen den Nummernsatz");
    assert.equal(await aufgegebenGezaehlt(messung), vorher + 1, "Kennzeichnung und Zähler entstehen nur zusammen");
  });
});

const HTTP_ZU_VIELE_ANFRAGEN = 429;
const HTTP_SERVERFEHLER = 500;
const HTTP_DIENST_GESTOERT = 503;

for (const stoerungsstatus of [HTTP_ZU_VIELE_ANFRAGEN, HTTP_SERVERFEHLER, HTTP_DIENST_GESTOERT]) {
  test(`Telnyx antwortet auf die Bestellung mit ${stoerungsstatus}: kein zweiter Kandidat, Nummer bleibt provisioning, kein Aufgeben und kein Zähler`, async () => {
    await mitMessung(async (messung) => {
      const numberId = `num_stoerung_${stoerungsstatus}`;
      const state = angefragteNummer(numberId);
      const telnyx = telnyxMitBestellungen({
        e164: KANDIDATEN[0],
        kandidaten: KANDIDATEN,
        vorhandene: gescheitert(numberId, GESCHEITERTE_BESTELLUNGEN_BIS_AUFGABE - 1),
      });
      telnyx.bestellantwort = BESTELLANTWORT.STOERUNG;
      telnyx.stoerungsstatus = stoerungsstatus;
      const vorher = await aufgegebenGezaehlt(messung);

      await kaufLauf(telnyx, state, numberId);

      assert.equal(telnyx.bestellungen.length, 1, `nach ${stoerungsstatus} bestellt Hermes im selben Lauf keinen weiteren Kandidaten`);
      const nummer = nummerVon(state, numberId);
      assert.equal(nummer.status, NUMBER_STATUS.PROVISIONING, `nach ${stoerungsstatus} bleibt die Nummer provisioning`);
      assert.ok(!nummer.kaufAufgegebenAt, `${stoerungsstatus} zählt nicht als gescheiterte Bestellung`);
      assert.equal(await aufgegebenGezaehlt(messung), vorher, `${stoerungsstatus} erhöht ${AUFGEGEBEN_ZAEHLER} nicht`);
    });
  });
}

test("Telnyx legt die Bestellung trotz 503 an: der nächste Anstoß findet sie über die Kundenreferenz und kauft nicht ein zweites Mal", async () => {
  const numberId = "num_angelegt_trotz_stoerung";
  const state = angefragteNummer(numberId);
  const telnyx = telnyxMitBestellungen({ e164: KANDIDATEN[0], kandidaten: KANDIDATEN });
  telnyx.bestellantwort = BESTELLANTWORT.STOERUNG;
  telnyx.angelegtTrotzStoerung = true;

  await kaufLauf(telnyx, state, numberId);
  assert.equal(telnyx.bestellungen.length, 1, "nach 503 bestellt Hermes im selben Lauf keinen weiteren Kandidaten");
  assert.equal(nummerVon(state, numberId).status, NUMBER_STATUS.PROVISIONING, "nach 503 bleibt die Nummer provisioning");

  telnyx.bestellantwort = BESTELLANTWORT.OK;
  await kaufLauf(telnyx, state, numberId);

  assert.equal(telnyx.bestellungen.length, 1, "es gibt genau eine Bestellung");
  const nummer = nummerVon(state, numberId);
  assert.equal(nummer.status, NUMBER_STATUS.ACTIVE, "der nächste Anstoß übernimmt die trotz 503 angelegte Bestellung");
  assert.equal(nummer.e164, KANDIDATEN[0]);
});
