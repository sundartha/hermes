import assert from "node:assert/strict";
import { test } from "node:test";

import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { ANMELDEN, KUNDEN_AENDERN, NUTZER_AENDERN } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { aufbau, berichtige, bisAngehalten, bisEineAnfrageBlockiertIst, bisHinterDerSperreGewartetWird, EMAIL, KUNDE, SPERREN_ABLAUFEN_LASSEN } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { kaufCookie, meldetAn, ueberWorkosAnmelden, ZUSTAND, zurueckkehren } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_SCHON_BESTAETIGT = 409;
const NEU = "richtig@kunde.de";
const NOCHMAL_NEU = "ganz.richtig@kunde.de";
const FREIE_VERBINDUNGEN = POOL_GRENZEN.maxPortal - 1;
const MEHR_ALS_VERBINDUNGEN_FREI_SIND = FREIE_VERBINDUNGEN + 2;

async function gekauft(t) {
  const welt = await aufbau(t, { MULTI_TENANT: "true", SELF_SERVICE_ENABLED: "true" });
  if (!welt) return null;
  const sitzung = meldetAn(await zurueckkehren(welt.a.localUrl, welt.kauf, [kaufCookie(welt.kauf, WEB_SITZUNGS_GEHEIMNIS)]));
  return { ...welt, sitzung };
}

async function kundenbereichLaden(instanz, sitzung) {
  const { status, body } = await request("GET", `${instanz.localUrl}${ZUSTAND}`, { cookie: sitzung });
  assert.equal(status, HTTP_OK, `der Kundenbereich öffnet sich: ${body}`);
}

function waehrendGesperrtIst(welt, sperren, { anfragen, anzahl }) {
  return mitVerbindung(welt.verwaltung, async (halter) => {
    await halter.query("BEGIN");
    await halter.query(sperren);
    const gestellt = anfragen();
    await bisHinterDerSperreGewartetWird(welt, { halter, anfrage: Promise.race(gestellt), anzahl });
    await halter.query("COMMIT");
    return gestellt;
  });
}

for (const { wann, nachAusfuehrung, status, koerper, email } of [
  { wann: "nachdem WorkOS die neue E-Mail übernommen hat", nachAusfuehrung: true, status: HTTP_OK, koerper: { email: NEU }, email: NEU },
  { wann: "bevor WorkOS die neue E-Mail übernimmt", nachAusfuehrung: false, status: HTTP_SCHON_BESTAETIGT, koerper: { error: "email_confirmed" }, email: EMAIL },
]) {
  test(`Meldet sich der Inhaber an der anderen Instanz an, ${wann}, bleibt eine E-Mail für alle, und die Sitzung aus dem Kauf endet`, ZEITGRENZE, async (t) => {
    const welt = await gekauft(t);
    if (!welt) return;
    const { a, b, anbieter, sql, sitzung } = welt;
    const halt = anbieter.anhalten(NUTZER_AENDERN, { nachAusfuehrung });

    const berichtigung = berichtige(a, sitzung, NEU);
    await bisAngehalten(halt, berichtigung);
    const bestaetigt = anbieter.anhalten(ANMELDEN, { nachAusfuehrung: true });
    const anmeldung = ueberWorkosAnmelden(b.localUrl, anbieter, anbieter.workos.mitKennung(KUNDE));
    await Promise.race([bestaetigt.angekommen, anmeldung]);
    bestaetigt.weiter();
    await bisEineAnfrageBlockiertIst(welt, anmeldung);
    halt.weiter();
    const [berichtigt, angemeldet] = await Promise.all([berichtigung, anmeldung]);

    assert.deepEqual({ status: berichtigt.status, koerper: JSON.parse(berichtigt.body) }, { status, koerper }, a.stdout);
    assert.deepEqual(await sql("SELECT email FROM account"), [{ email }], "unser Konto");
    assert.equal(anbieter.workos.mitKennung(KUNDE).email, email, "WorkOS");
    const zustandMit = async (cookie) => (await request("GET", `${b.localUrl}${ZUSTAND}`, { cookie })).status;
    assert.equal(await zustandMit(sitzung), HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nicht mehr mit");
    assert.equal(await zustandMit(angemeldet), HTTP_OK, "der Inhaber ist angemeldet");
  });
}

test("Schickt ein Käufer viele Berichtigungen auf einmal, während WorkOS nicht antwortet, bleibt der Kundenbereich erreichbar", ZEITGRENZE, async (t) => {
  const welt = await gekauft(t);
  if (!welt) return;
  const { a, anbieter, sitzung } = welt;
  const halt = anbieter.anhalten(NUTZER_AENDERN);

  const erste = berichtige(a, sitzung, NEU);
  await bisAngehalten(halt, erste);
  const weitere = await waehrendGesperrtIst(welt, "LOCK TABLE session IN ACCESS EXCLUSIVE MODE", {
    anfragen: () => Array.from({ length: MEHR_ALS_VERBINDUNGEN_FREI_SIND }, () => berichtige(a, sitzung, NEU)),
    anzahl: FREIE_VERBINDUNGEN,
  });
  const berichtigungen = [erste, ...weitere];
  const zweimalGeladen = kundenbereichLaden(a, sitzung).then(() => kundenbereichLaden(a, sitzung));
  const erreichbar = await Promise.race([zweimalGeladen.then(() => true), Promise.race(berichtigungen).then(() => false)]);
  halt.weiter();
  const antworten = await Promise.all(berichtigungen);
  await zweimalGeladen;

  assert.ok(erreichbar, "der Kundenbereich antwortet, ohne auf WorkOS zu warten");
  assert.deepEqual(antworten.map(({ status }) => status), berichtigungen.map(() => HTTP_OK), `jede Berichtigung gelingt, sobald WorkOS antwortet\n${a.stdout}`);
});

test("Berichtigt der Käufer seine E-Mail an der anderen Instanz noch einmal, während Stripe die erste Berichtigung noch bearbeitet, gilt überall die zweite", ZEITGRENZE, async (t) => {
  const welt = await gekauft(t);
  if (!welt) return;
  const { a, b, anbieter, sql, sitzung } = welt;
  const halt = anbieter.anhalten(KUNDEN_AENDERN);

  const erste = berichtige(a, sitzung, NEU);
  await bisAngehalten(halt, erste);
  const [zweite] = await waehrendGesperrtIst(welt, "SELECT FROM stripe_ereignis_register WHERE schluessel LIKE 'konto-email:%' FOR UPDATE", {
    anfragen: () => [berichtige(b, sitzung, NOCHMAL_NEU)],
    anzahl: 1,
  });
  halt.weiter();
  const antworten = await Promise.all([erste, zweite]);
  const konten = await sql("SELECT email FROM account");
  const stripeKunde = anbieter.stripe.kunden.find(({ id }) => id === KUNDE);

  assert.deepEqual(antworten.map(({ status }) => status), [HTTP_OK, HTTP_OK], `${a.stdout}\n${b.stdout}`);
  assert.deepEqual(
    {
      hermes: konten.map(({ email }) => email),
      workos: anbieter.workos.mitKennung(KUNDE).email,
      stripe: stripeKunde.email,
    },
    { hermes: [NOCHMAL_NEU], workos: NOCHMAL_NEU, stripe: NOCHMAL_NEU },
    "unser Konto, WorkOS und Stripe kennen dieselbe E-Mail",
  );
});

test("Berichtigt der Käufer seine E-Mail noch einmal, während WorkOS so lange für die erste braucht, dass die Sperre je Kunde abläuft, kennen Hermes und WorkOS beide die zweite", ZEITGRENZE, async (t) => {
  const welt = await gekauft(t);
  if (!welt) return;
  const { a, b, anbieter, sql, sitzung } = welt;
  const halt = anbieter.anhalten(NUTZER_AENDERN, { nachAusfuehrung: true });

  const erste = berichtige(a, sitzung, NEU);
  await bisAngehalten(halt, erste);
  await sql(SPERREN_ABLAUFEN_LASSEN);
  const zweite = berichtige(b, sitzung, NOCHMAL_NEU);
  await bisEineAnfrageBlockiertIst(welt, zweite);
  halt.weiter();
  const antworten = await Promise.all([erste, zweite]);
  const konten = await sql("SELECT email FROM account");

  assert.deepEqual(antworten.map(({ status }) => status), [HTTP_OK, HTTP_OK], `${a.stdout}\n${b.stdout}`);
  assert.deepEqual(
    { hermes: konten.map(({ email }) => email), workos: anbieter.workos.mitKennung(KUNDE).email },
    { hermes: [NOCHMAL_NEU], workos: NOCHMAL_NEU },
    "unser Konto und WorkOS kennen dieselbe E-Mail",
  );
});
