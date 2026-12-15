import { test } from "node:test";
import assert from "node:assert/strict";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_lesefehler_nur_abgelaufene";
const CARRIER_ID = "CA_lesefehler_nur_abgelaufene";
const ZEITGRENZE_MS = 120_000;
const MAX_DAUER_S = 60;
const MINUTE_MS = 60_000;
const CAP_FAILURE_REASON = "max-duration-cap";
const LESEFEHLER_ZEILE = "[fristen] Takt: faellige Fristen lesen fehlgeschlagen: frist nicht lesbar";

const fehlerzeilen = [];
const echtesError = console.error.bind(console);
console.error = (...teile) => {
  fehlerzeilen.push(teile.map(String).join(" "));
  echtesError(...teile);
};

const { store, aufgelegt, zeile } = await fristBootPgStarten({
  mandant: MANDANT,
  vorDemServer: (db) =>
    db.exec(`CREATE FUNCTION frist_unlesbar() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'frist nicht lesbar'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER frist_unlesbar BEFORE UPDATE OF frist_lease_bis ON call FOR EACH ROW
      WHEN (NEW.frist_lease_bis IS DISTINCT FROM OLD.frist_lease_bis) EXECUTE FUNCTION frist_unlesbar()`),
});
const { warteBis } = await import("../pg-helpers.js");

test("Kriterium 7: bei nicht lesbarer Frist endet nur der abgelaufene Anruf, ein noch laufender aktiver bleibt aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  const jetzt = Date.now();
  const neu = async (sid, vorMs) => {
    const call = store.createCall({
      direction: "inbound",
      from: "+4915799990062",
      to: "+4915799990063",
      tenantId: MANDANT,
      provider: "telnyx",
      twilioSid: sid,
      maxDurationS: MAX_DAUER_S,
    });
    await store.persistCall(call.id);
    await store.trueUpAnsweredAt(call.id, new Date(jetzt - vorMs).toISOString());
    return call;
  };
  const abgelaufen = await neu(CARRIER_ID, 2 * MINUTE_MS);
  const laeuft = await neu("CA_laeuft_noch", 1000);
  const beendetUndAbgerechnet = async () => {
    const call = await store.leseCallUngebunden(abgelaufen.id);
    return call?.status === "completed" && Boolean(call.billedAt);
  };
  await warteBis(t, { quellen: [pgliteAenderungen] }, beendetUndAbgerechnet);
  const lesefehlerBisEnde = fehlerzeilen.filter((eintrag) => eintrag === LESEFEHLER_ZEILE).length;
  assert.equal((await store.leseCallUngebunden(laeuft.id)).status, "active");
  assert.deepEqual(aufgelegt, [CARRIER_ID]);
  await store.drainFlushes();
  const ende = await zeile(abgelaufen.id);
  assert.equal(ende.status, "completed");
  assert.equal(ende.failure_reason, CAP_FAILURE_REASON);
  assert.notEqual(ende.billed_at, null);
  assert.ok(lesefehlerBisEnde >= 2, fehlerzeilen.join("\n"));
});
