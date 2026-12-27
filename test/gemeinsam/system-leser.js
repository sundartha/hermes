export const SYSTEM_LESER = "hermes_system_leser";

const ANLEGEN_SQL = `DO $$ BEGIN CREATE ROLE ${SYSTEM_LESER} NOLOGIN;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`;

export async function gibSystemLeser(verwaltung, anmeldung) {
  await verwaltung.query(ANLEGEN_SQL);
  await verwaltung.query(`GRANT ${SYSTEM_LESER} TO "${anmeldung.replaceAll('"', '""')}" WITH INHERIT FALSE, SET TRUE`);
}

const REPARATURBEFEHL = new RegExp(`GRANT ${SYSTEM_LESER} TO [^;]+;`, "g");

export const reparaturBefehl = ({ mitglied, vergebender }) =>
  `GRANT ${SYSTEM_LESER} TO ${mitglied} WITH INHERIT FALSE, SET TRUE GRANTED BY ${vergebender};`;

export const genannteReparaturBefehle = (text) => text.match(REPARATURBEFEHL) ?? [];
