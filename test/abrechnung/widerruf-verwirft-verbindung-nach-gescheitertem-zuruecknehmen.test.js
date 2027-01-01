import assert from "node:assert/strict";
import { test } from "node:test";
import { Router } from "express";

import { mountWiderruf } from "../../src/billing/eingang.ts";
import { makeLoginBremse } from "../../src/kundenkonto/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { runnerMitAbrissBeimZuruecknehmen } from "../helpers/abriss-beim-zuruecknehmen.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { makePgTestStore } from "../pg-helpers.js";
import { angaben } from "./widerruf-hilfen.js";

const SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION widerruf_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Widerruf nicht gespeichert'; END $$;
  CREATE TRIGGER widerruf_gesperrt BEFORE INSERT ON widerruf FOR EACH ROW EXECUTE FUNCTION widerruf_gesperrt()`;

test("scheitert das Speichern eines Widerrufs und danach auch das Zuruecknehmen, bekommt der Kunde eine Absage, und die Verbindung wird genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen", async (t) => {
  const { db, store } = await makePgTestStore();
  await db.exec(SPEICHERN_SCHEITERT_SQL);
  const verworfen = [];
  const app = Router();
  mountWiderruf({
    app,
    runner: runnerMitAbrissBeimZuruecknehmen(db, verworfen),
    store,
    mailer: null,
    webAuthPendingMw: operatorAuthPassThrough().webAuthMw,
    abrufeJeMinute: 10,
    zaehleVersuch: makeLoginBremse({ withClient: (arbeit) => arbeit(db) }, WEB_SITZUNGS_GEHEIMNIS).zaehlen,
  });
  const { base, close } = await startRouterApp(app);
  t.after(close);

  const antwort = await abrufMitFrist(`${base}/api/widerruf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(angaben()),
  });

  assert.equal(antwort.status, 503);
  assert.deepEqual(verworfen, ["Verbindung beim Zuruecknehmen abgerissen"]);
});
