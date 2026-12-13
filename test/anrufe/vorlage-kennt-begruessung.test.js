import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";

import { ART_WERT, VORLAGE_REL, wertAnPfad } from "../../scripts/lib/elevenlabs-besitz.mjs";
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, mcpPost, readRpcMessage, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const vorlage = JSON.parse(readFileSync(new URL(`../../${VORLAGE_REL}`, import.meta.url), "utf8"));
const agentKonfiguration = vorlage.agent.conversation_config.agent;
const prompt = agentKonfiguration.prompt.prompt;
const ZEITGRENZE_MS = 120_000;
const WARTEZEIT_PFAD = "agent.conversation_config.turn.initial_wait_time";

const ABSCHNITT_BEGRUESSUNG =
  'YOUR GREETING: Before you joined the line, the other party heard this greeting spoken for you: "{{eroeffnung_gesagt}}". Do not repeat or rephrase it. When they react or stay silent, decide from this greeting and your task what comes next: if your task is to tell them something, go straight into it; if the greeting asked them a question, respond to their answer and do not ask it again.';
const ALTE_SAETZE = ["Your opening message has already said", "Never say your task or reason for calling a second time", "8 seconds"];

const SATZ_HOECHSTENS_ZEICHEN = 200;
const NAME_HOECHSTENS_ZEICHEN = 80;
const LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE = 17.6;
const KARENZ_NACH_BEGRUESSUNG_SEKUNDEN = 3;

const LAENGSTER_SATZ = "s".repeat(SATZ_HOECHSTENS_ZEICHEN);
const LAENGSTER_NAME = "n".repeat(NAME_HOECHSTENS_ZEICHEN);
const LAENGSTER_VORNAME = "v".repeat(NAME_HOECHSTENS_ZEICHEN);

const RAHMEN = Object.freeze({
  eigen: Object.freeze({
    de: (satz) => `Hey, hier ist Hermes, dein KI-Assistent. ${satz}`,
    en: (satz) => `Hey, it's Hermes, your AI assistant. ${satz}`,
    fr: (satz) => `Salut, c'est Hermes, ton assistant IA. ${satz}`,
  }),
  dritt: Object.freeze({
    de: (satz, name, vorname) => `Hallo, hier ist Hermes. ${satz} – ich bin der KI-Assistent von ${name}, und ich fasse das Gespräch für ${vorname} zusammen.`,
    en: (satz, name, vorname) => `Hello, this is Hermes. ${satz} – I am the AI assistant of ${name}, and I will summarise this conversation for ${vorname}.`,
    fr: (satz, name, vorname) => `Bonjour, ici Hermes. ${satz} – je suis l'assistant IA de ${name}, et je résume cette conversation pour ${vorname}.`,
  }),
  offenlegung: Object.freeze({
    de: (satz, name) => `Guten Tag, hier spricht ein KI-Assistent im Auftrag von ${name}. Das Gespräch wird für meinen Auftraggeber zusammengefasst. ${satz}`,
    en: (satz, name) => `Hello, this is an AI assistant calling on behalf of ${name}. This conversation will be summarised for the person I represent. ${satz}`,
    fr: (satz, name) => `Bonjour, ceci est un assistant IA mandaté par ${name}. Cette conversation sera résumée pour mon mandant. ${satz}`,
  }),
});

const laengsteBegruessungZeichen = () =>
  Math.max(
    ...Object.values(RAHMEN).flatMap((jeSprache) =>
      Object.values(jeSprache).map((rahmen) => rahmen(LAENGSTER_SATZ, LAENGSTER_NAME, LAENGSTER_VORNAME).length),
    ),
  );

const erwarteteWartezeitSekunden = () =>
  Math.ceil(laengsteBegruessungZeichen() / LANGSAMSTE_INTAKTE_ZEICHEN_JE_SEKUNDE + KARENZ_NACH_BEGRUESSUNG_SEKUNDEN);

test("Vorlage: der Prompt nennt die gesprochene Begrüßung wörtlich im Abschnitt YOUR GREETING", () => {
  assert.ok(prompt.includes(ABSCHNITT_BEGRUESSUNG), "der Prompt enthält den Abschnitt YOUR GREETING mit {{eroeffnung_gesagt}}");
});

test("Vorlage: der Prompt enthält weder die alte Sperre gegen das Wiederholen noch die Schweigeregel mit 8 Sekunden", () => {
  for (const alterSatz of ALTE_SAETZE) {
    assert.ok(!prompt.includes(alterSatz), `der Prompt enthält nicht mehr „${alterSatz}“`);
  }
});

test("Vorlage: turn.initial_wait_time ist die längste Begrüßung bei 17,6 Zeichen je Sekunde plus 3 Sekunden, aufgerundet", () => {
  const treffer = wertAnPfad(vorlage, WARTEZEIT_PFAD);
  assert.equal(treffer.gefunden, true);
  assert.equal(
    treffer.wert,
    erwarteteWartezeitSekunden(),
    `initial_wait_time deckt die längste Begrüßung (${laengsteBegruessungZeichen()} Zeichen) plus ${KARENZ_NACH_BEGRUESSUNG_SEKUNDEN} s`,
  );
});

test("Vorlage: initial_wait_time bleibt ein besessenes Wertfeld mit Vorlagen- und Live-Pfad", () => {
  const eintrag = vorlage._besitz.felder.find((feld) => feld.feld === "initial_wait_time");
  assert.ok(eintrag, "Besitz-Eintrag initial_wait_time fehlt");
  assert.equal(eintrag.art, ART_WERT);
  assert.deepEqual(eintrag.vorlage, [WARTEZEIT_PFAD]);
  assert.deepEqual(eintrag.live, ["conversation_config.turn.initial_wait_time"]);
});

const AUFTRAGGEBER = "Max Mustermann";
const VORNAME = "Max";
const EIGENE_NUMMER = "+491713920014";
const SATZ_EIGENE_NUMMER = "Ich rufe an wegen der neuesten Nachrichten.";
const SATZ_DRITTE = "Ich rufe an, um einen Termin für Samstag zu vereinbaren.";

const mandant = () => ({
  id: BOOTSTRAP_TENANT_ID,
  status: "active",
  ownerName: AUFTRAGGEBER,
  firstName: VORNAME,
  privateNumber: EIGENE_NUMMER,
});

describe("Init im Vorspann-Weg", () => {
  let srv;

  beforeEach(async () => {
    srv = await starteHermesAufPglite({
      env: {
        ELEVENLABS_OUTBOUND_ENABLED: "true",
        ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
        ELEVENLABS_OUTBOUND_VORSPANN: "true",
        ELEVENLABS_RESULT_POLL_MS: "60000",
        OWNER_SELF_CALL_ENABLED: "true",
        OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
      },
      seed: seedState({ tenants: [mandant()], profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } } }),
    });
  });

  afterEach(async () => {
    await srv.stop();
  });

  test("Anruf an die eigene Nummer mit Vorspann: eroeffnung_gesagt ist der gesprochene Vorspann-Text", { timeout: ZEITGRENZE_MS }, async (t) => {
    const koerper = { to: EIGENE_NUMMER, objective: "Nachrichten vortragen", language: "de", opening_sentence: SATZ_EIGENE_NUMMER };
    const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
    const callId = rpc.result?.structuredContent?.call_id;
    assert.ok(!rpc.error && rpc.result?.isError !== true && callId, `place_call nimmt den Satz an: ${JSON.stringify(rpc)}`);
    const start = await initInhaltAufPglite(srv, { callId, signal: t.signal });
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, RAHMEN.eigen.de(SATZ_EIGENE_NUMMER));
  });
});

const AGENT_ID = "agent_vorlage_begruessung";
const HTTP_OK = 200;
const ABSENDER = "+15005550006";
const DRITTE_NUMMER = "+4915112347014";
const ANGENOMMEN_UM = new Date("2026-01-01T10:00:00Z").toISOString();
const BINDUNG = "3".padStart(32, "0");
const BINDUNG_OHNE_NAMEN = "4".padStart(32, "0");
const MANDANT_OHNE_NAMEN = "tenant_ohne_namen";
const AUFTRAGGEBER_ERSATZ_IM_KI_HINWEIS = "meinem Auftraggeber";
const AUFTRAGGEBER_ERSATZ = "meinen Auftraggeber";

const gesaeterAnruf = ({ id, tenantId = BOOTSTRAP_TENANT_ID, to, bindung, extra = {} }) =>
  seedCall({
    id,
    tenantId,
    direction: "outbound",
    from: ABSENDER,
    to,
    goal: "Termin vereinbaren",
    language: "de",
    answeredAt: ANGENOMMEN_UM,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindung,
    ...begruessungszeile(SATZ_DRITTE),
    ...extra,
  });

const ANRUF_OHNE_VORSPANN = gesaeterAnruf({ id: "call_vorlage_ohne_vorspann", to: DRITTE_NUMMER, bindung: BINDUNG });
const ANRUF_EIGENE_NUMMER_OHNE_NAMEN = gesaeterAnruf({
  id: "call_vorlage_ohne_namen",
  tenantId: MANDANT_OHNE_NAMEN,
  to: EIGENE_NUMMER,
  bindung: BINDUNG_OHNE_NAMEN,
  extra: { calleeIsOwner: true },
});

describe("Init im Weg ohne Vorspann", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufPglite({
      env: elInboundInitSpawnEnv(AGENT_ID),
      seed: seedState({
        tenants: [mandant(), { id: MANDANT_OHNE_NAMEN, status: "active", privateNumber: EIGENE_NUMMER }],
        calls: [ANRUF_OHNE_VORSPANN, ANRUF_EIGENE_NUMMER_OHNE_NAMEN],
      }),
    });
  });

  after(async () => {
    await srv.stop();
  });

  async function init(call) {
    const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify({
        agent_id: AGENT_ID,
        conversation_id: `conv_${call.id}`,
        called_number: ABSENDER,
        sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
      }),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, `der Init startet den Anruf: ${text}`);
    return JSON.parse(text);
  }

  test("Anruf an Dritte ohne Vorspann: eroeffnung_gesagt ist die erste Nachricht des Agenten", async () => {
    const { dynamic_variables: variablen } = await init(ANRUF_OHNE_VORSPANN);
    const ersteNachricht = RAHMEN.dritt.de(SATZ_DRITTE.replace(/\.$/, ""), AUFTRAGGEBER, VORNAME);
    assert.equal(variablen.eroeffnung, ersteNachricht);
    assert.equal(variablen.eroeffnung_gesagt, ersteNachricht, "auch ohne Vorspann kennt der Agent die gesprochene Begrüßung über eroeffnung_gesagt");
  });

  test("Anruf an die eigene Nummer eines Mandanten ohne Namen: gesprochen wird der Rahmen an Dritte, und die Logzeile meldet rahmen=dritt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const { dynamic_variables: variablen } = await init(ANRUF_EIGENE_NUMMER_OHNE_NAMEN);
    const ersteNachricht = RAHMEN.dritt.de(SATZ_DRITTE.replace(/\.$/, ""), AUFTRAGGEBER_ERSATZ_IM_KI_HINWEIS, AUFTRAGGEBER_ERSATZ);
    assert.equal(variablen.eroeffnung, ersteNachricht);
    const callId = ANRUF_EIGENE_NUMMER_OHNE_NAMEN.id;
    const muster = new RegExp(`\\[begruessung\\] call=${callId} [^\\n]*`);
    await srv.warteBis(t, () => muster.test(srv.stdout));
    const [zeile] = srv.stdout.match(muster);
    assert.ok(zeile.includes("weg=agent rahmen=dritt "), `die Logzeile nennt den tatsächlich gesprochenen Rahmen: ${zeile}`);
  });
});
