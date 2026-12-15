import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { makeAuditStore } from "../../src/audit-store.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { MAX_NEWSLETTER_RECIPIENTS } from "../../src/newsletter-recipients.ts";

const SECRET = "newsletter-recipients-web-secret-0123456789";
const SUB = "sub-nlr-a";
const TENANT = "t_sub-nlr-a";

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

function makeAuditSpy() {
  const calls = [];
  const fn = (action, _req, details = "") => calls.push({ action, details });
  fn.calls = calls;
  return fn;
}

async function seedActiveTenant(store, accounts) {
  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "NLR" });
  const t = s.tenants.find((x) => x.id === TENANT);
  t.status = "active";
  t.idpSubject = SUB;
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "kunde@example.test" });
  await accounts.setStatus(TENANT, "active");
}

function fakeMailer() {
  const sent = [];
  return { sent, sendMail: async (p) => sent.push(p) };
}

async function setup({ mailer = fakeMailer() } = {}) {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const auditStore = makeAuditStore(runner);

  await seedActiveTenant(store, accounts);
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const audit = makeAuditSpy();
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit,
      config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://hermes.example.test" }),
      billing: {},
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
    db,
    audit,
    mailer,
    cookie: cookieFor(sessionId),
    recordOf: () => store.load().tenants.find((x) => x.id === TENANT),
    close: () => new Promise((r) => server.close(r)),
  };
}

const addRecipient = (s, email, cookie = s.cookie) =>
  request("POST", `${s.base}/api/self-service/newsletter-recipients`, { cookie, body: { email } });
const removeRecipient = (s, email, cookie = s.cookie) =>
  request("DELETE", `${s.base}/api/self-service/newsletter-recipients`, { cookie, body: { email } });
const getState = (s, cookie = s.cookie) => request("GET", `${s.base}/api/self-service/state`, { cookie });
const confirmToken = (s, token, zusatz = "") =>
  request("GET", `${s.base}/newsletter/confirm?token=${token}${zusatz}`);
const unsubscribeToken = (s, token, zusatz = "") =>
  request("GET", `${s.base}/newsletter/unsubscribe?token=${token}${zusatz}`);
const DEUTSCH = "&sprache=de";

async function auditRows(s, action) {
  const { rows } = await s.db.query(`SELECT action, tenant_id, detail FROM audit_log WHERE action=$1`, [action]);
  return rows;
}

function confirmUrlFromMail(mail) {
  return mail.text.match(/https:\/\/hermes\.example\.test\/newsletter\/confirm\?token=([a-f0-9]+)/)[1];
}

test("(a) Add -> 200, pending im Store + in GET /state, Bestaetigungs-Mail ausgeloest (kein Token in der Antwort)", async () => {
  const s = await setup();
  try {
    const res = await addRecipient(s, "freund@example.test");
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, status: "pending" });

    const record = s.recordOf();
    assert.equal(record.newsletterRecipients.length, 1);
    assert.equal(record.newsletterRecipients[0].status, "pending");

    const stateRes = await getState(s);
    const stateBody = JSON.parse(stateRes.body);
    assert.deepEqual(stateBody.newsletterRecipients, [
      { email: "freund@example.test", status: "pending", createdAt: record.newsletterRecipients[0].createdAt },
    ]);
    assert.equal("tokenHash" in stateBody.newsletterRecipients[0], false);

    assert.equal(s.mailer.sent.length, 1, "Bestaetigungs-Mail ausgeloest");
    assert.equal(s.mailer.sent[0].to, "freund@example.test");
    assert.match(s.mailer.sent[0].text, /newsletter\/confirm\?token=/);
  } finally {
    await s.close();
  }
});

test("(b) ungueltiges Format -> 400 error=invalid_format, kein Write, kein Mail-Versand", async () => {
  const s = await setup();
  try {
    const res = await addRecipient(s, "keine-email");
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "invalid_format" });
    assert.equal((s.recordOf().newsletterRecipients ?? []).length, 0);
    assert.equal(s.mailer.sent.length, 0);
  } finally {
    await s.close();
  }
});

test("(c) Duplikat gegen die Konto-Adresse -> 400 error=duplicate", async () => {
  const s = await setup();
  try {
    const res = await addRecipient(s, "kunde@example.test");
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "duplicate" });
  } finally {
    await s.close();
  }
});

test("(d) Duplikat gegen bestehenden Eintrag -> 400 error=duplicate", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const res = await addRecipient(s, "Freund@Example.Test");
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "duplicate" });
  } finally {
    await s.close();
  }
});

test(`(e) Cap (${MAX_NEWSLETTER_RECIPIENTS}) erreicht -> 400 error=cap_reached`, async () => {
  const s = await setup();
  try {
    for (let i = 0; i < MAX_NEWSLETTER_RECIPIENTS; i++) {
      const r = await addRecipient(s, `person${i}@example.test`);
      assert.equal(r.status, 200, `Eintrag ${i} sollte noch durchgehen`);
    }
    const res = await addRecipient(s, "einer-zu-viel@example.test");
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "cap_reached" });
  } finally {
    await s.close();
  }
});

test("(q) Audit: Zusage traegt den Adress-Fingerabdruck, Ablehnung nennt den Grund in Spur und Antwort", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const abgelehnt = await addRecipient(s, "freund@example.test");
    await removeRecipient(s, "freund@example.test");

    assert.deepEqual(JSON.parse(abgelehnt.body), { error: "duplicate" });
    const { calls } = s.audit;
    assert.deepEqual(
      calls.filter((c) => c.action === "self_service_newsletter_recipient_add").map((c) => c.details),
      ["outcome=pending", "outcome=rejected reason=duplicate"],
    );
    const [zugefuegt] = await auditRows(s, "self_service_newsletter_recipient_added");
    const [entfernt] = await auditRows(s, "self_service_newsletter_recipient_removed");
    assert.match(zugefuegt.detail, /^email_fp=[0-9a-f]+$/);
    assert.equal(entfernt.detail, `${zugefuegt.detail} changed=true`);
  } finally {
    await s.close();
  }
});

test("(f) kein Session-Cookie -> 401, kein Write", async () => {
  const s = await setup();
  try {
    const res = await request("POST", `${s.base}/api/self-service/newsletter-recipients`, {
      body: { email: "freund@example.test" },
    });
    assert.equal(res.status, 401);
    assert.equal((s.recordOf().newsletterRecipients ?? []).length, 0);
  } finally {
    await s.close();
  }
});

test("(g) Remove -> 200 removed=true, idempotent (zweiter Versuch -> removed=false)", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const res = await removeRecipient(s, "freund@example.test");
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, removed: true });
    assert.equal((s.recordOf().newsletterRecipients ?? []).length, 0);

    const second = await removeRecipient(s, "freund@example.test");
    assert.deepEqual(JSON.parse(second.body), { ok: true, removed: false });
  } finally {
    await s.close();
  }
});

test("(h) Confirm mit gueltigem Token -> 200 HTML, Eintrag confirmed, durabler PII-freier Audit-Nachweis", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const token = confirmUrlFromMail(s.mailer.sent[0]);

    const res = await confirmToken(s, token, DEUTSCH);
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.body, /best.tigt/i);

    const record = s.recordOf();
    assert.equal(record.newsletterRecipients[0].status, "confirmed");
    assert.ok(record.newsletterRecipients[0].confirmedAt);

    const rows = await auditRows(s, "newsletter_recipient_confirmed");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tenant_id, TENANT);
    assert.doesNotMatch(rows[0].detail, /freund@example\.test/, "keine Klartext-Adresse im Audit-Detail");
  } finally {
    await s.close();
  }
});

test("(i) Confirm mit falschem Token -> 400, neutrale Fehlseite, KEIN Zustandswechsel", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const res = await confirmToken(s, "komplett-falscher-token", DEUTSCH);
    assert.equal(res.status, 400);
    assert.match(res.body, /ung.ltig/i);
    assert.equal(s.recordOf().newsletterRecipients[0].status, "pending", "kein Zustandswechsel");
  } finally {
    await s.close();
  }
});

test("(j) Confirm ohne Token-Query -> 400, neutrale Seite (kein Crash)", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/newsletter/confirm`);
    assert.equal(res.status, 400);
  } finally {
    await s.close();
  }
});

test("(k) Unsubscribe entfernt den Eintrag (auch bereits bestaetigt), idempotent", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const confirmLink = confirmUrlFromMail(s.mailer.sent[0]);
    await confirmToken(s, confirmLink);

    const unsubToken = s.recordOf().newsletterRecipients[0].unsubToken;
    const res = await unsubscribeToken(s, unsubToken, DEUTSCH);
    assert.equal(res.status, 200);
    assert.match(res.body, /abgemeldet/i);
    assert.equal((s.recordOf().newsletterRecipients ?? []).length, 0);

    const second = await unsubscribeToken(s, unsubToken);
    assert.equal(second.status, 400, "idempotent - zweiter Versuch findet nichts mehr");

    const rows = await auditRows(s, "newsletter_recipient_unsubscribed");
    assert.equal(rows.length, 1, "GENAU EIN durabler Nachweis fuer die eine erfolgreiche Abmeldung");
  } finally {
    await s.close();
  }
});

test("(l) Newsletter-Zusatzempfaenger NIE in settings (H4)", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const settings = s.store.load().settings[TENANT] || {};
    assert.equal("newsletterRecipients" in settings, false);
  } finally {
    await s.close();
  }
});

test("(m) Confirm und Unsubscribe: token leer, doppelt oder als Objekt -> 400, kein Zustandswechsel", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const gueltig = confirmUrlFromMail(s.mailer.sent[0]);
    const { unsubToken } = s.recordOf().newsletterRecipients[0];
    const tabelle = [
      ["leer", "token="],
      ["doppelt", `token=${gueltig}&token=${gueltig}`],
      ["Objekt", `token[a]=${gueltig}`],
    ];
    for (const [fall, abfrage] of tabelle) {
      const confirm = await request("GET", `${s.base}/newsletter/confirm?${abfrage}`);
      assert.equal(confirm.status, 400, `confirm ${fall}`);
      const abmelden = await request("GET", `${s.base}/newsletter/unsubscribe?${abfrage.replace(gueltig, unsubToken)}`);
      assert.equal(abmelden.status, 400, `unsubscribe ${fall}`);
    }
    const [empfaenger] = s.recordOf().newsletterRecipients;
    assert.equal(empfaenger.status, "pending", "kein Zustandswechsel");
    assert.equal((await confirmToken(s, gueltig)).status, 200, "gueltiger Token bestaetigt weiter");
  } finally {
    await s.close();
  }
});

test("(n) Unsubscribe ohne Text-Token (fehlend oder als Objekt) meldet niemanden ab, auch nicht den mit dem Platzhalter-Token", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "freund@example.test");
    const platzhalter = ["Stryker", "was", "here!"].join(" ");
    const [empfaenger] = s.recordOf().newsletterRecipients;
    empfaenger.unsubToken = platzhalter;
    for (const abfrage of ["", "token[a]=x", "token[]=x"]) {
      const res = await request("GET", `${s.base}/newsletter/unsubscribe?${abfrage}`);
      assert.equal(res.status, 400, `unsubscribe '${abfrage}'`);
    }
    assert.equal(s.recordOf().newsletterRecipients.length, 1, "Empfaenger bleibt eingetragen");
    assert.equal((await unsubscribeToken(s, encodeURIComponent(platzhalter))).status, 200, "echter Token meldet weiter ab");
  } finally {
    await s.close();
  }
});

test("(o) Add: email als Zahl, Objekt oder fehlend -> 400 invalid_format, kein Write, keine Mail", async () => {
  const s = await setup();
  try {
    for (const email of [42, { adresse: "a@b.de" }, undefined]) {
      const res = await addRecipient(s, email);
      assert.equal(res.status, 400);
      assert.deepEqual(JSON.parse(res.body), { error: "invalid_format" });
    }
    assert.equal((s.recordOf().newsletterRecipients ?? []).length, 0);
    assert.equal(s.mailer.sent.length, 0);
  } finally {
    await s.close();
  }
});

test("(p) Remove: email als Zahl oder Objekt entfernt niemanden, Antwort 200 removed=false", async () => {
  const s = await setup();
  try {
    await addRecipient(s, "zusatz@kunde.de");
    for (const email of [42, { adresse: "zusatz@kunde.de" }]) {
      const res = await removeRecipient(s, email);
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(res.body).removed, false);
    }
    assert.equal(s.recordOf().newsletterRecipients.length, 1);
  } finally {
    await s.close();
  }
});

test("(r) Audit-Schreibfehler: die Zusage bleibt 200, das Log nennt nur die Fehlerart", async (t) => {
  const s = await setup();
  try {
    const fehlschlaege = [new TypeError("geheimer-fehlertext"), "geheimer-rohtext"];
    const abfrage = Object.getPrototypeOf(s.db).query;
    t.mock.method(s.db, "query", function (sql, parameter) {
      return parameter?.[2] === "self_service_newsletter_recipient_added"
        ? Promise.reject(fehlschlaege.shift())
        : abfrage.call(this, sql, parameter);
    });
    const zeilen = [];
    t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));

    for (const email of ["freund@example.test", "freundin@example.test"]) {
      const res = await addRecipient(s, email);
      assert.equal(res.status, 200);
      assert.deepEqual(JSON.parse(res.body), { ok: true, status: "pending" });
    }

    assert.deepEqual(
      zeilen.filter((zeile) => zeile.includes("newsletter-recipients audit")),
      [
        "self-service newsletter-recipients audit write failed: art=TypeError",
        "self-service newsletter-recipients audit write failed: art=string",
      ],
    );
  } finally {
    await s.close();
  }
});
