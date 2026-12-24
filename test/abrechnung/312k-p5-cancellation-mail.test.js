import { test } from "node:test";
import assert from "node:assert/strict";
import { makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeAuditStore } from "../../src/audit-store.js";
import { runCancellationMailSweep, buildCancellationMailText } from "../../src/billing/eingang.ts";
import {
  KUENDIGUNG,
  aboGeaendert,
  gekuendigtesAbo,
  mitHermes,
  wirkungsdatum,
} from "../helpers/kuendigung-ueber-stripe-meldung.ts";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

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
  return mitAboGelesen({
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
  });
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

  await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(s.tenants[0].cancellationMailPending, false);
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

  await runCancellationMailSweep({
    store, mailer: null, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(s.tenants[0].cancellationMailPending, true, "bleibt offen vermerkt");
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

  await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(s.tenants[0].cancellationMailPending, true);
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

  await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });
  assert.equal(s.tenants[0].cancellationMailPending, true, "erster Versuch scheitert -> offen");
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

  await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });
  assert.deepEqual(store.tenantsPendingCancellationMail(), [], "kein offener Rest mehr");

  const sweep = await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });

  assert.equal(sweep.attempted, 0, "der Selektor liefert leer -> der Sweep ruehrt den Tenant nicht an");
  assert.equal(mailer.calls.length, 1, "kein zweiter Versand");

  await runCancellationMailSweep({
    store, mailer, accounts, config: fakeConfig(), auditStore: audit, logger: fakeLogger(),
  });
  assert.equal(s.tenants[0].cancellationMailPending, false, "bereits bestaetigt gilt als erledigt");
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

  await runCancellationMailSweep({
    store, mailer: failingMailer, accounts, config: fakeConfig(), auditStore: audit, logger,
  });

  const logText = logger.lines.join("\n");
  assert.doesNotMatch(logText, new RegExp(secretPassword), "kein Passwort im Log");
  assert.doesNotMatch(logText, new RegExp(KUNDE_EMAIL), "keine Empfaengeradresse im Log");

  const auditText = audit.records.map((r) => `${r.action} ${r.detail ?? ""}`).join("\n");
  assert.doesNotMatch(auditText, new RegExp(secretPassword), "kein Passwort im Audit-Detail");
  assert.doesNotMatch(auditText, new RegExp(KUNDE_EMAIL), "keine Empfaengeradresse im Audit-Detail");
});

const ACCOUNT_EMAIL = KUENDIGUNG.mail;
const TENANT_M = KUENDIGUNG.tenant;
const laufendesAbo = () => gekuendigtesAbo({ kuendigungZumEnde: false });

function portalKuendigung(h) {
  h.setzeAbos([gekuendigtesAbo()]);
  return h.sende(aboGeaendert(gekuendigtesAbo()));
}

function portalRuecknahme(h) {
  h.setzeAbos([laufendesAbo()]);
  return h.sende(aboGeaendert(laufendesAbo()));
}

function sweepWith(h, mailer) {
  return runCancellationMailSweep({
    store: h.store, mailer, accounts: makeAccounts(h.runner), config: fakeConfig(), auditStore: makeAuditStore(h.runner), logger: fakeLogger(),
  });
}

test("Integration: Kuendigung im Kundenportal, die Stripe-Meldung loest den Versand mit der echten Kontoadresse aus", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    assert.equal((await portalKuendigung(h)).status, 200);

    const { mails } = h.anbieter;
    assert.equal(mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt genau eine Bestätigung");
    const [mail] = mails;
    assert.deepEqual(mail.to, [ACCOUNT_EMAIL], "die ECHTE, ueber accounts.accountByTenant gelesene Adresse");
    assert.equal(mail.subject, "Bestätigung deiner Kündigung", "Sprache de am Abo ergibt deutschen Betreff in du-Form");
    assert.match(mail.text, /Starter/);
    assert.ok(mail.text.includes(wirkungsdatum("de-DE")));

    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, false, "Vermerk erledigt");
  });
});

test("Integration: SMTP nicht konfiguriert (kein Mailer) -> Kuendigung bleibt gueltig, Vermerk offen", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()], ohneMailer: true }, async (h) => {
    assert.equal((await portalKuendigung(h)).status, 200, "die Stripe-Meldung scheitert NIE an der Mail");
    assert.equal((await h.store.tenantSubscription(TENANT_M)).cancelAtPeriodEnd, true, "Kuendigung ist gueltig");
    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, true, "Bestaetigung bleibt offen vermerkt");
  });
});

test("Fortsetzen nach Kuendigung ohne Mailer: der naechste Sweep verschickt keine Kuendigungsbestaetigung", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()], ohneMailer: true }, async (h) => {
    assert.equal((await portalKuendigung(h)).status, 200);
    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, true, "Vermerk offen nach Kuendigung");
    assert.equal((await portalRuecknahme(h)).status, 200);
    assert.equal((await h.store.tenantSubscription(TENANT_M)).cancelAtPeriodEnd, false);

    const mailer = successfulMailer();
    await sweepWith(h, mailer);

    assert.equal(mailer.calls.length, 0, "Kündigungsbestätigung nach Rücknahme der Kündigung verschickt");
    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, true, "Vermerk bleibt offen");

    await runCancellationMailSweep({
      store: h.store, mailer, accounts: makeAccounts(h.runner), config: fakeConfig(), auditStore: makeAuditStore(h.runner),
      logger: fakeLogger(),
    });
    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, true, "direkter Versuch meldet den Vermerk als offen");
    assert.equal(mailer.calls.length, 0, "auch der direkte Versuch verschickt nichts");
  });
});

test("[NIE1] Kuendigung ohne Mailer, Sweep ohne Fortsetzen: genau eine Bestaetigung an die Kontoadresse, Vermerk erledigt", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()], ohneMailer: true }, async (h) => {
    assert.equal((await portalKuendigung(h)).status, 200);
    const mailer = successfulMailer();
    await sweepWith(h, mailer);

    assert.equal(mailer.calls.length, 1, "der Sweep verschickt die offene Bestätigung genau einmal");
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
    assert.equal((await h.store.cancellationMailPending(TENANT_M)).pending, false, "Vermerk erledigt");
  });
});

test("[NIE2] Kuendigen, Fortsetzen, erneut Kuendigen ohne Mailer: der Sweep verschickt genau eine Bestaetigung", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()], ohneMailer: true }, async (h) => {
    for (const schritt of [portalKuendigung, portalRuecknahme, portalKuendigung]) {
      assert.equal((await schritt(h)).status, 200, schritt.name);
    }
    const mailer = successfulMailer();
    await sweepWith(h, mailer);

    assert.equal(mailer.calls.length, 1, "der Sweep verschickt die offene Bestätigung genau einmal");
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
  });
});

test("[NIE3] veraltetes Stripe-Ereignis cancel_at_period_end false, dann true: zusammen genau eine Bestaetigung", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()], ohneMailer: true }, async (h) => {
    assert.equal((await portalKuendigung(h)).status, 200);
    const mailer = successfulMailer();

    assert.equal((await portalRuecknahme(h)).status, 200);
    assert.equal((await h.store.tenantSubscription(TENANT_M)).cancelAtPeriodEnd, false);
    await sweepWith(h, mailer);
    assert.equal((await portalKuendigung(h)).status, 200);
    assert.equal((await h.store.tenantSubscription(TENANT_M)).cancelAtPeriodEnd, true);
    await sweepWith(h, mailer);

    assert.equal(mailer.calls.length, 1, "der Sweep verschickt die offene Bestätigung genau einmal");
    assert.equal(mailer.calls[0].to, ACCOUNT_EMAIL);
  });
});

const H4A_TENANT = "t_h4a";

function h4aSammler() {
  const lines = [];
  return { lines, warn: (m) => lines.push(String(m)), log: () => {} };
}

function h4aMailStore(erledigt = []) {
  return mitAboGelesen({
    tenantsPendingCancellationMail: () => [{ id: H4A_TENANT }],
    cancellationMailPending: () => ({ pending: true, receivedAt: "2026-08-12T10:15:00.000Z" }),
    tenantSubscription: () => ({ planSlug: "starter", currentPeriodEnd: 1896134400 }),
    setCancellationMailPending: (tenantId, patch) => {
      if (patch?.pending === false) erledigt.push(tenantId);
      return null;
    },
  });
}

async function h4aSendeMitFehler(fehler) {
  const logger = h4aSammler();
  await runCancellationMailSweep({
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
  const erledigt = [];
  const store = {
    tenantsPendingCancellationMail: () => [{ id: H4A_TENANT }],
    cancellationMailPending: () => {
      throw "kaputt";
    },
    setCancellationMailPending: (tenantId) => void erledigt.push(tenantId),
  };
  await runCancellationMailSweep({
    store,
    mailer: null,
    accounts: {},
    config: {},
    logger,
  });
  assert.deepEqual(erledigt, [], "der Vermerk bleibt offen");
  assert.match(logger.lines.join("\n"), /Aufraeumen fehlgeschlagen tenant=t_h4a: kaputt$/);
});


test("h4a: ohne eigenen Audit-Speicher läuft die Mail ohne SMTP sauber durch und bleibt offen", async () => {
  const logger = h4aSammler();
  const erledigt = [];
  await runCancellationMailSweep({
    store: h4aMailStore(erledigt),
    mailer: null,
    accounts: {},
    config: {},
    logger,
  });
  assert.deepEqual(erledigt, [], "der Vermerk bleibt offen");
  assert.equal(logger.lines.length, 1);
  assert.match(logger.lines[0], /SMTP nicht konfiguriert - Bestaetigung offen tenant=t_h4a$/);
});
