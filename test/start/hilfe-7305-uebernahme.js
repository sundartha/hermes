import assert from "node:assert/strict";
import { createServer } from "node:http";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { gemeinsameUmgebung } from "../gemeinsam/zwei-prozesse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { seedCall } from "../helpers.js";

export const ZEITGRENZE_MS = 180_000;
const WARTE_FRIST_MS = 45_000;
export const HTTP_OK = 200;
export const EINMAL = 1;
const MANDANT = seedCall().tenantId;
export const HOECHSTDAUER_GRUND = "max-duration-cap";
const FRISTEN_TAKT_MS = "200";

export async function mitDatenbank(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  await mitVerbindung(verwaltung.href, (sql) => lauf({ db, sql }));
}

export async function starteTelnyxAttrappe(t) {
  const aufrufe = [];
  const server = createServer((anfrage, antwort) => {
    aufrufe.push(`${anfrage.method} ${anfrage.url}`);
    anfrage.resume();
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end("{}");
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    auflegen: (kennung) => aufrufe.filter((aufruf) => aufruf.startsWith("POST") && aufruf.includes(`/Calls/${kennung}`)).length,
  };
}

const beendet = (instanz) => instanz.child.exitCode !== null || instanz.child.signalCode !== null;

async function starteInstanz(t, { db, attrappe, env = {} }) {
  const instanz = await starteHermesAufEchtemPostgres(
    db.adresse,
    gemeinsameUmgebung(db.adresse, {
      TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
      TELNYX_ACCOUNT_SID: "acct_uebernahme",
      TELNYX_API_BASE: attrappe.url,
      FRISTEN_TAKT_MS,
      ...env,
    }),
  );
  t.after(() => (beendet(instanz) ? undefined : instanz.stop()));
  return instanz;
}

export async function schemaAnlegen(t, { db, attrappe }) {
  const erste = await starteInstanz(t, { db, attrappe });
  await erste.stop();
}

async function kennungen(sql) {
  const { rows } = await sql.query(`SELECT kennung FROM instanz_lebenszeichen ORDER BY gemeldet_um`);
  return rows.map((zeile) => zeile.kennung);
}

export async function bisErfuellt(pruefung, was) {
  const frist = AbortSignal.timeout(WARTE_FRIST_MS);
  let stand = await pruefung();
  while (!stand) {
    assert.ok(!frist.aborted, `nicht erreicht: ${was}`);
    await new Promise((fertig) => setImmediate(fertig));
    stand = await pruefung();
  }
  return stand;
}

export async function neueInstanzMitKennung(t, { db, sql, attrappe, env }) {
  const vorher = await kennungen(sql);
  const instanz = await starteInstanz(t, { db, attrappe, env });
  const bekannt = new Set(vorher);
  const kennung = (await bisErfuellt(async () => (await kennungen(sql)).find((eintrag) => !bekannt.has(eintrag)), "die Instanz meldet sich"));
  return { instanz, kennung };
}

export async function anrufAnlegen(sql, { id, besitzer, maxDauerS = 3600, laeuftSeitS = 0, rueckfrage = false }) {
  const frage = { id: "c0", seq: 0, questions: ["Passt Donnerstag?"], status: "open", askedAt: "2026-01-01T00:00:00.000Z", answeredAt: null, answeredFacts: 0 };
  await sql.query(
    `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at, provider, max_duration_s, consults, instanz)
     VALUES ($1, $2, $3, $4, 'inbound', 'active', (now() - $6 * interval '1 second')::text,
       to_char((now() - $6 * interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       'telnyx', $5, $7::jsonb, $8)`,
    [id, MANDANT, `tok_${id}`, `CA_${id}`, maxDauerS, laeuftSeitS, JSON.stringify(rueckfrage ? [frage] : []), besitzer],
  );
}

export async function zeile(sql, id) {
  const { rows } = await sql.query(`SELECT status, failure_reason, billed_at, instanz, consults FROM call WHERE id = $1`, [id]);
  return rows[0];
}

export const frageGeschlossen = (stand) => stand.consults[0].status !== "open";

export async function lebendeInstanz(t, umgebung) {
  const a = await neueInstanzMitKennung(t, umgebung);
  const b = await neueInstanzMitKennung(t, umgebung);
  return { a, b };
}
