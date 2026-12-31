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

const anrufMitAbgelaufenerFrist = (twilioSid) =>
  anruf("outbound", twilioSid, {
    startedAt: isoVor(LAENGER_ALS_1800_S),
    answeredAt: isoVor(KNAPP_UEBER_EIGENER_HOECHSTDAUER_S),
    maxDurationS: EIGENE_HOECHSTDAUER_S,
  });

const beendet = (t, { id }) =>
  warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => {
    const call = await store.leseCallUngebunden(id);
    return call?.billedAt ? call : null;
  });

test("Ist die Frist in der Datenbank nicht lesbar, laufen ein seit 1900 s klingelnder und ein gerade abgehobener Anruf weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const klingelt = await anruf("inbound", "CA_klingelt", { startedAt: isoVor(LAENGER_ALS_1800_S) });
  const abgehoben = await anruf("outbound", "CA_abgehoben", { startedAt: isoVor(LAENGER_ALS_1800_S), answeredAt: isoVor(GERADE_ABGEHOBEN_S) });
  const abgelaufen = await anrufMitAbgelaufenerFrist("CA_abgelaufen");

  await beendet(t, abgelaufen);

  assert.deepEqual(aufgelegt.filter((sid) => ["CA_klingelt", "CA_abgehoben"].includes(sid)), [], "keiner der beiden wird aufgelegt");
  assert.equal((await store.leseCallUngebunden(klingelt.id)).status, "active", "der klingelnde Anruf laeuft weiter");
  assert.equal((await store.leseCallUngebunden(abgehoben.id)).status, "active", "der gerade abgehobene Anruf laeuft weiter");
});

test("Ist die Frist in der Datenbank nicht lesbar, endet ein nie abgehobener eingehender Anruf 7200 s nach seinem Beginn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const haengt = await anruf("inbound", "CA_haengt", { startedAt: isoVor(KNAPP_UEBER_7200_S) });
  await anrufMitAbgelaufenerFrist("CA_nicht_lesbare_frist");

  const { status, endedAt } = await beendet(t, haengt);

  assert.equal(status, "completed", "30 s nach Ablauf ist der Anruf noch kein Zombie");
  assert.equal((Date.parse(endedAt) - Date.parse(haengt.startedAt)) / MS_JE_SEKUNDE, ELEVENLABS_HOECHSTDAUER_S, "das Ende liegt 7200 s nach dem Beginn");
  assert.deepEqual(aufgelegt.filter((sid) => sid === "CA_haengt"), ["CA_haengt"], "Hermes legt die Leitung einmal auf");
});
