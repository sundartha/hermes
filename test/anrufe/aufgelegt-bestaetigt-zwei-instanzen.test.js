import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { ENDE_SQL, VERBUNDEN_SQL, VORSPANN_ZUSTAND_SQL, calleeVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const SPAETESTENS_MS = 20_000;
const LESE_ABSTAND_MS = 50;
const RUHIGER_TAKT_MS = 600_000;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const SPERRE = 9011;
const ENTNAHME_WARTET_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%vorspann_zustand%'`;
const SPEICHERN_WARTET_SQL = "SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND NOT granted";
const SPEICHERN_HAENGT_UND_SCHEITERT_SQL = `CREATE FUNCTION speichern_haengt() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    PERFORM pg_advisory_xact_lock_shared(${SPERRE});
    RAISE EXCEPTION 'Testaufbau: Ende nicht speicherbar'; END $$;
  CREATE TRIGGER speichern_haengt BEFORE UPDATE OF status ON call FOR EACH ROW
    WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION speichern_haengt()`;

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

async function bis(bedingung, was) {
  const grenze = AbortSignal.timeout(SPAETESTENS_MS);
  while (!(await bedingung())) {
    assert.ok(!grenze.aborted, `nicht eingetreten: ${was}`);
    await verstrichen(LESE_ABSTAND_MS);
  }
}

async function mitVerbundenemAnruf(t, lauf) {
  const attrappe = await starteTelnyxUndElevenLabs();
  t.after(() => attrappe.close());
  const signer = makeTelnyxSigner();
  const env = {
    ...nachfrageUmgebung({ attrappe, signer, kennung: "9011_zwei_auf", taktMs: RUHIGER_TAKT_MS }),
    WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: "10000",
  };
  await mitInstanzenAufEchtemPostgres(t, { env }, async ({ instanzen, sql }) => {
    const id = "call_9011_zwei_auf";
    await sql(VERBUNDEN_SQL, [JSON.stringify([{ id, tenant_id: BOOTSTRAP_TENANT_ID, begonnen: isoVor(95), abgehoben: isoVor(90), verbunden: isoVor(85), dauer: 36_000 }])]);
    await sql(VORSPANN_ZUSTAND_SQL, [id, BOOTSTRAP_TENANT_ID]);
    let zustellung = 0;
    const meldeAufgelegt = async (instanz) => {
      const roh = JSON.stringify({ data: { id: `evt-${id}`, event_type: "call.hangup", payload: { call_control_id: calleeVon(id) } } });
      const zeit = String(nowSeconds() - 120 + (zustellung += 1));
      const antwort = await abrufMitFrist(`${instanz.localUrl}/voice/vorspann?callId=${id}`, {
        method: "POST",
        headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
        body: roh,
      });
      return antwort.status;
    };
    const stand = async () => {
      const { rows } = await sql(ENDE_SQL, [id]);
      return { status: rows[0].status, buchungen: rows[0].buchungen };
    };
    const einmalBeendet = async () => {
      await bis(async () => (await stand()).buchungen >= 1, "der beendete Anruf wird gebucht");
      assert.deepEqual(await stand(), { status: "completed", buchungen: 1 });
    };
    await lauf({ instanzen, sql, meldeAufgelegt, stand, einmalBeendet });
  });
}

test("9011 K6: kommt call.hangup gleichzeitig an zwei Instanzen an, bekommt Telnyx 200 erst nach dem gespeicherten Ende, und der Anruf endet und bucht einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitVerbundenemAnruf(t, async ({ instanzen, meldeAufgelegt, stand, einmalBeendet }) => {
    const antworten = await Promise.all(instanzen.map(meldeAufgelegt));
    assert.equal((await stand()).status, "completed");
    for (const antwort of antworten) assert.ok([HTTP_OK, HTTP_NICHT_ERREICHBAR].includes(antwort), `Antwort ${antwort}`);
    assert.ok(antworten.includes(HTTP_OK), "wer das Ende gespeichert hat, bestaetigt es");
    assert.equal(await meldeAufgelegt(instanzen[0]), HTTP_OK);
    await einmalBeendet();
  });
});

test("9011 K6: scheitert das Speichern der einen Instanz, waehrend die andere dasselbe call.hangup verarbeitet, bekommt keine 200, und die naechste Zustellung beendet den Anruf einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitVerbundenemAnruf(t, async ({ instanzen, sql, meldeAufgelegt, stand, einmalBeendet }) => {
    await sql(SPEICHERN_HAENGT_UND_SCHEITERT_SQL);
    await sql("SELECT pg_advisory_lock($1)", [SPERRE]);
    await sql("BEGIN");
    await sql("SELECT 1 FROM vorspann_zustand FOR UPDATE");
    const zustellungen = instanzen.map(meldeAufgelegt);
    const entnahmenWarten = async () => {
      await sql("SELECT pg_stat_clear_snapshot()");
      return (await sql(ENTNAHME_WARTET_SQL)).rows[0].anzahl === instanzen.length;
    };
    await bis(entnahmenWarten, "beide Instanzen wollen den Vorspann-Zustand entnehmen");
    await sql("COMMIT");
    await bis(async () => (await sql(SPEICHERN_WARTET_SQL, [SPERRE])).rows[0].anzahl === 1, "eine Instanz speichert das Ende");

    const erste = await Promise.race(zustellungen);
    assert.equal(erste, HTTP_NICHT_ERREICHBAR, "solange kein Ende gespeichert ist, darf auch die zweite Instanz nicht bestaetigen");
    await sql("SELECT pg_advisory_unlock($1)", [SPERRE]);
    assert.deepEqual(await Promise.all(zustellungen), [HTTP_NICHT_ERREICHBAR, HTTP_NICHT_ERREICHBAR]);
    assert.equal((await stand()).status, "active");

    await sql("DROP TRIGGER speichern_haengt ON call");
    assert.equal(await meldeAufgelegt(instanzen[1]), HTTP_OK);
    await einmalBeendet();
  });
});
