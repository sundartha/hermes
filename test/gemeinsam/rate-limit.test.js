import { test } from "node:test";
import assert from "node:assert/strict";
import { externalIp } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const EXTERNAL_IP = externalIp();
const LIMIT = 3;

test("Rate-Limiting", { skip: !EXTERNAL_IP && "keine externe Interface-IP" }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { RATE_LIMIT_PER_MIN: String(LIMIT) } });
  try {
    await t.test("Request N+1 von Nicht-localhost-IP -> 429 mit JSON-Error", async () => {
      const statuses = [];
      for (let i = 0; i < LIMIT + 1; i++) {
        const res = await abrufMitFrist(`${srv.externalUrl}/healthz`);
        statuses.push(res.status);
        if (res.status === 429) {
          const body = await res.json();
          assert.ok(body.error, "429-Response traegt JSON-Error");
        }
      }
      assert.deepEqual(statuses, [200, 200, 200, 429]);
    });

    await t.test("localhost-Socket ist ausgenommen", async () => {
      for (let i = 0; i < LIMIT + 2; i++) {
        const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
        assert.equal(res.status, 200);
      }
    });

    await t.test("/voice/* ist ausgenommen (Anbieter-Webhooks)", async () => {
      for (let i = 0; i < LIMIT + 2; i++) {
        const res = await abrufMitFrist(`${srv.externalUrl}/voice/status?callId=missing`, {
          method: "POST",
          body: new URLSearchParams({ SpeechResult: "" }),
        });
        assert.equal(res.status, 200);
      }
    });
  } finally {
    await srv.stop();
  }
});

test("Rate-Limiting: Loopback-Socket mit X-Forwarded-For ist NICHT ausgenommen (Render-Proxy)", async () => {
  const srv = await starteHermesAufPglite({ env: { RATE_LIMIT_PER_MIN: String(LIMIT) } });
  try {
    const statuses = [];
    for (let i = 0; i < LIMIT + 1; i++) {
      const res = await abrufMitFrist(`${srv.localUrl}/healthz`, {
        headers: { "X-Forwarded-For": "203.0.113.50" },
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  } finally {
    await srv.stop();
  }
});
