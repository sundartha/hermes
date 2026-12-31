import { test } from "node:test";
import assert from "node:assert/strict";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_lesefehler_nur_abgelaufene";
const CARRIER_ID = "CA_lesefehler_nur_abgelaufene";
const ZEITGRENZE_MS = 120_000;
const MAX_DAUER_S = 60;
const MINUTE_MS = 60_000;
const CAP_FAILURE_REASON = "max-duration-cap";
const { store, db, aufgelegt, zeile } = await fristBootPgStarten({ mandant: MANDANT });
const { warteBis } = await import("../pg-helpers.js");

test("Kriterium 7: bei nicht lesbarer Frist endet nur der abgelaufene Anruf, ein noch laufender aktiver bleibt aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lesen = await stoereDatenbank(t, (text) => db.query(text), {
    tabelle: "anruf_frist",
    bei: "UPDATE",
    wenn: "NEW.art = 'hoechstdauer' AND NEW.lease_bis IS DISTINCT FROM OLD.lease_bis",
  });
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
    call.answeredAt = new Date(jetzt - vorMs).toISOString();
    await store.persistCall(call.id);
    return call;
  };
  const abgelaufen = await neu(CARRIER_ID, 2 * MINUTE_MS);
  const laeuft = await neu("CA_laeuft_noch", 1000);
  const beendetUndAbgerechnet = async () => {
    const call = await store.leseCallUngebunden(abgelaufen.id);
    return call?.status === "completed" && Boolean(call.billedAt);
  };
  await warteBis(t, { quellen: [testdatenbankAenderungen] }, beendetUndAbgerechnet);
  const lesefehlerBisEnde = await lesen.treffer();
  assert.equal((await store.leseCallUngebunden(laeuft.id)).status, "active");
  assert.deepEqual(aufgelegt, [CARRIER_ID]);
  await store.schreibvorgaengeAbwarten();
  const ende = await zeile(abgelaufen.id);
  assert.equal(ende.status, "completed");
  assert.equal(ende.failure_reason, CAP_FAILURE_REASON);
  assert.notEqual(ende.billed_at, null);
  assert.ok(lesefehlerBisEnde >= 2, `Vorbedingung: bis zum Ende war die Frist mindestens zweimal nicht lesbar, tatsaechlich ${lesefehlerBisEnde}-mal`);
});
