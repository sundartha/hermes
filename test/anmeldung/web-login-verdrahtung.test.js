import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import express from "express";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

process.env.STRIPE_SECRET_KEY = "sk_test_x";

const { wireWebLogin } = await import("../../src/wiring/web-login.js");
const { SESSION_COOKIE_NAME } = await import("../../src/kundenkonto/web-auth.js");
const { zeitplanImProzess } = await import("../../src/utils/eingang.ts");
const { bisDatenbankRuhig, makePgTestStore, warteBis } = await import("../pg-helpers.js");

const echtesFetch = globalThis.fetch;
const ZEITGRENZE_MS = 120_000;
const hintergrund = new EventEmitter();
hintergrund.setMaxListeners(0);

function meldendeListe() {
  const liste = [];
  const push = (...eintraege) => {
    const laenge = Array.prototype.push.apply(liste, eintraege);
    hintergrund.emit("aenderung");
    return laenge;
  };
  return Object.defineProperty(liste, "push", { value: push, enumerable: false });
}
const WORKOS = "https://api.workos.test";
function neuerStub({ stripeStatus = "active" } = {}) {
  return { workosUser: null, stripeStatus, stripeAbrufe: meldendeListe(), ereignisAbrufe: meldendeListe(), stripeEreignisse: [] };
}
let stub = neuerStub();

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith(`${WORKOS}/user_management/authenticate`)) {
    const sid = "sess_workos_1";
    const payload = Buffer.from(JSON.stringify({ sid })).toString("base64url");
    return new Response(
      JSON.stringify({ user: stub.workosUser, access_token: `h.${payload}.s` }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (/\/v1\/events\?/.test(u)) {
    stub.ereignisAbrufe.push(u);
    return new Response(JSON.stringify({ object: "list", data: stub.stripeEreignisse, has_more: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (/\/subscriptions\?customer=/.test(u)) {
    stub.stripeAbrufe.push(u);
    const kunde = new URL(u).searchParams.get("customer");
    const abos = [{ id: `sub_${kunde.replace(/^cus_/, "")}`, status: stub.stripeStatus }];
    return new Response(JSON.stringify({ object: "list", data: abos }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return echtesFetch(url, opts);
};

async function makeTestdatenbankRunner() {
  const { runner } = await makePgTestStore();
  return runner;
}

const tenantIdForSubject = (sub) => `t_${sub}`;

const baseConfig = webLoginBasisKonfiguration(WORKOS);

async function makeStore({ tenants = [] } = {}) {
  const { store: echterSpeicher } = await makePgTestStore();
  const state = { tenants, numbers: [], calls: [] };
  const log = { saves: 0, calls: meldendeListe() };
  const base = {
    stripeAbgleich: echterSpeicher.stripeAbgleich,
    load: () => state,
    mandantenSperren: async () => state.tenants,
    nummernbildVon: async () => ({ numbers: [], provisioningJobs: [] }),
    save() {
      log.saves++;
    },
    withStoreLock: async (fn) => fn(),
    ensureTenant(t) {
      log.calls.push(["ensureTenant", t]);
      return true;
    },
    tenantsPendingContractEndCleanup() {
      log.calls.push(["tenantsPendingContractEndCleanup"]);
      return [];
    },
    tenantsPendingCancellationMail() {
      log.calls.push(["tenantsPendingCancellationMail"]);
      return [];
    },
    tenantExists: (id) => state.tenants.some((t) => t.id === id),
    tenantSubscription: (id) => {
      const tenant = state.tenants.find((t) => t.id === id);
      return { cancelAtPeriodEnd: false, subscriptionId: tenant?.stripeSubscriptionId ?? null, zustand: tenant?.stripeAboZustand ?? null };
    },
    setTenantSubscription(id, patch) {
      log.calls.push(["setTenantSubscription", id, patch]);
      const tenant = state.tenants.find((t) => t.id === id);
      if (tenant && patch.zustand !== undefined) tenant.stripeAboZustand = patch.zustand;
    },
    tenantStripe: (id) => ({ customerId: state.tenants.find((t) => t.id === id)?.stripeCustomerId }),
    findTenantByCustomer: (kunde) => state.tenants.find((t) => t.stripeCustomerId === kunde) ?? null,
  };
  base.aboGelesen = async (id) => ({ abo: (await base.tenantSubscription(id)), stripe: base.tenantStripe(id) });
  const store = new Proxy(base, {
    get(t, k) {
      if (k in t || typeof k === "symbol" || k === "then") return t[k];
      return (...a) => {
        log.calls.push([k, ...a]);
      };
    },
  });
  return { store, state, log };
}

function captureConsole() {
  const logs = { out: "", err: "", warn: "" };
  const orig = { log: console.log, error: console.error, warn: console.warn };
  const join = (a) => a.map(String).join(" ") + "\n";
  const anhaengen = (art) => (...a) => {
    logs[art] += join(a);
    hintergrund.emit("aenderung");
  };
  console.log = anhaengen("out");
  console.error = anhaengen("err");
  console.warn = anhaengen("warn");
  return {
    logs,
    restore: () => {
      console.log = orig.log;
      console.error = orig.error;
      console.warn = orig.warn;
    },
  };
}

async function boot(overrides = {}) {
  stub = neuerStub(overrides.stub);
  const runner = overrides.runner ?? (await makeTestdatenbankRunner());
  const { store, state, log } = overrides.fake ?? (await makeStore());
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        Object.assign(req, { rawBody: buf });
      },
    }),
  );
  const audits = meldendeListe();
  const deps = {
    app,
    config: baseConfig,
    store,
    audit: (...a) => audits.push(a),
    provision: async () => ({}),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    sendeAlarm: () => {},
    zeitplan: aufzeichnenderZeitplan(),
    ...overrides.deps,
  };
  const capture = captureConsole();
  let result;
  try {
    result = await wireWebLogin(deps);
    await result.zeitplaeneAnmelden();
    await hintergrundlaeufeAbwarten();
  } finally {
    capture.restore();
  }
  const srv = app.listen(0);
  await new Promise((resolve) => srv.once("listening", resolve));
  return {
    runner,
    app,
    store,
    state,
    log,
    audits,
    stripeAbrufe: stub.stripeAbrufe,
    ereignisAbrufe: stub.ereignisAbrufe,
    logs: capture.logs,
    result,
    url: `http://127.0.0.1:${srv.address().port}`,
    close: () => srv.close(),
  };
}

const ABGABE_RUNDEN = 200;

async function hintergrundlaeufeAbwarten() {
  for (let runde = 0; runde < ABGABE_RUNDEN; runde += 1) await new Promise((fertig) => setImmediate(fertig));
}

function bisGeschehen({ t, bis }, stand) {
  return warteBis(t, { quellen: [hintergrund] }, () => bis(stand));
}

function cookiePairs(res) {
  const roh = res.headers.getSetCookie();
  const paare = roh.map((c) => c.split(";")[0]);
  return paare.filter((c) => !/=$/.test(c));
}

async function oidcLogin(url, workosUser, extraHeaders = {}) {
  stub.workosUser = workosUser;
  const start = await abrufMitFrist(`${url}/auth/login`, { redirect: "manual" });
  const location = new URL(start.headers.get("location"));
  const state = location.searchParams.get("state");
  const cookie = cookiePairs(start).join("; ");
  const cb = await abrufMitFrist(
    `${url}/auth/callback?code=c1&state=${encodeURIComponent(state)}`,
    { redirect: "manual", headers: { cookie, ...extraHeaders } },
  );
  const session = cookiePairs(cb).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  return { start, location, cb, session };
}

async function devLogin(url, angaben = {}) {
  const res = await abrufMitFrist(`${url}/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(angaben),
    redirect: "manual",
  });
  const session = cookiePairs(res).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  return { res, session };
}

const devConfig = { ...baseConfig, auth: { ...baseConfig.auth, devLoginEnabled: true } };

test("OIDC-Login: Weiterleitung nennt die Callback-Adresse der oeffentlichen URL", async () => {
  const w = await boot();
  try {
    const start = await abrufMitFrist(`${w.url}/auth/login`, { redirect: "manual" });
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get("location"));
    assert.equal(loc.searchParams.get("redirect_uri"), "http://localhost/auth/callback");
  } finally {
    w.close();
  }
});

function protokollierenderEchterSpeicher(store) {
  const log = { saves: 0, calls: meldendeListe() };
  const mitschreiben = new Set(["bindSubToTenant"]);
  const echt = new Proxy(store, {
    get(ziel, name) {
      const wert = Reflect.get(ziel, name);
      if (!mitschreiben.has(name)) return typeof wert === "function" ? wert.bind(ziel) : wert;
      return (...a) => {
        log.calls.push([name, ...a]);
        return wert.apply(ziel, a);
      };
    },
  });
  return { store: echt, state: null, log };
}

async function nameInDerKundenzeile(runner, tenantId) {
  const { rows } = await runner.withClient((c) =>
    c.query("SELECT owner_name, first_name FROM tenant WHERE id = $1", [tenantId]),
  );
  return rows[0];
}

test("OIDC-Login: Callback legt Tenant an, die Anmeldung ist aus der Datenbank aufloesbar, setzt Namen genau einmal", async () => {
  const sub = "user_cb";
  const tenantId = tenantIdForSubject(sub);
  const { store, runner } = await makePgTestStore();
  const fake = protokollierenderEchterSpeicher(store);
  const w = await boot({ fake, runner });
  try {
    const user = {
      id: sub,
      email: "anna@example.test",
      email_verified: true,
      first_name: "Anna",
      last_name: "Muster",
    };
    const erst = await oidcLogin(w.url, user);
    assert.equal(erst.cb.status, 302);
    assert.equal(erst.cb.headers.get("location"), "/");
    assert.ok(erst.session, "Session-Cookie gesetzt");
    const aufrufe = fake.log.calls;
    assert.deepEqual(
      aufrufe.filter((c) => c[0] === "bindSubToTenant"),
      [],
      "keine Zuordnung Anmeldung -> Kunde im Speicher",
    );
    assert.equal(await store.mandantZuAnmeldung(sub), tenantId, "die Anmeldung ist aus der Datenbank aufloesbar");
    assert.deepEqual(await nameInDerKundenzeile(runner, tenantId), { owner_name: "Anna Muster", first_name: "Anna" });

    const zweit = await oidcLogin(w.url, { ...user, first_name: "Berta", last_name: "Neu" });
    assert.equal(zweit.cb.status, 302);
    assert.deepEqual(
      await nameInDerKundenzeile(runner, tenantId),
      { owner_name: "Anna Muster", first_name: "Anna" },
      "ein bereits gesetzter Name wird beim naechsten Login nicht ueberschrieben",
    );
  } finally {
    w.close();
  }
});

test("OIDC-Login: Fehler beim Speichern des Namens bricht den Login nicht ab und wird geloggt", async () => {
  const sub = "user_fehler";
  const tenantId = tenantIdForSubject(sub);
  const { store, runner } = await makePgTestStore();
  const fake = protokollierenderEchterSpeicher(store);
  const w = await boot({ fake, runner });
  const echt = runner.withClient;
  runner.withClient = (fn) =>
    echt((c) =>
      fn({
        ...c,
        query: (t, p) => {
          if (/UPDATE tenant SET owner_name/.test(t)) throw new Error("kaputt");
          return c.query(t, p);
        },
      }),
    );
  const capture = captureConsole();
  let r;
  try {
    r = await oidcLogin(w.url, {
      id: sub,
      email: "f@example.test",
      email_verified: true,
      first_name: "Fritz",
      last_name: "Fehler",
    });
  } finally {
    capture.restore();
    runner.withClient = echt;
    w.close();
  }
  assert.equal(r.cb.status, 302);
  assert.ok(r.session);
  assert.match(capture.logs.err, /\[web-auth\] applyTenantIdentity fehlgeschlagen: kaputt/);
  const zeile = await nameInDerKundenzeile(runner, tenantId);
  assert.ok(!zeile?.owner_name, "der fehlgeschlagene Name steht nicht in der Kundenzeile");
});

test("Dev-Login: ein mitgeschickter Name landet nicht in der Kundenzeile, angemeldet ist der Nutzer trotzdem", async () => {
  const { store, runner } = await makePgTestStore();
  const w = await boot({ fake: protokollierenderEchterSpeicher(store), runner, deps: { config: devConfig } });
  try {
    const { res, session } = await devLogin(w.url, { sub: "dev-1", email: "dev@example.test", firstName: "Xaver", lastName: "Falsch" });
    assert.equal(res.status, 302);
    const tenantId = tenantIdForSubject("dev-1");
    assert.deepEqual(await nameInDerKundenzeile(runner, tenantId), { owner_name: null, first_name: null });
    await runner.withClient((c) => c.query("UPDATE tenant SET status = 'active' WHERE id = $1", [tenantId]));
    const portal = await abrufMitFrist(`${w.url}/api/portal/state`, { headers: { cookie: session } });
    assert.equal(portal.status, 200, "das Sitzungs-Cookie gilt");
  } finally {
    w.close();
  }
});

test("Logout: Abmelde-Adresse fuehrt zur Login-Seite der oeffentlichen URL zurueck", async () => {
  const w = await boot();
  try {
    const r = await oidcLogin(w.url, {
      id: "user_logout",
      email: "l@example.test",
      email_verified: true,
    });
    assert.ok(r.session);
    const out = await abrufMitFrist(`${w.url}/auth/logout`, {
      method: "POST",
      headers: { cookie: r.session },
    });
    assert.equal(out.status, 200);
    const { logoutUrl } = await out.json();
    const u = new URL(logoutUrl);
    assert.equal(u.searchParams.get("session_id"), "sess_workos_1");
    assert.equal(u.searchParams.get("return_to"), "http://localhost/auth/login");
  } finally {
    w.close();
  }
});

test("Logout nach einer Anmeldung über WorkOS: das alte Sitzungs-Cookie öffnet den Kundenbereich nicht mehr", async () => {
  const w = await boot();
  try {
    const { session } = await oidcLogin(w.url, { id: "user_abgemeldet", email: "ab@example.test", email_verified: true });
    await w.runner.withClient((c) => c.query("UPDATE tenant SET status = 'active' WHERE id = $1", [tenantIdForSubject("user_abgemeldet")]));
    const kundenbereich = () => abrufMitFrist(`${w.url}/api/portal/state`, { headers: { cookie: session } });
    assert.equal((await kundenbereich()).status, 200, "vor dem Logout gilt das Cookie");

    const logout = await abrufMitFrist(`${w.url}/auth/logout`, { method: "POST", headers: { cookie: session } });
    assert.equal(logout.status, 200);
    assert.ok((await logout.json()).logoutUrl, "die Sitzung kam von WorkOS, der Browser bekommt die Abmelde-Adresse");

    assert.equal((await kundenbereich()).status, 401, "nach dem Logout gilt das Cookie nicht mehr");
  } finally {
    w.close();
  }
});

test("Ratenbegrenzung gilt unter /auth, nicht auf anderen Routen", async () => {
  const w = await boot({
    deps: {
      config: { ...baseConfig, auth: { ...baseConfig.auth, loginRateLimitPerMin: 2 } },
    },
  });
  try {
    const auth = [];
    for (let i = 0; i < 4; i++) {
      const res = await abrufMitFrist(`${w.url}/auth/login`, { redirect: "manual" });
      auth.push(res.status);
    }
    assert.deepEqual(auth, [302, 302, 429, 429]);
    for (let i = 0; i < 5; i++) {
      const res = await abrufMitFrist(`${w.url}/api/portal/state`);
      assert.equal(res.status, 401);
    }
  } finally {
    w.close();
  }
});

async function aktivenTenantEinloggen(w) {
  const { session } = await devLogin(w.url);
  assert.ok(session);
  const tenantId = tenantIdForSubject("dev-user");
  await w.runner.withClient((c) => c.query("UPDATE tenant SET status = 'active' WHERE id = $1", [tenantId]));
  return { session, tenantId };
}

async function anrufSpeichern(runner, { id, tenantId, summary }) {
  await runner.withClient((c) =>
    c.query(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, summary)
       VALUES ($1, $2, 'tok', 'inbound', 'completed', '2026-12-01T10:00:00.000Z', $3)`,
      [id, tenantId, summary],
    ),
  );
}

test("Portal-Status: liefert Tenant und Anrufliste des eingeloggten Tenants, ohne Anrufe anderer Tenants", async () => {
  const w = await boot({ deps: { config: devConfig } });
  try {
    const { session, tenantId } = await aktivenTenantEinloggen(w);
    await w.runner.withClient((c) => c.query("INSERT INTO tenant (id, status) VALUES ('t_fremd', 'active')"));
    await anrufSpeichern(w.runner, { id: "call_eigen", tenantId, summary: "Termin bestätigt" });
    await anrufSpeichern(w.runner, { id: "call_fremd", tenantId: "t_fremd", summary: "Geht niemanden an" });
    const res = await abrufMitFrist(`${w.url}/api/portal/state`, { headers: { cookie: session } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      tenantId,
      calls: [{ id: "call_eigen", direction: "inbound", status: "completed", started_at: "2026-12-01T10:00:00.000Z", summary: "Termin bestätigt" }],
    });
  } finally {
    w.close();
  }
});

test("Portal-Status: Lesefehler -> 500 mit der Kennung internal_error und Logeintrag", async () => {
  const runner = await makeTestdatenbankRunner();
  const w = await boot({ runner, deps: { config: devConfig } });
  const capture = captureConsole();
  try {
    const { session } = await aktivenTenantEinloggen(w);
    const echt = runner.withClient;
    runner.withClient = (fn) =>
      echt((c) =>
        fn({
          query: (t, p) => {
            if (/FROM call/.test(t)) throw new Error("db weg");
            return c.query(t, p);
          },
        }),
      );
    const res = await abrufMitFrist(`${w.url}/api/portal/state`, { headers: { cookie: session } });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "internal_error" }, "error ist die Kennung internal_error");
    assert.match(capture.logs.err, /\[portal\] state db weg/);
  } finally {
    capture.restore();
    w.close();
  }
});

test("Selbstbedienung: Abrechnungsstatus ist fuer noch nicht aktivierte Tenants erreichbar", async () => {
  const w = await boot({
    deps: {
      config: {
        ...devConfig,
        tenancy: { selfServiceEnabled: true, multiTenant: true },
        billing: { paymentEnabled: false, paymentCurrency: "eur" },
      },
    },
  });
  try {
    const { session } = await devLogin(w.url);
    const res = await abrufMitFrist(`${w.url}/api/self-service/billing/status`, {
      headers: { cookie: session },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, "suspended");
    const portal = await abrufMitFrist(`${w.url}/api/portal/state`, { headers: { cookie: session } });
    assert.equal(portal.status, 403);
  } finally {
    w.close();
  }
});

for (const [schalter, tenancy, status] of [
  ["Selbstbedienung und mehreren Mandanten", { selfServiceEnabled: true, multiTenant: true }, 401],
  ["Web-Login, aber ausgeschalteter Selbstbedienung", { selfServiceEnabled: false, multiTenant: false }, 404],
]) {
  test(`Selbstbedienung: Mit ${schalter} antwortet /api/self-service/state ohne Anmeldung ${status}`, async () => {
    const w = await boot({ deps: { config: { ...baseConfig, tenancy } } });
    try {
      assert.equal((await abrufMitFrist(`${w.url}/api/self-service/state`)).status, status);
    } finally {
      w.close();
    }
  });
}

test("wireWebLogin liefert Konten- und Audit-Zugriff im Rueckgabewert", async () => {
  const w = await boot();
  try {
    assert.equal(typeof w.result.accounts.upsertOnFirstLogin, "function");
    assert.equal(typeof w.result.auditStore.record, "function");
    assert.equal(typeof w.result.webAuthMw, "function");
    assert.equal(typeof w.result.adminMw, "function");
  } finally {
    w.close();
  }
});

test("Neuer Tenant erhaelt das Land aus provisioningCountry", async () => {
  const w = await boot({
    deps: {
      config: {
        ...devConfig,
        provisioning: { provisioningCountry: "FR" },
      },
    },
  });
  try {
    const { session } = await devLogin(w.url);
    assert.ok(session);
    const { rows } = await w.runner.withClient((c) =>
      c.query("SELECT country, timezone FROM tenant WHERE id = $1", [tenantIdForSubject("dev-user")]),
    );
    assert.equal(rows[0].country, "FR");
    assert.equal(rows[0].timezone, "Europe/Paris");
  } finally {
    w.close();
  }
});

test("Der Lauf zum Vertragsende fragt den Speicher nach beendeten Vertraegen und meldet keinen Fehler", { timeout: ZEITGRENZE_MS }, async () => {
  const zeitplan = aufzeichnenderZeitplan();
  const w = await boot({ deps: { zeitplan } });
  const capture = captureConsole();
  try {
    const vertragsende = zeitplan.plaene.find((p) => p.name === "contract-end");
    await vertragsende.lauf.lauf();
    const names = w.log.calls.map((c) => c[0]);
    assert.ok(names.includes("tenantsPendingContractEndCleanup"), "Vertragsende-Aufraeumen lief");
    assert.ok(!names.includes("tenantsPendingCancellationMail"), "einen eigenen Kuendigungsmail-Lauf gibt es nicht mehr, die Bestaetigung geht ueber die Ausgangsliste");
    assert.doesNotMatch(w.logs.err + capture.logs.err, /\[contract-end\]/);
  } finally {
    capture.restore();
    w.close();
  }
});

const STUNDE_MS = 60 * 60 * 1000;
const SECHS_STUNDEN_MS = 6 * STUNDE_MS;
const mitZahlung = { ...baseConfig, billing: { paymentEnabled: true, stripeWebhookSecret: "whsec_x" } };
const SWEEP_TAGS = ["contract-end"];

async function zeitVorstellen(t, ms, bis) {
  const capture = captureConsole();
  try {
    t.mock.timers.tick(ms);
    if (bis) await bisGeschehen({ t, bis }, capture.logs);
    await hintergrundlaeufeAbwarten();
  } finally {
    capture.restore();
  }
  return capture.logs;
}

const anzahl = (calls, name) => calls.filter((c) => c[0] === name).length;
const vorkommen = (text, teil) => text.split(teil).length - 1;
const aktiveTimer = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

test("Beim Start laeuft kein Hintergrundlauf: Der Abgleich fragt Stripe jede Stunde, das Vertragsende laeuft alle sechs Stunden, beide nicht frueher", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const fake = await makeStore({ tenants: [{ id: "t_heil", stripeSubscriptionId: "sub_heil", stripeCustomerId: "cus_heil", stripeAboZustand: "aktiv", status: "active" }] });
  const vertragsenden = () => anzahl(fake.log.calls, "tenantsPendingContractEndCleanup");
  const w = await boot({ fake, deps: { config: mitZahlung, zeitplan: zeitplanImProzess } });
  const abgleiche = () => w.ereignisAbrufe.length;
  try {
    assert.equal(vertragsenden(), 0, "beim Start laeuft kein Aufraeumen zum Vertragsende");
    assert.equal(abgleiche(), 0, "beim Start fragt der Abgleich Stripe nicht");
    await zeitVorstellen(t, STUNDE_MS - 1);
    assert.equal(abgleiche(), 0, "vor Ablauf einer Stunde fragt der Abgleich Stripe nicht");
    await zeitVorstellen(t, 1, () => abgleiche() >= 1);
    assert.equal(abgleiche(), 1, "nach einer Stunde fragt der Abgleich Stripe einmal");
    await zeitVorstellen(t, SECHS_STUNDEN_MS - STUNDE_MS - 1, () => abgleiche() >= 5);
    assert.equal(vertragsenden(), 0, "vor Ablauf von sechs Stunden laeuft kein Aufraeumen zum Vertragsende");
    const logs = await zeitVorstellen(t, 1, () => vertragsenden() >= 1 && abgleiche() >= 6);
    assert.equal(vertragsenden(), 1);
    assert.equal(abgleiche(), 6, "in sechs Stunden laeuft der Abgleich sechsmal");
    assert.deepEqual(w.stripeAbrufe, [], "ohne Ereignis bei Stripe fragt der Abgleich kein Abo ab");
    assert.equal(logs.err, "");
  } finally {
    w.close();
  }
});

test("Hintergrundlaeufe halten den Prozess nicht am Leben", async (t) => {
  const takte = t.mock.method(globalThis, "setInterval");
  t.after(() => takte.mock.calls.forEach(({ result }) => clearInterval(result)));
  const runner = await makeTestdatenbankRunner();
  const fake = await makeStore();
  const vorher = aktiveTimer();
  const w = await boot({ fake, runner, deps: { config: mitZahlung, zeitplan: zeitplanImProzess } });
  try {
    assert.equal(aktiveTimer(), vorher);
  } finally {
    w.close();
  }
});

test("Hintergrundlauf-Fehler wird mit seinem Kennzeichen geloggt statt geworfen, und der naechste Lauf kommt", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const fake = await makeStore();
  const kaputt = () => {
    throw new Error("sweep kaputt");
  };
  fake.store.load = kaputt;
  fake.store.tenantsPendingContractEndCleanup = kaputt;
  const alleGemeldet = (err) => SWEEP_TAGS.every((tag) => vorkommen(err, `[${tag}] sweep kaputt`) >= 1);
  const w = await boot({ fake, deps: { config: mitZahlung, zeitplan: zeitplanImProzess } });
  try {
    for (const tag of SWEEP_TAGS) assert.equal(vorkommen(w.logs.err, `[${tag}] sweep kaputt`), 0, `${tag} laeuft nicht beim Start`);
    const ersterTakt = await zeitVorstellen(t, SECHS_STUNDEN_MS, (neue) => alleGemeldet(neue.err));
    for (const tag of SWEEP_TAGS) assert.equal(vorkommen(ersterTakt.err, `[${tag}] sweep kaputt`), 1, `${tag} im ersten Takt`);
    const zweiterTakt = await zeitVorstellen(t, SECHS_STUNDEN_MS, (neue) => alleGemeldet(neue.err));
    for (const tag of SWEEP_TAGS) assert.equal(vorkommen(zweiterTakt.err, `[${tag}] sweep kaputt`), 1, `${tag} im zweiten Takt`);
    await bisDatenbankRuhig(w.runner);
    const start = await abrufMitFrist(`${w.url}/auth/login`, { redirect: "manual" });
    assert.equal(start.status, 302);
  } finally {
    w.close();
  }
});

test("Konten- und Audit-Zugriff der Verdrahtung arbeiten auf der Datenbank des Logins", async () => {
  const w = await boot({ deps: { config: devConfig } });
  try {
    const { session } = await devLogin(w.url);
    assert.ok(session);
    const tenantId = tenantIdForSubject("dev-user");
    const konto = await w.result.accounts.accountByTenant(tenantId);
    assert.equal(konto.sub, "dev-user");
    await w.result.auditStore.record({ tenantId, action: "pruef_eintrag", detail: "d1" });
    const { rows } = await w.runner.withClient((c) =>
      c.query("SELECT tenant_id, detail FROM audit_log WHERE action = 'pruef_eintrag'"),
    );
    assert.deepEqual(rows, [{ tenant_id: tenantId, detail: "d1" }]);
  } finally {
    w.close();
  }
});

function stripeEreignis(kunde) {
  return { id: `evt_${kunde}`, object: "event", type: "customer.subscription.updated", data: { object: { object: "subscription", id: `sub_${kunde}`, customer: kunde } } };
}

function aufzeichnenderZeitplan() {
  const plaene = [];
  return { plaene, plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) };
}

function geplanterAbgleich(plaene) {
  const abgleich = plaene.find((p) => p.name === "abgleich");
  assert.ok(abgleich, "der stuendliche Abgleich muss auch mit PAYMENT_ENABLED=false geplant sein");
  return abgleich;
}

test("Stripe-Abgleich: auch mit PAYMENT_ENABLED=false ist der Abgleich geplant und fragt das Abo eines Kunden mit Ereignis bei Stripe ab", { timeout: ZEITGRENZE_MS }, async () => {
  const fake = await makeStore({ tenants: [{ id: "t_ohne", stripeSubscriptionId: "sub_ohne", stripeCustomerId: "cus_ohne", stripeAboZustand: "aktiv", status: "active" }] });
  const zeitplan = aufzeichnenderZeitplan();
  const w = await boot({ fake, deps: { zeitplan } });
  try {
    const abgleich = geplanterAbgleich(zeitplan.plaene);
    stub.stripeEreignisse = [stripeEreignis("cus_ohne")];
    await abgleich.lauf.lauf();
    assert.ok(w.stripeAbrufe.some((url) => /customer=cus_ohne/.test(url)), "der Abgleich fragt die Abos des Kunden cus_ohne bei Stripe ab");
  } finally {
    w.close();
  }
});

test("Stripe-Abgleich: mit PAYMENT_ENABLED wird das Abo eines Kunden mit Ereignis abgefragt und ein beendetes Abo geheilt", { timeout: ZEITGRENZE_MS }, async () => {
  const fake = await makeStore({ tenants: [{ id: "t_heil", stripeSubscriptionId: "sub_heil", stripeCustomerId: "cus_heil", stripeAboZustand: "aktiv", status: "active" }] });
  const zeitplan = aufzeichnenderZeitplan();
  const w = await boot({
    fake,
    stub: { stripeStatus: "canceled" },
    deps: { zeitplan, config: { ...baseConfig, billing: { paymentEnabled: true, stripeWebhookSecret: "whsec_x" } } },
  });
  const capture = captureConsole();
  try {
    const abgleich = geplanterAbgleich(zeitplan.plaene);
    stub.stripeEreignisse = [stripeEreignis("cus_heil"), stripeEreignis("cus_heil")];
    await abgleich.lauf.lauf();
    assert.equal(w.stripeAbrufe.length, 1, "zwei Ereignisse desselben Kunden ergeben genau eine Abo-Abfrage");
    assert.match(w.stripeAbrufe[0], /customer=cus_heil/);
    assert.match(w.stripeAbrufe[0], /status=all/);
    assert.doesNotMatch(capture.logs.err, /\[abgleich\]/);
    assert.ok(
      fake.log.calls.some((c) => c[0] === "setSuspendedAtIfAbsent" && c[1] === "t_heil"),
      "Tenant wurde ueber den Abgleich suspendiert",
    );
    const kopie = fake.log.calls.find((c) => c[0] === "setTenantSubscription" && c[1] === "t_heil");
    assert.equal(kopie[2].zustand, "beendet", "Kopie steht nach dem Abgleich auf beendet");
    assert.equal(kopie[2].subscriptionId, "sub_heil");
    assert.ok(
      w.audits.some((a) => a[0] === "stripe_abgleich_beendet"),
      "Audit-Eintrag ueber die uebergebene audit-Funktion",
    );
  } finally {
    capture.restore();
    w.close();
  }
});

test("Stripe-Webhook: falsche Signatur 400, gueltige Signatur wird angenommen", async () => {
  const an = await boot({
    deps: { config: { ...baseConfig, billing: { paymentEnabled: true, stripeWebhookSecret: "whsec_x" } } },
  });
  try {
    const res = await abrufMitFrist(`${an.url}/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=00" },
      body: "{}",
    });
    assert.equal(res.status, 400);
    assert.ok(an.audits.some((a) => a[0] === "stripe_webhook_rejected"));

    const t = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id: "evt_1", type: "customer.created", created: t, data: { object: {} } });
    const sig = crypto.createHmac("sha256", "whsec_x").update(`${t}.${body}`).digest("hex");
    const ok = await abrufMitFrist(`${an.url}/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` },
      body,
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { received: true });
  } finally {
    an.close();
  }
});
