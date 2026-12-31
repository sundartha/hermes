import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";

import { KEINE_TELEMETRIE, anfrageMessung, starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { konfigurationMit } from "./konfiguration-mit.js";

const TELEFONNUMMER = "4915112345678";
const BENUTZER = "123456";
const INSTANZ = "instanz-test";
const INSTANZ_MIT_EIGENEM_TEIL_JE_START = /^instanz-test\W.+$/;
const COMMIT = "abc1234";
const ERLAUBTE_LABELS = ["method", "route", "status_class"];
const EXPORT_INTERVALL_MS = "50";
const ZEITGRENZE_MS = 120_000;
const FREMDE_PFADE = 150;
const EXPORTE_JE_START = 3;

function startEmpfaenger(adresse = "127.0.0.1") {
  const empfangen = [];
  const ereignisse = new EventEmitter();
  const empfaenger = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      const eintrag = { url: req.url, anmeldung: req.headers.authorization, text: Buffer.concat(teile).toString("utf8") };
      empfangen.push(eintrag);
      ereignisse.emit("aenderung", "export");
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  return new Promise((resolve) => {
    empfaenger.listen(0, adresse, () => {
      const url = `http://${adresse}:${empfaenger.address().port}/otlp`;
      resolve({ url, empfangen, ereignisse, stop: () => new Promise((fertig) => empfaenger.close(fertig)) });
    });
  });
}

function warteAufExport(t, empfaenger, pruefung) {
  const letzter = () => empfaenger.empfangen.map((e) => JSON.parse(e.text)).findLast(pruefung);
  return warteBis(t, { quellen: [empfaenger.ereignisse] }, letzter);
}

const ANTWORTDAUER_METRIK = "hermes.http.server.duration";
const punkteVon = (export_) =>
  export_.resourceMetrics.flatMap((r) =>
    r.scopeMetrics.flatMap((s) => s.metrics.filter((m) => m.name === ANTWORTDAUER_METRIK).flatMap((m) => m.histogram?.dataPoints ?? [])),
  );
const attribute = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));

const absenderVon = ({ resourceMetrics: [{ resource }] }) => Object.fromEntries(resource.attributes.map((a) => [a.key, a.value.stringValue]));

const messUmgebung = (empfaenger) => ({
  METRIKEN_OTLP_URL: empfaenger.url,
  METRIKEN_OTLP_BENUTZER: BENUTZER,
  METRIKEN_OTLP_TOKEN: TOKEN,
  METRIKEN_INTERVALL_MS: EXPORT_INTERVALL_MS,
  RENDER_INSTANCE_ID: INSTANZ,
  RENDER_GIT_COMMIT: COMMIT,
});

const hatRoute = (route) => (export_) => punkteVon(export_).some((p) => attribute(p).route === route);
const gemesseneAnfragen = (export_) => punkteVon(export_).reduce((summe, p) => summe + Number(p.count), 0);

let geteilteMessung;

async function starteGeteilteMessung() {
  const empfaenger = await startEmpfaenger();
  try {
    const srv = await starteHermesAufTestdatenbank({ env: messUmgebung(empfaenger) });
    return { srv, empfaenger, gesendet: 0 };
  } catch (fehler) {
    await empfaenger.stop();
    throw fehler;
  }
}

async function mitGeteilterMessung(t, lauf) {
  geteilteMessung ??= starteGeteilteMessung();
  const messung = await geteilteMessung;
  const abruf = (pfad, optionen) => {
    messung.gesendet += 1;
    return abrufMitFrist(`${messung.srv.localUrl}${pfad}`, optionen);
  };
  const warteAufEigenenExport = (pruefung = () => true) =>
    warteAufExport(t, messung.empfaenger, (e) => gemesseneAnfragen(e) >= messung.gesendet && pruefung(e));
  return lauf({ empfaenger: messung.empfaenger, abruf, warteAufEigenenExport });
}

async function kennungenAusMehrerenExporten(t, { empfangen, ereignisse }) {
  await warteBis(t, { quellen: [ereignisse] }, () => empfangen.length >= EXPORTE_JE_START);
  return [...new Set(empfangen.map(({ text }) => absenderVon(JSON.parse(text))["service.instance.id"]))];
}

after(async () => {
  const messung = await geteilteMessung?.catch(() => null);
  if (!messung) return;
  await messung.srv.stop();
  await messung.empfaenger.stop();
});

test("Messwerte: der Export kommt mit Anmeldung am Pfad /v1/metrics an und nennt Dienst, Instanz und Version", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGeteilterMessung(t, async ({ empfaenger, abruf, warteAufEigenenExport }) => {
    await abruf("/healthz");
    const export_ = await warteAufEigenenExport(hatRoute("/healthz"));
    const [anfrage] = empfaenger.empfangen;
    assert.equal(anfrage.url, "/otlp/v1/metrics");
    assert.equal(anfrage.anmeldung, `Basic ${Buffer.from(`${BENUTZER}:${TOKEN}`).toString("base64")}`);
    const werte = absenderVon(export_);
    assert.equal(werte["service.name"], "hermes");
    assert.match(werte["service.instance.id"], INSTANZ_MIT_EIGENEM_TEIL_JE_START);
    assert.equal(werte["service.version"], COMMIT);
  });
});

test("Messwerte: startet Hermes am selben Ort neu, sendet jeder Start unter einer eigenen, gleichbleibenden Kennung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zweiterEmpfaenger = await startEmpfaenger();
  let zweiterStart;
  t.after(async () => {
    await zweiterStart?.stop();
    await zweiterEmpfaenger.stop();
  });
  zweiterStart = await starteHermesAufTestdatenbank({ env: messUmgebung(zweiterEmpfaenger) });
  await abrufMitFrist(`${zweiterStart.localUrl}/healthz`);
  await mitGeteilterMessung(t, async ({ empfaenger, abruf }) => {
    await abruf("/healthz");
    const erste = await kennungenAusMehrerenExporten(t, empfaenger);
    const zweite = await kennungenAusMehrerenExporten(t, zweiterEmpfaenger);
    assert.equal(erste.length, 1, `Der erste Start wechselt seine Kennung: ${erste}`);
    assert.equal(zweite.length, 1, `Der zweite Start wechselt seine Kennung: ${zweite}`);
    assert.notEqual(erste[0], zweite[0], `Beide Starts senden unter derselben Kennung ${erste[0]}`);
    for (const kennung of [...erste, ...zweite]) assert.match(kennung, INSTANZ_MIT_EIGENEM_TEIL_JE_START);
  });
});

test("Messwerte: nur erlaubte Labels, das Routenmuster steht statt des Pfads", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGeteilterMessung(t, async ({ abruf, warteAufEigenenExport }) => {
    await abruf("/healthz");
    await abruf("/api/calls/call_geheim");
    await abruf("/gibt-es-nicht", { method: "POST" });
    const export_ = await warteAufEigenenExport((e) => ["/healthz", "/api/calls/:id", "/gibt-es-nicht"].every((r) => hatRoute(r)(e)));
    const attributeAlle = punkteVon(export_).map(attribute);
    for (const eins of attributeAlle) assert.deepEqual(Object.keys(eins).sort(), ERLAUBTE_LABELS);
    const unbekannt = attributeAlle.find((a) => a.route === "/gibt-es-nicht");
    assert.equal(unbekannt.method, "POST");
    assert.equal(unbekannt.status_class, "4xx");
  });
});

test("Messwerte: eine Telefonnummer in Pfad, Anfrageparameter, Koerper oder Kopfzeile erscheint in keinem Export", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGeteilterMessung(t, async ({ empfaenger, abruf, warteAufEigenenExport }) => {
    await abruf(`/voice/+${TELEFONNUMMER}/status`);
    await abruf(`/voice/${TELEFONNUMMER}`, { method: "POST" });
    await abruf(`/api/calls/${TELEFONNUMMER}`);
    await abruf(`/api/calls/call_1?to=%2B${TELEFONNUMMER}`);
    await abruf("/api/plans", {
      method: "POST",
      headers: { "content-type": "application/json", referer: `https://beispiel.invalid/+${TELEFONNUMMER}` },
      body: JSON.stringify({ to: `+${TELEFONNUMMER}` }),
    });
    const export_ = await warteAufEigenenExport();
    for (const eintrag of empfaenger.empfangen) assert.ok(!eintrag.text.includes(TELEFONNUMMER), "keine Telefonnummer im Export");
    for (const route of ["/voice/:id/status", "/voice/:id", "/api/calls/:id"]) assert.ok(hatRoute(route)(export_), `${route} ist gemessen`);
    assert.ok(attributeDerRoute(export_, "/api/plans", "method").has("POST"), "POST /api/plans ist gemessen");
  });
});

test("Messwerte: Anfragen an 150 erfundene Pfade erzeugen keine eigenen Messreihen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGeteilterMessung(t, async ({ abruf, warteAufEigenenExport }) => {
    await abruf("/healthz");
    const vorher = punkteVon(await warteAufEigenenExport()).length;
    const pfade = ["/healthz", "/api/plans", "/.well-known/security.txt", "/api/calls/call_1", "/api/calls/call_2/cancel"];
    for (const pfad of pfade) await abruf(pfad);
    for (let nr = 0; nr < FREMDE_PFADE; nr += 1) {
      await abruf(`/voice/+49151${nr}/x${nr}`, { method: nr % 2 ? "GET" : "POST" });
    }
    const nachher = punkteVon(await warteAufEigenenExport()).length;
    assert.ok(nachher - vorher <= pfade.length + 2 * 2, `fremde Pfade bilden nur wenige Reihen, neu sind ${nachher - vorher}`);
  });
});

async function startVerbindungszaehler(t) {
  const verbindungen = [];
  const ereignisse = new EventEmitter();
  const zaehler = net.createServer((verbindung) => {
    verbindungen.push(verbindung.remotePort);
    ereignisse.emit("aenderung", "verbindung");
    verbindung.destroy();
  });
  await new Promise((lauscht) => zaehler.listen(0, "127.0.0.1", lauscht));
  return {
    port: zaehler.address().port,
    verbindungen,
    ersteVerbindung: () => warteBis(t, { quellen: [ereignisse] }, () => verbindungen.length > 0),
    stop: () => new Promise((fertig) => zaehler.close(fertig)),
  };
}

const FREMDER_HOST = "fremd.invalid";
const ADRESSEN_OHNE_EXPORT = [
  ["https mit Name und Passwort", "https://fremd:geheim@127.0.0.1:1/otlp"],
  ["https nur mit Passwort", "https://:geheim@127.0.0.1:1/otlp"],
  ["127.0.0.1 nur als Benutzername vor einem fremden Rechner", `http://127.0.0.1:1@${FREMDER_HOST}/otlp`],
  ["localhost nur als Benutzername vor einem fremden Rechner", `http://localhost:1@${FREMDER_HOST}/otlp`],
  ["http auf einen fremden Rechner", `http://${FREMDER_HOST}/otlp`],
  ["ohne Schema", "127.0.0.1:1/otlp"],
  ["ftp", "ftp://127.0.0.1:1/otlp"],
  ["unlesbar", "https://bei spiel.invalid/otlp"],
  ["leer", ""],
];

async function exportBleibtAus(einstellungen) {
  const telemetrie = await starteTelemetrie(einstellungen);
  try {
    assert.equal(telemetrie, KEINE_TELEMETRIE, "der Export ist an");
  } finally {
    await telemetrie.stoppe();
  }
}

for (const [fall, url] of ADRESSEN_OHNE_EXPORT) {
  test(`Export-Adresse ${fall}: der Export bleibt aus, ohne Fehler`, { timeout: ZEITGRENZE_MS }, () => exportBleibtAus({ url, token: TOKEN }));
}

test("Export-Adresse https ohne Benutzerangabe: der Export baut eine Verbindung auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zaehler = await startVerbindungszaehler(t);
  const telemetrie = await starteTelemetrie({ url: `https://127.0.0.1:${zaehler.port}/otlp`, token: TOKEN });
  t.after(() => zaehler.stop());
  assert.equal(telemetrie.aktiv, true, "der Export ist aus");
  messe(telemetrie);
  const letzterExport = telemetrie.stoppe();
  await zaehler.ersteVerbindung();
  await letzterExport;
});

test("Export-Adresse http://localhost ohne Benutzerangabe: der Messwert kommt an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lokal = await startEmpfaenger("localhost");
  const telemetrie = await starteTelemetrie({ url: lokal.url, token: TOKEN });
  t.after(async () => {
    await telemetrie.stoppe();
    await lokal.stop();
  });
  messe(telemetrie);
  await telemetrie.spuele();
  assert.equal(lokal.empfangen.length, 1);
});

const NANOSEKUNDEN_JE_MS = 1_000_000n;
const FESTE_WANDUHR_MS = 0;
const STANDARD_INTERVALL_MS = 60_000;
const UNTER_MINIMUM_INTERVALL_MS = 1;
const MINIMUM_INTERVALL_MS = 10;
const ADRESSE_MIT_SCHRAEGSTRICHEN = "///";
const ANMELDUNG_OHNE_BENUTZER = `Basic ${Buffer.from(`:${TOKEN}`).toString("base64")}`;

async function mitDirekterMessung(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

function gestellteUhr() {
  const uhr = { zaehlerNs: 0n };
  return {
    zeit: { hrtime: () => uhr.zaehlerNs, jetzt: () => FESTE_WANDUHR_MS },
    vorstellen: (ms) => (uhr.zaehlerNs += BigInt(ms) * NANOSEKUNDEN_JE_MS),
  };
}

function messe(telemetrie, { dauerMs = 0 } = {}) {
  const res = Object.assign(new EventEmitter(), { statusCode: 200 });
  const uhr = gestellteUhr();
  anfrageMessung(telemetrie, { zeit: uhr.zeit })({ method: "GET", route: { path: "/messung" } }, res, () => undefined);
  uhr.vorstellen(dauerMs);
  res.emit("close");
}

const attributeDerRoute = (export_, route, schluessel) =>
  new Set(punkteVon(export_).filter((p) => attribute(p).route === route).map((p) => attribute(p)[schluessel]));

test("Messwerte direkt: eine Antwort, die nach 30 ms schliesst, steht mit genau 30 ms im Export", async () => {
  await mitDirekterMessung(async ({ telemetrie, empfaenger }) => {
    messe(telemetrie, { dauerMs: 30 });
    await telemetrie.spuele();
    const [punkt] = punkteVon(JSON.parse(empfaenger.empfangen[0].text));
    assert.equal(punkt.sum, 30);
  });
});

test("Messwerte direkt: Standardwerte ohne Benutzer und Version, Adresse mit Schraegstrichen endet auf genau einen Pfad", async () => {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: `${empfaenger.url}${ADRESSE_MIT_SCHRAEGSTRICHEN}`, token: TOKEN });
  try {
    messe(telemetrie);
    await telemetrie.spuele();
    const [anfrage] = empfaenger.empfangen;
    assert.equal(anfrage.url, "/otlp/v1/metrics");
    assert.equal(anfrage.anmeldung, ANMELDUNG_OHNE_BENUTZER);
    const [{ resource }] = JSON.parse(anfrage.text).resourceMetrics;
    const version = resource.attributes.find((a) => a.key === "service.version");
    assert.equal(version.value.stringValue, "");
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
});

test("Messwerte direkt: mit https-Adresse aber ohne Token bleibt es bei KEINE_TELEMETRIE", async () => {
  assert.equal(await starteTelemetrie({ url: "https://127.0.0.1:1/otlp" }), KEINE_TELEMETRIE);
});

test("Messwerte direkt: ein Intervall unter dem Minimum oder keine Zahl faellt auf 60000 zurueck und steht in den Konfigurationsfehlern", async () => {
  const faelle = [
    [String(UNTER_MINIMUM_INTERVALL_MS), `Minimum ${MINIMUM_INTERVALL_MS}`, () => import("../../src/config.ts?telemetrie-unter-minimum")],
    ["abc", '"abc"', () => import("../../src/config.ts?telemetrie-keine-zahl")],
  ];
  for (const [wert, erwartet, ladeFrisch] of faelle) {
    const frisch = await konfigurationMit({ METRIKEN_INTERVALL_MS: wert }, ladeFrisch);
    assert.equal(frisch.config.telemetry.telemetryIntervalMs, STANDARD_INTERVALL_MS);
    const eintraege = frisch.configFatalErrors().filter((text) => text.includes("METRIKEN_INTERVALL_MS"));
    assert.equal(eintraege.length, 1);
    assert.ok(eintraege[0].includes(erwartet), eintraege[0]);
  }
});
