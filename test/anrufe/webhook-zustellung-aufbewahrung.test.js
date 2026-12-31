import assert from "node:assert/strict";
import { test } from "node:test";

import { mitDatenbankVorDemStart } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const ABGELAUFEN_S = 300;
const GRENZE_S = 240;
const ALTER_ANKER = "anker_abgelaufen";
const FRISCHER_ANKER = "anker_vier_minuten";
const ZEILE_ANLEGEN_SQL = `INSERT INTO webhook_zustellung (anker, kennung, angenommen_um)
  VALUES ($1, 'kennung_test', now() - make_interval(secs => $2))`;
const ANKER_SQL = "SELECT anker FROM webhook_zustellung ORDER BY anker";
const ankerIn = async (sql) => (await sql(ANKER_SQL)).rows.map((zeile) => zeile.anker);

async function alteUndFrischeZeile(sql) {
  await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
  await sql(ZEILE_ANLEGEN_SQL, [FRISCHER_ANKER, GRENZE_S]);
}

test("K10: eine Instanz ohne Schlüssel löscht im geplanten Lauf abgelaufene Zeilen, eine Zeile von 4 min bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDatenbankVorDemStart(
    t,
    { env: { WEBHOOK_ZUSTELLUNG_SECRET: "" } },
    async (hermes) => {
      await alteUndFrischeZeile(hermes.sql);
      const { hintergrund } = await hermes.starte();
      await hintergrund.starte("webhook-zustellung");
      assert.deepEqual(await ankerIn(hermes.sql), [FRISCHER_ANKER]);
    },
  );
});
