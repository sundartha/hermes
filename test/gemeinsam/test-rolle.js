import { randomBytes } from "node:crypto";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { echteDatenbank, mitVerbindung, POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { gibSystemLeser } from "./system-leser.js";
import { nameMitProzess } from "./testdatenbank-namen.js";

const KENNWORTBYTES = 16;

function adresseMitRolle(adresse, rolle, kennwort) {
  const url = new URL(adresse);
  url.username = rolle;
  url.password = kennwort;
  return url.href;
}

function alsVerwaltung(arbeit) {
  return mitVerbindung(process.env[POSTGRES_VARIABLE], arbeit);
}

const verwaltungArbeitetFuerStartkunden = (verwaltung, datenbank) =>
  verwaltung.query(`ALTER ROLE CURRENT_USER IN DATABASE ${datenbank} SET app.current_tenant = '${BOOTSTRAP_TENANT_ID}'`);

export const verwaltungArbeitetFuer = (sql, kunde) => sql("SELECT set_config('app.current_tenant', $1, false)", [kunde]);

export async function echteDatenbankMitRolle(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const datenbank = new URL(db.adresse).pathname.slice(1);
  const rolle = nameMitProzess("test");
  const kennwort = randomBytes(KENNWORTBYTES).toString("hex");
  t.after(() =>
    alsVerwaltung(async (verwaltung) => {
      await verwaltung.query(`DROP DATABASE IF EXISTS ${datenbank} WITH (FORCE)`);
      await verwaltung.query(`DROP ROLE IF EXISTS ${rolle}`);
    }),
  );
  await alsVerwaltung(async (verwaltung) => {
    await verwaltung.query(
      `CREATE ROLE ${rolle} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${kennwort}'`,
    );
    await gibSystemLeser(verwaltung, rolle);
    await verwaltung.query(`ALTER DATABASE ${datenbank} OWNER TO ${rolle}`);
    await verwaltungArbeitetFuerStartkunden(verwaltung, datenbank);
  });
  return {
    adresse: adresseMitRolle(db.adresse, rolle, kennwort),
    rolle,
    leerlaufVerbindungenBeenden: () =>
      alsVerwaltung((verwaltung) =>
        verwaltung.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND state = 'idle'",
          [datenbank, rolle],
        ),
      ),
  };
}
