import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermesAufPostgres, neueAnrufe, postgresVorhanden } from "./hermes-mit-postgres.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const WAHL_PFAD = "/v2/calls";
const BELEGTE_TELNYX_PLAETZE = 2;
const EINSTELLUNG = { TELNYX_PLAETZE: "3", TELNYX_PLAETZE_RESERVE: "1" };
const TELNYX_PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'telnyx', $2, now() + interval '1 hour')`;
const EINEN_TELNYX_PLATZ_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id = 'telnyx_voll_0'";
const ANRUF_SQL = "SELECT id, status, call_control_id FROM call WHERE id = $1";
const WARTEPLATZ_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1 AND anbieter = 'warteschlange'";

async function mitTelnyxEinstellung(t, lauf) {
  const attrappe = await starteAttrappe(async () => {});
  t.after(() => attrappe.close());
  const vorspann = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "telnyxvoll" });
  const starts = () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD);
  return mitHermesAufPostgres(t, { env: { ...vorspann, ...EINSTELLUNG }, aenderungen: true }, (laufzeit) =>
    lauf({ ...laufzeit, starts, bis: (bedingung) => laufzeit.warteBis(t, bedingung) }),
  );
}

async function belegeTelnyxPlaetze(sql) {
  for (let index = 0; index < BELEGTE_TELNYX_PLAETZE; index += 1) {
    await sql(TELNYX_PLATZ_SQL, [`telnyx_voll_${index}`, `t_telnyx_voll_${index}`]);
  }
}

const anrufZeile = async (sql, callId) => (await sql(ANRUF_SQL, [callId])).rows[0];
const warteplaetze = async (sql, callId) => (await sql(WARTEPLATZ_SQL, [callId])).rows[0].anzahl;

test("Anrufstart: mit TELNYX_PLAETZE=3 und Reserve 1 wartet bei 2 belegten Telnyx-Plaetzen ein weiterer Anruf mit 200 dialing auf einem Warteplatz ohne Wahl, wird ein Telnyx-Platz frei, wird genau einmal gewaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitTelnyxEinstellung(t, async ({ srv, sql, starts, bis }) => {
    await belegeTelnyxPlaetze(sql);
    const antwort = await neueAnrufe().rufeAn(srv);
    assert.equal(antwort.status, HTTP_OK);
    const koerper = await antwort.json();
    assert.equal(koerper.status, "dialing");

    await bis(async () => (await warteplaetze(sql, koerper.callId)) === 1 || (await anrufZeile(sql, koerper.callId))?.call_control_id);
    assert.equal(await warteplaetze(sql, koerper.callId), 1, "der Anruf hat einen Warteplatz (anbieter = 'warteschlange')");
    const wartend = await anrufZeile(sql, koerper.callId);
    assert.equal(wartend.status, "active");
    assert.equal(wartend.call_control_id, null, "der wartende Anruf ist nicht gewaehlt");
    assert.equal(starts().length, 0, "die Anbieter-Attrappe sieht keinen Wahlaufruf, solange die Telnyx-Plaetze bis auf die Reserve belegt sind");

    await sql(EINEN_TELNYX_PLATZ_FREI_SQL);
    const gewaehlt = await bis(async () => {
      const zeile = await anrufZeile(sql, koerper.callId);
      return zeile.call_control_id && zeile;
    });
    assert.equal(gewaehlt.call_control_id, `cc_callee_${koerper.callId}`);
    assert.equal(starts().length, 1, "nach dem Freiwerden eines Telnyx-Platzes wird genau einmal gewaehlt");
  });
});
