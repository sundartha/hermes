import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { neueTestdatenbank } from "../testdatenbank.js";

const QUESTIONS = ["Wie heisst der Hund?", "Ab wann darf der Termin sein?"];
const ANSWER = "Bello";

let makePgStore, BOOTSTRAP, CONSULT_STATUS, CONSULT_ANSWER;

before(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-al-p13-pg-"));
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
  ({ CONSULT_STATUS, CONSULT_ANSWER } = await import("../../src/begriffe/rueckfrage.ts"));
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

const newCall = () => ({
  direction: "outbound",
  from: "+4930111222333",
  to: "+4915112345678",
  tenantId: BOOTSTRAP,
});

test("AL-P13-PG1: consults UND ein nach dem Create mutiertes context ueberleben den Reopen", async () => {
  const { store, runner } = await makePgTestStore();
  const call = store.createCall(newCall());
  assert.equal(call.consults, null, "createCall -> null (json-Parity)");

  await store.emitConsult(call.id, QUESTIONS);
  const answered = await store.answerConsult(call.id, { eventId: "c0", facts: [ANSWER] });
  assert.equal(answered.outcome, CONSULT_ANSWER.ACCEPTED);

  const reopened = makePgStore(runner);
  await reopened.init();
  const hydrated = await reopened.leseCall(call.id);
  assert.equal(hydrated.consults[0].id, "c0");
  assert.equal(hydrated.consults[0].status, CONSULT_STATUS.ANSWERED);
  assert.deepEqual(hydrated.consults[0].questions, QUESTIONS);
  assert.deepEqual(
    hydrated.context.key_facts,
    [ANSWER],
    "context MUSS im ON CONFLICT DO UPDATE SET stehen - sonst faellt die Antwort auf NULL",
  );
});

test("AL-P13-PG2: ohne Consult bleibt die Spalte NULL und hydriert als null", async () => {
  const { store, runner } = await makePgTestStore();
  const call = store.createCall(newCall());
  await store.persistCall(call.id);
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(call.id)).consults, null, "NULL -> null (json-Parity)");
});
