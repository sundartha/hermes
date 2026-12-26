import { festerGrund } from "./bestand-datenbank.mjs";
import { ABLESE_FRIST_MS, fasseAblesungenZusammen, nichtGemessen } from "./messwert.mjs";

const GRUND = Object.freeze({
  ohneAdresse: "STAGING_DATENBANK_URL_fehlt",
  zuWenige: "weniger_als_zwei_ablesungen",
  vonVorn: "statistik_begann_von_vorn",
});
const ABLESUNGEN_FUER_DIFFERENZ = 2;
const IM_TAKT = Object.freeze(["verbindungenOffen", "verbindungenAktiv", "verbindungenWartend", "laengsteTransaktionS", "toteZeilen", "groesseBytes"]);
const ZAEHLER = Object.freeze(["abgebrocheneTransaktionen", "deadlocks"]);

const ABLESUNG_SQL = `SELECT verbindungen.*, statistik.*,
    (SELECT COALESCE(sum(n_dead_tup), 0)::float8 FROM pg_stat_user_tables) AS "toteZeilen",
    pg_database_size(current_database())::float8 AS "groesseBytes"
  FROM (
    SELECT count(*)::float8 AS "verbindungenOffen",
      count(*) FILTER (WHERE state = 'active')::float8 AS "verbindungenAktiv",
      count(*) FILTER (WHERE wait_event_type = 'Lock')::float8 AS "verbindungenWartend",
      COALESCE(extract(epoch FROM clock_timestamp() - min(xact_start)), 0)::float8 AS "laengsteTransaktionS"
    FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()
  ) AS verbindungen, (
    SELECT xact_rollback::float8 AS "abgebrocheneTransaktionen", deadlocks::float8 AS deadlocks, stats_reset::text AS "zaehltSeit"
    FROM pg_stat_database WHERE datname = current_database()
  ) AS statistik`;

async function innerhalbDerFrist(arbeit) {
  let wecker;
  const frist = new Promise((_fertig, scheitert) => {
    wecker = setTimeout(() => scheitert(new Error("timeout")), ABLESE_FRIST_MS);
  });
  try {
    return await Promise.race([arbeit(), frist]);
  } finally {
    clearTimeout(wecker);
  }
}

function zunahme(name, ablesungen, grund) {
  if (ablesungen.length < ABLESUNGEN_FUER_DIFFERENZ) return nichtGemessen(grund ?? GRUND.zuWenige);
  const [erste, letzte] = [ablesungen[0], ablesungen.at(-1)];
  const wert = letzte[name] - erste[name];
  return wert < 0 || letzte.zaehltSeit !== erste.zaehltSeit ? nichtGemessen(GRUND.vonVorn) : { wert };
}

function fasseZusammen(ablesungen, grund) {
  return Object.fromEntries([
    ...IM_TAKT.map((name) => [name, fasseAblesungenZusammen(ablesungen.map((ablesung) => ablesung[name]), grund)]),
    ...ZAEHLER.map((name) => [name, zunahme(name, ablesungen, grund)]),
  ]);
}

export function sammleDatenbank({ oeffneDatenbank, adresse }) {
  if (adresse === "") return { beginn: () => {}, takt: () => {}, ende: () => fasseZusammen([], GRUND.ohneAdresse) };
  const ablesungen = [];
  let verbindung;
  let laufend;
  let grund;

  const trenne = async () => {
    const offene = verbindung;
    verbindung = undefined;
    await offene?.then((datenbank) => datenbank.schliessen()).catch(() => undefined);
  };
  const lies = async () => {
    try {
      const { rows } = await innerhalbDerFrist(async () => {
        verbindung ??= oeffneDatenbank(adresse);
        return (await verbindung).abfrage(ABLESUNG_SQL);
      });
      ablesungen.push(rows[0]);
    } catch (fehler) {
      grund = festerGrund(fehler).message;
      void trenne();
    }
  };
  const liesWennFrei = () => {
    laufend ??= lies().finally(() => {
      laufend = undefined;
    });
  };
  return {
    beginn: liesWennFrei,
    takt: liesWennFrei,
    abbruch: () => void trenne(),
    ende: async () => {
      await laufend;
      await lies();
      await innerhalbDerFrist(trenne).catch(() => undefined);
      return fasseZusammen(ablesungen, grund);
    },
  };
}
