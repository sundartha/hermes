import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { NO_TENANT_SUBJECT, OAUTH_SUBJECT } from "../mcp-draht-pfade.js";
import { readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { PROBE_ZUGANG_SCHLUESSEL } from "./erfundene-geheimnisse.js";
import { zaehlerWirft } from "./messung-wirft.js";
import { metrikenVon, startEmpfaenger } from "./otlp-empfaenger.js";
import { exportNachJetzt, merkmaleVon, messwerteUmgebung } from "./wartezeit-export.js";
import {
  CHATGPT_ADRESSE, WERKZEUGAUFRUFE,
  mcpAnfrage, neueWerkzeugaufrufe, werkzeugaufrufeBisJetzt,
} from "./werkzeugaufrufe-export.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANRUF = "call_werkzeugzaehlung";
const EINEN_ANRUF_LESEN = /FROM call c WHERE .*twilio_sid = \$1/s;
const ERFUNDENE_NAMEN = Array.from({ length: 40 }, (_, nr) => `erfundenes_werkzeug_${nr}`);

async function starteWelt(zusatz = {}) {
  const empfaenger = await startEmpfaenger();
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({ calls: [seedCall({ id: ANRUF, status: "completed", endedAt: "2026-12-29T10:00:00.000Z" })] }),
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      OWNER_IDP_SUBJECT: OAUTH_SUBJECT,
      HERMES_PROBE_TOKEN: PROBE_ZUGANG_SCHLUESSEL,
      MCP_UI_ENABLED: "false",
      ...messwerteUmgebung(empfaenger),
      ...zusatz,
    },
  });
  return {
    srv,
    empfaenger,
    kunde: await idp.sign({ sub: OAUTH_SUBJECT }),
    ohneKonto: await idp.sign({ sub: NO_TENANT_SUBJECT }),
    async stop() {
      await srv.stop();
      await idp.close();
      await empfaenger.stop();
    },
  };
}

let welt;

before(async () => {
  welt = await starteWelt();
}, ZEITGRENZE);

after(() => welt?.stop());

const sende = ({ srv, kunde }, nachricht, angaben = {}) => mcpAnfrage(`${srv.localUrl}/mcp`, { nachricht, token: kunde, ...angaben });

const rufe = async (hermes, { name, argumente = { language: "de" }, ...angaben }) =>
  readToolResult(await sende(hermes, toolCall(name, argumente), angaben));

async function gelingt(hermes, aufruf) {
  const antwort = await rufe(hermes, aufruf);
  assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
}

async function scheitert(hermes, aufruf) {
  const antwort = await rufe(hermes, aufruf);
  assert.equal(antwort.isError, true, JSON.stringify(antwort));
}

test("Ruft ein Assistent list_calls erfolgreich auf, zählt Hermes genau einen gelungenen Aufruf", ZEITGRENZE, async (t) => {
  const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

  await gelingt(welt, { name: "list_calls" });

  assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), { "list_calls ok andere": 1 });
});

test("Kommt der Aufruf von einer Adresse von ChatGPT, zählt er auch bei abgeschalteter Oberfläche für ChatGPT", ZEITGRENZE, async (t) => {
  const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

  await gelingt(welt, { name: "list_calls", adresse: CHATGPT_ADRESSE });

  assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), { "list_calls ok chatgpt": 1 });
});

for (const { fall, aufruf, gezaehlt } of [
  {
    fall: "Fehlt die Nummer des Anrufs in den Argumenten",
    aufruf: () => ({ name: "get_call_result", argumente: { language: "de" } }),
    gezaehlt: { "get_call_result fehler andere": 1 },
  },
  {
    fall: "Antwortet das Werkzeug mit einem Fehler, weil es den Anruf nicht gibt",
    aufruf: () => ({ name: "get_call_result", argumente: { call_id: "call_gibt_es_nicht", language: "de" } }),
    gezaehlt: { "get_call_result fehler andere": 1 },
  },
  {
    fall: "Gehört zur Anmeldung kein Hermes-Konto",
    aufruf: ({ ohneKonto }) => ({ name: "list_calls", token: ohneKonto }),
    gezaehlt: { "list_calls fehler andere": 1 },
  },
])
  test(`${fall}, zählt Hermes genau einen gescheiterten Aufruf`, ZEITGRENZE, async (t) => {
    const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

    await scheitert(welt, aufruf(welt));

    assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), gezaehlt);
  });

test("40 erfundene Werkzeugnamen zählen alle unter unbekannt, und keiner steht in den Messwerten", ZEITGRENZE, async (t) => {
  const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

  for (const name of ERFUNDENE_NAMEN) await scheitert(welt, { name });

  assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), { "unbekannt fehler andere": 40 });
  const messwerte = JSON.stringify(await exportNachJetzt(t, welt.empfaenger));
  assert.deepEqual(ERFUNDENE_NAMEN.filter((name) => messwerte.includes(name)), []);
});

test("Stehen drei Aufrufe und eine Frage nach der Werkzeugliste in einer Anfrage, zählt Hermes die drei Aufrufe einzeln", ZEITGRENZE, async (t) => {
  const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

  const antwort = await sende(welt, [
    { ...toolCall("list_calls", { language: "de" }), id: 1 },
    { ...toolCall("list_calls", { language: "en" }), id: 2 },
    { ...toolCall("get_call_result", { call_id: "call_gibt_es_nicht", language: "de" }), id: 3 },
    { jsonrpc: "2.0", id: 4, method: "tools/list" },
  ]);
  assert.equal(antwort.status, 200);
  await antwort.text();

  assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), { "list_calls ok andere": 2, "get_call_result fehler andere": 1 });
});

test("Die interne Probe zählt nicht, der Aufruf eines Kunden daneben schon", ZEITGRENZE, async (t) => {
  const vorher = await werkzeugaufrufeBisJetzt(t, welt.empfaenger);

  const probe = await mcpAnfrage(`${welt.srv.localUrl}/intern/probe/mcp`, {
    nachricht: toolCall("get_agent_number", { language: "de" }),
    token: PROBE_ZUGANG_SCHLUESSEL,
  });
  assert.notEqual((await readToolResult(probe)).isError, true);
  await gelingt(welt, { name: "list_calls" });

  assert.deepEqual(await neueWerkzeugaufrufe(t, welt.empfaenger, vorher), { "list_calls ok andere": 1 });
});

const beendeteAnfragen = (export_, route) => {
  const punkte = metrikenVon(export_).find(({ name }) => name === "hermes.http.server.duration")?.histogram.dataPoints ?? [];
  return punkte.filter((punkt) => merkmaleVon(punkt).route === route).reduce((summe, { count }) => summe + Number(count), 0);
};

test("Legt der Assistent auf, bevor das Werkzeug fertig ist, zählt der Aufruf danach trotzdem genau einmal", ZEITGRENZE, async (t) => {
  const eigene = await starteWelt();
  const { srv, empfaenger } = eigene;
  const exportiert = (bedingung) => warteBis(t, { quellen: [empfaenger.ereignisse] }, () => empfaenger.exporte.some(bedingung));
  try {
    const verbindung = new AbortController();
    await srv.stoeren.haengend(EINEN_ANRUF_LESEN);
    const aufruf = rufe(eigene, { name: "get_call_status", argumente: { call_id: ANRUF, language: "de" }, signal: verbindung.signal });
    const abgebrochen = assert.rejects(aufruf);
    await srv.warteBis(t, async () => (await srv.stoeren.gehalten()) > 0);
    verbindung.abort();
    await abgebrochen;
    await exportiert((export_) => beendeteAnfragen(export_, "/mcp") === 1);
    assert.deepEqual(await werkzeugaufrufeBisJetzt(t, empfaenger), {}, "solange das Werkzeug arbeitet, ist nichts gezählt");

    await srv.stoeren.aufheben();
    await exportiert((export_) => metrikenVon(export_).some(({ name }) => name === WERKZEUGAUFRUFE));

    assert.deepEqual(await werkzeugaufrufeBisJetzt(t, empfaenger), { "get_call_status ok andere": 1 });
  } finally {
    await eigene.stop();
  }
});

test("Scheitert das Zählen, bekommt der Assistent dieselben Antworten wie sonst", ZEITGRENZE, async () => {
  const zaehler = zaehlerWirft(WERKZEUGAUFRUFE);
  const gestoert = await starteWelt(zaehler.umgebung);
  try {
    const gelungen = { name: "get_call_result", argumente: { call_id: ANRUF, language: "de" } };
    const gescheitert = { name: "get_call_result", argumente: { call_id: "call_gibt_es_nicht", language: "de" } };
    await gelingt(welt, gelungen);
    await scheitert(welt, gescheitert);

    assert.deepEqual(await rufe(gestoert, gelungen), await rufe(welt, gelungen));
    assert.deepEqual(await rufe(gestoert, gescheitert), await rufe(welt, gescheitert));
    assert.equal(zaehler.gescheitert(gestoert.srv), 2, "so oft ist das Zählen gescheitert");
  } finally {
    await gestoert.stop();
  }
});
