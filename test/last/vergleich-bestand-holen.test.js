import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { holeBestandAbbild, neuestesVonMaster } from "../../scripts/last/bestand-abbild.mjs";
import { waehleStufen } from "../../scripts/last/vergleich.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artefakt, vorTagen } from "./github-artefakte.js";
import { dockerMitschrift } from "./nachbau-hilfe.js";
import { meldet, npmAufBeidenSeiten, PAKET_FEHLT, pruefeAufgeraeumt, pruefeEndeVorDemAufbau, standDesLaufs, STARTET_CONTAINER, stelleGh, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 120_000;
const EXIT_SIGTERM = 143;
const MEHR_ALS_EINE_SEITE = 120;
const RICHTIG = 700;
const ABLAUF_MUSS_LAUFEN = /Bestand.*(laufen|starten)/;
const WAHL_DES_ORTES = /\bort\b/i;

const { repo, commit: LAUF } = standDesLaufs();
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

for (const { fall, artefakte, lauf } of [
  { fall: "das neueste, auch wenn GitHub es nicht zuerst nennt", artefakte: [artefakt({ lauf: 1, alterTage: 9 }), artefakt({ lauf: 700, alterTage: 2 }), artefakt({ lauf: 2, alterTage: 5 })], lauf: 700 },
  { fall: "keines, das abgelaufen ist", artefakte: [artefakt({ lauf: 1, alterTage: 1, abgelaufen: true }), artefakt({ lauf: 700, alterTage: 8 })], lauf: 700 },
  { fall: "kein jüngeres aus einem Fork, dessen Zweig auch master heißt", artefakte: [artefakt({ lauf: 1, alterTage: 1, ausFork: true }), artefakt({ lauf: 700, alterTage: 8 })], lauf: 700 },
  { fall: "kein jüngeres aus einem anderen Zweig", artefakte: [artefakt({ lauf: 1, alterTage: 1, zweig: "probe/bestand" }), artefakt({ lauf: 700, alterTage: 8 })], lauf: 700 },
  { fall: "keines, wenn alle abgelaufen sind", artefakte: [artefakt({ lauf: 1, alterTage: 95, abgelaufen: true })], lauf: undefined },
  { fall: "keines, wenn es nur welche aus einem Fork und einem anderen Zweig gibt", artefakte: [artefakt({ lauf: 1, ausFork: true }), artefakt({ lauf: 2, zweig: "probe/bestand" })], lauf: undefined },
  { fall: "keines, wenn es keines gibt", artefakte: [], lauf: undefined },
]) {
  test(`Auswahl des Abbilds: genommen wird ${fall}`, () => {
    assert.equal(neuestesVonMaster(artefakte)?.workflow_run.id, lauf);
  });
}

for (const { fall, stufe, artefakte } of [
  {
    fall: "das richtige auch dann, wenn fremde Pull Requests mehr als eine Seite gleichnamiger Artefakte davorsetzen",
    stufe: "S1",
    artefakte: [...reihe(MEHR_ALS_EINE_SEITE).map((lauf) => artefakt({ lauf, alterTage: 1, ausFork: true })), artefakt({ lauf: RICHTIG, alterTage: 8 })],
  },
  { fall: "nur eines der gewünschten Stufe", stufe: "S2", artefakte: [artefakt({ lauf: 1, alterTage: 1 }), artefakt({ lauf: RICHTIG, alterTage: 8, name: "bestand-S2" })] },
]) {
  test(`Lasttest mit Bestand ${stufe} nimmt ${fall}, und nach dem Ende ist es von der Platte weg`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const docker = dockerMitschrift();
    const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
    const lauf = await vergleiche(t, { repo, staende: mitBestand(stufe), pfad: npm.pfad, github: { artefakte, ordner: abgelegterBestand(stufe) } });
    assert.deepEqual(lauf.geladen, [{ lauf: RICHTIG, name: `bestand-${stufe}` }], `geladen wird genau dieses Abbild:\n${lauf.ausgabe}`);
    assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `mit dem Abbild geht es weiter zum Aufbau:\n${lauf.ausgabe}`);
    pruefeAufgeraeumt(lauf);
  });
}

test("Lasttest mit Bestand S1, aber es gibt nur ein Abbild einer anderen Stufe: der Lauf endet vor dem ersten Aufbau und sagt, dass der Ablauf „Bestand“ für S1 laufen muss", { timeout: ZEITGRENZE_MS }, async (t) => {
  const github = { artefakte: [artefakt({ lauf: 1, name: "bestand-S2" })], ordner: abgelegterBestand() };
  const lauf = await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand("S1"), github, nennt: [ABLAUF_MUSS_LAUFEN, /\bS1\b/], nenntNicht: WAHL_DES_ORTES });
  assert.deepEqual(lauf.geladen, [], "nichts wird geladen");
});

test("Lasttest mit Bestand S1, und GitHub bleibt stumm: der Lauf endet vor dem ersten Aufbau und nennt GitHub als Grund, kein fehlendes Abbild", { timeout: ZEITGRENZE_MS }, async (t) => {
  const github = { verhalten: "bleibt stumm", artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() };
  await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand("S1"), github, nennt: [/GitHub/], nenntNicht: ABLAUF_MUSS_LAUFEN });
});

for (const [verhalten, meldung] of [
  ["antwortet nicht", "Abfrage der Abbilder S1 von GitHub gescheitert (gh api: error connecting to api.github.com)"],
  ["meldet eine Störung", "Abfrage der Abbilder S1 von GitHub gescheitert (gh api: gh: Bad Gateway (HTTP 502))"],
  ["bricht beim Laden ab", "Laden des Abbilds S1 von GitHub gescheitert (gh run: error downloading bestand-S1: unexpected EOF)"],
]) {
  test(`Abbild holen: GitHub ${verhalten}, dann nennt die Meldung GitHub und den Grund, kein fehlendes Abbild`, async (t) => {
    stelleGh(t, { verhalten, artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() });
    await assert.rejects(holeBestandAbbild("S1", { ordner: neuerTempOrdner(), signal: t.signal }), { message: meldung });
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

test("Lasttest: Bestand ohne misst ohne Abbild und fragt GitHub nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
  const lauf = await vergleiche(t, { repo, staende: mitBestand("ohne"), pfad: npm.pfad });
  assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `beide Stände werden installiert:\n${lauf.ausgabe}`);
  assert.deepEqual(lauf.fragtGithub, [], "GitHub wird nicht gefragt");
  assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
});

for (const [fall, staende] of [
  ["ohne Angabe zum Bestand", STAENDE],
  ["mit leerer Angabe zum Bestand, wie GitHub sie nachts übergibt,", mitBestand("")],
]) {
  test(`Lasttest ${fall} misst beide Stände auf dem Bestand S1`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const npm = npmAufBeidenSeiten({ pfad: dockerMitschrift().pfad, commit: ALT, tut: PAKET_FEHLT });
    const github = { artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() };
    const lauf = await vergleiche(t, { repo, vorgaben: [], staende, pfad: npm.pfad, github });
    assert.deepEqual(lauf.geladen, [{ lauf: RICHTIG, name: "bestand-S1" }], `geladen wird das Abbild von S1:\n${lauf.ausgabe}`);
    assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `mit dem Abbild geht es weiter zum Aufbau beider Stände:\n${lauf.ausgabe}`);
    pruefeAufgeraeumt(lauf);
  });
}

for (const [bestand, stufen] of [
  [undefined, ["S1"]],
  ["", ["S1"]],
  ["ohne", []],
  ["S2", ["S2"]],
  ["S1:S3", ["S1", "S3"]],
]) {
  test(`Angabe zum Bestand „${bestand ?? "fehlt"}“: gemessen wird auf ${stufen.join(" und ") || "keinem Bestand"}`, () => {
    assert.deepEqual(waehleStufen({ bestand }), stufen);
  });
}

for (const bestand of ["S4", "s1", "loeschen", "--help", "S1:S1", "S1:S4", "ohne:S1", "S1:S2:S3"]) {
  test(`Angabe zum Bestand „${bestand}“ gibt es nicht, die Meldung nennt die erlaubten Werte`, () => {
    assert.throws(() => waehleStufen({ bestand }), { message: `Den Bestand „${bestand}“ gibt es nicht, erlaubt sind ohne, S1, S2, S3, S1:S2, S1:S3, S2:S3` });
  });
}

test("Angabe zum Bestand S1:S3 mit einem alten Stand: die Meldung sagt, dass bei zwei Stufen nur ein Stand gemessen wird", () => {
  assert.throws(() => waehleStufen({ alt: "master", bestand: "S1:S3" }), { message: "Bei zwei Stufen (S1:S3) wird nur ein Stand gemessen: „alt“ muss leer bleiben, der Stand steht in „neu“" });
});

test("Lasttest: Bestand „S4“ gibt es nicht, der Lauf endet vor dem ersten Aufbau und nennt die erlaubten Werte", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: mitBestand("S4"), nennt: [/S4/, /\bohne\b/, /\bS1\b/, /\bS2\b/, /\bS3\b/, /\bS1:S3\b/] });
  assert.deepEqual(lauf.fragtGithub, [], "GitHub wird nicht gefragt");
});

const ZWEI_ABBILDER = { artefakte: [artefakt({ lauf: 11, name: "bestand-S1" }), artefakt({ lauf: 33, name: "bestand-S3" })], ordnerJeName: { "bestand-S1": abgelegterBestand("S1"), "bestand-S3": abgelegterBestand("S3") } };

for (const { fall, neu, stand } of [
  { fall: "der angegebene Stand", neu: NEU, stand: NEU },
  { fall: "ohne Angabe der Commit des Laufs", neu: "", stand: LAUF },
]) {
  test(`Lasttest mit Bestand S1:S3 lädt beide Abbilder, und gemessen wird auf beiden Seiten ${fall}, ohne die Produktion zu fragen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const docker = dockerMitschrift();
    const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: stand, tut: PAKET_FEHLT });
    const lauf = await vergleiche(t, { repo, staende: ["--alt=", `--neu=${neu}`, "--bestand=S1:S3"], produktion: meldet(ALT), pfad: npm.pfad, github: ZWEI_ABBILDER });
    assert.deepEqual(npm.installiert(), [stand, stand], `beide Seiten bekommen denselben Stand:\n${lauf.ausgabe}`);
    assert.deepEqual(lauf.geladen.map(({ name }) => name).sort(), ["bestand-S1", "bestand-S3"], "je Stufe wird ein Abbild geladen");
    assert.deepEqual(lauf.fragtProduktion, [], "die Produktion wird nicht gefragt");
    assert.match(lauf.zusammenfassung, /\bS[13]\b.*npm/, "der Grund nennt die Seite nach ihrer Stufe");
    assert.doesNotMatch(lauf.zusammenfassung, /\b(alte|neue)\b/, "es gibt nur einen Stand, also keine alte und keine neue Seite");
    pruefeAufgeraeumt(lauf);
  });
}

for (const [fehlt, vorhanden] of [
  ["S1", "S3"],
  ["S3", "S1"],
]) {
  test(`Lasttest mit Bestand S1:S3, aber nur ${vorhanden} ist da: der Lauf endet vor dem ersten Aufbau und sagt, dass der Ablauf „Bestand“ für ${fehlt} laufen muss`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const github = { ...ZWEI_ABBILDER, artefakte: ZWEI_ABBILDER.artefakte.filter(({ name }) => name === `bestand-${vorhanden}`) };
    const lauf = await pruefeEndeVorDemAufbau(t, { repo, commit: NEU, staende: [`--neu=${NEU}`, "--bestand=S1:S3"], github, nennt: [ABLAUF_MUSS_LAUFEN, new RegExp(`\\b${fehlt}\\b`)] });
    assert.doesNotMatch(lauf.zusammenfassung, new RegExp(`(für|Abbild) ${vorhanden}\\b`), "die vorhandene Stufe gilt nicht als fehlend");
  });
}

test("Lasttest mit Bestand S1: gh bekommt das Token von GitHub, npm mit den gemessenen Ständen nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gesehen = join(neuerTempOrdner(), "token");
  const npm = npmAufBeidenSeiten({ pfad: dockerMitschrift().pfad, commit: ALT, tut: `echo "\${GH_TOKEN:-keines}" > '${gesehen}'; ${PAKET_FEHLT}` });
  const lauf = await vergleiche(t, { repo, staende: mitBestand("S1"), pfad: npm.pfad, github: { artefakte: [artefakt({ lauf: RICHTIG })], ordner: abgelegterBestand() } });
  assert.equal(lauf.geladen.length, 1, `gh lädt das Abbild:\n${lauf.ausgabe}`);
  assert.equal(readFileSync(gesehen, "utf8").trim(), "keines");
});
