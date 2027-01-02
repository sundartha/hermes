import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

process.env.STRIPE_SECRET_KEY = "sk_test_x";

const { wireWebLogin } = await import("../../src/wiring/web-login.ts");
const { SESSION_COOKIE_NAME } = await import("../../src/kundenkonto/eingang.ts");
const { offeneArbeitAbwarten, zeitplanImProzess } = await import("../../src/utils/eingang.ts");
const { bisDatenbankRuhig, makePgStoreMitSperre, makePgTestStore, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const ZEITGRENZE_MS = 120_000;
const STUNDE_MS = 60 * 60 * 1000;
const SECHS_STUNDEN_MS = 6 * STUNDE_MS;
const WORKOS = "https://api.workos.test";
const CHEF = "chef@example.test";

const attrappe = { workosUser: null, ereignisAbrufe: 0, aboAbrufe: [] };
const echtesFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(`${WORKOS}/user_management/authenticate`)) {
    const payload = Buffer.from(JSON.stringify({ sid: "sess_workos_1" })).toString("base64url");
    return Response.json({ user: attrappe.workosUser, access_token: `h.${payload}.s` });
  }
  if (/\/v1\/events\?/.test(u)) {
    attrappe.ereignisAbrufe += 1;
    return Response.json({ object: "list", data: [], has_more: false });
  }
  if (/\/subscriptions\?customer=/.test(u)) {
    attrappe.aboAbrufe.push(u);
    return Response.json({ object: "list", data: [], has_more: false });
  }
  return echtesFetch(url, opts);
};

const basis = webLoginBasisKonfiguration(WORKOS);
const mitDevLogin = { ...basis, auth: { ...basis.auth, devLoginEnabled: true } };
const mitSelbstbedienung = {
  ...basis,
  auth: { ...basis.auth, devLoginEnabled: true, adminEmails: [CHEF], loginRateLimitPerMin: 1000 },
  tenancy: { selfServiceEnabled: true, multiTenant: true },
};
const mitZahlung = { ...basis, billing: { paymentEnabled: true, stripeWebhookSecret: "whsec_x" } };

const ohneZeitplan = { plane: async () => {} };

async function ohneAusgabe(arbeit) {
  const { log, error, warn } = console;
  Object.assign(console, { log() {}, error() {}, warn() {} });
  try {
    return await arbeit();
  } finally {
    Object.assign(console, { log, error, warn });
  }
}

async function starte({ store, runner }, { config = basis, zeitplan = ohneZeitplan } = {}) {
  const app = express();
  app.use(express.json());
  await ohneAusgabe(async () => {
    const { zeitplaeneAnmelden } = await wireWebLogin({
      app,
      config,
      store,
      audit: () => {},
      provision: async () => ({}),
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
      sendeAlarm: () => {},
      zeitplan,
    });
    await zeitplaeneAnmelden();
    await offeneArbeitAbwarten();
  });
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((bereit) => srv.once("listening", bereit));
  srv.unref();
  const sql = (text, werte) => runner.withClient((c) => c.query(text, werte));
  return { sql, url: `http://127.0.0.1:${srv.address().port}` };
}

const dienst = {};
dienst.speicher = await makePgTestStore();
Object.assign(dienst, await starte(dienst.speicher, { config: mitSelbstbedienung }));

const tenantIdForSubject = (sub) => `t_${sub}`;

function cookiePairs(res) {
  const paare = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  return paare.filter((c) => !/=$/.test(c));
}

const sitzungAus = (res) => cookiePairs(res).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));

const weiterleitungsWert = (antwort, name) => {
  const ziel = new URL(antwort.headers.get("location"));
  return ziel.searchParams.get(name);
};

async function oidcLogin(url, { id, ...angaben }) {
  attrappe.workosUser = { id, email: `${id}@example.test`, email_verified: true, ...angaben };
  const start = await abrufMitFrist(`${url}/auth/login`, { redirect: "manual" });
  const state = weiterleitungsWert(start, "state");
  const cookie = cookiePairs(start).join("; ");
  const antwort = await abrufMitFrist(`${url}/auth/callback?code=c1&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie } });
  return { status: antwort.status, session: sitzungAus(antwort) };
}

async function devLogin(url, angaben) {
  const antwort = await abrufMitFrist(`${url}/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: `${angaben.sub}@example.test`, ...angaben }),
    redirect: "manual",
  });
  return { status: antwort.status, session: sitzungAus(antwort) };
}

const freischalten = ({ sql }, sub) => sql("UPDATE tenant SET status = 'active' WHERE id = $1", [tenantIdForSubject(sub)]);

const portalStatus = ({ url }, session) => abrufMitFrist(`${url}/api/portal/state`, { headers: { cookie: session } });

async function nameInDerKundenzeile({ sql }, sub) {
  const { rows } = await sql("SELECT owner_name, first_name FROM tenant WHERE id = $1", [tenantIdForSubject(sub)]);
  return rows[0];
}

test("OIDC-Login: Weiterleitung nennt die Callback-Adresse der oeffentlichen URL", async () => {
  const start = await abrufMitFrist(`${dienst.url}/auth/login`, { redirect: "manual" });
  assert.equal(start.status, 302);
  assert.equal(weiterleitungsWert(start, "redirect_uri"), "http://localhost/auth/callback");
});

test("OIDC-Login: Lässt sich der Name nicht speichern, ist der Kunde trotzdem angemeldet, nur ohne Namen", async (t) => {
  t.mock.method(console, "error", () => {});
  await stoereDatenbank(t, dienst.sql, { tabelle: "tenant", bei: "UPDATE", wenn: "NEW.owner_name = 'Fritz Fehler'" });

  const { status, session } = await oidcLogin(dienst.url, { id: "user_fehler", first_name: "Fritz", last_name: "Fehler" });

  assert.equal(status, 302);
  assert.ok(session, "das Sitzungs-Cookie ist gesetzt");
  assert.deepEqual(await nameInDerKundenzeile(dienst, "user_fehler"), { owner_name: null, first_name: null });
});

test("Dev-Login: ein mitgeschickter Name landet nicht in der Kundenzeile, angemeldet ist der Nutzer trotzdem", async () => {
  const { status, session } = await devLogin(dienst.url, { sub: "dev-1", firstName: "Xaver", lastName: "Falsch" });
  assert.equal(status, 302);
  assert.deepEqual(await nameInDerKundenzeile(dienst, "dev-1"), { owner_name: null, first_name: null });
  await freischalten(dienst, "dev-1");
  assert.equal((await portalStatus(dienst, session)).status, 200, "das Sitzungs-Cookie gilt");
});

test("Logout: Abmelde-Adresse fuehrt zur Login-Seite der oeffentlichen URL zurueck", async () => {
  const { session } = await oidcLogin(dienst.url, { id: "user_logout" });
  const logout = await abrufMitFrist(`${dienst.url}/auth/logout`, { method: "POST", headers: { cookie: session } });
  assert.equal(logout.status, 200);
  const ziel = new URL((await logout.json()).logoutUrl);
  assert.equal(ziel.searchParams.get("session_id"), "sess_workos_1");
  assert.equal(ziel.searchParams.get("return_to"), "http://localhost/auth/login");
});

test("Logout nach einer Anmeldung über WorkOS: das alte Sitzungs-Cookie öffnet den Kundenbereich nicht mehr", async () => {
  const { session } = await oidcLogin(dienst.url, { id: "user_abgemeldet" });
  await freischalten(dienst, "user_abgemeldet");
  assert.equal((await portalStatus(dienst, session)).status, 200, "vor dem Logout gilt das Cookie");

  const logout = await abrufMitFrist(`${dienst.url}/auth/logout`, { method: "POST", headers: { cookie: session } });

  assert.equal(logout.status, 200);
  assert.equal((await portalStatus(dienst, session)).status, 401, "nach dem Logout gilt das Cookie nicht mehr");
});

test("Meldet sich ein Kunde an einem Gerät ab, bleibt er an seinem zweiten Gerät angemeldet", async () => {
  const { session: laptop } = await devLogin(dienst.url, { sub: "zwei-geraete" });
  const { session: handy } = await devLogin(dienst.url, { sub: "zwei-geraete" });
  await freischalten(dienst, "zwei-geraete");

  await abrufMitFrist(`${dienst.url}/auth/logout`, { method: "POST", headers: { cookie: laptop } });

  assert.equal((await portalStatus(dienst, laptop)).status, 401, "am Laptop ist er abgemeldet");
  assert.equal((await portalStatus(dienst, handy)).status, 200, "401 heißt, das Abmelden am Laptop hat auch die Sitzung am Handy beendet");
});

test("Ratenbegrenzung gilt unter /auth, nicht auf anderen Routen", async () => {
  const { url } = await starte(await makePgTestStore(), { config: { ...basis, auth: { ...basis.auth, loginRateLimitPerMin: 2 } } });
  const statusVon = async (pfad, anzahl) => {
    const status = [];
    for (let i = 0; i < anzahl; i++) status.push((await abrufMitFrist(`${url}${pfad}`, { redirect: "manual" })).status);
    return status;
  };
  assert.deepEqual(await statusVon("/auth/login", 4), [302, 302, 429, 429]);
  assert.deepEqual(await statusVon("/api/portal/state", 3), [401, 401, 401]);
});

async function anrufSpeichern({ sql }, { id, tenantId, summary }) {
  await sql(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, summary)
     VALUES ($1, $2, 'tok', 'inbound', 'completed', '2026-12-01T10:00:00.000Z', $3)`,
    [id, tenantId, summary],
  );
}

test("Portal-Status: liefert Tenant und Anrufliste des eingeloggten Tenants, ohne Anrufe anderer Tenants", async () => {
  const { session } = await devLogin(dienst.url, { sub: "portal" });
  await freischalten(dienst, "portal");
  await dienst.sql("INSERT INTO tenant (id, status) VALUES ('t_fremd', 'active')");
  await anrufSpeichern(dienst, { id: "call_eigen", tenantId: "t_portal", summary: "Termin bestätigt" });
  await anrufSpeichern(dienst, { id: "call_fremd", tenantId: "t_fremd", summary: "Geht niemanden an" });

  const antwort = await portalStatus(dienst, session);

  assert.equal(antwort.status, 200);
  assert.deepEqual(await antwort.json(), {
    tenantId: "t_portal",
    calls: [{ id: "call_eigen", direction: "inbound", status: "completed", started_at: "2026-12-01T10:00:00.000Z", summary: "Termin bestätigt" }],
  });
});

test("Portal-Status: Ein Anruf ohne Zusammenfassung steht vollständig in der Anrufliste, mit summary null", async () => {
  const { session } = await devLogin(dienst.url, { sub: "ohne-zusammenfassung" });
  await freischalten(dienst, "ohne-zusammenfassung");
  await anrufSpeichern(dienst, { id: "call_ohne_zusammenfassung", tenantId: "t_ohne-zusammenfassung", summary: null });

  const antwort = await portalStatus(dienst, session);

  assert.equal(antwort.status, 200);
  assert.deepEqual(await antwort.json(), {
    tenantId: "t_ohne-zusammenfassung",
    calls: [{ id: "call_ohne_zusammenfassung", direction: "inbound", status: "completed", started_at: "2026-12-01T10:00:00.000Z", summary: null }],
  });
});

test("Portal-Status: Sind die Anrufe nicht lesbar, bekommt der Kunde 500 mit der Kennung internal_error", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = { withClient: (fn) => fn(db) };
  const store = makePgStoreMitSperre(runner);
  await store.init();
  const portal = await starte({ store, runner }, { config: mitDevLogin });
  const { session } = await devLogin(portal.url, { sub: "lesefehler" });
  await freischalten(portal, "lesefehler");
  const { beheben } = await stoereDatenbank(t, portal.sql, { tabelle: "call", bei: "lesen" });

  const antwort = await portalStatus(portal, session);
  await beheben();

  assert.equal(antwort.status, 500);
  assert.deepEqual(await antwort.json(), { error: "internal_error" });
});

test("Selbstbedienung: Abrechnungsstatus ist fuer noch nicht aktivierte Tenants erreichbar", async () => {
  const { session } = await devLogin(dienst.url, { sub: "noch-nicht-aktiv" });
  const status = await abrufMitFrist(`${dienst.url}/api/self-service/billing/status`, { headers: { cookie: session } });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, "suspended");
  assert.equal((await portalStatus(dienst, session)).status, 403);
});

test("Selbstbedienung: Eingeschaltet verlangt /api/self-service/state eine Anmeldung (401), ausgeschaltet gibt es die Seite nicht (404)", async () => {
  const ohneSelbstbedienung = await starte(dienst.speicher, { config: basis });
  assert.equal((await abrufMitFrist(`${dienst.url}/api/self-service/state`)).status, 401);
  assert.equal((await abrufMitFrist(`${ohneSelbstbedienung.url}/api/self-service/state`)).status, 404);
});

test("Neuer Tenant erhaelt das Land aus provisioningCountry", async () => {
  const frankreich = await starte(dienst.speicher, { config: { ...mitSelbstbedienung, provisioning: { provisioningCountry: "FR" } } });
  await devLogin(frankreich.url, { sub: "aus-frankreich" });
  const { rows } = await dienst.sql("SELECT country, timezone FROM tenant WHERE id = 't_aus-frankreich'");
  assert.deepEqual(rows, [{ country: "FR", timezone: "Europe/Paris" }]);
});

test("Sperrt der Betreiber einen Kunden, ist der Kunde gesperrt, und das Prüfprotokoll nennt, wer es war", async () => {
  const { session } = await devLogin(dienst.url, { sub: "chef", email: CHEF });
  await freischalten(dienst, "chef");
  await devLogin(dienst.url, { sub: "zu-sperren" });
  await freischalten(dienst, "zu-sperren");

  const antwort = await abrufMitFrist(`${dienst.url}/api/admin/tenants/t_zu-sperren/suspend`, { method: "POST", headers: { cookie: session } });

  assert.equal(antwort.status, 200, await antwort.text());
  assert.deepEqual((await dienst.sql("SELECT status FROM tenant WHERE id = 't_zu-sperren'")).rows, [{ status: "suspended" }]);
  const { rows } = await dienst.sql("SELECT actor_sub, action FROM audit_log WHERE tenant_id = 't_zu-sperren' AND action = 'tenant_suspend'");
  assert.deepEqual(rows, [{ actor_sub: "chef", action: "tenant_suspend" }]);
});

test("Schaltet der Betreiber einen Kunden frei, ist der Kunde aktiv, und das Prüfprotokoll nennt, wer es war", async () => {
  const { session } = await devLogin(dienst.url, { sub: "chef-schaltet-frei", email: CHEF });
  await freischalten(dienst, "chef-schaltet-frei");
  await devLogin(dienst.url, { sub: "freizuschalten" });

  const antwort = await abrufMitFrist(`${dienst.url}/api/admin/tenants/t_freizuschalten/approve`, { method: "POST", headers: { cookie: session } });

  assert.equal(antwort.status, 200, await antwort.text());
  assert.deepEqual((await dienst.sql("SELECT status FROM tenant WHERE id = 't_freizuschalten'")).rows, [{ status: "active" }]);
  const { rows } = await dienst.sql("SELECT actor_sub, action FROM audit_log WHERE tenant_id = 't_freizuschalten' AND action = 'tenant_approve'");
  assert.deepEqual(rows, [{ actor_sub: "chef-schaltet-frei", action: "tenant_approve" }]);
});

test("Sperrt der Betreiber einen Kunden, bleibt ein anderer Kunde angemeldet", async () => {
  const { session: betreiber } = await devLogin(dienst.url, { sub: "chef-sperrt", email: CHEF });
  await freischalten(dienst, "chef-sperrt");
  const { session: gesperrter } = await devLogin(dienst.url, { sub: "wird-gesperrt" });
  await freischalten(dienst, "wird-gesperrt");
  const { session: andererKunde } = await devLogin(dienst.url, { sub: "bleibt-aktiv" });
  await freischalten(dienst, "bleibt-aktiv");

  const sperre = await abrufMitFrist(`${dienst.url}/api/admin/tenants/t_wird-gesperrt/suspend`, { method: "POST", headers: { cookie: betreiber } });

  assert.equal(sperre.status, 200, await sperre.text());
  assert.equal((await portalStatus(dienst, gesperrter)).status, 401, "403 heißt, der Kunde ist gesperrt, seine Sitzung gilt aber weiter");
  assert.equal((await portalStatus(dienst, andererKunde)).status, 200, "401 heißt, die Sperre hat auch die Sitzung eines anderen Kunden beendet");
});

async function speicherMitVertragsende(lauf) {
  const speicher = await makePgTestStore();
  const stand = { laeufe: 0 };
  speicher.store.tenantsPendingContractEndCleanup = async () => {
    stand.laeufe += 1;
    return lauf();
  };
  return { speicher, vertragsenden: () => stand.laeufe };
}

function zeitVorstellen(t, ms) {
  return ohneAusgabe(async () => {
    t.mock.timers.tick(ms);
    await offeneArbeitAbwarten();
  });
}

test("Beim Start laeuft kein Hintergrundlauf: Der Abgleich fragt Stripe jede Stunde, das Vertragsende laeuft alle sechs Stunden, beide nicht frueher", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { speicher, vertragsenden } = await speicherMitVertragsende(() => []);
  const abfragenVorher = attrappe.ereignisAbrufe;
  const abgleiche = () => attrappe.ereignisAbrufe - abfragenVorher;
  attrappe.aboAbrufe.length = 0;
  await starte(speicher, { config: mitZahlung, zeitplan: zeitplanImProzess });

  assert.equal(vertragsenden(), 0, "beim Start laeuft kein Aufraeumen zum Vertragsende");
  assert.equal(abgleiche(), 0, "beim Start fragt der Abgleich Stripe nicht");
  await zeitVorstellen(t, STUNDE_MS - 1);
  assert.equal(abgleiche(), 0, "vor Ablauf einer Stunde fragt der Abgleich Stripe nicht");
  await zeitVorstellen(t, 1);
  assert.equal(abgleiche(), 1, "nach einer Stunde fragt der Abgleich Stripe einmal");
  await zeitVorstellen(t, SECHS_STUNDEN_MS - STUNDE_MS - 1);
  assert.equal(vertragsenden(), 0, "vor Ablauf von sechs Stunden laeuft kein Aufraeumen zum Vertragsende");
  await zeitVorstellen(t, 1);
  assert.equal(vertragsenden(), 1);
  assert.equal(abgleiche(), 6, "in sechs Stunden laeuft der Abgleich sechsmal");
  assert.deepEqual(attrappe.aboAbrufe, [], "ohne Ereignis bei Stripe fragt der Abgleich kein Abo ab");
  await bisDatenbankRuhig(speicher.runner);
});

test("Hintergrundlaeufe halten den Prozess nicht am Leben", async (t) => {
  const takte = t.mock.method(globalThis, "setInterval");
  t.after(() => takte.mock.calls.forEach(({ result }) => clearInterval(result)));
  const aktiveTimer = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const speicher = await makePgTestStore();
  const vorher = aktiveTimer();
  await starte(speicher, { config: mitZahlung, zeitplan: zeitplanImProzess });
  assert.equal(aktiveTimer(), vorher);
});

test("Scheitert der Lauf zum Vertragsende, versucht Hermes es nach sechs Stunden wieder, und Kunden können sich weiter anmelden", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { speicher, vertragsenden } = await speicherMitVertragsende(() => {
    throw new Error("Vertragsende nicht lesbar");
  });
  const { url } = await starte(speicher, { config: mitZahlung, zeitplan: zeitplanImProzess });

  await zeitVorstellen(t, SECHS_STUNDEN_MS);
  await zeitVorstellen(t, SECHS_STUNDEN_MS);

  assert.equal(vertragsenden(), 2);
  await bisDatenbankRuhig(speicher.runner);
  assert.equal((await abrufMitFrist(`${url}/auth/login`, { redirect: "manual" })).status, 302);
});
