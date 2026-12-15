import { test } from "node:test";
import assert from "node:assert/strict";
import { backfillGreetingNotices } from "../../src/store/greeting-notice-migration.js";
import { INBOUND_NOTICES } from "../../src/i18n/inbound-notice.ts";
import { makePgStore } from "../../src/store/pg.js";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

test("backfillGreetingNotices: markerlose Greetings bekommen den englischen Satz voran, Rueckgabe = beide tenantIds", () => {
  const s = {
    settings: {
      de_tenant: { greeting: "Hallo, hier ist Hermes." },
      en_tenant: { greeting: "Hi, this is Hermes." },
    },
    numbers: [],
    tenants: [
      { id: "de_tenant", country: "DE" },
      { id: "en_tenant", country: "US" },
    ],
  };
  const changed = backfillGreetingNotices(s);
  assert.deepEqual(changed.sort(), ["de_tenant", "en_tenant"]);
  assert.ok(
    s.settings.de_tenant.greeting.startsWith(INBOUND_NOTICES.en),
    `ohne Sprache steht der englische Hinweis vorn: ${s.settings.de_tenant.greeting}`,
  );
  assert.ok(
    s.settings.en_tenant.greeting.startsWith(INBOUND_NOTICES.en),
    `ohne Sprache steht der englische Hinweis vorn: ${s.settings.en_tenant.greeting}`,
  );
});

test("backfillGreetingNotices: idempotent, zweiter Lauf aendert nichts", () => {
  const s = { settings: { t: { greeting: "Hallo, hier ist Hermes." } }, numbers: [], tenants: [] };
  backfillGreetingNotices(s);
  const afterFirst = s.settings.t.greeting;
  const changed = backfillGreetingNotices(s);
  assert.deepEqual(changed, []);
  assert.equal(s.settings.t.greeting, afterFirst);
});

test("backfillGreetingNotices: Greeting mit Hinweis in irgendeiner Sprache bleibt unveraendert", () => {
  const s = {
    settings: {
      de_tenant: { greeting: `${INBOUND_NOTICES.de} Hallo, hier ist Hermes.` },
      fr_tenant: { greeting: `${INBOUND_NOTICES.fr} Bonjour, ici Hermes.` },
      en_tenant: { greeting: `${INBOUND_NOTICES.en} Hi, this is Hermes.` },
    },
  };
  const vorher = structuredClone(s.settings);
  const changed = backfillGreetingNotices(s);
  assert.deepEqual(changed, []);
  assert.deepEqual(s.settings, vorher);
});

test("backfillGreetingNotices: Nicht-String-Greeting bleibt unberuehrt (kein Crash, kein Write)", () => {
  const s = { settings: { broken: { greeting: null } } };
  const changed = backfillGreetingNotices(s);
  assert.deepEqual(changed, []);
  assert.equal(s.settings.broken.greeting, null);
});

test("backfillGreetingNotices: init() auf pg schreibt den Pflichtsatz in die DB-Zeile (FORCE-RLS-Pfad)", async () => {
  const { db } = await makePgTestStore();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  await db.query(`UPDATE settings SET greeting = $1, language = 'de' WHERE tenant_id = $2`, [
    "Hallo, hier ist Hermes.",
    BOOTSTRAP_TENANT_ID,
  ]);

  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store2 = makePgStore(runner);
  await store2.init();

  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  const { rows } = await db.query(`SELECT greeting FROM settings WHERE tenant_id = $1`, [
    BOOTSTRAP_TENANT_ID,
  ]);
  assert.ok(
    rows[0].greeting.startsWith(INBOUND_NOTICES.en),
    `DB-Zeile traegt den englischen Pflichtsatz NICHT vorn (FORCE-RLS-Schreibpfad kaputt): ${rows[0].greeting}`,
  );
});
