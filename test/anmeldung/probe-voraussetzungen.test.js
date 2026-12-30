import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { readToolResult, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { probeAgentFuerDatei } from "../helpers/probe-agent-attrappe.mjs";
import {
  PROBE_ZUGANG_SCHLUESSEL as TOKEN,
  PROBE_ZUGANG_SCHLUESSEL_ABWEICHEND as ABWEICHEND,
  PROBE_ZUGANG_SCHLUESSEL_ZU_KURZ as ZU_KURZ,
} from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;

const PROBE_AGENT = await probeAgentFuerDatei();
const PFAD = "/intern/probe/mcp";
const METHODE = "probe/voraussetzungen";
const KENNUNG = 7;
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_UNAUTH = 401;
const HTTP_ZU_VIELE = 429;
const ABRUFE_JE_MINUTE = 30;
const SOLL = Object.freeze({ auftraggeber: "Probe GmbH", vorname: "Anna" });
const GUT = Object.freeze({ status: "active", ownerName: "Probe GmbH", firstName: "Anna" });
const SECHS_WERKZEUGE = ["cancel_call", "get_agent_number", "get_call_result", "get_call_status", "list_calls", "place_call"];
const BETREIBER_NUMMER = Object.freeze({
  id: "num_probe_betreiber",
  e164: "+12722205602",
  tenantId: "owner",
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: "phnum_probe_betreiber",
});

const anfrage = (params = SOLL, abweichung = {}) => ({ jsonrpc: "2.0", id: KENNUNG, method: METHODE, params, ...abweichung });

const FREMDER_MANDANT = Object.freeze({ id: "t_probe_fremd", ...GUT });

const aufraeumen = [];
let standard;
let ohneWert;
let zuKurzerWert;

function starte(env = {}) {
  const start = starteHermesAufTestdatenbank({
    env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: PROBE_AGENT.url, ...env },
    seed: seedState({ tenants: [{ id: "owner", ...GUT }, FREMDER_MANDANT], numbers: [BETREIBER_NUMMER] }),
    ownerNumber: null,
  });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  return start;
}

before(async () => {
  [standard, ohneWert, zuKurzerWert] = await Promise.all([
    starte(),
    starte({ HERMES_PROBE_TOKEN: "" }),
    starte({ HERMES_PROBE_TOKEN: ZU_KURZ }),
  ]);
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

let letzteAdresse = 0;
function neueAdresse() {
  letzteAdresse += 1;
  return `203.0.113.${letzteAdresse}`;
}

function zugangZu(srv) {
  const adresse = neueAdresse();
  const senden = (body, token = TOKEN, { suche = "", kopf = {} } = {}) =>
    abrufMitFrist(`${srv.localUrl}${PFAD}${suche}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-forwarded-for": adresse,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...kopf,
      },
      body: JSON.stringify(body),
    });
  return { srv, adresse, senden };
}

const BETREIBER_SETZEN_SQL = "UPDATE tenant SET status = $1, owner_name = $2, first_name = $3 WHERE id = 'owner'";

async function mitBetreiber({ status, ownerName = null, firstName = null } = GUT) {
  await standard.sql(BETREIBER_SETZEN_SQL, [status, ownerName, firstName]);
  return zugangZu(standard);
}

async function jsonVon(antwort) {
  assert.equal(antwort.status, HTTP_OK);
  assert.match(antwort.headers.get("content-type"), /^application\/json/);
  return antwort.json();
}

async function maengelVon(senden, soll = SOLL) {
  return (await jsonVon(await senden(anfrage(soll)))).result.maengel;
}

async function erwarteMaengel(owner, maengel) {
  const { senden } = await mitBetreiber(owner);
  assert.deepEqual(await maengelVon(senden), maengel);
}

test("Vorab: ein guter Zustand ergibt eine leere Mängelliste mit der Kennung der Anfrage", async () => {
  const { senden } = await mitBetreiber();
  assert.deepEqual(await jsonVon(await senden(anfrage())), { jsonrpc: "2.0", id: KENNUNG, result: { maengel: [] } });
});

test("Vorab: Leerraum um den Sollwert zählt nicht als Abweichung", async () => {
  const { senden } = await mitBetreiber();
  assert.deepEqual(await maengelVon(senden, { auftraggeber: " Probe GmbH\n", vorname: " Anna " }), []);
});

test("Vorab: Leerraum um den hinterlegten Wert zählt nicht als Abweichung", async () => {
  await erwarteMaengel({ ...GUT, ownerName: " Probe GmbH ", firstName: " Anna " }, []);
});

test("Vorab: ohne Auftraggeber-Name heißt der Mangel auftraggeber_fehlt und nicht auftraggeber_weicht_ab", async () => {
  await erwarteMaengel({ status: "active", firstName: "Anna" }, ["auftraggeber_fehlt"]);
});

test("Vorab: ohne Auftraggeber und Vorname stehen beide Mängel in der Antwort", async () => {
  await erwarteMaengel({ status: "active" }, ["auftraggeber_fehlt", "vorname_weicht_ab"]);
});

test("Vorab: ein anderer Auftraggeber heißt auftraggeber_weicht_ab", async () => {
  await erwarteMaengel({ ...GUT, ownerName: "Probe AG" }, ["auftraggeber_weicht_ab"]);
});

test("Vorab: ein anderer Vorname heißt vorname_weicht_ab", async () => {
  await erwarteMaengel({ ...GUT, firstName: "Anne" }, ["vorname_weicht_ab"]);
});

test("Vorab: ohne eigenen Vornamen gilt wie in der Begrüßung das erste Wort des Auftraggebers", async () => {
  const { senden } = await mitBetreiber({ status: "active", ownerName: "Anna Beispiel" });
  assert.deepEqual(await maengelVon(senden, { auftraggeber: "Anna Beispiel", vorname: "Anna" }), []);
  assert.deepEqual(await maengelVon(senden, { auftraggeber: "Anna Beispiel", vorname: "Beispiel" }), ["vorname_weicht_ab"]);
});

test("Vorab: ein gesperrter Mandant heißt mandant_nicht_aktiv", async () => {
  await erwarteMaengel({ ...GUT, status: "suspended" }, ["mandant_nicht_aktiv"]);
});

const STATUS_SETZEN_SQL = "UPDATE tenant SET status = $2 WHERE id = $1";

test("Vorab: sperrt eine andere Instanz den Mandanten in der Datenbank, meldet die Probe sofort mandant_nicht_aktiv", async () => {
  const { srv, senden } = await mitBetreiber();
  assert.deepEqual(await maengelVon(senden), [], "Ausgangslage: aktiv");

  await srv.sql(STATUS_SETZEN_SQL, ["owner", "suspended"]);

  assert.deepEqual(await maengelVon(senden), ["mandant_nicht_aktiv"]);
});

test("Vorab: schaltet eine andere Instanz den Mandanten in der Datenbank frei, meldet die Probe sofort keinen Mangel", async () => {
  const { srv, senden } = await mitBetreiber({ ...GUT, status: "suspended" });
  assert.deepEqual(await maengelVon(senden), ["mandant_nicht_aktiv"], "Ausgangslage: gesperrt");

  await srv.sql(STATUS_SETZEN_SQL, ["owner", "active"]);

  assert.deepEqual(await maengelVon(senden), []);
});

test("Vorab: alle Mängel stehen zusammen in fester Reihenfolge", async () => {
  await erwarteMaengel({ status: "closed", ownerName: "Probe AG", firstName: "Anne" }, [
    "mandant_nicht_aktiv",
    "auftraggeber_weicht_ab",
    "vorname_weicht_ab",
  ]);
});

test("Vorab: die Antwort nennt weder Ist- noch Sollwert", async () => {
  const { senden } = await mitBetreiber({ status: "active", ownerName: "Geheim AG", firstName: "Berta" });
  const text = await (await senden(anfrage())).text();
  for (const wert of ["Geheim", "Berta", SOLL.auftraggeber, SOLL.vorname]) assert.equal(text.includes(wert), false, wert);
  assert.match(text, /auftraggeber_weicht_ab/);
});

test("Vorab: gelesen wird nur der Betreiber-Mandant, kein Parameter und kein Header ändert das", { timeout: ZEITGRENZE_MS }, async () => {
  const { senden } = await mitBetreiber({ ...GUT, ownerName: "Probe AG" });
  const mitMandantenParameter = await senden(anfrage({ ...SOLL, tenant: FREMDER_MANDANT.id }));
  assert.equal(mitMandantenParameter.status, HTTP_UNGUELTIG);
  const mitKopf = await senden(anfrage(), TOKEN, {
    suche: `?tenant=${FREMDER_MANDANT.id}`,
    kopf: { "x-tenant-id": FREMDER_MANDANT.id },
  });
  assert.deepEqual((await jsonVon(mitKopf)).result.maengel, ["auftraggeber_weicht_ab"]);
});

const AUSSERHALB = [
  anfrage(SOLL, { jsonrpc: "1.0" }),
  anfrage(SOLL, { id: "sieben" }),
  anfrage(SOLL, { id: undefined }),
  anfrage(SOLL, { tenant: "t_probe_fremd" }),
  anfrage(undefined, { params: undefined }),
  anfrage({ auftraggeber: SOLL.auftraggeber }),
  anfrage({ vorname: SOLL.vorname }),
  anfrage({ ...SOLL, auftraggeber: "" }),
  anfrage({ ...SOLL, vorname: "" }),
  anfrage({ ...SOLL, auftraggeber: 5 }),
  anfrage({ ...SOLL, vorname: ["Anna"] }),
];

test("Vorab: ein Körper außerhalb des Schemas wird mit 400 abgewiesen, ohne Serverfehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, adresse, senden } = await mitBetreiber();
  const vorher = srv.stdout.length;
  for (const koerper of AUSSERHALB) {
    const antwort = await senden(koerper);
    assert.equal(antwort.status, HTTP_UNGUELTIG, JSON.stringify(koerper));
    assert.deepEqual(await antwort.json(), { error: "invalid_body" });
  }
  assert.deepEqual(await maengelVon(senden, { auftraggeber: "P", vorname: "A" }), [
    "auftraggeber_weicht_ab",
    "vorname_weicht_ab",
  ]);
  await senden(anfrage(), ABWEICHEND);
  await srv.warteBis(t, () => srv.stdout.includes(`auth_failed ip=${adresse} path=${PFAD} grund=probe_token`));
  assert.doesNotMatch(srv.stdout.slice(vorher), /\[error\]/);
});

async function erwarteAbgewiesen(senden, tokens) {
  for (const token of tokens) {
    const antwort = await senden(anfrage(), token);
    assert.equal(antwort.status, HTTP_UNAUTH, String(token));
    assert.deepEqual(await antwort.json(), { error: "unauthorized" });
  }
}

test("SG-39 Die Vorab-Abfrage verrät ohne gültigen Probe-Wert nichts über den Betreiber-Mandanten", async () => {
  const { senden } = await mitBetreiber();
  await erwarteAbgewiesen(senden, [null, "falsch", ABWEICHEND, TOKEN.slice(0, -1)]);
  assert.deepEqual(await maengelVon(senden), []);
});

test("Vorab: ohne gesetzten Probe-Wert antwortet die Methode immer mit 401", async () => {
  const { senden } = zugangZu(ohneWert);
  await erwarteAbgewiesen(senden, [null, "", TOKEN]);
});

test("Vorab: ein Probe-Wert unter 32 Zeichen schaltet die Methode nicht ein", async () => {
  const { senden } = zugangZu(zuKurzerWert);
  await erwarteAbgewiesen(senden, [ZU_KURZ]);
});

test("Vorab: ab dem 31. Aufruf je Minute antwortet die Methode mit 429", async () => {
  const { senden } = await mitBetreiber();
  for (let aufruf = 0; aufruf < ABRUFE_JE_MINUTE; aufruf += 1) assert.deepEqual(await maengelVon(senden), []);
  assert.equal((await senden(anfrage())).status, HTTP_ZU_VIELE);
});

test("Vorab: neben der Methode nennt tools/list weiter genau die sechs Werkzeuge", async () => {
  const { senden } = await mitBetreiber();
  assert.deepEqual(await maengelVon(senden), []);
  const { tools } = await readToolResult(await senden({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  assert.deepEqual(tools.map((werkzeug) => werkzeug.name).sort(), SECHS_WERKZEUGE);
});
