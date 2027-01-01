import { test } from "node:test";
import assert from "node:assert/strict";

import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";

const HTTP_OK = 200;
const HTTP_BAD_GATEWAY = 502;
const HTTP_TOO_MANY = 429;
const ZIEL_DECKEL = 3;
const NUMMER_ALT = "+491713920012";
const NUMMER_ANDERE = "+491713920077";
const NUMMER_GELOESCHT = "+491713920055";

Object.assign(process.env, {
  ALLOWED_COUNTRY_CODES: "+49",
  PER_TARGET_CALL_CAP: String(ZIEL_DECKEL),
  MAX_CALLS_PER_HOUR: "100",
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
});

const { starteHermesImTestprozess, LOGIN_SUB } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({
  alarmPostfach: "postfach@en.invalid",
  vorspannWahlAbgelehnt: true,
});

let zaehler = 0;
const rufeAn = (hermes, to) =>
  hermes.anfrage("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to, objective: `Auftrag ${++zaehler}`, opening_sentence: `Es geht um Folgendes: Auftrag ${zaehler}.` }),
  });

const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

const entferneNummer = async (hermes, sessionCookie) => {
  const res = await hermes.anfrage("/api/self-service/private-number/remove", { method: "POST", headers: { cookie: sessionCookie } });
  assert.equal(res.status, HTTP_OK);
};

async function vierAnrufeGehenDurch(hermes, to) {
  for (let i = 0; i <= ZIEL_DECKEL; i++) assert.equal((await rufeAn(hermes, to)).status, HTTP_BAD_GATEWAY);
}

async function naechsterAnrufAbgelehnt(hermes, to) {
  const res = await rufeAn(hermes, to);
  assert.equal(res.status, HTTP_TOO_MANY);
  assert.equal((await res.json()).reason, "ziel_limit");
}

test("EN-AEND-1: nach Aenderung der eigenen Nummer endet der naechste Anruf an die alte Nummer mit ziel_limit", async () => {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await eigeneNummerVerbinden(speicher, tenantId, NUMMER_ALT);
  await vierAnrufeGehenDurch(hermes, NUMMER_ALT);
  await eigeneNummerVerbinden(speicher, tenantId, NUMMER_ANDERE);
  await naechsterAnrufAbgelehnt(hermes, NUMMER_ALT);
});

test("EN-AEND-2: nach Loeschen der eigenen Nummer endet der naechste Anruf an die alte Nummer mit ziel_limit", async () => {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await eigeneNummerVerbinden(speicher, tenantId, NUMMER_GELOESCHT);
  await vierAnrufeGehenDurch(hermes, NUMMER_GELOESCHT);
  await entferneNummer(hermes, sessionCookie);
  await naechsterAnrufAbgelehnt(hermes, NUMMER_GELOESCHT);
});
