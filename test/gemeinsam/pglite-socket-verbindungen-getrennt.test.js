import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { test } from "node:test";

import { neuePglite, pgliteSocketServerMitVerbindungen } from "../pglite-helfer.js";

const PROTOKOLL_3 = 196608;
const LAENGE_BYTES = 4;
const TEST_FRIST_MS = 30_000;
const ANFRAGE = "Q".charCodeAt(0);

function nachricht(typ, ...teile) {
  const inhalt = Buffer.concat(teile);
  const kopf = Buffer.alloc(LAENGE_BYTES + 1);
  kopf.write(typ, 0, "latin1");
  kopf.writeInt32BE(inhalt.length + LAENGE_BYTES, 1);
  return Buffer.concat([kopf, inhalt]);
}

function zahl16(wert) {
  const puffer = Buffer.alloc(2);
  puffer.writeInt16BE(wert);
  return puffer;
}

function zahl32(wert) {
  const puffer = Buffer.alloc(LAENGE_BYTES);
  puffer.writeInt32BE(wert);
  return puffer;
}

const text = (wert) => Buffer.from(`${wert}\0`);

function startNachricht() {
  const inhalt = Buffer.concat([zahl32(PROTOKOLL_3), text("user"), text("postgres"), text("database"), text("postgres"), Buffer.from([0])]);
  return Buffer.concat([zahl32(inhalt.length + LAENGE_BYTES), inhalt]);
}

const parse = (sql) => nachricht("P", text(""), text(sql), zahl16(0));
const bind = () => nachricht("B", text(""), text(""), zahl16(0), zahl16(0), zahl16(0));
const ausfuehren = () => nachricht("E", text(""), zahl32(0));
const sync = () => nachricht("S");
const einfach = (sql) => nachricht("Q", text(sql));

function lauscher(socket) {
  const typen = [];
  const dazu = [];
  let rest = Buffer.alloc(0);
  socket.on("data", (stueck) => {
    rest = Buffer.concat([rest, stueck]);
    while (rest.length > LAENGE_BYTES && rest.length >= 1 + rest.readInt32BE(1)) {
      const laenge = 1 + rest.readInt32BE(1);
      typen.push({ typ: String.fromCharCode(rest[0]), inhalt: rest.subarray(LAENGE_BYTES + 1, laenge) });
      rest = rest.subarray(laenge);
    }
    for (const pruefen of dazu.splice(0)) pruefen();
  });
  return {
    typen: () => typen.map((eintrag) => eintrag.typ).join(""),
    eintraege: () => typen,
    abwarten: (bedingung) =>
      new Promise((fertig) => {
        const pruefen = () => (bedingung(typen) ? fertig() : dazu.push(pruefen));
        pruefen();
      }),
    leeren: () => typen.splice(0),
  };
}

const zeilen = (liste) =>
  liste.filter((eintrag) => eintrag.typ === "D").map((eintrag) => eintrag.inhalt.subarray(LAENGE_BYTES + 2).toString());

const endet = (typ) => (liste) => liste.some((eintrag) => eintrag.typ === typ);

async function verbinden(server) {
  const socket = net.connect(server.port, "127.0.0.1");
  await once(socket, "connect");
  const mitschnitt = lauscher(socket);
  socket.write(startNachricht());
  await mitschnitt.abwarten(endet("Z"));
  mitschnitt.leeren();
  return { socket, mitschnitt };
}

test("pglite-socket-verbindungen-getrennt: eine einfache Anfrage einer zweiten Verbindung rutscht nicht in den Fehlerblock der ersten", { timeout: TEST_FRIST_MS }, async () => {
  const db = await neuePglite();
  const server = pgliteSocketServerMitVerbindungen(db, 2);
  const einreihen = server.queryQueue.enqueue.bind(server.queryQueue);
  let anfrageGesehen;
  const anfrageDa = new Promise((fertig) => {
    anfrageGesehen = fertig;
  });
  server.queryQueue.enqueue = (kennung, daten, beiDaten) => {
    if (daten[0] === ANFRAGE) anfrageGesehen();
    return einreihen(kennung, daten, beiDaten);
  };
  await server.start();
  const a = await verbinden(server);
  const b = await verbinden(server);
  try {
    a.socket.write(Buffer.concat([parse("SELECT 1/0"), bind(), ausfuehren()]));
    await a.mitschnitt.abwarten(endet("E"));
    b.socket.write(einfach("SELECT 1"));
    await anfrageDa;
    a.socket.write(sync());
    await a.mitschnitt.abwarten(endet("Z"));
    b.socket.write(einfach("SELECT 2"));
    await b.mitschnitt.abwarten((liste) => zeilen(liste).includes("2"));
    assert.doesNotMatch(a.mitschnitt.typen(), /[TDC]/);
    assert.deepEqual(zeilen(b.mitschnitt.eintraege()), ["1", "2"]);
  } finally {
    a.socket.destroy();
    b.socket.destroy();
    await server.stop();
  }
});

test("pglite-socket-verbindungen-getrennt: ein Fehler im erweiterten Ablauf liefert genau ein ReadyForQuery, das des Sync", { timeout: TEST_FRIST_MS }, async () => {
  const db = await neuePglite();
  const server = pgliteSocketServerMitVerbindungen(db, 1);
  await server.start();
  const a = await verbinden(server);
  try {
    a.socket.write(Buffer.concat([parse("SELECT 1/0"), bind(), ausfuehren(), sync()]));
    await a.mitschnitt.abwarten(endet("Z"));
    a.socket.write(einfach("SELECT 1"));
    await a.mitschnitt.abwarten((liste) => zeilen(liste).includes("1"));
    assert.equal(a.mitschnitt.typen().replaceAll("S", ""), "1EZTDCZ");
  } finally {
    a.socket.destroy();
    await server.stop();
  }
});

test("pglite-socket-verbindungen-getrennt: eine erweiterte Nachricht einer zweiten Verbindung wartet, bis die Transaktion der ersten endet, und das COMMIT der ersten kommt durch", { timeout: TEST_FRIST_MS }, async () => {
  const db = await neuePglite();
  const server = pgliteSocketServerMitVerbindungen(db, 2);
  await server.start();
  const a = await verbinden(server);
  const b = await verbinden(server);
  try {
    b.socket.write(einfach("BEGIN"));
    await b.mitschnitt.abwarten(endet("Z"));
    a.socket.write(Buffer.concat([parse("SELECT 7"), bind(), ausfuehren(), sync()]));
    b.socket.write(einfach("COMMIT"));
    await b.mitschnitt.abwarten((liste) => liste.filter((eintrag) => eintrag.typ === "Z").length === 2);
    await a.mitschnitt.abwarten(endet("Z"));
    assert.deepEqual(zeilen(a.mitschnitt.eintraege()), ["7"]);
  } finally {
    a.socket.destroy();
    b.socket.destroy();
    await server.stop();
  }
});
