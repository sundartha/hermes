import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_BAD_REQUEST = 400;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-lookup-token-testgeheim";

const QUERY = "opening hours Grove Street Auto Repair Portland";
const FACT_TITLE = "Grove Street Auto Repair";
const FACT_TEXT = "Open Monday to Friday, 8am to 6pm";
const VIER_SACHFRAGEN = Object.freeze([
  "opening hours Grove Street Auto Repair Portland",
  "address Grove Street Auto Repair Portland",
  "does Grove Street Auto Repair service Toyota hybrids",
  "Grove Street Auto Repair Saturday appointments",
]);
const VERBRAUCH_UEBER_DER_DECKE = Object.freeze({ inputTokens: 0, outputTokens: 0, costEur: 99, calls: 1 });
const VERBRAUCH_UEBER_DER_DECKE_CENTS = 9900;

const LOOKUP_ON_ENV = Object.freeze({
  EXA_API_KEY: "exa-test-key",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  MULTI_TENANT: "true",
});

const ANZAHL_FAELLE = 12;
const mandanten = vorspannMandanten({ kennung: "nachschlagen", anzahl: ANZAHL_FAELLE });
const anrufe = [];
const verbrauch = {};

function neuerFall({ anruf = {}, bisherVerbraucht } = {}) {
  const { id: mandant } = mandanten.naechster();
  const call = seedCall({
    id: `call_${mandant}`,
    tenantId: mandant,
    status: "active",
    maxDurationS: 300,
    elevenlabsConversationId: `conv_${mandant}`,
    ...anruf,
  });
  anrufe.push(call);
  if (bisherVerbraucht) verbrauch[mandant] = bisherVerbraucht;
  return { mandant, callId: call.id, conversationId: call.elevenlabsConversationId };
}

const FALL = Object.freeze({
  kostendecke: neuerFall({ bisherVerbraucht: VERBRAUCH_UEBER_DER_DECKE }),
  ohneQuery: neuerFall(),
  vierSachfragen: neuerFall(),
  rufnummerInQuery: neuerFall(),
  gutfall: neuerFall(),
  kaputteKennung: neuerFall(),
  tokenOhnePflicht: neuerFall(),
  leereGespraechsId: neuerFall({ anruf: { elevenlabsConversationId: "" } }),
  verbindungBricht: neuerFall(),
  suchdienstMeldetFehler: neuerFall(),
  buchungScheitert: neuerFall(),
  falscherToken: neuerFall(),
});

const suchdienstTrifft = (res) => {
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify({ results: [{ title: FACT_TITLE, url: "https://x.invalid", highlights: [FACT_TEXT] }] }));
};

async function startExaFake() {
  const requests = [];
  let antworten = suchdienstTrifft;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}").query);
      antworten(res);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    suchenAbJetzt: () => {
      const bisher = requests.length;
      return () => requests.slice(bisher);
    },
    antwortetImFall: (t, antwort) => {
      antworten = antwort;
      t.after(() => {
        antworten = suchdienstTrifft;
      });
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

let exa;
let srv;

before(async () => {
  exa = await startExaFake();
  srv = await starteHermesAufTestdatenbank({
    env: { ...LOOKUP_ON_ENV, EXA_API_BASE: exa.url },
    seed: { ...seedState({ ...mandanten.saat, calls: anrufe }), usage: verbrauch },
  });
});

after(async () => {
  await srv?.stop();
  await exa?.close();
});

const nachschlagen = (body) =>
  abrufMitFrist(`${srv.localUrl}${LOOKUP_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify(body),
  });

const anrufVon = async ({ callId }) => (await srv.leseSpeicher()).calls.find((call) => call.id === callId);
const protokollVon = async (fall) => (await anrufVon(fall)).lookupLog ?? [];
const kostenVon = async ({ mandant }) => {
  const { usage } = await srv.leseSpeicher();
  return usage?.[mandant]?.costCents ?? 0;
};

const schrankenZeilen = () => srv.stdout.match(/\[voice-signature\][^\n]*provider=unknown/g)?.length ?? 0;

async function logBarrier(t) {
  const bisher = schrankenZeilen();
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => schrankenZeilen() > bisher);
}

test("EL-LOOKUP L4: auch bei gerissener Kostendecke antwortet die Recherche nie 402, der Suchdienst wird gerufen", async () => {
  const fall = FALL.kostendecke;
  const suchen = exa.suchenAbJetzt();
  assert.equal(await kostenVon(fall), VERBRAUCH_UEBER_DER_DECKE_CENTS, "Vorbedingung: der Verbrauch des Kunden steht in der Datenbank");
  const res = await nachschlagen({ conversation_id: fall.conversationId, query: QUERY });
  assert.notEqual(res.status, HTTP_PAYMENT_REQUIRED, "ein ElevenLabs-Werkzeug antwortet nie 402 wegen der Kostendecke, die Minuten-Wache beendet den Anruf");
  assert.equal(res.status, HTTP_OK);
  assert.equal(suchen().length, 1, "die Recherche laeuft trotz gerissener Kostendecke");
});

test("EL-LOOKUP L5: Nutzlast ohne brauchbare query -> 400 keine_anfrage", async (ctx) => {
  const { conversationId } = FALL.ohneQuery;
  const suchen = exa.suchenAbJetzt();
  for (const [name, body] of [
    ["query fehlt", { conversation_id: conversationId }],
    ["query leer", { conversation_id: conversationId, query: "   " }],
    ["query kein String", { conversation_id: conversationId, query: 42 }],
  ]) {
    await ctx.test(`${name} -> 400`, async () => {
      const res = await nachschlagen(body);
      assert.equal(res.status, HTTP_BAD_REQUEST);
      assert.deepEqual(await res.json(), { error: "keine_anfrage" });
    });
  }
  assert.deepEqual(suchen(), []);
});

test("EL-LOOKUP L6b (#8549): vier Sachfragen in einem Anruf werden alle beantwortet, gesucht, gebucht und protokolliert", { timeout: ZEITGRENZE_MS }, async () => {
  const fall = FALL.vierSachfragen;
  const suchen = exa.suchenAbJetzt();
  const status = [];
  for (const query of VIER_SACHFRAGEN) {
    const res = await nachschlagen({ conversation_id: fall.conversationId, query });
    assert.equal(res.status, HTTP_OK, query);
    status.push((await res.json()).status);
  }
  assert.deepEqual(status, ["ok", "ok", "ok", "ok"], "keine Suche wird wegen einer Hoechstzahl abgelehnt");
  assert.deepEqual(suchen(), VIER_SACHFRAGEN, "beim Suchdienst kommen genau die vier Anfragen an");
  assert.equal(await kostenVon(fall), VIER_SACHFRAGEN.length, "4 Cent, je Suche einer");
  assert.equal((await protokollVon(fall)).length, VIER_SACHFRAGEN.length);
});

test("EL-LOOKUP L7: Egress-Filter verwirft eine Query mit der Rufnummer des Angerufenen - declined, ohne Gebuehr, ohne Eintrag", async () => {
  const fall = FALL.rufnummerInQuery;
  const suchen = exa.suchenAbJetzt();
  const { to } = await anrufVon(fall);
  const res = await nachschlagen({ conversation_id: fall.conversationId, query: `call back number ${to}` });
  assert.equal(res.status, HTTP_OK);
  assert.equal((await res.json()).status, "declined");
  assert.deepEqual(suchen(), [], "die Query hat den Server NIE verlassen");
  assert.equal((await protokollVon(fall)).length, 0);
  assert.equal(await kostenVon(fall), 0, "keine Gebuehr fuer eine verworfene Suche");
});

test("EL-LOOKUP L8 (Gutfall): Fakten als Antwort, Protokoll B5 am Datensatz, Gebuehr B6 gebucht", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  const fall = FALL.gutfall;
  const suchen = exa.suchenAbJetzt();
  const res = await nachschlagen({ conversation_id: fall.conversationId, query: QUERY });
  assert.equal(res.status, HTTP_OK);
  const antwort = await res.json();
  assert.equal(antwort.status, "ok");
  assert.ok(antwort.answer.includes(FACT_TEXT), `Antwort traegt den Fakt: ${antwort.answer}`);
  assert.ok(!antwort.answer.includes("https://"), "keine Quell-URL in der Sprech-Antwort");

  await ctx.test("die Query erreichte den Suchdienst genau einmal, in Exa-Form", () => {
    assert.deepEqual(suchen(), [QUERY]);
  });

  await ctx.test("Protokoll (B5): lookupLog traegt Query, Ausgang und Dauer", async () => {
    const log = await protokollVon(fall);
    assert.equal(log.length, 1);
    assert.equal(log[0].query, QUERY);
    assert.equal(log[0].ok, true);
    assert.equal(log[0].factCount, 1);
    assert.equal(typeof log[0].dauerMs, "number");
  });

  await ctx.test("Gebuehr (B6): EXAKT 1 Cent auf der Tenant-Achse gebucht", async () => {
    assert.equal(await kostenVon(fall), 1, "genau die Suchgebuehr (LOOKUP_SEARCH_FEE_CENTS=1)");
  });

  await ctx.test("Injektions-Riegel (Review-Befund B1): die Fakten stehen HINTER dem Daten-Rahmen, nie nackt", () => {
    const vorDenFakten = antwort.answer.slice(0, antwort.answer.indexOf(FACT_TITLE));
    assert.match(vorDenFakten, /\p{L}/u, `fremder Web-Text darf die Antwort nicht eroeffnen, davor steht der Rahmen: ${antwort.answer}`);
  });

  await ctx.test("die Konsole traegt die Query NICHT (Regel 4 - das Protokoll liegt im Store, nicht im Log)", { timeout: ZEITGRENZE_MS }, async (t) => {
    await logBarrier(t);
    assert.ok(!srv.stdout.includes(QUERY), `Query im Log:\n${srv.stdout}`);
  });
});

test("EL-LOOKUP 3479-5a: ist conversation_id kein Text, trifft die Suche keinen Anruf -> 404 kein_laufender_anruf, Suchdienst nie gerufen", async () => {
  const suchen = exa.suchenAbJetzt();
  const res = await nachschlagen({ conversation_id: [FALL.kaputteKennung.conversationId], query: QUERY });
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  assert.deepEqual(suchen(), []);
});

test("EL-LOOKUP 3479-5c: ohne Pflicht zum Kundennachweis gilt ein tenant_token, das kein Text ist, als fehlend, und die Suche wird beantwortet", async () => {
  const res = await nachschlagen({ conversation_id: FALL.tokenOhnePflicht.conversationId, query: QUERY, tenant_token: 42 });
  assert.equal(res.status, HTTP_OK);
});

test("EL-LOOKUP SEC-P4-6: ein vorgelegter falscher tenant_token wird auch ohne Pflicht mit 404 abgelehnt, Suchdienst nie gerufen", async () => {
  const suchen = exa.suchenAbJetzt();
  const res = await nachschlagen({ conversation_id: FALL.falscherToken.conversationId, query: QUERY, tenant_token: "voellig-anderer-wert" });
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  assert.deepEqual(suchen(), []);
});

test("EL-LOOKUP 3479-5d: laufender Anruf mit leerer Gespraechs-ID wird ohne conversation_id nie getroffen -> 404, Suchdienst nie gerufen", async () => {
  const suchen = exa.suchenAbJetzt();
  const gesaet = await anrufVon(FALL.leereGespraechsId);
  assert.deepEqual(
    { status: gesaet.status, elevenlabsConversationId: gesaet.elevenlabsConversationId },
    { status: "active", elevenlabsConversationId: "" },
    "der laufende Anruf steht mit leerer Gespraechs-ID in der Datenbank",
  );
  for (const body of [{ query: QUERY }, { conversation_id: "", query: QUERY }]) {
    const res = await nachschlagen(body);
    assert.equal(res.status, HTTP_NOT_FOUND, JSON.stringify(body));
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  }
  assert.deepEqual(suchen(), []);
});

for (const { name, fall, antwort: ausfall } of [
  { name: "die Verbindung zum Suchdienst bricht ab", fall: FALL.verbindungBricht, antwort: (res) => res.destroy() },
  { name: "der Suchdienst meldet 503", fall: FALL.suchdienstMeldetFehler, antwort: (res) => res.writeHead(HTTP_UNAVAILABLE).end() },
])
  test(`EL-LOOKUP Ausfall: ${name} -> der Agent bekommt 200 ohne Fakten und einen Text zum Weiterreden, die Suche steht als gescheitert im Protokoll`, async (t) => {
    exa.antwortetImFall(t, ausfall);
    const suchen = exa.suchenAbJetzt();
    const res = await nachschlagen({ conversation_id: fall.conversationId, query: QUERY });
    assert.equal(res.status, HTTP_OK, "ein Ausfall des Suchdienstes ist fuer den Agenten kein Fehler");
    const antwort = await res.json();
    assert.equal(antwort.status, "no_results");
    assert.match(antwort.answer, /\p{L}/u, "Weiterred-Text statt Stille");
    assert.deepEqual(suchen(), [QUERY], "gesucht wird genau einmal, ohne zweiten Versuch im Gespraech");
    const [eintrag, ...weitere] = await protokollVon(fall);
    assert.deepEqual({ ok: eintrag.ok, factCount: eintrag.factCount, weitere }, { ok: false, factCount: 0, weitere: [] });
    assert.equal(await kostenVon(fall), 1, "eine ausgeloeste Suche ist bezahlt, auch wenn keine Antwort kommt");
  });

test("EL-LOOKUP 8827-1: scheitert die Gebuehrenbuchung im Gespraech, antwortet der Look-up trotzdem mit den Fakten, und die Suchanfrage steht nicht im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fall = FALL.buchungScheitert;
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "usage", bei: "INSERT" });
  const res = await nachschlagen({ conversation_id: fall.conversationId, query: QUERY });
  await stoerung.beheben();

  assert.equal(res.status, HTTP_OK, "der Angerufene bekommt seine Antwort, auch wenn die Buchung scheitert");
  const antwort = await res.json();
  assert.equal(antwort.status, "ok");
  assert.ok(antwort.answer.includes(FACT_TEXT), `Antwort traegt den Fakt: ${antwort.answer}`);
  assert.equal(await kostenVon(fall), 0, "die gescheiterte Gebuehr steht nicht in der Datenbank");

  await logBarrier(t);
  assert.ok(!srv.stdout.includes(QUERY), `kein Gespraechsinhalt im Protokoll:\n${srv.stdout}`);
});
