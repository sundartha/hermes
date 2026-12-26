import assert from "node:assert/strict";
import test from "node:test";

import { dockerMitschrift } from "./nachbau-hilfe.js";
import { git, meldet, npmAufBeidenSeiten, pruefeAufgeraeumt, pruefeGrundBeiSeite, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 120_000;
const KURZ = 10;
const HTTP_UMLEITUNG = 302;
const HTTP_SERVERFEHLER = 500;
const PRODUKTION_HEALTHZ = "https://app.sundartha.com/healthz";
const STARTET_CONTAINER = /^(run|create|start)\b/m;
const ZWEIG = "probe/nur-auf-github";
const TAG = "probe-tag";
const UNBEKANNT = "0123456789abcdef0123456789abcdef01234567";
const NICHT_GEFUNDEN = /auffindbar|gefunden|gibt es nicht/i;
const PAKET_FEHLT = "echo 'npm error Probe: Paket fehlt' >&2; exit 1";

const { repo, commit: LAUF } = standDesLaufs();
const ALT = weitererCommit(repo, "alter Stand");
const NEU = weitererCommit(repo, "neuer Stand");
git(repo, "update-ref", `refs/remotes/origin/${ZWEIG}`, ALT);
git(repo, "tag", TAG, NEU);
git(repo, "update-ref", "--no-deref", "refs/remotes/origin/HEAD", ALT);

const ANGABEN = [
  { fall: "ohne Angaben: Produktion gegen Stand des Laufs", staende: [], alt: ALT, neu: LAUF, fragt: [PRODUKTION_HEALTHZ] },
  { fall: "mit leeren Angaben, wie GitHub sie bei leeren Feldern übergibt: Produktion gegen Stand des Laufs", staende: ["--alt=", "--neu="], alt: ALT, neu: LAUF, fragt: [PRODUKTION_HEALTHZ] },
  { fall: "nur mit neu: Produktion gegen diesen Stand", staende: [`--neu=${NEU}`], alt: ALT, neu: NEU, fragt: [PRODUKTION_HEALTHZ] },
  { fall: "mit Zweig und Tag", staende: [`--alt=${ZWEIG}`, `--neu=${TAG}`], alt: ALT, neu: NEU, fragt: [] },
  { fall: "mit langem und kurzem Commit", staende: [`--alt=${ALT}`, `--neu=${NEU.slice(0, KURZ)}`], alt: ALT, neu: NEU, fragt: [] },
  { fall: "mit HEAD: gemeint ist der ausgecheckte Commit, nicht der Hauptzweig auf GitHub", staende: [`--alt=${ALT}`, "--neu=HEAD"], alt: ALT, neu: LAUF, fragt: [] },
];

for (const { fall, staende, alt, neu, fragt } of ANGABEN) {
  test(`Lasttest ${fall}, und scheitert die Installation des alten Stands, nennt der Lauf diese Seite und startet nichts`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const docker = dockerMitschrift();
    const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: alt, tut: PAKET_FEHLT });
    const lauf = await vergleiche(t, { repo, staende, produktion: meldet(ALT), pfad: npm.pfad });
    assert.deepEqual(npm.installiert(), [alt, neu].sort(), `installiert werden genau die beiden gewünschten Stände:\n${lauf.ausgabe}`);
    assert.deepEqual(lauf.fragtProduktion, fragt, "die Produktion wird nur gefragt, wenn der alte Stand nicht angegeben ist");
    pruefeGrundBeiSeite(lauf, { seite: "alt", andere: "neu", grund: /npm|install/i });
    assert.ok(lauf.ausgabe.includes("Probe: Paket fehlt"), `das Protokoll zeigt die Meldung von npm:\n${lauf.ausgabe}`);
    assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
    pruefeAufgeraeumt(lauf);
  });
}

async function pruefeEndeVorDemAufbau(t, { staende, produktion, nennt, davor }) {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
  const lauf = await vergleiche(t, { repo, staende, produktion, pfad: npm.pfad, davor });
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  for (const [ort, text] of Object.entries({ Zusammenfassung: lauf.zusammenfassung, Protokoll: lauf.ausgabe })) {
    assert.ok(text.split("\n").some((zeile) => nennt.every((muster) => muster.test(zeile))), `${ort} nennt in einem Satz ${nennt.join(" und ")}:\n${text}`);
  }
  assert.deepEqual(npm.installiert(), [], "nichts wird installiert");
  assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  pruefeAufgeraeumt(lauf);
}

const NICHT_AUFFINDBAR = [
  { fall: "alt ist ein unbekannter Name", staende: ["--alt=gibts-hier-nie", `--neu=${NEU}`], eingabe: /gibts-hier-nie/ },
  { fall: "neu ist ein unbekannter Name", staende: [`--alt=${ALT}`, "--neu=gibts-hier-nie"], eingabe: /gibts-hier-nie/ },
  { fall: "alt sieht aus wie ein Schalter von Git", staende: ["--alt=--help", `--neu=${NEU}`], eingabe: /--help/ },
  { fall: "neu ist ein unbekannter Commit", staende: [`--alt=${ALT}`, `--neu=${UNBEKANNT}`], eingabe: new RegExp(UNBEKANNT) },
  { fall: "die Produktion meldet einen Commit, den das Repo nicht kennt", staende: [], produktion: meldet(UNBEKANNT), eingabe: new RegExp(UNBEKANNT) },
];

for (const { fall, staende, produktion, eingabe } of NICHT_AUFFINDBAR) {
  test(`Lasttest: ${fall}, der Lauf endet vor dem ersten Aufbau und nennt Eingabe und Grund`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await pruefeEndeVorDemAufbau(t, { staende, produktion, nennt: [eingabe, NICHT_GEFUNDEN] });
  });
}

test("Lasttest: der Rechner hat nur 3 Kerne, der Lauf endet vor dem ersten Aufbau und sagt, dass er 4 braucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (process.platform !== "linux") return t.skip("Kerne zuweisen kann nur Linux, das prüft die CI");
  await pruefeEndeVorDemAufbau(t, { staende: [`--alt=${ALT}`, `--neu=${NEU}`], davor: ["taskset", "--cpu-list", "0-2"], nennt: [/\bKerne?n?\b/, /\b(4|vier)\b/i] });
});

const PRODUKTION_UNLESBAR = [
  { fall: "ist nicht erreichbar", produktion: "antwortet nicht" },
  { fall: "nimmt die Anfrage an und bleibt stumm", produktion: "bleibt stumm" },
  { fall: "antwortet mit HTTP 500", produktion: meldet(ALT, HTTP_SERVERFEHLER) },
  { fall: "leitet um", produktion: meldet(ALT, HTTP_UMLEITUNG) },
  { fall: "meldet keinen Commit", produktion: meldet(undefined) },
  { fall: "meldet nur einen gekürzten Commit", produktion: meldet(ALT.slice(0, KURZ)) },
  { fall: "meldet statt eines Commits den Namen eines Tags", produktion: meldet(TAG) },
  { fall: "antwortet mit einer Webseite", produktion: JSON.stringify({ status: 200, text: "<html></html>" }) },
];

for (const { fall, produktion } of PRODUKTION_UNLESBAR) {
  test(`Lasttest: die Produktion ${fall}, der Lauf endet vor dem ersten Aufbau und nennt die Produktion`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await pruefeEndeVorDemAufbau(t, { staende: [], produktion, nennt: [/Produktion/] });
  });
}
