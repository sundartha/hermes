import { test } from "node:test";
import assert from "node:assert/strict";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { eroeffnungsFelder } from "../../src/elevenlabs/registry.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_6166_init";
const BINDUNG = "2".padStart(32, "0");
const PROTOKOLL_ZEICHEN = 40;
const VORNAME = "Jonas";
const NACHNAME = "Beispiel";
const INHABER = `${VORNAME} ${NACHNAME}`;

test("Eingehende Gesprächseröffnung: der Anrufer hört den Namen des Inhabers, im Protokoll steht weder Vor- noch Nachname", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = spawnSeedWartenderElCall({ callId: "call_6166_ein", bindungsToken: BINDUNG, answeredVorS: 1 });
  seed.calls[0].language = "en";
  const srv = await starteHermesAufTestdatenbank({ env: elInboundInitSpawnEnv(AGENT_ID), seed });
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify(initBindungsKoerper({ bindung: BINDUNG, agentId: AGENT_ID, conversationId: "conv_6166" })),
    });
    assert.equal(antwort.status, HTTP_OK);
    const { first_message: eroeffnung } = (await antwort.json()).conversation_config_override.agent;
    assert.ok(eroeffnung.includes(INHABER), eroeffnung);
    assert.ok(eroeffnung.slice(0, PROTOKOLL_ZEICHEN).includes(INHABER), `Vorbedingung: der Name liegt im protokollierten Anfang: ${eroeffnung}`);
    await srv.warteBis(t, () => srv.stdout.includes("[el-init] antwort"));
    const mitNamen = srv.stdout.split("\n").filter((zeile) => zeile.includes(VORNAME) || zeile.includes(NACHNAME));
    assert.deepEqual(mitNamen, [], "der Name des Inhabers steht im Protokoll");
  } finally {
    await srv.stop();
  }
});

const mitAgent = (agent) => ({ conversation_config_override: { agent } });
const ERSTE_40 = "a".repeat(PROTOKOLL_ZEICHEN);

const PROTOKOLLIERTE_EROEFFNUNG = [
  { fall: "ganzer Name", namen: [INHABER, VORNAME], text: `Assistent von ${INHABER}.`, erwartet: "Assistent von ***." },
  { fall: "nur der Nachname", namen: [INHABER, VORNAME], text: `Hallo ${NACHNAME}`, erwartet: "Hallo ***" },
  { fall: "nur der Vorname", namen: [INHABER, ""], text: `Hallo ${VORNAME}`, erwartet: "Hallo ***" },
  { fall: "der längere Name zuerst", namen: ["Anna", "Anna Maria"], text: "Anna Maria", erwartet: "***" },
  { fall: "Name über die Kürzung hinweg", namen: [INHABER, VORNAME], text: `${"a".repeat(37)}${VORNAME}`, erwartet: `${"a".repeat(37)}***` },
  { fall: "kein Name hinterlegt", namen: ["", ""], text: "Hallo Beispiel", erwartet: "Hallo Beispiel" },
  { fall: "Name ist kein Text", namen: [5, null], text: "Taste 5 oder null", erwartet: "Taste 5 oder null" },
  { fall: "genau 40 Zeichen", namen: [], text: ERSTE_40, erwartet: ERSTE_40 },
  { fall: "länger als 40 Zeichen", namen: [], text: `${ERSTE_40}b`, erwartet: ERSTE_40 },
  { fall: "leere Eröffnung", namen: [], text: "", erwartet: "" },
];

for (const { fall, namen, text, erwartet } of PROTOKOLLIERTE_EROEFFNUNG) {
  test(`Eröffnung im Protokoll, ${fall}: ohne Namen und höchstens 40 Zeichen`, () => {
    const felder = eroeffnungsFelder(mitAgent({ language: "pt", first_message: text }), namen);
    assert.ok(felder.includes(JSON.stringify(erwartet)), `erwartet ${JSON.stringify(erwartet)}, erhalten ${felder}`);
    assert.match(felder, /\bpt\b/, "die Sprache der Eröffnung fehlt");
  });
}

test("Eröffnung im Protokoll: fehlt Sprache oder Text oder ist kein Text, steht nichts da", () => {
  const unvollstaendig = [
    mitAgent({ language: "de" }),
    mitAgent({ first_message: "Hallo" }),
    mitAgent({ language: 5, first_message: "Hallo" }),
    mitAgent({ language: "de", first_message: 5 }),
    {},
  ];
  for (const antwort of unvollstaendig) assert.equal(eroeffnungsFelder(antwort, []), "", JSON.stringify(antwort));
});
