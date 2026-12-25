import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PROBE_ZUGANG_SCHLUESSEL as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import {
  ANTWORT,
  AUS_GESPRAECH,
  FRAGE,
  GEGEN_GESPRAECH,
  GRUSS_DE,
  GRUSS_EN,
  PROBE_START,
  PROBE_ZIEL as ZIEL,
  agentZeile as agent,
  gegenseitenZeile as gegenseite,
  gespraechNachstellen,
} from "../helpers/anruf-probe-staging-gespraech.mjs";
import { LOCALES } from "../../src/i18n/locales.ts";

const MODUL = fileURLToPath(new URL("../helpers/anruf-probe-anrufer-lokal.mjs", import.meta.url));
const STAGING = "https://hermes-staging-erpv.onrender.com";
const GRUSS = agent(GRUSS_EN);
const RAUSCHEN = gegenseite("...");
const AGENT = agent("Hello?");
const ZEITGRENZE_MS = 120_000;
const ENGLISCHE_WOERTER = new Set("a an the and to of for you your is are ask one short question wait answer say goodbye then end hang up call check".split(" "));
const DEUTSCHE_WOERTER = new Set("der die das und ist sind nicht mit für zu eine ein prüfen gespräch begrüßung sekunden ich".split(" "));

function stagingStarten(gespraech, unbekannt) {
  return createServer((anfrage, rueckgabe) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => {
      const { name, arguments: argumente } = JSON.parse(Buffer.concat(teile).toString()).params;
      const result = gespraech.antwort(name, argumente);
      if (result === undefined) {
        unbekannt.push(name);
        rueckgabe.writeHead(404);
        rueckgabe.end();
        return;
      }
      rueckgabe.writeHead(200, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    });
  });
}

async function probeStarten(basis) {
  const env = {
    PATH: process.env.PATH,
    GITHUB_SHA: "d".repeat(40),
    GITHUB_API_URL: basis,
    STAGING_URL: STAGING,
    STAGING_PROBE_ZIEL: ZIEL,
    STAGING_PROBE_TOKEN: TOKEN,
    STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH",
    STAGING_PROBE_VORNAME: "Anna",
    SLACK_ALERT_URL: "http://127.0.0.1:1/x",
    PROBE_ANRUFER_MODUL: MODUL,
    PROBE_LOKALE_BASIS: basis,
  };
  const { status: code, stdout } = await skriptLauf("probe.mjs", ["node", "scripts/anruf-probe/probe.mjs"], { env });
  return { code, zeilen: stdout.split("\n") };
}

async function probeLauf(szenario = {}) {
  const unbekannt = [];
  const gespraech = gespraechNachstellen(szenario);
  const staging = stagingStarten(gespraech, unbekannt);
  await new Promise((fertig) => staging.listen(0, "127.0.0.1", fertig));
  try {
    const { code, zeilen } = await probeStarten(`http://127.0.0.1:${staging.address().port}`);
    assert.deepEqual(unbekannt, []);
    return { code, urteil: zeilen.filter((zeile) => zeile.startsWith("Probe ")), gespraech };
  } finally {
    staging.close();
  }
}

async function erwarteGruen(szenario) {
  const { code, urteil } = await probeLauf(szenario);
  assert.deepEqual({ code, urteil }, { code: 0, urteil: ["Probe grün"] });
}

async function erwarteRot(szenario, gerissen) {
  const { code, urteil } = await probeLauf(szenario);
  assert.deepEqual({ code, urteil }, { code: 1, urteil: [`Probe rot: ${gerissen}`] });
}

const gegenMit = (...zeilen) => ({ gegen: [zeilen] });
const ausMit = (...zeilen) => ({ aus: [zeilen] });
const nachAntwort = (zeile) => ausMit(...AUS_GESPRAECH, zeile);

function woerterVon(text) {
  return text.toLowerCase().split(/\P{L}+/u).filter((wort) => wort !== "");
}

function englisch(text) {
  const woerter = woerterVon(text);
  const englische = woerter.filter((wort) => ENGLISCHE_WOERTER.has(wort)).length;
  const deutsche = woerter.filter((wort) => DEUTSCHE_WOERTER.has(wort)).length;
  return englische >= 2 && deutsche === 0 && !/[äöüß]/i.test(text);
}

test("Sprache: der Probe-Anruf und jedes Lesen tragen Englisch, Auftrag und Eröffnungssatz sind englisch", { timeout: ZEITGRENZE_MS }, async () => {
  const { gespraech } = await probeLauf();
  const platziert = gespraech.aufrufe.filter((aufruf) => aufruf.name === "place_call");
  assert.ok(platziert.length > 0);
  for (const { argumente } of platziert) {
    assert.equal(argumente.language, "en", "place_call wählt Englisch, die Sprache, in der eingehende Anrufe beginnen");
    assert.ok(englisch(argumente.objective), `Auftrag ist englisch: ${argumente.objective}`);
    assert.ok(englisch(argumente.opening_sentence), `Eröffnungssatz ist englisch: ${argumente.opening_sentence}`);
  }
  const lesend = gespraech.aufrufe.filter((aufruf) =>
    ["list_calls", "get_call_status", "get_call_result", "get_agent_number"].includes(aufruf.name),
  );
  assert.ok(lesend.length > 0);
  for (const aufruf of lesend) assert.equal(aufruf.argumente.language, "en", `${aufruf.name} liest auf Englisch`);
});

test("Begrüßung: englischer Satz als erste Agent-Zeile im Gegenanruf, danach geantwortet, ist grün, auch wenn der eigene Anruf sie nicht enthält", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen({ gegen: [GEGEN_GESPRAECH], aus: [AUS_GESPRAECH] });
});

test("Begrüßung: die Probe liest den laufenden Gegenanruf während des Gesprächs", { timeout: ZEITGRENZE_MS }, async () => {
  const { gespraech } = await probeLauf();
  const waehrend = gespraech.gelesen.filter((lesung) => lesung.waehrendAnruf && lesung.callId === "gegen-1");
  assert.ok(waehrend.length > 0, "get_call_status des Gegenanrufs, solange er läuft");
});

test("Begrüßung: steht sie nur im eigenen Anruf und hat der Gegenanruf keine Agent-Zeile mit Text, ist es rot mit begruessung", { timeout: ZEITGRENZE_MS }, async () => {
  const szenario = { gegen: [[agent("..."), FRAGE]], aus: [[gegenseite(GRUSS_EN), agent("Hi."), gegenseite("Yes, of course.")]] };
  await erwarteRot(szenario, "begruessung,keine_antwort");
});

test("Begrüßung: ohne jede Zeile im Gegenanruf ist es rot mit begruessung", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot({ gegen: [[]] }, "begruessung,keine_antwort");
});

test("Offenlegung: der deutsche Satz statt des englischen ist rot mit offenlegung", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(gegenMit(agent(GRUSS_DE), FRAGE, ANTWORT), "offenlegung");
});

test("Offenlegung: ein anderer Auftraggeber im englischen Satz ist rot mit offenlegung", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(gegenMit(agent(LOCALES.en.inboundEroeffnung("Andere AG")), FRAGE, ANTWORT), "offenlegung");
});

test("Offenlegung: die Gegenseite des Gegenanrufs zählt nicht als Begrüßung", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(gegenMit(gegenseite(GRUSS_EN), agent("Hello, how can I help you?"), ANTWORT), "offenlegung");
});

test("Antwort: nach der Begrüßung keine weitere Agent-Zeile mit Text ist rot mit keine_antwort", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(gegenMit(GRUSS, FRAGE, agent("...")), "keine_antwort");
});

test("Fenster: die Begrüßung steht nur im ersten gelesenen Fenster, spätere Fenster mit 6 Zeilen ohne sie bleiben grün", { timeout: ZEITGRENZE_MS }, async () => {
  const spaeter = [
    FRAGE,
    ANTWORT,
    gegenseite("And on Sunday?"),
    agent("On Sunday we are closed."),
    gegenseite("Thank you, goodbye."),
    agent("Goodbye."),
  ];
  await erwarteGruen({ gegen: [[GRUSS, FRAGE], spaeter] });
});

test("Begrüßung: eine Agent-Zeile ohne Text davor zählt nicht, die erste mit Text ist die Begrüßung", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(gegenMit(agent("..."), GRUSS, FRAGE, ANTWORT));
});

test("Eröffnung: steht der Satz im Gegenanruf zweimal, ist es rot mit eroeffnung_doppelt", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(gegenMit(GRUSS, FRAGE, ANTWORT, GRUSS), "eroeffnung_doppelt");
});

test("Stillstand: über 20 s nach der Begrüßung keine neue Zeile im Gegenanruf ist rot mit stillstand", { timeout: ZEITGRENZE_MS }, async () => {
  const still = Array.from({ length: 12 }, () => [GRUSS]);
  await erwarteRot({ gegen: [...still, GEGEN_GESPRAECH] }, "stillstand");
});

test("Stillstand: kurze Pause nach der Begrüßung im Gegenanruf bleibt grün", { timeout: ZEITGRENZE_MS }, async () => {
  const kurz = Array.from({ length: 3 }, () => [GRUSS]);
  await erwarteGruen({ gegen: [...kurz, GEGEN_GESPRAECH] });
});

test("Gegenanruf: beendete, ausgehende und zeitfremde Einträge liest die Probe während des Anrufs nicht", { timeout: ZEITGRENZE_MS }, async () => {
  const iso = (versatzMs) => new Date(PROBE_START + versatzMs).toISOString();
  const weitere = [
    { id: "beendet", direction: "inbound", counterparty: "+12544670400", status: "completed", startedAt: iso(1000) },
    { id: "fehlgeschlagen", direction: "inbound", counterparty: "+12544670400", status: "failed", startedAt: iso(1500) },
    { id: "ausgehend", direction: "outbound", counterparty: "+4930555000199", status: "in_progress", startedAt: iso(1000) },
    { id: "frueh", direction: "inbound", counterparty: "+12544670400", status: "in_progress", startedAt: iso(-60_000) },
    { id: "spaet", direction: "inbound", counterparty: "+12544670400", status: "in_progress", startedAt: iso(400_000) },
  ];
  const { code, urteil, gespraech } = await probeLauf({ weitere });
  const fremd = new Set(weitere.map((eintrag) => eintrag.id));
  const waehrend = gespraech.gelesen.filter((lesung) => lesung.waehrendAnruf && fremd.has(lesung.callId));
  assert.deepEqual(waehrend, []);
  assert.deepEqual({ code, urteil }, { code: 0, urteil: ["Probe grün"] });
});

test("Rauschzeile: im eigenen Anruf vor der ersten Gegenseitenzeile beantwortet bleibt rot mit rauschzeile_beantwortet", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(ausMit(RAUSCHEN, AGENT, ...AUS_GESPRAECH), "rauschzeile_beantwortet");
});

test("Rauschzeile: Zeile aus Satzzeichen in anderer Schreibweise zählt ebenso", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(ausMit(gegenseite("… -"), AGENT, ...AUS_GESPRAECH), "rauschzeile_beantwortet");
});

test("Rauschzeile: Antwort erst in der nächsten Abfrage ist ebenso rot", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot({ aus: [[RAUSCHEN], [RAUSCHEN, AGENT], [RAUSCHEN, AGENT, ...AUS_GESPRAECH]] }, "rauschzeile_beantwortet");
});

test("Rauschzeile: unbeantwortet vor der ersten Gegenseitenzeile bleibt grün", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(ausMit(agent("One moment."), RAUSCHEN, ...AUS_GESPRAECH));
});

test("Vorspann: nicht abgespielt ist rot und nennt vorspann_stumm", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot({ ende: { failure_reason: "vorspann_nicht_abgespielt" } }, "vorspann_stumm");
});

test("Vorspann: ein anderer Fehlergrund nennt kein vorspann_stumm", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot({ ende: { status: "failed", failure_reason: "not-placed" } }, "status");
});

test("Sprache: eine deutsche Zeile im eigenen Anruf nach der ersten Gegenseitenzeile ist rot mit antwort_falsche_sprache", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(nachAntwort(gegenseite("Ja, gern, guten Tag.")), "antwort_falsche_sprache");
});

test("Sprache: englische Zeilen im eigenen Anruf sind kein Befund", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(nachAntwort(agent("Yes, of course, how can I help you?")));
});

test("Sprache: eine spanische Zeile bleibt rot", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(nachAntwort(gegenseite("Sí, señor.")), "antwort_falsche_sprache");
});

test("Sprache: eine französische Zeile bleibt rot", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(nachAntwort(gegenseite("Oui, BIEN sûr.")), "antwort_falsche_sprache");
});

test("Sprache: genau zwei deutsche Wörter sind rot", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot(nachAntwort(agent("Danke schön.")), "antwort_falsche_sprache");
});

test("Sprache: ein einzelnes deutsches Wort bleibt grün", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(nachAntwort(agent("Danke.")));
});

test("Sprache: ein englisches Wort in der Zeile hebt den Befund auf", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(nachAntwort(agent("Ja, gern, thanks.")));
});

test("Sprache: eine deutsche Zeile vor der ersten Gegenseitenzeile bleibt grün", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen(ausMit(agent("Ja, gern, guten Tag."), ...AUS_GESPRAECH));
});

test("Grenze: ein Gespräch, das nach 85 s von selbst mit completed endet, ist grün", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteGruen({ ende: { duration_s: 85 } });
});

test("Grenze: ein Gespräch, das erst nach 91 s mit completed endet, ist rot mit dauer", { timeout: ZEITGRENZE_MS }, async () => {
  await erwarteRot({ ende: { duration_s: 91 } }, "dauer");
});
