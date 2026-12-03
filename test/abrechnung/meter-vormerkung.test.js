import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_MEHRFACH = 300;
const HTTP_ABGELEHNT = 400;
const HTTP_KONFLIKT = 409;
const HTTP_ZU_VIELE = 429;
const HTTP_STOERUNG = 500;
const MINUTE = "voice_minute";
const ZEITPUNKT = "2026-11-01T00:00:00.000Z";
const SMS = "sms";
const VORMERKUNG_LOG = "[meter] vormerkung fehlgeschlagen:";
const MELDUNG_LOG = "[meter] reportMeter fehlgeschlagen:";
const MARKE_LOG = "[meter] gesendet-marke fehlgeschlagen:";
const UNGEKLAERT_LOG = "[billing] meter ungeklaert:";

const meterAnfragen = [];
const stripeStand = { status: HTTP_OK };

const stripeServer = http.createServer((anfrage, antwort) => {
  let koerper = "";
  anfrage.on("data", (teil) => {
    koerper += teil;
  });
  anfrage.on("end", () => {
    const meter = anfrage.url === "/v1/billing/meter_events";
    if (meter) {
      const felder = new URLSearchParams(koerper);
      meterAnfragen.push({
        schluessel: anfrage.headers["idempotency-key"],
        mandant: felder.get("payload[tenant_ref]"),
        menge: felder.get("payload[value]"),
      });
    }
    antwort.writeHead(meter ? stripeStand.status : HTTP_OK, { "content-type": "application/json" });
    antwort.end("{}");
  });
});
stripeServer.listen(0, "127.0.0.1");
await once(stripeServer, "listening");
after(() => {
  stripeServer.closeAllConnections();
  stripeServer.close();
});

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: `http://127.0.0.1:${stripeServer.address().port}`,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_vormerkung",
  STRIPE_BUSINESS_PRICE_ID: "price_business_vormerkung",
  BILLING_FLUSH_EPOCH: "2000-01-01T00:00:00.000Z",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
});

const { starteHermesMitPglite } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@vormerkung.invalid", ohneStartanruf: true });
const store = await import("../../src/store.js");

const STOERUNG_SQL = `CREATE FUNCTION schreiben_weg() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
const VORMERKUNG_STOERUNG_SQL = `CREATE TRIGGER vormerkung_weg BEFORE UPDATE ON usage_event
  FOR EACH ROW WHEN (NEW.meter_schluessel IS NOT NULL AND OLD.meter_schluessel IS NULL) EXECUTE FUNCTION schreiben_weg()`;
const VORMERKUNG_HEILUNG_SQL = "DROP TRIGGER vormerkung_weg ON usage_event";
const MARKE_STOERUNG_SQL = `CREATE TRIGGER marke_weg BEFORE UPDATE ON usage_event
  FOR EACH ROW WHEN (NEW.stripe_meter_sent AND NOT OLD.stripe_meter_sent) EXECUTE FUNCTION schreiben_weg()`;
const MARKE_HEILUNG_SQL = "DROP TRIGGER marke_weg ON usage_event";
const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const ZEILEN_SQL = `SELECT id, stripe_meter_sent AS gesendet, meter_schluessel AS schluessel,
  meter_vorgemerkt_am IS NOT NULL AS vorgemerkt FROM usage_event WHERE tenant_id = $1 AND id LIKE $2 ORDER BY id`;
const LEEREN_SQL = "DELETE FROM usage_event WHERE tenant_id = $1";
const VORMERKEN_SQL = `UPDATE usage_event SET meter_schluessel = $2,
  meter_vorgemerkt_am = now() - $3::interval WHERE tenant_id = $1 AND id = $4`;

let eingerichtet;

async function einrichten() {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.exec(STOERUNG_SQL);
  return { hermes, tenantId, sessionCookie };
}

async function aufbau(t, praefix) {
  eingerichtet ??= einrichten();
  const { hermes, tenantId, sessionCookie } = await eingerichtet;
  const { db } = hermes;
  const alsMandant = (sql, ...werte) =>
    db.transaction(async (transaktion) => {
      await transaktion.query(MANDANT_SQL, [tenantId]);
      return (await transaktion.query(sql, [tenantId, ...werte])).rows;
    });
  await store.drainFlushes();
  await alsMandant(LEEREN_SQL);
  meterAnfragen.length = 0;
  stripeStand.status = HTTP_OK;
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  const id = (name) => `ue_${praefix}_${name}`;
  const buche = async (name, menge, kind = MINUTE) => {
    await store.recordUsageEventBestaetigt({ id: id(name), tenantId, kind, quantity: menge, costCents: menge });
  };
  const lauf = async () => {
    meterAnfragen.length = 0;
    const antwort = await hermes.anfrage("/api/billing/flush-meters", { method: "POST", headers: { cookie: sessionCookie } });
    assert.equal(antwort.status, HTTP_OK);
    return antwort.json();
  };
  const meldungen = (kopf) => {
    const zeilen = fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments);
    return zeilen.filter(([erstes]) => erstes === kopf);
  };
  const zeilen = () => alsMandant(ZEILEN_SQL, `ue_${praefix}_%`);
  const schluessel = (name, kind = MINUTE) => `meter_${tenantId}_${kind}_${id(name)}`;
  const anfrageVon = (name, menge, kind) => ({ schluessel: schluessel(name, kind), mandant: tenantId, menge });
  const vormerkungVor = (name, alter) => alsMandant(VORMERKEN_SQL, schluessel(name), alter, id(name));
  return { db, tenantId, id, buche, lauf, meldungen, zeilen, schluessel, anfrageVon, vormerkungVor };
}

const bilanz = (sent, failed) => ({ sent, failed, skipped: 0, skipReason: null });
const nachSchluessel = (anfragen) => [...anfragen].sort((a, b) => a.schluessel.localeCompare(b.schluessel));
const offeneIds = (praefix) => {
  const offen = store.pendingMeterEvents().map((ereignis) => ereignis.id);
  return offen.filter((id) => id.startsWith(`ue_${praefix}_`)).sort();
};

test("Gesunde Datenbank: eine Meldung, die Zeilen tragen die Marke und den gesendeten Idempotency-Key", async (t) => {
  const a = await aufbau(t, "gesund");
  await a.buche("b", 3);
  await a.buche("a", 2);

  assert.deepEqual(await a.lauf(), bilanz(1, 0));

  assert.deepEqual(meterAnfragen, [a.anfrageVon("a", "5")]);
  assert.deepEqual(offeneIds("gesund"), []);
  assert.deepEqual(await a.zeilen(), [
    { id: a.id("a"), gesendet: true, schluessel: a.schluessel("a"), vorgemerkt: true },
    { id: a.id("b"), gesendet: true, schluessel: a.schluessel("a"), vorgemerkt: true },
  ]);
  assert.deepEqual(await a.lauf(), bilanz(0, 0));
  assert.deepEqual(meterAnfragen, []);
});

test("Je Art entsteht ein eigenes Bündel mit eigenem Schlüssel", async (t) => {
  const a = await aufbau(t, "arten");
  await a.buche("m", 2);
  await a.buche("s", 1, SMS);

  assert.deepEqual(await a.lauf(), bilanz(2, 0));

  assert.deepEqual(nachSchluessel(meterAnfragen), [a.anfrageVon("s", "1", SMS), a.anfrageVon("m", "2")]);
});

test("Scheitert die Gesendet-Marke, zählt nichts als gesendet; das alte Bündel geht unverändert, das neue Ereignis getrennt", async (t) => {
  const a = await aufbau(t, "marke");
  await a.buche("a", 2);
  await a.db.exec(MARKE_STOERUNG_SQL);

  assert.deepEqual(await a.lauf(), bilanz(0, 1));

  assert.deepEqual(meterAnfragen, [a.anfrageVon("a", "2")]);
  assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: a.schluessel("a"), vorgemerkt: true }]);
  assert.deepEqual(offeneIds("marke"), [a.id("a")]);
  assert.deepEqual(a.meldungen(MARKE_LOG), [[MARKE_LOG, "Datenbank weg"]]);
  assert.deepEqual(a.meldungen(MELDUNG_LOG), []);

  await a.db.exec(MARKE_HEILUNG_SQL);
  await a.buche("b", 7);

  assert.deepEqual(await a.lauf(), bilanz(2, 0));
  assert.deepEqual(nachSchluessel(meterAnfragen), [a.anfrageVon("a", "2"), a.anfrageVon("b", "7")]);
});

test("Scheitert die Vormerkung, geht keine Meldung an Stripe", async (t) => {
  const a = await aufbau(t, "vormerkung");
  await a.buche("a", 2);
  await a.db.exec(VORMERKUNG_STOERUNG_SQL);

  assert.deepEqual(await a.lauf(), bilanz(0, 1));

  assert.deepEqual(meterAnfragen, []);
  assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: null, vorgemerkt: false }]);
  assert.deepEqual(a.meldungen(VORMERKUNG_LOG), [[VORMERKUNG_LOG, "Datenbank weg"]]);

  await a.db.exec(VORMERKUNG_HEILUNG_SQL);
  assert.deepEqual(await a.lauf(), bilanz(1, 0));
});

test("Ein Ereignis ohne Zeile in der Tabelle wird nie gemeldet", async (t) => {
  const a = await aufbau(t, "ohnezeile");
  store.load().usageEvents.push({
    id: a.id("a"), tenantId: a.tenantId, callId: null, kind: MINUTE, quantity: 4, costCents: 4,
    occurredAt: ZEITPUNKT, stripeMeterSent: false,
  });

  assert.deepEqual(await a.lauf(), bilanz(0, 0));

  assert.deepEqual(meterAnfragen, []);
});

for (const alter of ["25 hours", "23 hours 1 minute"]) {
  test(`Eine offene Vormerkung im Alter von ${alter} wird nicht erneut gemeldet, sondern laut zurückgehalten`, async (t) => {
    const praefix = `alt${alter.replaceAll(" ", "")}`;
    const a = await aufbau(t, praefix);
    await a.buche("a", 2);
    await a.vormerkungVor("a", alter);

    assert.deepEqual(await a.lauf(), bilanz(0, 1));

    assert.deepEqual(meterAnfragen, []);
    assert.deepEqual(a.meldungen(UNGEKLAERT_LOG), [
      [UNGEKLAERT_LOG, `mandant=${a.tenantId} art=${MINUTE} schluessel=${a.schluessel("a")} menge=2`],
    ]);
    assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: a.schluessel("a"), vorgemerkt: true }]);
  });
}

test("Eine offene Vormerkung kurz vor der Grenze wird unter demselben Schlüssel erneut gemeldet", async (t) => {
  const a = await aufbau(t, "jung");
  await a.buche("a", 2);
  await a.vormerkungVor("a", "22 hours 59 minutes");

  assert.deepEqual(await a.lauf(), bilanz(1, 0));

  assert.deepEqual(meterAnfragen, [a.anfrageVon("a", "2")]);
  assert.deepEqual(a.meldungen(UNGEKLAERT_LOG), []);
});

for (const status of [HTTP_ABGELEHNT, HTTP_ZU_VIELE]) {
  test(`Lehnt Stripe den ersten Versuch mit ${status} ab, ist die Vormerkung gelöst und beides geht in einer Meldung raus`, async (t) => {
    const a = await aufbau(t, `abgelehnt${status}`);
    await a.buche("a", 2);
    stripeStand.status = status;

    assert.deepEqual(await a.lauf(), bilanz(0, 1));

    assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: null, vorgemerkt: false }]);
    assert.deepEqual(a.meldungen(MELDUNG_LOG), [[MELDUNG_LOG, `Stripe reportMeter fehlgeschlagen: HTTP ${status}`]]);
    stripeStand.status = HTTP_OK;
    await a.buche("b", 7);
    assert.deepEqual(await a.lauf(), bilanz(1, 0));
    assert.deepEqual(meterAnfragen, [a.anfrageVon("a", "9")]);
  });
}

for (const status of [HTTP_STOERUNG, HTTP_KONFLIKT, HTTP_MEHRFACH]) {
  test(`Antwortet Stripe ${status}, bleibt die Vormerkung und dieselbe Menge geht unter demselben Schlüssel erneut raus`, async (t) => {
    const a = await aufbau(t, `bleibt${status}`);
    await a.buche("a", 2);
    stripeStand.status = status;

    assert.deepEqual(await a.lauf(), bilanz(0, 1));

    assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: a.schluessel("a"), vorgemerkt: true }]);
    stripeStand.status = HTTP_OK;
    await a.buche("b", 7);
    assert.deepEqual(await a.lauf(), bilanz(2, 0));
    assert.deepEqual(nachSchluessel(meterAnfragen), [a.anfrageVon("a", "2"), a.anfrageVon("b", "7")]);
  });
}

test("Lehnt Stripe einen Wiederholungsversuch mit 400 ab, bleibt die Vormerkung", async (t) => {
  const a = await aufbau(t, "wiederholt");
  await a.buche("a", 2);
  stripeStand.status = HTTP_STOERUNG;
  await a.lauf();
  stripeStand.status = HTTP_ABGELEHNT;

  assert.deepEqual(await a.lauf(), bilanz(0, 1));

  assert.deepEqual(await a.zeilen(), [{ id: a.id("a"), gesendet: false, schluessel: a.schluessel("a"), vorgemerkt: true }]);
});
