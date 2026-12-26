import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { BREVO_ABO_MESSUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME } from "../../src/kundenkonto/web-auth.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";

const WORKOS = "https://api.workos.test";
const WORKOS_ANMELDUNG = `${WORKOS}/user_management/authenticate`;
const BREVO = "https://api.brevo.com";
const LOKAL = "127.0.0.1";
const KUNDENBEREICH = "/app";
const HTTP_CREATED = 201;
const HTTP_FOUND = 302;
const HTTP_NICHT_DA = 404;
const HTTP_SERVERFEHLER = 500;
const ANMELDUNGEN_JE_MINUTE = 1000;
const MINUTE_MS = 60_000;

function konfiguration(mailversand) {
  const basis = webLoginBasisKonfiguration(WORKOS);
  return {
    ...basis,
    auth: { ...basis.auth, loginRateLimitPerMin: ANMELDUNGEN_JE_MINUTE },
    server: { ...basis.server, webDistDir: "website" },
    mail: {
      smtpHost: "",
      brevoApiBase: BREVO,
      brevoApiKey: mailversand ? BREVO_ABO_MESSUNG_SCHLUESSEL : "",
      mailFrom: "absender@willkommen.invalid",
    },
  };
}

function anbieterAttrappe(t) {
  const personen = new Map();
  const brevo = { lehntAb: false, anfragen: 0, mails: [] };
  const brevoAntwort = (koerper) => {
    brevo.anfragen += 1;
    if (brevo.lehntAb) return Response.json({ message: "interner Fehler" }, { status: HTTP_SERVERFEHLER });
    brevo.mails.push({
      an: koerper.to.map(({ email }) => email),
      betreff: koerper.subject,
      text: koerper.textContent,
      html: koerper.htmlContent,
    });
    return Response.json({ messageId: `<${crypto.randomUUID()}@brevo.invalid>` }, { status: HTTP_CREATED });
  };
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    const ziel = String(adresse);
    if (ziel === WORKOS_ANMELDUNG) return Response.json({ user: personen.get(JSON.parse(optionen.body).code) });
    if (new URL(ziel).origin === BREVO) return brevoAntwort(JSON.parse(optionen.body));
    return Response.json({}, { status: HTTP_NICHT_DA });
  });
  return { personen, brevo };
}

function verfolgterRunner(runner) {
  const offen = new Set();
  const withClient = (arbeit) => {
    const lauf = runner.withClient(arbeit);
    offen.add(lauf);
    const fertig = () => offen.delete(lauf);
    lauf.then(fertig, fertig);
    return lauf;
  };
  const ruhig = async () => {
    do {
      await new Promise((weiter) => setImmediate(weiter));
      await Promise.allSettled([...offen]);
    } while (offen.size);
  };
  return { runner: { ...runner, withClient }, ruhig };
}

const cookiesAus = (antwort) => (antwort.cookies ?? []).map((zeile) => zeile.split(";")[0]);

async function ueberWorkosAnmelden(basis, personen, person) {
  const start = await request("GET", `${basis}/auth/login`);
  assert.equal(start.status, HTTP_FOUND, `Testaufbau: /auth/login leitet weiter (${start.body})`);
  const code = crypto.randomUUID();
  personen.set(code, { email_verified: true, ...person });
  const state = new URL(start.location).searchParams.get("state");
  const antwort = await request("GET", `${basis}/auth/callback?code=${code}&state=${encodeURIComponent(state)}`, {
    cookie: cookiesAus(start).join("; "),
  });
  assert.equal(antwort.status, HTTP_FOUND, `die Anmeldung von ${person.email} gelingt: ${antwort.body}`);
  assert.equal(antwort.location, KUNDENBEREICH, "die Anmeldung führt in den Kundenbereich");
  const sitzung = cookiesAus(antwort).find((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(sitzung?.length > SESSION_COOKIE_NAME.length + 1, "die Anmeldung setzt das Sitzungs-Cookie");
}

async function instanzStarten(t, { runner, store, mailversand }, { personen, alarme }) {
  const plaene = new Map();
  const app = express();
  const verfolgt = verfolgterRunner(runner);
  const { zeitplaeneAnmelden } = await wireWebLogin({
    app,
    config: konfiguration(mailversand),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => verfolgt.runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: KUNDENBEREICH,
    sendeAlarm: ({ prefix, detail }) => void alarme.push(`${prefix}${detail}`),
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => void plaene.set(name, lauf) },
  });
  await zeitplaeneAnmelden();
  await verfolgt.ruhig();
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  const basis = `http://${LOKAL}:${server.address().port}`;
  return {
    anmelden: (person) => ueberWorkosAnmelden(basis, personen, person),
    kundenmailLauf: () => plaene.get("kundenmail")(),
  };
}

export const mandantVon = ({ id }) => `t_${id}`;

export async function bestehenderMandant(db, person, { mitKonto }) {
  const mandant = mandantVon(person);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)", [mandant, person.id]);
  if (!mitKonto) return;
  await db.query("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'member')", [
    person.id,
    mandant,
    person.email,
  ]);
}

export async function starteHermes(t, { mailversand = true, vorDemStart = async () => {} } = {}) {
  steuereTestUhr({ art: "anhalten" });
  const { personen, brevo } = anbieterAttrappe(t);
  const alarme = [];
  const { store, db, runner } = await makePgTestStore();
  await vorDemStart(db);
  await store.init();
  const starten = (mitVersand) =>
    instanzStarten(t, { runner, store, mailversand: mitVersand }, { personen, alarme });
  const instanz = await starten(mailversand);
  return {
    ...instanz,
    brevo,
    alarme,
    zeitVergeht: (minuten) => steuereTestUhr({ art: "vorstellen", ms: minuten * MINUTE_MS }),
    neustartMitMailversand: () => starten(true),
  };
}

export async function starteZweiInstanzen(t, datenbank) {
  steuereTestUhr({ art: "anhalten" });
  const { personen, brevo } = anbieterAttrappe(t);
  const alarme = [];
  const starten = async () => {
    const verbindung = await datenbank.verbinden();
    const client = { query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) };
    const runner = { withClient: async (arbeit) => arbeit(client) };
    const store = makePgStoreMitSperre(runner);
    await store.init();
    return instanzStarten(t, { runner, store, mailversand: true }, { personen, alarme });
  };
  return { instanzen: [await starten(), await starten()], brevo, alarme };
}
