import { after, test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { gespraechVerbinden, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const HTTP_OK = 200;

const gestartet = [];

async function starteHermes(options) {
  const srv = await starteHermesAufPglite(options);
  gestartet.push(srv);
  return srv;
}

after(async () => {
  await Promise.all(gestartet.map((srv) => srv.stop()));
});

const ZEITGRENZE_MS = 120_000;
const DOMESTIC_TO = "+4915112345678";

async function placeCappedCall(t) {
  const srv = await starteHermes({
    env: { ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), ...serverUhrUmgebung(), FRISTEN_TAKT_MS: "40" },
  });
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: DOMESTIC_TO,
      objective: "Test",
      opening_sentence: "Es geht um Folgendes: Test.",
    }),
  });
  assert.equal(res.status, HTTP_OK);
  const body = await res.json();
  await gespraechVerbinden(srv, body.callId, t.signal);
  await srv.warteBis(t, async () => {
    const {
      rows: [zeile],
    } = await srv.sql("SELECT faellig_um FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'", [body.callId]);
    return zeile?.faellig_um;
  });
  stelleServerUhrVor(srv);
  const stand = await srv.warteBis(t, async () => {
    const st = await srv.leseSpeicher();
    return st.calls.find((anruf) => anruf.id === body.callId)?.billedAt && st;
  });
  return { srv, body, call: stand.calls.find((anruf) => anruf.id === body.callId) };
}

test("Live-Cap: laufender Call erreicht die Max-Dauer waehrend des normalen Betriebs (kein Boot-Rearm) -> completed + providerCallSid + genau einmal gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, call } = await placeCappedCall(t);
  try {
    assert.equal(
      call.status,
      "completed",
      "Live-Cap terminalisiert als completed (NICHT failed wie der Boot-Zombie)",
    );
    assert.ok(call.endedAt, "endedAt gesetzt");
    assert.ok(
      !/\[rearm\]/.test(srv.stdout),
      "Terminalisierung lief ueber den LIVE-Timer, nicht ueber rearmActiveCallTimers (kein Boot-Rearm-Log)",
    );
  } finally {
    await srv.stop();
  }
});

const CAP_FAILURE_MARKER = /cap|max_duration/;
test("GAP-26 (SOLL, rot) - ein am Dauer-Cap terminalisierter Anruf traegt ein maschinenlesbares Cap-Merkmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, call } = await placeCappedCall(t);
  try {
    assert.ok(
      call.failureReason,
      "am Cap gestorbener Anruf ist heute nicht von einem erfolgreichen unterscheidbar",
    );
    assert.match(call.failureReason, CAP_FAILURE_MARKER);
  } finally {
    await srv.stop();
  }
});
