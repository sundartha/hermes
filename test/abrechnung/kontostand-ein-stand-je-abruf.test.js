import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { mitSchritten } from "../../src/store/eingang.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abfragenWaehrend, mitAbfrage, zaehlend } from "../gemeinsam/abfragen-zaehlen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { KONTINGENT_JE_TARIF, kontingentAus } from "../helpers/freie-minuten.js";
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
const HOECHSTENS_ANWEISUNGEN = 13;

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

async function kontostand(t, { abo = STARTER, nummer = true, sql = [], minutenJeTarif = KONTINGENT_JE_TARIF, speicherLaeufer = (runner) => runner } = {}) {
  const { store: aufbau, db, runner } = await makePgTestStore();
  const messend = zaehlend(runner);
  const store = makePgStore(speicherLaeufer(messend.runner));
  await store.init();
  const app = await starteSelfServiceApp({
    store,
    runner: messend.runner,
    secret: GEHEIMNIS,
    sub: SUB,
    tenantId: KUNDE,
    email: "kontostand@kunde.invalid",
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: true, minutenJeTarif }),
    billing: {},
    provision: async () => {},
  });
  t.after(app.close);
  await aufbau.setTenantStripe(KUNDE, { customerId: "cus_kontostand", paymentMethodId: "pm_kontostand" });
  if (abo) await aufbau.setTenantSubscription(KUNDE, abo);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  if (nummer) await db.query(NUMMER_SQL, [KUNDE, NUMMER]);
  await db.query(MINUTEN_SQL, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, GEBUCHTE_MINUTEN, IN_DER_PERIODE]);
  for (const anweisung of sql) await db.query(anweisung, [KUNDE]);
  return {
    zaehler: messend.zaehler,
    abrufen: async () => {
      const antwort = await abrufMitFrist(`${app.base}/api/self-service/state?sprache=de`, { headers: { cookie: app.cookie } });
      const text = await antwort.text();
      return { status: antwort.status, text, body: antwort.status === HTTP_SERVER_FEHLER ? null : JSON.parse(text) };
    },
  };
}

const ABO_AKTIV = { planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand: "aktiv" };
const KONTINGENT = { includedMinutes: 30, usedMinutes: GEBUCHTE_MINUTEN, remainingMinutes: 20, exhausted: false };
const MIT_NUMMER = { number: NUMMER, numberStatus: "active", numberCountry: "DE" };
const OHNE_NUMMER = { number: "", numberStatus: "none", numberCountry: null };

const FAELLE = [
  { fall: "aktives Abo mit Nummer", welt: {}, subscription: ABO_AKTIV, quota: KONTINGENT, agent: MIT_NUMMER },
  {
    fall: "kein Abo",
    welt: { abo: null },
    subscription: { planSlug: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, zustand: null },
    quota: null,
    agent: MIT_NUMMER,
  },
  {
    fall: "Zustand ohne Abo",
    welt: { abo: { zustand: "ohne_abo" } },
    subscription: { planSlug: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, zustand: "ohne_abo" },
    quota: null,
    agent: MIT_NUMMER,
  },
  {
    fall: "der Betreiber hat Starter auf 45 Minuten eingestellt",
    welt: { minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "45", MINUTEN_PRO: "120" }) },
    subscription: ABO_AKTIV,
    quota: { includedMinutes: 45, usedMinutes: 10, remainingMinutes: 35, exhausted: false },
    agent: MIT_NUMMER,
  },
  { fall: "keine Nummer", welt: { nummer: false }, subscription: ABO_AKTIV, quota: KONTINGENT, agent: OHNE_NUMMER },
  {
    fall: "keine Nummer, alter Vermerk global_cap in der Datenbank",
    welt: { nummer: false, sql: ["UPDATE tenant SET number_provision_skip_reason = 'global_cap' WHERE id = $1"] },
    subscription: ABO_AKTIV,
    quota: KONTINGENT,
    agent: OHNE_NUMMER,
  },
  {
    fall: "Nummernkauf gescheitert",
    welt: { sql: ["UPDATE number SET status = 'failed', e164 = NULL WHERE tenant_id = $1"] },
    subscription: ABO_AKTIV,
    quota: KONTINGENT,
    agent: { number: "", numberStatus: "failed", numberCountry: null },
  },
  {
    fall: "Abo beendet",
    welt: { abo: { ...STARTER, zustand: "beendet" } },
    subscription: { ...ABO_AKTIV, zustand: "beendet" },
    quota: KONTINGENT,
    agent: MIT_NUMMER,
  },
  {
    fall: "Zahlung offen",
    welt: { abo: { ...STARTER, zustand: "zahlung_offen" } },
    subscription: { ...ABO_AKTIV, zustand: "zahlung_offen" },
    quota: KONTINGENT,
    agent: MIT_NUMMER,
  },
  {
    fall: "Sperrzeitpunkt gesetzt, Konto noch aktiv",
    welt: { sql: ["UPDATE tenant SET suspended_at = '2026-01-03T00:00:00.000Z' WHERE id = $1"] },
    subscription: ABO_AKTIV,
    quota: KONTINGENT,
    agent: MIT_NUMMER,
  },
];

for (const { fall, welt, subscription, quota, agent } of FAELLE) {
  test(`Der Kontostand nennt Abo, Minuten, Karte und Nummer des Kunden (${fall})`, async (t) => {
    const { status, body, text } = await (await kontostand(t, welt)).abrufen();
    assert.equal(status, HTTP_OK, text);
    const { number, numberStatus, numberCountry } = body.agent;
    assert.deepEqual(
      { subscription: body.subscription, quota: body.quota, hasCard: body.hasCard, agent: { number, numberStatus, numberCountry } },
      { subscription, quota, hasCard: true, agent },
    );
  });
}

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

test(`Ein Abruf des Kontostands stellt mit laufendem Abo und laufendem Anruf samt Verlauf, Aufgabe und Meldung höchstens ${HOECHSTENS_ANWEISUNGEN} Anweisungen an die Datenbank`, async (t) => {
  const konto = await kontostand(t, { sql: LAUFENDER_ANRUF_MIT_ALLEM_SQL });
  const { abfragen, ergebnis } = await abfragenWaehrend(konto.zaehler, konto.abrufen);
  assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
  const { calls, actionItems, notifications } = ergebnis.body;
  assert.deepEqual(
    { verlauf: calls.map((anruf) => anruf.transcript.length), aufgaben: actionItems.length, meldungen: notifications.length },
    { verlauf: [1], aufgaben: 1, meldungen: 1 },
    "Ausgangslage: der Kontostand zeigt den laufenden Anruf mit Verlauf, Aufgabe und Meldung",
  );
  assert.ok(abfragen > 0, "der Abruf muss die Datenbank gefragt haben");
  assert.ok(abfragen <= HOECHSTENS_ANWEISUNGEN, `${abfragen} Anweisungen, erlaubt sind ${HOECHSTENS_ANWEISUNGEN}`);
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

for (const [lage, anweisung] of [
  ["die Kundenzeile nicht lesbar", /\bFROM tenant\b/],
  ["die Nummer nicht lesbar", /\bFROM number\b/],
  ["die Transaktion nicht abzuschließen", /^COMMIT$/],
]) {
  test(`Ist ${lage}, meldet der Kontostand einen Fehler statt eines erfundenen Stands`, async (t) => {
    t.mock.method(console, "error", () => {});
    const stoerung = { an: false, getroffen: 0 };
    const konto = await kontostand(t, {
      speicherLaeufer: (runner) =>
        mitAbfrage(runner, async (client, sql, werte) => {
          if (stoerung.an && anweisung.test(sql)) {
            stoerung.getroffen += 1;
            throw new Error("Datenbank gestört");
          }
          return client.query(sql, werte);
        }),
    });
    assert.equal((await konto.abrufen()).status, HTTP_OK, "Ausgangslage: ohne Störung antwortet der Kontostand");
    stoerung.an = true;
    const { status, text } = await konto.abrufen();
    assert.ok(stoerung.getroffen > 0, "Ausgangslage: die Störung hat eine Anweisung getroffen");
    assert.equal(status, HTTP_SERVER_FEHLER, text);
  });
}
