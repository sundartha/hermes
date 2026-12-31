import assert from "node:assert/strict";
import test from "node:test";

import { leseWebsite } from "../../scripts/last/website-dateien.mjs";
import { fuelleZwischenspeicher } from "../../scripts/last/zwischenspeicher.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { erfundeneWebsite } from "./erfundene-website.js";
import { ohneDocker } from "./nachbau-hilfe.js";
import { mitVerteiler, nachgestellterServer } from "./verteiler-welt.js";

const ZEITGRENZE_MS = 120_000;
const UNVERAENDERLICH = "public, max-age=31536000, immutable";
const UNVERAENDERLICHE_DATEIEN = Object.freeze(["/_astro/bezahlen.js", "/_astro/gemeinsam.css", "/_astro/konto.js"]);
const MARKE = '"erfundene-marke"';

function liefereUnveraenderlich({ anfrage, antwort }) {
  antwort.writeHead(200, { "cache-control": UNVERAENDERLICH }).end(`Inhalt von ${anfrage.url}`);
}

async function rufeAuf(adresse, kopf = {}) {
  const antwort = await abrufMitFrist(adresse, { headers: kopf });
  return { status: antwort.status, inhalt: await antwort.text() };
}

const pfadeBei = (server) => server.flatMap(({ aufrufe }) => aufrufe.map(({ pfad }) => pfad)).sort();

test("Zwischenspeicher im Nachbau: nach dem Abruf vor der Last laden 20 Käufer gleichzeitig alle Dateien unter /_astro/, und Hermes bekommt dafür keine Anfrage mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = [await nachgestellterServer(t, liefereUnveraenderlich), await nachgestellterServer(t, liefereUnveraenderlich)];
  await mitVerteiler(t, server, async (adresse) => {
    const gespeichert = await fuelleZwischenspeicher({ hermes: adresse, website: leseWebsite(erfundeneWebsite()), signal: t.signal });
    assert.equal(gespeichert, 3, "für das Ergebnis zählen die Dateien, die der Zwischenspeicher wirklich ausliefert");
    assert.deepEqual(pfadeBei(server), UNVERAENDERLICHE_DATEIEN, "der Abruf vor der Last holt jede Datei unter /_astro/ einmal und sonst nichts");

    const abrufe = Array.from({ length: 20 }, () => UNVERAENDERLICHE_DATEIEN).flat();
    const antworten = await Promise.all(abrufe.map((datei) => rufeAuf(`${adresse}${datei}`)));

    assert.deepEqual(antworten, abrufe.map((datei) => ({ status: 200, inhalt: `Inhalt von ${datei}` })), "jeder Käufer bekommt jede Datei vollständig");
    assert.deepEqual(pfadeBei(server), UNVERAENDERLICHE_DATEIEN, "bei Hermes kommt keine weitere Anfrage an");
  });
});

const aufrufeVon = (server, gesucht) => pfadeBei(server).filter((pfad) => pfad === gesucht).length;

test("Zwischenspeicher im Nachbau: was nicht unter /_astro/ liegt, erreicht Hermes bei jedem Aufruf, auch wenn die Antwort als haltbar gilt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = [await nachgestellterServer(t, liefereUnveraenderlich)];
  await mitVerteiler(t, server, async (adresse) => {
    for (const pfad of ["/app/", "/api/self-service/state", "/assets/schrift.woff2", "/favicon.svg"]) {
      await t.test(`${pfad} kommt bei drei Aufrufen dreimal an`, async () => {
        for (let aufruf = 1; aufruf <= 3; aufruf += 1) await rufeAuf(`${adresse}${pfad}`);
        assert.equal(aufrufeVon(server, pfad), 3);
      });
    }
  });
});

test("Zwischenspeicher im Nachbau: fragt ein Käufer nach, ob sich die Schrift geändert hat, kommt seine Nachfrage bei Hermes an, und er bekommt 304", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = await nachgestellterServer(t, ({ anfrage, antwort }) => antwort.writeHead(anfrage.headers["if-none-match"] === MARKE ? 304 : 200, { etag: MARKE }).end());
  await mitVerteiler(t, [server], async (adresse) => {
    const { status } = await rufeAuf(`${adresse}/assets/schrift.woff2`, { "if-none-match": MARKE });
    assert.deepEqual({ status, nachfragen: server.aufrufe.map(({ kopf }) => kopf["if-none-match"]) }, { status: 304, nachfragen: [MARKE] });
  });
});

const NICHT_HALTBAR = Object.freeze([
  { fall: "ohne Cache-Control", datei: "/_astro/ohne-cache-control.js", status: 200, kopf: {} },
  { fall: "mit max-age=0", datei: "/_astro/max-age-0.js", status: 200, kopf: { "cache-control": "public, max-age=0" } },
  { fall: "mit no-store", datei: "/_astro/no-store.js", status: 200, kopf: { "cache-control": "no-store" } },
  { fall: "mit 404", datei: "/_astro/fehlt.js", status: 404, kopf: { "cache-control": "no-store" } },
]);

test("Zwischenspeicher im Nachbau: eine Datei unter /_astro/, die Hermes nicht als haltbar ausliefert, erreicht ihn bei jedem Aufruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const liefere = ({ anfrage, antwort }) => {
    const { status, kopf } = NICHT_HALTBAR.find(({ datei }) => datei === anfrage.url);
    antwort.writeHead(status, kopf).end("Inhalt");
  };
  const server = [await nachgestellterServer(t, liefere)];
  await mitVerteiler(t, server, async (adresse) => {
    for (const { fall, datei, status } of NICHT_HALTBAR) {
      await t.test(`antwortet Hermes ${fall}, kommen drei Aufrufe dreimal an`, async () => {
        const antworten = [];
        for (let aufruf = 1; aufruf <= 3; aufruf += 1) antworten.push((await rufeAuf(`${adresse}${datei}`)).status);
        assert.deepEqual({ antworten, beiHermes: aufrufeVon(server, datei) }, { antworten: [status, status, status], beiHermes: 3 });
      });
    }
  });
});

for (const { fall, antworte, genannt } of [
  { fall: "antwortet Hermes mit 503", antworte: ({ antwort }) => antwort.writeHead(503).end(), genannt: /\/_astro\/konto\.js.*\b503\b/ },
  { fall: "bricht die Verbindung ab", antworte: ({ anfrage }) => anfrage.socket.destroy(), genannt: /\/_astro\/konto\.js/ },
]) {
  test(`Abruf vor der Last: ${fall}, scheitert er und nennt die Datei und den Grund`, async (t) => {
    const website = leseWebsite(erfundeneWebsite());
    const hermes = await nachgestellterServer(t, (aufruf) => (aufruf.anfrage.url === "/_astro/konto.js" ? antworte(aufruf) : liefereUnveraenderlich(aufruf)));
    await assert.rejects(fuelleZwischenspeicher({ hermes: hermes.adresse, website, signal: t.signal }), { message: genannt });
  });
}

test("Abruf vor der Last: er gibt sich nicht als Käufer aus, damit er keine Bremse eines Käufers belastet", async (t) => {
  const hermes = await nachgestellterServer(t, liefereUnveraenderlich);
  await fuelleZwischenspeicher({ hermes: hermes.adresse, website: leseWebsite(erfundeneWebsite()), signal: t.signal });
  assert.deepEqual([...new Set(hermes.aufrufe.map(({ kopf }) => kopf["x-forwarded-for"]))], [undefined]);
});

test("Abruf vor der Last: liefert Hermes alle Dateien unter /_astro/ selbst aus, zählt keine als aus dem Zwischenspeicher geladen, und der Lauf geht weiter", async (t) => {
  const hermes = await nachgestellterServer(t, liefereUnveraenderlich);
  assert.equal(await fuelleZwischenspeicher({ hermes: hermes.adresse, website: leseWebsite(erfundeneWebsite()), signal: t.signal }), 0);
});

test("Zwischenspeicher im Nachbau: verliert eine von drei Dateien ihr Cache-Control, zählen nur die zwei anderen als aus dem Zwischenspeicher geladen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = [await nachgestellterServer(t, (aufruf) => (aufruf.anfrage.url === "/_astro/konto.js" ? aufruf.antwort.end("Inhalt") : liefereUnveraenderlich(aufruf)))];
  await mitVerteiler(t, server, async (adresse) => {
    assert.equal(await fuelleZwischenspeicher({ hermes: adresse, website: leseWebsite(erfundeneWebsite()), signal: t.signal }), 2);
  });
});
