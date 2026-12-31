import assert from "node:assert/strict";
import { test } from "node:test";

import {
  antwortVon,
  mitInstanzenAufPostgres,
  signierteRueckfallZustellung,
} from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const EINGEHEND_SQL = "UPDATE call SET direction = 'inbound', cost_profile = 'telnyx_inbound_el_convai', from_e164 = to_e164, to_e164 = from_e164 WHERE id = ANY($1)";
const NUR_AUFLEGEN = /^\s*(<\?xml[^>]*\?>\s*)?<Response>\s*<Hangup\s*\/>\s*<\/Response>\s*$/;
const FEHLERSATZ_DANN_AUFLEGEN = /<Response>\s*<Say[^>]*>[^<]+<\/Say>\s*<Hangup\s*\/>\s*<\/Response>/;

const rueckfall = (signer, { callId, callSid, zusatz = {} }) =>
  signierteRueckfallZustellung(signer, { callId, quelle: "dial_ende", felder: { CallSid: callSid, ...zusatz } });

test("Telnyx meldet das Ende der Übergabe eines eingehenden Anrufs zweimal", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await mitInstanzenAufPostgres(ctx, { anrufe: ["call_gleich", "call_fremd"] }, async ({ instanzen: [a, b], sql, signer }) => {
    await sql(EINGEHEND_SQL, [["call_gleich", "call_fremd"]]);

    async function fehlersatzVonA({ callId, callSid }) {
      const vonA = await antwortVon(a, rueckfall(signer, { callId, callSid }));
      assert.equal(vonA.status, HTTP_OK);
      assert.match(vonA.xml, FEHLERSATZ_DANN_AUFLEGEN, `A spricht den Fehlersatz und legt auf: ${vonA.xml}`);
      await a.hintergrund.abwarten();
      return vonA.xml;
    }

    await ctx.test("S4-K2: Kommt die Meldung mit anderem Körper bei B an, bekommt Telnyx noch einmal dieselbe Antwort wie von A", async () => {
      const xmlVonA = await fehlersatzVonA({ callId: "call_gleich", callSid: "CArueck01" });

      const vonB = await antwortVon(b, rueckfall(signer, { callId: "call_gleich", callSid: "CArueck01", zusatz: { Wiederholt: "1" } }));

      assert.equal(vonB.status, HTTP_OK);
      assert.equal(vonB.xml, xmlVonA);
    });

    await ctx.test("S4-K2b: Kommt sie mit gültiger Signatur, aber fremder CallSid, bekommt sie nicht die Antwort von A, sondern nur das Auflegen", async () => {
      await fehlersatzVonA({ callId: "call_fremd", callSid: "CArueck02" });

      const vonB = await antwortVon(b, rueckfall(signer, { callId: "call_fremd", callSid: "CArueck99" }));

      assert.equal(vonB.status, HTTP_OK);
      assert.match(vonB.xml, NUR_AUFLEGEN);
    });
  });
});
