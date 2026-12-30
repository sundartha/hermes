import assert from "node:assert/strict";
import { test } from "node:test";

import {
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  mitZweiHermesAufPostgres,
  neueAnrufe,
  postgresVorhanden,
} from "./hermes-mit-postgres.js";
import { verwaltungArbeitetFuer } from "../gemeinsam/test-rolle.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const HTTP_UNAVAILABLE = 503;
const MINUTE_MS = 60_000;
const STUNDE_MS = 60 * MINUTE_MS;
const ZIEL = "+4915112349901";
const ANDERES_ZIEL = "+4915112349902";
const GATE_FEHLER = "gate_error";
const ANLEGEN_FEHLER = "call_not_created";

const kunde = (kennung, letzteZiffer) =>
  Object.freeze({ id: `tenant_zsql_${kennung}`, sub: `sub-zsql-${kennung}`, e164: `+493055500020${letzteZiffer}` });

const SEED_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at)
  VALUES ($1, $2, $3, 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), $4, 'Altauftrag', $5)`;

const ROLLE_DER_ANWENDUNG_SQL = `SELECT DISTINCT usename FROM pg_stat_activity
  WHERE datname = current_database() AND usename <> current_user`;

let nummer = 0;
const vorMs = (ms) => new Date(Date.now() - ms).toISOString();

async function seedeAnruf(sql, { mandant, ziel, vorMillisekunden }) {
  nummer += 1;
  await verwaltungArbeitetFuer(sql, mandant.id);
  await sql(SEED_SQL, [
    `call_zsql_${nummer}`,
    mandant.id,
    `tok_zsql_${nummer}`,
    ziel,
    vorMs(vorMillisekunden),
  ]);
}

async function abgelehnt(res, grund) {
  assert.equal(res.status, HTTP_TOO_MANY);
  assert.equal((await res.json()).reason, grund);
}

const wahlenVon = (anbieter, { e164 }) => anbieter.starts().filter(({ body }) => body.from === e164);

async function ohneRecht(sql, recht, lauf) {
  const { rows } = await sql(ROLLE_DER_ANWENDUNG_SQL);
  const rolle = rows[0].usename;
  await sql(`REVOKE ${recht} ON call FROM ${rolle}`);
  try {
    return await lauf();
  } finally {
    await sql(`GRANT ${recht} ON call TO ${rolle}`);
  }
}

test("Stundenlimit 1 und Ziellimit 1, je Fall ein eigener Kunde", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const [frisch, alt, unbeteiligt, vieltelefonierer] = [kunde("frisch", 1), kunde("alt", 2), kunde("unbeteiligt", 3), kunde("viel", 4)];
  const optionen = { env: { MAX_CALLS_PER_HOUR: "1", PER_TARGET_CALL_CAP: "1" }, mandanten: [frisch, alt, unbeteiligt, vieltelefonierer] };
  await mitHermesAufPostgresMitMandanten(t, optionen, async ({ srv, sql, anbieter }) => {
    await t.test("ZAEHLUNG-1: ein Kunde mit Stundenlimit 1 und einem Anruf vor 10 Minuten bekommt 429 stundenlimit, und niemand wird gewaehlt", async () => {
      await seedeAnruf(sql, { mandant: frisch, ziel: ZIEL, vorMillisekunden: 10 * MINUTE_MS });
      await abgelehnt(await mandantenAbruf(srv, frisch.sub).rufeAn(ANDERES_ZIEL), "stundenlimit");
      assert.equal(wahlenVon(anbieter, frisch).length, 0);
    });

    await t.test("ZAEHLUNG-1G: ein Anruf von vor zwei Stunden zaehlt nicht zum Stundenlimit", async () => {
      await seedeAnruf(sql, { mandant: alt, ziel: ZIEL, vorMillisekunden: 2 * STUNDE_MS });
      assert.equal((await mandantenAbruf(srv, alt.sub).rufeAn(ANDERES_ZIEL)).status, HTTP_OK);
      assert.equal(wahlenVon(anbieter, alt).length, 1);
    });

    await t.test("ZAEHLUNG-3: Anrufe eines anderen Mandanten zaehlen weder zum Stunden- noch zum Ziel-Limit", async () => {
      await seedeAnruf(sql, { mandant: vieltelefonierer, ziel: ZIEL, vorMillisekunden: 10 * MINUTE_MS });
      assert.equal((await mandantenAbruf(srv, unbeteiligt.sub).rufeAn(ZIEL)).status, HTTP_OK);
      assert.equal(wahlenVon(anbieter, unbeteiligt).length, 1);
    });
  });
});

test("Stundenlimit 50 und Ziellimit 3, je Fall ein eigener Kunde", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const [unlesbar, unschreibbar, hartnaeckig] = [kunde("unlesbar", 1), kunde("unschreibbar", 2), kunde("hartnaeckig", 3)];
  const optionen = { env: { MAX_CALLS_PER_HOUR: "50", PER_TARGET_CALL_CAP: "3" }, mandanten: [unlesbar, unschreibbar, hartnaeckig] };
  await mitHermesAufPostgresMitMandanten(t, optionen, async ({ srv, sql, anbieter }) => {
    await t.test("ZAEHLUNG-4: ist die Zaehlung nicht lesbar, wird nicht gewaehlt (fail-closed, kein Lesefehler als frei)", async () => {
      const res = await ohneRecht(sql, "SELECT", () => mandantenAbruf(srv, unlesbar.sub).rufeAn(ZIEL));
      assert.equal(res.status, HTTP_UNAVAILABLE);
      assert.equal((await res.json()).error, GATE_FEHLER);
      assert.equal(wahlenVon(anbieter, unlesbar).length, 0);
    });

    await t.test("ZAEHLUNG-4A: ist der Anruf nicht in die Datenbank schreibbar, wird nicht gewaehlt und der Fehler lautet wie beim Anlegen", async () => {
      const res = await ohneRecht(sql, "INSERT", () => mandantenAbruf(srv, unschreibbar.sub).rufeAn(ZIEL));
      assert.equal(res.status, HTTP_UNAVAILABLE);
      assert.equal((await res.json()).error, ANLEGEN_FEHLER);
      assert.equal(wahlenVon(anbieter, unschreibbar).length, 0);
    });

    await t.test("ZAEHLUNG-2: drei Anrufe an dasselbe Ziel in 24 Stunden, der letzte aelter als 180 s, ergeben 429 ziel_limit, ein anderes Ziel geht durch", async () => {
      const { rufeAn } = mandantenAbruf(srv, hartnaeckig.sub);
      for (const minuten of [4, 20, 50])
        await seedeAnruf(sql, { mandant: hartnaeckig, ziel: ZIEL, vorMillisekunden: minuten * MINUTE_MS });
      await abgelehnt(await rufeAn(ZIEL), "ziel_limit");
      assert.equal(wahlenVon(anbieter, hartnaeckig).length, 0);
      assert.equal((await rufeAn(ANDERES_ZIEL)).status, HTTP_OK);
      assert.equal(wahlenVon(anbieter, hartnaeckig).length, 1);
    });
  });
});

test("ZAEHLUNG-5: ein Anruf, den Instanz A anlegt, zaehlt sofort auf Instanz B", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, { env: { MAX_CALLS_PER_HOUR: "1" } }, async ({ a, b, anbieter }) => {
    const { rufeAn } = neueAnrufe();
    assert.equal((await rufeAn(a)).status, HTTP_OK);
    await abgelehnt(await rufeAn(b), "stundenlimit");
    assert.equal(anbieter.starts().length, 1);
  });
});
