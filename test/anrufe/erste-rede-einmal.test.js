import assert from "node:assert/strict";
import { test } from "node:test";

import { meldeAgentErsteRede } from "../../src/elevenlabs/anrufstart-messung.ts";

const GESPRAECH = {
  transcript: [{ role: "agent", message: "Guten Tag", time_in_call_secs: 3 }],
  metadata: { start_time_unix_secs: 1_767_261_602 },
};
const anruf = (id) => ({ id, startedAt: "2026-01-01T10:00:00.000Z", answeredAt: "2026-01-01T10:00:01.000Z" });

function melde(t, aufrufe) {
  const zeilen = [];
  t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
  for (const call of aufrufe) meldeAgentErsteRede({ call, conversation: GESPRAECH });
  return zeilen;
}

test("6539-E1: derselbe Anruf meldet agent_erste_rede einmal, auch wenn zwei Abfrageketten sein Ergebnis sichern", (t) => {
  const zeilen = melde(t, [anruf("call_6539_e1"), anruf("call_6539_e1")]);
  assert.deepEqual(zeilen, ["[el-vorspann] agent_erste_rede ms_seit_start=5000 ms_seit_abheben=4000 call=call_6539_e1"]);
});

test("6539-E2: ein Ergebnis ohne Agent-Satz verbraucht die Meldung nicht, ein spaeteres mit Agent-Satz meldet", (t) => {
  const zeilen = [];
  t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
  meldeAgentErsteRede({ call: anruf("call_6539_e2"), conversation: { transcript: [], metadata: GESPRAECH.metadata } });
  assert.deepEqual(zeilen, []);
  meldeAgentErsteRede({ call: anruf("call_6539_e2"), conversation: GESPRAECH });
  assert.equal(zeilen.length, 1);
});

test("6539-E3: verschiedene Anrufe melden je eine Zeile, die Merkliste ist begrenzt und vergisst den aeltesten Anruf zuerst", (t) => {
  const ids = Array.from({ length: 1001 }, (_, nr) => `call_6539_e3_${nr}`);
  const zeilen = melde(t, ids.map(anruf));
  assert.equal(zeilen.length, 1001);
  const nochmal = melde(t, [anruf(ids[1000]), anruf(ids[1])]);
  assert.deepEqual(nochmal, []);
  const aeltester = melde(t, [anruf(ids[0])]);
  assert.equal(aeltester.length, 1);
});
