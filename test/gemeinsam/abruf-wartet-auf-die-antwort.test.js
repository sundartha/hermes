import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import anfrageMitFrist from "./anfrage-mit-frist.mjs";

const ZEITGRENZE = { timeout: 30_000 };

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

function perHttp(ziel) {
  return new Promise((fertig, gescheitert) => {
    const anfrage = anfrageMitFrist(ziel, (antwort) => {
      let text = "";
      antwort.on("data", (teil) => (text += teil));
      antwort.on("end", () => fertig(text));
    });
    anfrage.on("error", gescheitert).end();
  });
}

test("anfrageMitFrist: schließt der Server eine ruhende Verbindung, während die nächste Anfrage schon unterwegs ist, bekommt der Test trotzdem seine Antwort", ZEITGRENZE, async (t) => {
  const schonBenutzt = new WeakSet();
  const schliessender = http.createServer((req, res) => {
    if (schonBenutzt.has(req.socket)) return req.socket.destroy();
    schonBenutzt.add(req.socket);
    return res.end("angekommen");
  });
  await new Promise((fertig) => schliessender.listen(0, "127.0.0.1", fertig));
  t.after(() => {
    schliessender.closeAllConnections();
    schliessender.close();
  });
  const adresse = `http://127.0.0.1:${schliessender.address().port}/`;
  const { hostname, port } = new URL(adresse);
  const antworten = [];
  for (const ziel of [adresse, adresse, { hostname, port }, { hostname, port }]) {
    antworten.push(await perHttp(ziel).catch((fehler) => `keine Antwort bekommen: ${fehler.message}`));
    await naechsteRunde();
  }
  assert.deepEqual(antworten, ["angekommen", "angekommen", "angekommen", "angekommen"]);
});
