import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { beinLegtAuf, gespraechVerbinden } from "../gemeinsam/vorspann-fahrzeug.js";
import { calleeVon, elVon, makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { adminAdresse, mitHermesAufPostgres, neueAnrufe, postgresVorhanden } from "./hermes-mit-postgres.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const WAHL_PFAD = "/v2/calls";
const SPRACHAUSGABE_PFAD = "/v1/text-to-speech/";
const ERNEUT_SPAET_MS = 60_000;
const EL_PLAETZE = 4;

const WARTET_AUF_ZEILE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`;
const WARTET_AUF_PLATZSPERRE_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks
  WHERE locktype = 'advisory' AND classid = 2665 AND objid = 1 AND NOT granted
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const PLATZSPERRE_SQL = "SELECT pg_advisory_xact_lock(2665, 1)";
const BESTAETIGEN_SQL = "DELETE FROM leitung_auflegen WHERE leitung = $1";
const FREMDER_PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour')`;
const FREMDE_PLAETZE_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'fremd_%'";

async function mitHermes(t, lauf) {
  const attrappe = await starteAttrappe();
  t.after(() => attrappe.close());
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "gleichzeitig" }),
    ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
    SKIP_TWILIO_SIGNATURE_CHECK: "true",
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_SPAET_MS),
  };
  await mitHermesAufPostgres(t, { env }, async ({ srv, sql, db, warteBis }) => {
    const anrufer = neueAnrufe();
    const hermes = { localUrl: srv.localUrl, sql, warteBis };
    const zaehle = async (frage) => (await sql(frage)).rows[0].anzahl;
    const sperren = await sperrAenderungen(t, db.adresse);
    const bis = (bedingung) => warteBis(t, bedingung, [sperren, attrappe.ereignisse]);
    const rufeAn = async () => {
      const antwort = await anrufer.rufeAn(srv);
      return { ...(await antwort.json()), status: antwort.status };
    };
    const nimmtAn = async (warum) => {
      const antwort = await rufeAn();
      assert.equal(antwort.status, HTTP_OK, `${warum}: ${JSON.stringify(antwort)}`);
      return antwort.callId;
    };
    const brichAb = async (callId) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
      assert.equal(antwort.status, HTTP_OK);
      return antwort.json();
    };
    const inAndererTransaktion = (arbeit) =>
      mitVerbindung(adminAdresse(db.adresse), async (verbindung) => {
        await verbindung.query("BEGIN");
        await arbeit(verbindung, () => verbindung.query("COMMIT"));
      });
    const waehltFuer = (callId) => attrappe.waehlbefehle.includes(`vorspann-${callId}`);
    await lauf({ srv, hermes, sql, zaehle, bis, rufeAn, nimmtAn, brichAb, inAndererTransaktion, waehltFuer, attrappe });
  });
}

const auflegenBefohlen = (attrappe, leitung) => attrappe.pfade.includes(`${WAHL_PFAD}/${leitung}/actions/hangup`);

test("9012: bestaetigt Telnyx beide Leitungen eines abgebrochenen Anrufs gleichzeitig an zwei Instanzen, ist der Platz danach frei", GRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitHermes(t, async ({ hermes, zaehle, bis, rufeAn, nimmtAn, brichAb, inAndererTransaktion, attrappe }) => {
    await nimmtAn("der erste Anruf laeuft");
    const callId = await nimmtAn("der zweite Anruf laeuft");
    await gespraechVerbinden(hermes, callId, t.signal);
    await brichAb(callId);
    await bis(() => [calleeVon(callId), elVon(callId)].every((leitung) => auflegenBefohlen(attrappe, leitung)));
    assert.equal((await rufeAn()).status, HTTP_ZU_VIELE, "beide Leitungen bestehen noch");

    await inAndererTransaktion(async (andereInstanz, bestaetigt) => {
      const { rowCount } = await andereInstanz.query(BESTAETIGEN_SQL, [elVon(callId)]);
      assert.equal(rowCount, 1, "Vorbedingung: das Auflegen der Leitung zu ElevenLabs ist noch offen");
      let beantwortet = false;
      const hier = beinLegtAuf(hermes, callId).finally(() => {
        beantwortet = true;
      });
      await bis(async () => beantwortet || (await zaehle(WARTET_AUF_ZEILE_SQL)) >= 1);
      await bestaetigt();
      await hier;
    });
    await nimmtAn("beide Leitungen sind bestaetigt weg, der Platz ist frei");
  });
});

test("9012: bricht der Kunde einen wartenden Anruf ab, waehrend dieser gerade eine Leitung bekommt, wird er nicht gewaehlt, und der Kunde kann wieder zwei Anrufe fuehren", GRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitHermes(t, async ({ srv, sql, zaehle, bis, rufeAn, nimmtAn, brichAb, inAndererTransaktion, waehltFuer, attrappe }) => {
    for (let index = 0; index < EL_PLAETZE; index += 1) await sql(FREMDER_PLATZ_SQL, [`fremd_${index}`, `t_fremd_${index}`]);
    const callId = await nimmtAn("der Anruf wird angenommen und wartet");
    assert.equal(waehltFuer(callId), false, "Vorbedingung: ohne freie Leitung wird nicht gewaehlt");

    const ansage = attrappe.halteZurueck((pfad) => pfad.startsWith(SPRACHAUSGABE_PFAD));
    let abbruch;
    await inAndererTransaktion(async (sperre, gibFrei) => {
      await sperre.query(PLATZSPERRE_SQL);
      await sql(FREMDE_PLAETZE_FREI_SQL);
      await bis(async () => (await zaehle(WARTET_AUF_PLATZSPERRE_SQL)) >= 1);
      let beantwortet = false;
      abbruch = brichAb(callId).finally(() => {
        beantwortet = true;
      });
      await bis(async () => beantwortet || (await zaehle(WARTET_AUF_ZEILE_SQL)) >= 1);
      await gibFrei();
    });
    assert.equal((await abbruch).status, "cancelled");
    ansage.gibFrei();
    const neue = [await rufeAn(), await rufeAn()];
    await bis(() => neue.every((anruf) => anruf.status !== HTTP_OK || waehltFuer(anruf.callId)));
    await srv.stop();
    assert.equal(waehltFuer(callId), false, "der abgebrochene Anruf wird nicht gewaehlt");
    assert.deepEqual(neue.map((anruf) => anruf.status), [HTTP_OK, HTTP_OK], "der abgebrochene Anruf haelt keinen Platz, zwei neue Anrufe gehen hinaus");
  });
});
