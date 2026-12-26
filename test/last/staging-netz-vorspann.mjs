import dns from "node:dns";
import { appendFileSync, existsSync } from "node:fs";
import pg from "pg";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { baueErsatz } from "./ersatz-attrappe.js";
import { stelleUhr } from "./gestellte-uhr.js";
import { renderAntwort, statusAntwort } from "./staging-soll.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const IPV6_OHNE_SERVER = { address: "::1", family: 6 };
const IPV4 = { address: "127.0.0.1", family: 4 };
const RENDER = "https://api.render.com";
const { ART, STAGING_ERSATZ_ADRESSE: ERSATZ, STAGING_METRIK_URL, GITHUB_SHA, TEST_STAGING_ADRESSE: STAGING, TEST_ANRUFE = "attrappe", TEST_DATENBANK_FEHLER, TEST_RENDER = "{}", TEST_ANFRAGEN_DATEI, TEST_UHR } = process.env;
const METRIK = URL.canParse(STAGING_METRIK_URL) ? new URL(STAGING_METRIK_URL) : undefined;

if (TEST_UHR) {
  const { beginnMs, dauerMs, fertigDatei } = JSON.parse(TEST_UHR);
  stelleUhr(beginnMs, () => (existsSync(fertigDatei) ? dauerMs : 0));
}

const echteAbfrage = dns.lookup;

dns.lookup = (name, optionen, fertig) => {
  if (name !== METRIK?.hostname) echteAbfrage(name, optionen, fertig);
  else if (optionen.all) process.nextTick(fertig, null, [IPV6_OHNE_SERVER, IPV4]);
  else process.nextTick(fertig, null, IPV6_OHNE_SERVER.address, IPV6_OHNE_SERVER.family);
};

const OHNE_TESTKUNDEN = { rows: [] };
const ERSTE_FREIE_NUMMER = { rows: [{ nummer: "0", darf: true }] };

Object.assign(pg.Client.prototype, {
  connect: async () => {
    if (TEST_DATENBANK_FEHLER) throw new Error(TEST_DATENBANK_FEHLER);
  },
  query: async (text) => (text.includes("tenant_id") ? OHNE_TESTKUNDEN : ERSTE_FREIE_NUMMER),
  end: async () => undefined,
});

const ANTWORTEN = {
  [`${STAGING}/healthz`]: () => new Response(JSON.stringify({ commit: GITHUB_SHA }), { status: HTTP_OK }),
  [`${STAGING}/intern/status`]: () => statusAntwort({ art: ART, commit: GITHUB_SHA, anrufe: TEST_ANRUFE }),
  [`${STAGING}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize` } }),
};
const ersatz = baueErsatz();
const echtesFetch = globalThis.fetch;
const { dienstNurEinmal, ...beiRender } = JSON.parse(TEST_RENDER);
let dienstGelesen = 0;

function antworteWieRender(adresse) {
  const istDienst = new URL(adresse).pathname.endsWith(`/services/${STAGING_DIENST}`);
  if (istDienst && dienstGelesen++ > 0 && dienstNurEinmal) throw new TypeError("fetch failed");
  return renderAntwort(adresse, { art: ART, ...beiRender });
}

globalThis.fetch = async (adresse, optionen) => {
  if (TEST_ANFRAGEN_DATEI) appendFileSync(TEST_ANFRAGEN_DATEI, `${optionen?.method ?? "GET"} ${adresse}\n`);
  if (new URL(adresse).origin === METRIK?.origin) return echtesFetch(adresse, optionen);
  if (new URL(adresse).origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
  if (new URL(adresse).origin === RENDER) return antworteWieRender(adresse);
  return ANTWORTEN[adresse]();
};
