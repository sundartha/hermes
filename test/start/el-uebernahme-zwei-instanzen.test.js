import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { before, test } from "node:test";

import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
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
const KONVERSATION_HAENGT = "conv_call_haengt";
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
  const { rows } = await sql.query("SELECT kennung FROM instanz_lebenszeichen");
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

async function elAnrufAnlegen(sql, { id, besitzer, profil, konversation = null }) {
  await sql.query(
    `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at, provider,
       max_duration_s, cost_profile, elevenlabs_conversation_id, instanz)
     VALUES ($1, $2, $3, $4, $5, 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       'telnyx', 3600, $6, $7, $8)`,
    [id, MANDANT, `tok_${id}`, `CA_${id}`, profil === PROFIL_INBOUND ? "inbound" : "outbound", profil, konversation, besitzer],
  );
}

async function besitzerVon(sql, id) {
  const { rows } = await sql.query(`SELECT instanz FROM call WHERE id = $1`, [id]);
  return rows[0].instanz;
}

async function leaseGenommen(sql, id, art) {
  const { rows } = await sql.query(`SELECT lease_bis AS lease FROM anruf_frist WHERE call_id = $1 AND art = $2`, [id, art]);
  return (rows[0]?.lease ?? null) !== null;
}

const GRENZE = Object.freeze({ timeout: ZEITGRENZE_MS });
const konversationVon = (callId) => `conv_${callId}`;
const NOCH_LANGE = -3600;
const AUSGEFALLEN = 40;
const BESTAND_VOR_DEM_START_VON_B = [
  { id: "call_el_fremd", besitzer: "besitzer-fremd", profil: PROFIL_OUTBOUND },
  { id: "call_el_ohne", besitzer: null, profil: PROFIL_OUTBOUND },
  { id: "call_el_ausfall", besitzer: "besitzer-ausfall", profil: PROFIL_OUTBOUND },
  { id: "call_el_unlesbar", besitzer: "besitzer-unlesbar", profil: PROFIL_OUTBOUND },
  { id: "call_uebergabe_fremd", besitzer: "besitzer-uebergabe", profil: PROFIL_INBOUND },
  { id: "call_uebergabe_ohne", besitzer: null, profil: PROFIL_INBOUND },
];

let umgebung;
before(async (t) => {
  umgebung = await gemeinsamerStart(t, (kontext, lauf) =>
    mitDatenbank(kontext, async ({ db, sql }) => {
      const attrappe = await starteAttrappe(kontext);
      const aenderungen = await schemaAnlegen(kontext, { db, attrappe });
      for (const { id, besitzer, profil } of BESTAND_VOR_DEM_START_VON_B) {
        if (besitzer) await lebenszeichenSetzen(sql, besitzer, NOCH_LANGE);
        await elAnrufAnlegen(sql, { id, besitzer, profil, konversation: profil === PROFIL_OUTBOUND ? konversationVon(id) : null });
      }
      const starte = () => neueInstanzMitKennung(kontext, { db, sql, attrappe, aenderungen, env: { ELEVENLABS_RESULT_POLL_MS: "100" } });
      const b = await starte();
      await lauf({ b, starte, db, sql, attrappe, beiB: beobachtung({ aenderungen, attrappe }, b.instanz) });
    }),
  );
}, GRENZE);

test("Abfrage: B fragt das Gespräch einer anderen laufenden Instanz nicht ab, ein Gespräch ohne Besitzer schon", GRENZE, async (t) => {
  const { sql, attrappe, beiB } = umgebung;
  await fristJetztFaellig(sql, "call_el_fremd", "abfrage");
  await fristJetztFaellig(sql, "call_el_ohne", "abfrage");
  await warteBis(t, beiB, () => attrappe.abfragen("conv_call_el_ohne") >= EINMAL);
  assert.equal(await leaseGenommen(sql, "call_el_fremd", "abfrage"), false);
  assert.equal(attrappe.abfragen("conv_call_el_fremd"), 0);
  assert.equal(await besitzerVon(sql, "call_el_fremd"), "besitzer-fremd");
});

test("Abfrage: Fällt die Instanz eines Gesprächs aus, übernimmt B das Gespräch und fragt es ab", GRENZE, async (t) => {
  const { b, sql, attrappe, beiB } = umgebung;
  assert.equal(attrappe.abfragen("conv_call_el_ausfall"), 0, "solange der Besitzer lebt, fragt B nicht ab");
  await lebenszeichenSetzen(sql, "besitzer-ausfall", AUSGEFALLEN);
  await fristJetztFaellig(sql, "call_el_ausfall", "abfrage");
  await warteBis(t, beiB, () => attrappe.abfragen("conv_call_el_ausfall") >= EINMAL);
  await warteBis(t, beiB, async () => (await besitzerVon(sql, "call_el_ausfall")) === b.kennung);
});

test("Abfrage: ist das Lebenszeichen nicht lesbar, fragt B das fremde Gespraech ab", GRENZE, async (t) => {
  const { db, sql, attrappe, beiB } = umgebung;
  await sql.query(`REVOKE SELECT ON instanz_lebenszeichen FROM ${db.rolle}`);
  try {
    await fristJetztFaellig(sql, "call_el_unlesbar", "abfrage");
    await warteBis(t, beiB, () => attrappe.abfragen("conv_call_el_unlesbar") >= EINMAL);
  } finally {
    await sql.query(`GRANT SELECT ON instanz_lebenszeichen TO ${db.rolle}`);
  }
});

test("Uebergabefrist: B leitet einen wartenden Anruf des lebenden Besitzers nicht um, nach dessen Ausfall schon", GRENZE, async (t) => {
  const { sql, attrappe, beiB } = umgebung;
  await fristJetztFaellig(sql, "call_uebergabe_fremd", "uebergabe");
  await fristJetztFaellig(sql, "call_uebergabe_ohne", "uebergabe");
  await warteBis(t, beiB, () => attrappe.umleitungen("CA_call_uebergabe_ohne") >= EINMAL);
  assert.equal(await leaseGenommen(sql, "call_uebergabe_fremd", "uebergabe"), false);
  assert.equal(attrappe.umleitungen("CA_call_uebergabe_fremd"), 0);
  await lebenszeichenSetzen(sql, "besitzer-uebergabe", AUSGEFALLEN);
  await warteBis(t, beiB, () => attrappe.umleitungen("CA_call_uebergabe_fremd") >= EINMAL);
});

test("Abfrage: antwortet ElevenLabs auf einen Abruf nicht, fragt keine der beiden Instanzen dasselbe Gespraech ein zweites Mal ab, waehrend jede ihr eigenes Gespraech weiter abfragt", GRENZE, async (t) => {
  const { b, starte, sql, attrappe, beiB } = umgebung;
  const a = await starte();
  for (const [id, besitzer] of [["call_takt_a", a.kennung], ["call_takt_b", b.kennung], ["call_haengt", null]]) {
    await elAnrufAnlegen(sql, { id, besitzer, profil: PROFIL_OUTBOUND, konversation: konversationVon(id) });
    await fristJetztFaellig(sql, id, "abfrage");
  }
  await warteBis(t, beiB, () => attrappe.abfragen(KONVERSATION_HAENGT) >= EINMAL);
  for (const konversation of ["conv_call_takt_a", "conv_call_takt_b"]) {
    const ziel = attrappe.abfragen(konversation) + WEITERE_RUNDEN;
    await warteBis(t, beiB, () => attrappe.abfragen(konversation) >= ziel);
  }
  assert.equal(attrappe.abfragen(KONVERSATION_HAENGT), EINMAL, "solange der erste Abruf laeuft, darf keine Instanz einen zweiten starten");
});
