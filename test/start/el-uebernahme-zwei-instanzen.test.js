import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { postgresAenderungen, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { EL_OUTBOUND_ZUGANG_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const EINMAL = 1;
const MANDANT = BOOTSTRAP_TENANT_ID;
const FRISTEN_TAKT_MS = "200";
const LEBENDER_BESITZER = "lebender-host:00000000-0000-4000-8000-0000000000a1";
const KONVERSATION_FREMD = "conv_fremd_abfrage";
const KONVERSATION_OHNE_BESITZER = "conv_ohne_besitzer";
const KONVERSATION_EIGEN = "conv_eigen";
const KONVERSATION_FREMD_SPAETER = "conv_fremd_abfrage_spaeter";
const KONVERSATION_HAENGT = "conv_abruf_haengt";
const KONVERSATION_TAKT_A = "conv_takt_a";
const KONVERSATION_TAKT_B = "conv_takt_b";
const WEITERE_RUNDEN = 5;
const PROFIL_OUTBOUND = "telnyx_outbound_el_convai";
const PROFIL_INBOUND = "telnyx_inbound_el_convai";
const PFAD_KONVERSATION = "/v1/convai/conversations/";

async function mitDatenbank(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  await mitVerbindung(verwaltung.href, (sql) => lauf({ db, sql }));
}

async function starteAttrappe(t) {
  const aufrufe = [];
  const ereignisse = new EventEmitter();
  const server = createServer((anfrage, antwort) => {
    aufrufe.push(`${anfrage.method} ${anfrage.url}`);
    ereignisse.emit("aenderung", "attrappe");
    anfrage.resume();
    if (anfrage.url.includes(KONVERSATION_HAENGT)) return;
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ status: "processing" }));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    ereignisse,
    abfragen: (konversation) => aufrufe.filter((aufruf) => aufruf.startsWith("GET") && aufruf.includes(`${PFAD_KONVERSATION}${konversation}`)).length,
    umleitungen: (kennung) => aufrufe.filter((aufruf) => aufruf.startsWith("POST") && aufruf.includes(kennung)).length,
  };
}

async function starteInstanz(t, { db, attrappe, env = {} }) {
  const instanz = await starteHermesAufEchtemPostgres(db.adresse, {
    TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
    TELNYX_ACCOUNT_SID: "acct_el_uebernahme",
    TELNYX_API_BASE: attrappe.url,
    ELEVENLABS_API_BASE: attrappe.url,
    FRISTEN_TAKT_MS,
    ...EL_OUTBOUND_ZUGANG_BOOT_ENV,
    ...env,
  });
  t.after(() => instanz.stop());
  return instanz;
}

async function kennungen(sql) {
  const { rows } = await sql.query(`SELECT kennung FROM instanz_lebenszeichen WHERE kennung <> $1`, [LEBENDER_BESITZER]);
  return rows.map((zeile) => zeile.kennung);
}

const beobachtung = ({ aenderungen, attrappe }, instanz) => ({
  quellen: [aenderungen, attrappe.ereignisse, instanz.ereignisse],
  kind: instanz.child,
  ausgabe: () => instanz.stdout,
});

async function schemaAnlegen(t, { db, attrappe }) {
  await (await starteInstanz(t, { db, attrappe })).stop();
  return postgresAenderungen(t, db.adresse);
}

async function neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen, env }) {
  const vorher = await kennungen(sql);
  const instanz = await starteInstanz(t, { db, attrappe, env });
  const [kennung] = await warteBis(t, beobachtung({ aenderungen, attrappe }, instanz), async () => {
    const stand = (await kennungen(sql)).filter((eintrag) => !vorher.includes(eintrag));
    return stand.length > 0 && stand;
  });
  return { instanz, kennung };
}

async function lebenszeichenSetzen(sql, kennung, sekundenAlt) {
  await sql.query(
    `INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() - $2 * interval '1 second')
     ON CONFLICT (kennung) DO UPDATE SET gemeldet_um = now() - $2 * interval '1 second'`,
    [kennung, sekundenAlt],
  );
}

const fristJetztFaellig = (sql, callId, art) => setzeFrist((text, werte) => sql.query(text, werte), { callId, art, inZeit: "-1 second" });

async function elAnrufAnlegen(sql, { id, besitzer, profil, konversation = null, abfrageFaellig = false, uebergabeFaellig = false }) {
  await sql.query(
    `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at, provider,
       max_duration_s, cost_profile, elevenlabs_conversation_id, instanz)
     VALUES ($1, $2, $3, $4, $5, 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       'telnyx', 3600, $6, $7, $8)`,
    [id, MANDANT, `tok_${id}`, `CA_${id}`, profil === PROFIL_INBOUND ? "inbound" : "outbound", profil, konversation, besitzer],
  );
  if (abfrageFaellig) await fristJetztFaellig(sql, id, "abfrage");
  if (uebergabeFaellig) await fristJetztFaellig(sql, id, "uebergabe");
}

async function besitzerVon(sql, id) {
  const { rows } = await sql.query(`SELECT instanz FROM call WHERE id = $1`, [id]);
  return rows[0].instanz;
}

async function leaseGenommen(sql, id, art) {
  const { rows } = await sql.query(`SELECT lease_bis AS lease FROM anruf_frist WHERE call_id = $1 AND art = $2`, [id, art]);
  return (rows[0]?.lease ?? null) !== null;
}

test("Abfrage: B startet, waehrend der Besitzer lebt; B fragt dessen Gespraech nicht ab, ein Anruf ohne Besitzer schon, nach dem Ausfall uebernimmt B die Abfrage", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    await lebenszeichenSetzen(sql, LEBENDER_BESITZER, -3600);
    await elAnrufAnlegen(sql, { id: "call_el_fremd", besitzer: LEBENDER_BESITZER, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_FREMD, abfrageFaellig: true });
    await elAnrufAnlegen(sql, { id: "call_el_ohne", besitzer: null, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_OHNE_BESITZER, abfrageFaellig: true });
    const b = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen });
    const beiB = beobachtung({ aenderungen, attrappe }, b.instanz);
    await warteBis(t, beiB, () => leaseGenommen(sql, "call_el_ohne", "abfrage"));
    await warteBis(t, beiB, () => attrappe.abfragen(KONVERSATION_OHNE_BESITZER) >= EINMAL);
    assert.equal(await leaseGenommen(sql, "call_el_fremd", "abfrage"), false);
    assert.equal(attrappe.abfragen(KONVERSATION_FREMD), 0);
    assert.equal(await besitzerVon(sql, "call_el_fremd"), LEBENDER_BESITZER);
    await elAnrufAnlegen(sql, { id: "call_el_eigen", besitzer: b.kennung, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_EIGEN, abfrageFaellig: true });
    await warteBis(t, beiB, () => attrappe.abfragen(KONVERSATION_EIGEN) >= EINMAL);
    await lebenszeichenSetzen(sql, LEBENDER_BESITZER, 40);
    await fristJetztFaellig(sql, "call_el_fremd", "abfrage");
    await warteBis(t, beiB, () => attrappe.abfragen(KONVERSATION_FREMD) >= EINMAL);
    await warteBis(t, beiB, async () => (await besitzerVon(sql, "call_el_fremd")) === b.kennung);
  }),
);

test("Abfrage: ist das Lebenszeichen nicht lesbar, fragt B das fremde Gespraech ab", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    await lebenszeichenSetzen(sql, LEBENDER_BESITZER, -3600);
    await elAnrufAnlegen(sql, { id: "call_el_unlesbar", besitzer: LEBENDER_BESITZER, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_FREMD_SPAETER });
    const b = await starteInstanz(t, { db, attrappe });
    await sql.query(`REVOKE SELECT ON instanz_lebenszeichen FROM ${db.rolle}`);
    await fristJetztFaellig(sql, "call_el_unlesbar", "abfrage");
    await warteBis(t, beobachtung({ aenderungen, attrappe }, b), () => attrappe.abfragen(KONVERSATION_FREMD_SPAETER) >= EINMAL);
  }),
);

test("Abfrage: antwortet ElevenLabs auf einen Abruf nicht, fragt keine der beiden Instanzen dasselbe Gespraech ein zweites Mal ab, waehrend beide andere Gespraeche weiter abfragen", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const umgebung = { db, sql, attrappe, aenderungen, env: { ELEVENLABS_RESULT_POLL_MS: "100" } };
    const a = await neueInstanzMitKennung(t, umgebung);
    const b = await neueInstanzMitKennung(t, umgebung);
    const bei = beobachtung({ aenderungen, attrappe }, a.instanz);
    await elAnrufAnlegen(sql, { id: "call_takt_a", besitzer: a.kennung, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_TAKT_A, abfrageFaellig: true });
    await elAnrufAnlegen(sql, { id: "call_takt_b", besitzer: b.kennung, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_TAKT_B, abfrageFaellig: true });
    await elAnrufAnlegen(sql, { id: "call_haengt", besitzer: null, profil: PROFIL_OUTBOUND, konversation: KONVERSATION_HAENGT, abfrageFaellig: true });
    await warteBis(t, bei, () => attrappe.abfragen(KONVERSATION_HAENGT) >= EINMAL);
    for (const konversation of [KONVERSATION_TAKT_A, KONVERSATION_TAKT_B]) {
      const ziel = attrappe.abfragen(konversation) + WEITERE_RUNDEN;
      await warteBis(t, bei, () => attrappe.abfragen(konversation) >= ziel);
    }
    assert.equal(attrappe.abfragen(KONVERSATION_HAENGT), EINMAL, "solange der erste Abruf laeuft, darf keine Instanz einen zweiten starten");
  }),
);

test("Uebergabefrist: B leitet einen wartenden Anruf des lebenden Besitzers nicht um, nach dessen Ausfall schon", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    await lebenszeichenSetzen(sql, LEBENDER_BESITZER, -3600);
    await elAnrufAnlegen(sql, { id: "call_uebergabe_fremd", besitzer: LEBENDER_BESITZER, profil: PROFIL_INBOUND, uebergabeFaellig: true });
    await elAnrufAnlegen(sql, { id: "call_uebergabe_ohne", besitzer: null, profil: PROFIL_INBOUND, uebergabeFaellig: true });
    const beiB = beobachtung({ aenderungen, attrappe }, await starteInstanz(t, { db, attrappe }));
    await warteBis(t, beiB, () => leaseGenommen(sql, "call_uebergabe_ohne", "uebergabe"));
    await warteBis(t, beiB, () => attrappe.umleitungen("CA_call_uebergabe_ohne") >= EINMAL);
    assert.equal(await leaseGenommen(sql, "call_uebergabe_fremd", "uebergabe"), false);
    assert.equal(attrappe.umleitungen("CA_call_uebergabe_fremd"), 0);
    await lebenszeichenSetzen(sql, LEBENDER_BESITZER, 40);
    await warteBis(t, beiB, () => attrappe.umleitungen("CA_call_uebergabe_fremd") >= EINMAL);
  }),
);
