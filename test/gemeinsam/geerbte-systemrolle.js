import { mitVerbindung, POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { SYSTEM_LESER } from "./system-leser.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { nameMitProzess } from "./testdatenbank-namen.js";

const VERWALTER_SQL = "SELECT quote_ident(rolname) AS name FROM pg_roles WHERE oid = 10";

const alsVerwalter = (arbeit) => mitVerbindung(process.env[POSTGRES_VARIABLE], arbeit);

export async function anmeldungMitSystemrolle(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const { rows } = await alsVerwalter((verwaltung) => verwaltung.query(VERWALTER_SQL));
  return { adresse: db.adresse, anmeldung: db.rolle, verwalter: rows[0].name };
}

export async function vererbeSelbst({ adresse, anmeldung }) {
  await alsVerwalter((verwaltung) => verwaltung.query(`GRANT ${SYSTEM_LESER} TO ${anmeldung} WITH ADMIN TRUE`));
  await mitVerbindung(adresse, (verbindung) => verbindung.query(`GRANT ${SYSTEM_LESER} TO ${anmeldung} WITH INHERIT TRUE`));
}

export const vererbeAlsVerwalter = ({ anmeldung }) =>
  alsVerwalter((verwaltung) => verwaltung.query(`GRANT ${SYSTEM_LESER} TO ${anmeldung} WITH INHERIT TRUE`));

export async function legeErbendeRolleAn(t, { anmeldung }, { anmeldungErbtSie }) {
  const rolle = `"${nameMitProzess("test")}_Zwischen"`;
  t.after(() => alsVerwalter((verwaltung) => verwaltung.query(`DROP ROLE IF EXISTS ${rolle}`)));
  await alsVerwalter(async (verwaltung) => {
    await verwaltung.query(`CREATE ROLE ${rolle} NOLOGIN`);
    await verwaltung.query(`GRANT ${SYSTEM_LESER} TO ${rolle} WITH INHERIT TRUE`);
    await verwaltung.query(`GRANT ${rolle} TO ${anmeldung} WITH INHERIT ${anmeldungErbtSie}, SET TRUE`);
  });
  return rolle;
}

export const fuehreAlsVerwalterAus = (befehle) =>
  alsVerwalter(async (verwaltung) => {
    for (const befehl of befehle) await verwaltung.query(befehl);
  });
