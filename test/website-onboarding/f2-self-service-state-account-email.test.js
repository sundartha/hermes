import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { mitAbfrage } from "../gemeinsam/abfragen-zaehlen.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "account-email-web-secret-0123456789";
const SUB_A = "sub-mail-a";
const TENANT_A = "t_sub-mail-a";
const TENANT_B = "t_sub-mail-b";
const ACCOUNT_EMAIL = "kunde-mail-a@example.test";
const ANGELEGT_A = "2026-01-02T00:00:00Z";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id, created_at) VALUES ($1, $2, $3, $4)";

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function seedActiveTenant(store, accounts, { sub, tenantId, email }) {
  await legeMandantAn(store, tenantId, { status: "active", idpSubject: sub, firstName: "Kunde", ownerName: "Kunde Mail" });
  await accounts.upsertOnFirstLogin({ sub, email });
  await accounts.setStatus(tenantId, "active");
}

async function setup(t, { weitereKonten = [], laeufer = (runner) => runner, anmeldekonten = (accounts) => accounts } = {}) {
  const { store: aufbau, db, runner: datenbank } = await makePgTestStore();
  const runner = laeufer(datenbank);
  const store = makePgStore(runner);
  await store.init();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await seedActiveTenant(aufbau, accounts, { sub: SUB_A, tenantId: TENANT_A, email: ACCOUNT_EMAIL });
  await legeMandantAn(aufbau, TENANT_B);
  await db.query("UPDATE account SET created_at = $1 WHERE sub = $2", [ANGELEGT_A, SUB_A]);
  for (const { sub, email, tenantId, angelegt } of weitereKonten) await db.query(KONTO_SQL, [sub, email, tenantId, angelegt]);
  const { id: sessionId } = await sessions.create({ sub: SUB_A, tenantId: TENANT_A, ttlSeconds: 3600 });

  const anmeldung = { secret: SECRET, sessions, accounts: anmeldekonten(accounts) };
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth(anmeldung),
      webAuthPendingMw: webAuthAllowPending(anmeldung),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false }),
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  t.after(() => new Promise((r) => server.close(r)));

  return { base: `http://127.0.0.1:${server.address().port}`, cookie: cookieFor(sessionId) };
}

const getState = (s) => request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });

const FAELLE = [
  { fall: "ein Konto: dessen Adresse", weitereKonten: [], accountEmail: "kunde-mail-a@example.test" },
  {
    fall: "ein Konto, ein anderer Kunde hat ein neueres mit anderer Adresse: die eigene Adresse",
    weitereKonten: [{ sub: "sub-mail-b", email: "kunde-mail-b@example.test", tenantId: TENANT_B, angelegt: "2026-01-03T00:00:00Z" }],
    accountEmail: "kunde-mail-a@example.test",
  },
  {
    fall: "zwei Konten mit derselben Adresse in anderer Schreibweise: die des neueren",
    weitereKonten: [{ sub: "sub-mail-neu", email: "Kunde-Mail-A@Example.test", tenantId: TENANT_A, angelegt: "2026-01-03T00:00:00Z" }],
    accountEmail: "Kunde-Mail-A@Example.test",
  },
  {
    fall: "zwei gleichzeitig angelegte Konten mit derselben Adresse in anderer Schreibweise: die der kleineren Kennung",
    weitereKonten: [{ sub: "sub-mail-0", email: "Kunde-Mail-A@Example.test", tenantId: TENANT_A, angelegt: ANGELEGT_A }],
    accountEmail: "Kunde-Mail-A@Example.test",
  },
  {
    fall: "zwei Konten mit verschiedenen Adressen: keine Adresse",
    weitereKonten: [{ sub: "sub-mail-neu", email: "zweite-mail-a@example.test", tenantId: TENANT_A, angelegt: "2026-01-03T00:00:00Z" }],
    accountEmail: null,
  },
];

for (const { fall, weitereKonten, accountEmail } of FAELLE) {
  test(`Der Kontostand nennt die E-Mail des Kontos (${fall})`, async (t) => {
    const res = await getState(await setup(t, { weitereKonten }));
    assert.equal(res.status, 200, res.body);
    assert.equal(JSON.parse(res.body).accountEmail, accountEmail);
  });
}

test("Der Kontostand verrät bei zwei Konten mit verschiedenen Adressen weder Adressen noch Kennungen der Konten", async (t) => {
  const weitereKonten = [{ sub: "sub-mail-neu", email: "zweite-mail-a@example.test", tenantId: TENANT_A, angelegt: "2026-01-03T00:00:00Z" }];
  const res = await getState(await setup(t, { weitereKonten }));
  assert.equal(res.status, 200, res.body);
  const verraten = ["kunde-mail-a@example.test", "zweite-mail-a@example.test", "sub-mail-neu"].filter((angabe) => res.body.includes(angabe));
  assert.deepEqual(verraten, []);
});

test("Wird das einzige Konto direkt nach der Anmeldung gelöscht, kommt der Kontostand ohne E-Mail", async (t) => {
  const s = await setup(t, {
    anmeldekonten: (accounts) => ({
      ...accounts,
      resolve: async (sub) => {
        const konto = await accounts.resolve(sub);
        await accounts.dropAccount(sub);
        return konto;
      },
    }),
  });
  const res = await getState(s);
  assert.equal(res.status, 200, res.body);
  assert.equal(JSON.parse(res.body).accountEmail, null);
});

test("Sind die Konten des Kunden nicht lesbar, meldet der Kontostand einen Fehler statt einer fehlenden E-Mail", async (t) => {
  t.mock.method(console, "error", () => {});
  const stoerung = { an: false, getroffen: 0 };
  const kontenDesKunden = (sql, werte) => /\baccount\b/.test(sql) && werte?.includes(TENANT_A);
  const s = await setup(t, {
    laeufer: (runner) =>
      mitAbfrage(runner, async (client, sql, werte) => {
        if (stoerung.an && kontenDesKunden(sql, werte)) {
          stoerung.getroffen += 1;
          throw new Error("Datenbank gestört");
        }
        return client.query(sql, werte);
      }),
  });
  assert.equal((await getState(s)).status, 200, "Ausgangslage: ohne Störung antwortet der Kontostand");
  stoerung.an = true;
  const res = await getState(s);
  assert.ok(stoerung.getroffen > 0, "Ausgangslage: die Störung hat das Lesen der Konten getroffen");
  assert.equal(res.status, 500, res.body);
});
