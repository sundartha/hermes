import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";

const ANRUF = "call_rueckfrage_1";

const RUECKFRAGE = [
  ["ackConsult", [ANRUF, { eventId: "c0" }], { outcome: "accepted" }],
  ["answerConsult", [ANRUF, { eventId: "c0", facts: ["Freitag"] }], { outcome: "accepted", mergedFacts: 1 }],
  ["emitConsult", [ANRUF, ["Passt Freitag?"]], { id: ANRUF }],
  ["advanceInCallConsult", [ANRUF, { nowMs: 5, waitMs: 6, openMs: 7 }], "hold"],
  ["noteConsultPoll", [ANRUF], undefined],
  ["markConsultAskDelivered", [ANRUF, "c0"], undefined],
  ["takeLateOpeningAnswer", [ANRUF], { facts: ["Meldung A"] }],
  ["claimOpeningWait", [ANRUF], "c0"],
  ["pendingConsult", [ANRUF, "c-1"], { id: "c0", questions: ["Frage"] }],
  ["timeOutStagedConsult", [ANRUF, { consultId: "c0", reason: "stufe", nowMs: 9, stageMs: 3 }], undefined],
];

const RECHERCHE = [
  ["addLookupFacts", [ANRUF, ["Fakt eins"]], 1],
  ["finishCallLookup", [ANRUF, 2, { ok: true, factCount: 1, dauerMs: 40 }], undefined],
];

function attrappe(tabelle) {
  const aufrufe = [];
  const speicher = {};
  for (const [name, , ergebnis] of tabelle) {
    speicher[name] = (...args) => {
      aufrufe.push([name, ...args]);
      return ergebnis;
    };
  }
  return { speicher, aufrufe };
}

for (const [bereich, tabelle] of [
  ["rueckfrage", RUECKFRAGE],
  ["recherche", RECHERCHE],
]) {
  test(`${bereich}: jede Bereichsfunktion liefert ein Promise mit Argumenten und Ergebnis der Speicherfunktion`, async () => {
    const { speicher, aufrufe } = attrappe(tabelle);
    const funktionen = speicherBereiche(speicher)[bereich];
    assert.deepEqual(Object.keys(funktionen), tabelle.map(([name]) => name));
    for (const [name, args, ergebnis] of tabelle) {
      const antwort = funktionen[name](...args);
      assert.ok(antwort instanceof Promise, name);
      assert.deepEqual(await antwort, ergebnis, name);
    }
    assert.deepEqual(aufrufe, tabelle.map(([name, args]) => [name, ...args]));
  });

  test(`${bereich}: Speicherfunktionen werden erst beim Aufruf gelesen`, async () => {
    const { speicher } = attrappe(tabelle);
    const funktionen = speicherBereiche(speicher)[bereich];
    const [name, args] = tabelle[0];
    speicher[name] = () => "spaet";
    assert.equal(await funktionen[name](...args), "spaet");
  });

  test(`${bereich}: ein Wurf der Speicherfunktion wird zur Ablehnung`, async () => {
    const { speicher } = attrappe(tabelle);
    const funktionen = speicherBereiche(speicher)[bereich];
    const [name, args] = tabelle[0];
    speicher[name] = () => {
      throw new Error("kaputt");
    };
    await assert.rejects(funktionen[name](...args), /kaputt/);
  });
}

const VERWAIST_EINGABE = { nowMs: Date.parse("2026-12-08T10:00:00.000Z"), openMs: 3_600_000 };

function zustandMitRueckfrage(status) {
  return {
    calls: [
      {
        id: ANRUF,
        status: "active",
        answeredAt: "2026-12-08T09:40:00.000Z",
        consults: [{ id: "c0", seq: 0, questions: ["Passt Freitag?"], status, askedAt: "2026-12-08T09:50:00.000Z", answeredAt: null, answeredFacts: 0 }],
      },
    ],
  };
}

function speicherOhneVerfallen(zustand) {
  const aufrufe = [];
  const speicher = {
    load: () => zustand,
    save: () => aufrufe.push(["save"]),
    leseCall: async (callId) => aufrufe.push(["leseCall", callId]),
  };
  return { speicher, aufrufe };
}

test("rueckfrageAbschluss: verwaisteSchliessen schliesst ueber expireOpenConsults des Speichers mit Anruf und Eingabe, ohne den Zustand zu laden oder zu speichern", async () => {
  const aufrufe = [];
  const speicher = {
    expireOpenConsults: async (...args) => aufrufe.push(["expireOpenConsults", ...args]),
    load: () => {
      aufrufe.push(["load"]);
      return { calls: [] };
    },
    save: () => aufrufe.push(["save"]),
  };

  await speicherBereiche(speicher).rueckfrageAbschluss.verwaisteSchliessen(ANRUF, VERWAIST_EINGABE);

  assert.deepEqual(aufrufe, [["expireOpenConsults", ANRUF, VERWAIST_EINGABE]], "verwaisteSchliessen geht nur ueber expireOpenConsults des Speichers");
});

test("rueckfrageAbschluss: ohne expireOpenConsults liest verwaisteSchliessen den Anruf, laesst die offene Rueckfrage verwaist verfallen und speichert genau einmal", async () => {
  const zustand = zustandMitRueckfrage("open");
  const { speicher, aufrufe } = speicherOhneVerfallen(zustand);

  await speicherBereiche(speicher).rueckfrageAbschluss.verwaisteSchliessen(ANRUF, VERWAIST_EINGABE);

  assert.deepEqual(aufrufe, [["leseCall", ANRUF], ["save"]]);
  const [rueckfrage] = zustand.calls[0].consults;
  assert.equal(rueckfrage.status, "expired");
  assert.ok(rueckfrage.orphanedAt);
});

test("rueckfrageAbschluss: ohne expireOpenConsults und ohne offene Rueckfrage speichert verwaisteSchliessen nicht", async () => {
  const { speicher, aufrufe } = speicherOhneVerfallen(zustandMitRueckfrage("answered"));
  delete speicher.leseCall;

  await speicherBereiche(speicher).rueckfrageAbschluss.verwaisteSchliessen(ANRUF, VERWAIST_EINGABE);

  assert.deepEqual(aufrufe, [], "ohne Aenderung wird nichts gespeichert");
});
