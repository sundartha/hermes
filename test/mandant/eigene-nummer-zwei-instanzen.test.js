import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";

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
const SICHTBARE_ENDZIFFERN = 4;
const KUNDE_LESEN = /FROM tenant t\s/;

const ANZAHL_FAELLE = 8;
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
  gespeichert: neuerMandant(),
  geaendert: neuerMandant({ privateNumber: NUMMER_ALT }),
  geloescht: neuerMandant({ privateNumber: NUMMER_ALT }),
  zielGrenze: neuerMandant({ privateNumber: NUMMER_ALT }),
  land: neuerMandant(),
  nichtLesbar: neuerMandant({ privateNumber: NUMMER_NICHT_LESBAR }),
  haengt: neuerMandant({ privateNumber: NUMMER_HAENGT }),
  nichtErlaubt: neuerMandant(),
});
const ERLAUBTE_IDS = Object.values(FALL)
  .filter((mandant) => mandant !== FALL.nichtErlaubt)
  .map((mandant) => mandant.id);

const starteInstanzB = (env = {}) =>
  starteHermesAufPglite({
    env: {
      ...mandanten.env,
      MULTI_TENANT: "true",
      ALLOWED_COUNTRY_CODES: "+1,+49",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: ERLAUBTE_IDS.join(","),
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

async function pruefeGateError(t, srv, { mandant, nummer, ergebnis }) {
  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
  assert.equal(ergebnis.body.error, "gate_error");
  const maskierteNummer = `to=***${nummer.slice(-SICHTBARE_ENDZIFFERN)}#`;
  const auditZeilen = () =>
    srv.stdout.split("\n").filter((zeile) => /\[audit\] place_call_denied .*grund=gate_error/.test(zeile) && zeile.includes(maskierteNummer));
  await srv.warteBis(t, () => auditZeilen().length > 0);
  assert.equal(auditZeilen().length, 1, auditZeilen().join("\n"));
  assert.equal(await anrufeImSpeicher(srv, mandant), 0, "es entsteht kein Anruf-Datensatz, also wird auch nicht gewaehlt");
}

test("eine Nummer, die A speichert, erkennt B als eigene, ohne die Kopie nachzuladen", async () => {
  const mandant = FALL.gespeichert;
  await bLiestDenKundenVorDerAenderung(mandant);
  await nummerAufA(instanzB, mandant, NUMMER_ALT);

  pruefeEigenanruf(instanzB, await rufeAn(instanzB, mandant, NUMMER_ALT));
});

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

test("ist die Kundenzeile auf B nicht lesbar, wird nicht gewaehlt: 503 gate_error mit Audit", async (t) => {
  await instanzB.stoeren.mitFehler(KUNDE_LESEN);

  let ergebnis;
  try {
    ergebnis = await rufeAn(instanzB, FALL.nichtLesbar, NUMMER_NICHT_LESBAR);
  } finally {
    await instanzB.stoeren.aufheben();
  }

  await pruefeGateError(t, instanzB, { mandant: FALL.nichtLesbar, nummer: NUMMER_NICHT_LESBAR, ergebnis });
});

test("antwortet die Kundenzeile auf B nicht innerhalb der Frist, wird nicht gewaehlt: 503 gate_error mit Audit", async (t) => {
  await instanzB.stoeren.haengend(KUNDE_LESEN);

  let ergebnis;
  try {
    ergebnis = await rufeAn(instanzB, FALL.haengt, NUMMER_HAENGT);
  } finally {
    await instanzB.stoeren.aufheben();
  }

  await pruefeGateError(t, instanzB, { mandant: FALL.haengt, nummer: NUMMER_HAENGT, ergebnis });
});

test("ein Mandant ausserhalb der Allowlist bleibt kein Eigentuemer, auch mit gleicher Nummer", async () => {
  const mandant = FALL.nichtErlaubt;
  await bLiestDenKundenVorDerAenderung(mandant);
  await nummerAufA(instanzB, mandant, NUMMER_ALT);

  pruefeVolleOffenlegung(instanzB, await rufeAn(instanzB, mandant, NUMMER_ALT));
});

async function speicherInstanz(db) {
  const runner = { withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) };
  const store = makePgStoreMitSperre(runner);
  await store.init();
  return store;
}

async function zweiSpeicher() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await speicherInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, ["T"]);
  await db.query(`INSERT INTO tenant (id, status, owner_name, first_name, country) VALUES ('T', 'active', 'Alice Beispiel', 'Alice', 'DE')`);
  return { a: await speicherInstanz(db), b: await speicherInstanz(db) };
}

test("A liest die eigene Nummer sofort nach dem bestaetigten Speichern, ohne auf die Schreibreihe zu warten", async () => {
  const { a } = await zweiSpeicher();

  await eigeneNummerVerbinden(a, "T", NUMMER_ALT);

  assert.equal((await a.kunde("T")).privateNumber, NUMMER_ALT);
});

test("ein Mandant ohne Nummer liefert null", async () => {
  const { b } = await zweiSpeicher();

  assert.equal((await b.kunde("T")).privateNumber, null);
});
