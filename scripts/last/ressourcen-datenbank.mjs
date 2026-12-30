import { festerGrund } from "./bestand-datenbank.mjs";
import { ABLESE_FRIST_MS, bisZum, fasseAblesungenZusammen, nichtGemessen } from "./messwert.mjs";

const STATISTIK_BEGANN_VON_VORN = "statistik_begann_von_vorn";
const NUR_EINE_ABLESUNG = "nur_eine_ablesung";
const MESSUNG_NAME = "lastlauf-messung";
const IM_TAKT = Object.freeze(["verbindungenOffen", "verbindungenAktiv", "verbindungenWartend", "laengsteTransaktionS", "toteZeilen", "groesseBytes"]);
const ZAEHLER = Object.freeze(["abgebrocheneTransaktionen", "deadlocks"]);

const NAME_SQL = `SET application_name = '${MESSUNG_NAME}'`;
const ABLESUNG_SQL = `SELECT verbindungen.*, statistik.*,
    (SELECT COALESCE(sum(n_dead_tup), 0)::float8 FROM pg_stat_user_tables) AS "toteZeilen",
    pg_database_size(current_database())::float8 AS "groesseBytes"
  FROM (
    SELECT count(*)::float8 AS "verbindungenOffen",
      count(*) FILTER (WHERE state = 'active')::float8 AS "verbindungenAktiv",
      count(*) FILTER (WHERE wait_event_type = 'Lock')::float8 AS "verbindungenWartend",
      COALESCE(extract(epoch FROM clock_timestamp() - min(xact_start)), 0)::float8 AS "laengsteTransaktionS"
    FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type = 'client backend' AND application_name IS DISTINCT FROM '${MESSUNG_NAME}'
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

function zunahme(name, ablesungen) {
  const erste = ablesungen[0];
  const letzte = ablesungen.at(-1);
  const grund = erste.grund ?? letzte.grund ?? (ablesungen.length === 1 ? NUR_EINE_ABLESUNG : undefined);
  if (grund !== undefined) return nichtGemessen(grund);
  const wert = letzte.werte[name] - erste.werte[name];
  return wert < 0 || letzte.werte.zaehltSeit !== erste.werte.zaehltSeit ? nichtGemessen(STATISTIK_BEGANN_VON_VORN) : { wert };
}

function fasseZusammen(ablesungen) {
  const gelungene = ablesungen.filter(({ werte }) => werte !== undefined);
  const grund = ablesungen.findLast((ablesung) => ablesung.grund !== undefined)?.grund;
  return Object.fromEntries([
    ...IM_TAKT.map((name) => [name, fasseAblesungenZusammen(gelungene.map(({ werte }) => werte[name]), grund)]),
    ...ZAEHLER.map((name) => [name, zunahme(name, ablesungen)]),
    ["gescheiterteAblesungen", { wert: ablesungen.length - gelungene.length }],
  ]);
}

export function sammleDatenbank({ oeffneDatenbank, adresse }) {
  const ablesungen = [];
  let verbindung;
  let laufend;

  const trenne = async () => {
    const offene = verbindung;
    verbindung = undefined;
    await offene?.then((datenbank) => datenbank.schliessen()).catch(() => undefined);
  };
  const schliesse = () => innerhalbDerFrist(trenne).catch(() => undefined);
  const lies = async () => {
    const um = Date.now();
    try {
      const { rows } = await innerhalbDerFrist(async () => {
        verbindung ??= oeffneDatenbank(adresse);
        const datenbank = await verbindung;
        await datenbank.abfrage(NAME_SQL);
        return datenbank.abfrage(ABLESUNG_SQL);
      });
      ablesungen.push({ um, werte: rows[0] });
    } catch (fehler) {
      ablesungen.push({ um, grund: festerGrund(fehler).message });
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
    abbruch: async () => {
      await laufend;
      await schliesse();
    },
    ende: async (_ergebnis, endeMs) => {
      await laufend;
      await lies();
      await schliesse();
      return fasseZusammen(bisZum(ablesungen, endeMs));
    },
  };
}
