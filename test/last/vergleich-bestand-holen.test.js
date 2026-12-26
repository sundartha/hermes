import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artefakt, vorTagen } from "./github-artefakte.js";
import { dockerMitschrift } from "./nachbau-hilfe.js";
import { npmAufBeidenSeiten, PAKET_FEHLT, pruefeAufgeraeumt, pruefeEndeVorDemAufbau, standDesLaufs, STARTET_CONTAINER, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 120_000;
const EXIT_SIGTERM = 143;
const MEHR_ALS_EINE_SEITE = 120;
const RICHTIG = 700;
const ABLAUF_MUSS_LAUFEN = /Bestand.*(laufen|starten)/;

const { repo } = standDesLaufs();
const ALT = weitererCommit(repo, "alter Stand");
const NEU = weitererCommit(repo, "neuer Stand");
const STAENDE = [`--alt=${ALT}`, `--neu=${NEU}`];
const mitBestand = (bestand) => [...STAENDE, `--bestand=${bestand}`];
const reihe = (anzahl) => Array.from({ length: anzahl }, (_leer, nummer) => nummer + 1);

function abgelegterBestand(stufe = "S1") {
  const ordner = neuerTempOrdner();
  const abbild = "Inhalt egal, es wird nie eingespielt";
  const kunden = { S1: 1000, S2: 10_000, S3: 100_000 }[stufe];
  const anrufe = { S1: 50_000, S2: 500_000, S3: 500_000 }[stufe];
  writeFileSync(join(ordner, "bestand.dump"), abbild);
  writeFileSync(join(ordner, "beschreibung.json"), JSON.stringify({ stufe, kunden, anrufe, commit: ALT, migration: "20261226061635_probe", zeitpunkt: vorTagen(1), groesseBytes: abbild.length }));
  return ordner;
}

const AUSWAHL = [
  { fall: "das neueste, auch wenn GitHub es nicht zuerst nennt", artefakte: [artefakt({ lauf: 1, alterTage: 9 }), artefakt({ lauf: RICHTIG, alterTage: 2 }), artefakt({ lauf: 2, alterTage: 5 })] },
  { fall: "keines, das abgelaufen ist", artefakte: [artefakt({ lauf: 1, alterTage: 1, abgelaufen: true }), artefakt({ lauf: RICHTIG, alterTage: 8 })] },
  { fall: "kein jüngeres aus einem Fork, dessen Zweig auch master heißt", artefakte: [artefakt({ lauf: 1, alterTage: 1, ausFork: true }), artefakt({ lauf: RICHTIG, alterTage: 8 })] },
  { fall: "kein jüngeres aus einem anderen Zweig", artefakte: [artefakt({ lauf: 1, alterTage: 1, zweig: "probe/bestand" }), artefakt({ lauf: RICHTIG, alterTage: 8 })] },
  {
    fall: "das richtige auch dann, wenn fremde Pull Requests mehr als eine Seite gleichnamiger Artefakte davorsetzen",
    artefakte: [...reihe(MEHR_ALS_EINE_SEITE).map((lauf) => artefakt({ lauf, alterTage: 1, ausFork: true })), artefakt({ lauf: RICHTIG, alterTage: 8 })],
  },
  { fall: "nur eines der gewünschten Stufe", stufe: "S2", artefakte: [artefakt({ lauf: 1, alterTage: 1 }), artefakt({ lauf: RICHTIG, alterTage: 8, name: "bestand-S2" })] },
];

for (const { fall, stufe = "S1", artefakte } of AUSWAHL) {
  test(`Lasttest mit Bestand ${stufe} nimmt ${fall}, und nach dem Ende ist es von der Platte weg`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const docker = dockerMitschrift();
    const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
    const lauf = await vergleiche(t, { repo, staende: mitBestand(stufe), pfad: npm.pfad, github: { artefakte, ordner: abgelegterBestand(stufe) } });
    assert.deepEqual(lauf.geladen, [{ lauf: RICHTIG, name: `bestand-${stufe}` }], `geladen wird genau dieses Abbild:\n${lauf.ausgabe}`);
    assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `mit dem Abbild geht es weiter zum Aufbau:\n${lauf.ausgabe}`);
    pruefeAufgeraeumt(lauf);
  });
}

const KEIN_ABBILD = [
  { fall: "es gibt gar keines", artefakte: [] },
  { fall: "alle sind abgelaufen", artefakte: [artefakt({ lauf: 1, alterTage: 95, abgelaufen: true })] },
  { fall: "es gibt nur welche aus einem Fork und einem anderen Zweig", artefakte: [artefakt({ lauf: 1, ausFork: true }), artefakt({ lauf: 2, zweig: "probe/bestand" })] },
  { fall: "es gibt nur eines einer anderen Stufe", artefakte: [artefakt({ lauf: 1, name: "bestand-S2" })] },
];

for (const { fall, artefakte } of KEIN_ABBILD) {
  test(`Lasttest mit Bestand S1, aber ${fall}: der Lauf endet vor dem ersten Aufbau und sagt, dass der Ablauf „Bestand“ für S1 laufen muss`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const lauf = await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand("S1"), github: { artefakte, ordner: abgelegterBestand() }, nennt: [ABLAUF_MUSS_LAUFEN, /\bS1\b/] });
    assert.deepEqual(lauf.geladen, [], "nichts wird geladen");
  });
}

for (const verhalten of ["antwortet nicht", "meldet eine Störung", "bleibt stumm", "bricht beim Laden ab"]) {
  test(`Lasttest mit Bestand S1, und GitHub ${verhalten}: der Lauf endet vor dem ersten Aufbau und nennt GitHub als Grund, kein fehlendes Abbild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const github = { verhalten, artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() };
    await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand("S1"), github, nennt: [/GitHub/], nenntNicht: ABLAUF_MUSS_LAUFEN });
  });
}

test("Lasttest mit Bestand S1: SIGTERM während des Ladens endet mit 143 und lässt vom Abbild nichts zurück", { timeout: ZEITGRENZE_MS }, async (t) => {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
  const github = { verhalten: "beendet den Vergleich beim Laden", artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() };
  const lauf = await vergleiche(t, { repo, staende: mitBestand("S1"), pfad: npm.pfad, github });
  assert.equal(lauf.geladen.length, 1, `das Laden hatte begonnen:\n${lauf.ausgabe}`);
  assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
  assert.deepEqual(npm.installiert(), [], "nichts wird installiert");
  pruefeAufgeraeumt(lauf);
});

for (const [fall, bestand] of [
  ["ohne", "ohne"],
  ["mit leerer Angabe, wie GitHub sie nachts übergibt,", ""],
]) {
  test(`Lasttest: Bestand ${fall} misst wie bisher ohne Abbild und fragt GitHub nicht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const docker = dockerMitschrift();
    const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
    const lauf = await vergleiche(t, { repo, staende: mitBestand(bestand), pfad: npm.pfad });
    assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `beide Stände werden installiert:\n${lauf.ausgabe}`);
    assert.deepEqual(lauf.fragtGithub, [], "GitHub wird nicht gefragt");
    assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  });
}

for (const bestand of ["S4", "s1", "loeschen", "--help"]) {
  test(`Lasttest: Bestand „${bestand}“ gibt es nicht, der Lauf endet vor dem ersten Aufbau und nennt die erlaubten Werte`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const lauf = await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand(bestand), nennt: [new RegExp(bestand), /\bohne\b/, /\bS1\b/, /\bS2\b/, /\bS3\b/] });
    assert.deepEqual(lauf.fragtGithub, [], "GitHub wird nicht gefragt");
  });
}
