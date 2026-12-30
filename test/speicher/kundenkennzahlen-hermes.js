import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { merkmaleVon, punkteVon } from "../gemeinsam/tageszahlen-export.js";
import { exportNachJetzt, messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

export const LAUF = "kundenkennzahlen";
export const MIT_ERGEBNIS = "hermes.customers.part";
export const ZAHLENDE = "hermes.customers.base";
export const ANMELDUNGEN = "hermes.today.signups";
const LEITZAHL = "kunden_mit_ergebnis";
const GESAMT = "gesamt";
const VERTRAG_VOR_DER_WOCHE = "2027-01-02T10:00:00.000Z";

const KUNDE_SQL = "INSERT INTO tenant (id, status, stripe_subscription_id, stripe_plan_slug, abo_zustand, timezone) VALUES ($1, 'active', $2, $3, $4, $5)";
const KUNDENMAIL_SQL = `INSERT INTO kundenmail (tenant_id, abo_kennung, anlass, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab)
  VALUES ($1, $2, $3, 'de', $4, $5, $6, $5)`;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, to_e164, summary, result, auswertung, diagnostic, failure_reason, language, consults)
  VALUES ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb)`;
const NUMMER_SQL = "INSERT INTO number (id, tenant_id, provider, status, created_at, provider_number_id) VALUES ($1, $1, 'telnyx', $2, $3, $4)";
const BUCHUNG_SQL = "INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at) VALUES ($1, $2, $3, 2, 0, $4)";

export const GELUNGENER_ANRUF = Object.freeze({
  richtung: "outbound",
  status: "completed",
  beginn: "2027-01-06T10:00:00.000Z",
  abgehoben: "2027-01-06T10:00:10.000Z",
  ende: "2027-01-06T10:02:00.000Z",
  nummer: "+4915112345678",
  zusammenfassung: "Der Termin steht.",
  ergebnis: { reached: "person" },
  auswertung: "fertig",
  diagnose: false,
  fehlergrund: null,
  sprache: "de",
  rueckfragen: null,
});

export function bestandUeber(sql) {
  const kundenmail = ({ kunde, abo, anlass, am, angelegt = am, freigegeben = angelegt }) => sql(KUNDENMAIL_SQL, [kunde, abo, anlass, am, angelegt, freigegeben]);
  const legeKundenAn = (id, { abo = null, aboZustand = null, tarif = "starter", zeitzone = null } = {}) => sql(KUNDE_SQL, [id, abo, tarif, aboZustand, zeitzone]);
  return {
    kundenmail,
    legeKundenAn,
    legeNummerAn: (kunde, { status = "active", angelegt, beimAnbieter = `nummer-${kunde}` }) => sql(NUMMER_SQL, [kunde, status, angelegt, beimAnbieter]),
    legeBuchungAn: (kunde, { am, art = "voice_minute" }) => sql(BUCHUNG_SQL, [`${art}-${kunde}-${am}`, kunde, art, am]),
    async legeZahlendenKundenAn(id) {
      await legeKundenAn(id, { abo: `sub_${id}`, aboZustand: "aktiv" });
      await kundenmail({ kunde: id, abo: `sub_${id}`, anlass: "vertrag", am: VERTRAG_VOR_DER_WOCHE });
    },
    legeAnrufAn(id, kunde, angaben = {}) {
      const anruf = { ...GELUNGENER_ANRUF, ...angaben };
      return sql(ANRUF_SQL, [
        id, kunde, anruf.richtung, anruf.status, anruf.beginn, anruf.abgehoben, anruf.ende, anruf.nummer,
        anruf.zusammenfassung, anruf.ergebnis && JSON.stringify(anruf.ergebnis), anruf.auswertung, anruf.diagnose, anruf.fehlergrund,
        anruf.sprache, anruf.rueckfragen && JSON.stringify(anruf.rueckfragen),
      ]);
    },
    async leere() {
      await sql("DELETE FROM kundenkennzahl");
      await sql("DELETE FROM kundenmail");
      await sql("DELETE FROM call");
      await sql("DELETE FROM usage_event");
      await sql("DELETE FROM tenant WHERE id LIKE 'kunde-%'");
    },
  };
}

const zahl = (punkt) => Number(punkt.asDouble ?? punkt.asInt);

export function leitzahl(export_, woche) {
  const gesamtDerWoche = (name) =>
    punkteVon(export_, name)
      .filter((punkt) => {
        const { kennzahl, zeitraum, merkmal, auspraegung } = merkmaleVon(punkt);
        return [kennzahl, zeitraum, merkmal, auspraegung].join() === [LEITZAHL, woche, GESAMT, GESAMT].join();
      })
      .map(zahl);
  return { mitErgebnis: gesamtDerWoche(MIT_ERGEBNIS), zahlende: gesamtDerWoche(ZAHLENDE) };
}

export const enthaelt = (export_, messgroesse) => punkteVon(export_, messgroesse).length > 0;

export const naechsterExportMit = (t, empfaenger, messgroesse) =>
  warteAuf(() => `eine Meldung mit ${messgroesse}`, () => exportNachJetzt(t, empfaenger, (export_) => enthaelt(export_, messgroesse)), t.signal);

const ZU_SENDEN_SQL = "SELECT 1 FROM kundenkennzahl WHERE nenner > 0 LIMIT 1";
const SUMMEN_SQL = `SELECT zeitraum::text AS zeitraum, merkmal, auspraegung, zaehler::int AS zaehler, nenner::int AS nenner
  FROM kundenkennzahl WHERE kennzahl = $1`;
const alsSumme = ({ zeitraum, merkmal, auspraegung, zaehler, nenner }) => `${zeitraum} ${merkmal} ${auspraegung}: ${zaehler} zu ${nenner}`;

export function gesendeteSummen(export_, kennzahl) {
  const punkteDerKennzahl = (name) => punkteVon(export_, name).filter((punkt) => merkmaleVon(punkt).kennzahl === kennzahl);
  const schluessel = (punkt) => JSON.stringify(Object.entries(merkmaleVon(punkt)).toSorted());
  const nenner = new Map(punkteDerKennzahl(ZAHLENDE).map((punkt) => [schluessel(punkt), zahl(punkt)]));
  return punkteDerKennzahl(MIT_ERGEBNIS)
    .map((punkt) => alsSumme({ ...merkmaleVon(punkt), zaehler: zahl(punkt), nenner: nenner.get(schluessel(punkt)) }))
    .toSorted();
}

export async function starteHermesMitExport(after, env = {}) {
  const empfaenger = await startEmpfaenger();
  after(() => empfaenger.stop());
  const srv = await starteHermesAufTestdatenbank({ env: { ...messwerteUmgebung(empfaenger), ...env } });
  after(() => srv.stop());
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  return {
    sql: srv.sql,
    ...bestandUeber(srv.sql),
    async laufAm(zeitpunkt) {
      await srv.uhr.stellen(zeitpunkt);
      await srv.hintergrund.starte(LAUF);
    },
    async festgehalteneSummen(kennzahl) {
      const { rows } = await srv.sql(SUMMEN_SQL, [kennzahl]);
      return rows.map(alsSumme).toSorted();
    },
    async naechsterExport(t) {
      const { rows } = await srv.sql(ZU_SENDEN_SQL);
      return naechsterExportMit(t, empfaenger, rows.length > 0 ? ZAHLENDE : ANMELDUNGEN);
    },
  };
}
