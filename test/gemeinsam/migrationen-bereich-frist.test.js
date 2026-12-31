import assert from "node:assert/strict";
import { test } from "node:test";

import { startServer, startServerExpectExit } from "../helpers.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const EXIT_NACH_ABBRUCH = 1;
const ERSTE_DATEI = "0001_ausgang.sql";
const TOKEN = { HERMES_DEPLOY_TOKEN: "t2b-bereich-frist-deploy-token-mindestens-32" };

test(
  "S12: hält eine andere Sitzung eine offene Änderung an number, endet der Start ohne Versionstabelle mit Exit 1 und nennt 0001_ausgang.sql",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const umgebung = pgStartUmgebung(db.adresse, TOKEN);
    await (await startServer({ env: umgebung })).stop();
    const halter = await db.verbinden();
    await halter.query("DROP TABLE schema_migrations");
    await halter.query("BEGIN");
    await halter.query("UPDATE number SET status = status");

    const ergebnis = await startServerExpectExit({ env: umgebung });
    assert.equal(ergebnis.code, EXIT_NACH_ABBRUCH);
    assert.ok(ergebnis.output.includes(ERSTE_DATEI), ergebnis.output);

    await halter.query("COMMIT");
    const { rows } = await halter.query(
      "SELECT count(*)::int AS anzahl FROM pg_class WHERE relname = 'schema_migrations'",
    );
    assert.equal(rows[0].anzahl, 0);
  },
);
