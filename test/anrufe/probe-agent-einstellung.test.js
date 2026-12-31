import assert from "node:assert/strict";
import { env } from "node:process";
import { after, before, test } from "node:test";

import { seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  agentAntwort,
  agentDateiKonfiguration,
  starteProbeAgent,
  vorlagenKonfiguration,
} from "../helpers/probe-agent-attrappe.mjs";
import {
  AUSTAUSCH_DATEI_VARIABLE,
  TTS_AUSTAUSCH_VARIABLE,
} from "../gemeinsam/vorlage-tts-austausch.mjs";
import {
  EL_OUTBOUND_AGENT_ID_BEISPIEL as AGENT_ID,
  EL_OUTBOUND_SCHLUESSEL_BEISPIEL as ANBIETER_SCHLUESSEL,
  PROBE_ZUGANG_SCHLUESSEL as TOKEN,
  PROBE_ZUGANG_SCHLUESSEL_ABWEICHEND as ABWEICHEND,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
env[AUSTAUSCH_DATEI_VARIABLE] = "staging.json";
env[TTS_AUSTAUSCH_VARIABLE] = JSON.stringify({ model_id: "nur_staging_modell" });

const { config } = await import("../../src/config.ts");
const { elevenlabsConvai } = await import("../../src/elevenlabs/registry.ts");
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
const { probeAgentMaengel } = elevenlabsConvai();

const PFAD = "/intern/probe/mcp";
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_UNAUTH = 401;
const HTTP_FEHLER = 500;
const FRIST_JE_ABRUF_MS = 3500;
const EINE_STUNDE_MS = 3_600_000;
const ZIEL = "+12722205602";
const GUT = Object.freeze({ status: "active", ownerName: "Probe GmbH", firstName: "Anna" });
const SOLL = Object.freeze({ auftraggeber: "Probe GmbH", vorname: "Anna" });
const NICHT_LESBAR = ["agent_nicht_lesbar"];
const ELEVENLABS_HOECHSTDAUER_S = 7200;
const ABWEICHUNGEN = Object.freeze([
  ["agent.language", "de"],
  ["agent.first_message", "Ist-Eroeffnung-vom-Dashboard"],
  ["turn.initial_wait_time", null],
  ["turn.turn_timeout", 7],
  ["turn.turn_eagerness", "normal"],
  ["turn.silence_end_call_timeout", -1],
  ["conversation.max_duration_seconds", 1800],
  ["tts.model_id", "ist_modell_vom_dashboard"],
  ["tts.voice_id", "ist_stimme_vom_dashboard"],
]);
const BETREIBER_NUMMER = Object.freeze({
  id: "num_probe_agent",
  e164: ZIEL,
  tenantId: "owner",
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: "phnum_probe_agent",
});

function abweichend(paare, ausgang = vorlagenKonfiguration()) {
  const konfiguration = structuredClone(ausgang);
  for (const [feld, wert] of paare) {
    const [abschnitt, name] = feld.split(".");
    konfiguration[abschnitt][name] = wert;
  }
  return konfiguration;
}

async function starteDienst(antworten) {
  const agent = await starteProbeAgent(antworten);
  try {
    const srv = await starteHermesAufTestdatenbank({
      env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: agent.url },
      seed: seedState({ tenants: [{ id: "owner", ...GUT }], numbers: [BETREIBER_NUMMER] }),
      ownerNumber: null,
    });
    const stop = async () => {
      await srv.stop();
      await agent.close();
    };
    return { srv, agent, stop };
  } catch (fehler) {
    await agent.close();
    throw fehler;
  }
}

function anfragenAn(srv, adresse) {
  const senden = (params = SOLL, token = TOKEN) =>
    abrufMitFrist(`${srv.localUrl}${PFAD}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "x-forwarded-for": adresse,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "probe/voraussetzungen", params }),
    });
  const maengel = async () => {
    const antwort = await senden();
    assert.equal(antwort.status, HTTP_OK);
    return (await antwort.json()).result.maengel;
  };
  return { senden, maengel };
}

let dienst;
let fall;
let fallNummer = 0;

function antwortDesFalls() {
  fall.abrufe.push(dienst.agent.abrufe.at(-1));
  return fall.antworten(fall.abrufe.length);
}

before(async () => {
  dienst = await starteDienst(antwortDesFalls);
});
after(() => dienst?.stop());

const benenneBetreiber = ({ ownerName = null, firstName = null }) =>
  dienst.srv.sql("UPDATE tenant SET owner_name = $1, first_name = $2 WHERE id = 'owner'", [ownerName, firstName]);

const eigeneAdresseGegenDasAbrufLimit = (nummer) => `203.0.113.${nummer}`;

async function mitDienst({ antworten = () => agentAntwort(), owner = GUT }, lauf) {
  fallNummer += 1;
  fall = { antworten, abrufe: [] };
  await benenneBetreiber(owner);
  try {
    await lauf({ srv: dienst.srv, ...anfragenAn(dienst.srv, eigeneAdresseGegenDasAbrufLimit(fallNummer)), abrufe: fall.abrufe });
  } finally {
    await benenneBetreiber(GUT);
  }
}

test("Agent-Einstellung: entspricht der Agent der Vorlage, ist die Liste leer, nach einem Abruf mit dem Schlüssel des Dienstes", async () => {
  assert.equal(vorlagenKonfiguration().conversation.max_duration_seconds, ELEVENLABS_HOECHSTDAUER_S, "die Vorlage fuehrt die Hoechstdauer 7200 s");
  await mitDienst({}, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), []);
    assert.deepEqual(abrufe, [{ methode: "GET", pfad: `/v1/convai/agents/${AGENT_ID}`, schluessel: ANBIETER_SCHLUESSEL }]);
  });
});

test("Agent-Einstellung: ohne gültigen Probe-Wert oder außerhalb des Schemas wird der Agent nicht abgerufen", async () => {
  await mitDienst({}, async ({ senden, abrufe }) => {
    assert.equal((await senden(SOLL, ABWEICHEND)).status, HTTP_UNAUTH);
    assert.equal((await senden({ auftraggeber: SOLL.auftraggeber })).status, HTTP_UNGUELTIG);
    assert.deepEqual(abrufe, []);
  });
});

test("Agent-Einstellung: Mängel von Mandant und Agent stehen zusammen in einer Antwort", async () => {
  const konfiguration = abweichend([ABWEICHUNGEN[0], ABWEICHUNGEN.at(-1)]);
  await mitDienst({ antworten: () => agentAntwort(konfiguration), owner: {} }, async ({ maengel }) => {
    assert.deepEqual(await maengel(), [
      "auftraggeber_fehlt",
      "vorname_weicht_ab",
      "agent_weicht_ab:agent.language",
      "agent_weicht_ab:tts.voice_id",
    ]);
  });
});

test("Agent-Einstellung: Antwort und Ausgabe des Dienstes nennen nur Feldnamen, nie Werte", async () => {
  const antworten = () => agentAntwort(abweichend(ABWEICHUNGEN.filter(([, wert]) => typeof wert === "string")));
  await mitDienst({ antworten }, async ({ srv, senden }) => {
    const text = await (await senden()).text();
    assert.match(text, /agent_weicht_ab:tts\.voice_id/);
    const { tts, agent } = vorlagenKonfiguration();
    for (const wert of ["Ist-Eroeffnung", "ist_modell", "ist_stimme", tts.voice_id, tts.model_id, agent.first_message]) {
      assert.equal(text.includes(wert), false, wert);
      assert.equal(srv.stdout.includes(wert), false, wert);
    }
  });
});

async function pruefeAgent(t, antworten, agentId = PRODUKTION_ID) {
  const agent = await starteProbeAgent(antworten);
  t.after(() => agent.close());
  const ausgehend = config.voice.elevenLabsOutbound;
  const vorher = ausgehend.agentId;
  t.after(() => Object.assign(ausgehend, { agentId: vorher }));
  Object.assign(ausgehend, { agentId });
  const maengel = await probeAgentMaengel({ apiBase: agent.url, apiKey: ANBIETER_SCHLUESSEL, agentId });
  return { maengel, abrufe: agent.abrufe.length };
}

const produktionsKonfiguration = () => agentDateiKonfiguration("produktion.json");
const produktionMit = (paare) => abweichend(paare, produktionsKonfiguration());

function ohneGespraechUndStimme() {
  const konfiguration = { ...produktionsKonfiguration(), conversation: null };
  delete konfiguration.tts.voice_id;
  return konfiguration;
}

for (const { fall, konfiguration, maengel } of [
  ...ABWEICHUNGEN.map(([feld, wert]) => ({ fall: `Weicht nur ${feld} ab, steht genau dieses Feld in der Liste`, konfiguration: produktionMit([[feld, wert]]), maengel: [`agent_weicht_ab:${feld}`] })),
  {
    fall: "Weichen alle neun Felder ab, stehen sie in fester Reihenfolge in der Liste",
    konfiguration: produktionMit([...ABWEICHUNGEN].reverse()),
    maengel: [
      "agent_weicht_ab:agent.language",
      "agent_weicht_ab:agent.first_message",
      "agent_weicht_ab:turn.initial_wait_time",
      "agent_weicht_ab:turn.turn_timeout",
      "agent_weicht_ab:turn.turn_eagerness",
      "agent_weicht_ab:turn.silence_end_call_timeout",
      "agent_weicht_ab:conversation.max_duration_seconds",
      "agent_weicht_ab:tts.model_id",
      "agent_weicht_ab:tts.voice_id",
    ],
  },
  {
    fall: "Eine Zahl als Text ist eine Abweichung",
    konfiguration: produktionMit([["turn.turn_timeout", String(produktionsKonfiguration().turn.turn_timeout)]]),
    maengel: ["agent_weicht_ab:turn.turn_timeout"],
  },
  {
    fall: "Ein fehlendes Feld und ein fehlender Abschnitt sind Abweichungen",
    konfiguration: ohneGespraechUndStimme(),
    maengel: ["agent_weicht_ab:conversation.max_duration_seconds", "agent_weicht_ab:tts.voice_id"],
  },
  {
    fall: "Andere Felder dürfen abweichen",
    konfiguration: { ...produktionMit([["tts.stability", 0.1], ["turn.mode", "silence"], ["agent.prompt", { prompt: "anderer Auftrag" }]]), language_presets: {} },
    maengel: [],
  },
])
  test(`Agent-Einstellung: ${fall}`, async (t) => {
    assert.deepEqual((await pruefeAgent(t, () => agentAntwort(konfiguration))).maengel, maengel);
  });

for (const { agent, agentId, maengel } of [
  { agent: "Produktions-Agent wird gegen produktion.json", agentId: PRODUKTION_ID, maengel: [] },
  { agent: "Staging-Agent wird gegen staging.json", agentId: STAGING_ID, maengel: ["agent_weicht_ab:tts.model_id"] },
])
  test(`Agent-Einstellung: der ${agent} geprüft, wenn nur staging.json ein anderes Modell trägt`, async (t) => {
    assert.deepEqual((await pruefeAgent(t, () => agentAntwort(produktionsKonfiguration()), agentId)).maengel, maengel);
  });

for (const koerper of [{}, null, { conversation_config: null }, { conversation_config: "leer" }, { conversation_config: [] }, "kein json"])
  test(`Agent-Einstellung: die Antwort ${JSON.stringify(koerper)} ist nicht lesbar und keine Abweichung`, async (t) => {
    assert.deepEqual((await pruefeAgent(t, () => ({ status: HTTP_OK, koerper }))).maengel, NICHT_LESBAR);
  });

const GESTOERT = { ...agentAntwort(produktionsKonfiguration()), status: HTTP_FEHLER };

test("Agent-Einstellung: scheitert nur der erste Abruf, zählt der zweite", async (t) => {
  const antworten = (nummer) => (nummer === 1 ? GESTOERT : agentAntwort(produktionsKonfiguration()));
  assert.deepEqual(await pruefeAgent(t, antworten), { maengel: [], abrufe: 2 });
});

test("Agent-Einstellung: scheitern beide Abrufe, ist der Agent nicht lesbar, und es folgt kein dritter", async (t) => {
  assert.deepEqual(await pruefeAgent(t, () => GESTOERT), { maengel: NICHT_LESBAR, abrufe: 2 });
});

test("Agent-Einstellung: antwortet der Anbieter nicht, bricht Hermes jeden der beiden Abrufe nach 3,5 Sekunden ab und meldet den Agenten als nicht lesbar", { timeout: 10_000 }, async (t) => {
  let vergeht = FRIST_JE_ABRUF_MS;
  const zeitVergeht = () => steuereTestUhr({ art: "vorstellen", ms: vergeht });
  t.after(() => {
    vergeht = EINE_STUNDE_MS;
    zeitVergeht();
  });
  steuereTestUhr({ art: "anhalten" });
  const nieAntworten = () => {
    setImmediate(zeitVergeht);
    return null;
  };
  assert.deepEqual(await pruefeAgent(t, nieAntworten), { maengel: NICHT_LESBAR, abrufe: 2 });
});
