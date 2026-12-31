import { after, test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { legeMandantAn, makePgStore, makePgTestStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "account-email-web-secret-0123456789";
const ANGELEGT = "2026-01-02T00:00:00Z";
const SPAETER = "2026-01-03T00:00:00Z";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id, created_at) VALUES ($1, $2, $3, $4)";

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function starteDienst({ store, runner, db }, { anmeldekonten = (accounts) => accounts } = {}) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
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
  const server = await new Promise((fertig) => {
    const lauscht = app.listen(0, "127.0.0.1", () => fertig(lauscht));
  });

  async function kundeMitKonten(sub, email, weitereKonten = []) {
    const tenantId = `t_${sub}`;
    await legeMandantAn(db, tenantId, { status: "active", idpSubject: sub, firstName: "Kunde", ownerName: "Kunde Mail" });
    await accounts.upsertOnFirstLogin({ sub, email });
    await accounts.setStatus(tenantId, "active");
    await db.query("UPDATE account SET created_at = $1 WHERE sub = $2", [ANGELEGT, sub]);
    for (const konto of weitereKonten) await db.query(KONTO_SQL, [konto.sub, konto.email, tenantId, konto.angelegt]);
    const { id: sessionId } = await sessions.create({ sub, tenantId, ttlSeconds: 3600 });
    return () => request("GET", `http://127.0.0.1:${server.address().port}/api/self-service/state`, { cookie: cookieFor(sessionId) });
  }

  return { kundeMitKonten, close: () => new Promise((zu) => server.close(zu)) };
}

const dienst = await starteDienst(await makePgTestStore());

after(dienst.close);

const FAELLE = [
  { fall: "ein Konto: dessen Adresse", kunde: "eins", email: "kunde-eins@example.test", accountEmail: "kunde-eins@example.test" },
  {
    fall: "zwei Konten mit derselben Adresse in anderer Schreibweise: die des neueren",
    kunde: "neuer",
    email: "kunde-neuer@example.test",
    weitereKonten: [{ sub: "neuer-zweit", email: "Kunde-Neuer@Example.test", angelegt: SPAETER }],
    accountEmail: "Kunde-Neuer@Example.test",
  },
  {
    fall: "zwei gleichzeitig angelegte Konten mit derselben Adresse in anderer Schreibweise: die der kleineren Kennung",
    kunde: "gleichzeitig",
    email: "kunde-gleichzeitig@example.test",
    weitereKonten: [{ sub: "gleichzeiti0", email: "Kunde-Gleichzeitig@Example.test", angelegt: ANGELEGT }],
    accountEmail: "Kunde-Gleichzeitig@Example.test",
  },
  {
    fall: "zwei Konten mit verschiedenen Adressen: keine Adresse",
    kunde: "verschieden",
    email: "kunde-verschieden@example.test",
    weitereKonten: [{ sub: "verschieden-zweit", email: "zweite-mail@example.test", angelegt: SPAETER }],
    accountEmail: null,
  },
];

for (const { fall, kunde, email, weitereKonten, accountEmail } of FAELLE) {
  test(`Der Kontostand nennt die E-Mail des Kontos (${fall})`, async () => {
    const getState = await dienst.kundeMitKonten(kunde, email, weitereKonten);
    const res = await getState();
    assert.equal(res.status, 200, res.body);
    assert.equal(JSON.parse(res.body).accountEmail, accountEmail);
  });
}

test("Hat ein anderer Kunde ein neueres Konto mit anderer Adresse, nennt der Kontostand trotzdem die eigene E-Mail", async () => {
  const getState = await dienst.kundeMitKonten("eigene", "kunde-eigene@example.test");
  await dienst.kundeMitKonten("fremde", "kunde-fremde@example.test", [{ sub: "fremde-zweit", email: "kunde-fremde@example.test", angelegt: SPAETER }]);
  assert.equal(JSON.parse((await getState()).body).accountEmail, "kunde-eigene@example.test");
});

test("Der Kontostand verrät bei zwei Konten mit verschiedenen Adressen weder Adressen noch Kennungen der Konten", async () => {
  const getState = await dienst.kundeMitKonten("still", "erste-still@example.test", [{ sub: "still-zweit", email: "zweite-still@example.test", angelegt: SPAETER }]);
  const res = await getState();
  assert.equal(res.status, 200, res.body);
  const verraten = ["erste-still@example.test", "zweite-still@example.test", "still-zweit"].filter((angabe) => res.body.includes(angabe));
  assert.deepEqual(verraten, []);
});

test("Wird das einzige Konto direkt nach der Anmeldung gelöscht, kommt der Kontostand ohne E-Mail", async (t) => {
  const anmeldekonten = (accounts) => ({
    ...accounts,
    resolve: async (sub) => {
      const konto = await accounts.resolve(sub);
      await accounts.dropAccount(sub);
      return konto;
    },
  });
  const mitLoeschung = await starteDienst(await makePgTestStore(), { anmeldekonten });
  t.after(mitLoeschung.close);
  const getState = await mitLoeschung.kundeMitKonten("geloescht", "kunde-geloescht@example.test");
  const res = await getState();
  assert.equal(res.status, 200, res.body);
  assert.equal(JSON.parse(res.body).accountEmail, null);
});

test("Sind die Konten des Kunden nicht lesbar, meldet der Kontostand einen Fehler statt einer fehlenden E-Mail", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit(db) };
  const store = makePgStore(runner);
  await store.init();
  const stoerungen = [];
  let vorDemLesen = async () => {};
  const anmeldekonten = (accounts) => ({
    ...accounts,
    resolve: async (sub) => {
      const konto = await accounts.resolve(sub);
      await vorDemLesen();
      return konto;
    },
  });
  const mitStoerung = await starteDienst({ store, runner, db }, { anmeldekonten });
  t.after(mitStoerung.close);
  const getState = await mitStoerung.kundeMitKonten("gestoert", "kunde-gestoert@example.test");
  assert.equal((await getState()).status, 200, "Ausgangslage: ohne Störung antwortet der Kontostand");
  vorDemLesen = async () => stoerungen.push(await stoereDatenbank(t, db.query, { tabelle: "account", bei: "lesen" }));

  const res = await getState();
  for (const stoerung of stoerungen) await stoerung.beheben();

  assert.equal(res.status, 500, res.body);
});
