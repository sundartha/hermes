import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PROBE_ZUGANG_SCHLUESSEL as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const MODUL = fileURLToPath(new URL("../helpers/anruf-probe-anrufer-lokal.mjs", import.meta.url));
const STAGING = "https://hermes-staging-erpv.onrender.com";
const ZIEL = "+12722205602";
const START = Date.parse("2026-11-26T07:00:00.000Z");
const STIMMEN_SCHLUESSEL = "hermes/stimmen_anzahl";
const GRUSS_TEXT =
  "Hallo, hier ist der KI-Assistent von Probe GmbH. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?";
const gegenseite = (text) => ({ role: "counterparty", text });
const agent = (text) => ({ role: "agent", text });
const GRUSS = gegenseite(GRUSS_TEXT);
const RAUSCHEN = gegenseite("...");
const AGENT = agent("Guten Tag.");
const ANTWORT = gegenseite("Ja, gern.");
const ENGLISCH = agent("Yes, of course, how can I help you?");
const LAUF_FRIST_MS = 60_000;

function anrufStand(abweichung) {
  return {
    status: "completed",
    duration_s: 30,
    started_at: new Date(START).toISOString(),
    answered_at: new Date(START + 4000).toISOString(),
    last_transcript_lines: [],
    failure_reason: null,
    ...abweichung,
  };
}

function stagingNachstellen({ fenster, ende, unbekannt }) {
  const abfragen = new Map();
  let platziert = 0;
  const werkzeuge = {
    get_agent_number: () => ({ structuredContent: { number: ZIEL } }),
    list_calls: () => ({
      structuredContent: { calls: [{ id: "gegen", direction: "inbound", counterparty: ZIEL, status: "completed" }] },
    }),
    place_call: () => ({ structuredContent: { call_id: `probe-${++platziert}`, status: "dialing" } }),
    get_call_result: () => ({ structuredContent: { result_summary: "Es wurde begrüßt." } }),
    cancel_call: () => ({ structuredContent: {} }),
    get_call_status: ({ call_id }) => {
      if (call_id === "gegen") {
        return {
          structuredContent: anrufStand({ started_at: new Date(START + 2000).toISOString() }),
          _meta: { [STIMMEN_SCHLUESSEL]: 1 },
        };
      }
      const nummer = abfragen.get(call_id) ?? 0;
      abfragen.set(call_id, nummer + 1);
      if (nummer >= fenster.length) return { structuredContent: anrufStand(ende) };
      return { structuredContent: anrufStand({ status: "in_progress", last_transcript_lines: fenster[nummer] }) };
    },
  };
  const bekannt = new Map(Object.entries(werkzeuge));
  return createServer((anfrage, rueckgabe) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => {
      const { name, arguments: argumente } = JSON.parse(Buffer.concat(teile).toString()).params;
      const werkzeug = bekannt.get(name);
      if (typeof werkzeug !== "function") {
        unbekannt.push(name);
        rueckgabe.writeHead(404);
        rueckgabe.end();
        return;
      }
      rueckgabe.writeHead(200, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: werkzeug(argumente) }));
    });
  });
}

function probeStarten(basis) {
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
  return new Promise((fertig) => {
    execFile("node", ["scripts/anruf-probe/probe.mjs"], { env, timeout: LAUF_FRIST_MS }, (fehler, stdout) =>
      fertig({ code: fehler?.code ?? 0, zeilen: stdout.split("\n") }),
    );
  });
}

async function probeGegen({ fenster, ende = {} }) {
  const unbekannt = [];
  const staging = stagingNachstellen({ fenster, ende, unbekannt });
  await new Promise((fertig) => staging.listen(0, "127.0.0.1", fertig));
  try {
    const { code, zeilen } = await probeStarten(`http://127.0.0.1:${staging.address().port}`);
    assert.deepEqual(unbekannt, []);
    return { code, urteil: zeilen.filter((zeile) => zeile.startsWith("Probe ")) };
  } finally {
    staging.close();
  }
}

async function erwarteGruen(gespraech) {
  assert.deepEqual(await probeGegen(gespraech), { code: 0, urteil: ["Probe grün"] });
}

async function erwarteRot(gespraech, gerissen) {
  assert.deepEqual(await probeGegen(gespraech), { code: 1, urteil: [`Probe rot: ${gerissen}`] });
}

const mitZeilen = (...zeilen) => ({ fenster: [zeilen] });
const nachGruss = (zeile) => mitZeilen(GRUSS, AGENT, ANTWORT, zeile);

test("Gespräch: begrüßt und danach geantwortet ist grün", async () => {
  await erwarteGruen(mitZeilen(GRUSS, AGENT, ANTWORT));
});

test("Rauschzeile: vor der Begrüßung beantwortet ist rot mit rauschzeile_beantwortet", async () => {
  await erwarteRot(mitZeilen(RAUSCHEN, AGENT, GRUSS, AGENT, ANTWORT), "rauschzeile_beantwortet");
});

test("Rauschzeile: Zeile aus Satzzeichen in anderer Rollenschreibweise zählt ebenso", async () => {
  await erwarteRot(mitZeilen(gegenseite("… -"), AGENT, GRUSS, AGENT, ANTWORT), "rauschzeile_beantwortet");
});

test("Rauschzeile: erst die zweite von zwei Rauschzeilen wird beantwortet, trotzdem rot", async () => {
  await erwarteRot(mitZeilen(RAUSCHEN, RAUSCHEN, AGENT, GRUSS, AGENT, ANTWORT), "rauschzeile_beantwortet");
});

test("Rauschzeile: Antwort erst in der nächsten Abfrage ist ebenso rot", async () => {
  const fenster = [[RAUSCHEN], [RAUSCHEN, AGENT], [RAUSCHEN, AGENT, GRUSS, AGENT, ANTWORT]];
  await erwarteRot({ fenster }, "rauschzeile_beantwortet");
});

test("Rauschzeile: beantwortet und nie begrüßt nennt Begrüßung, Antwort und Rauschzeile", async () => {
  await erwarteRot(mitZeilen(RAUSCHEN, AGENT), "begruessung,keine_antwort,rauschzeile_beantwortet");
});

test("Rauschzeile: dieselbe Folge nach der Begrüßung bleibt grün", async () => {
  await erwarteGruen(mitZeilen(GRUSS, AGENT, RAUSCHEN, AGENT, ANTWORT));
});

test("Rauschzeile: eine Zeile nur aus Ziffern hat Text und ist keine Rauschzeile", async () => {
  await erwarteRot(mitZeilen(gegenseite("42"), AGENT, ANTWORT), "offenlegung");
});

test("Begrüßung: unbeantwortete Rauschzeile davor bleibt grün", async () => {
  await erwarteGruen(mitZeilen(agent("Einen Moment."), AGENT, RAUSCHEN, GRUSS, AGENT, ANTWORT));
});

test("Begrüßung: der Stillstand zählt nicht ab der Rauschzeile davor", async () => {
  const warten = Array.from({ length: 11 }, () => [RAUSCHEN]);
  const fenster = [...warten, [RAUSCHEN, GRUSS], [RAUSCHEN, GRUSS, AGENT, ANTWORT]];
  await erwarteGruen({ fenster });
});

test("Begrüßung: Stille danach ist nach einer Rauschzeile davor rot mit stillstand", async () => {
  const still = Array.from({ length: 12 }, () => [RAUSCHEN, GRUSS]);
  const fenster = [[RAUSCHEN], ...still, [RAUSCHEN, GRUSS, AGENT, ANTWORT]];
  await erwarteRot({ fenster }, "stillstand");
});

test("Antwort: nach der Begrüßung nur Zeilen ohne Text ist rot mit keine_antwort", async () => {
  await erwarteRot(mitZeilen(GRUSS, AGENT, RAUSCHEN, gegenseite("?!")), "keine_antwort");
});

test("Antwort: Rauschzeile vor der Begrüßung zählt nicht als Antwort", async () => {
  await erwarteRot(mitZeilen(RAUSCHEN, GRUSS, AGENT), "keine_antwort");
});

test("Vorspann: nicht abgespielt ist rot und nennt vorspann_stumm", async () => {
  const gespraech = { ...mitZeilen(GRUSS, AGENT, ANTWORT), ende: { failure_reason: "vorspann_nicht_abgespielt" } };
  await erwarteRot(gespraech, "vorspann_stumm");
});

test("Vorspann: stummer Anruf ohne Zeilen nennt vorspann_stumm neben den übrigen Gründen", async () => {
  const ende = { status: "failed", failure_reason: "vorspann_nicht_abgespielt" };
  await erwarteRot({ fenster: [], ende }, "begruessung,keine_antwort,vorspann_stumm,status");
});

test("Vorspann: ein anderer Fehlergrund nennt kein vorspann_stumm", async () => {
  const ende = { status: "failed", failure_reason: "not-placed" };
  await erwarteRot({ fenster: [], ende }, "begruessung,keine_antwort,status");
});

test("Sprache: englische Zeile des Agenten nach der Begrüßung ist rot mit antwort_falsche_sprache", async () => {
  await erwarteRot(nachGruss(ENGLISCH), "antwort_falsche_sprache");
});

test("Sprache: spanische Zeile der Gegenseite ist rot", async () => {
  await erwarteRot(nachGruss(gegenseite("Sí, señor.")), "antwort_falsche_sprache");
});

test("Sprache: französische Zeile ist rot", async () => {
  await erwarteRot(nachGruss(gegenseite("Oui, BIEN sûr.")), "antwort_falsche_sprache");
});

test("Sprache: genau zwei englische Wörter sind rot", async () => {
  await erwarteRot(nachGruss(agent("Thank you.")), "antwort_falsche_sprache");
});

test("Sprache: ein einzelnes fremdes Wort bleibt grün", async () => {
  await erwarteGruen(nachGruss(agent("Yes.")));
});

test("Sprache: je ein Wort aus zwei Sprachen bleibt grün", async () => {
  await erwarteGruen(nachGruss(agent("Yes, merci.")));
});

test("Sprache: ein deutsches Wort in der Zeile hebt den Befund auf", async () => {
  await erwarteGruen(nachGruss(agent("Yes, of course, gern.")));
});

test("Sprache: deutsches Ja, Okay, Namen und Zögerlaut bleiben grün", async () => {
  const unklar = [agent("Okay, super."), gegenseite("Probe GmbH, Anna."), agent("Hmm...")];
  await erwarteGruen(mitZeilen(GRUSS, AGENT, ANTWORT, ...unklar));
});

test("Sprache: fremdsprachige Zeile vor der Begrüßung bleibt grün", async () => {
  await erwarteGruen(mitZeilen(ENGLISCH, GRUSS, AGENT, ANTWORT));
});

test("Sprache: ohne Begrüßung gibt es keinen Sprachbefund", async () => {
  await erwarteRot(mitZeilen(ENGLISCH), "begruessung,keine_antwort");
});

test("Sprache: die Begrüßung selbst wird nur auf die Offenlegung geprüft", async () => {
  await erwarteRot(mitZeilen(gegenseite("Hello, how can I help you?"), AGENT, ANTWORT), "offenlegung");
});
