import { randomBytes } from "node:crypto";

const NAMENSBYTES = 6;
const BUCHSTABE_GEGEN_TELEFONMASKE = "a";
const NAME_MIT_PROZESS = /^hermes_(?:pg|test)_(\d+)_[0-9a-f]+(?:_\w+)?$/;
const SPERRE_AUFRAEUMEN = "hermes_pg_aufraeumen";
const NOCH_BENUTZT = "55006";
const BESITZT_NOCH_ETWAS = "2BP01";
const PROZESS_VARIABLE = "HERMES_TESTDATENBANK_PROZESS";
const UNBENUTZTE_DATENBANKEN_SQL =
  "SELECT datname AS name FROM pg_database WHERE NOT EXISTS (SELECT FROM pg_stat_activity WHERE datid = pg_database.oid AND backend_type = 'client backend')";
const ROLLEN_SQL = "SELECT rolname AS name FROM pg_roles";

export function nameMitProzess(art) {
  const testprozess = process.env[PROZESS_VARIABLE] ?? process.pid;
  return `hermes_${art}_${testprozess}_${BUCHSTABE_GEGEN_TELEFONMASKE}${randomBytes(NAMENSBYTES).toString("hex")}`;
}

function laeuftNoch(prozess) {
  try {
    process.kill(prozess, 0);
    return true;
  } catch (fehler) {
    return fehler.code !== "ESRCH";
  }
}

function istRest(name) {
  const treffer = NAME_MIT_PROZESS.exec(name);
  return treffer !== null && !laeuftNoch(Number(treffer[1]));
}

export async function unterSperre(verwaltung, name, arbeit) {
  await verwaltung.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [name]);
  try {
    return await arbeit();
  } finally {
    await verwaltung.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [name]);
  }
}

async function loeschenWennFrei(verwaltung, befehl, nochGebraucht) {
  try {
    await verwaltung.query(befehl);
  } catch (fehler) {
    if (fehler.code !== nochGebraucht) throw fehler;
  }
}

export const datenbankLoeschenWennFrei = (verwaltung, name) => loeschenWennFrei(verwaltung, `DROP DATABASE IF EXISTS "${name}"`, NOCH_BENUTZT);

export const rolleLoeschenWennFrei = (verwaltung, name) => loeschenWennFrei(verwaltung, `DROP ROLE IF EXISTS "${name}"`, BESITZT_NOCH_ETWAS);

async function resteAus(verwaltung, auflisten, loeschen) {
  const { rows } = await verwaltung.query(auflisten);
  for (const { name } of rows) if (istRest(name)) await loeschen(verwaltung, name);
}

export function resteLoeschen(verwaltung) {
  return unterSperre(verwaltung, SPERRE_AUFRAEUMEN, async () => {
    await resteAus(verwaltung, UNBENUTZTE_DATENBANKEN_SQL, datenbankLoeschenWennFrei);
    await resteAus(verwaltung, ROLLEN_SQL, rolleLoeschenWennFrei);
  });
}
