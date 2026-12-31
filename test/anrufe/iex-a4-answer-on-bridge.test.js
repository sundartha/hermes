import { test } from "node:test";
import assert from "node:assert/strict";
import { elUebergabeDirektiven } from "../../src/anrufe/eingang.ts";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";

const XML_PRAEFIX = `<?xml version="1.0" encoding="UTF-8"?><Response>`;
const PUBLIC_URL = "https://agent.test";
const DID = "+4930123456789";
const BINDUNGS_TOKEN = "0123456789abcdef0123456789abcdef";
const TEST_MAX_DAUER_S = 900;
const LAUT_URL = "https://agent.test/brand/hermes-begruessungslaut.wav";
const EINMAL = 1;

function uebergabeXml(begruessungslautUrl) {
  return renderDirectives(
    elUebergabeDirektiven({
      call: { id: "call_a4", to: DID, streamToken: BINDUNGS_TOKEN, maxDurationS: TEST_MAX_DAUER_S },
      zugang: { username: "hermes-sip", password: "pw-geheim" },
      publicUrl: PUBLIC_URL,
      begruessungslautUrl,
    }),
  );
}

test("IEP-P2-2: mit Fuellung - audioUrl am Dial, weiterhin erstes Verb, kein answerOnBridge", () => {
  const xml = uebergabeXml(LAUT_URL);
  assert.ok(xml.startsWith(`${XML_PRAEFIX}<Dial audioUrl="${LAUT_URL}" callerId=`), xml);
  assert.ok(!xml.includes("answerOnBridge"), xml);
  assert.equal(xml.split("audioUrl=").length - 1, EINMAL);
  assert.ok(!/<Sip[^>]*audioUrl/.test(xml), "audioUrl sitzt nie am Sip");
});
