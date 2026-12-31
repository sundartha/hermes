import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";

const FRIST_MS = 500;
const ANRUF = "call_frist_1";

function mitSpeicher(addTranscript) {
  return speicherBereiche({ addTranscript }).anrufe;
}

test("Transkript-Frist: ein haengendes Schreiben haelt die Antwort nach genau 0,5 s nicht mehr auf", async (t) => {
  t.mock.method(console, "warn", () => {});
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  let fertig = false;
  const { promise: schreiben, resolve: schreibenEndet } = Promise.withResolvers();
  t.after(schreibenEndet);
  const anrufe = mitSpeicher(() => schreiben);

  anrufe.addTranscript(ANRUF, "agent", "Hallo").then(() => {
    fertig = true;
  });
  mock.timers.tick(FRIST_MS - 1);
  await Promise.resolve();
  assert.equal(fertig, false);
  mock.timers.tick(1);
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(fertig, true);
});

test("Transkript-Frist: ein rechtzeitiges Schreiben gibt sein Ergebnis zurueck", async () => {
  const anrufe = mitSpeicher(async () => ({ id: ANRUF }));

  assert.deepEqual(await anrufe.addTranscript(ANRUF, "agent", "Hallo"), { id: ANRUF });
});

test("Transkript-Frist: ein Fehler vor der Frist erreicht den Aufrufer", async () => {
  const anrufe = mitSpeicher(() => Promise.reject(new Error("frueh kaputt")));

  await assert.rejects(anrufe.addTranscript(ANRUF, "agent", "Hallo"), /frueh kaputt/);
});

test("Transkript-Frist: lehnt das Schreiben erst nach der Frist und ohne Fehlerobjekt ab, bleibt kein unbehandelter Fehler zurueck", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  let scheitern;
  const anrufe = mitSpeicher(
    () =>
      new Promise((_, abgelehnt) => {
        scheitern = abgelehnt;
      }),
  );
  const unbehandelt = [];
  const merken = (grund) => unbehandelt.push(grund);
  process.on("unhandledRejection", merken);
  t.after(() => process.off("unhandledRejection", merken));

  const warten = anrufe.addTranscript(ANRUF, "agent", "Hallo");
  mock.timers.tick(FRIST_MS);
  await warten;
  scheitern(undefined);
  await offeneArbeitAbwarten();
  await new Promise((fertig) => setImmediate(fertig));
  assert.deepEqual(unbehandelt, []);
});
