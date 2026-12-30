import { EventEmitter } from "node:events";
import pg from "pg";

import { POSTGRES_VARIABLE, mitVerbindung } from "./postgres-datenbank.js";

export const SPERR_QUELLE_NAME = "sperr-aenderungen";
const BEENDEN_FRIST_MS = 5_000;
const ABGEBROCHENE_ABFRAGE = "57014";

const ABBILD_SQL = `SELECT json_build_object(
    'sitzungen', coalesce((SELECT json_agg(json_build_object(
        'pid', pid,
        'wartet', coalesce(wait_event_type = 'Lock', false),
        'offen', coalesce(state LIKE 'idle in transaction%', false),
        'schreibt', backend_xid IS NOT NULL) ORDER BY pid)
      FROM pg_stat_activity
      WHERE datname = $1
        AND backend_type = 'client backend'
        AND (wait_event_type = 'Lock' OR state LIKE 'idle in transaction%' OR backend_xid IS NOT NULL)), '[]'::json),
    'sperren', coalesce((SELECT json_agg(json_build_object(
        'pid', l.pid, 'locktype', l.locktype, 'relation', l.relation,
        'classid', l.classid, 'objid', l.objid, 'objsubid', l.objsubid, 'waitstart', l.waitstart)
        ORDER BY l.pid, l.locktype, l.relation, l.classid, l.objid, l.objsubid)
      FROM pg_locks l
      WHERE NOT l.granted
        AND l.pid IN (SELECT pid FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend')), '[]'::json))::text AS abbild`;

export const WARTENDE_HINTER_SQL = `WITH RECURSIVE wartend AS (
    SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(pid))
    UNION
    SELECT andere.pid FROM pg_stat_activity andere JOIN wartend ON wartend.pid = ANY(pg_blocking_pids(andere.pid))
    WHERE andere.wait_event_type = 'Lock'
  ) SELECT pid FROM wartend`;

const FUNKTIONEN_SQL = `CREATE FUNCTION pg_temp.sperr_abbild(datenbank text) RETURNS text LANGUAGE sql AS $f$
  ${ABBILD_SQL}
$f$;
CREATE FUNCTION pg_temp.sperr_warten(datenbank text, zuletzt text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE jetzt text; spaetestens timestamptz := clock_timestamp() + interval '1 second';
BEGIN
  LOOP
    PERFORM pg_stat_clear_snapshot();
    jetzt := pg_temp.sperr_abbild(datenbank);
    IF jetzt IS DISTINCT FROM zuletzt OR clock_timestamp() >= spaetestens THEN RETURN jetzt; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
END $f$`;

const datenbankAus = (adresse) => decodeURIComponent(new URL(adresse).pathname.slice(1));

async function abbildLesen(hoerer, sql, werte) {
  const { rows } = await hoerer.query(sql, werte);
  return rows[0].abbild;
}

async function naechstesAbbild(lauf) {
  try {
    return await abbildLesen(lauf.hoerer, "SELECT pg_temp.sperr_warten($1, $2) AS abbild", [lauf.datenbank, lauf.zuletzt]);
  } catch (fehler) {
    if (fehler.code === ABGEBROCHENE_ABFRAGE && lauf.offen) return null;
    throw fehler;
  }
}

async function beobachten(lauf) {
  while (lauf.offen) {
    const jetzt = await naechstesAbbild(lauf);
    if (!lauf.offen) return;
    if (jetzt === null) continue;
    lauf.merken(jetzt);
    const { quelle } = lauf;
    quelle.abbild = JSON.parse(jetzt);
    quelle.emit("aenderung", "sperren", quelle.abbild);
  }
}

async function beenden(lauf) {
  if (lauf.pid !== undefined) {
    await mitVerbindung(lauf.verwaltung, (kurz) => kurz.query("SELECT pg_terminate_backend($1, $2)", [lauf.pid, BEENDEN_FRIST_MS]));
  }
  await Promise.all([lauf.hoerer.end().catch(() => {}), lauf.leser.end().catch(() => {})]);
}

async function frischLesen(lauf) {
  const { rows } = await lauf.leser.query(ABBILD_SQL, [lauf.datenbank]);
  return JSON.parse(rows[0].abbild);
}

async function eigenePid(hoerer) {
  const { rows } = await hoerer.query("SELECT pg_backend_pid() AS pid");
  return rows[0].pid;
}

const abbruchFehler = (datenbank, ursache) =>
  new Error(`Sperr-Quelle fuer Datenbank ${datenbank} hat ihre Beobachtung abgebrochen: ${ursache instanceof Error ? ursache.message : String(ursache)}`, { cause: ursache });

export async function sperrAenderungen(t, adresse) {
  const verwaltung = process.env[POSTGRES_VARIABLE];
  const quelle = new EventEmitter();
  const hoerer = new pg.Client({ connectionString: verwaltung, application_name: SPERR_QUELLE_NAME });
  const leser = new pg.Client({ connectionString: verwaltung, application_name: SPERR_QUELLE_NAME });
  const lauf = { quelle, hoerer, leser, verwaltung, datenbank: datenbankAus(adresse), offen: true, pid: undefined, zuletzt: undefined, beendet: null, fehler: null };
  lauf.merken = (abbild) => {
    lauf.zuletzt = abbild;
  };
  const abbruchMelden = (ursache) => {
    if (!lauf.offen) return;
    lauf.offen = false;
    lauf.fehler = abbruchFehler(lauf.datenbank, ursache);
    quelle.emit("aenderung", "sperren-fehler", lauf.fehler);
  };
  hoerer.on("error", (fehler) => abbruchMelden(fehler));
  hoerer.on("end", () => abbruchMelden("Verbindung unerwartet beendet"));
  leser.on("error", (fehler) => abbruchMelden(fehler));
  quelle.lesen = async () => {
    if (lauf.fehler) throw lauf.fehler;
    const abbild = await frischLesen(lauf);
    if (lauf.fehler) throw lauf.fehler;
    return abbild;
  };
  quelle.wartendeHinter = async (pid) => {
    if (lauf.fehler) throw lauf.fehler;
    const { rows } = await lauf.leser.query(WARTENDE_HINTER_SQL, [pid]);
    if (lauf.fehler) throw lauf.fehler;
    return rows.map((zeile) => zeile.pid);
  };
  quelle.schliessen = () => {
    lauf.offen = false;
    lauf.beendet ??= beenden(lauf);
    return lauf.beendet;
  };
  t.after(quelle.schliessen);
  await Promise.all([hoerer.connect(), leser.connect()]);
  lauf.pid = await eigenePid(hoerer);
  quelle.pid = lauf.pid;
  await hoerer.query(FUNKTIONEN_SQL);
  lauf.merken(await abbildLesen(hoerer, "SELECT pg_temp.sperr_abbild($1) AS abbild", [lauf.datenbank]));
  quelle.abbild = JSON.parse(lauf.zuletzt);
  void beobachten(lauf).catch((fehler) => abbruchMelden(fehler));
  return quelle;
}
