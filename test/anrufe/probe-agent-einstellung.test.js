import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";

import { ROOT, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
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

const PFAD = "/intern/probe/mcp";
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_UNAUTH = 401;
const HTTP_FEHLER = 500;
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
const ALLE_NAMEN = ABWEICHUNGEN.map(([feld]) => `agent_weicht_ab:${feld}`);
const BETREIBER_NUMMER = Object.freeze({
  id: "num_probe_agent",
  e164: ZIEL,
  tenantId: "owner",
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: "phnum_probe_agent",
});

function abweichend(paare) {
  const konfiguration = vorlagenKonfiguration();
  for (const [feld, wert] of paare) {
    const [abschnitt, name] = feld.split(".");
    konfiguration[abschnitt][name] = wert;
  }
  return konfiguration;
}

async function starteDienst({ antworten, env = {} }) {
  const agent = await starteProbeAgent(antworten);
  try {
    const srv = await starteHermesAufTestdatenbank({
      env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: agent.url, ...env },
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
  dienst = await starteDienst({ antworten: antwortDesFalls });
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

async function mitEigenemDienst({ antworten, env }, lauf) {
  const { srv, agent, stop } = await starteDienst({ antworten, env });
  try {
    await lauf({ ...anfragenAn(srv, eigeneAdresseGegenDasAbrufLimit(1)), abrufe: agent.abrufe });
  } finally {
    await stop();
  }
}

async function erwarteMaengel(konfiguration, erwartet) {
  await mitDienst({ antworten: () => agentAntwort(konfiguration) }, async ({ maengel }) => {
    assert.deepEqual(await maengel(), erwartet);
  });
}

test("Agent-Einstellung: entspricht der Agent der Vorlage, ist die Liste leer, nach einem Abruf mit dem Schlüssel des Dienstes", async () => {
  assert.equal(vorlagenKonfiguration().conversation.max_duration_seconds, ELEVENLABS_HOECHSTDAUER_S, "die Vorlage fuehrt die Hoechstdauer 7200 s");
  await mitDienst({}, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), []);
    assert.deepEqual(abrufe, [{ methode: "GET", pfad: `/v1/convai/agents/${AGENT_ID}`, schluessel: ANBIETER_SCHLUESSEL }]);
  });
});

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const AUSTAUSCH_HOOK = pathToFileURL(join(ROOT, "test/gemeinsam/vorlage-tts-austausch.mjs")).href;
const NUR_STAGING_MODELL = "eleven_v3";
const mitAndererStagingStimme = (agentId) => ({
  NODE_OPTIONS: `--import ${AUSTAUSCH_HOOK}`,
  [AUSTAUSCH_DATEI_VARIABLE]: "staging.json",
  [TTS_AUSTAUSCH_VARIABLE]: JSON.stringify({ model_id: NUR_STAGING_MODELL }),
  ELEVENLABS_AGENT_ID: agentId,
});
const produktionsAgent = () => agentAntwort(agentDateiKonfiguration("produktion.json"));

test("Agent-Einstellung: der Produktions-Agent wird gegen produktion.json geprüft, auch wenn staging.json ein anderes Modell trägt", async () => {
  assert.notEqual(agentDateiKonfiguration("produktion.json").tts.model_id, NUR_STAGING_MODELL);
  await mitEigenemDienst({ antworten: produktionsAgent, env: mitAndererStagingStimme(PRODUKTION_ID) }, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), []);
    assert.equal(abrufe[0].pfad, `/v1/convai/agents/${PRODUKTION_ID}`);
  });
});

test("Agent-Einstellung: der Staging-Agent wird gegen staging.json geprüft, nicht gegen produktion.json", async () => {
  await mitEigenemDienst({ antworten: produktionsAgent, env: mitAndererStagingStimme(STAGING_ID) }, async ({ maengel }) => {
    assert.deepEqual(await maengel(), ["agent_weicht_ab:tts.model_id"]);
  });
});

test("Agent-Einstellung: ohne gültigen Probe-Wert oder außerhalb des Schemas wird der Agent nicht abgerufen", async () => {
  await mitDienst({}, async ({ senden, abrufe }) => {
    assert.equal((await senden(SOLL, ABWEICHEND)).status, HTTP_UNAUTH);
    assert.equal((await senden({ auftraggeber: SOLL.auftraggeber })).status, HTTP_UNGUELTIG);
    assert.deepEqual(abrufe, []);
  });
});

test("Agent-Einstellung: jedes der neun Felder heißt einzeln agent_weicht_ab mit seinem Namen", async () => {
  let konfiguration;
  await mitDienst({ antworten: () => agentAntwort(konfiguration) }, async ({ maengel }) => {
    for (const abweichung of ABWEICHUNGEN) {
      konfiguration = abweichend([abweichung]);
      assert.deepEqual(await maengel(), [`agent_weicht_ab:${abweichung[0]}`]);
    }
  });
});

test("Agent-Einstellung: alle neun Abweichungen stehen zusammen in fester Reihenfolge", async () => {
  await erwarteMaengel(abweichend([...ABWEICHUNGEN].reverse()), ALLE_NAMEN);
});

test("Agent-Einstellung: eine Zahl als Text ist eine Abweichung", async () => {
  await erwarteMaengel(abweichend([["turn.turn_timeout", String(vorlagenKonfiguration().turn.turn_timeout)]]), [
    "agent_weicht_ab:turn.turn_timeout",
  ]);
});

test("Agent-Einstellung: ein fehlendes Feld und ein fehlender Abschnitt sind Abweichungen", async () => {
  const konfiguration = { ...vorlagenKonfiguration(), conversation: null };
  delete konfiguration.tts.voice_id;
  await erwarteMaengel(konfiguration, ["agent_weicht_ab:conversation.max_duration_seconds", "agent_weicht_ab:tts.voice_id"]);
});

test("Agent-Einstellung: Felder außerhalb der Liste dürfen abweichen", async () => {
  const konfiguration = abweichend([
    ["tts.stability", 0.1],
    ["turn.mode", "silence"],
    ["agent.prompt", { prompt: "anderer Auftrag" }],
  ]);
  await erwarteMaengel({ ...konfiguration, language_presets: {} }, []);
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

test("Agent-Einstellung: scheitert nur der erste Abruf, zählt der zweite Versuch", async () => {
  const antworten = (nummer) => (nummer === 1 ? { status: HTTP_FEHLER, koerper: {} } : agentAntwort());
  await mitDienst({ antworten }, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), []);
    assert.equal(abrufe.length, 2);
  });
});

test("Agent-Einstellung: scheitern beide Abrufe, heißt der Mangel agent_nicht_lesbar, ohne dritten Versuch", async () => {
  const antworten = (nummer) => (nummer <= 2 ? { ...agentAntwort(), status: HTTP_FEHLER } : agentAntwort());
  await mitDienst({ antworten, owner: { ...GUT, ownerName: "Probe AG" } }, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), ["auftraggeber_weicht_ab", ...NICHT_LESBAR]);
    assert.equal(abrufe.length, 2);
  });
});

test("Agent-Einstellung: antwortet der Anbieter auf keinen der beiden Abrufe, bricht der Server sie ab und meldet agent_nicht_lesbar", async () => {
  await mitDienst({ antworten: () => null }, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), NICHT_LESBAR);
    assert.equal(abrufe.length, 2);
  });
});

const UNLESBAR = [
  {},
  null,
  { conversation_config: null },
  { conversation_config: "leer" },
  { conversation_config: [] },
  "kein json",
];

test("Agent-Einstellung: eine Antwort ohne Gesprächskonfiguration ist nicht lesbar und keine Abweichung", async () => {
  let koerper;
  await mitDienst({ antworten: () => ({ status: HTTP_OK, koerper }) }, async ({ maengel }) => {
    for (koerper of UNLESBAR) assert.deepEqual(await maengel(), NICHT_LESBAR, JSON.stringify(koerper));
  });
});
