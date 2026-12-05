import pg from "pg";

import { startCountingAnthropicMock } from "../_outbound-harness.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeTelnyxSigner } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteDatenbankRelais } from "./datenbank-relais.js";
import { postgresVorhanden, starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";

const NIE_SCHEITERN = 0;
const ANRUF_ZIEL = "+4915112345678";
const ANRUF_SEKUNDEN = 600;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2),
  $4, 'Testziel', now()::text, now()::text, $5, 'telnyx')`;
const ZUSTELLUNG_SCHLUESSEL = "webhook-zustellung-testschluessel-mindestens-32-zeichen";

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function seedeAnrufe(sql, ids) {
  for (const id of ids) await sql(ANRUF_SQL, [id, BOOTSTRAP_TENANT_ID, `tok_${id}`, ANRUF_ZIEL, ANRUF_SEKUNDEN]);
}

async function vorbereiten(adresseFuerInstanzen, env) {
  const signer = makeTelnyxSigner();
  const modell = await startCountingAnthropicMock({ failFirst: NIE_SCHEITERN });
  const umgebung = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ANTHROPIC_BASE_URL: modell.url,
    WEBHOOK_ZUSTELLUNG_SECRET: ZUSTELLUNG_SCHLUESSEL,
    ...env,
  };
  await (await starteHermesAufEchtemPostgres(adresseFuerInstanzen, umgebung)).stop();
  return { signer, modell, umgebung };
}

export async function mitInstanzenAufEchtemPostgres(t, { anzahl = 2, anrufe = [], env = {} }, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const { signer, modell, umgebung } = await vorbereiten(db.adresse, env);
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const instanzen = [];
  try {
    await seedeAnrufe(sql, anrufe);
    for (let nr = 0; nr < anzahl; nr += 1) instanzen.push(await starteHermesAufEchtemPostgres(db.adresse, umgebung));
    return await lauf({ instanzen, sql, signer, modell });
  } finally {
    await Promise.all(instanzen.map((instanz) => instanz.stop()));
    await modell.close();
    await verwaltung.end();
  }
}

export async function mitInstanzHinterDatenbankRelais(t, { anrufe = [], env = {} }, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const relais = await starteDatenbankRelais(db.adresse);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const { signer, modell, umgebung } = await vorbereiten(relais.adresse, env);
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const gestartet = [];
  try {
    await seedeAnrufe(sql, anrufe);
    gestartet.push(await starteHermesAufEchtemPostgres(relais.adresse, umgebung));
    return await lauf({ a: gestartet[0], sql, signer, relais, rolle: db.rolle });
  } finally {
    relais.fortsetzen();
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await relais.schliessen();
    await modell.close();
    await verwaltung.end();
  }
}
