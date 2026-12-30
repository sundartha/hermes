import { test } from "node:test";
import assert from "node:assert/strict";
import {
  unaccountedMsOf,
  unaccountedVerdict,
  parseLatencyArgs,
} from "../../scripts/telnyx-call-latency.mjs";
import { readAcrossTenants } from "../../scripts/prod-read.mjs";

test("AL-P1-16: unaccountedMsOf -> undefined, wenn ein benannter Posten fehlt", () => {
  const complete = {
    transcription_duration_ms: 100,
    llm_first_token_duration_ms: 800,
    audio_first_token_duration_ms: 300,
    start_speaking_plan_extra_wait_duration_ms: 0,
    end_user_perceived_latency_ms: 1300,
  };
  assert.equal(unaccountedMsOf(complete), 100, "1300 - (100+800+300+0) = 100");

  const missingOnePosten = { ...complete, llm_first_token_duration_ms: undefined };
  assert.equal(unaccountedMsOf(missingOnePosten), undefined, "ein fehlender Posten -> undefined, NIE 0");

  const missingTotal = { ...complete, end_user_perceived_latency_ms: undefined };
  assert.equal(unaccountedMsOf(missingTotal), undefined, "fehlende Gesamtzahl -> undefined");
});

const zeileMitUnerklaerterZeit = (ms) => ({
  transcription_duration_ms: 100,
  llm_first_token_duration_ms: 800,
  audio_first_token_duration_ms: 300,
  start_speaking_plan_extra_wait_duration_ms: 0,
  end_user_perceived_latency_ms: 1200 + ms,
});

for (const { fall, zeilen, erwartet } of [
  { fall: "300 ms sind noch im Rahmen", zeilen: [zeileMitUnerklaerterZeit(300)], erwartet: { medianMs: 300, exceedsTolerance: false } },
  { fall: "301 ms sind zu viel", zeilen: [zeileMitUnerklaerterZeit(301)], erwartet: { medianMs: 301, exceedsTolerance: true } },
  { fall: "ohne Messzeilen gibt es kein Urteil", zeilen: [], erwartet: { medianMs: undefined, exceedsTolerance: false } },
]) {
  test(`AL-P1-17: unerklärte Wartezeit im Anruf: ${fall}`, () => {
    assert.deepEqual(unaccountedVerdict(zeilen), erwartet);
  });
}

test("AL-P1-18: parseLatencyArgs unterscheidet UUID, --call und Fehlform", () => {
  assert.deepEqual(parseLatencyArgs(["node", "script.mjs", "conv-uuid-123"]), {
    conversationId: "conv-uuid-123",
  });
  assert.deepEqual(parseLatencyArgs(["node", "script.mjs", "--call", "call_hermes_1"]), {
    hermesCallId: "call_hermes_1",
  });
  assert.ok(parseLatencyArgs(["node", "script.mjs"]).error, "kein Argument -> error");
  assert.ok(parseLatencyArgs(["node", "script.mjs", "--call"]).error, "--call ohne Wert -> error");
});

function fakeRunner(tenantRows) {
  const queries = [];
  let poolEndCalls = 0;
  const client = {
    async query(text, params) {
      queries.push({ text: text.trim(), params });
      if (text.includes("FROM tenant")) return { rows: tenantRows };
      if (text.includes("set_config")) return { rows: [] };
      return { rows: [] };
    },
  };
  return {
    queries,
    poolEndCallsRef: () => poolEndCalls,
    async withClient(fn) {
      return fn(client);
    },
    _pool: {
      async end() {
        poolEndCalls++;
      },
    },
  };
}

test("AL-P1-19: readAcrossTenants setzt app.current_tenant PRO Tenant (vor dem jeweiligen Read) und schliesst den Pool", async () => {
  const runner = fakeRunner([{ id: "tenant_a" }, { id: "tenant_b" }]);
  const readRows = async (client, tenantId) => {
    const setConfigForThisTenant = runner.queries.filter(
      (q) => q.text.includes("set_config") && q.params[0] === tenantId,
    );
    assert.equal(setConfigForThisTenant.length, 1, `set_config fuer ${tenantId} muss VOR dem Read stehen`);
    return [{ tenantId }];
  };

  const rows = await readAcrossTenants(readRows, { runner });

  assert.deepEqual(rows, [{ tenantId: "tenant_a" }, { tenantId: "tenant_b" }]);
  assert.equal(runner.poolEndCallsRef(), 1, "_pool.end() wird genau einmal gerufen");
});

test("AL-P1-19b: readAcrossTenants schliesst den Pool auch, wenn readRows wirft", async () => {
  const runner = fakeRunner([{ id: "tenant_a" }]);
  const throwingReadRows = async () => {
    throw new Error("boom");
  };

  await assert.rejects(() => readAcrossTenants(throwingReadRows, { runner }), /boom/);
  assert.equal(runner.poolEndCallsRef(), 1, "_pool.end() wird auch im Wurf-Fall genau einmal gerufen");
});
