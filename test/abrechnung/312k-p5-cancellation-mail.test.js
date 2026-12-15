import { test } from "node:test";
import assert from "node:assert/strict";
import {
  request,
  express,
  makePgTestStore,
  SESSION_COOKIE_NAME,
  webAuth,
  makeAccounts,
  makeSessions,
  signValue,
  makeSelfServiceRoutes,
  withConfigNamespaces,
} from "../gemeinsam/kuendigung-importkopf.js";
import { makeAuditStore } from "../../src/audit-store.js";
import * as ops from "../../src/store/state-ops.js";
import {
  attemptCancellationMailConfirm,
  runCancellationMailSweep,
  buildCancellationMailText,
} from "../../src/billing/cancellation-mail.ts";
import crypto from "node:crypto";
import { verifyStripeSignature, applyStripeWebhookSerialized } from "../../src/billing/webhook.ts";

const TENANT = "t_mail";
const PLAN_SLUG = "starter";
const PERIOD_END = 1896134400;
const RECEIVED_AT = "2026-08-12T10:15:00.000Z";
const PUBLIC_URL = "https://sundartha.example";

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});

function fakeLogger() {
  const lines = [];
  return { lines, log: (m) => lines.push(String(m)), warn: (m) => lines.push(String(m)) };
}

function fakeConfig() {
  return withConfigNamespaces({ publicUrl: PUBLIC_URL });
}

function seedState(over = {}) {
  return { tenants: [{ id: TENANT, ...over }] };
}

function fakeStore(s, sub = { planSlug: PLAN_SLUG, currentPeriodEnd: PERIOD_END }) {
  const findTenant = (tenantId) => s.tenants.find((t) => t.id === tenantId);
  return {
    cancellationMailPending: (tenantId) => {
      const t = findTenant(tenantId);
      return {
        pending: t?.cancellationMailPending ?? false,
        receivedAt: t?.cancellationMailReceivedAt ?? null,
      };
    },
    setCancellationMailPending: (tenantId, patch = {}) => {
      const t = findTenant(tenantId);
      if (!t) return null;
      if (patch.pending !== undefined) t.cancellationMailPending = patch.pending;
      if (patch.receivedAt !== undefined) t.cancellationMailReceivedAt = patch.receivedAt;
      return t;
    },
    tenantsPendingCancellationMail: () => s.tenants.filter((t) => t.cancellationMailPending),
    tenantSubscription: () => sub,
  };
}

function fakeAccounts(email) {
  const calls = [];
  return {
    calls,
    accountByTenant: async (tenantId) => {
      calls.push(tenantId);
      return email ? { sub: "sub_mail", email } : null;
    },
  };
}

const KUNDE_EMAIL = "kunde-mail-test@example.test";

function successfulMailer() {
  const calls = [];
  return { calls, sendMail: async (params) => void calls.push(params) };
}

function flakyMailer() {
  const calls = [];
  let attempts = 0;
  return {
    calls,
    sendMail: async (params) => {
      attempts++;
      if (attempts === 1) throw new Error("connect ECONNREFUSED 127.0.0.1:465");
      calls.push(params);
    },
    get attempts() {
      return attempts;
    },
  };
}

test("buildCancellationMailText: enthaelt Eingang, Tarifname, Wirkungsdatum, Nutzbarkeits-Hinweis, Impressum-Verweis", () => {
  const { subject, text } = buildCancellationMailText({
    planSlug: PLAN_SLUG,
    currentPeriodEnd: PERIOD_END,
    receivedAt: RECEIVED_AT,
    publicUrl: PUBLIC_URL,
    sprache: "de",
  });

  assert.equal(subject, "Bestätigung deiner Kündigung", "deutscher Betreff in du-Form");
  assert.match(text, /Starter/, "Tarifname aus dem Plan-Katalog");
  assert.match(text, /ordentliche Kündigung zum Ende des laufenden Abrechnungszeitraums/);
  assert.match(text, /unverändert.*nutzen/s, "Hinweis: Dienst bleibt bis dahin nutzbar");
  assert.match(text, new RegExp(`${PUBLIC_URL}/impressum`), "Verweis aufs Impressum");
  const expectedEffective = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    dateStyle: "medium",
  }).format(new Date(PERIOD_END * 1000));
  assert.ok(text.includes(expectedEffective), "deutsches Wirkungsdatum im Text");
  const expectedReceived = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(RECEIVED_AT));
  assert.ok(text.includes(expectedReceived), "Eingangsdatum+Uhrzeit im Text");
});

test("buildCancellationMailText: unbekannter/fehlender Plan-Slug faellt auf den Slug selbst zurueck (kein Wurf)", () => {
  const { text } = buildCancellationMailText({
    planSlug: "unbekannt",
    currentPeriodEnd: PERIOD_END,
    receivedAt: RECEIVED_AT,
    publicUrl: PUBLIC_URL,
  });
  assert.match(text, /unbekannt/);
});

test("Happy Path: Versand gelingt - richtige Adresse, Text mit Tarif+Wirkungsdatum, Vermerk geloescht, durabler Nachweis", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(KUNDE_EMAIL);
  const mailer = successfulMailer();
  const audit = fakeAudit();

  const stillPending = await attemptCancellationMailConfirm({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });

  assert.equal(stillPending, false);
  assert.equal(mailer.calls.length, 1);
  assert.equal(mailer.calls[0].to, KUNDE_EMAIL);
  assert.match(mailer.calls[0].text, /Starter/);
  assert.equal(s.tenants[0].cancellationMailPending, false, "am Tenant geloescht");
  assert.ok(audit.records.some((r) => r.action === "cancellation_mail_sent"), "durabel auditiert");
});

test("Pflichttest 3: SMTP nicht konfiguriert (mailer=null) -> kein Versuch, Vermerk bleibt offen, kein Wurf", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(KUNDE_EMAIL);
  const audit = fakeAudit();

  const stillPending = await attemptCancellationMailConfirm({
    store, mailer: null, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });

  assert.equal(stillPending, true, "bleibt offen vermerkt");
  assert.equal(s.tenants[0].cancellationMailPending, true);
  assert.equal(accounts.calls.length, 0, "kein Adress-Lookup ohne Mailer");
  assert.ok(
    audit.records.some(
      (r) => r.action === "cancellation_mail_send_skipped" && r.detail === "reason=smtp_not_configured",
    ),
  );
});

test("Pflichttest 4: keine Empfaengeradresse hinterlegt -> kein Versandversuch, Kuendigung bleibt gueltig (Vermerk offen)", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(null);
  const mailer = successfulMailer();
  const audit = fakeAudit();

  const stillPending = await attemptCancellationMailConfirm({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });

  assert.equal(stillPending, true);
  assert.equal(mailer.calls.length, 0, "kein Versandversuch ohne Adresse");
  assert.ok(
    audit.records.some(
      (r) => r.action === "cancellation_mail_send_skipped" && r.detail === "reason=no_address",
    ),
  );
});

test("Pflichttest 2: Mailserver nicht erreichbar -> Vermerk bleibt offen, spaeterer Sweep versucht erneut und gelingt", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(KUNDE_EMAIL);
  const mailer = flakyMailer();
  const audit = fakeAudit();

  const first = await attemptCancellationMailConfirm({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });
  assert.equal(first, true, "erster Versuch scheitert -> offen");
  assert.equal(s.tenants[0].cancellationMailPending, true, "am Tenant offen vermerkt");
  assert.deepEqual(
    store.tenantsPendingCancellationMail().map((t) => t.id),
    [TENANT],
    "Selektor findet den Tenant fuer den naechsten Sweep",
  );
  assert.ok(audit.records.some((r) => r.action === "cancellation_mail_send_failed"));

  const sweep = await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(sweep.attempted, 1);
  assert.equal(mailer.attempts, 2, "der Sweep hat einen ZWEITEN Versuch unternommen");
  assert.equal(s.tenants[0].cancellationMailPending, false, "der zweite Versuch gelang -> nicht mehr offen");
  assert.ok(audit.records.some((r) => r.action === "cancellation_mail_sent"));
});

test("Pflichttest 5: zweiter Durchlauf nach Erfolg schickt NICHT erneut (Idempotenz)", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(KUNDE_EMAIL);
  const mailer = successfulMailer();
  const audit = fakeAudit();

  await attemptCancellationMailConfirm({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });
  assert.deepEqual(store.tenantsPendingCancellationMail(), [], "kein offener Rest mehr");

  const sweep = await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(sweep.attempted, 0, "der Selektor liefert leer -> der Sweep ruehrt den Tenant nicht an");
  assert.equal(mailer.calls.length, 1, "kein zweiter Versand");

  const secondDirect = await attemptCancellationMailConfirm({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(), tenantId: TENANT,
  });
  assert.equal(secondDirect, false, "bereits bestaetigt gilt als erledigt");
  assert.equal(mailer.calls.length, 1, "immer noch kein zweiter Versand");
  assert.equal(accounts.calls.length, 1, "kein zweiter Adress-Lookup, sobald bestaetigt");
});

test("Pflichttest 6: weder Passwort noch Empfaengeradresse erscheinen in Log oder Audit-Detail", async () => {
  const s = seedState({ cancellationMailPending: true, cancellationMailReceivedAt: RECEIVED_AT });
  const store = fakeStore(s);
  const accounts = fakeAccounts(KUNDE_EMAIL);
  const secretPassword = "sk_smtp_should_never_leak_zoho9x";
  const failingMailer = {
    sendMail: async () => {
      const err = new Error(
        `535 authentication failed for user with password ${secretPassword} to ${KUNDE_EMAIL}`,
      );
      err.code = "EAUTH";
      throw err;
    },
  };
  const audit = fakeAudit();
  const logger = fakeLogger();

  await attemptCancellationMailConfirm({
    store, mailer: failingMailer, accounts, config: fakeConfig(), auditStore: audit, logger, tenantId: TENANT,
  });

  const logText = logger.lines.join("\n");
  assert.doesNotMatch(logText, new RegExp(secretPassword), "kein Passwort im Log");
  assert.doesNotMatch(logText, new RegExp(KUNDE_EMAIL), "keine Empfaengeradresse im Log");

  const auditText = audit.records.map((r) => `${r.action} ${r.detail ?? ""}`).join("\n");
  assert.doesNotMatch(auditText, new RegExp(secretPassword), "kein Passwort im Audit-Detail");
  assert.doesNotMatch(auditText, new RegExp(KUNDE_EMAIL), "keine Empfaengeradresse im Audit-Detail");
});

const SECRET = "312k-p5-web-secret-0123456789";
const SUB_M = "sub-m";
const TENANT_M = "t_sub-m";
const OLD_PERIOD_END = 1893456000;
const NEW_PERIOD_END = 1896134400;
const SUBSCRIPTION_ID = "sub_m1";
const ACCOUNT_EMAIL = "m@kunde.de";

function fakeBilling() {
  return {
    scheduleCancellation: async (params) => ({
      subscriptionId: params.subscriptionId,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: NEW_PERIOD_END,
    }),
    unscheduleCancellation: async (params) => ({
      subscriptionId: params.subscriptionId,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: NEW_PERIOD_END,
    }),
  };
}

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function setupIntegration({ mailer } = {}) {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const auditStore = makeAuditStore(runner);

  const s = store.load();
  ops.registerTenant(s, TENANT_M, { firstName: "Kunde", lastName: "M" });
  const t = s.tenants.find((x) => x.id === TENANT_M);
  t.idpSubject = SUB_M;
  await accounts.upsertOnFirstLogin({ sub: SUB_M, email: ACCOUNT_EMAIL });
  await accounts.setStatus(TENANT_M, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB_M, tenantId: TENANT_M, ttlSeconds: 3600 });

  store.setTenantSubscription(TENANT_M, {
    subscriptionId: SUBSCRIPTION_ID,
    planSlug: PLAN_SLUG,
    currentPeriodEnd: OLD_PERIOD_END,
  });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw: webAuthMw,
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: true, publicUrl: PUBLIC_URL }),
      billing: fakeBilling(),
      accounts,
      provision: async () => {},
      auditStore,
      mailer,
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    auditStore,
    cookie: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

test("Integration: Kuendigung ueber die echte Route loest den Versand mit der echten Kontoadresse aus", async () => {
  const mailer = successfulMailer();
  const s = await setupIntegration({ mailer });
  try {
    const res = await request("POST", `${s.base}/api/self-service/billing/cancel`, {
      cookie: s.cookie,
      body: { sprache: "de" },
    });
    assert.equal(res.status, 200);

    assert.equal(mailer.calls.length, 1);
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL, "die ECHTE, ueber accounts.accountByTenant gelesene Adresse");
    assert.equal(mailer.calls[0].subject, "Bestätigung deiner Kündigung", "deutsche Seite ergibt deutschen Betreff in du-Form");
    assert.match(mailer.calls[0].text, /Starter/);
    const expectedEffective = new Intl.DateTimeFormat("de-DE", {
      timeZone: "Europe/Berlin",
      dateStyle: "medium",
    }).format(new Date(NEW_PERIOD_END * 1000));
    assert.ok(mailer.calls[0].text.includes(expectedEffective));

    assert.equal(s.store.cancellationMailPending(TENANT_M).pending, false, "Vermerk erledigt");
  } finally {
    await s.close();
  }
});

test("Integration: SMTP nicht konfiguriert (kein mailer injiziert) -> Kuendigung bleibt gueltig, Vermerk offen", async () => {
  const s = await setupIntegration({ mailer: null });
  try {
    const res = await request("POST", `${s.base}/api/self-service/billing/cancel`, { cookie: s.cookie });
    assert.equal(res.status, 200, "die Kuendigung selbst scheitert NIE an der Mail");
    assert.equal(JSON.parse(res.body).cancelAtPeriodEnd, true);
    assert.equal(s.store.tenantSubscription(TENANT_M).cancelAtPeriodEnd, true, "Kuendigung ist gueltig");
    assert.equal(s.store.cancellationMailPending(TENANT_M).pending, true, "Bestaetigung bleibt offen vermerkt");
  } finally {
    await s.close();
  }
});

const STRIPE_TEST_SECRET = "312k-p5-stripe-secret-erfunden";
const MS_PER_SECOND = 1000;
let stripeEventSeq = 0;

function postBilling(s, action) {
  return request("POST", `${s.base}/api/self-service/billing/${action}`, { cookie: s.cookie });
}

function sweepWith(s, mailer) {
  return runCancellationMailSweep({
    store: s.store, mailer, accounts: s.accounts, config: fakeConfig(), auditStore: s.auditStore, logger: fakeLogger(),
  });
}

async function withRoutesWithoutMailer(steps) {
  const s = await setupIntegration({ mailer: null });
  try {
    return await steps(s);
  } finally {
    await s.close();
  }
}

async function signedSubscriptionUpdate(s, cancelAtPeriodEnd) {
  stripeEventSeq++;
  const rawBody = JSON.stringify({
    id: `evt_312k_p5_${stripeEventSeq}`,
    created: Math.floor(Date.now() / MS_PER_SECOND) + stripeEventSeq,
    type: "customer.subscription.updated",
    data: {
      object: {
        id: SUBSCRIPTION_ID,
        status: "active",
        cancel_at_period_end: cancelAtPeriodEnd,
        current_period_end: NEW_PERIOD_END,
        metadata: { tenant_ref: TENANT_M, plan_slug: PLAN_SLUG },
      },
    },
  });
  const ts = Math.floor(Date.now() / MS_PER_SECOND);
  const mac = crypto.createHmac("sha256", STRIPE_TEST_SECRET).update(`${ts}.${rawBody}`).digest("hex");
  const signed = verifyStripeSignature({
    rawBody, signatureHeader: `t=${ts},v1=${mac}`, secret: STRIPE_TEST_SECRET, nowS: ts,
  });
  assert.equal(signed, true, "Ereignis ist gueltig signiert");
  await applyStripeWebhookSerialized(JSON.parse(rawBody), {
    store: s.store, accounts: s.accounts, audit: () => {}, req: {}, provision: async () => {},
    billing: fakeBilling(), auditStore: s.auditStore,
  });
  assert.equal(s.store.tenantSubscription(TENANT_M).cancelAtPeriodEnd, cancelAtPeriodEnd);
}

test("Fortsetzen nach Kuendigung ohne Mailer: der naechste Sweep verschickt keine Kuendigungsbestaetigung", async () => {
  await withRoutesWithoutMailer(async (s) => {
    assert.equal((await postBilling(s, "cancel")).status, 200);
    assert.equal(s.store.cancellationMailPending(TENANT_M).pending, true, "Vermerk offen nach Kuendigung");
    const resumed = await postBilling(s, "resume");
    assert.equal(resumed.status, 200);
    assert.equal(JSON.parse(resumed.body).cancelAtPeriodEnd, false);
    assert.equal(s.store.tenantSubscription(TENANT_M).cancelAtPeriodEnd, false);

    const mailer = successfulMailer();
    await sweepWith(s, mailer);

    assert.equal(mailer.calls.length, 0, "Kündigungsbestätigung nach Rücknahme der Kündigung verschickt");
    assert.equal(s.store.cancellationMailPending(TENANT_M).pending, true, "Vermerk bleibt offen");

    const stillPending = await attemptCancellationMailConfirm({
      store: s.store, mailer, accounts: s.accounts, config: fakeConfig(), auditStore: s.auditStore,
      logger: fakeLogger(), tenantId: TENANT_M,
    });
    assert.equal(stillPending, true, "direkter Versuch meldet den Vermerk als offen");
    assert.equal(mailer.calls.length, 0, "auch der direkte Versuch verschickt nichts");
  });
});

test("[NIE1] Kuendigung ohne Mailer, Sweep ohne Fortsetzen: genau eine Bestaetigung an die Kontoadresse, Vermerk erledigt", async () => {
  await withRoutesWithoutMailer(async (s) => {
    assert.equal((await postBilling(s, "cancel")).status, 200);
    const mailer = successfulMailer();
    await sweepWith(s, mailer);

    assert.equal(mailer.calls.length, 1);
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
    assert.equal(s.store.cancellationMailPending(TENANT_M).pending, false, "Vermerk erledigt");
  });
});

test("[NIE2] Kuendigen, Fortsetzen, erneut Kuendigen ohne Mailer: der Sweep verschickt genau eine Bestaetigung", async () => {
  await withRoutesWithoutMailer(async (s) => {
    for (const action of ["cancel", "resume", "cancel"]) {
      assert.equal((await postBilling(s, action)).status, 200, action);
    }
    const mailer = successfulMailer();
    await sweepWith(s, mailer);

    assert.equal(mailer.calls.length, 1);
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
  });
});

test("[NIE3] veraltetes Stripe-Ereignis cancel_at_period_end false, dann true: zusammen genau eine Bestaetigung", async () => {
  await withRoutesWithoutMailer(async (s) => {
    assert.equal((await postBilling(s, "cancel")).status, 200);
    const mailer = successfulMailer();

    await signedSubscriptionUpdate(s, false);
    await sweepWith(s, mailer);
    await signedSubscriptionUpdate(s, true);
    await sweepWith(s, mailer);

    assert.equal(mailer.calls.length, 1);
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
  });
});

const H4A_TENANT = "t_h4a";

function h4aSammler() {
  const lines = [];
  return { lines, warn: (m) => lines.push(String(m)), log: () => {} };
}

function h4aMailStore() {
  return {
    cancellationMailPending: () => ({ pending: true, receivedAt: "2026-08-12T10:15:00.000Z" }),
    tenantSubscription: () => ({ planSlug: "starter", currentPeriodEnd: 1896134400 }),
    setCancellationMailPending: () => null,
  };
}

async function h4aSendeMitFehler(fehler) {
  const logger = h4aSammler();
  await attemptCancellationMailConfirm({
    store: h4aMailStore(),
    mailer: {
      sendMail: () => {
        throw fehler;
      },
    },
    accounts: { accountByTenant: async () => ({ email: "k@kunde.de" }) },
    config: { server: { publicUrl: "https://sundartha.example" } },
    auditStore: { record: async () => {} },
    logger,
    tenantId: H4A_TENANT,
  });
  return logger.lines.join("\n");
}

test("h4a: Mail ohne Tarif nennt 'dein Tarif' als gekündigten Vertrag", () => {
  const { text } = buildCancellationMailText({
    planSlug: null,
    currentPeriodEnd: null,
    receivedAt: "2026-08-12T10:15:00.000Z",
    publicUrl: "https://sundartha.example",
    sprache: "de",
  });
  assert.match(text, /Gekündigter Vertrag: dein Tarif\n/, "Rückfall-Tarifname in du-Form");
  assert.match(text, /dem Ende des laufenden Abrechnungszeitraums/);
});

test("h4a: Versandfehler mit Code loggt den Code, ohne Code den Namen, sonst 'error'", async () => {
  const mitCode = Object.assign(new Error("x"), { code: "EAUTH" });
  assert.match(await h4aSendeMitFehler(mitCode), /Versand fehlgeschlagen tenant=t_h4a: EAUTH$/);
  assert.match(await h4aSendeMitFehler(new TypeError("x")), /: TypeError$/);
  assert.match(await h4aSendeMitFehler(Object.assign(new Error("x"), { code: "" })), /: Error$/);
  assert.match(await h4aSendeMitFehler("nur Text"), /: error$/);
  assert.match(await h4aSendeMitFehler(null), /: error$/);
  assert.match(await h4aSendeMitFehler(Object.assign(new Error("x"), { code: 535 })), /: 535$/);
});

test("h4a: Aufräumfehler der Mail nennt die Meldung, bei geworfenem Text den Text", async () => {
  const logger = h4aSammler();
  const store = {
    cancellationMailPending: () => {
      throw "kaputt";
    },
  };
  const ergebnis = await attemptCancellationMailConfirm({
    store,
    mailer: null,
    accounts: {},
    config: {},
    logger,
    tenantId: H4A_TENANT,
  });
  assert.equal(ergebnis, true);
  assert.match(logger.lines.join("\n"), /Aufraeumen fehlgeschlagen tenant=t_h4a: kaputt$/);
});


test("h4a: ohne eigenen Audit-Speicher läuft die Mail ohne SMTP sauber durch und bleibt offen", async () => {
  const logger = h4aSammler();
  const ergebnis = await attemptCancellationMailConfirm({
    store: h4aMailStore(),
    mailer: null,
    accounts: {},
    config: {},
    logger,
    tenantId: H4A_TENANT,
  });
  assert.equal(ergebnis, true);
  assert.equal(logger.lines.length, 1);
  assert.match(logger.lines[0], /SMTP nicht konfiguriert - Bestaetigung offen tenant=t_h4a$/);
});
