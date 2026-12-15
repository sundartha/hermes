import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { localeFor } from "../../src/i18n/locales.ts";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";

const SECRET = "newsletter-sprache-web-secret-0123456789";
const SUB = "sub-nl-sprache";
const TENANT = "t_sub-nl-sprache";
const PUBLIC_URL = "https://hermes.example.test";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const SITZUNG_S = 3600;
const UNGUELTIGER_TOKEN = "0".repeat(64);

const de = localeFor("de").newsletter;
const en = localeFor("en").newsletter;

async function aufbau(t) {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB, ownerName: "Kunde NL", firstName: "Kunde" });
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "kunde@example.test" });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_S });
  const mails = [];
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false, publicUrl: PUBLIC_URL }),
      billing: {},
      accounts,
      provision: async () => {},
      mailer: { sendMail: async (mail) => void mails.push(mail) },
    }),
  );
  const server = await new Promise((fertig) => {
    const sv = app.listen(0, "127.0.0.1", () => fertig(sv));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`;
  const mandant = () => store.load().tenants.find((x) => x.id === TENANT);
  const empfaenger = (email) => (mandant().newsletterRecipients ?? []).find((eintrag) => eintrag.email === email);
  return {
    mails,
    eintragen: (body) => request("POST", `${base}/api/self-service/newsletter-recipients`, { cookie, body }),
    seite: (pfad) => request("GET", `${base}${pfad}`),
    empfaenger,
  };
}

function bestaetigungslink(mail) {
  const treffer = mail.text.match(/https:\/\/hermes\.example\.test\/newsletter\/confirm\?token=[a-f0-9]+[^\s]*/);
  assert.ok(treffer, "die Mail enthält einen Bestätigungslink");
  return treffer[0];
}

function pruefeSeite(antwort, { lang, titel, status = HTTP_OK }) {
  assert.equal(antwort.status, status);
  assert.match(antwort.body, new RegExp(`<html lang="${lang}">`), `die Seite ist in der Sprache ${lang}`);
  assert.ok(antwort.body.includes(titel), `die Seite zeigt den Titel ${titel}`);
}

test("Eintrag auf der englischen Seite: englische Mail, der Link öffnet die englische Bestätigungsseite", async (t) => {
  const hermes = await aufbau(t);

  assert.equal((await hermes.eintragen({ email: "friend@example.test", sprache: "en" })).status, HTTP_OK);

  const [mail] = hermes.mails;
  assert.equal(mail.subject, en.confirmMailSubject, "englischer Betreff");
  const link = bestaetigungslink(mail);
  assert.match(link, /^https:\/\/hermes\.example\.test\/newsletter\/confirm\?token=[a-f0-9]+&sprache=en$/, "der Link trägt die Sprache der Seite");
  pruefeSeite(await hermes.seite(link.slice(PUBLIC_URL.length)), { lang: "en", titel: en.confirmedPageTitle });
  assert.equal(hermes.empfaenger("friend@example.test").status, "confirmed");
});

test("Eintrag ohne Sprachangabe: Mail und Link sind englisch", async (t) => {
  const hermes = await aufbau(t);

  assert.equal((await hermes.eintragen({ email: "friend@example.test" })).status, HTTP_OK);

  const [mail] = hermes.mails;
  assert.equal(mail.subject, en.confirmMailSubject, "ohne Angabe gilt Englisch");
  assert.match(bestaetigungslink(mail), /&sprache=en$/, "der Link trägt die englische Sprache");
});

test("Abmeldeseite folgt ihrer Sprachangabe: englisch mit sprache=en, deutsch mit sprache=de", async (t) => {
  const hermes = await aufbau(t);
  await hermes.eintragen({ email: "eins@example.test", sprache: "en" });
  await hermes.eintragen({ email: "zwei@example.test", sprache: "en" });

  const englisch = await hermes.seite(`/newsletter/unsubscribe?token=${hermes.empfaenger("eins@example.test").unsubToken}&sprache=en`);
  pruefeSeite(englisch, { lang: "en", titel: en.unsubscribedPageTitle });
  const deutsch = await hermes.seite(`/newsletter/unsubscribe?token=${hermes.empfaenger("zwei@example.test").unsubToken}&sprache=de`);
  pruefeSeite(deutsch, { lang: "de", titel: de.unsubscribedPageTitle });
});

const KEINE_GUELTIGE_SPRACHE = [
  ["ohne Sprachangabe", ""],
  ["mit fr", "&sprache=fr"],
  ["mit ungültiger Angabe", `&sprache=${encodeURIComponent("xx-ungueltig!")}`],
  ["mit doppelter Angabe", "&sprache=de&sprache=de"],
];

test("Bestätigung und Abmeldung mit gültigem Token ohne gültige Sprachangabe: Seite englisch, die Aktion wirkt", async (t) => {
  const hermes = await aufbau(t);
  for (const [fall, zusatz] of KEINE_GUELTIGE_SPRACHE) {
    const email = `${fall.replaceAll(/[^a-z]/g, "")}@example.test`;
    await hermes.eintragen({ email, sprache: "de" });
    const link = bestaetigungslink(hermes.mails.at(-1));
    const token = link.match(/token=([a-f0-9]+)/)[1];

    pruefeSeite(await hermes.seite(`/newsletter/confirm?token=${token}${zusatz}`), {
      lang: "en",
      titel: en.confirmedPageTitle,
    });
    assert.equal(hermes.empfaenger(email).status, "confirmed", `Bestätigung wirkt ${fall}`);

    const unsubToken = hermes.empfaenger(email).unsubToken;
    pruefeSeite(await hermes.seite(`/newsletter/unsubscribe?token=${unsubToken}${zusatz}`), {
      lang: "en",
      titel: en.unsubscribedPageTitle,
    });
    assert.equal(hermes.empfaenger(email), undefined, `Abmeldung wirkt ${fall}`);
  }
});

test("Fehlerseite bei ungültigem Token: ohne gültige Sprachangabe englisch, mit sprache=de deutsch", async (t) => {
  const hermes = await aufbau(t);
  for (const pfad of ["confirm", "unsubscribe"]) {
    for (const [, zusatz] of KEINE_GUELTIGE_SPRACHE) {
      pruefeSeite(await hermes.seite(`/newsletter/${pfad}?token=${UNGUELTIGER_TOKEN}${zusatz}`), {
        lang: "en",
        titel: en.invalidPageTitle,
        status: HTTP_BAD_REQUEST,
      });
    }
    pruefeSeite(await hermes.seite(`/newsletter/${pfad}?token=${UNGUELTIGER_TOKEN}&sprache=de`), {
      lang: "de",
      titel: de.invalidPageTitle,
      status: HTTP_BAD_REQUEST,
    });
  }
});
