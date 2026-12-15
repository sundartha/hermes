import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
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
  const t = { id: TENANT, status: "active", idpSubject: SUB, defaultLanguage: "es", ownerName: "Kunde SOA", firstName: "Kunde" };
  s.tenants.push(t);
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

const zustand = async (s, abfrage) =>
  JSON.parse((await request("GET", `${s.base}/api/self-service/state${abfrage}`, { cookie: s.cookie })).body);

test("Seite ohne Anruf: Self-Service-Zustand ohne Sprache ist englisch, auch bei altem defaultLanguage=es", async () => {
  const s = await setup();
  try {
    const body = await zustand(s, "");
    assert.equal(body.language, "en", "ohne Abfrage sprache gilt der Rueckfall Englisch");
    assert.equal(body.formatLocale, localeFor("en").dateLocale);
  } finally {
    await s.close();
  }
});

test("Seite ohne Anruf: Self-Service-Zustand folgt der Abfrage sprache, unbekannte Sprache wird Englisch", async () => {
  const s = await setup();
  try {
    for (const [abfrage, erwartet] of [
      ["?sprache=de", "de"],
      ["?sprache=fr", "fr"],
      ["?sprache=en", "en"],
      ["?sprache=xx", "en"],
    ]) {
      const body = await zustand(s, abfrage);
      assert.equal(body.language, erwartet, `${abfrage}: Sprache der Seite`);
      assert.equal(body.formatLocale, localeFor(erwartet).dateLocale, `${abfrage}: Datumsformat der Seite`);
    }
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
      body: { email: "freund@example.test", sprache: "de" },
    });
    const [mail] = s.sent;
    assert.equal(mail.subject, deNewsletter.confirmMailSubject);
    const token = mail.text.match(/newsletter\/confirm\?token=([a-f0-9]+)/)[1];
    assert.ok(
      mail.text.includes(`/newsletter/confirm?token=${token}&sprache=de`),
      "der Bestätigungslink trägt die Sprache der Seite",
    );
    const confirmed = await request("GET", `${s.base}/newsletter/confirm?token=${token}&sprache=de`);
    assert.match(confirmed.body, /<html lang="de">/);
    assert.ok(confirmed.body.includes(deNewsletter.confirmedPageTitle));
    const [empfaenger] = s.recordOf().newsletterRecipients;
    const unsubToken = empfaenger.unsubToken;
    const unsub = await request("GET", `${s.base}/newsletter/unsubscribe?token=${unsubToken}&sprache=de`);
    assert.match(unsub.body, /<html lang="de">/);
    assert.ok(unsub.body.includes(deNewsletter.unsubscribedPageTitle));
  } finally {
    await s.close();
  }
});

test("Seite ohne Anruf: Eroeffnungs-Migration setzt den englischen Pflichtsatz, auch bei altem defaultLanguage=es", async () => {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, "t_es");
  await db.query(`UPDATE tenant SET default_language = 'es' WHERE id = 't_es'`);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ('t_es', 'Hermes', 'Hola, soy Hermes.', false, false, false, false, false)`,
  );
  const geoeffnet = makePgStore(runner);
  await geoeffnet.init();
  const { greeting } = geoeffnet.load().settings.t_es;
  assert.ok(greeting.startsWith(localeFor("en").inboundNotice), `ohne Sprache steht der englische Hinweis vorn: ${greeting}`);
});

test("Seite ohne Anruf: Fehlerseiten bei ungueltigem Newsletter-Token sind deutsch", async () => {
  const s = await setup();
  try {
    for (const pfad of ["confirm", "unsubscribe"]) {
      const res = await request("GET", `${s.base}/newsletter/${pfad}?token=${"0".repeat(64)}&sprache=de`);
      assert.equal(res.status, 400);
      assert.match(res.body, /<html lang="de">/);
      assert.ok(res.body.includes(deNewsletter.invalidPageTitle));
    }
  } finally {
    await s.close();
  }
});

test("Seite ohne Anruf: Self-Service-Zustand mit doppelter Sprachangabe ist englisch und scheitert nicht", async () => {
  const s = await setup();
  try {
    for (const abfrage of ["?sprache=de&sprache=fr", "?sprache=de&sprache=de"]) {
      const res = await request("GET", `${s.base}/api/self-service/state${abfrage}`, { cookie: s.cookie });
      assert.equal(res.status, 200, `${abfrage}: die Kontoseite laedt trotz doppelter Sprachangabe`);
      const body = JSON.parse(res.body);
      assert.equal(body.language, "en", `${abfrage}: eine Liste ist keine Sprache, es gilt Englisch`);
      assert.equal(body.formatLocale, localeFor("en").dateLocale, `${abfrage}: englisches Datumsformat`);
    }
  } finally {
    await s.close();
  }
});
