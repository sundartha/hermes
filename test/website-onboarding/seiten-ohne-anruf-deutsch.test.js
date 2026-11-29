import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { makeAuditStore } from "../../src/audit-store.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { backfillGreetingNotices } from "../../src/store/greeting-notice-migration.js";
import { INBOUND_NOTICES } from "../../src/i18n/inbound-notice.ts";
import { localeFor } from "../../src/i18n/locales.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "seiten-ohne-anruf-web-secret-0123456789";
const SUB = "sub-soa-a";
const TENANT = "t_sub-soa-a";

async function setup() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "SOA" });
  const t = s.tenants.find((x) => x.id === TENANT);
  t.status = "active";
  t.idpSubject = SUB;
  t.defaultLanguage = "es";
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "kunde@example.test" });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });
  const sent = [];
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://hermes.example.test" }),
      billing: {},
      accounts,
      provision: async () => {},
      auditStore: makeAuditStore(runner),
      mailer: { sendMail: async (p) => sent.push(p) },
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    sent,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`,
    recordOf: () => store.load().tenants.find((x) => x.id === TENANT),
    close: () => new Promise((r) => server.close(r)),
  };
}

const de = localeFor("de");
const es = localeFor("es");
const deNewsletter = de.newsletter;

test("Seite ohne Anruf: Self-Service-Zustand eines Mandanten mit altem defaultLanguage=es ist deutsch", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
    const body = JSON.parse(res.body);
    assert.equal(body.language, "de");
    assert.equal(body.formatLocale, de.dateLocale);
  } finally {
    await s.close();
  }
});

test("Seite ohne Anruf: Newsletter-Bestaetigungsmail, Bestaetigungs- und Abmeldeseite sind deutsch", async () => {
  assert.notEqual(deNewsletter.confirmedPageTitle, es.newsletter.confirmedPageTitle);
  const s = await setup();
  try {
    await request("POST", `${s.base}/api/self-service/newsletter-recipients`, {
      cookie: s.cookie,
      body: { email: "freund@example.test" },
    });
    const [mail] = s.sent;
    assert.equal(mail.subject, deNewsletter.confirmMailSubject);
    const token = mail.text.match(/newsletter\/confirm\?token=([a-f0-9]+)/)[1];
    const confirmed = await request("GET", `${s.base}/newsletter/confirm?token=${token}`);
    assert.match(confirmed.body, /<html lang="de">/);
    assert.ok(confirmed.body.includes(deNewsletter.confirmedPageTitle));
    const [empfaenger] = s.recordOf().newsletterRecipients;
    const unsubToken = empfaenger.unsubToken;
    const unsub = await request("GET", `${s.base}/newsletter/unsubscribe?token=${unsubToken}`);
    assert.match(unsub.body, /<html lang="de">/);
    assert.ok(unsub.body.includes(deNewsletter.unsubscribedPageTitle));
  } finally {
    await s.close();
  }
});

test("Seite ohne Anruf: Eroeffnungs-Migration setzt den deutschen Pflichtsatz, auch bei altem defaultLanguage=es", () => {
  const state = {
    settings: { t: { greeting: "Hola, soy Hermes." } },
    numbers: [],
    tenants: [{ id: "t", defaultLanguage: "es" }],
  };
  assert.deepEqual(backfillGreetingNotices(state), ["t"]);
  const { greeting } = state.settings.t;
  assert.ok(greeting.startsWith(INBOUND_NOTICES.de));
});

test("Seite ohne Anruf: Fehlerseiten bei ungueltigem Newsletter-Token sind deutsch", async () => {
  const s = await setup();
  try {
    for (const pfad of ["confirm", "unsubscribe"]) {
      const res = await request("GET", `${s.base}/newsletter/${pfad}?token=${"0".repeat(64)}`);
      assert.equal(res.status, 400);
      assert.match(res.body, /<html lang="de">/);
      assert.ok(res.body.includes(deNewsletter.invalidPageTitle));
    }
  } finally {
    await s.close();
  }
});
