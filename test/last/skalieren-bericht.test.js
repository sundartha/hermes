import assert from "node:assert/strict";
import { test } from "node:test";

import { hoechsteServerzahlMitLuft, zeitBisZumErstenAufruf } from "../../scripts/last/skalieren-bericht.mjs";

const NICHT_GEMESSEN = undefined;
const GESTARTET = 1_800_000_000_000;
const nachS = (sekunden) => GESTARTET + sekunden * 1000;

for (const [fall, stufen, erwartet] of [
  ["mit zwei, drei und vier Servern blieb die Datenbank unter 80 %", [[[2], 45], [[3], 62], [[4], 78]], "4"],
  ["mit drei Servern erreichte sie in einer von zwei Stufen 86 %", [[[2], 60], [[3], 72], [[3], 86]], "2 (bei 3 Servern erreicht die Datenbank 86 %)"],
  ["vier Server liefen in keiner Stufe", [[[2], 60], [[3], 70]], "3 (4 Server nicht gemessen)"],
  ["mit drei Servern ist ihre CPU nicht gemessen", [[[2], 60], [[3], NICHT_GEMESSEN]], "2 (3 Server nicht gemessen)"],
  ["sie lag bei 79,9 %", [[[4], 79.9]], "4"],
  ["sie erreichte genau 80 %", [[[4], 80]], "keine (bei 4 Servern erreicht die Datenbank 80 %)"],
  ["schon mit zwei Servern lag sie bei 81 %", [[[2], 81]], "keine (bei 2 Servern erreicht die Datenbank 81 %)"],
  ["ihre CPU ist nirgends gemessen", [[[2], NICHT_GEMESSEN]], "nicht gemessen"],
  ["in jeder Stufe wechselte die Zahl der Server", [[[2, 3], 60], [[3, 4], 70]], "nicht gemessen"],
  ["nur in der Stufe mit einem Wechsel lag sie bei 95 %", [[[2], 60], [[2, 3], 95], [[3], 70]], "3 (4 Server nicht gemessen)"],
]) {
  test(`Bericht zu „skalieren“, höchste Serverzahl mit Luft: ${fall}, also „${erwartet}“`, () => {
    assert.equal(hoechsteServerzahlMitLuft(stufen.map(([server, datenbankCpuProzent]) => ({ server, datenbankCpuProzent }))), erwartet);
  });
}

for (const [fall, server, erwartet] of [
  ["zwei neue Server antworten nach 40 s und 60 s", [["srv-3", 40], ["srv-4", 60]], "50 s"],
  ["einer antwortet nach 40 s, einer nie", [["srv-3", 40], ["srv-4", undefined]], "40 s (nie geantwortet: srv-4)"],
  ["der einzige neue Server antwortet nie", [["srv-3", undefined]], "nicht gemessen (nie geantwortet: srv-3)"],
  ["kein Server kam dazu", [], "kein neuer Server"],
]) {
  test(`Bericht zu „skalieren“, Zeit bis zum ersten Aufruf im Durchschnitt: ${fall}, also „${erwartet}“`, () => {
    const neue = server.map(([instanz, sekunden]) => ({ instanz, gestartet: GESTARTET, ersteAntwort: sekunden === undefined ? undefined : nachS(sekunden) }));
    assert.equal(zeitBisZumErstenAufruf(neue), erwartet);
  });
}
