import assert from "node:assert/strict";
import { test } from "node:test";

import { wartendeAufAblage } from "./wartende-auf-ablage.js";
import { mitInstanzenAufPostgres } from "./zwei-instanzen-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ABLAGE_TABELLE = "webhook_zustellung";
const WARTE_GRENZE_MS = 1_500;
const MAX_WARTENDE = 3;
const ABGELAUFEN_S = 300;
const GRENZE_S = 240;
const ALTER_ANKER = "anker_abgelaufen";
const FRISCHER_ANKER = "anker_vier_minuten";
const GANZE_LOESCHFEHLER_ZEILE = /loeschen_fehlgeschlagen .*\n/;
const GESPEICHERTER_KOERPER = "koerper_der_antwort";
const KOERPER_ABLEGEN_SQL = "UPDATE webhook_zustellung SET koerper = convert_to($1, 'UTF8')";
const LESEN_ERLAUBT_LOESCHEN_GESPERRT_SQL = `LOCK TABLE ${ABLAGE_TABELLE} IN SHARE MODE`;
const ALLES_GESPERRT_SQL = `LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`;
const SPERRE_ZWEI_SEKUNDEN_HALTEN_SQL = "SELECT pg_sleep(2)";
const ABLAGE_LEEREN_SQL = `DELETE FROM ${ABLAGE_TABELLE}`;
const ZUGRIFFSFRIST_MS = "1000";
const ZEITGRENZE_MS = 120_000;
const ZEILE_ANLEGEN_SQL = `INSERT INTO webhook_zustellung (anker, kennung, angenommen_um)
  VALUES ($1, 'kennung_test', now() - make_interval(secs => $2))`;
const ANKER_SQL = "SELECT anker FROM webhook_zustellung ORDER BY anker";

const ankerIn = async (sql) => (await sql(ANKER_SQL)).rows.map((zeile) => zeile.anker);

const imLog = (t, instanz, bedingung) =>
  warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, bedingung);

async function zweiLaeufeNacheinander(instanz) {
  const [erster] = await Promise.allSettled([instanz.hintergrund.starte("webhook-zustellung")]);
  const [zweiter] = await Promise.allSettled([instanz.hintergrund.starte("webhook-zustellung")]);
  return [erster.status, zweiter.status];
}

test("Löschlauf der gespeicherten Webhook-Antworten", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await mitInstanzenAufPostgres(ctx, { anzahl: 1, env: { WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: ZUGRIFFSFRIST_MS } }, async ({ instanzen: [a], sql }) => {
    await a.hintergrund.anhalten();

    await ctx.test("L1 und L2: ist die Tabelle gesperrt, enden zwei Löschläufe erfolglos, keine Sitzung wartet länger als 1,5 s auf sie und höchstens 3 stauen sich", { timeout: ZEITGRENZE_MS }, async () => {
      await sql("BEGIN");
      try {
        await sql(ALLES_GESPERRT_SQL);
        const zweiLaeufe = zweiLaeufeNacheinander(a);
        await sql(SPERRE_ZWEI_SEKUNDEN_HALTEN_SQL);
        const wartezeiten = (await wartendeAufAblage(sql)).map((zeile) => Number(zeile.wartet_ms));
        assert.deepEqual(wartezeiten.filter((ms) => ms > WARTE_GRENZE_MS), [], "Wartezeiten über 1,5 s in ms");
        assert.ok(wartezeiten.length <= MAX_WARTENDE, `${wartezeiten.length} Sitzungen warten`);
        assert.deepEqual(await zweiLaeufe, ["rejected", "rejected"], "beide Läufe enden erfolglos");
      } finally {
        await sql("ROLLBACK");
      }
    });

    await ctx.test("L3: ist die Tabelle gesperrt, endet der Löschlauf an der Zugriffsfrist, die abgelaufene Zeile bleibt, und die Meldung nennt weder ihren Anker noch ihren Körper", { timeout: ZEITGRENZE_MS }, async (t) => {
      await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
      await sql(KOERPER_ABLEGEN_SQL, [GESPEICHERTER_KOERPER]);
      const vorher = a.stdout.length;
      await sql("BEGIN");
      try {
        await sql(LESEN_ERLAUBT_LOESCHEN_GESPERRT_SQL);
        await assert.rejects(a.hintergrund.starte("webhook-zustellung"), "der Lauf endet erfolglos, statt weiter zu warten");
        await imLog(t, a, () => GANZE_LOESCHFEHLER_ZEILE.test(a.stdout.slice(vorher)));
      } finally {
        await sql("ROLLBACK");
      }
      assert.deepEqual(await ankerIn(sql), [ALTER_ANKER]);
      for (const inhalt of [ALTER_ANKER, GESPEICHERTER_KOERPER, Buffer.from(GESPEICHERTER_KOERPER).toString("hex")]) {
        assert.ok(!a.stdout.includes(inhalt), `im Log steht ${inhalt}:\n${a.stdout}`);
      }
    });

    await ctx.test("L4: scheitert ein Löschlauf an der gesperrten Tabelle, löscht der nächste nach Ende der Sperre die Zeile von 5 min, die von 4 min bleibt", { timeout: ZEITGRENZE_MS }, async () => {
      await sql(ABLAGE_LEEREN_SQL);
      await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
      await sql(ZEILE_ANLEGEN_SQL, [FRISCHER_ANKER, GRENZE_S]);
      await sql("BEGIN");
      try {
        await sql(ALLES_GESPERRT_SQL);
        await assert.rejects(a.hintergrund.starte("webhook-zustellung"), "bei gesperrter Tabelle scheitert der Lauf");
      } finally {
        await sql("ROLLBACK");
      }
      assert.deepEqual(await ankerIn(sql), [ALTER_ANKER, FRISCHER_ANKER]);

      await a.hintergrund.starte("webhook-zustellung");
      assert.deepEqual(await ankerIn(sql), [FRISCHER_ANKER]);
    });
  });
});
