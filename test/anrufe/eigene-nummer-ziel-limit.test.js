import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { starteAblehnendeAttrappe, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_GATE_PASSIERT = 502;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
const GRENZE = { timeout: 120_000 };
const EIGENE_NUMMER = "+491713920012";
const EXTERNE_NUMMER = "+491729999001";
const ZIEL_DECKEL = 3;
const ANZAHL_KUNDEN = 6;

const mandanten = vorspannMandanten({
  kennung: "ziel_limit",
  anzahl: ANZAHL_KUNDEN,
  angaben: { firstName: "Jonas", ownerName: "Jonas Beispiel", privateNumber: EIGENE_NUMMER },
});
const KUNDE_EIGENE_NUMMER = mandanten.naechster();
const KUNDE_FREMDE_NUMMER = mandanten.naechster();
const KUNDE_STUNDENLIMIT = mandanten.naechster();
const KUNDE_SCHALTER_AUS = mandanten.naechster();
const KUNDE_NOT_AUS = mandanten.naechster();
const KUNDE_NICHT_FREIGESCHALTET = mandanten.naechster();
const FREIGESCHALTET = [KUNDE_EIGENE_NUMMER, KUNDE_FREMDE_NUMMER, KUNDE_STUNDENLIMIT, KUNDE_SCHALTER_AUS, KUNDE_NOT_AUS];

const saat = () => {
  const profiles = { ...mandanten.saat.profiles, [KUNDE_STUNDENLIMIT.id]: { maxCallsPerHour: 1 } };
  return seedState({ ...mandanten.saat, profiles });
};

const umgebung = { server: [] };

before(async () => {
  umgebung.anbieter = await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "enzl", []);
  const starte = async (env) => {
    const srv = await starteHermesAufPglite({
      env: {
        ...umgebung.anbieter.env,
        ...mandanten.env,
        ALLOWED_COUNTRY_CODES: "+49",
        PER_TARGET_CALL_CAP: String(ZIEL_DECKEL),
        OWNER_SELF_CALL_ENABLED: "true",
        OWNER_SELF_CALL_TENANT_IDS: FREIGESCHALTET.map(({ id }) => id).join(","),
        ...env,
      },
      seed: saat(),
    });
    umgebung.server.push(srv);
    return srv;
  };
  [umgebung.normal, umgebung.schalterAus, umgebung.notAus] = await Promise.all([
    starte({}),
    starte({ OWNER_SELF_CALL_ENABLED: "false" }),
    starte({ OUTBOUND_FROZEN: "true" }),
  ]);
}, GRENZE);

after(async () => {
  await Promise.all(umgebung.server.map((srv) => srv.stop()));
  await umgebung.anbieter?.close();
}, GRENZE);

let zaehler = 0;
const rufeAn = (srv, kunde, to) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kunde.kopf },
    body: JSON.stringify({ to, objective: `Auftrag ${++zaehler}`, opening_sentence: `Es geht um Folgendes: Auftrag ${zaehler}.` }),
  });

async function gehtDurch(srv, kunde, to) {
  const res = await rufeAn(srv, kunde, to);
  assert.equal(res.status, HTTP_GATE_PASSIERT, `der Anruf passiert alle Sperren und scheitert erst beim Anbieter: ${await res.text()}`);
}

async function abgelehnt(srv, kunde, { to, status, grund }) {
  const res = await rufeAn(srv, kunde, to);
  assert.equal(res.status, status);
  assert.equal((await res.json()).reason, grund);
}

async function vierterAnrufAbgelehnt(srv, kunde, to) {
  for (let i = 0; i < ZIEL_DECKEL; i++) await gehtDurch(srv, kunde, to);
  await abgelehnt(srv, kunde, { to, status: HTTP_TOO_MANY, grund: "ziel_limit" });
}

test("EN-ZL-1: freigeschalteter Kunde, der 4. und 5. Anruf an die eigene Nummer in 24 h gehen durch", GRENZE, async () => {
  for (let i = 0; i < ZIEL_DECKEL + 2; i++) await gehtDurch(umgebung.normal, KUNDE_EIGENE_NUMMER, EIGENE_NUMMER);
});

test("EN-ZL-2: Kunde nicht freigeschaltet, der 4. Anruf an die eigene Nummer endet mit ziel_limit", GRENZE, () =>
  vierterAnrufAbgelehnt(umgebung.normal, KUNDE_NICHT_FREIGESCHALTET, EIGENE_NUMMER));

test("EN-ZL-2b: Schalter aus, Anrufe an die eigene Nummer sind keine Eigenanrufe und der 4. endet mit ziel_limit", GRENZE, async () => {
  await vierterAnrufAbgelehnt(umgebung.schalterAus, KUNDE_SCHALTER_AUS, EIGENE_NUMMER);
  const antwort = await abrufMitFrist(`${umgebung.schalterAus.localUrl}/api/state`, { headers: KUNDE_SCHALTER_AUS.kopf });
  const { calls } = await antwort.json();
  assert.deepEqual(
    calls.map(({ to, calleeIsOwner }) => ({ to, calleeIsOwner })),
    Array.from({ length: ZIEL_DECKEL }, () => ({ to: EIGENE_NUMMER, calleeIsOwner: false })),
  );
});

test("SG-09 freigeschalteter Kunde, der 4. Anruf an eine fremde Nummer in 24 h endet mit ziel_limit", GRENZE, () =>
  vierterAnrufAbgelehnt(umgebung.normal, KUNDE_FREMDE_NUMMER, EXTERNE_NUMMER));

test("EN-ZL-6: Stundenlimit gilt auch fuer Anrufe an die eigene Nummer", GRENZE, async () => {
  await gehtDurch(umgebung.normal, KUNDE_STUNDENLIMIT, EIGENE_NUMMER);
  await abgelehnt(umgebung.normal, KUNDE_STUNDENLIMIT, { to: EIGENE_NUMMER, status: HTTP_TOO_MANY, grund: "stundenlimit" });
});

test("EN-ZL-6b: Not-Aus sperrt auch den Anruf an die eigene Nummer, es entsteht kein Anruf", GRENZE, async () => {
  await abgelehnt(umgebung.notAus, KUNDE_NOT_AUS, { to: EIGENE_NUMMER, status: HTTP_FORBIDDEN, grund: "frozen" });
  assert.deepEqual((await umgebung.notAus.leseSpeicher()).calls, []);
});
