import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { VORLAGE_REL } from "../../scripts/lib/elevenlabs-besitz.mjs";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_OUTBOUND_SCHLUESSEL_BEISPIEL, VERGLEICH_ELEVENLABS_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { initInhaltAufPglite } from "../anrufe/init-inhalt-pglite.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  postTelnyxIncoming,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const AGENT_LESEN = pathToFileURL(join(REPO, "scripts", "lib", "elevenlabs-agent-lesen.mjs")).href;
const VORLAGE_PROGRAMM = "const { ladeVorlage } = await import(process.argv[1]); process.stdout.write(JSON.stringify(ladeVorlage()));";
const KINDFRIST_MS = 60_000;
const MANDANT = "owner";
const AUFTRAGGEBER = /Jonas/;
const HTTP_OK = 200;
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";

const STAGING = Object.freeze({
  PUBLIC_URL: "https://staging.agent.test",
  ELEVENLABS_AGENT_ID: "agent_begruessung_staging",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_begruessung_staging",
  ELEVENLABS_API_KEY: EL_OUTBOUND_SCHLUESSEL_BEISPIEL,
  ELEVENLABS_ENVIRONMENT: "staging",
});

const LIVE = Object.freeze({
  PUBLIC_URL: "https://live.agent.test",
  ELEVENLABS_AGENT_ID: "agent_begruessung_live",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_begruessung_live",
  ELEVENLABS_API_KEY: VERGLEICH_ELEVENLABS_SCHLUESSEL,
  ELEVENLABS_ENVIRONMENT: "production",
});

async function mitSeite(seite, lauf) {
  const srv = await starteHermesAufPglite({
    env: {
      ELEVENLABS_INBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ...EL_INBOUND_ACCESS_BOOT_ENV,
      ...vorspannMandantenUmgebung([MANDANT]),
      ...seite,
    },
    seed: seedWithTelnyxNumber(),
  });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const eingehenderStart = (seite) =>
  mitSeite(seite, async (srv) => {
    const angenommen = await postTelnyxIncoming(srv, { callSid: "CAbegruessung" });
    assert.equal(angenommen.status, HTTP_OK);
    await angenommen.text();
    const { streamToken } = (await srv.leseSpeicher()).calls.at(-1);
    const koerper = {
      ...initBindungsKoerper({ bindung: streamToken, agentId: seite.ELEVENLABS_AGENT_ID, conversationId: "conv_begruessung" }),
      called_number: TELNYX_TEST_TENANT_NUMBER,
    };
    const init = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify(koerper),
    });
    const text = await init.text();
    assert.equal(init.status, HTTP_OK, text);
    const { language, first_message } = JSON.parse(text).conversation_config_override.agent;
    return { language, first_message };
  });

const ausgehenderStart = (seite, sprache) =>
  mitSeite(seite, async (srv) => {
    const gestartet = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "+4915112340095", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", sprache), language: sprache }),
    });
    const { callId } = await gestartet.json();
    const inhalt = await initInhaltAufPglite(srv, { callId, agentId: seite.ELEVENLABS_AGENT_ID });
    const { language, first_message } = inhalt.conversation_config_override.agent;
    return { language, first_message, eroeffnung: inhalt.dynamic_variables.eroeffnung_gesagt };
  });

test("Eingehender Anrufstart: Staging- und Live-Konfiguration begruessen mit demselben first_message", async () => {
  const staging = await eingehenderStart(STAGING);
  const live = await eingehenderStart(LIVE);
  assert.equal(staging.language, "en", "eingehender Anruf startet auf Englisch");
  assert.match(staging.first_message, AUFTRAGGEBER);
  assert.deepEqual(live, staging);
});

test("Ausgehender Anrufstart auf Franzoesisch: Staging- und Live-Konfiguration liefern denselben first_message und dieselbe Eroeffnung", async () => {
  const staging = await ausgehenderStart(STAGING, "fr");
  const live = await ausgehenderStart(LIVE, "fr");
  assert.equal(staging.language, "fr");
  assert.match(staging.eroeffnung, AUFTRAGGEBER);
  assert.equal(staging.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  assert.deepEqual(live, staging);
});

async function vorlageDerSeite(seite) {
  const arbeitsordner = mkdtempSync(join(tmpdir(), "vorlage-seite-"));
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", VORLAGE_PROGRAMM, AGENT_LESEN], {
      cwd: arbeitsordner,
      env: { PATH: process.env.PATH, NODE_ENV: "test", ...seite },
      encoding: "utf8",
      timeout: KINDFRIST_MS,
    });
    return JSON.parse(stdout);
  } finally {
    rmSync(arbeitsordner, { recursive: true, force: true });
  }
}

test("Push-Weg: ladeVorlage liest unter Staging- und Live-Konfiguration dieselbe Vorlagendatei aus dem Repo", async () => {
  const imRepo = JSON.parse(readFileSync(join(REPO, VORLAGE_REL), "utf8"));
  assert.deepEqual(await vorlageDerSeite(STAGING), imRepo);
  assert.deepEqual(await vorlageDerSeite(LIVE), imRepo);
});
