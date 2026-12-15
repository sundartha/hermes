import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const VERLOREN_LOG = "[billing] ki-token-ereignis verloren:";
const HTTP_OK = 200;
const MENGE_VORHANDEN = 1200;
const MENGE_ZWEITER_VERSUCH = 3400;
const CENT = 7;

const stripe = http.createServer((anfrage, antwort) => {
  anfrage.resume();
  anfrage.on("end", () => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end("{}");
  });
});
stripe.listen(0, "127.0.0.1");
await once(stripe, "listening");
after(() => {
  stripe.closeAllConnections();
  stripe.close();
});

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: `http://127.0.0.1:${stripe.address().port}`,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_gleiche_id",
  STRIPE_BUSINESS_PRICE_ID: "price_business_gleiche_id",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
});

const { starteHermesMitPglite } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store.js");

const STOERUNG_SQL = `CREATE TABLE ki_ausfall (an boolean);
  CREATE FUNCTION ki_pruefen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.kind = 'ai_token' AND EXISTS (SELECT 1 FROM ki_ausfall) THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER ki_pruefen BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION ki_pruefen();`;
const AUSFALL_AN_SQL = "INSERT INTO ki_ausfall VALUES (true)";
const AUSFALL_AUS_SQL = "DELETE FROM ki_ausfall";
const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const ZEILEN_SQL = "SELECT quantity::int AS menge FROM usage_event WHERE tenant_id = $1 AND id = $2";

let eingerichtet;

async function einrichten() {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.exec(STOERUNG_SQL);
  return { hermes, tenantId };
}

async function aufbau(t) {
  eingerichtet ??= einrichten();
  const { hermes, tenantId } = await eingerichtet;
  const { db } = hermes;
  await db.query(AUSFALL_AUS_SQL);

  const eingabe = (id, quantity) => ({ id, tenantId, kind: "ai_token", quantity, costCents: CENT });
  const imSpiegel = (id) => {
    const { usageEvents } = store.load();
    return usageEvents.filter((ereignis) => ereignis.id === id).map((ereignis) => ereignis.quantity);
  };
  const zeilen = (id) =>
    db.transaction(async (transaktion) => {
      await transaktion.query(MANDANT_SQL, [tenantId]);
      return (await transaktion.query(ZEILEN_SQL, [tenantId, id])).rows.map((zeile) => zeile.menge);
    });
  async function vormerken(id) {
    store.recordUsageEvent(eingabe(id, MENGE_VORHANDEN));
    await store.drainFlushes();
  }
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const meldungen = () => fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments);
  const verloren = () => meldungen().filter(([kopf]) => kopf === VERLOREN_LOG);
  const verlustZeile = (quantity) => [VERLOREN_LOG, `mandant=${tenantId} anruf=null menge=${quantity} cost_cents=${CENT}`, "Datenbank weg"];

  const stoeren = () => db.query(AUSFALL_AN_SQL);
  return { eingabe, imSpiegel, zeilen, vormerken, verloren, verlustZeile, stoeren };
}

test("Scheitert das Einmal-Schreiben mit der Id eines ungemeldeten Ereignisses, bleibt dieses genau einmal im Spiegel", async (t) => {
  const lauf = await aufbau(t);
  await lauf.vormerken("ue_gleiche_id_ausfall");
  await lauf.stoeren();

  await store.recordUsageEventOhneVormerkung(lauf.eingabe("ue_gleiche_id_ausfall", MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(lauf.imSpiegel("ue_gleiche_id_ausfall"), [MENGE_VORHANDEN]);
  assert.deepEqual(lauf.verloren(), []);
});

test("Scheitert das Einmal-Schreiben eines neuen Ereignisses, steht es nicht im Spiegel und genau eine Logzeile nennt den Verlust", async (t) => {
  const lauf = await aufbau(t);
  await lauf.stoeren();

  await store.recordUsageEventOhneVormerkung(lauf.eingabe("ue_neu_ausfall", MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(lauf.imSpiegel("ue_neu_ausfall"), []);
  assert.deepEqual(lauf.verloren(), [lauf.verlustZeile(MENGE_ZWEITER_VERSUCH)]);
});

test("Gelingt das Einmal-Schreiben, steht das Ereignis genau einmal im Spiegel und in der Datenbank", async (t) => {
  const lauf = await aufbau(t);

  await store.recordUsageEventOhneVormerkung(lauf.eingabe("ue_neu_gelingt", MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(lauf.imSpiegel("ue_neu_gelingt"), [MENGE_ZWEITER_VERSUCH]);
  assert.deepEqual(await lauf.zeilen("ue_neu_gelingt"), [MENGE_ZWEITER_VERSUCH]);
  assert.deepEqual(lauf.verloren(), []);
});

test("Gelingt das Einmal-Schreiben mit vorhandener Id, bleibt es bei dem einen vorhandenen Ereignis", async (t) => {
  const lauf = await aufbau(t);
  await lauf.vormerken("ue_gleiche_id_gelingt");

  await store.recordUsageEventOhneVormerkung(lauf.eingabe("ue_gleiche_id_gelingt", MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(lauf.imSpiegel("ue_gleiche_id_gelingt"), [MENGE_VORHANDEN]);
  assert.deepEqual(await lauf.zeilen("ue_gleiche_id_gelingt"), [MENGE_VORHANDEN]);
});

test("Zweimal dieselbe Id gebucht ergibt ein Ereignis im Spiegel mit der ersten Menge", async (t) => {
  const lauf = await aufbau(t);

  const erstes = store.recordUsageEvent(lauf.eingabe("ue_doppelt_gebucht", MENGE_VORHANDEN));
  const zweites = store.recordUsageEvent(lauf.eingabe("ue_doppelt_gebucht", MENGE_ZWEITER_VERSUCH));
  await store.drainFlushes();

  assert.equal(zweites, erstes);
  assert.deepEqual(lauf.imSpiegel("ue_doppelt_gebucht"), [MENGE_VORHANDEN]);
});
