import assert from "node:assert/strict";
import { test } from "node:test";

import { skriptLaufGegenPglite } from "../gemeinsam/skript-lauf-pg.js";
import { neuePglite } from "../pglite-helfer.js";

const FRIST_MS = 1500;
const SSL_ANFRAGE = "Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])";
const ZWEI_VERBINDUNGEN = `
const { hostname, port } = new URL(process.env.DATABASE_URL);
const antworten = [];
for (let i = 0; i < 2; i++) {
  const socket = require("node:net").connect({ host: hostname, port: Number(port) });
  socket.once("connect", () => socket.write(${SSL_ANFRAGE}));
  socket.once("data", (daten) => {
    antworten.push(String.fromCharCode(daten[0]));
    socket.destroy();
    if (antworten.length === 2) console.log("antworten=" + antworten.join(""));
  });
}`;

test("skript-lauf: hängt das Kind, bricht der Lauf mit Skript und bisheriger Ausgabe ab und gibt den Socket-Server frei", async () => {
  const db = await neuePglite();
  const beginn = Date.now();
  await assert.rejects(
    skriptLaufGegenPglite(db, ["-e", "console.log('hallo-haenger'); setInterval(() => {}, 1000)"], {}, FRIST_MS),
    (fehler) => /Skript -e nach 1500 ms abgebrochen \(SIGKILL\).*hallo-haenger/s.test(fehler.message),
  );
  assert.ok(Date.now() - beginn < FRIST_MS * 10);
});

test("skript-lauf: das Kind darf zwei Verbindungen zugleich zur Datenbank offen haben", async () => {
  const db = await neuePglite();
  const ergebnis = await skriptLaufGegenPglite(db, ["-e", ZWEI_VERBINDUNGEN]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /antworten=NN/);
});

test("skript-lauf: das Ende des Kindes liefert Status und Ausgabe", async () => {
  const db = await neuePglite();
  const ergebnis = await skriptLaufGegenPglite(db, ["-e", "console.log('fertig'); process.exit(3)"]);
  assert.equal(ergebnis.status, 3);
  assert.match(ergebnis.ausgabe, /fertig/);
});
