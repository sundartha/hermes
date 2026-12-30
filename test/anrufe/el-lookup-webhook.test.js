import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { after, before, test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-lookup-token-testgeheim";

const FACT_TITLE = "Grove Street Auto Repair";
const FACT_TEXT = "Open Monday to Friday, 8am to 6pm";
const GEBUEHR_JE_SUCHE_CENTS = 1;
const SUCHFRIST_MS = 6000;

const mandantVon = (fall) => `tenant_lookup_${fall}`;
const anrufVon = (fall) => `call_lookup_${fall}`;
const gespraechVon = (fall) => `conv_lookup_${fall}`;
const frageVon = (fall) => `opening hours Grove Street Auto Repair Portland ${fall}`;

const LAUFENDE_ANRUFE = [
  { fall: "starter", profil: planProfileFor("starter") },
  { fall: "business", profil: planProfileFor("business") },
  { fall: "altprofil", profil: planProfileFor("starter") },
  { fall: "ohneprofil" },
  { fall: "eingehend", profil: planProfileFor("starter"), direction: "inbound" },
  { fall: "langsam", profil: planProfileFor("starter") },
  { fall: "nebenbei", profil: planProfileFor("starter") },
  { fall: "token", profil: planProfileFor("starter") },
];
const BEENDETER_ANRUF = { fall: "beendet", profil: planProfileFor("starter"), status: "completed" };

function bestand() {
  const faelle = [...LAUFENDE_ANRUFE, BEENDETER_ANRUF];
  return seedState({
    tenants: faelle.map(({ fall }) => ({ id: mandantVon(fall), status: "active" })),
    calls: faelle.map(({ fall, direction = "outbound", status = "active" }) =>
      seedCall({ id: anrufVon(fall), tenantId: mandantVon(fall), elevenlabsConversationId: gespraechVon(fall), direction, status, maxDurationS: 300 }),
    ),
    profiles: Object.fromEntries(faelle.filter(({ profil }) => profil).map(({ fall, profil }) => [mandantVon(fall), profil])),
  });
}

async function starteSuchdienst() {
  const ereignisse = new EventEmitter();
  const anfragen = [];
  const ohneAntwort = new Set();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const { query } = JSON.parse(raw);
      anfragen.push(query);
      ereignisse.emit("aenderung");
      if (ohneAntwort.has(query)) return;
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: FACT_TITLE, url: "https://x.invalid", highlights: [FACT_TEXT] }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    ereignisse,
    anfragen,
    ohneAntwort,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

const umgebung = {};

const starteHermes = (toolToken) =>
  starteHermesAufTestdatenbank({
    env: {
      EXA_API_KEY: "exa-test-key",
      EXA_API_BASE: umgebung.suchdienst.url,
      ELEVENLABS_TOOL_TOKEN: toolToken,
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      MULTI_TENANT: "true",
    },
    seed: bestand(),
  });

before(async () => {
  umgebung.suchdienst = await starteSuchdienst();
  umgebung.srv = await starteHermes(TOOL_TOKEN);
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.suchdienst?.close();
}, GRENZE);

const schlageNach = (srv, { gespraech, frage, token }) =>
  abrufMitFrist(`${srv.localUrl}${LOOKUP_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token === undefined ? {} : { [TOOL_TOKEN_HEADER]: token }) },
    body: JSON.stringify({ conversation_id: gespraech, query: frage }),
  });

const schlageImAnrufNach = (fall) => schlageNach(umgebung.srv, { gespraech: gespraechVon(fall), frage: frageVon(fall), token: TOOL_TOKEN });

async function gebuehrenUndEintraege(srv) {
  const { calls, usage = {} } = await srv.leseSpeicher();
  return {
    gebuehren: Object.fromEntries(Object.entries(usage).map(([mandant, { costCents = 0 }]) => [mandant, costCents]).filter(([, cents]) => cents > 0)),
    eintraege: Object.fromEntries(calls.filter(({ lookupLog }) => lookupLog?.length).map(({ id, lookupLog }) => [id, lookupLog])),
  };
}

async function warteBisProtokollGeschrieben(t, srv) {
  const ab = srv.stdout.length;
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => srv.stdout.slice(ab).includes("[voice-signature]"));
}

async function pruefeAblehnung(t, srv, { gespraech, frage, token, status }) {
  const { anfragen } = umgebung.suchdienst;
  const anfragenVorher = anfragen.length;
  const vorher = await gebuehrenUndEintraege(srv);

  const res = await schlageNach(srv, { gespraech, frage, token });

  assert.equal(res.status, status);
  if (status === HTTP_NOT_FOUND) assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  assert.equal(anfragen.length, anfragenVorher, "keine Anfrage beim Suchdienst");
  assert.deepEqual(await gebuehrenUndEintraege(srv), vorher, "keine Gebühr und kein Eintrag am Anruf");
  await warteBisProtokollGeschrieben(t, srv);
  assert.equal(srv.stdout.includes(frage), false, "die Suchfrage steht nicht im Protokoll");
}

async function pruefeTreffer(fall) {
  const { srv, suchdienst } = umgebung;
  const anfragenVorher = suchdienst.anfragen.length;

  const res = await schlageImAnrufNach(fall);

  assert.equal(res.status, HTTP_OK);
  const antwort = await res.json();
  assert.equal(antwort.status, "ok");
  assert.ok(antwort.answer.includes(FACT_TEXT), `die Antwort trägt den Treffer: ${antwort.answer}`);
  assert.equal(suchdienst.anfragen.length - anfragenVorher, 1, "genau eine Anfrage beim Suchdienst");
  assert.equal((await gebuehrenUndEintraege(srv)).gebuehren[mandantVon(fall)], GEBUEHR_JE_SUCHE_CENTS, "genau 1 Cent beim Mandanten gebucht");
}

const profilVon = async (fall) => (await umgebung.srv.sql("SELECT data FROM profile WHERE tenant_id = $1", [mandantVon(fall)])).rows;

for (const { fall, name } of [
  { fall: "starter", name: "ausgehend, Tarif starter" },
  { fall: "business", name: "ausgehend, Tarif business" },
  { fall: "eingehend", name: "eingehend, Tarif starter" },
]) {
  test(`Im laufenden Anruf schlägt der Agent nach und bekommt den Treffer, der Kunde zahlt 1 Cent (#8549): ${name}`, GRENZE, () => pruefeTreffer(fall));
}

test("Im laufenden Anruf schlägt der Agent auch nach, wenn im gespeicherten Profil noch allowLookup: false steht (#8549)", GRENZE, async () => {
  await umgebung.srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [mandantVon("altprofil"), JSON.stringify({ allowLookup: false })]);
  const [{ data }] = await profilVon("altprofil");
  assert.equal(data.allowLookup, false, "Vorbedingung: der alte Wert ist gespeichert");
  await pruefeTreffer("altprofil");
});

test("Im laufenden Anruf schlägt der Agent auch für ein Konto ohne gespeichertes Profil nach (#8549)", GRENZE, async () => {
  assert.deepEqual(await profilVon("ohneprofil"), [], "Vorbedingung: das Konto hat kein Profil");
  await pruefeTreffer("ohneprofil");
});

test("Antwortet der Suchdienst 6 Sekunden lang nicht, bekommt der Agent einen Text zum Weiterreden, und die Suche ist bezahlt", GRENZE, async (t) => {
  const { srv, suchdienst } = umgebung;
  suchdienst.ohneAntwort.add(frageVon("langsam"));
  await srv.uhr.anhalten();
  let beantwortet = false;
  const abruf = schlageImAnrufNach("langsam").finally(() => (beantwortet = true));
  await srv.warteBis(t, () => suchdienst.anfragen.includes(frageVon("langsam")), [suchdienst.ereignisse]);

  await srv.uhr.vorstellen(SUCHFRIST_MS - 1);
  assert.equal((await schlageImAnrufNach("nebenbei")).status, HTTP_OK);
  assert.equal(beantwortet, false, "1 ms vor Ablauf der Frist wartet Hermes noch auf den Suchdienst");
  await srv.uhr.vorstellen(1);

  const res = await abruf;
  assert.equal(res.status, HTTP_OK);
  const antwort = await res.json();
  assert.equal(antwort.status, "no_results");
  assert.ok(antwort.answer.trim().length > 0, "der Agent bekommt einen Text zum Weiterreden");
  const { gebuehren, eintraege } = await gebuehrenUndEintraege(srv);
  assert.equal(gebuehren[mandantVon("langsam")], GEBUEHR_JE_SUCHE_CENTS, "die ausgelöste Suche ist bezahlt");
  assert.deepEqual(eintraege[anrufVon("langsam")].map(({ ok }) => ok), [false], "am Anruf steht eine erfolglose Suche");
});

for (const [nr, [name, token]] of [
  ["ohne Token", undefined],
  ["leeres Token", ""],
  ["falsches Token", "voellig-anderer-token"],
  ["Anfang des Tokens", TOOL_TOKEN.slice(0, -1)],
  ["Token mit Anhang", `${TOOL_TOKEN}x`],
].entries()) {
  test(`Ohne gültiges Token schlägt niemand nach, nichts wird gesucht, gebucht oder protokolliert: ${name}`, GRENZE, (t) =>
    pruefeAblehnung(t, umgebung.srv, { gespraech: gespraechVon("token"), frage: frageVon(`token ${nr}`), token, status: HTTP_FORBIDDEN }));
}

for (const [name, fall] of [
  ["erfundene Gesprächskennung", "erfunden"],
  ["beendeter Anruf", BEENDETER_ANRUF.fall],
]) {
  test(`Ohne laufenden Anruf wird nichts gesucht, gebucht oder protokolliert: ${name}`, GRENZE, (t) =>
    pruefeAblehnung(t, umgebung.srv, { gespraech: gespraechVon(fall), frage: frageVon(fall), token: TOOL_TOKEN, status: HTTP_NOT_FOUND }));
}

test("Ist am Server kein Token gesetzt, wird jeder Aufruf abgelehnt, auch einer mit leerem Token", GRENZE, async (t) => {
  const srv = await starteHermes("");
  try {
    for (const [nr, token] of [undefined, "", TOOL_TOKEN].entries()) {
      await pruefeAblehnung(t, srv, { gespraech: gespraechVon("token"), frage: frageVon(`serverleer ${nr}`), token, status: HTTP_FORBIDDEN });
    }
  } finally {
    await srv.stop();
  }
});
