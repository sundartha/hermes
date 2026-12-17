import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import {
  OWNER_TEST_FIRST_NAME,
  OWNER_TEST_LAST_NAME,
  TELNYX_TEST_OWNER_NUMBER,
  TELNYX_TEST_PEER_NUMBER,
  seedState,
} from "../helpers.js";
import { DISCLOSURE_JONAS, KI_HINWEIS_JONAS } from "../_outbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { angerufenerHebtAb, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { calleeVon, elVon, setzeVorAuflegenHaken } from "./el-bein-attrappe.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
const ZEITGRENZE_MS = 120_000;
const AUFTRAG = "Tisch fuer zwei reservieren (GW0)";
const ERSTER_ANRUF = { objective: "Erster Anruf (GW0)", opening_sentence: "Es geht um Folgendes: Erster Anruf (GW0)." };
const WAHL_PFAD = "/v2/calls";

const EL_WEG = Object.freeze({
  ELEVENLABS_AGENT_ID: "agent_gw0",
  ELEVENLABS_API_KEY: "el-gw0-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

async function aufDemElWeg({ env = {}, seed = seedState() } = {}, lauf) {
  const srv = await starteHermesAufPglite({
    env: { ...EL_WEG, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), ...env },
    seed,
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  const auflegen = new EventEmitter();
  setzeVorAuflegenHaken(async () => auflegen.emit("aenderung", "auflegen"));
  const anbieter = {
    auflegen,
    starts: () => srv.vorspannAttrappe.pfade.filter((pfad) => pfad === WAHL_PFAD),
    beendetGespraech: (callId) => {
      assert.ok(callId, "ohne Anruf-ID laesst sich das Beenden keinem Anruf zuordnen");
      return srv.vorspannAttrappe.anfragen.some((a) => a.methode === "POST" && a.pfad === `/v2/calls/${elVon(callId)}/actions/hangup`);
    },
    legtUnangenommenenAnrufAuf: (callId) => {
      assert.ok(callId, "ohne Anruf-ID laesst sich das Beenden keinem Anruf zuordnen");
      return srv.vorspannAttrappe.anfragen.some((a) => a.methode === "POST" && a.pfad === `/v2/calls/${calleeVon(callId)}/actions/hangup`);
    },
  };
  try {
    return await lauf({ srv, anbieter });
  } finally {
    setzeVorAuflegenHaken(async () => {});
    await srv.stop();
  }
}

function rufeAn(srv, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: AUFTRAG, opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.`, language: "de", ...auftrag }),
  });
}

const auftragsAnruf = (store) => store.calls.find((call) => call.goal === AUFTRAG);
const anrufAn = async (srv, ziel) => (await srv.leseSpeicher()).calls.find((call) => call.to === ziel);

async function abgelehnt(res, status, grund) {
  assert.equal(res.status, status);
  assert.equal((await res.json()).reason, grund);
}

async function nichtsGestartet({ srv, anbieter }, res, [status, grund]) {
  await abgelehnt(res, status, grund);
  assert.equal(anbieter.starts().length, 0, "der ElevenLabs-Start darf nie erreicht werden");
  assert.equal(auftragsAnruf(await srv.leseSpeicher()), undefined, "kein Call-Datensatz");
}

test("GW0-DENYLIST: eine gesperrte Nummer erreicht den ElevenLabs-Start nie, eine normale schon", async () => {
  await aufDemElWeg({}, async ({ srv, anbieter }) => {
    await nichtsGestartet({ srv, anbieter }, await rufeAn(srv, { to: "+4990012345678" }), [HTTP_FORBIDDEN, "denylist"]);
    assert.equal((await rufeAn(srv)).status, HTTP_OK);
    assert.equal(anbieter.starts().length, 1);
  });
});

test("GW0-LAND: ein Ziel ausserhalb der erlaubten Laender erreicht den ElevenLabs-Start nie", async () => {
  await aufDemElWeg({ env: { ALLOWED_COUNTRY_CODES: "+43" } }, async ({ srv, anbieter }) => {
    await nichtsGestartet({ srv, anbieter }, await rufeAn(srv), [HTTP_FORBIDDEN, "land"]);
    assert.equal((await rufeAn(srv, { to: "+436641234567" })).status, HTTP_OK);
    assert.equal(anbieter.starts().length, 1);
  });
});

test("GW0-STUNDENLIMIT: der Anruf ueber dem Stundenlimit erreicht den ElevenLabs-Start nie", async () => {
  await aufDemElWeg({ env: { MAX_CALLS_PER_HOUR: "1" } }, async ({ srv, anbieter }) => {
    assert.equal((await rufeAn(srv, { to: "+4915112340001", ...ERSTER_ANRUF })).status, HTTP_OK);
    await abgelehnt(await rufeAn(srv), HTTP_TOO_MANY, "stundenlimit");
    assert.equal(anbieter.starts().length, 1);
    assert.equal(auftragsAnruf(await srv.leseSpeicher()), undefined);
  });
});

test("GW0-ZIEL-LIMIT: der Anruf ueber dem Limit je Ziel erreicht den ElevenLabs-Start nie", async () => {
  await aufDemElWeg({ env: { PER_TARGET_CALL_CAP: "1" } }, async ({ srv, anbieter }) => {
    assert.equal((await rufeAn(srv, ERSTER_ANRUF)).status, HTTP_OK);
    await abgelehnt(await rufeAn(srv), HTTP_TOO_MANY, "ziel_limit");
    assert.equal((await rufeAn(srv, { to: "+4915112340001" })).status, HTTP_OK);
    assert.equal(anbieter.starts().length, 2);
  });
});

const DEPLOY_TOKEN = "gw0-anrufpause-deploy-token-mindestens-32";

async function setzePause(srv, an) {
  const res = await abrufMitFrist(`${srv.localUrl}/intern/anrufpause`, {
    method: "POST",
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ an }),
  });
  assert.equal(res.status, HTTP_OK);
}

test("GW0-ANRUFPAUSE: waehrend der Anrufpause erreicht kein Anruf den ElevenLabs-Start, danach wieder", async () => {
  await aufDemElWeg({ env: { HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN } }, async ({ srv, anbieter }) => {
    await setzePause(srv, true);
    await nichtsGestartet({ srv, anbieter }, await rufeAn(srv), [HTTP_FORBIDDEN, "frozen"]);
    await setzePause(srv, false);
    assert.equal((await rufeAn(srv)).status, HTTP_OK);
    assert.equal(anbieter.starts().length, 1);
  });
});

const EIGENE_NUMMER = "+491713920012";
const AUFTRAGGEBER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const eigeneNummerSeed = () =>
  seedState({
    tenants: [
      {
        id: BOOTSTRAP_TENANT_ID,
        status: "active",
        firstName: OWNER_TEST_FIRST_NAME,
        ownerName: AUFTRAGGEBER,
        privateNumber: EIGENE_NUMMER,
      },
    ],
  });
const eigeneNummerEnv = (gepinnt) => ({
  OWNER_SELF_CALL_ENABLED: "true",
  OWNER_SELF_CALL_TENANT_IDS: gepinnt ? BOOTSTRAP_TENANT_ID : "",
});

async function startVon(srv, ziel) {
  const anruf = await anrufAn(srv, ziel);
  assert.ok(anruf, `kein ElevenLabs-Start an ${ziel}`);
  const daten = await initInhaltAufPglite(srv, { callId: anruf.id, agentId: EL_WEG.ELEVENLABS_AGENT_ID });
  assert.equal(daten.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  return { eroeffnung: daten.dynamic_variables.eroeffnung_gesagt, variablen: daten.dynamic_variables };
}

async function mitOffenlegung(srv, ziel) {
  const { eroeffnung, variablen } = await startVon(srv, ziel);
  assert.ok(eroeffnung.includes(KI_HINWEIS_JONAS), "ohne Ausnahme traegt die gesprochene Eroeffnung den KI-Satz mit dem Auftraggeber-Namen");
  assert.equal(variablen.callee_relation, "");
  assert.notEqual((await anrufAn(srv, ziel)).calleeIsOwner, true);
}

test("GW0-EIGENE-NUMMER: nur die eigene Nummer eines gepinnten Tenants spart den Offenlegungssatz, der Rueckfall bleibt", async () => {
  await aufDemElWeg({ env: eigeneNummerEnv(true), seed: eigeneNummerSeed() }, async ({ srv }) => {
    assert.equal((await rufeAn(srv, { to: EIGENE_NUMMER })).status, HTTP_OK);
    assert.equal((await rufeAn(srv, { objective: "Fremder Anruf (GW0)", opening_sentence: "Es geht um Folgendes: Fremder Anruf (GW0)." })).status, HTTP_OK);
    const { eroeffnung, variablen } = await startVon(srv, EIGENE_NUMMER);
    assert.ok(eroeffnung.startsWith("Hey, hier ist Hermes, dein KI-Assistent."), "die Eroeffnung spricht den Auftraggeber an");
    assert.match(eroeffnung, /\bKI\b/, "die KI-Kennzeichnung entfaellt nicht");
    assert.ok(!eroeffnung.includes(DISCLOSURE_JONAS), "der Offenlegungssatz entfaellt");
    assert.ok(variablen.callee_relation.includes(DISCLOSURE_JONAS), "der Pflicht-Rueckfall traegt den vollen Satz");
    await mitOffenlegung(srv, TELNYX_TEST_PEER_NUMBER);
  });
});

test("GW0-EIGENE-NUMMER ohne Pin: die eigene Nummer eines nicht gepinnten Tenants bekommt den Offenlegungssatz", async () => {
  await aufDemElWeg({ env: eigeneNummerEnv(false), seed: eigeneNummerSeed() }, async ({ srv }) => {
    assert.equal((await rufeAn(srv, { to: EIGENE_NUMMER })).status, HTTP_OK);
    await mitOffenlegung(srv, EIGENE_NUMMER);
  });
});

const KOSTENDECKE_CENT = 1000;
const RESTBUDGET_UNTER_DEN_LAUFENDEN_KOSTEN_CENT = 210;
const RESTBUDGET_UEBER_DEN_LAUFENDEN_KOSTEN_CENT = 230;
const TARIF_CENT = "20";
const LAUFENDER_ANRUF_MS = (9 * 60 + 5) * 1000;

function laufenderAnrufSeed(verbraucht) {
  const beginn = new Date(Date.now() - LAUFENDER_ANRUF_MS).toISOString();
  const seed = seedState({
    calls: [
      {
        id: "call_gw0_laufend",
        direction: "outbound",
        status: "active",
        tenantId: BOOTSTRAP_TENANT_ID,
        from: TELNYX_TEST_OWNER_NUMBER.e164,
        to: "+4915112340002",
        goal: "Laufender Anruf (GW0)",
        startedAt: beginn,
        answeredAt: beginn,
        maxDurationS: 1800,
      },
    ],
  });
  seed.usage = { [BOOTSTRAP_TENANT_ID]: { costCents: verbraucht } };
  return seed;
}

const WACHE_ENV = Object.freeze({
  DEFAULT_TENANT_BUDGET_CENTS: String(KOSTENDECKE_CENT),
  VOICE_TARIFF_DOMESTIC_CENTS: TARIF_CENT,
  VOICE_TARIFF_DEFAULT_CENTS: TARIF_CENT,
  BUDGET_WATCHDOG_INTERVAL_MS: "200",
});

async function endeDesAuftragsAnrufs(t, srv) {
  const store = await srv.warteBis(t, async () => {
    const gelesen = await srv.leseSpeicher();
    return auftragsAnruf(gelesen)?.status !== "active" && gelesen;
  });
  return auftragsAnruf(store);
}

test("GW0-KOSTENDECKE im Gespraech: die Geld-Wache beendet einen laufenden EL-Anruf, sobald die Decke erreicht ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  await aufDemElWeg({ env: { ...WACHE_ENV, FRISTEN_TAKT_MS: "40" }, seed: laufenderAnrufSeed(KOSTENDECKE_CENT - RESTBUDGET_UNTER_DEN_LAUFENDEN_KOSTEN_CENT) }, async ({ srv, anbieter }) => {
    assert.equal((await rufeAn(srv)).status, HTTP_OK);
    const callId = auftragsAnruf(await srv.leseSpeicher()).id;
    const ereignis = { data: { id: "evt-gw0-kostendecke", event_type: "call.answered", payload: { call_control_id: calleeVon(callId) } } };
    const angenommen = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ereignis),
    });
    assert.equal(angenommen.status, HTTP_OK);
    const anruf = await endeDesAuftragsAnrufs(t, srv);
    assert.equal(anruf.failureReason, "budget-exhausted");
    await srv.warteBis(t, () => anbieter.beendetGespraech(anruf.id), [anbieter.auflegen]);
  });
});

async function auftragsAnrufHebtAb(t, srv) {
  const callId = auftragsAnruf(await srv.leseSpeicher()).id;
  await angerufenerHebtAb(srv, callId);
  await srv.warteBis(t, async () => {
    const {
      rows: [zeile],
    } = await srv.sql("SELECT frist_hoechstdauer_at FROM call WHERE id = $1", [callId]);
    return zeile?.frist_hoechstdauer_at;
  });
}

test("GW0-KOSTENDECKE im Gespraech Kontrolle: unter der Decke beendet die Geld-Wache den EL-Anruf nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await aufDemElWeg({ env: { ...WACHE_ENV, FRISTEN_TAKT_MS: "40", ...serverUhrUmgebung() }, seed: laufenderAnrufSeed(KOSTENDECKE_CENT - RESTBUDGET_UEBER_DEN_LAUFENDEN_KOSTEN_CENT) }, async ({ srv }) => {
    assert.equal((await rufeAn(srv)).status, HTTP_OK);
    await auftragsAnrufHebtAb(t, srv);
    stelleServerUhrVor(srv);
    assert.equal((await endeDesAuftragsAnrufs(t, srv)).failureReason, "max-duration-cap");
  });
});

test("GW0-MAXDAUER: ein EL-Anruf endet nach seiner Max-Dauer unter dem Anbieterdeckel", { timeout: ZEITGRENZE_MS }, async (t) => {
  await aufDemElWeg({ env: { FRISTEN_TAKT_MS: "40", ...serverUhrUmgebung() } }, async ({ srv, anbieter }) => {
    assert.equal((await rufeAn(srv)).status, HTTP_OK);
    await auftragsAnrufHebtAb(t, srv);
    stelleServerUhrVor(srv);
    const anruf = await endeDesAuftragsAnrufs(t, srv);
    assert.equal(anruf.status, "completed");
    assert.equal(anruf.failureReason, "max-duration-cap");
    assert.ok(Date.parse(anruf.endedAt) - Date.parse(anruf.startedAt) >= 2000);
    await srv.warteBis(t, () => anbieter.legtUnangenommenenAnrufAuf(anruf.id), [anbieter.auflegen]);
  });
});
