import { after, test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { localeFor } from "../../src/i18n/locales.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "seiten-ohne-anruf-web-secret-0123456789";
const SUB = "sub-soa-a";
const TENANT = "t_sub-soa-a";

async function setup() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await legeMandantAn(store, TENANT, { status: "active", idpSubject: SUB, ownerName: "Kunde SOA", firstName: "Kunde" });
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "kunde@example.test" });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });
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
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

const seite = await setup();
after(() => seite.close());

for (const [fall, abfrage, language, formatLocale] of [
  ["ohne Sprachangabe", "", "en", "en-GB"],
  ["mit sprache=de", "?sprache=de", "de", "de-DE"],
  ["mit sprache=fr", "?sprache=fr", "fr", "fr-FR"],
  ["mit unbekannter Sprache", "?sprache=xx", "en", "en-GB"],
  ["mit doppelter Sprachangabe", "?sprache=de&sprache=fr", "en", "en-GB"],
]) {
  test(`Kontoseite ${fall}: der Zustand kommt in der Sprache ${language} mit dem Datumsformat ${formatLocale}`, async () => {
    const antwort = await request("GET", `${seite.base}/api/self-service/state${abfrage}`, { cookie: seite.cookie });
    assert.equal(antwort.status, 200);
    const body = JSON.parse(antwort.body);
    assert.deepEqual({ language: body.language, formatLocale: body.formatLocale }, { language, formatLocale });
  });
}

test("Seite ohne Anruf: eine Begrüßung ohne Hinweis liest der Speicher mit dem englischen Pflichtsatz vorn", async () => {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, "t_es");
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ('t_es', 'Hermes', 'Hola, soy Hermes.', false, false, false, false, false)`,
  );
  const geoeffnet = makePgStore(runner);
  await geoeffnet.init();
  const { greeting } = (await geoeffnet.kunde("t_es")).settings;
  assert.ok(greeting.startsWith(localeFor("en").inboundNotice), `ohne Sprache steht der englische Hinweis vorn: ${greeting}`);
});
