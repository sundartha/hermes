import assert from "node:assert/strict";
import { test } from "node:test";

import { zellen } from "./lasttest-zusammenfassung-welt.js";
import { BLEIBT_BEI_ZWEI, CPU_BEIM_SCHRUMPFEN, CPU_IN_DEN_STUFEN } from "./skalieren-render.js";
import { laufeBisZumErgebnis, OFFENE_VERBINDUNGEN } from "./skalieren-welt.js";

const SPALTEN = ["Phase", "Anrufe je Minute", "Server", "CPU der Server", "CPU der Datenbank", "Verbindungen der Datenbank"];
const NICHT_LESBAR = () => Response.json({ message: "Server Error" }, { status: 500 });

function wertAus(seite, name) {
  const zeile = seite.split("\n").find((text) => text.startsWith(`${name}: `));
  assert.ok(zeile, `die Seite des Laufs hat eine Zeile „${name}: …“, war:\n${seite}`);
  return zeile.slice(name.length + 2);
}

function phasenAus(seite) {
  const zeilen = seite.split("\n");
  const kopf = zeilen.findIndex((zeile) => zeile.startsWith("|") && zellen(zeile)[0] === "Phase");
  assert.ok(kopf >= 0, `die Seite des Laufs hat eine Tabelle mit den Spalten ${SPALTEN.join(", ")}, war:\n${seite}`);
  const ende = zeilen.findIndex((zeile, stelle) => stelle > kopf && !zeile.startsWith("|"));
  return { spalten: zellen(zeilen[kopf]), phasen: zeilen.slice(kopf + 2, ende < 0 ? undefined : ende).map(zellen) };
}

test("Bericht zu „skalieren“: wächst Staging in Minute 2 auf drei Server und schrumpft in Minute 17 wieder, nennt die Seite des Laufs jeden Wechsel mit seiner Minute", async (t) => {
  const { seite } = await laufeBisZumErgebnis(t);
  assert.equal(wertAus(seite, "Wechsel der Serverzahl"), "2 ab Minute 0, 3 ab Minute 2, 2 ab Minute 17");
});

test("Bericht zu „skalieren“: bekommen zwei neue Server 40 s und 60 s nach ihrem Start Aufrufe, nennt die Seite im Durchschnitt 50 s", async (t) => {
  const server = ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 4);
  const { seite } = await laufeBisZumErgebnis(t, { server, antwortetNachS: { 2: 40, 3: 60 } });
  assert.equal(wertAus(seite, "Zeit bis zum ersten Aufruf eines neuen Servers"), "50 s");
});

test("Bericht zu „skalieren“: bekommt ein neuer Server nie einen Aufruf, nennt die Seite ihn, und er zählt nicht in den Durchschnitt", async (t) => {
  const server = ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 4);
  const { seite } = await laufeBisZumErgebnis(t, { server, antwortetNachS: { 2: 40, 3: Infinity } });
  assert.match(wertAus(seite, "Zeit bis zum ersten Aufruf eines neuen Servers"), /^40 s \(nie geantwortet: srv-\S*-render-3\)$/);
});

test("Bericht zu „skalieren“: die Seite nennt je Stufe und für die Schrumpfphase Anrufe je Minute, Server, CPU der Server und CPU und Verbindungen der Datenbank", async (t) => {
  const { seite } = await laufeBisZumErgebnis(t, { datenbankProzent: 85, beimSchrumpfen: { k6: { kundenwege: { bestandskunden: 660, neukunden: 0 } } } });
  const { spalten, phasen } = phasenAus(seite);
  assert.deepEqual(spalten, SPALTEN);
  const inDenStufen = [`${CPU_IN_DEN_STUFEN} %`, "85 %", String(OFFENE_VERBINDUNGEN)];
  assert.deepEqual(phasen, [
    ["Stufe 1", "100", "2, 3", ...inDenStufen],
    ["Stufe 2", "100", "3", ...inDenStufen],
    ["Schrumpfphase", "30", "3, 2", `${CPU_BEIM_SCHRUMPFEN} %`, "85 %", String(OFFENE_VERBINDUNGEN)],
  ]);
});

for (const [datenbankProzent, erwartet] of [
  [60, "3 (4 Server nicht gemessen)"],
  [85, "keine (bei 3 Servern erreicht die Datenbank 85 %)"],
]) {
  test(`Bericht zu „skalieren“: liegt die Datenbank mit drei Servern bei ${datenbankProzent} %, nennt die Seite als höchste Serverzahl mit Luft „${erwartet}“ und für welche Größe der Datenbank das gilt`, async (t) => {
    const { seite } = await laufeBisZumErgebnis(t, { datenbankProzent });
    assert.equal(wertAus(seite, "Höchste Serverzahl, die der Datenbank noch Luft lässt"), erwartet);
    const groesse = wertAus(seite, "Größe der Datenbank");
    assert.match(groesse, /basic\\?_1gb/, "der Plan von Staging");
    assert.match(groesse, /\b0[.,]5 CPU\b/, "die CPU der Datenbank von Staging");
    assert.match(groesse, /Produktion.*\b1 CPU\b.*52733472583/, "die CPU der Datenbank der Produktion bei ihrem Lauf");
  });
}

test("Bericht zu „skalieren“: ist Staging nicht gewachsen, nennt die Seite das statt einer Zeit, und die Tabelle hat keine Schrumpfphase", async (t) => {
  const { seite } = await laufeBisZumErgebnis(t, { server: BLEIBT_BEI_ZWEI });
  assert.equal(wertAus(seite, "Wechsel der Serverzahl"), "2 ab Minute 0");
  assert.equal(wertAus(seite, "Zeit bis zum ersten Aufruf eines neuen Servers"), "kein neuer Server");
  assert.deepEqual(phasenAus(seite).phasen.map(([phase]) => phase), ["Stufe 1", "Stufe 2", "Stufe 3", "Stufe 4", "Stufe 5", "Stufe 6"]);
});

test("Bericht zu „skalieren“: gibt Render die laufenden Server nie heraus, ist der Lauf rot, und Wechsel, Zeit und Server der Stufe heißen „nicht gemessen“", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { instanzenStoerung: NICHT_LESBAR });
  assert.deepEqual(urteil, { gruen: false, gruende: ["Zahl der Server nicht gemessen"] });
  assert.equal(wertAus(seite, "Wechsel der Serverzahl"), "nicht gemessen");
  assert.equal(wertAus(seite, "Zeit bis zum ersten Aufruf eines neuen Servers"), "nicht gemessen");
  assert.deepEqual(phasenAus(seite).phasen.map(([phase, , server]) => [phase, server]), [["Stufe 1", "nicht gemessen"]]);
});
