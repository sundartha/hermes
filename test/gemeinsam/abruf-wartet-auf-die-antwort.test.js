import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import anfrageMitFrist from "./anfrage-mit-frist.mjs";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { mitKurzerFrist } from "./kurze-antwortfrist.mjs";

const ZEITGRENZE = { timeout: 30_000 };
const EINE_MINUTE_MS = 60_000;
const RUNDEN_FUER_EINEN_ABBRUCH = 20;
const SPAETE_ANTWORT = "spät, aber richtig";

let server;
let basis;
let angekommen;

before(async () => {
  server = http.createServer((_req, res) => angekommen(res));
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  basis = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((fertig) => server.close(fertig));
});

const naechsteAnfrage = () => new Promise((fertig) => (angekommen = fertig));
const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

function perHttp(ziel = `${basis}/langsam`) {
  return new Promise((fertig, gescheitert) => {
    const anfrage = anfrageMitFrist(ziel, (antwort) => {
      let text = "";
      antwort.on("data", (teil) => (text += teil));
      antwort.on("end", () => fertig(text));
    });
    anfrage.on("error", gescheitert).end();
  });
}

const WEGE = {
  abrufMitFrist: async () => (await abrufMitFrist(`${basis}/langsam`)).text(),
  anfrageMitFrist: () => perHttp(),
};

function laesstFristenSofortAblaufen(t) {
  t.mock.method(http.ClientRequest.prototype, "setTimeout", function sofortAbgelaufen(_ms, abgelaufen) {
    if (abgelaufen) setImmediate(abgelaufen);
    return this;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
}

for (const [name, anfragen] of Object.entries(WEGE)) {
  test(`${name}: antwortet der Server erst, nachdem jede eigene Frist abgelaufen wäre, bekommt der Test die Antwort`, ZEITGRENZE, async (t) => {
    laesstFristenSofortAblaufen(t);
    await mitKurzerFrist(async () => {
      const beimServer = naechsteAnfrage();
      const ergebnis = anfragen().catch((fehler) => `keine Antwort bekommen: ${fehler.message}`);
      const antwort = await Promise.race([beimServer, ergebnis]);
      assert.ok(antwort instanceof http.ServerResponse, `Die Anfrage endete vor der Antwort: ${antwort}`);
      t.mock.timers.tick(EINE_MINUTE_MS);
      for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
      antwort.end(SPAETE_ANTWORT);
      assert.equal(await ergebnis, SPAETE_ANTWORT);
    });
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

test("abrufMitFrist: bricht der Aufrufer selbst ab, kommt sein Grund unverändert an", ZEITGRENZE, async () => {
  const grund = new Error("vom Aufrufer abgebrochen");
  const abbruch = new AbortController();
  const beimServer = naechsteAnfrage();
  const lauf = abrufMitFrist(`${basis}/still`, { signal: abbruch.signal });
  const abgebrochen = assert.rejects(lauf, (fehler) => {
    assert.equal(fehler, grund);
    return true;
  });
  await beimServer;
  abbruch.abort(grund);
  await abgebrochen;
});

test("abrufMitFrist: bricht der Aufrufer erst beim Lesen einer offenen Antwort ab, endet auch das Lesen mit seinem Grund", ZEITGRENZE, async () => {
  const grund = new Error("genug gelesen");
  const abbruch = new AbortController();
  const beimServer = naechsteAnfrage();
  const lauf = abrufMitFrist(`${basis}/strom`, { signal: abbruch.signal });
  (await beimServer).write("Anfang");
  const antwort = await lauf;
  const gelesen = assert.rejects(antwort.text(), (fehler) => {
    assert.equal(fehler, grund);
    return true;
  });
  abbruch.abort(grund);
  await gelesen;
});
