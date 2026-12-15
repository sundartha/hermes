import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { probeAgentFuerDatei } from "../helpers/probe-agent-attrappe.mjs";
import { PROBE_ZUGANG_SCHLUESSEL as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const gegenseite = (text) => ({ role: "counterparty", text });
const agent = (text) => ({ role: "agent", text });

const PROBE_AGENT = await probeAgentFuerDatei();
const MODUL = fileURLToPath(new URL("../helpers/anruf-probe-anrufer-vorab.mjs", import.meta.url));
const STAGING = "https://hermes-staging-erpv.onrender.com";
const ZIEL = "+12722205602";
const COMMIT = "d".repeat(40);
const START = Date.parse("2026-11-26T07:00:00.000Z");
const GRUSS = gegenseite(
  "Hallo, hier ist der KI-Assistent von Probe GmbH. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?",
);
const GESPRAECH = [GRUSS, agent("Guten Tag."), gegenseite("Ja, gern.")];
const LAUF_FRIST_MS = 60_000;
const KEIN_ANRUF = "Es fand kein Anruf statt.";
const LEER = Object.freeze({ status: 200, koerper: { jsonrpc: "2.0", id: 1, result: { maengel: [] } } });
const VORAB_GRUENDE = [
  "mandant_nicht_aktiv",
  "auftraggeber_fehlt",
  "auftraggeber_weicht_ab",
  "vorname_weicht_ab",
  "vorab_nicht_lesbar",
];

const mitMaengeln = (maengel) => ({ status: 200, koerper: { jsonrpc: "2.0", id: 1, result: { maengel } } });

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

function werkzeugAntwort(name, argumente, zeilen) {
  if (name === "get_agent_number") return { structuredContent: { number: ZIEL } };
  if (name === "list_calls") {
    return { structuredContent: { calls: [{ id: "gegen", direction: "inbound", counterparty: ZIEL, status: "completed" }] } };
  }
  if (name === "place_call") return { structuredContent: { call_id: "probe-1", status: "dialing" } };
  if (name === "get_call_result") return { structuredContent: { result_summary: "Es wurde begrüßt." } };
  if (argumente.call_id === "gegen") {
    return {
      structuredContent: anrufStand({ started_at: new Date(START + 2000).toISOString() }),
      _meta: { "hermes/stimmen_anzahl": 1 },
    };
  }
  return { structuredContent: anrufStand({ last_transcript_lines: zeilen }) };
}

function lesend(anfrage, fertig) {
  const teile = [];
  anfrage.on("data", (stueck) => teile.push(stueck));
  anfrage.on("end", () => fertig(Buffer.concat(teile).toString()));
}

function antworten(rueckgabe, status, koerper) {
  rueckgabe.writeHead(status, { "content-type": "application/json" });
  rueckgabe.end(typeof koerper === "string" ? koerper : JSON.stringify(koerper));
}

function lauschen(dienst) {
  return new Promise((fertig) => dienst.listen(0, "127.0.0.1", () => fertig(`http://127.0.0.1:${dienst.address().port}`)));
}

function stagingNachstellen({ vorab, zeilen, empfangen }) {
  return createServer((anfrage, rueckgabe) => {
    lesend(anfrage, (text) => {
      const rpc = JSON.parse(text);
      empfangen.push({ pfad: anfrage.url, autorisierung: anfrage.headers.authorization, rpc });
      if (rpc.method === "probe/voraussetzungen") {
        if (vorab !== null) antworten(rueckgabe, vorab.status, vorab.koerper);
        return;
      }
      const result = werkzeugAntwort(rpc.params.name, rpc.params.arguments, zeilen);
      antworten(rueckgabe, 200, { jsonrpc: "2.0", id: 1, result });
    });
  });
}

function alarmNachstellen(empfangen) {
  return createServer((anfrage, rueckgabe) => {
    lesend(anfrage, (text) => {
      if (anfrage.method === "GET") return antworten(rueckgabe, 200, []);
      empfangen.push(JSON.parse(text));
      return antworten(rueckgabe, 201, { number: 7 });
    });
  });
}

async function mitAlarmwegen(lauf) {
  const slack = [];
  const github = [];
  const dienste = [alarmNachstellen(slack), alarmNachstellen(github)];
  const [slackBasis, githubBasis] = await Promise.all(dienste.map(lauschen));
  const umgebung = {
    PATH: process.env.PATH,
    SLACK_ALERT_URL: `${slackBasis}/s`,
    GITHUB_API_URL: githubBasis,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "88",
  };
  try {
    return { ...(await lauf(umgebung)), slack, github };
  } finally {
    for (const dienst of dienste) dienst.close();
  }
}

function knoten(argumente, env) {
  return new Promise((fertig) => {
    execFile("node", argumente, { env, timeout: LAUF_FRIST_MS }, (fehler, stdout, stderr) =>
      fertig({ code: fehler?.code ?? 0, ausgabe: stdout + stderr }),
    );
  });
}

function probeStarten({ umgebung, basis, zusatz = {}, argumente = [] }) {
  return knoten(["scripts/anruf-probe/probe.mjs", ...argumente], {
    ...umgebung,
    GITHUB_SHA: COMMIT,
    STAGING_URL: STAGING,
    STAGING_PROBE_ZIEL: ZIEL,
    STAGING_PROBE_TOKEN: TOKEN,
    STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH",
    STAGING_PROBE_VORNAME: "Anna",
    PROBE_ANRUFER_MODUL: MODUL,
    PROBE_LOKALE_BASIS: basis,
    ...zusatz,
  });
}

async function probe({ vorab = LEER, zeilen = GESPRAECH, zusatz, argumente } = {}) {
  const empfangen = [];
  const staging = stagingNachstellen({ vorab, zeilen, empfangen });
  const basis = await lauschen(staging);
  try {
    const ergebnis = await mitAlarmwegen((umgebung) => probeStarten({ umgebung, basis, zusatz, argumente }));
    const urteil = ergebnis.ausgabe.split("\n").filter((zeile) => zeile.startsWith("Probe "));
    const vorabAnfragen = empfangen.filter(({ rpc }) => rpc.method === "probe/voraussetzungen");
    const folge = empfangen.map(({ rpc }) => rpc.params.name ?? rpc.method);
    const anrufe = folge.filter((name) => name === "place_call").length;
    return { ...ergebnis, urteil, vorabAnfragen, folge, anrufe };
  } finally {
    staging.closeAllConnections();
    staging.close();
  }
}

async function erwarteNichtLesbar(abweichung) {
  const ergebnis = await probe(abweichung);
  assert.equal(ergebnis.code, 1);
  assert.deepEqual(ergebnis.urteil, ["Probe rot: vorab_nicht_lesbar"]);
  assert.equal(ergebnis.anrufe, 0);
  assert.equal(ergebnis.slack.length, 1);
  const [{ text }] = ergebnis.slack;
  assert.ok(text.includes("Grund: vorab_nicht_lesbar"), text);
  return ergebnis;
}

test("Vorab: bei Mängeln ist die Probe rot, nennt alle in einer Zeile und ruft nicht an", async () => {
  const ergebnis = await probe({ vorab: mitMaengeln(["auftraggeber_fehlt", "vorname_weicht_ab"]) });
  assert.equal(ergebnis.code, 1);
  assert.deepEqual(ergebnis.urteil, ["Probe rot: auftraggeber_fehlt,vorname_weicht_ab"]);
  assert.equal(ergebnis.anrufe, 0);
  assert.equal(ergebnis.vorabAnfragen.length, 1);
});

test("Vorab: bei Mängeln geht genau eine Meldung an den Alarmweg und sagt, dass kein Anruf stattfand", async () => {
  const { slack, github } = await probe({ vorab: mitMaengeln(["auftraggeber_fehlt", "vorname_weicht_ab"]) });
  assert.equal(slack.length, 1);
  assert.ok(slack[0].text.includes(`Grund: auftraggeber_fehlt,vorname_weicht_ab\n${KEIN_ANRUF}\nSeit: `), slack[0].text);
  assert.equal(github.length, 1);
  assert.ok(github[0].body.includes(`ist nicht gelaufen: auftraggeber_fehlt,vorname_weicht_ab (Commit ${COMMIT}).`));
  assert.ok(github[0].body.includes(KEIN_ANRUF));
});

test("Vorab: die Anfrage geht an die Probe-Route und trägt die Sollwerte nur im Körper", async () => {
  const { vorabAnfragen } = await probe({ vorab: mitMaengeln(["mandant_nicht_aktiv"]) });
  assert.deepEqual(vorabAnfragen, [
    {
      pfad: "/intern/probe/mcp",
      autorisierung: `Bearer ${TOKEN}`,
      rpc: {
        jsonrpc: "2.0",
        id: 1,
        method: "probe/voraussetzungen",
        params: { auftraggeber: "Probe GmbH", vorname: "Anna" },
      },
    },
  ]);
});

test("Vorab: guter Zustand und gutes Gespräch ist grün, mit genau einer Abfrage vor dem Anruf", async () => {
  const ergebnis = await probe();
  assert.equal(ergebnis.code, 0);
  assert.deepEqual(ergebnis.urteil, ["Probe grün"]);
  assert.equal(ergebnis.vorabAnfragen.length, 1);
  assert.equal(ergebnis.anrufe, 1);
  assert.ok(ergebnis.folge.indexOf("probe/voraussetzungen") < ergebnis.folge.indexOf("place_call"));
  assert.equal(ergebnis.slack.length, 0);
});

test("Vorab: auch mit Wiederholung bleibt es bei einer Abfrage je Lauf", async () => {
  const ergebnis = await probe({ zeilen: [GRUSS] });
  assert.deepEqual(ergebnis.urteil, ["Probe rot: keine_antwort"]);
  assert.equal(ergebnis.anrufe, 2);
  assert.equal(ergebnis.vorabAnfragen.length, 1);
});

test("Vorab: eine rote Gesprächsprobe meldet nicht, dass kein Anruf stattfand", async () => {
  const { slack } = await probe({ zeilen: [GRUSS] });
  assert.equal(slack.length, 1);
  assert.equal(slack[0].text.includes(KEIN_ANRUF), false);
});

test("Vorab: ein HTTP-Fehler ist vorab_nicht_lesbar, auch mit leerer Liste im Körper", async () => {
  await erwarteNichtLesbar({ vorab: { ...LEER, status: 500 } });
});

test("Vorab: eine unbekannte Methode ist vorab_nicht_lesbar", async () => {
  const koerper = { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } };
  await erwarteNichtLesbar({ vorab: { status: 200, koerper } });
});

test("Vorab: eine Antwort ohne JSON ist vorab_nicht_lesbar", async () => {
  await erwarteNichtLesbar({ vorab: { status: 200, koerper: "event: message" } });
});

test("Vorab: eine Antwort ohne Liste ist vorab_nicht_lesbar", async () => {
  await erwarteNichtLesbar({ vorab: mitMaengeln("") });
});

test("Vorab: ein Name außerhalb der festen Liste ist vorab_nicht_lesbar und wird nicht ausgegeben", async () => {
  const ergebnis = await erwarteNichtLesbar({ vorab: mitMaengeln(["auftraggeber_fehlt", "ist_wert_geheim"]) });
  assert.equal(ergebnis.ausgabe.includes("ist_wert_geheim"), false);
  assert.equal(JSON.stringify([ergebnis.slack, ergebnis.github]).includes("ist_wert_geheim"), false);
});

test("Vorab: eine Zeitüberschreitung ist vorab_nicht_lesbar", async () => {
  await erwarteNichtLesbar({ vorab: null, zusatz: { PROBE_FRIST_TEILER: "4" } });
});

test("Vorab: der Aufruf auflegen fragt kein Vorab ab", async () => {
  const ergebnis = await probe({ vorab: mitMaengeln(["auftraggeber_fehlt"]), argumente: ["auflegen"] });
  assert.equal(ergebnis.code, 0);
  assert.equal(ergebnis.vorabAnfragen.length, 0);
  assert.deepEqual(ergebnis.folge, ["get_agent_number", "list_calls"]);
});

function ohneAuftraggeber() {
  return starteHermesAufPglite({
    env: { HERMES_PROBE_TOKEN: TOKEN, MULTI_TENANT: "true", ...EL_OUTBOUND_BOOT_ENV, ELEVENLABS_API_BASE: PROBE_AGENT.url },
    seed: seedState({
      tenants: [{ id: "owner", status: "active" }],
      numbers: [
        {
          id: "num_probe_ziel",
          e164: ZIEL,
          tenantId: "owner",
          provider: "telnyx",
          status: "active",
          providerNumberId: null,
          providerAgentPhoneNumberId: "phnum_probe_ziel",
        },
      ],
    }),
    ownerNumber: null,
  });
}

test("Vorab: fehlt dem Staging-Mandanten der Auftraggeber, ist die Probe am echten Dienst rot und ruft nicht an", async () => {
  const srv = await ohneAuftraggeber();
  try {
    const ergebnis = await mitAlarmwegen((umgebung) => probeStarten({ umgebung, basis: srv.localUrl }));
    assert.equal(ergebnis.code, 1);
    assert.match(ergebnis.ausgabe, /^Probe rot: auftraggeber_fehlt,vorname_weicht_ab$/m);
    assert.equal((await srv.leseSpeicher()).calls.length, 0);
  } finally {
    await srv.stop();
  }
});

function grundMelden(grund) {
  return mitAlarmwegen((umgebung) =>
    knoten(
      ["tools/deploy-weg.mjs", "hoertest", "--anlass", "probe", "--grund", grund, "--commit", COMMIT, "--teile", ""],
      umgebung,
    ),
  );
}

test("Vorab: jeder feste Vorab-Grund wird dem Alarmweg gemeldet, einzeln und zusammen", async () => {
  for (const grund of [...VORAB_GRUENDE, VORAB_GRUENDE.join(",")]) {
    const ergebnis = await grundMelden(grund);
    assert.equal(ergebnis.code, 0, grund);
    const [{ text }] = ergebnis.slack;
    assert.ok(text.includes(`Grund: ${grund}\n`), grund);
  }
});

test("Vorab: Freitext als Grund wird weiter abgewiesen", async () => {
  const abgewiesen = [
    "",
    "freitext",
    "auftraggeber_fehlt,freitext",
    "freitext,auftraggeber_fehlt",
    "auftraggeber_fehlt,",
    "auftraggeber_fehlt mehr",
    "auftraggeber_fehlt,probe_uebersprungen_a_fehlt",
  ];
  for (const grund of abgewiesen) {
    const ergebnis = await grundMelden(grund);
    assert.notEqual(ergebnis.code, 0, grund);
    assert.match(ergebnis.ausgabe, /Aufruf:/);
    assert.equal(ergebnis.slack.length + ergebnis.github.length, 0, grund);
  }
});
