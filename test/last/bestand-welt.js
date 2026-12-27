import pg from "pg";

import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";

export const DATENBANK_KENNWORT = "bestand-kennwort-nur-im-test";
export const DATENBANK_ADRESSE = `postgres://hermes:${DATENBANK_KENNWORT}@datenbank-bestand.example.invalid:5432/hermes`;
export const UNERREICHBARE_DATENBANK = `postgres://hermes:${DATENBANK_KENNWORT}@127.0.0.1:1/hermes`;

const UHRZEIT_DER_DATENBANK = "2026-12-26T00:00:00.000Z";

export const MANDANT_SQL = "INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'DE')";
export const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', '+4930555000401', '+4915112345678', 'Bestand', '2026-01-01T00:00:00Z', 600, 'telnyx')`;

const UHRZEIT = /\bnow\(\).*?\bAS\s+"?(\w+)/is;
const RUECKSETZEN = /pg_stat_statements_reset/;
export const MESSUNG = /pg_stat_database/;
export const statistikErlaubt = async () => ({ rows: [{ darf: true }] });

export function gestellterBestand({ bereiche = [], notiere = () => {}, zaehlung, groesse = 0, statistik = statistikErlaubt } = {}) {
  const kunden = bereiche.reduce((summe, bereich) => summe + bereich.kunden, 0);
  const letzter = bereiche.at(-1);
  const bestand = { kunden, anrufe: kunden, ohneAnruf: 0, naechsteNummer: letzter ? letzter.ab + letzter.kunden : 0, bereiche };
  return async (adresse) => {
    notiere(`geöffnet: ${adresse}`);
    return {
      abfrage: async (text) => {
        if (MESSUNG.test(text)) throw new Error("der gestellte Bestand beantwortet keine Messung");
        const [, spalte] = UHRZEIT.exec(text) ?? [];
        if (spalte !== undefined && !/\bFROM\b/i.test(text)) return { rows: [{ [spalte]: UHRZEIT_DER_DATENBANK }] };
        const antwort = await statistik(text);
        if (RUECKSETZEN.test(text)) notiere("zurückgesetzt");
        return antwort;
      },
      zaehleBestand: async () => {
        notiere("gezählt");
        return zaehlung ? zaehlung() : bestand;
      },
      groesse: async () => groesse,
      schliessen: async () => notiere("geschlossen"),
    };
  };
}

export async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  await verbindung.connect();
  return verbindung;
}

export async function befuelle(adresse, datenbestand) {
  const verbindung = await verbunden(adresse);
  try {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }) };
    await makePgStoreMitSperre(runner).init();
    for (const { mandant, konten, anrufe } of datenbestand) {
      await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
      await verbindung.query(MANDANT_SQL, [mandant]);
      for (const [stelle, email] of konten.entries()) await verbindung.query(KONTO_SQL, [`${mandant}-sub-${stelle}`, email, mandant]);
      for (let anruf = 0; anruf < anrufe; anruf += 1) await verbindung.query(ANRUF_SQL, [`${mandant}-anruf-${anruf}`, mandant, `${mandant}-token-${anruf}`]);
    }
  } finally {
    await verbindung.end();
  }
}

export async function befuellteDatenbank(t, datenbestand) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  await befuelle(db.adresse, datenbestand);
  return db;
}
