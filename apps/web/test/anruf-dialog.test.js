import { test } from "node:test";
import assert from "node:assert/strict";

import { turnTimeLabel } from "../src/lib/api.js";
import { fillCallModal } from "../src/lib/render.js";
import { withLang } from "./lang-helper.js";

class FakeElement {
  constructor(tag) {
    this.tag = tag;
    this.className = "";
    this.textContent = "";
    this.children = [];
    this.hidden = false;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute() {}
  allText() {
    if (this.hidden) return "";
    return this.textContent + this.children.map((child) => child.allText()).join("");
  }
  find(name) {
    if (this.className.split(" ").includes(name)) return this;
    for (const child of this.children) {
      const hit = child.find(name);
      if (hit) return hit;
    }
    return undefined;
  }
}

const fakeDocument = { createElement: (tag) => new FakeElement(tag) };

const ROLLEN_IM_WECHSEL = ["agent", "caller"];
const ZEIT_A = "2026-06-23T09:00:05.000Z";
const ZEIT_B = "2026-06-23T09:01:10.000Z";
const ZEIT_C = "2026-06-23T09:02:30.000Z";
const IMPORTZEIT = "2026-06-23T09:04:00.000Z";
const IMPORT_UEBER_MINUTENGRENZE = ["2026-06-23T09:03:59.500Z", "2026-06-23T09:04:00.200Z", "2026-06-23T09:04:00.900Z"];
const KURZES_ECHTES_GESPRAECH = ["2026-06-23T09:00:05.000Z", "2026-06-23T09:00:20.000Z", "2026-06-23T09:00:40.000Z"];

function modalZiele() {
  return {
    directionEl: fakeDocument.createElement("span"),
    contactEl: fakeDocument.createElement("div"),
    summaryEl: fakeDocument.createElement("div"),
    transcriptEl: fakeDocument.createElement("div"),
  };
}

function beitrag(at, index) {
  return { role: ROLLEN_IM_WECHSEL[index % ROLLEN_IM_WECHSEL.length], text: `Beitrag ${index + 1}`, at };
}

function anrufMitDialog(zeiten, status = "active") {
  return { direction: "outbound", to: "+491", status, summary: "Termin bestaetigt", transcript: zeiten.map(beitrag) };
}

function blasen(ziele) {
  return ziele.transcriptEl.find("chat-log").children;
}

function feldJeBlase(ziele, klasse) {
  return blasen(ziele).map((blase) => blase.find(klasse)?.textContent ?? null);
}

function leerText(ziele) {
  return ziele.transcriptEl.find("call-modal__empty").textContent;
}

test("Dialog: alle Beitraege in Originalreihenfolge mit Sprecher Hermes/Other party und Uhrzeit, Summary oben", () => {
  const zeiten = [ZEIT_A, ZEIT_B, ZEIT_C];
  const ziele = modalZiele();
  fillCallModal(fakeDocument, ziele, anrufMitDialog(zeiten));
  assert.deepEqual(feldJeBlase(ziele, "chat-bubble__text"), ["Beitrag 1", "Beitrag 2", "Beitrag 3"]);
  assert.deepEqual(feldJeBlase(ziele, "chat-bubble__role"), ["Hermes", "Other party", "Hermes"]);
  assert.deepEqual(feldJeBlase(ziele, "chat-bubble__time"), zeiten.map((at) => turnTimeLabel({ at })));
  assert.equal(ziele.summaryEl.hidden, false);
  assert.ok(ziele.summaryEl.allText().includes("Termin bestaetigt"));
});

test("Dialog DE: Sprecher heissen Hermes und Gegenüber", () => {
  withLang("de", () => {
    const ziele = modalZiele();
    fillCallModal(fakeDocument, ziele, anrufMitDialog([ZEIT_A, ZEIT_B]));
    assert.deepEqual(feldJeBlase(ziele, "chat-bubble__role"), ["Hermes", "Gegenüber"]);
  });
});

test("Dialog: liegen alle Beitraege innerhalb von 2 Sekunden (nachtraeglicher Import), zeigt keiner eine Uhrzeit", () => {
  const gleich = modalZiele();
  fillCallModal(fakeDocument, gleich, anrufMitDialog([IMPORTZEIT, IMPORTZEIT, IMPORTZEIT]));
  assert.deepEqual(feldJeBlase(gleich, "chat-bubble__time"), [null, null, null]);

  const grenze = modalZiele();
  fillCallModal(fakeDocument, grenze, anrufMitDialog(IMPORT_UEBER_MINUTENGRENZE));
  assert.deepEqual(feldJeBlase(grenze, "chat-bubble__time"), [null, null, null]);
});

test("Dialog: ein echtes Gespraech innerhalb einer Minute behaelt seine Uhrzeiten", () => {
  const ziele = modalZiele();
  fillCallModal(fakeDocument, ziele, anrufMitDialog(KURZES_ECHTES_GESPRAECH));
  assert.deepEqual(
    feldJeBlase(ziele, "chat-bubble__time"),
    KURZES_ECHTES_GESPRAECH.map((at) => turnTimeLabel({ at })),
  );
});

test("Dialog: ein einzelner Beitrag behaelt seine Uhrzeit", () => {
  const ziele = modalZiele();
  fillCallModal(fakeDocument, ziele, anrufMitDialog([IMPORTZEIT]));
  assert.deepEqual(feldJeBlase(ziele, "chat-bubble__time"), [turnTimeLabel({ at: IMPORTZEIT })]);
});

test("Dialog: laufender Anruf ohne Beitraege sagt, dass das Gespraech noch laeuft, und verspricht keinen Verlauf nach dem Ende (#8555)", () => {
  const ziele = modalZiele();
  fillCallModal(fakeDocument, ziele, anrufMitDialog([], "active"));
  assert.match(leerText(ziele), /still running/);
  assert.doesNotMatch(leerText(ziele), /appears here after|after the call/, "nach dem Ende zeigt der Dialog keinen Verlauf");
  withLang("de", () => {
    const de = modalZiele();
    fillCallModal(fakeDocument, de, anrufMitDialog([], "active"));
    assert.match(leerText(de), /läuft noch/);
    assert.doesNotMatch(leerText(de), /erscheint nach|nach dem Gespräch/, "nach dem Ende zeigt der Dialog keinen Verlauf");
  });
});

const BEENDETE_STATUS = ["completed", "failed", "cancelled", "unbekannt"];

test("#8555 K5.3: beendeter Anruf hat keinen Abschnitt Gespraechsverlauf, auch wenn die Daten noch Beitraege tragen; die Zusammenfassung bleibt", () => {
  for (const status of BEENDETE_STATUS) {
    const ziele = modalZiele();
    fillCallModal(fakeDocument, ziele, anrufMitDialog([ZEIT_A, ZEIT_B], status));
    assert.equal(ziele.transcriptEl.hidden, true, `${status}: der Abschnitt ist verborgen`);
    assert.equal(ziele.transcriptEl.find("chat-log"), undefined, `${status}: keine Beitraege`);
    assert.equal(ziele.transcriptEl.find("call-modal__empty"), undefined, `${status}: kein Leertext`);
    assert.ok(ziele.summaryEl.allText().includes("Termin bestaetigt"), `${status}: die Zusammenfassung bleibt`);
  }
});

test("#8555 K5.2: derselbe Dialog zeigt den Abschnitt fuer einen laufenden Anruf wieder, nachdem er einen beendeten zeigte", () => {
  const ziele = modalZiele();
  fillCallModal(fakeDocument, ziele, anrufMitDialog([ZEIT_A], "completed"));
  fillCallModal(fakeDocument, ziele, anrufMitDialog([ZEIT_A, ZEIT_B]));
  assert.equal(ziele.transcriptEl.hidden, false);
  assert.deepEqual(feldJeBlase(ziele, "chat-bubble__text"), ["Beitrag 1", "Beitrag 2"]);
});
