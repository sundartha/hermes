import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAuditStore } from "../../src/audit-store.js";
import { runCancellationMailSweep } from "../../src/billing/cancellation-mail.ts";
import * as ops from "../../src/store/state-ops.js";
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

const SECRET = "kuendigung-sprache-web-secret-0123456789";
const SUB = "sub-kuendigung-sprache";
const TENANT = "t_sub-kuendigung-sprache";
const ACCOUNT_EMAIL = "kunde@kuendigung-sprache.invalid";
const PUBLIC_URL = "https://kuendigung-sprache.example";
const PLAN_SLUG = "starter";
const PLAN_NAME = "Starter";
const ALTES_PERIODENENDE = 1893456000;
const NEUES_PERIODENENDE = 1896134400;
const MS_PER_SECOND = 1000;
const HTTP_OK = 200;
const SITZUNG_S = 3600;
const VERMERK_AUS_ALTER_ZEIT = "2026-08-12T10:15:00.000Z";

const BETREFF_DEUTSCH = "Bestätigung deiner Kündigung";
const BETREFF_ENGLISCH = "Confirmation of your cancellation";
const SIEZEN = /\b(Sie|Ihre|Ihrer|Ihr)\b/;

const SPRACHE_SQL = "SELECT cancellation_mail_language FROM tenant WHERE id = $1";

function wirkungsdatum(locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(
    new Date(NEUES_PERIODENENDE * MS_PER_SECOND),
  );
}

function abrechnung() {
  return {
    scheduleCancellation: async (params) => ({
      subscriptionId: params.subscriptionId,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: NEUES_PERIODENENDE,
    }),
  };
}

function sammelnderMailer({ ersterVersuchScheitert = false } = {}) {
  const mails = [];
  let versuche = 0;
  return {
    mails,
    sendMail: async (mail) => {
      versuche++;
      if (ersterVersuchScheitert && versuche === 1) throw new Error("connect ECONNREFUSED 127.0.0.1:465");
      mails.push(mail);
    },
  };
}

async function aufbau(t, { mailer }) {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const auditStore = makeAuditStore(runner);
  const zustand = store.load();
  ops.registerTenant(zustand, TENANT, { firstName: "Kunde", lastName: "Sprache" });
  zustand.tenants.find((x) => x.id === TENANT).idpSubject = SUB;
  await accounts.upsertOnFirstLogin({ sub: SUB, email: ACCOUNT_EMAIL });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_S });
  store.setTenantSubscription(TENANT, {
    subscriptionId: "sub_kuendigung_sprache",
    planSlug: PLAN_SLUG,
    currentPeriodEnd: ALTES_PERIODENENDE,
  });
  const config = withConfigNamespaces({ paymentEnabled: true, publicUrl: PUBLIC_URL });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuth({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config,
      billing: abrechnung(),
      accounts,
      provision: async () => {},
      auditStore,
      mailer,
    }),
  );
  const server = await new Promise((fertig) => {
    const sv = app.listen(0, "127.0.0.1", () => fertig(sv));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`;
  return {
    store,
    kuendigen: (body) => request("POST", `${base}/api/self-service/billing/cancel`, { cookie, body }),
    nachversand: (nachversandMailer) =>
      runCancellationMailSweep({
        store,
        mailer: nachversandMailer,
        accounts,
        config,
        auditStore,
        logger: { log: () => {}, warn: () => {} },
      }),
    spracheInDatenbank: async () => {
      await store.drainFlushes();
      const { rows } = await db.query(SPRACHE_SQL, [TENANT]).catch(() => ({ rows: [{}] }));
      return rows[0]?.cancellation_mail_language;
    },
  };
}

function pruefeEnglischeMail(mail) {
  assert.equal(mail.subject, BETREFF_ENGLISCH, "englische Seite oder keine gültige Angabe ergibt englischen Betreff");
  assert.ok(mail.text.includes(`Cancelled contract: ${PLAN_NAME}`), "englischer Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("en-GB")), "Wirkungsdatum im Format en-GB");
}

function pruefeDeutscheMail(mail) {
  assert.equal(mail.subject, BETREFF_DEUTSCH, "deutsche Seite ergibt deutschen Betreff in du-Form");
  assert.ok(mail.text.includes(`Gekündigter Vertrag: ${PLAN_NAME}`), "deutscher Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("de-DE")), "Wirkungsdatum im Format de-DE");
  assert.doesNotMatch(mail.text, SIEZEN, "die deutsche Mail duzt");
}

test("Kündigung auf der englischen Seite: die Bestätigung kommt sofort englisch", async (t) => {
  const mailer = sammelnderMailer();
  const hermes = await aufbau(t, { mailer });

  const antwort = await hermes.kuendigen({ sprache: "en" });

  assert.equal(antwort.status, HTTP_OK);
  assert.equal(mailer.mails.length, 1);
  pruefeEnglischeMail(mailer.mails[0]);
});

test("Kündigung auf der deutschen Seite: die Bestätigung kommt sofort deutsch und duzt", async (t) => {
  const mailer = sammelnderMailer();
  const hermes = await aufbau(t, { mailer });

  const antwort = await hermes.kuendigen({ sprache: "de" });

  assert.equal(antwort.status, HTTP_OK);
  assert.equal(mailer.mails.length, 1);
  pruefeDeutscheMail(mailer.mails[0]);
});

const KEINE_GUELTIGE_SPRACHE = [
  ["ohne Körper", undefined],
  ["ohne sprache", {}],
  ["mit fr", { sprache: "fr" }],
  ["mit einer Zahl", { sprache: 7 }],
  ["mit einem Objekt", { sprache: { wert: "de" } }],
];

for (const [fall, body] of KEINE_GUELTIGE_SPRACHE) {
  test(`Kündigung ${fall}: die Kündigung gilt, die Bestätigung kommt englisch`, async (t) => {
    const mailer = sammelnderMailer();
    const hermes = await aufbau(t, { mailer });

    const antwort = await hermes.kuendigen(body);

    assert.equal(antwort.status, HTTP_OK, "die Kündigung scheitert nie an der Sprachangabe");
    assert.equal(JSON.parse(antwort.body).cancelAtPeriodEnd, true);
    assert.equal(hermes.store.tenantSubscription(TENANT).cancelAtPeriodEnd, true, "Kündigung ist vermerkt");
    assert.equal(mailer.mails.length, 1);
    pruefeEnglischeMail(mailer.mails[0]);
  });
}

const NACHVERSAND = [
  ["de", pruefeDeutscheMail],
  ["en", pruefeEnglischeMail],
];

for (const [sprache, pruefeMail] of NACHVERSAND) {
  test(`Nachversand nach gescheitertem ersten Versand: die Sprache "${sprache}" steht am offenen Auftrag und verfällt nach dem Versand`, async (t) => {
    const mailer = sammelnderMailer({ ersterVersuchScheitert: true });
    const hermes = await aufbau(t, { mailer });

    assert.equal((await hermes.kuendigen({ sprache })).status, HTTP_OK);
    assert.equal(mailer.mails.length, 0, "der erste Versand ist gescheitert");
    assert.equal(hermes.store.cancellationMailPending(TENANT).pending, true, "der Versandauftrag bleibt offen");
    assert.equal(await hermes.spracheInDatenbank(), sprache, "solange der Versand offen ist, steht die Sprache am Mandanten");

    await hermes.nachversand(mailer);

    assert.equal(mailer.mails.length, 1, "der Nachversand hat die Bestätigung verschickt");
    pruefeMail(mailer.mails[0]);
    const vermerk = hermes.store.cancellationMailPending(TENANT);
    assert.deepEqual(
      { pending: vermerk.pending, sprache: vermerk.sprache },
      { pending: false, sprache: null },
      "nach dem Versand ist der Auftrag erledigt und die Sprache gelöscht",
    );
    assert.equal(await hermes.spracheInDatenbank(), null, "nach dem Versand steht keine Sprache mehr in der Datenbank");
  });
}

test("Nachversand eines alten offenen Vermerks ohne Sprache: die Bestätigung kommt englisch", async (t) => {
  const hermes = await aufbau(t, { mailer: null });
  hermes.store.setTenantSubscription(TENANT, { cancelAtPeriodEnd: true, currentPeriodEnd: NEUES_PERIODENENDE });
  hermes.store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT });
  const mailer = sammelnderMailer();

  await hermes.nachversand(mailer);

  assert.equal(mailer.mails.length, 1);
  pruefeEnglischeMail(mailer.mails[0]);
});
