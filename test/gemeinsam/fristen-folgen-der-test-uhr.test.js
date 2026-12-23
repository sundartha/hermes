import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { fristSignal, loescheWecker, loescheTakt, stelleTakt, stelleWecker, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const ECHTE_WARTEZEIT_MS = 60_000;
const KURZER_WECKER_MS = 20;
const WECKER_MS = 5000;
const WAEHLBEFEHL_FRIST_MS = 8000;
const SPRUNG_MS = 1000;

steuereTestUhr({ art: "anhalten" });

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });

function vergehtEchteZeit(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return () => t.mock.timers.tick(ECHTE_WARTEZEIT_MS);
}

function zaehler() {
  const z = { anzahl: 0 };
  z.rueckruf = () => {
    z.anzahl += 1;
  };
  return z;
}


async function abbruchAbwarten(signal) {
  const takt = stelleTakt(() => {}, 1000);
  try {
    if (!signal.aborted) await once(signal, "abort");
  } finally {
    loescheTakt(takt);
  }
}

test("fristen-folgen-der-test-uhr: ein Wecker bei angehaltener Uhr laeuft in echter Zeit nicht ab, sondern genau dann, wenn die Uhr seine Faelligkeit erreicht, und nur einmal", (t) => {
  const echteZeitVergeht = vergehtEchteZeit(t);
  const kurz = zaehler();
  const lang = zaehler();
  const kurzWecker = stelleWecker(kurz.rueckruf, KURZER_WECKER_MS);
  const wecker = stelleWecker(lang.rueckruf, WECKER_MS);
  try {
    echteZeitVergeht();
    assert.equal(kurz.anzahl, 0, `ein Wecker ueber ${KURZER_WECKER_MS} ms laeuft bei angehaltener Uhr auch nach ${ECHTE_WARTEZEIT_MS} ms echter Zeit nicht ab`);
    vorstellen(WECKER_MS - 1);
    assert.equal(lang.anzahl, 0, "1 ms vor der Faelligkeit auf der Test-Uhr ist der Wecker noch nicht abgelaufen");
    vorstellen(1);
    assert.equal(lang.anzahl, 1, "erreicht die Test-Uhr die Faelligkeit, laeuft der Wecker genau einmal ab");
    assert.equal(kurz.anzahl, 1, "der kuerzere Wecker ist beim Vorstellen ueber seine Faelligkeit hinaus ebenfalls abgelaufen");
    vorstellen(WECKER_MS);
    assert.equal(lang.anzahl, 1, "ein abgelaufener Wecker laeuft bei weiterem Vorstellen nicht noch einmal ab");
  } finally {
    loescheWecker(kurzWecker);
    loescheWecker(wecker);
  }
});

test("fristen-folgen-der-test-uhr: springt die Uhr ueber mehrere Wecker hinweg, laufen sie in der Reihenfolge ihrer Faelligkeit ab, bei gleicher Faelligkeit in der Reihenfolge des Stellens", () => {
  const reihenfolge = [];
  const wecker = [
    ["300", 300],
    ["100", 100],
    ["200-erster", 200],
    ["200-zweiter", 200],
  ].map(([name, ms]) => stelleWecker(() => reihenfolge.push(name), ms));
  try {
    vorstellen(SPRUNG_MS);
    assert.deepEqual(reihenfolge, ["100", "200-erster", "200-zweiter", "300"]);
  } finally {
    wecker.forEach(loescheWecker);
  }
});

test("fristen-folgen-der-test-uhr: ein geloeschter Wecker laeuft auch beim Vorstellen der Uhr nicht ab", () => {
  const z = zaehler();
  const wecker = stelleWecker(z.rueckruf, KURZER_WECKER_MS);
  loescheWecker(wecker);
  vorstellen(SPRUNG_MS);
  assert.equal(z.anzahl, 0);
});

test("fristen-folgen-der-test-uhr: loescheWecker ohne Wecker (undefined) wirft nicht und laesst gestellte Wecker unberuehrt", () => {
  const z = zaehler();
  const wecker = stelleWecker(z.rueckruf, KURZER_WECKER_MS);
  try {
    assert.doesNotThrow(() => loescheWecker(undefined), "Aufrufer loeschen einen nie gestellten Wecker mit undefined");
    vorstellen(SPRUNG_MS);
    assert.equal(z.anzahl, 1, "der gestellte Wecker laeuft trotzdem beim Vorstellen ab");
  } finally {
    loescheWecker(wecker);
  }
});

test("fristen-folgen-der-test-uhr: erneutes Anhalten der Uhr laesst keinen Wecker ablaufen, erst das Vorstellen bis zur Faelligkeit, und dann genau einmal", () => {
  const z = zaehler();
  const wecker = stelleWecker(z.rueckruf, WECKER_MS);
  try {
    steuereTestUhr({ art: "anhalten" });
    assert.equal(z.anzahl, 0, "Anhalten stellt die Uhr nicht vor und loest keinen Wecker aus");
    vorstellen(WECKER_MS);
    steuereTestUhr({ art: "anhalten" });
    assert.equal(z.anzahl, 1, "der Wecker laeuft beim Vorstellen genau einmal ab, ein weiteres Anhalten loest ihn nicht erneut aus");
  } finally {
    loescheWecker(wecker);
  }
});

test("fristen-folgen-der-test-uhr: ein schon beim Stellen faelliger Wecker (0 ms) laeuft auch bei angehaltener Uhr ohne Vorstellen ab, sonst haengt etwa ein sleep(0) nach einem 429 von Telnyx", { timeout: SPRUNG_MS }, async () => {
  await new Promise((abgelaufen) => stelleWecker(abgelaufen, 0));
});

test("fristen-folgen-der-test-uhr: der Wecker bei angehaltener Uhr laesst sich wie ein Timer mit unref() freigeben", () => {
  const z = zaehler();
  const wecker = stelleWecker(z.rueckruf, WECKER_MS);
  try {
    assert.doesNotThrow(() => wecker.unref(), "src/abschalten.js ruft unref() auf dem Rueckgabewert von stelleWecker auf");
  } finally {
    loescheWecker(wecker);
  }
});

test("fristen-folgen-der-test-uhr: eine Frist aus fristSignal laeuft bei angehaltener Uhr erst ab, wenn die Uhr sie erreicht, und meldet dann TimeoutError", (t) => {
  const echteZeitVergeht = vergehtEchteZeit(t);
  const signal = fristSignal(WAEHLBEFEHL_FRIST_MS);
  echteZeitVergeht();
  assert.equal(signal.aborted, false, "echte Zeit laesst die Frist bei angehaltener Uhr nicht ablaufen");
  vorstellen(WAEHLBEFEHL_FRIST_MS - 1);
  assert.equal(signal.aborted, false, "1 ms vor Ablauf auf der Test-Uhr ist die Frist noch offen");
  vorstellen(1);
  assert.equal(signal.aborted, true, "erreicht die Test-Uhr die Frist, ist das Signal abgebrochen");
  assert.equal(signal.reason?.name, "TimeoutError", "Aufrufer erkennen eine abgelaufene Frist am Namen TimeoutError");
});

test("fristen-folgen-der-test-uhr: eine Frist aus fristSignal mit 0 ms ist bei angehaltener Uhr kurz darauf ohne Vorstellen abgelaufen", { timeout: SPRUNG_MS }, async () => {
  const signal = fristSignal(0);
  await abbruchAbwarten(signal);
  assert.equal(signal.reason?.name, "TimeoutError");
});

test("fristen-folgen-der-test-uhr: ein fetch mit einer Frist aus fristSignal wird beim Vorstellen der Uhr mit TimeoutError abgelehnt", { timeout: WAEHLBEFEHL_FRIST_MS }, async () => {
  const server = http.createServer(() => {});
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  try {
    const angekommen = once(server, "request");
    const anfrage = fetch(`http://127.0.0.1:${server.address().port}/`, { signal: fristSignal(WAEHLBEFEHL_FRIST_MS) });
    await angekommen;
    vorstellen(WAEHLBEFEHL_FRIST_MS);
    await assert.rejects(anfrage, { name: "TimeoutError" }, "der haengende Abruf endet mit dem Vorstellen der Test-Uhr, nicht nach echter Zeit");
  } finally {
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
});
