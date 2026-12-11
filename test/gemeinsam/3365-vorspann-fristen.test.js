import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import fs from "node:fs";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
  startServer,
  warteBisEreignis,
} from "../helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const UHR_SCHRITT_MS = 30_000;
const MS_PRO_SEKUNDE = 1_000;
const WIEDERGABE_FRIST_MS = UHR_SCHRITT_MS;
const EL_FRIST_MS = 2 * UHR_SCHRITT_MS;
const EL_FRIST_SCHRITTE = 2;
const STANDARD_WIEDERGABE_FRIST_MS = 20_000;
const STANDARD_EL_FRIST_MS = 30_000;
const EINMAL = 1;
const NIE = 0;
const TARIF_CENTS = 7;
const NUMMER_PRAEFIX = "+4915112395";
const AUDIO_BYTES = 200_000;
const NUR_LESEN = 0o555;
const SCHREIBBAR = 0o755;

const TAKT_MS = 200;
const TAKT_LAEUFE_VOR_PRUEFUNG = 3;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  "  }, ms, ...rest);",
  "};",
].join("\n");
const uhrUndTaktUmgebung = () => {
  const uhr = serverUhrUmgebung(UHR_SCHRITT_MS, { nurDateNow: true });
  return {
    ...uhr,
    NODE_OPTIONS: `${uhr.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}`,
  };
};

const warteAuf = (bedingung) =>
  warteBisEreignis([umgebung.srv.ereignisse, umgebung.attrappe.ereignisse], bedingung);
const wiedergabeFristAblaufen = () => stelleServerUhrVor(umgebung.srv);
const elFristAblaufen = async () => {
  for (let schritt = 0; schritt < EL_FRIST_SCHRITTE; schritt += 1) {
    await stelleServerUhrVor(umgebung.srv);
  }
};
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) =>
  attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [
  aktionen(attrappe, calleeVon(callId), "hangup").length,
  aktionen(attrappe, elVon(callId), "hangup").length,
];
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge").length;
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;

function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (umgebung.hangupFehler && req.url.endsWith("/actions/hangup")) {
    res.writeHead(HTTP_SERVER_FEHLER);
    return res.end("{}");
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage)
      .command_id.replace(/^vorspann-/, "")
      .replace(/-el$/, "");
    return res.end(
      JSON.stringify({
        data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) },
      }),
    );
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-fristen", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = { nummer: 0 };

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_fristen"),
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ...uhrUndTaktUmgebung(),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_fristen",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_fristen",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
    VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: "200",
  };
  umgebung.env = env;
  umgebung.srv = await startServer({
    env,
    seed: seedState({
      tenants: [
        {
          id: TENANT_ID,
          status: "active",
          ownerName: "Jonas Beispiel",
          firstName: OWNER_TEST_FIRST_NAME,
        },
      ],
    }),
  });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

const anrufIn = (id) => {
  const { calls } = umgebung.srv.readStore();
  return calls.find((eintrag) => eintrag.id === id);
};
const rueckfallLog = (grund, callId) => `[el-vorspann] rueckfall grund=${grund} call=${callId}`;
const logZeileMit = (callId, aktion) => `[el-vorspann] ${aktion} fehlgeschlagen call=${callId}:`;
const abrechnungLog = (callId) =>
  `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;
const kostenCents = () => {
  const { usage } = umgebung.srv.readStore();
  return usage[TENANT_ID].costCents;
};
const abgerechnet = (callId) => Boolean(anrufIn(callId).billedAt);

function sende(callId, typ, { bein = calleeVon(callId), status = "completed" } = {}) {
  umgebung.nummer += EINMAL;
  const roh = JSON.stringify({
    data: {
      id: `evt-fristen-${umgebung.nummer}`,
      event_type: typ,
      payload: { call_control_id: bein, status },
    },
  });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh),
    },
    body: roh,
  });
}

async function abgehobenerAnruf() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: `${NUMMER_PRAEFIX}${String((umgebung.nummer += EINMAL)).padStart(3, "0")}`,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const { callId } = await antwort.json();
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  const { attrappe } = umgebung;
  await warteAuf(() =>
    attrappe.anfragen.some(
      (anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId),
    ),
  );
  await warteAuf(() => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  return callId;
}

async function mitGesperrtemSpeicher(run) {
  fs.chmodSync(umgebung.srv.dataDir, NUR_LESEN);
  try {
    return await run();
  } finally {
    fs.chmodSync(umgebung.srv.dataDir, SCHREIBBAR);
  }
}

async function nachElFrist() {
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.playback.ended");
  await elFristAblaufen();
  await warteAuf(() => anrufIn(callId).failureReason === "el_frist");
}

async function nachWiedergabeFrist() {
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(umgebung.attrappe, callId, [EINMAL, EINMAL]));
}

const elAngenommenGemeldet = (callId) =>
  warteAuf(() =>
    new RegExp(`el_angenommen ms_seit_abheben=\\d+ call=${callId}`).test(umgebung.srv.stdout),
  );

const gleich = (attrappe, callId, soll) => aufleger(attrappe, callId).join() === soll.join();
const beideAuflegenGescheitert = (callId) =>
  warteAuf(
    () => vorkommen(umgebung.srv.stdout, logZeileMit(callId, "auflegen")) === EINMAL + EINMAL,
  );

test("3365-F2: ohne Wiedergabe-Rueckmeldung werden beide Beine nach der Frist aufgelegt, keine Bruecke", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  assert.equal(vorkommen(srv.stdout, rueckfallLog("vorspann_nicht_abgespielt", callId)), EINMAL);
  assert.equal(bruecken(attrappe, callId), NIE);
  await nachElFrist();
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
  assert.notEqual(anrufIn(callId).failureReason, "el_frist");
});

test("3365-F2b: nicht vollstaendiges Wiedergabe-Ende nach dem Fristabbruch legt nicht noch einmal auf und meldet den Rueckfall nicht doppelt", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.playback.ended", { status: "failed" });
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
  assert.equal(vorkommen(srv.stdout, rueckfallLog("vorspann_nicht_abgespielt", callId)), EINMAL);
});

test("3365-F9: Auflegen des Anbieters nach dem Fristabbruch legt kein Bein noch einmal auf und beendet den Anruf", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup");
  await warteAuf(() => anrufIn(callId).status === "failed");
  await warteAuf(() => abgerechnet(callId));
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F9b: Auflegen des EL-Beins nach dem Fristabbruch legt das Callee-Bein nicht noch einmal auf", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await warteAuf(() => anrufIn(callId).status === "failed");
  await warteAuf(() => abgerechnet(callId));
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F10: scheitert das Auflegen eines Beins beim Fristabbruch, wird es nach dem Auflegen des anderen Beins noch einmal versucht", async () => {
  const { attrappe } = umgebung;
  umgebung.hangupFehler = true;
  let callId;
  try {
    callId = await abgehobenerAnruf();
    await wiedergabeFristAblaufen();
    await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
    await beideAuflegenGescheitert(callId);
  } finally {
    umgebung.hangupFehler = false;
  }
  await sende(callId, "call.hangup");
  await warteAuf(() => anrufIn(callId).status === "failed");
  await warteAuf(() => abgerechnet(callId));
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL + EINMAL]);
});

test("3365-F10b: nach dem nachgeholten Auflegen steht der Anruf auf failed mit vorspann_nicht_abgespielt", async () => {
  const { attrappe } = umgebung;
  umgebung.hangupFehler = true;
  let callId;
  try {
    callId = await abgehobenerAnruf();
    await wiedergabeFristAblaufen();
    await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
    await beideAuflegenGescheitert(callId);
  } finally {
    umgebung.hangupFehler = false;
  }
  await sende(callId, "call.hangup");
  await warteAuf(() => anrufIn(callId).status === "failed");
  await warteAuf(() => abgerechnet(callId));
  assert.equal(anrufIn(callId).failureReason, "vorspann_nicht_abgespielt");
});

test("3365-F11: Auflegen nach der Wiedergabe-Frist beendet den Anruf als failed mit vorspann_nicht_abgespielt und bucht einmal", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  assert.equal(anrufIn(callId).status, "failed");
  assert.equal(anrufIn(callId).failureReason, "vorspann_nicht_abgespielt");
});

test("3365-F11b: Auflegen des EL-Beins nach der Wiedergabe-Frist ergibt failed mit vorspann_nicht_abgespielt", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await warteAuf(() => abgerechnet(callId));
  assert.equal(anrufIn(callId).status, "failed");
  assert.equal(anrufIn(callId).failureReason, "vorspann_nicht_abgespielt");
});

test("3365-F11d: scheitert das Speichern des Vermerks bei der Wiedergabe-Frist, werden beide Beine aufgelegt und der Fehler als vermerk protokolliert", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  await mitGesperrtemSpeicher(async () => {
    await wiedergabeFristAblaufen();
    await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
    await warteAuf(() => srv.stdout.includes(logZeileMit(callId, "vermerk")));
  });
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  const zeile = srv.stdout.split("\n").find((z) => z.includes(logZeileMit(callId, "vermerk")));
  assert.match(zeile, /vermerk fehlgeschlagen call=\S+: \S+/);
  assert.match(zeile, /EACCES|EPERM|permission/i);
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "vermerk")), EINMAL);
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F11a: Auflegen vor der Wiedergabe-Frist bleibt completed ohne failureReason", async () => {
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  assert.equal(anrufIn(callId).status, "completed");
  assert.equal(anrufIn(callId).failureReason ?? null, null);
});

test("3365-F11c: nach der EL-Frist bleibt el_frist der Grund und der Anruf failed", async () => {
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.playback.ended");
  await elFristAblaufen();
  await warteAuf(() => anrufIn(callId).failureReason === "el_frist");
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  assert.equal(anrufIn(callId).status, "failed");
  assert.equal(anrufIn(callId).failureReason, "el_frist");
});

test("3365-F2a: vor der Wiedergabe-Frist wird noch nichts aufgelegt", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await warteAuf(() => umgebung.srv.stdout.includes(`${TAKT_MELDUNG}${TAKT_LAEUFE_VOR_PRUEFUNG}`));
  assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
});

test("3365-F1: Rueckmeldung vor der Frist fuehrt zur Bruecke, nach der Frist wird nicht aufgelegt", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await warteAuf(() => bruecken(attrappe, callId) === EINMAL);
  await nachElFrist();
  assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
});

test("3365-F3: spaetes completed nach der Frist ergibt keine Bruecke und kein zweites Auflegen", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.playback.ended");
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await elAngenommenGemeldet(callId);
  await nachElFrist();
  assert.equal(bruecken(attrappe, callId), NIE);
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
});

test("3365-F4: schon aufgelegter Anruf wird bei Fristablauf nicht noch einmal aufgelegt", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.hangup");
  await warteAuf(() => aktionen(attrappe, elVon(callId), "hangup").length === EINMAL);
  await warteAuf(() => anrufIn(callId).status === "completed");
  await warteAuf(() => abgerechnet(callId));
  const gebucht = anrufIn(callId).billedAt;
  await nachElFrist();
  assert.deepEqual(aufleger(attrappe, callId), [NIE, EINMAL]);
  assert.equal(anrufIn(callId).billedAt, gebucht);
});

test("3365-F5: EL-Annahme vor der EL-Frist fuehrt zur Bruecke, nach der Frist passiert nichts", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await sende(callId, "call.playback.ended");
  await warteAuf(() => bruecken(attrappe, callId) === EINMAL);
  await nachElFrist();
  assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
  assert.notEqual(anrufIn(callId).failureReason, "el_frist");
});

test("3365-F6: ohne EL-Annahme wird el_frist vermerkt und es werden beide Beine aufgelegt", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.playback.ended");
  await nachWiedergabeFrist();
  assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
  await stelleServerUhrVor(umgebung.srv);
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  assert.equal(anrufIn(callId).failureReason, "el_frist");
  assert.equal(vorkommen(srv.stdout, rueckfallLog("el_frist", callId)), EINMAL);
  assert.equal(bruecken(attrappe, callId), NIE);
});

test("3365-F7: scheitert das Speichern des Endes nach der Wiedergabe-Frist, bleibt es beim Auflegen und einem Fehler ende im Log", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  await wiedergabeFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  assert.equal(bruecken(attrappe, callId), NIE);
  const vorher = kostenCents();
  let ende;
  await mitGesperrtemSpeicher(async () => {
    ende = sende(callId, "call.hangup");
    await warteAuf(() => srv.stdout.includes(logZeileMit(callId, "ende")));
    await warteAuf(() => srv.stdout.includes(abrechnungLog(callId)));
  });
  await ende;
  assert.deepEqual(aufleger(attrappe, callId), [EINMAL, EINMAL]);
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "ende")), EINMAL);
  assert.equal(vorkommen(srv.stdout, rueckfallLog("vorspann_nicht_abgespielt", callId)), EINMAL);
  assert.equal(vorkommen(srv.stdout, abrechnungLog(callId)), EINMAL);
  await abgehobenerAnruf();
  const gebucht = kostenCents();
  assert.equal(gebucht - vorher, TARIF_CENTS);
  const { dataDir } = umgebung.srv;
  await umgebung.srv.stop();
  umgebung.srv = await startServer({ env: umgebung.env, dataDir });
  await abgehobenerAnruf();
  assert.equal(kostenCents(), gebucht);
});

test("3365-F7a: scheitert das Speichern des Vermerks bei der EL-Frist, bleibt es beim Auflegen und einer Abrechnung", async () => {
  const { attrappe, srv } = umgebung;
  const callId = await abgehobenerAnruf();
  const vorher = kostenCents();
  await sende(callId, "call.playback.ended");
  await warteAuf(() => anrufIn(callId).transcript.length > 0);
  await mitGesperrtemSpeicher(async () => {
    await elFristAblaufen();
    await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
    await warteAuf(() => srv.stdout.includes(logZeileMit(callId, "vermerk")));
  });
  await sende(callId, "call.hangup");
  await warteAuf(() => abgerechnet(callId));
  assert.equal(kostenCents() - vorher, TARIF_CENTS);
  assert.equal(vorkommen(srv.stdout, logZeileMit(callId, "vermerk")), EINMAL);
});

test("3365-F6a: spaete EL-Annahme nach der EL-Frist ergibt keine Bruecke, auch wenn der Satz abgespielt ist", async () => {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf();
  await sende(callId, "call.playback.ended");
  await elFristAblaufen();
  await warteAuf(() => gleich(attrappe, callId, [EINMAL, EINMAL]));
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await elAngenommenGemeldet(callId);
  assert.equal(bruecken(attrappe, callId), NIE);
});

test("3365-F8: ohne gesetzte Variablen gelten 20000 ms und 30000 ms", async () => {
  const { config } = await import("../../src/config.ts");
  assert.equal(
    config.voice.elevenLabsOutbound.vorspannWiedergabeFristMs,
    STANDARD_WIEDERGABE_FRIST_MS,
  );
  assert.equal(config.voice.elevenLabsOutbound.bridgeStartDeadlineMs, STANDARD_EL_FRIST_MS);
});

const FRIST_ZU_KLEIN = "99";

const befund = (fresh) => ({
  meldungen: fresh.configFatalErrors(),
  aussen: fresh.config.voice.elevenLabsOutbound,
});

test("3365-F8b: eine zu kleine EL-Frist nennt ihren Namen im Fatal-Befund und fällt auf 30000 ms zurück", async () => {
  process.env.EL_BRIDGE_START_DEADLINE_MS = FRIST_ZU_KLEIN;
  try {
    const { meldungen, aussen } = befund(await import("../../src/config.ts?3365-f8b"));
    assert.ok(
      meldungen.includes("EL_BRIDGE_START_DEADLINE_MS=99 unterschreitet das Minimum 100."),
      meldungen.join("|"),
    );
    assert.equal(aussen.bridgeStartDeadlineMs, STANDARD_EL_FRIST_MS);
  } finally {
    delete process.env.EL_BRIDGE_START_DEADLINE_MS;
  }
});

test("3365-F8c: eine zu kleine Wiedergabe-Frist nennt ihren Namen im Fatal-Befund und fällt auf 20000 ms zurück", async () => {
  process.env.VORSPANN_WIEDERGABE_FRIST_MS = FRIST_ZU_KLEIN;
  try {
    const { meldungen, aussen } = befund(await import("../../src/config.ts?3365-f8c"));
    assert.ok(
      meldungen.includes("VORSPANN_WIEDERGABE_FRIST_MS=99 unterschreitet das Minimum 100."),
      meldungen.join("|"),
    );
    assert.equal(aussen.vorspannWiedergabeFristMs, STANDARD_WIEDERGABE_FRIST_MS);
  } finally {
    delete process.env.VORSPANN_WIEDERGABE_FRIST_MS;
  }
});
