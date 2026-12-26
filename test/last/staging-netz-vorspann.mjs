import dns from "node:dns";

import { baueErsatz } from "./ersatz-attrappe.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const IPV6_OHNE_SERVER = { address: "::1", family: 6 };
const IPV4 = { address: "127.0.0.1", family: 4 };
const { STAGING_ERSATZ_ADRESSE: ERSATZ, STAGING_METRIK_URL, GITHUB_SHA, TEST_STAGING_ADRESSE: STAGING } = process.env;
const METRIK = new URL(STAGING_METRIK_URL);

const echteAbfrage = dns.lookup;

dns.lookup = (name, optionen, fertig) => {
  if (name !== METRIK.hostname) echteAbfrage(name, optionen, fertig);
  else if (optionen.all) process.nextTick(fertig, null, [IPV6_OHNE_SERVER, IPV4]);
  else process.nextTick(fertig, null, IPV6_OHNE_SERVER.address, IPV6_OHNE_SERVER.family);
};

const json = (wert, headers = {}) => new Response(JSON.stringify(wert), { status: HTTP_OK, headers });
const ANTWORTEN = {
  [`${STAGING}/healthz`]: () => json({ commit: GITHUB_SHA }),
  [`${STAGING}/intern/status`]: () => json({}, { "x-hermes-anrufe": "attrappe" }),
  [`${STAGING}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize` } }),
};
const ersatz = baueErsatz();
const echtesFetch = globalThis.fetch;

globalThis.fetch = async (adresse, optionen) => {
  if (new URL(adresse).origin === METRIK.origin) return echtesFetch(adresse, optionen);
  if (new URL(adresse).origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
  return ANTWORTEN[adresse]();
};
