import { test } from "node:test";
import assert from "node:assert/strict";

import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { withFetch } from "../helpers.js";
import {
  BESTELLANTWORT,
  BESTELLSTATUS,
  kundenreferenz,
  telnyxMitBestellungen,
} from "../helpers/telnyx-bestellungen.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-kauf-key-frist";

const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher } = await oeffneFassadeAufPglite();
const { NUMBER_STATUS } = speicher;

const E164 = "+12025550100";
const GEKAUFTE_NUMMERN_ID = "pn_gekauft";
const KAUF_FRIST_MS = 30_000;
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const TENANT = "t_user1";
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

function kaufLauf(state, numberId) {
  return handleProvisionJob(state, { payload: { numberId } }, { provisioner: numberProvisioning(), logger: STILL, opts: ARGS });
}

async function lauf(telnyx, arbeit) {
  let ergebnis;
  await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      ergebnis = await arbeit().then(
        (wert) => ({ wert }),
        (fehler) => ({ fehler }),
      );
    }),
  );
  return ergebnis;
}

test("orderNumber ohne Kundenreferenz bestellt nicht: keine HTTP-Anfrage an Telnyx", async () => {
  const anfragen = [];
  const telnyx = telnyxMitBestellungen({ e164: E164 });
  await withFetch(
    (url, init) => {
      anfragen.push(String(url));
      return telnyx.fetchImpl(url, init);
    },
    async () => {
      await assert.rejects(numberProvisioning().orderNumber({ e164: E164, idempotencyKey: "order_num_7" }));
      await assert.rejects(numberProvisioning().orderNumber({ e164: E164, customerReference: "" }));
    },
  );
  assert.deepEqual(anfragen, [], "jede Bestellung bei Telnyx trägt eine Kundenreferenz, ohne sie gibt es keine");
});

test("Kauf ohne Antwort: Frist 30 s, Kundenreferenz im Körper, kein Idempotency-Key, genau eine Bestellung", async () => {
  const telnyx = telnyxMitBestellungen({ e164: E164 });
  telnyx.bestellantwort = BESTELLANTWORT.VERLOREN;
  let fehler;
  const fristen = await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      fehler = await numberProvisioning()
        .orderNumber({ e164: E164, connectionId: "conn_1", customerReference: kundenreferenz("num_7") })
        .catch((err) => err);
    }),
  );
  assert.ok(fehler instanceof Error, "ohne Antwort endet die Bestellung mit einem Fehler");
  assert.deepEqual(fristen, [KAUF_FRIST_MS], "die Bestellung mit Kundenreferenz geht an Telnyx und wartet höchstens 30 s");
  assert.equal(telnyx.bestellungen.length, 1);
  const [bestellung] = telnyx.bestellungen;
  assert.equal(bestellung.koerper.customer_reference, "hermes-num_7", "die Bestellung trägt die Kundenreferenz der Nummer");
  assert.equal(bestellung.headers["Idempotency-Key"], undefined, "die Bestellung trägt keinen Idempotency-Key mehr");
});

test("Jede Bestellung trägt customer_reference gleich hermes-<numberId> und keinen Idempotency-Key, die Nummer wird aktiv", async () => {
  const state = angefragteNummer("num_referenz");
  const telnyx = telnyxMitBestellungen({ e164: E164 });

  const ergebnis = await lauf(telnyx, () => kaufLauf(state, "num_referenz"));

  assert.equal(ergebnis.fehler, undefined, String(ergebnis.fehler?.message));
  assert.equal(telnyx.bestellungen.length, 1);
  const [bestellung] = telnyx.bestellungen;
  assert.equal(bestellung.koerper.customer_reference, "hermes-num_referenz", "die Bestellung trägt die Kundenreferenz der Nummer");
  assert.equal(bestellung.headers["Idempotency-Key"], undefined, "die Bestellung trägt keinen Idempotency-Key mehr");
  assert.equal(nummerVon(state, "num_referenz").status, NUMBER_STATUS.ACTIVE);
});

test("Antwort der Bestellung geht verloren: der nächste Anstoß findet die Bestellung über die Kundenreferenz und übernimmt ihre Nummer, eine Bestellung", async () => {
  const state = angefragteNummer("num_kauf");
  const telnyx = telnyxMitBestellungen({ e164: E164, providerNumberId: GEKAUFTE_NUMMERN_ID });
  telnyx.bestellantwort = BESTELLANTWORT.VERLOREN;
  await lauf(telnyx, () => kaufLauf(state, "num_kauf"));
  assert.equal(nummerVon(state, "num_kauf").status, NUMBER_STATUS.PROVISIONING, "nach verlorener Antwort bleibt die Nummer in Einrichtung");

  telnyx.bestellantwort = BESTELLANTWORT.OK;
  await lauf(telnyx, () => kaufLauf(state, "num_kauf"));

  assert.equal(telnyx.bestellungen.length, 1, "der zweite Anstoß bestellt nicht neu, er übernimmt die Bestellung des ersten");
  assert.ok(telnyx.nachfragen.includes("hermes-num_kauf"), "Hermes fragt Telnyx nach Bestellungen mit der Kundenreferenz der Nummer");
  const nummer = nummerVon(state, "num_kauf");
  assert.equal(nummer.status, NUMBER_STATUS.ACTIVE, "die Nummer aus der gefundenen Bestellung ist aktiv");
  assert.equal(nummer.e164, E164);
  assert.equal(nummer.providerNumberId, GEKAUFTE_NUMMERN_ID);
});

test("Telnyx meldet die Bestellung der Referenz als pending: keine neue Bestellung, die Nummer bleibt provisioning, ein späterer Anstoß übernimmt sie", async () => {
  const state = angefragteNummer("num_offen");
  const telnyx = telnyxMitBestellungen({
    e164: E164,
    providerNumberId: GEKAUFTE_NUMMERN_ID,
    vorhandene: [{ referenz: kundenreferenz("num_offen"), status: BESTELLSTATUS.OFFEN, e164: E164 }],
  });

  const ergebnis = await lauf(telnyx, () => kaufLauf(state, "num_offen"));

  assert.equal(ergebnis.fehler, undefined, "eine offene Bestellung ist kein Fehler des Laufs");
  assert.equal(telnyx.bestellungen.length, 0, "solange Telnyx die Bestellung als pending meldet, bestellt Hermes nicht neu");
  assert.equal(nummerVon(state, "num_offen").status, NUMBER_STATUS.PROVISIONING);

  telnyx.auftraege[0].status = BESTELLSTATUS.ERFOLG;
  await lauf(telnyx, () => kaufLauf(state, "num_offen"));

  assert.equal(telnyx.bestellungen.length, 0);
  assert.equal(nummerVon(state, "num_offen").status, NUMBER_STATUS.ACTIVE, "ist die Bestellung erfolgreich, übernimmt der spätere Anstoß ihre Nummer");
  assert.equal(nummerVon(state, "num_offen").e164, E164);
});
