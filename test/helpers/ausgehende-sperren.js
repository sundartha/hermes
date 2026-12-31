import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

export const HTTP_OK = 200;
export const HTTP_BAD_REQUEST = 400;
export const HTTP_PAYMENT_REQUIRED = 402;
export const HTTP_FORBIDDEN = 403;
export const HTTP_TOO_MANY = 429;
export const MIN_S = 60;
export const STUNDE_S = 3_600;
export const TAG_S = 86_400;
export const ZIEL = "+4915112345678";
export const AT_ZIEL = "+436601234567";

export const TARIFE = { VOICE_TARIFF_DOMESTIC_CENTS: "20", VOICE_TARIFF_DEFAULT_CENTS: "30" };
export const ZAHLUNG_ENV = {
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  STRIPE_STARTER_PRICE_ID: "price_test_starter",
  STRIPE_PLUS_PRICE_ID: "price_test_plus",
  STRIPE_BUSINESS_PRICE_ID: "price_test_business",
};

export const BASIS_ENV = {
  MULTI_TENANT: "true",
  FAKE_ORIGINATE: "true",
  ALLOWED_COUNTRY_CODES: "*",
  PRECALL_BRIEFING_ENABLED: "false",
  ASSISTANT_CONTEXT_ENABLED: "false",
};

export const ANBIETER_WIRD_GEWAEHLT = { FAKE_ORIGINATE: "false" };

const mandant = (name, extra = {}) => ({
  id: `t-${name}`,
  status: "active",
  idpSubject: `sub-${name}`,
  ownerName: `Inhaber ${name}`,
  kycLevel: "card",
  ...extra,
});

const nummer = (name, e164) => ({
  id: `num-${name}`,
  e164,
  tenantId: `t-${name}`,
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: `phnum-${name}`,
});

const ERSTE_EIGENE_ENDZIFFERN = 10;
const eigeneNummerMitGleicherVorwahl = (e164, platz) => `${e164.slice(0, -2)}${ERSTE_EIGENE_ENDZIFFERN + platz}`;

export function aufbau(zeilen, { calls = [], profile = {} } = {}) {
  const tenants = [{ id: BOOTSTRAP_TENANT_ID, status: "active" }];
  const numbers = [];
  const profiles = {};
  for (const [platz, { name, nr = "+4930111222333", ...rest }] of zeilen.entries()) {
    tenants.push(mandant(name, rest.tenant));
    if (nr) numbers.push(nummer(name, eigeneNummerMitGleicherVorwahl(nr, platz)));
    profiles[`t-${name}`] = { maxCallsPerHour: null, ...profile[name] };
  }
  return seedState({ tenants, numbers, profiles, calls });
}

export async function mitServer({ env = {}, seed }, lauf) {
  const mandanten = vorspannMandantenUmgebung(seed.tenants.map((eintrag) => eintrag.id));
  const srv = await starteHermesAufTestdatenbank({ env: { ...BASIS_ENV, ...mandanten, ...env }, seed });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

export async function starteServer(t, { env = {}, seed }) {
  const mandanten = vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id));
  const srv = await starteHermesAufTestdatenbank({ env: { ...BASIS_ENV, ...mandanten, ...env }, seed });
  t.after(() => srv.stop());
  return srv;
}

export async function rufe(srv, name, koerper = {}) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(name === null ? {} : { "X-Internal-Identity": `sub-${name}` }),
    },
    body: JSON.stringify({ to: ZIEL, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", ...koerper }),
  });
  return { status: res.status, body: await res.json() };
}

export const anrufeVon = async (srv, name) => (await srv.leseSpeicher()).calls.filter((call) => call.tenantId === `t-${name}`);

export const neueAnrufe = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => !call.id.startsWith("alt_"));

export const gewaehlteAbsender = ({ vorspannAttrappe: { pfade, rohkoerper } }) =>
  pfade.flatMap((pfad, stelle) => (pfad === "/v2/calls" ? [JSON.parse(rohkoerper[stelle]).from] : []));

export const wahlenBeimAnbieter = (srv) => gewaehlteAbsender(srv).length;

export async function nurErlaubteWerdenGewaehlt(t, srv, erlaubte) {
  for (const name of erlaubte) {
    const antwort = await rufe(srv, name);
    assert.equal(antwort.status, HTTP_OK, `${name ?? "Betreiber"} darf anrufen: ${JSON.stringify(antwort.body)}`);
  }
  const absender = (await neueAnrufe(srv)).map(({ from }) => from).toSorted();
  assert.equal(absender.length, erlaubte.length, "nur die erlaubten Anrufe sind gespeichert");
  await srv.warteBis(t, () => absender.every((nr) => gewaehlteAbsender(srv).includes(nr)), [srv.vorspannAttrappe.ereignisse]);
  assert.deepEqual(gewaehlteAbsender(srv).toSorted(), absender, "beim Anbieter kommen genau die erlaubten Anrufe an, kein abgelehnter");
}

export function abgelehnt(antwort, [status, grund], text) {
  assert.equal(antwort.status, status, JSON.stringify(antwort.body));
  assert.equal(antwort.body.reason, grund);
  if (text instanceof RegExp) assert.match(antwort.body.error, text);
  else assert.equal(antwort.body.error, text);
}
