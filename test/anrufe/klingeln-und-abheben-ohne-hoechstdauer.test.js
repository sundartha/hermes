import { test } from "node:test";
import assert from "node:assert/strict";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_klingelt_weiter";
const ZEITGRENZE_MS = 120_000;
const LAENGER_ALS_1800_S = 1_900;
const KNAPP_UEBER_7200_S = 7_230;
const ELEVENLABS_HOECHSTDAUER_S = 7_200;
const GERADE_ABGEHOBEN_S = 5;
const EIGENE_HOECHSTDAUER_S = 180;
const KNAPP_UEBER_EIGENER_HOECHSTDAUER_S = 190;
const MS_JE_SEKUNDE = 1_000;

const { store, db, aufgelegt } = await fristBootPgStarten({
  mandant: MANDANT,
  vorDemServer: async (db) => {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
    await db.query("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", [MANDANT]);
    await db.query("SELECT set_config('app.current_tenant', '', false)");
    await db.exec(`CREATE FUNCTION frist_unlesbar() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'frist nicht lesbar'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER frist_unlesbar BEFORE UPDATE OF lease_bis ON anruf_frist FOR EACH ROW
      WHEN (NEW.art = 'hoechstdauer' AND NEW.lease_bis IS DISTINCT FROM OLD.lease_bis) EXECUTE FUNCTION frist_unlesbar()`);
  },
});
const { warteBis } = await import("../pg-helpers.js");

const {
  rows: [{ jetzt }],
} = await db.query("SELECT now() AS jetzt");
const isoVor = (sekunden) => new Date(Date.parse(jetzt) - sekunden * MS_JE_SEKUNDE).toISOString();

async function anruf(direction, twilioSid, felder) {
  const call = store.createCall({
    direction,
    from: "+4915799990072",
    to: "+4915799990073",
    tenantId: MANDANT,
    provider: "telnyx",
    twilioSid,
  });
  Object.assign(call, { status: "active", ...felder });
  await store.persistCall(call.id);
  return call;
}

test("Ist die Frist in der Datenbank nicht lesbar, beendet der Fristenlauf weder einen seit 1900 s klingelnden eingehenden noch einen seit 5 s abgehobenen Anruf ohne eigene Hoechstdauer, aber einen nie abgehobenen eingehenden 7200 s nach dem Beginn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const klingelt = await anruf("inbound", "CA_klingelt", { startedAt: isoVor(LAENGER_ALS_1800_S) });
  const abgehoben = await anruf("outbound", "CA_abgehoben", {
    startedAt: isoVor(LAENGER_ALS_1800_S),
    answeredAt: isoVor(GERADE_ABGEHOBEN_S),
  });
  const haengt = await anruf("inbound", "CA_haengt", { startedAt: isoVor(KNAPP_UEBER_7200_S) });
  const abgelaufen = await anruf("outbound", "CA_abgelaufen", {
    startedAt: isoVor(LAENGER_ALS_1800_S),
    answeredAt: isoVor(KNAPP_UEBER_EIGENER_HOECHSTDAUER_S),
    maxDurationS: EIGENE_HOECHSTDAUER_S,
  });

  await warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => (await store.leseCallUngebunden(abgelaufen.id))?.billedAt);
  const stand = await warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => {
    const call = await store.leseCallUngebunden(haengt.id);
    return call?.billedAt ? call : null;
  });

  assert.deepEqual(aufgelegt.toSorted(), ["CA_abgelaufen", "CA_haengt"], "aufgelegt werden nur die abgelaufenen Anrufe, nicht der klingelnde und nicht der gerade abgehobene");
  assert.equal((await store.leseCallUngebunden(klingelt.id)).status, "active", "der klingelnde Anruf laeuft weiter");
  assert.equal((await store.leseCallUngebunden(abgehoben.id)).status, "active", "der gerade abgehobene Anruf laeuft weiter");
  assert.equal(stand.status, "completed", "30 s nach Ablauf ist der Anruf noch kein Zombie");
  assert.equal(
    Date.parse(stand.endedAt) - Date.parse(haengt.startedAt),
    ELEVENLABS_HOECHSTDAUER_S * MS_JE_SEKUNDE,
    "das Ende liegt 7200 s nach dem Beginn",
  );
});
