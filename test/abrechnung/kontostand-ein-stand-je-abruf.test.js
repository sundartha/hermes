import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { mitSchritten } from "../../src/store/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAbfrage } from "../gemeinsam/abfragen-zaehlen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVER_FEHLER = 500;
const SUB = "sub-kontostand";
const KUNDE = `t_${SUB}`;
const GEHEIMNIS = "kontostand-web-secret-0123456789";
const NUMMER = "+4930555000471";
const PERIODENANFANG = Date.UTC(2026, 0, 1) / 1000;
const PERIODENENDE = Date.UTC(2099, 0, 31) / 1000;
const IN_DER_PERIODE = "2026-01-02T00:00:00.000Z";
const GEBUCHTE_MINUTEN = 10;

const STARTER = Object.freeze({
  subscriptionId: "sub_kontostand",
  planSlug: "starter",
  currentPeriodStart: PERIODENANFANG,
  currentPeriodEnd: PERIODENENDE,
  cancelAtPeriodEnd: false,
  zustand: "aktiv",
  endetAm: null,
});
const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_kontostand', $1, $2, 'telnyx', 'active', 'DE')";
const MINUTEN_SQL =
  "INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at) VALUES ('ue_kontostand', $1, NULL, $2, $3, 0, $4)";
const LAUFENDER_ANRUF_MIT_ALLEM_SQL = [
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at)
     VALUES ('anruf_kontostand', $1, 'strom_kontostand', 'outbound', 'active', '${IN_DER_PERIODE}', '${IN_DER_PERIODE}')`,
  `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ('anruf_kontostand', $1, 'agent', 'Guten Tag', '${IN_DER_PERIODE}')`,
  `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
     VALUES ('aufgabe_kontostand', $1, 'anruf_kontostand', 'Rückruf', 'todo', false, '${IN_DER_PERIODE}')`,
  `INSERT INTO notification (id, tenant_id, title, body, call_id, at)
     VALUES ('meldung_kontostand', $1, 'Anruf läuft', 'Inhalt', 'anruf_kontostand', '${IN_DER_PERIODE}')`,
];
const TARIF_WECHSELN_SQL =
  "UPDATE tenant SET stripe_plan_slug = CASE stripe_plan_slug WHEN 'starter' THEN 'business' ELSE 'starter' END WHERE id = $1";

async function kontostand(t, { sql = [], speicherLaeufer = (runner) => runner } = {}) {
  const { store: aufbau, db, runner } = await makePgTestStore();
  const store = makePgStore(speicherLaeufer(runner));
  await store.init();
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: GEHEIMNIS,
    sub: SUB,
    tenantId: KUNDE,
    email: "kontostand@kunde.invalid",
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: true, minutenJeTarif: KONTINGENT_JE_TARIF }),
    billing: {},
    provision: async () => {},
  });
  t.after(app.close);
  await aufbau.setTenantStripe(KUNDE, { customerId: "cus_kontostand", paymentMethodId: "pm_kontostand" });
  await aufbau.setTenantSubscription(KUNDE, STARTER);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  await db.query(NUMMER_SQL, [KUNDE, NUMMER]);
  await db.query(MINUTEN_SQL, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, GEBUCHTE_MINUTEN, IN_DER_PERIODE]);
  for (const anweisung of sql) await db.query(anweisung, [KUNDE]);
  return {
    db,
    abrufen: async () => {
      const antwort = await abrufMitFrist(`${app.base}/api/self-service/state?sprache=de`, { headers: { cookie: app.cookie } });
      const text = await antwort.text();
      return { status: antwort.status, text, body: antwort.status === HTTP_SERVER_FEHLER ? null : JSON.parse(text) };
    },
  };
}

test("Der Kontostand nennt Abo, Minuten, Karte und Nummer des Kunden und den laufenden Anruf mit Verlauf, Aufgabe und Meldung", async (t) => {
  const { status, body, text } = await (await kontostand(t, { sql: LAUFENDER_ANRUF_MIT_ALLEM_SQL })).abrufen();

  assert.equal(status, HTTP_OK, text);
  const { number, numberStatus, numberCountry } = body.agent;
  assert.deepEqual(
    { subscription: body.subscription, quota: body.quota, hasCard: body.hasCard, agent: { number, numberStatus, numberCountry } },
    {
      subscription: { planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand: "aktiv", talkTimeRatio: null },
      quota: { includedMinutes: 30, usedMinutes: 10, remainingMinutes: 20, exhausted: false },
      hasCard: true,
      agent: { number: NUMMER, numberStatus: "active", numberCountry: "DE" },
    },
  );
  assert.deepEqual(
    { verlauf: body.calls.map((anruf) => anruf.transcript.length), aufgaben: body.actionItems.length, meldungen: body.notifications.length },
    { verlauf: [1], aufgaben: 1, meldungen: 1 },
  );
});

test("Ein gesperrter Kunde bekommt keinen Kontostand", async (t) => {
  const konto = await kontostand(t, { sql: ["UPDATE tenant SET status = 'suspended' WHERE id = $1"] });
  const { status, body } = await konto.abrufen();
  assert.equal(status, HTTP_FORBIDDEN);
  assert.deepEqual(body, { error: "forbidden" });
});

test("Wechselt der Tarif während des Abrufs, nennen Abo, Kontingent und Statuszeile trotzdem denselben Tarif", async (t) => {
  const wechsel = { an: false, anzahl: 0 };
  const konto = await kontostand(t, {
    speicherLaeufer: (runner) =>
      mitAbfrage(runner, async (client, sql, werte) => {
        const ergebnis = await client.query(sql, werte);
        if (wechsel.an && ergebnis.rows?.some((zeile) => "stripe_plan_slug" in zeile)) {
          wechsel.anzahl += 1;
          await client.query(TARIF_WECHSELN_SQL, [KUNDE]);
        }
        return ergebnis;
      }),
  });
  wechsel.an = true;
  const { status, body, text } = await konto.abrufen();

  assert.equal(status, HTTP_OK, text);
  assert.ok(wechsel.anzahl > 0, "Ausgangslage: der Tarif hat während des Abrufs gewechselt");
  const erwartet = {
    starter: { enthalten: 30, prozentLautStatuszeile: 67 },
    business: { enthalten: 120, prozentLautStatuszeile: 92 },
  }[body.subscription.planSlug];
  assert.deepEqual(
    { enthalten: body.quota.includedMinutes, prozentLautStatuszeile: Number(/(\d+) % der Gesprächszeit übrig/.exec(body.statusLine)?.[1]) },
    erwartet,
    `Tarif laut Abo: ${body.subscription.planSlug}, Statuszeile: ${body.statusLine}`,
  );
});

test("Ein Abruf des Kontostands belegt für den Speicher genau eine Datenbankverbindung", async (t) => {
  let verbindungen = 0;
  const konto = await kontostand(t, {
    speicherLaeufer: (runner) =>
      mitSchritten({
        withClient: (arbeit) => {
          verbindungen += 1;
          return runner.withClient(arbeit);
        },
      }),
  });
  verbindungen = 0;
  const { status, text } = await konto.abrufen();
  assert.equal(status, HTTP_OK, text);
  assert.equal(verbindungen, 1, "Zahl der Verbindungen, die der Speicher geholt hat");
});

test("Ist die Nummer nicht lesbar oder die Transaktion nicht abzuschließen, meldet der Kontostand einen Fehler statt eines erfundenen Stands", async (t) => {
  t.mock.method(console, "error", () => {});
  const abschluss = { gestoert: false };
  const konto = await kontostand(t, {
    speicherLaeufer: (runner) =>
      mitAbfrage(runner, async (client, sql, werte) => {
        if (abschluss.gestoert && sql === "COMMIT") throw new Error("Datenbank gestört");
        return client.query(sql, werte);
      }),
  });
  assert.equal((await konto.abrufen()).status, HTTP_OK, "Ausgangslage: ohne Störung antwortet der Kontostand");

  await konto.db.exec("ALTER TABLE number RENAME TO number_weg");
  const ohneNummer = await konto.abrufen();
  await konto.db.exec("ALTER TABLE number_weg RENAME TO number");
  assert.equal(ohneNummer.status, HTTP_SERVER_FEHLER, `Nummer nicht lesbar: ${ohneNummer.text}`);

  abschluss.gestoert = true;
  const ohneAbschluss = await konto.abrufen();
  assert.equal(ohneAbschluss.status, HTTP_SERVER_FEHLER, `Transaktion nicht abzuschließen: ${ohneAbschluss.text}`);
});
