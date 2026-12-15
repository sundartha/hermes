import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { mitDatenbankVorDemStart } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;

const LOESCHFEHLER_ZEILE = "[webhook-zustellung] loeschen_fehlgeschlagen";
const ENV_KURZER_TAKT = { WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS: "500" };

const loeschfehlerIn = (log) => log.split("\n").filter((zeile) => zeile.includes(LOESCHFEHLER_ZEILE));

const FALLTUER_SQL = (sqlstate) => `
  CREATE FUNCTION loeschen_verweigern() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'verweigert' USING ERRCODE = '${sqlstate}'; END $$;
  CREATE TRIGGER loeschen_verweigern BEFORE DELETE ON webhook_zustellung
    FOR EACH STATEMENT EXECUTE FUNCTION loeschen_verweigern()`;

const FAELLE = [
  { sqlstate: "55P03", erwartet: "code=55P03" },
  { sqlstate: "57014", erwartet: "code=57014" },
  { sqlstate: "XX000", erwartet: "code=XX000" },
];

for (const { sqlstate, erwartet } of FAELLE) {
  test(`AK1: scheitert das Löschen mit SQLSTATE ${sqlstate}, steht ${erwartet} im Log`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitDatenbankVorDemStart(t, { env: ENV_KURZER_TAKT }, async ({ sql, starte }) => {
      await sql(FALLTUER_SQL(sqlstate));
      const instanz = await starte();
      const quellen = { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout };
      const log = await warteBis(t, quellen, () => loeschfehlerIn(instanz.stdout).length > 0 && instanz.stdout);
      const zeilen = loeschfehlerIn(log);
      assert.ok(zeilen.length > 0, `Fehlerzeile fehlt:\n${log}`);
      for (const zeile of zeilen) assert.ok(zeile.endsWith(` ${erwartet}`), `falscher Code: ${zeile}`);
    });
  });
}
