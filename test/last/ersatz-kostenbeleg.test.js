import assert from "node:assert/strict";
import test from "node:test";

import { mandantenAbruf, mitHermesAufPostgresMitMandanten, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteDurchleitung, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_ersatz_kosten";
const ZIEL = "+4915112340783";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const GESPRAECHE_PFAD = "/v1/convai/conversations";
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const KURZES_GESPRAECH_MS = 1000;
const LAUFENDES_GESPRAECH_MS = 600_000;
const KLEINSTER_BETRAG_USD = 0.000001;
const EL_KOPF = Object.freeze({ "xi-api-key": ERSATZ_ZUGANG_TESTWERT });
const MANDANT = Object.freeze({ id: "tenant_ersatz_kosten", sub: "sub-ersatz-kosten", e164: "+4930555000307", ...kontingentSaat() });

const AUSGEWERTET_SQL = "SELECT status, failure_reason, auswertung, elevenlabs_conversation_id FROM call WHERE id = $1 AND status <> 'active' AND auswertung IS DISTINCT FROM 'offen'";
const DREI_MINUTEN_FRUEHER_SQL = `UPDATE call SET answered_at = ${frueher("answered_at")}, ended_at = ${frueher("ended_at")} WHERE id = $1`;
const KOSTEN_SQL = "SELECT elevenlabs_mikro_usd::float8 AS elevenlabs_mikro_usd FROM anruf_kosten WHERE call_id = $1";
const GESAMT_SQL = "SELECT telnyx_mikro_usd::float8 AS telnyx_mikro_usd, vollstaendig FROM anruf_kosten_gesamt WHERE call_id = $1";

function frueher(spalte) {
  return `to_char((${spalte}::timestamptz - interval '3 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

const hermesUmgebung = (ersatzUrl, schluessel) => ({
  ...MINUTENTAKT_AUF_SIGNAL,
  TELNYX_API_BASE: ersatzUrl,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ELEVENLABS_API_BASE: ersatzUrl,
  ANTHROPIC_BASE_URL: ersatzUrl,
  TELNYX_PUBLIC_KEY: schluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_RESULT_POLL_MS: "200",
});

const kostenMeldung = (srv, callId) =>
  srv.stdout.split("\n").find((zeile) => zeile.includes("[anrufkosten] quelle=") && zeile.includes(`call=${callId}`));

test("ERSATZ-KOSTEN-1: ein ausgehender Anruf gegen den Ersatz-Server hat am Ende einen Betrag von ElevenLabs und die gemeldeten 0,0433 USD von Telnyx, und seine Kosten gelten als vollständig", { timeout: ANRUF_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(
    t,
    { HERMES_ADRESSE: durchleitung.url, ELEVENLABS_INIT_WEBHOOK_TOKEN: INIT_TOKEN, ELEVENLABS_AGENT_ID: AGENT_ID },
    { gespraechMs: KURZES_GESPRAECH_MS },
  );
  const schluessel = (await (await ersatz.hole(SCHLUESSEL_PFAD)).text()).trim();
  await mitHermesAufPostgresMitMandanten(t, { env: hermesUmgebung(ersatz.url, schluessel), mandanten: [MANDANT] }, async ({ srv, sql, warteBis: warte }) => {
    durchleitung.zeigeAuf(srv.localUrl);
    const start = await mandantenAbruf(srv, MANDANT.sub).rufeAn(ZIEL);
    assert.equal(start.status, HTTP_OK, `der Anrufstart gelingt: ${await start.clone().text()}`);
    const { callId } = await start.json();
    const anruf = await warte(t, async () => (await sql(AUSGEWERTET_SQL, [callId])).rows[0]);
    assert.equal(anruf.status, "completed", `der Anruf endet completed (Grund: ${anruf.failure_reason ?? "keiner"})`);
    assert.ok(anruf.elevenlabs_conversation_id, "der Anruf hat ein ElevenLabs-Gespräch");

    await sql(DREI_MINUTEN_FRUEHER_SQL, [callId]);
    starteMinutenlauf(srv);
    const ergebnis = await warte(t, async () => {
      const [beleg] = (await sql(KOSTEN_SQL, [callId])).rows;
      return beleg ? { beleg } : kostenMeldung(srv, callId) && { meldung: kostenMeldung(srv, callId) };
    });
    assert.ok(ergebnis.beleg, `Hermes legt den Kostenbeleg ab, statt ihn abzulehnen: ${ergebnis.meldung}`);
    assert.ok(ergebnis.beleg.elevenlabs_mikro_usd > 0, `der Beleg nennt einen Betrag über 0, bekam ${ergebnis.beleg.elevenlabs_mikro_usd}`);
    const gelesen = {};
    const vollstaendig = async () => {
      [gelesen.kosten] = (await sql(GESAMT_SQL, [callId])).rows;
      return gelesen.kosten.vollstaendig && gelesen.kosten;
    };
    const gesamt = await warteAuf(() => `vollständige Kosten, zuletzt ${JSON.stringify(gelesen.kosten)}`, () => warte(t, vollstaendig), t.signal);
    assert.equal(gesamt.telnyx_mikro_usd, 43_300, "beide Leitungen zusammen: 0,0421 + 0,0012 USD");
  });
});

test("ERSATZ-KOSTEN-2: solange ein Gespräch läuft, nennt der Ersatz-Server keinen Betrag; sofort nach dem Annehmen beendet, nennt er einen über 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT_ID }, { gespraechMs: LAUFENDES_GESPRAECH_MS });
  const anruf = { callId: "kosten", von: MANDANT.e164 };
  await waehleAngerufenen(ersatz, { ...anruf, ziel: ZIEL });
  await waehleElBein(ersatz, { ...anruf, agentId: AGENT_ID, token: "bindung-kosten" });
  const bindung = await warteBis(t, { quellen: [hermes.quelle] }, () => hermes.meldungen().find(({ pfad }) => pfad === INIT_PFAD));
  const pfad = `${GESPRAECHE_PFAD}/${bindung.daten.conversation_id}`;
  const lies = async () => (await ersatz.hole(pfad, { headers: EL_KOPF })).json();

  const laufend = await lies();
  assert.equal(laufend.status, "in-progress", "das Gespräch läuft noch");
  assert.equal(laufend.metadata.cost_fiat, null, "ein laufendes Gespräch hat noch keinen Betrag");

  const beendet = await ersatz.hole(pfad, { method: "DELETE", headers: EL_KOPF });
  assert.equal(beendet.status, HTTP_OK, "das Gespräch lässt sich beenden");
  const fertig = await lies();
  assert.equal(fertig.status, "done", "das Gespräch ist beendet");
  const betrag = fertig.metadata.cost_fiat;
  assert.equal(typeof betrag, "number", `ein beendetes Gespräch nennt seinen Betrag in cost_fiat als Zahl, bekam ${JSON.stringify(fertig.metadata)}`);
  assert.ok(betrag >= KLEINSTER_BETRAG_USD, `auch das kürzeste Gespräch kostet etwas, bekam ${betrag} USD`);
});
