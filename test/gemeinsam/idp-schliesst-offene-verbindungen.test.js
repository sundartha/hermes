import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";

import { startIdp } from "../helpers.js";
import { abrufMitFrist, mitAntwortfrist } from "./antwortfrist.mjs";

const SCHLIESSEN_FRIST_MS = 2_000;
const TEST_FRIST_MS = 30_000;
const METADATENPFAD = "/.well-known/openid-configuration";

function portVon(idp) {
  return Number(new URL(idp.issuer).port);
}

async function offeneVerbindung(idp) {
  const verbindung = net.connect(portVon(idp), "127.0.0.1");
  verbindung.on("error", () => {});
  await once(verbindung, "connect");
  return verbindung;
}

function schliessenInFrist(idp) {
  const frist = AbortSignal.timeout(SCHLIESSEN_FRIST_MS);
  const fristAbgelaufen = new Promise((fertig) => frist.addEventListener("abort", () => fertig("frist abgelaufen")));
  return Promise.race([idp.close().then(() => "geschlossen"), fristAbgelaufen]);
}

function verbindungsversuch(idp) {
  return new Promise((fertig) => {
    const versuch = net.connect(portVon(idp), "127.0.0.1");
    versuch.once("connect", () => {
      versuch.destroy();
      fertig("angenommen");
    });
    versuch.once("error", (fehler) => fertig(fehler.code));
  });
}

test("startIdp: eine rohe TCP-Verbindung ohne Anfrage hält close() nicht auf, danach ist der Port zu", { timeout: TEST_FRIST_MS }, async (t) => {
  const idp = await startIdp();
  const verbindung = await offeneVerbindung(idp);
  t.after(() => verbindung.destroy());

  const ergebnis = await schliessenInFrist(idp);

  assert.equal(ergebnis, "geschlossen", "close() ist trotz offener Verbindung ohne Anfrage in unter 2 s fertig");
  assert.equal(await verbindungsversuch(idp), "ECONNREFUSED", "nach close() nimmt der Port keine Verbindung mehr an");
});

test("startIdp: eine halb geschickte Anfrage hält close() nicht auf, danach ist der Port zu", { timeout: TEST_FRIST_MS }, async (t) => {
  const idp = await startIdp();
  const verbindung = await offeneVerbindung(idp);
  t.after(() => verbindung.destroy());
  verbindung.write(`GET ${METADATENPFAD} HTTP/1.1\r\nHost: 127.0.0.1\r\n`);

  const ergebnis = await schliessenInFrist(idp);

  assert.equal(ergebnis, "geschlossen", "close() ist trotz halb geschickter Anfrage in unter 2 s fertig");
  assert.equal(await verbindungsversuch(idp), "ECONNREFUSED", "nach close() nimmt der Port keine Verbindung mehr an");
});

test("startIdp: eine untätige Keep-Alive-Verbindung nach fertiger Anfrage hält close() nicht auf", { timeout: TEST_FRIST_MS }, async (t) => {
  const idp = await startIdp();
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const anfrage = mitAntwortfrist(http.get(`${idp.issuer}${METADATENPFAD}`, { agent }));
  const [antwort] = await once(anfrage, "response");
  antwort.resume();
  await once(antwort, "end");

  const ergebnis = await schliessenInFrist(idp);

  assert.equal(ergebnis, "geschlossen", "close() ist bei untätiger Keep-Alive-Verbindung in unter 2 s fertig");
  assert.equal(await verbindungsversuch(idp), "ECONNREFUSED", "nach close() nimmt der Port keine Verbindung mehr an");
});

test("startIdp: ohne Client ist close() erst erfüllt, wenn der Port zu ist", { timeout: TEST_FRIST_MS }, async () => {
  const idp = await startIdp();

  const ergebnis = await schliessenInFrist(idp);

  assert.equal(ergebnis, "geschlossen", "close() ohne Client ist in unter 2 s fertig");
  assert.equal(await verbindungsversuch(idp), "ECONNREFUSED", "unmittelbar nach close() nimmt der Port keine Verbindung mehr an");
});

test("startIdp: ohne offene Verbindung liefert der Dienst Metadaten und Schlüssel wie bisher", { timeout: TEST_FRIST_MS }, async (t) => {
  const idp = await startIdp();
  t.after(idp.close);

  const metadaten = await (await abrufMitFrist(`${idp.issuer}${METADATENPFAD}`)).json();
  const schluessel = await (await abrufMitFrist(`${idp.issuer}/jwks`)).json();

  assert.deepEqual(metadaten, { issuer: idp.issuer, jwks_uri: `${idp.issuer}/jwks` });
  assert.equal(schluessel.keys.length, 1);
  assert.equal(schluessel.keys[0].alg, "RS256");
});
