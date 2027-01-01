import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { after, test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { anrufpause } from "../../tools/deploy-weg/deploy.mjs";
import { zielKenntAnrufpause } from "../../tools/deploy-weg/zurueckrollen.mjs";
import { NACHKONTROLLE_LAUF_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const SCHLAEFT = 503;
const AUFWACH_GRENZE_MINUTEN = 5;
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

async function produktionStarten({ schlaeftBisAbruf = 0 } = {}) {
  const anfragen = [];
  const stand = { an: false, healthzAbrufe: 0 };
  const antwort = createServer((anfrage, rueckgabe) => {
    const pfad = new URL(anfrage.url, "http://127.0.0.1").pathname;
    anfragen.push(`${anfrage.method} ${pfad}`);
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      let status = 404;
      let koerper = {};
      if (pfad === "/healthz") {
        stand.healthzAbrufe += 1;
        const wach = stand.healthzAbrufe > schlaeftBisAbruf;
        status = wach ? 200 : SCHLAEFT;
        koerper = wach ? { ok: true, commit: "a".repeat(40) } : {};
      }
      if (pfad === "/intern/anrufpause") {
        if (anfrage.method === "POST") stand.an = JSON.parse(Buffer.concat(teile).toString()).an;
        status = 200;
        koerper = { an: stand.an };
      }
      rueckgabe.writeHead(status, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify(koerper));
    });
  });
  server.push(antwort);
  await new Promise((fertig) => antwort.listen(0, "127.0.0.1", fertig));
  return { adresse: `http://127.0.0.1:${antwort.address().port}`, anfragen };
}

function testuhr() {
  const stand = { t: 0 };
  return {
    jetzt: () => stand.t,
    warten: async (ms) => {
      stand.t += ms;
    },
  };
}

async function pauseAnfordern(produktion) {
  const zeilen = [];
  const ergebnis = await anrufpause({
    einstellungen: {
      produktionUrl: produktion.adresse,
      deployToken: NACHKONTROLLE_LAUF_TOKEN,
      inActions: false,
    },
    an: true,
    uhr: testuhr(),
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
  });
  return { ergebnis, zeilen };
}

test("Anrufpause setzt und liest die Pause und fragt keine laufenden Anrufe ab", async () => {
  const { adresse, anfragen } = await produktionStarten();
  const zeilen = [];
  const ergebnis = await anrufpause({
    einstellungen: {
      produktionUrl: adresse,
      deployToken: NACHKONTROLLE_LAUF_TOKEN,
      inActions: false,
    },
    an: true,
    uhr: { jetzt: () => 0, warten: async () => {} },
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
  });
  assert.equal(ergebnis, true);
  assert.equal(anfragen.includes("POST /intern/anrufpause"), true);
  assert.equal(anfragen.includes("GET /intern/anrufpause"), true);
  assert.equal(anfragen.includes("GET /intern/anrufe-laufend"), false);
  assert.equal(
    zeilen.some((zeile) => zeile.includes("Anrufpause angefordert: HTTP 200")),
    true,
  );
  assert.equal(
    zeilen.some((zeile) => zeile.includes("Anrufpause in Produktion: ja")),
    true,
  );
  assert.equal(
    zeilen.some((zeile) => zeile.includes("Laufende Anrufe")),
    false,
  );
});

test("Anrufpause bei schlafender Produktion weckt sie, meldet frisch geweckt und setzt die Pause", async () => {
  const produktion = await produktionStarten({ schlaeftBisAbruf: 1 });
  const { ergebnis, zeilen } = await pauseAnfordern(produktion);
  assert.equal(ergebnis, true);
  assert.equal(zeilen.includes("Produktion hat geschlafen und ist frisch geweckt"), true);
  assert.equal(produktion.anfragen.includes("POST /intern/anrufpause"), true);
  assert.equal(
    zeilen.some((zeile) => zeile.includes("Anrufpause in Produktion: ja")),
    true,
  );
});

test("Anrufpause bei Produktion, die bis zur Zeitgrenze nicht aufwacht, endet rot und setzt keine Pause", async () => {
  const produktion = await produktionStarten({ schlaeftBisAbruf: Infinity });
  const { ergebnis, zeilen } = await pauseAnfordern(produktion);
  assert.equal(ergebnis, false);
  assert.equal(
    zeilen.includes(
      `Rot: Produktion ist im Schritt anrufpause nach ${AUFWACH_GRENZE_MINUTEN} Minuten nicht aufgewacht`,
    ),
    true,
  );
  assert.equal(produktion.anfragen.includes("POST /intern/anrufpause"), false);
});

test("Zurückrollen erkennt am heutigen Stand, dass er die Anrufpause kennt", async () => {
  assert.equal(await zielKenntAnrufpause({ commit: "HEAD", repoDir: resolve(import.meta.dirname, "../..") }), true);
});

test("Zurückrollen erkennt die Anrufpause an ihrer Adresse, egal in welcher Datei unter src sie steht", async (t) => {
  const repoDir = probeRepository(t, {
    "src/betrieb/routen/pause.ts": 'export const PFAD = "/intern/anrufpause";\n',
  });
  assert.equal(await zielKenntAnrufpause({ commit: "HEAD", repoDir }), true);
});

test("Zurückrollen meldet ein Ziel ohne Anrufpause, auch wenn ein neuerer Commit sie kennt", async (t) => {
  const repoDir = probeRepository(t, { "src/app.js": 'export const PFAD = "/healthz";\n' });
  const ziel = runIn(repoDir, "git", ["rev-parse", "HEAD"]).stdout.trim();
  writeFiles(repoDir, { "src/app.js": 'export const PFAD = "/intern/anrufpause";\n' });
  commitAll(repoDir, "Anrufpause");
  assert.equal(await zielKenntAnrufpause({ commit: ziel, repoDir }), false);
});

test("Zurückrollen meldet ein Ziel ohne Anrufpause, wenn nur die Anleitung sie erwähnt", async (t) => {
  const repoDir = probeRepository(t, {
    "src/app.js": 'export const PFAD = "/healthz";\n',
    "docs/RUNBOOK.md": "Notaus: POST /intern/anrufpause\n",
  });
  assert.equal(await zielKenntAnrufpause({ commit: "HEAD", repoDir }), false);
});
