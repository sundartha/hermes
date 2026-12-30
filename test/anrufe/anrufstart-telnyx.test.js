import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeTelnyxSigner, vorspannUmgebung } from "./el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_BAD_GATEWAY = 502;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_ABBRUCH_VOR_WAHL = 409;
const SPRACHAUSGABE = Object.freeze({ methode: "POST", pfad: "/v1/text-to-speech/{voice_id}/stream" });
const WAHL = Object.freeze({ methode: "POST", pfad: "/v2/calls" });

const TELNYX_NR = "+13125550100";
const TARGET = "+4917312345678";

const anbieterUmgebung = ({ umgebungFuerHermes: { ELEVENLABS_API_BASE, ELEVENLABS_API_KEY, TELNYX_API_BASE, TELNYX_API_KEY } }) => ({
  ELEVENLABS_API_BASE,
  ELEVENLABS_API_KEY,
  TELNYX_API_BASE,
  TELNYX_API_KEY,
});

const TELNYX_ENV = (nachbau) => ({
  ...anbieterUmgebung(nachbau),
  TELNYX_CONNECTION_ID: "conn_test",
  TELNYX_ACCOUNT_SID: "acct_test",
  ALLOWED_NUMBERS: TARGET,
});

const TELNYX_OWNER = { e164: TELNYX_NR, provider: "telnyx", providerAgentPhoneNumberId: "phnum_anrufstart" };

const postJson = (url, body) =>
  abrufMitFrist(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("Outbound-Gates greifen weiter: gesperrtes (Premium-)Ziel -> 403 (kein Telnyx-Call)", async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle({ ...SPRACHAUSGABE, status: 500, anzahl: "alle" });
  const srv = await starteHermesAufTestdatenbank({ env: TELNYX_ENV(nachbau), ownerNumber: TELNYX_OWNER });
  try {
    const res = await postJson(`${srv.localUrl}/api/calls`, {
      to: "+4990090012345",
      objective: "x",
      opening_sentence: "Es geht um Folgendes: x.",
    });
    assert.equal(res.status, HTTP_FORBIDDEN, "Premium/Denylist -> abgewiesen");
    assert.deepEqual(await nachbau.anfragen(SPRACHAUSGABE), [], "bei gesperrtem Ziel wird nicht einmal die Ansage erzeugt");
    assert.deepEqual(await nachbau.anfragen(WAHL), [], "kein Originate bei gesperrtem Ziel");
    const frei = await postJson(`${srv.localUrl}/api/calls`, { to: TARGET, objective: "x", opening_sentence: "Es geht um Folgendes: x." });
    assert.equal(frei.status, HTTP_ABBRUCH_VOR_WAHL, "ohne Sperrgrund passiert derselbe Aufbau alle Gates");
    assert.equal((await frei.json()).grund, "tts_fehler");
    assert.equal((await nachbau.anfragen(SPRACHAUSGABE)).length, 1, "bei freiem Ziel wird die Ansage angefragt");
  } finally {
    await srv.stop();
  }
});

const TELNYX_ENV_MIT_NUMMER = (nachbau) => ({
  ...vorspannUmgebung({ attrappe: nachbau, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "ast" }),
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ...anbieterUmgebung(nachbau),
  TELNYX_NUMBER: TELNYX_NR,
  TELNYX_CONNECTION_ID: "conn_test",
  TELNYX_ACCOUNT_SID: "acct_test",
  ALLOWED_NUMBERS: TARGET,
});

test("T-P2-11: Originate-Fehler -> kategorisierte 502 (Statusklasse sichtbar), kein Secret/Provider-Name/Twilio-Hint bei Telnyx", async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle({ ...WAHL, status: HTTP_SERVICE_UNAVAILABLE, inhalt: JSON.stringify({ errors: [{ detail: "boom token=SECRET_DO_NOT_LEAK" }] }), anzahl: "alle" });
  const srv = await starteHermesAufTestdatenbank({
    env: TELNYX_ENV_MIT_NUMMER(nachbau),
    ownerNumber: TELNYX_OWNER,
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: TARGET, objective: "Testziel", opening_sentence: "Es geht um Folgendes: Testziel." }),
    });
    assert.equal(res.status, HTTP_BAD_GATEWAY);
    const body = await res.json();
    assert.equal(body.error, "provider_rejected", "error ist die Kennung, kein Satz");
    assert.equal(body.providerStatus, HTTP_SERVICE_UNAVAILABLE, "Statusklasse sichtbar fuer Diagnose");
    assert.ok(
      !/Telnyx|SECRET_DO_NOT_LEAK|token=/.test(JSON.stringify(body)),
      `Secret/Provider-Name/Roh-Body im Body: ${JSON.stringify(body)}`,
    );
    assert.ok(
      !body.hint,
      "kein Twilio-Trial-Hint bei Provider Telnyx (war die irrefuehrende Meldung)",
    );
  } finally {
    await srv.stop();
  }
});
