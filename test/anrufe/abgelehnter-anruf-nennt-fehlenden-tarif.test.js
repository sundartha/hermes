import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { MCP_DENIAL_TEXTS } from "../../src/i18n/eingang.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { mcpPost, readToolResult, startIdp, toolCall } from "../helpers.js";
import { ZIEL, aufbau, mitServer } from "../helpers/ausgehende-sperren.js";

const ZEITGRENZE_MS = 120_000;
const PREISUEBERSICHT = "https://sundartha.com/#preise";
const GESPERRTE_NUMMER = "+870123456789";
const NUR_AUSKUNFT_ZUM_KONTO = /FROM calendar_event/;
const ABO_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2, stripe_customer_id = $3, stripe_subscription_id = $4 WHERE id = $1";

const NIE_GEKAUFT = { nr: null, tenant: { status: "suspended", kycLevel: undefined } };
const GESPERRT = { tenant: { status: "suspended", ...kontingentSaat() } };
const STRIPE_KUNDE = "cus_tarif_fehlt";
const STRIPE_ABO = "sub_tarif_fehlt";
const BEENDET = { zustand: "beendet", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };
const LAUFEND = { zustand: "aktiv", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };
const ZAHLUNG_OFFEN = { zustand: "zahlung_offen", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };

const TARIF_FEHLT = [
  { fall: "angemeldet, nie gekauft", name: "neu", konto: NIE_GEKAUFT },
  { fall: "Kasse geöffnet, nicht bezahlt", name: "kasse", konto: NIE_GEKAUFT, stripe: { kunde: STRIPE_KUNDE } },
  { fall: "Abo beendet", name: "beendet", konto: GESPERRT, stripe: BEENDET },
];

const ANDERER_GRUND = [
  { fall: "Zahlung offen", name: "offen", konto: { tenant: kontingentSaat() }, stripe: ZAHLUNG_OFFEN, grund: "abo" },
  { fall: "Zahlung offen, Konto gesperrt", name: "offengesperrt", konto: GESPERRT, stripe: ZAHLUNG_OFFEN, grund: "abo" },
  { fall: "laufendes Abo, Konto gesperrt", name: "gesperrt", konto: GESPERRT, stripe: LAUFEND, grund: "abo" },
  {
    fall: "laufendes Abo, Konto gesperrt, Verifizierung fehlt",
    name: "ungeprueft",
    konto: { tenant: { ...GESPERRT.tenant, kycLevel: "otp" } },
    stripe: LAUFEND,
    grund: "kyc",
  },
  {
    fall: "gerade gekauft, Stand des Abos noch nicht abgeglichen",
    name: "geradegekauft",
    konto: GESPERRT,
    stripe: { kunde: STRIPE_KUNDE, abo: STRIPE_ABO },
    grund: "abo",
  },
  { fall: "vom Betreiber ohne Abo freigeschaltet, Verifizierung fehlt", name: "freigeschaltet", konto: { tenant: { kycLevel: "otp" } }, grund: "kyc" },
  { fall: "Abo beendet, gesperrte Zielnummer", name: "zielnummer", konto: GESPERRT, stripe: BEENDET, to: GESPERRTE_NUMMER, grund: "denylist" },
  { fall: "Abo beendet, Land nicht freigegeben", name: "land", konto: GESPERRT, stripe: BEENDET, profil: { allowedCountryCodes: ["+43"] }, grund: "land" },
  { fall: "Abo beendet, Stundenlimit erreicht", name: "stunde", konto: GESPERRT, stripe: BEENDET, profil: { maxCallsPerHour: 0 }, grund: "stundenlimit" },
];

let idp;
before(async () => {
  idp = await startIdp();
});
after(() => idp?.close());

async function mitKonten({ konten, env = {} }, lauf) {
  const seed = aufbau(
    konten.map(({ name, konto }) => ({ name, ...konto })),
    { profile: Object.fromEntries(konten.map(({ name, profil }) => [name, profil])) },
  );
  await mitServer({ seed, env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, ...env } }, async (srv) => {
    for (const { name, stripe } of konten.filter((konto) => konto.stripe))
      await srv.sql(ABO_SETZEN_SQL, [`t-${name}`, stripe.zustand ?? null, stripe.kunde, stripe.abo ?? null]);
    await lauf(srv);
  });
}

async function werkzeug(srv, name, [aufruf, angaben]) {
  const token = await idp.sign({ sub: `sub-${name}` });
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(aufruf, angaben)));
}

async function abgelehnterAnruf(srv, { fall, name, to = ZIEL }) {
  const angaben = { to, objective: "Book a table", opening_sentence: "Here's what I'm calling about: a table for two.", language: "en" };
  const ergebnis = await werkzeug(srv, name, ["place_call", angaben]);
  assert.equal(ergebnis.isError, true, `${fall}: place_call meldet einen Fehler: ${JSON.stringify(ergebnis)}`);
  assert.deepEqual(ergebnis.content.map((teil) => teil.type), ["text"], `${fall}: genau ein Text`);
  assert.deepEqual((await srv.leseSpeicher()).calls, [], `${fall}: kein Anruf entsteht`);
  return ergebnis.content[0].text;
}

function nenntFehlendenTarif(text, fall) {
  const links = text.match(/https?:\/\/\S+/g) ?? [];
  assert.deepEqual(links, [PREISUEBERSICHT], `${fall}: der Hinweis verlinkt genau die Preisübersicht, ohne Satzzeichen an der Adresse: ${text}`);
  assert.match(text, /\bplan\b/i, `${fall}: der Hinweis sagt, dass ein Tarif fehlt: ${text}`);
  assert.match(text, /\bno call\b/i, `${fall}: der Hinweis sagt, dass nicht angerufen wurde: ${text}`);
  assert.doesNotMatch(text, /verif/i, `${fall}: der Hinweis verlangt keine Verifizierung: ${text}`);
  assert.doesNotMatch(text, /[€$]|\bEUR\b|\b(?:Starter|Business|Pro)\b/, `${fall}: der Hinweis nennt keine Preise und keine Tarifnamen: ${text}`);
}

function nenntSperrgrundOhneLink(text, { fall, grund }) {
  assert.equal(text, MCP_DENIAL_TEXTS.en[grund], `${fall}: die Antwort nennt den Sperrgrund ${grund}`);
  assert.doesNotMatch(text, /https?:\/\//, `${fall}: kein Link zu den Tarifen`);
}

test("place_call ohne laufendes Abo nennt den fehlenden Tarif mit Link zur Preisübersicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitKonten({ konten: TARIF_FEHLT }, async (srv) => {
    for (const zeile of TARIF_FEHLT)
      await t.test(zeile.fall, async () => {
        nenntFehlendenTarif(await abgelehnterAnruf(srv, zeile), zeile.fall);
      });
  });
});

test("place_call schickt niemanden zu den Tarifen, wenn der Anruf aus einem anderen Grund abgelehnt ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitKonten({ konten: ANDERER_GRUND }, async (srv) => {
    for (const zeile of ANDERER_GRUND)
      await t.test(zeile.fall, async () => {
        nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, zeile), zeile);
      });
  });
});

test("place_call nennt beim globalen Stopp OUTBOUND_FROZEN den Stopp, auch wenn der Tarif fehlt", { timeout: ZEITGRENZE_MS }, async () => {
  const [neu] = TARIF_FEHLT;
  await mitKonten({ konten: [neu], env: { OUTBOUND_FROZEN: "true" } }, async (srv) => {
    nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, neu), { fall: "globaler Stopp", grund: "frozen" });
  });
});

test("place_call behauptet keinen fehlenden Tarif, wenn sich der Stand des Kontos nicht lesen lässt", { timeout: ZEITGRENZE_MS }, async () => {
  const beendet = TARIF_FEHLT.find(({ name }) => name === "beendet");
  await mitKonten({ konten: [beendet] }, async (srv) => {
    await srv.stoeren.mitFehler(NUR_AUSKUNFT_ZUM_KONTO);
    const auskunft = await werkzeug(srv, beendet.name, ["get_agent_status", { language: "en" }]);
    assert.equal(auskunft.isError, true, `Testaufbau: der Stand des Kontos ist nicht lesbar: ${JSON.stringify(auskunft)}`);
    nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, beendet), { fall: "Stand nicht lesbar", grund: "abo" });
  });
});
