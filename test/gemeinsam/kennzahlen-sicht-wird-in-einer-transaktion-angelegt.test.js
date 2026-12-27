import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const FEHLER_TEXT = "Sicht kaputt";
const VOLLSTAENDIG = { schema: 1, sicht: 1, regel: 1 };
const OHNE_KENNZAHLEN = { schema: 0, sicht: 0, regel: 0 };

const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "",
  zusatzRollen: ["kennzahlen_leser"],
  appRolleDatenbankAnlegen: true,
  appRolleVerwaltetZusatzRollen: true,
  appRolleErstelltRollen: true,
  clientBruecke: true,
});

async function kennzahlenBestand({ db }) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*)::int FROM pg_namespace WHERE nspname = 'kennzahlen') AS schema,
    (SELECT count(*)::int FROM pg_views WHERE schemaname = 'kennzahlen') AS sicht,
    (SELECT count(*)::int FROM pg_policies WHERE policyname = 'kennzahlen_lesen') AS regel`);
  return rows[0];
}

const alsVerwalter = ({ db, appRolle }, sql) => db.exec(`RESET ROLE; ${sql} SET ROLE ${appRolle};`);

const regelNachSchemaUndSichtScheitert = (hermes) =>
  alsVerwalter(
    hermes,
    `CREATE FUNCTION public.regel_scheitert() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${FEHLER_TEXT}'; END $$;
     CREATE EVENT TRIGGER regel_scheitert ON ddl_command_start WHEN TAG IN ('CREATE POLICY') EXECUTE FUNCTION public.regel_scheitert();`,
  );

const regelGelingtWieder = (hermes) =>
  alsVerwalter(hermes, "DROP EVENT TRIGGER regel_scheitert; DROP FUNCTION public.regel_scheitert();");

async function startMitMitschnitt(hermes) {
  const meldungen = [];
  const abbrueche = [];
  mock.method(console, "error", (...teile) => {
    meldungen.push(teile.join(" "));
  });
  mock.method(process, "exit", (code) => {
    abbrueche.push(code);
  });
  try {
    await hermes.schemaErneutAnwenden();
  } finally {
    mock.restoreAll();
  }
  return { meldungen, abbrueche };
}

beforeEach(async () => {
  const hermes = laufendesHermes();
  await hermes.db.exec("DROP SCHEMA IF EXISTS kennzahlen CASCADE; DROP POLICY IF EXISTS kennzahlen_lesen ON call;");
  assert.deepEqual(await kennzahlenBestand(hermes), OHNE_KENNZAHLEN, "Vorbedingung: Die Kennzahlen fehlen in der Datenbank");
});

test("Der Start legt die Kennzahlen-Sicht vollständig an", async () => {
  const hermes = laufendesHermes();
  assert.deepEqual(await startMitMitschnitt(hermes), { meldungen: [], abbrueche: [] });
  assert.deepEqual(await kennzahlenBestand(hermes), VOLLSTAENDIG);
});

test("Scheitert das Anlegen der Kennzahlen-Sicht mittendrin, bleibt nichts Halbes zurück, und der abgebrochene Start nennt die Ursache", async () => {
  const hermes = laufendesHermes();
  await regelNachSchemaUndSichtScheitert(hermes);
  const { meldungen, abbrueche } = await startMitMitschnitt(hermes).finally(() => regelGelingtWieder(hermes));
  assert.deepEqual(await kennzahlenBestand(hermes), OHNE_KENNZAHLEN);
  assert.deepEqual(abbrueche, [1]);
  assert.ok(meldungen.some((zeile) => zeile.includes(FEHLER_TEXT)), meldungen.join("\n"));
});
