import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { halteDatenbankAn, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../../src/begriffe/speicher.ts";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TORE_PASSIERT = 502;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";
const NUMMER_NICHT_LESBAR = "+4915100000003";
const NUMMER_HAENGT = "+4915100000004";
const NUMMER_IN_GESPERRTEM_LAND = "+436601234567";
const US_ZIEL_OHNE_VORWAHL = "2025550123";
const US_ZIEL = "+12025550123";
const INHABER = "Alice Beispiel";

const ANZAHL_FAELLE = 6;
const mandanten = vorspannMandanten({
  kennung: "eigene_nummer",
  anzahl: ANZAHL_FAELLE,
  angaben: { firstName: "Alice", ownerName: INHABER, country: "DE" },
});
const nummerBeimStart = new Map();

function neuerMandant({ privateNumber = null } = {}) {
  const mandant = mandanten.naechster();
  nummerBeimStart.set(mandant.id, privateNumber);
  return mandant;
}

const FALL = Object.freeze({
  geaendert: neuerMandant({ privateNumber: NUMMER_ALT }),
  geloescht: neuerMandant({ privateNumber: NUMMER_ALT }),
  zielGrenze: neuerMandant({ privateNumber: NUMMER_ALT }),
  land: neuerMandant(),
  nichtLesbar: neuerMandant({ privateNumber: NUMMER_NICHT_LESBAR }),
  haengt: neuerMandant({ privateNumber: NUMMER_HAENGT }),
});

const starteInstanzB = (env = {}) =>
  starteHermesAufTestdatenbank({
    env: {
      ...mandanten.env,
      MULTI_TENANT: "true",
      ALLOWED_COUNTRY_CODES: "+1,+49",
      ...env,
    },
    seed: seedState({
      ...mandanten.saat,
      tenants: mandanten.saat.tenants.map((zeile) => ({ ...zeile, privateNumber: nummerBeimStart.get(zeile.id) })),
    }),
  });

let instanzB;
before(async () => {
  instanzB = await starteInstanzB();
}, { timeout: ZEITGRENZE_MS });
after(() => instanzB?.stop());

const nummerAufA = (srv, mandant, nummer) => srv.sql("UPDATE tenant SET private_number = $2 WHERE id = $1", [mandant.id, nummer]);
const landAufA = (srv, mandant, { land, zeitzone }) =>
  srv.sql("UPDATE tenant SET country = $2, timezone = $3 WHERE id = $1", [mandant.id, land, zeitzone]);

let auftragNr = 0;
async function rufeAn(srv, mandant, to) {
  auftragNr += 1;
  const auftrag = `Auftrag ${auftragNr}`;
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mandant.kopf },
    body: JSON.stringify({ to, objective: auftrag, opening_sentence: `Es geht um Folgendes: ${auftrag}.` }),
  });
  const body = await antwort.json();
  const call = body.callId ? (await srv.leseSpeicher()).calls.find((c) => c.id === body.callId) : null;
  return { status: antwort.status, body, call, auftrag };
}

function gesprochenerErsterSatz(srv, auftrag) {
  const { pfade, rohkoerper } = srv.vorspannAttrappe;
  const texte = rohkoerper.filter((_, index) => pfade[index].startsWith("/v1/text-to-speech/")).map((roh) => JSON.parse(roh).text);
  const treffer = texte.filter((text) => new RegExp(`\\b${auftrag}\\b`).test(text));
  assert.equal(treffer.length, 1, `genau ein gesprochener Satz zu ${auftrag}: ${JSON.stringify(texte)}`);
  return treffer[0];
}

function pruefeEigenanruf(srv, { status, body, call, auftrag }) {
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  assert.equal(call.calleeIsOwner, true, "der Anruf an die eigene Nummer gilt als Eigenanruf");
  const satz = gesprochenerErsterSatz(srv, auftrag);
  assert.ok(!satz.includes(INHABER), `der Agent spricht den Kunden direkt an, statt ihn als Auftraggeber zu nennen: ${satz}`);
}

function pruefeVolleOffenlegung(srv, { status, body, call, auftrag }) {
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  assert.equal(call.calleeIsOwner, false, "der Anruf gilt nicht als Eigenanruf");
  const satz = gesprochenerErsterSatz(srv, auftrag);
  assert.ok(satz.includes(INHABER), `der erste Satz nennt, in wessen Auftrag die KI anruft: ${satz}`);
}

async function bLiestDenKundenVorDerAenderung(mandant) {
  const ergebnis = await rufeAn(instanzB, mandant, NUMMER_IN_GESPERRTEM_LAND);
  assert.equal(ergebnis.status, HTTP_FORBIDDEN, `Ausgangslage: B liest den Kunden und lehnt das Land ab: ${JSON.stringify(ergebnis.body)}`);
  assert.equal(ergebnis.body.reason, "land");
}

async function anrufeImSpeicher(srv, mandant) {
  const { rows } = await srv.sql("SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1", [mandant.id]);
  return rows[0].anzahl;
}

async function wirdNichtGewaehlt({ status, body }, mandant) {
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${status} ${JSON.stringify(body)}`);
  assert.equal(body.error, "gate_error");
  assert.equal(await anrufeImSpeicher(instanzB, mandant), 0, "es entsteht kein Anruf, also wird auch nicht gewaehlt");
}

const EINSTELLUNGEN_ANLEGEN_SQL = `INSERT INTO settings
  (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false) ON CONFLICT DO NOTHING`;

async function kundeLesen(mandant) {
  await instanzB.sql(EINSTELLUNGEN_ANLEGEN_SQL, [mandant.id]);
  return { tabelle: "settings", bei: "lesen", wenn: `gelesen.tenant_id = '${mandant.id}'` };
}

test("aendert A die eigene Nummer, beginnt ein Anruf auf B an die alte Nummer mit dem vollen Offenlegungssatz, an die neue als Eigenanruf", async () => {
  const mandant = FALL.geaendert;
  await bLiestDenKundenVorDerAenderung(mandant);
  await nummerAufA(instanzB, mandant, NUMMER_NEU);

  pruefeVolleOffenlegung(instanzB, await rufeAn(instanzB, mandant, NUMMER_ALT));
  pruefeEigenanruf(instanzB, await rufeAn(instanzB, mandant, NUMMER_NEU));
});

test("loescht A die eigene Nummer, ist die alte Nummer auf B kein Eigentuemer mehr", async () => {
  const mandant = FALL.geloescht;
  await bLiestDenKundenVorDerAenderung(mandant);
  await nummerAufA(instanzB, mandant, null);

  pruefeVolleOffenlegung(instanzB, await rufeAn(instanzB, mandant, NUMMER_ALT));
});

test("aendert A die eigene Nummer, gilt auf B die Ziel-Grenze wieder fuer die alte Nummer und nicht mehr fuer die neue", async (t) => {
  const mandant = FALL.zielGrenze;
  const anbieter = await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "enzi", [mandant.id]);
  t.after(() => anbieter.close());
  const srv = await starteInstanzB({ ...anbieter.env, PER_TARGET_CALL_CAP: "1" });
  t.after(() => srv.stop());
  for (const ziel of [NUMMER_ALT, NUMMER_NEU]) {
    const frueher = await rufeAn(srv, mandant, ziel);
    assert.equal(frueher.status, HTTP_TORE_PASSIERT, `Ausgangslage: ein frueherer Anruf an ${ziel}: ${JSON.stringify(frueher.body)}`);
  }
  await nummerAufA(srv, mandant, NUMMER_NEU);
  const anrufeVorher = await anrufeImSpeicher(srv, mandant);

  const alt = await rufeAn(srv, mandant, NUMMER_ALT);
  const anrufeNachAlt = await anrufeImSpeicher(srv, mandant);
  const neu = await rufeAn(srv, mandant, NUMMER_NEU);

  assert.equal(alt.status, HTTP_TOO_MANY_REQUESTS, `erhalten ${alt.status} ${JSON.stringify(alt.body)}`);
  assert.equal(alt.body.reason, "ziel_limit");
  assert.equal(anrufeNachAlt, anrufeVorher, "fuer die alte Nummer entsteht kein neuer Anruf-Datensatz, also wird nicht gewaehlt");
  assert.equal(neu.status, HTTP_TORE_PASSIERT, `die neue eigene Nummer ist von der Ziel-Grenze ausgenommen: ${JSON.stringify(neu.body)}`);
});

test("aendert A das Land, ergaenzt B eine Nummer ohne Laendervorwahl mit der Vorwahl des neuen Landes", async () => {
  const mandant = FALL.land;
  await bLiestDenKundenVorDerAenderung(mandant);
  await landAufA(instanzB, mandant, { land: "US", zeitzone: "America/New_York" });

  const ergebnis = await rufeAn(instanzB, mandant, US_ZIEL_OHNE_VORWAHL);

  assert.equal(ergebnis.status, HTTP_OK, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
  assert.equal(ergebnis.call.to, US_ZIEL);
});

test("ist der Kunde auf B nicht lesbar, wird nicht gewaehlt: 503 gate_error", async (t) => {
  const mandant = FALL.nichtLesbar;
  const stoerung = await stoereDatenbank(t, instanzB.sql, await kundeLesen(mandant));

  const ergebnis = await rufeAn(instanzB, mandant, NUMMER_NICHT_LESBAR);
  await stoerung.beheben();

  await wirdNichtGewaehlt(ergebnis, mandant);
});

test("antwortet die Datenbank beim Lesen des Kunden auf B nicht innerhalb der Frist, wird nicht gewaehlt: 503 gate_error", async (t) => {
  const mandant = FALL.haengt;
  const lesen = await halteDatenbankAn(t, instanzB, await kundeLesen(mandant));
  await instanzB.uhr.anhalten();

  const anruf = rufeAn(instanzB, mandant, NUMMER_HAENGT);
  await lesen.erreicht(t);
  await instanzB.uhr.vorstellen(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
  const ergebnis = await anruf;
  await lesen.beheben();

  await wirdNichtGewaehlt(ergebnis, mandant);
});
