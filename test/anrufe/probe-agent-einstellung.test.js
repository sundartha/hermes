import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { vorabBauen } from "../../scripts/anruf-probe/vorab.mjs";
import { ROOT, mcpPost, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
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
import { starteAttrappe } from "./attrappen-server.js";

const PFAD = "/intern/probe/mcp";
const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_UNGUELTIG = 400;
const HTTP_UNAUTH = 401;
const HTTP_FEHLER = 500;
const ZIEL = "+12722205602";
const GUT = Object.freeze({ status: "active", ownerName: "Probe GmbH", firstName: "Anna" });
const SOLL = Object.freeze({ auftraggeber: "Probe GmbH", vorname: "Anna" });
const NICHT_LESBAR = ["agent_nicht_lesbar"];
const ELEVENLABS_HOECHSTDAUER_S = 7200;
const LAUF_FRIST_MS = 60_000;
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

async function mitDienst({ antworten, owner = GUT, env = {} }, lauf) {
  const agent = await starteProbeAgent(antworten);
  const srv = await starteHermesAufPglite({
    env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: agent.url, ...env },
    seed: seedState({ tenants: [{ id: "owner", ...owner }], numbers: [BETREIBER_NUMMER] }),
    ownerNumber: null,
  });
  const senden = (params = SOLL, token = TOKEN) =>
    mcpPost(`${srv.localUrl}${PFAD}`, token, { jsonrpc: "2.0", id: 3, method: "probe/voraussetzungen", params });
  const maengel = async () => {
    const antwort = await senden();
    assert.equal(antwort.status, HTTP_OK);
    return (await antwort.json()).result.maengel;
  };
  try {
    await lauf({ srv, senden, maengel, abrufe: agent.abrufe });
  } finally {
    await srv.stop();
    await agent.close();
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
  await mitDienst({ antworten: produktionsAgent, env: mitAndererStagingStimme(PRODUKTION_ID) }, async ({ maengel, abrufe }) => {
    assert.deepEqual(await maengel(), []);
    assert.equal(abrufe[0].pfad, `/v1/convai/agents/${PRODUKTION_ID}`);
  });
});

test("Agent-Einstellung: der Staging-Agent wird gegen staging.json geprüft, nicht gegen produktion.json", async () => {
  await mitDienst({ antworten: produktionsAgent, env: mitAndererStagingStimme(STAGING_ID) }, async ({ maengel }) => {
    assert.deepEqual(await maengel(), ["agent_weicht_ab:turn.silence_end_call_timeout", "agent_weicht_ab:tts.model_id"]);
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

test("Agent-Einstellung: die Vorab-Abfrage der Probe übernimmt jeden Agent-Mangel mit seinem Namen", async () => {
  await mitDienst({ antworten: () => agentAntwort(abweichend(ABWEICHUNGEN)) }, async ({ senden }) => {
    const vorab = vorabBauen({ ...SOLL, senden: ({ params }) => senden(params) });
    assert.deepEqual(await vorab(), ALLE_NAMEN);
  });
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
  await mitDienst({ antworten: () => agentAntwort(konfiguration), owner: { status: "active" } }, async ({ maengel }) => {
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

async function starteAlarmweg(status, antwort) {
  const empfangen = [];
  const attrappe = await starteAttrappe((anfrage, strom) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => {
      const gesendet = anfrage.method === "POST";
      if (gesendet) empfangen.push(JSON.parse(Buffer.concat(teile).toString()));
      strom.writeHead(gesendet ? status : HTTP_OK, { "content-type": "application/json" });
      strom.end(JSON.stringify(gesendet ? antwort : []));
    });
  });
  return { ...attrappe, empfangen };
}

function probeProzess(env) {
  return new Promise((fertig) => {
    execFile("node", ["scripts/anruf-probe/probe.mjs"], { env, timeout: LAUF_FRIST_MS }, (fehler, stdout, stderr) =>
      fertig({ code: fehler?.code ?? 0, ausgabe: stdout + stderr }),
    );
  });
}

async function probeAmDienst(antworten) {
  const slack = await starteAlarmweg(HTTP_ANGELEGT, {});
  const github = await starteAlarmweg(HTTP_ANGELEGT, { number: 7 });
  let lauf;
  try {
    await mitDienst({ antworten }, async ({ srv, abrufe }) => {
      const ergebnis = await probeProzess({
        PATH: process.env.PATH,
        SLACK_ALERT_URL: `${slack.url}/s`,
        GITHUB_API_URL: github.url,
        GITHUB_TOKEN: "t",
        GITHUB_REPOSITORY: "sundartha/hermes",
        GITHUB_RUN_ID: "88",
        GITHUB_SHA: "e".repeat(40),
        STAGING_URL: "https://hermes-staging-erpv.onrender.com",
        STAGING_PROBE_ZIEL: ZIEL,
        STAGING_PROBE_TOKEN: TOKEN,
        STAGING_PROBE_AUFTRAGGEBER: SOLL.auftraggeber,
        STAGING_PROBE_VORNAME: SOLL.vorname,
        PROBE_ANRUFER_MODUL: fileURLToPath(new URL("../helpers/anruf-probe-anrufer-vorab.mjs", import.meta.url)),
        PROBE_LOKALE_BASIS: srv.localUrl,
      });
      lauf = { ...ergebnis, anrufe: (await srv.leseSpeicher()).calls.length, abrufe: abrufe.length };
    });
    return { ...lauf, slack: slack.empfangen, github: github.empfangen };
  } finally {
    await slack.close();
    await github.close();
  }
}

function erwarteRotOhneAnruf(lauf, namen) {
  assert.equal(lauf.code, 1, lauf.ausgabe);
  assert.deepEqual(lauf.ausgabe.split("\n").filter((zeile) => zeile.startsWith("Probe ")), [`Probe rot: ${namen}`]);
  assert.equal(lauf.anrufe, 0);
  assert.equal(lauf.slack.length, 1);
  assert.equal(lauf.github.length, 1);
  const [{ text }] = lauf.slack;
  const [{ body }] = lauf.github;
  assert.ok(text.includes(`Grund: ${namen}\nEs fand kein Anruf statt.\n`), text);
  assert.ok(body.includes(`ist nicht gelaufen: ${namen} (Commit `), body);
}

test("Probe: weicht der Staging-Agent ab, ist sie rot, nennt jedes Feld, ruft nicht an und meldet einmal", async () => {
  const lauf = await probeAmDienst(() => agentAntwort(abweichend(ABWEICHUNGEN)));
  erwarteRotOhneAnruf(lauf, ALLE_NAMEN.join(","));
  assert.equal(JSON.stringify([lauf.slack, lauf.github, lauf.ausgabe]).includes("ist_stimme"), false);
});

test("Probe: antwortet der Anbieter auch beim zweiten Versuch nicht, heißt es innerhalb der Abfrage-Frist agent_nicht_lesbar", async () => {
  const lauf = await probeAmDienst(() => null);
  erwarteRotOhneAnruf(lauf, "agent_nicht_lesbar");
  assert.equal(lauf.abrufe, 2);
});
