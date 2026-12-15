import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  VERGLEICH_ELEVENLABS_SCHLUESSEL,
  VERGLEICH_LINKS_STATUS_TOKEN,
  VERGLEICH_RECHTS_STATUS_TOKEN,
  VERGLEICH_WERKZEUG_KOPFWERT,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { ladeVorlage } from "../../scripts/lib/elevenlabs-agent-lesen.mjs";
import { setzeAnPfad, wertAnPfad } from "../../scripts/lib/elevenlabs-besitz.mjs";
import { vorlagenUrteil } from "../../scripts/staging-live-vergleich.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKRIPT = join(REPO, "scripts", "staging-live-vergleich.mjs");
const VORLAGE = ladeVorlage();
const BESITZ = VORLAGE._besitz.felder;
const NUMMER = "+4915112345678";
const HAENGT = "haengt";
const AGENT_LINKS = "agent_links";
const AGENT_RECHTS = "agent_rechts";
const VERSION = "agtvrsn_52";
const VERSIONSZEILE = /^(links|rechts): begruessungsversion: /;
const NEIN_LINKS = "links: weicht von der Repo-Vorlage ab: nein";
const NEIN_RECHTS = "rechts: weicht von der Repo-Vorlage ab: nein";
const JA_LINKS = "links: weicht von der Repo-Vorlage ab: ja";
const JA_RECHTS = "rechts: weicht von der Repo-Vorlage ab: ja";
const KURZE_FRIST_MS = 300;
const STIMME = "conversation_config.tts.voice_id";
const WERKZEUGE = "conversation_config.agent.prompt.tools";
const PRESETS = "conversation_config.language_presets";

const offeneServer = [];

function werkzeugAusVorlage(name) {
  const werkzeug = { name };
  for (const { je_eintrag: quelle, je_eintrag_live: ziel } of BESITZ.filter((eintrag) => eintrag.je_eintrag_live)) {
    const treffer = wertAnPfad(VORLAGE.tools[name], quelle);
    if (treffer.gefunden) setzeAnPfad(werkzeug, ziel, structuredClone(treffer.wert));
  }
  return werkzeug;
}

function werkzeugeAusVorlage() {
  return Object.keys(VORLAGE.tools)
    .filter((name) => !name.startsWith("_"))
    .map(werkzeugAusVorlage);
}

function vorlagenTreuerAgent(setzungen = {}) {
  const agent = { version_id: VERSION };
  for (const { vorlage, live } of BESITZ) {
    vorlage.forEach((pfad, platz) => {
      const treffer = wertAnPfad(VORLAGE, pfad);
      if (treffer.gefunden) setzeAnPfad(agent, live[platz], structuredClone(treffer.wert));
    });
  }
  setzeAnPfad(agent, WERKZEUGE, werkzeugeAusVorlage());
  for (const [pfad, wert] of Object.entries(setzungen)) setzeAnPfad(agent, pfad, wert);
  return agent;
}

function horche(behandle) {
  const anfragen = [];
  const server = createServer((req, res) => {
    anfragen.push({ methode: req.method, pfad: req.url, schluessel: req.headers["xi-api-key"] });
    behandle(req, res);
  });
  offeneServer.push(server);
  return new Promise((fertig) => {
    server.listen(0, "127.0.0.1", () => fertig({ basis: `http://127.0.0.1:${server.address().port}`, anfragen }));
  });
}

function antworte(res, status, koerper) {
  res.writeHead(status, { "content-type": "application/json", "x-hermes-anrufe": "gesperrt" });
  res.end(JSON.stringify(koerper));
}

async function aufbau({ links = vorlagenTreuerAgent(), rechts = vorlagenTreuerAgent() } = {}) {
  const agenten = { [AGENT_LINKS]: links, [AGENT_RECHTS]: rechts };
  const anbieter = await horche(({ url }, res) => {
    const agent = agenten[url.split("/").at(-1)];
    if (agent === HAENGT) return;
    if (agent === null) antworte(res, 404, { detail: `${VERGLEICH_ELEVENLABS_SCHLUESSEL} ${NUMMER}` });
    else antworte(res, 200, agent);
  });
  const zustand = () => horche((req, res) => antworte(res, 200, { datenbank: true, commit: "aaaaaaa" }));
  return { anbieter, links: await zustand(), rechts: await zustand() };
}

function lauf(parteien, { agentIds = [AGENT_LINKS, AGENT_RECHTS], fristMs, umgebung = {} } = {}) {
  const eingabe = {
    links: { basis: parteien.links.basis, statusToken: VERGLEICH_LINKS_STATUS_TOKEN, agentId: agentIds[0] },
    rechts: { basis: parteien.rechts.basis, statusToken: VERGLEICH_RECHTS_STATUS_TOKEN, agentId: agentIds[1] },
    fristMs,
  };
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "test",
    ELEVENLABS_API_KEY: VERGLEICH_ELEVENLABS_SCHLUESSEL,
    ELEVENLABS_API_BASE: parteien.anbieter.basis,
    ...umgebung,
  };
  return new Promise((fertig) => {
    const kind = execFile(process.execPath, [SKRIPT], { cwd: REPO, env, encoding: "utf8" }, (fehler, stdout, stderr) => {
      const alle = stdout.trim().split("\n");
      const versionen = alle.filter((zeile) => VERSIONSZEILE.test(zeile));
      fertig({ status: fehler ? fehler.code : 0, stdout, stderr, zeilen: alle.filter((zeile) => !VERSIONSZEILE.test(zeile)), versionen });
    });
    kind.stdin.end(JSON.stringify(eingabe));
  });
}

async function vergleiche(agenten) {
  return lauf(await aufbau(agenten));
}

function feldNamen(zeilen) {
  return zeilen.map((zeile) => zeile.slice(0, zeile.indexOf(":")));
}

function keinGeheimnis(ergebnis) {
  const alles = ergebnis.stdout + ergebnis.stderr;
  const geheimnisse = [
    VERGLEICH_ELEVENLABS_SCHLUESSEL,
    VERGLEICH_LINKS_STATUS_TOKEN,
    VERGLEICH_RECHTS_STATUS_TOKEN,
    VERGLEICH_WERKZEUG_KOPFWERT,
    NUMMER,
  ];
  for (const geheim of geheimnisse) assert.ok(!alles.includes(geheim), `ausgegeben: ${geheim}`);
}

after(() => {
  for (const server of offeneServer) {
    server.closeAllConnections();
    server.close();
  }
});

describe("staging-live-vergleich: Urteil gegen die Repo-Vorlage", () => {
  const leer = { abweichungen: [], verletzungen: [], nichtPruefbar: [], fehler: [] };
  const faelle = [
    ["ohne Befund: nein", {}, "nein"],
    ["Feld weicht ab: ja", { abweichungen: [{}] }, "ja"],
    ["Verbot verletzt: ja", { verletzungen: ["v"] }, "ja"],
    ["Feld nicht pruefbar: nicht pruefbar", { nichtPruefbar: ["n"] }, "nicht pruefbar"],
    ["Besitz-Erklaerung fehlerhaft: nicht pruefbar", { fehler: ["f"] }, "nicht pruefbar"],
    ["Abweichung neben Luecke: ja", { abweichungen: [{}], nichtPruefbar: ["n"] }, "ja"],
  ];
  for (const [name, befund, erwartet] of faelle) {
    it(name, () => assert.equal(vorlagenUrteil({ ...leer, ...befund }), erwartet));
  }
});

describe("staging-live-vergleich: Begruessungsversion und Sprachliste", () => {
  it("gleiche vorlagentreue Agenten: keine Abweichung, beide nein, Anbieter nur per GET gelesen", async () => {
    const parteien = await aufbau();
    const ergebnis = await lauf(parteien);
    assert.deepEqual(ergebnis.zeilen, ["keine Abweichung", NEIN_LINKS, NEIN_RECHTS]);
    assert.equal(ergebnis.status, 0);
    assert.equal(ergebnis.stderr, "");
    const { anfragen } = parteien.anbieter;
    assert.deepEqual(anfragen.map((a) => `${a.methode} ${a.pfad} ${a.schluessel}`).sort(), [
      `GET /v1/convai/agents/${AGENT_LINKS} ${VERGLEICH_ELEVENLABS_SCHLUESSEL}`,
      `GET /v1/convai/agents/${AGENT_RECHTS} ${VERGLEICH_ELEVENLABS_SCHLUESSEL}`,
    ]);
    for (const partei of [parteien.links, parteien.rechts]) {
      assert.deepEqual(partei.anfragen.map((a) => `${a.methode} ${a.pfad}`), ["GET /intern/status"]);
    }
  });

  it("verschiedene Versionskennung allein ist keine Abweichung: Exit 0, beide Versionen je Seite genannt", async () => {
    const ergebnis = await vergleiche({ rechts: vorlagenTreuerAgent({ version_id: "agtvrsn_53" }) });
    assert.deepEqual(ergebnis.stdout.trim().split("\n"), [
      "keine Abweichung",
      NEIN_LINKS,
      NEIN_RECHTS,
      "links: begruessungsversion: agtvrsn_52",
      "rechts: begruessungsversion: agtvrsn_53",
    ]);
    assert.equal(ergebnis.status, 0);
  });

  it("verschiedene Versionskennung neben abweichendem Besitz-Feld: Exit 1, nur das Feld ist Abweichung", async () => {
    const rechts = vorlagenTreuerAgent({ version_id: "agtvrsn_53", [STIMME]: "stimme-fremd" });
    const ergebnis = await vergleiche({ rechts });
    assert.deepEqual(ergebnis.stdout.trim().split("\n"), [
      'besitz.tts_voice_id: links=wie Vorlage rechts="stimme-fremd"',
      NEIN_LINKS,
      JA_RECHTS,
      "links: begruessungsversion: agtvrsn_52",
      "rechts: begruessungsversion: agtvrsn_53",
    ]);
    assert.equal(ergebnis.status, 1);
  });

  it("fehlende Versionskennung wird als fehlt genannt und ist keine Abweichung", async () => {
    const ergebnis = await vergleiche({ rechts: vorlagenTreuerAgent({ version_id: undefined }) });
    assert.deepEqual(ergebnis.versionen, ["links: begruessungsversion: agtvrsn_52", "rechts: begruessungsversion: fehlt"]);
    assert.equal(ergebnis.status, 0);
  });

  it("zusaetzliche Sprache rechts: Sprachliste links und rechts aus Hauptsprache und Presets", async () => {
    const preset = { overrides: { agent: { first_message: "{{eroeffnung}}" } } };
    const ergebnis = await vergleiche({ rechts: vorlagenTreuerAgent({ [`${PRESETS}.aa`]: preset }) });
    const { conversation_config: gespraech } = VORLAGE.agent;
    const { language } = gespraech.agent;
    const sprachen = [language, ...Object.keys(gespraech.language_presets)];
    const linke = JSON.stringify(sprachen.toSorted());
    const rechte = JSON.stringify([...sprachen, "aa"].sort());
    assert.equal(ergebnis.zeilen[0], `sprachliste: links=${linke} rechts=${rechte}`);
    assert.deepEqual(feldNamen(ergebnis.zeilen.slice(0, -2)), [
      "sprachliste",
      "besitz.language_presets",
      "besitz.language_presets_offenlegung",
    ]);
    assert.equal(ergebnis.status, 1);
  });
});

describe("staging-live-vergleich: Besitz und Freigaben", () => {
  it("abweichende Stimme: besessenes Feld mit Wert links und rechts, nur rechts ja", async () => {
    const ergebnis = await vergleiche({ rechts: vorlagenTreuerAgent({ [STIMME]: "stimme-fremd" }) });
    assert.deepEqual(ergebnis.zeilen, ['besitz.tts_voice_id: links=wie Vorlage rechts="stimme-fremd"', NEIN_LINKS, JA_RECHTS]);
    assert.equal(ergebnis.status, 1);
  });

  it("beide Seiten weichen mit verschiedenem Wert ab: beide Werte, beide ja", async () => {
    const ergebnis = await vergleiche({
      links: vorlagenTreuerAgent({ [STIMME]: "stimme-links" }),
      rechts: vorlagenTreuerAgent({ [STIMME]: "stimme-rechts" }),
    });
    assert.deepEqual(ergebnis.zeilen, ['besitz.tts_voice_id: links="stimme-links" rechts="stimme-rechts"', JA_LINKS, JA_RECHTS]);
  });

  it("beide Seiten weichen gleich ab: keine Abweichung zwischen den Seiten, beide ja, Exit 0", async () => {
    const abweichend = vorlagenTreuerAgent({ [STIMME]: "stimme-fremd" });
    const ergebnis = await vergleiche({ links: abweichend, rechts: abweichend });
    assert.deepEqual(ergebnis.zeilen, ["keine Abweichung", JA_LINKS, JA_RECHTS]);
    assert.equal(ergebnis.status, 0);
  });

  it("zusaetzliches Werkzeug und Override-Freigabe erscheinen je als besessenes Feld", async () => {
    const links = vorlagenTreuerAgent({
      "platform_settings.overrides.conversation_config_override.asr.keywords": "freigegeben",
    });
    const rechts = vorlagenTreuerAgent({
      [WERKZEUGE]: [...werkzeugeAusVorlage(), { name: "fremdes_werkzeug" }],
    });
    const ergebnis = await vergleiche({ links, rechts });
    const werkzeuge = ergebnis.zeilen.find((zeile) => zeile.startsWith("besitz.tools: "));
    assert.match(werkzeuge, /^besitz\.tools: links=wie Vorlage rechts=\[.*"fremdes_werkzeug"/);
    const freigabe = ergebnis.zeilen.find((zeile) => zeile.startsWith("besitz.conversation_config_override_erlaubnisse: "));
    assert.match(freigabe, /links=\{"asr":\{"keywords":"freigegeben"\}.* rechts=wie Vorlage$/);
    assert.equal(ergebnis.status, 1);
  });

  it("verbotene Stimme je Sprache: Verstoss als eigene Zeile, nur rechts ja", async () => {
    const rechts = vorlagenTreuerAgent({ [`${PRESETS}.de.overrides.tts`]: { voice_id: "stimme-preset" } });
    const ergebnis = await vergleiche({ rechts });
    assert.deepEqual(feldNamen(ergebnis.zeilen), ["verbote", "links", "rechts"]);
    assert.match(ergebnis.zeilen[0], /^verbote: links=\[\] rechts=\["VERLETZUNG stimme_nie_je_sprache_ueberschreiben /);
    assert.deepEqual(ergebnis.zeilen.slice(1), [NEIN_LINKS, JA_RECHTS]);
    assert.equal(ergebnis.status, 1);
  });

  it("fehlender besessener Wert: fehlt und als nicht pruefbar genannt", async () => {
    const ergebnis = await vergleiche({ rechts: vorlagenTreuerAgent({ [STIMME]: undefined }) });
    assert.equal(ergebnis.zeilen[0], "besitz.tts_voice_id: links=wie Vorlage rechts=fehlt");
    assert.match(ergebnis.zeilen[1], /^nicht_pruefbar: links=\[\] rechts=\["NICHT PRUEFBAR tts_voice_id /);
    assert.deepEqual(ergebnis.zeilen.slice(2), [NEIN_LINKS, JA_RECHTS]);
  });
});

describe("staging-live-vergleich: Agent-Werte verraten nichts", () => {
  it("Schluessel, Token, Nummer und Werkzeug-Kopfwert stehen in keiner Zeile", async () => {
    const rechts = vorlagenTreuerAgent({
      version_id: VERGLEICH_ELEVENLABS_SCHLUESSEL,
      [STIMME]: `${VERGLEICH_ELEVENLABS_SCHLUESSEL} ${NUMMER} ${VERGLEICH_LINKS_STATUS_TOKEN}`,
      [`${WERKZEUGE}.0.api_schema.request_headers`]: { authorization: VERGLEICH_WERKZEUG_KOPFWERT },
    });
    const ergebnis = await vergleiche({ rechts });
    assert.deepEqual(ergebnis.versionen, ["links: begruessungsversion: agtvrsn_52", "rechts: begruessungsversion: <ELEVENLABS_API_KEY>"]);
    assert.deepEqual(ergebnis.zeilen, [
      'besitz.tts_voice_id: links=wie Vorlage rechts="<ELEVENLABS_API_KEY> <nummer> <geheim>"',
      "besitz.werkzeug_api_header: links=wie Vorlage rechts=<verborgen>",
      NEIN_LINKS,
      JA_RECHTS,
    ]);
    keinGeheimnis(ergebnis);
  });

  it("langer Wert wird erst maskiert und dann gekuerzt, kein Bruchstueck bleibt stehen", async () => {
    const rechts = vorlagenTreuerAgent({
      "conversation_config.agent.prompt.prompt": `${"x".repeat(190)}${VERGLEICH_ELEVENLABS_SCHLUESSEL}${"y".repeat(100)}`,
      "conversation_config.agent.first_message": `${"z".repeat(192)}${NUMMER}${"y".repeat(100)}`,
    });
    const ergebnis = await vergleiche({ rechts });
    for (const feld of ["besitz.prompt", "besitz.first_message"]) {
      const zeile = ergebnis.zeilen.find((kandidat) => kandidat.startsWith(`${feld}: `));
      assert.match(zeile, /links=wie Vorlage rechts="[xz]{190,}.*\.\.\. \(gekuerzt, \d+ Zeichen\)$/);
    }
    assert.doesNotMatch(ergebnis.stdout, /sk_verg|\+49151/);
  });
});

describe("staging-live-vergleich: Agent-Fehlerwege", () => {
  it("agentId nur links: rechts genannt, Exit 2, keine Anfrage", async () => {
    const parteien = await aufbau();
    const ergebnis = await lauf(parteien, { agentIds: [AGENT_LINKS, ""] });
    assert.equal(ergebnis.status, 2);
    assert.equal(ergebnis.stderr.trim(), "rechts: rechts.agentId fehlt");
    assert.equal(ergebnis.stdout, "");
    for (const partei of Object.values(parteien)) assert.equal(partei.anfragen.length, 0);
  });

  it("ohne agentId auf beiden Seiten: nur Zustandsabfrage mit Hinweis, Anbieter nicht gefragt", async () => {
    const parteien = await aufbau();
    const ergebnis = await lauf(parteien, { agentIds: [] });
    assert.equal(ergebnis.status, 0);
    assert.deepEqual(ergebnis.zeilen, ["keine Abweichung"]);
    assert.equal(ergebnis.stderr.trim(), "Agent-Felder nicht verglichen: links.agentId und rechts.agentId fehlen");
    assert.equal(parteien.anbieter.anfragen.length, 0);
  });

  it("Agent nicht gefunden: Seite genannt, Exit 2, Fehlertext ohne Geheimnisse", async () => {
    const ergebnis = await vergleiche({ rechts: null });
    assert.equal(ergebnis.status, 2);
    assert.match(ergebnis.stderr, /^rechts: Agent nicht lesbar: GET \/v1\/convai\/agents\/agent_rechts -> HTTP 404: .*<nummer>/);
    assert.equal(ergebnis.stdout, "");
    keinGeheimnis(ergebnis);
  });

  it("Agent antwortet nicht innerhalb der Frist: Seite genannt, Exit 2", async () => {
    const ergebnis = await lauf(await aufbau({ links: HAENGT }), { fristMs: KURZE_FRIST_MS });
    assert.equal(ergebnis.status, 2);
    assert.match(ergebnis.stderr, /^links: Agent nicht lesbar: .*nicht erreichbar \(Zeitlimit 300 ms\)/);
    assert.equal(ergebnis.stdout, "");
  });

  it("ohne Anbieter-Schluessel: beide Seiten genannt, Exit 2, keine Anfrage", async () => {
    const parteien = await aufbau();
    const ergebnis = await lauf(parteien, { umgebung: { PATH: "", ELEVENLABS_API_KEY: "" } });
    assert.equal(ergebnis.status, 2);
    const zeilen = ergebnis.stderr.trim().split("\n");
    assert.deepEqual(zeilen.map((zeile) => zeile.split(" - ")[0]), [
      "links: ELEVENLABS_API_KEY ist leer",
      "rechts: ELEVENLABS_API_KEY ist leer",
    ]);
    for (const partei of Object.values(parteien)) assert.equal(partei.anfragen.length, 0);
  });
});
