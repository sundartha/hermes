import assert from "node:assert/strict";
import { test } from "node:test";

import { mcpPost, readToolResult, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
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

async function mitMandant({ owner = GUT, weitere = [], env = {} }, lauf) {
  const srv = await starteHermesAufPglite({
    env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: PROBE_AGENT.url, ...env },
    seed: seedState({ tenants: [{ id: "owner", ...owner }, ...weitere], numbers: [BETREIBER_NUMMER] }),
    ownerNumber: null,
  });
  const senden = (body, token = TOKEN) => mcpPost(`${srv.localUrl}${PFAD}`, token, body);
  try {
    await lauf({ srv, senden });
  } finally {
    await srv.stop();
  }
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
  await mitMandant({ owner }, async ({ senden }) => {
    assert.deepEqual(await maengelVon(senden), maengel);
  });
}

test("Vorab: ein guter Zustand ergibt eine leere Mängelliste mit der Kennung der Anfrage", async () => {
  await mitMandant({}, async ({ senden }) => {
    assert.deepEqual(await jsonVon(await senden(anfrage())), { jsonrpc: "2.0", id: KENNUNG, result: { maengel: [] } });
  });
});

test("Vorab: Leerraum um den Sollwert zählt nicht als Abweichung", async () => {
  await mitMandant({}, async ({ senden }) => {
    assert.deepEqual(await maengelVon(senden, { auftraggeber: " Probe GmbH\n", vorname: " Anna " }), []);
  });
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
  await mitMandant({ owner: { status: "active", ownerName: "Anna Beispiel" } }, async ({ senden }) => {
    assert.deepEqual(await maengelVon(senden, { auftraggeber: "Anna Beispiel", vorname: "Anna" }), []);
    assert.deepEqual(await maengelVon(senden, { auftraggeber: "Anna Beispiel", vorname: "Beispiel" }), ["vorname_weicht_ab"]);
  });
});

test("Vorab: ein gesperrter Mandant heißt mandant_nicht_aktiv", async () => {
  await erwarteMaengel({ ...GUT, status: "suspended" }, ["mandant_nicht_aktiv"]);
});

const STATUS_SETZEN_SQL = "UPDATE tenant SET status = $2 WHERE id = $1";

test("Vorab: sperrt eine andere Instanz den Mandanten in der Datenbank, meldet die Probe sofort mandant_nicht_aktiv", async () => {
  await mitMandant({}, async ({ srv, senden }) => {
    assert.deepEqual(await maengelVon(senden), [], "Ausgangslage: aktiv");

    await srv.sql(STATUS_SETZEN_SQL, ["owner", "suspended"]);

    assert.deepEqual(await maengelVon(senden), ["mandant_nicht_aktiv"]);
  });
});

test("Vorab: schaltet eine andere Instanz den Mandanten in der Datenbank frei, meldet die Probe sofort keinen Mangel", async () => {
  await mitMandant({ owner: { ...GUT, status: "suspended" } }, async ({ srv, senden }) => {
    assert.deepEqual(await maengelVon(senden), ["mandant_nicht_aktiv"], "Ausgangslage: gesperrt");

    await srv.sql(STATUS_SETZEN_SQL, ["owner", "active"]);

    assert.deepEqual(await maengelVon(senden), []);
  });
});

test("Vorab: alle Mängel stehen zusammen in fester Reihenfolge", async () => {
  await erwarteMaengel({ status: "closed", ownerName: "Probe AG", firstName: "Anne" }, [
    "mandant_nicht_aktiv",
    "auftraggeber_weicht_ab",
    "vorname_weicht_ab",
  ]);
});

test("Vorab: die Antwort nennt weder Ist- noch Sollwert", async () => {
  await mitMandant({ owner: { status: "active", ownerName: "Geheim AG", firstName: "Berta" } }, async ({ senden }) => {
    const text = await (await senden(anfrage())).text();
    for (const wert of ["Geheim", "Berta", SOLL.auftraggeber, SOLL.vorname]) assert.equal(text.includes(wert), false, wert);
    assert.match(text, /auftraggeber_weicht_ab/);
  });
});

test("Vorab: gelesen wird nur der Betreiber-Mandant, kein Parameter und kein Header ändert das", { timeout: ZEITGRENZE_MS }, async () => {
  const fremd = { id: "t_probe_fremd", ...GUT };
  await mitMandant({ owner: { ...GUT, ownerName: "Probe AG" }, weitere: [fremd] }, async ({ srv, senden }) => {
    const mitMandantenParameter = await senden(anfrage({ ...SOLL, tenant: fremd.id }));
    assert.equal(mitMandantenParameter.status, HTTP_UNGUELTIG);
    const mitKopf = await abrufMitFrist(`${srv.localUrl}${PFAD}?tenant=${fremd.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-tenant-id": fremd.id },
      body: JSON.stringify(anfrage()),
    });
    assert.deepEqual((await jsonVon(mitKopf)).result.maengel, ["auftraggeber_weicht_ab"]);
  });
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
  await mitMandant({}, async ({ srv, senden }) => {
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
    await srv.warteBis(t, () => /auth_failed.*grund=probe_token/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /\[error\]/);
  });
});

async function erwarteAbgewiesen(senden, tokens) {
  for (const token of tokens) {
    const antwort = await senden(anfrage(), token);
    assert.equal(antwort.status, HTTP_UNAUTH, String(token));
    assert.deepEqual(await antwort.json(), { error: "unauthorized" });
  }
}

test("SG-39 Die Vorab-Abfrage verrät ohne gültigen Probe-Wert nichts über den Betreiber-Mandanten", async () => {
  await mitMandant({}, async ({ senden }) => {
    await erwarteAbgewiesen(senden, [null, "falsch", ABWEICHEND, TOKEN.slice(0, -1)]);
    assert.deepEqual(await maengelVon(senden), []);
  });
});

test("Vorab: ohne gesetzten Probe-Wert antwortet die Methode immer mit 401", async () => {
  await mitMandant({ env: { HERMES_PROBE_TOKEN: "" } }, async ({ senden }) => {
    await erwarteAbgewiesen(senden, [null, "", TOKEN]);
  });
});

test("Vorab: ein Probe-Wert unter 32 Zeichen schaltet die Methode nicht ein", async () => {
  await mitMandant({ env: { HERMES_PROBE_TOKEN: ZU_KURZ } }, async ({ senden }) => {
    await erwarteAbgewiesen(senden, [ZU_KURZ]);
  });
});

test("Vorab: ab dem 31. Aufruf je Minute antwortet die Methode mit 429", async () => {
  await mitMandant({}, async ({ senden }) => {
    for (let aufruf = 0; aufruf < ABRUFE_JE_MINUTE; aufruf += 1) assert.deepEqual(await maengelVon(senden), []);
    assert.equal((await senden(anfrage())).status, HTTP_ZU_VIELE);
  });
});

test("Vorab: neben der Methode nennt tools/list weiter genau die sechs Werkzeuge", async () => {
  await mitMandant({}, async ({ senden }) => {
    assert.deepEqual(await maengelVon(senden), []);
    const { tools } = await readToolResult(await senden({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    assert.deepEqual(tools.map((werkzeug) => werkzeug.name).sort(), SECHS_WERKZEUGE);
  });
});
