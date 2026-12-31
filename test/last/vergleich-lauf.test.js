import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { baueBericht } from "../../scripts/last/bericht.mjs";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { meldet, npmMitPaketenDesLaufs, pruefeAufgeraeumt, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 900_000;
const RUNDEN = [1, 2, 3];
const CONTAINER_BEIDER_SEITEN = 4;
const HINWEIS = "Der Nachbau misst Verhältnisse, keine absoluten Zahlen für Render.";
const LINK = "https://github.com/sundartha/hermes/commit/";
const ERGEBNISDATEIEN = ["bericht.md", ...RUNDEN.flatMap((runde) => [`runde-${runde}-alt.json`, `runde-${runde}-neu.json`])];

function pruefeRunden(protokoll, { alt, neu }) {
  const stelle = (was, runde, commit) => protokoll.findIndex((eintrag) => eintrag.was === was && eintrag.runde === runde && eintrag.commit === commit);
  assert.equal(protokoll.length, RUNDEN.length * 4, `beide Seiten beginnen und beenden genau drei Lasten: ${JSON.stringify(protokoll)}`);
  for (const runde of RUNDEN) {
    const [beginne, enden] = ["beginn", "ende"].map((was) => [alt, neu].map((commit) => stelle(was, runde, commit)));
    assert.ok([...beginne, ...enden].every((nummer) => nummer >= 0), `in Runde ${runde} fahren der alte und der neue Stand: ${JSON.stringify(protokoll)}`);
    assert.ok(Math.max(...beginne) < Math.min(...enden), `in Runde ${runde} laufen beide Lasten gleichzeitig: ${JSON.stringify(protokoll)}`);
    const spaeter = protokoll.slice(0, Math.max(...enden)).filter((eintrag) => eintrag.runde > runde);
    assert.deepEqual(spaeter, [], `die nächste Runde beginnt erst, wenn beide Seiten mit Runde ${runde} fertig sind`);
  }
}

function pruefeTreiber(protokoll, repo) {
  const beginne = protokoll.filter(({ was }) => was === "beginn");
  assert.deepEqual([...new Set(beginne.map(({ art }) => art))], ["vergleich"], "jede Last ist von der Art vergleich");
  assert.deepEqual([...new Set(beginne.map(({ treiber }) => treiber))], [join(repo, "scripts/last/ablaeufe.js")], "beide Seiten bekommen den Lasttreiber aus dem Stand des Laufs");
}

function pruefeAbschottung(protokoll) {
  const beginne = protokoll.filter(({ was }) => was === "beginn");
  assert.deepEqual([...new Set(beginne.map(({ mailversand }) => mailversand))], [false], "Hermes läuft ohne Mailversand, ein älterer Stand schriebe sonst an den echten Anbieter");
  assert.deepEqual([...new Set(beginne.map(({ kenntToken }) => kenntToken))], [false], "der Lasttreiber bekommt das Token von GitHub nicht");
}

function platzDer({ kerne }) {
  const [platz] = kerne.Lasttreiber;
  assert.deepEqual(kerne, { Hermes: [platz], Postgres: [platz], "Ersatz-Server": [platz], Lasttreiber: [platz] }, "alle Teile einer Seite rechnen auf denselben Kernen");
  return platz.split(",");
}

function pruefePlaetze(protokoll, { alt, neu }) {
  const plaetze = RUNDEN.map((runde) => [alt, neu].map((commit) => platzDer(protokoll.find((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde && eintrag.commit === commit))));
  const [[ersterPlatz, zweiterPlatz]] = plaetze;
  assert.deepEqual(ersterPlatz.filter((kern) => zweiterPlatz.includes(kern)), [], `die beiden Seiten teilen sich keinen Kern: ${JSON.stringify(plaetze)}`);
  assert.equal(ersterPlatz.length, zweiterPlatz.length, "beide Seiten bekommen gleich viele Kerne");
  assert.deepEqual(plaetze, [[ersterPlatz, zweiterPlatz], [zweiterPlatz, ersterPlatz], [ersterPlatz, zweiterPlatz]], "in Runde 2 tauschen der alte und der neue Stand die Kerne, in Runde 3 gilt die Verteilung aus Runde 1");
}

function pruefeBericht(lauf, { alt, neu }) {
  const seite = (name) => RUNDEN.map((runde) => JSON.parse(lauf.lies(`runde-${runde}-${name}.json`)));
  const [vorher, nachher] = [seite("alt"), seite("neu")];
  assert.deepEqual([vorher, nachher].map((laeufe) => laeufe.map(({ commit }) => commit)), [RUNDEN.map(() => alt), RUNDEN.map(() => neu)], "jede Ergebnisdatei gehört zu dem Stand, den ihr Name nennt");
  const [satz, ...tabellen] = baueBericht({ vorher, nachher, gepaart: true }).markdown.split("\n").filter(Boolean);
  const zeilen = lauf.zusammenfassung.split("\n");
  assert.equal(zeilen[0], satz, "die Zusammenfassung beginnt mit dem Gesamturteil");
  const ersteTabelle = zeilen.findIndex((zeile) => zeile.startsWith("|"));
  const kopf = zeilen.slice(1, ersteTabelle);
  for (const [name, commit] of [[/\balt/i, alt], [/\bneu/i, neu]]) {
    assert.ok(kopf.some((zeile) => name.test(zeile) && zeile.includes(`${LINK}${commit}`)), `der Kopf verlinkt ${commit} und nennt seine Seite:\n${kopf.join("\n")}`);
  }
  assert.ok(kopf.some((zeile) => zeile.includes(HINWEIS)), `der Kopf sagt, was der Nachbau nicht misst:\n${kopf.join("\n")}`);
  assert.deepEqual(zeilen.slice(ersteTabelle).filter(Boolean), tabellen, "danach folgen die Kennzahlen der drei Runden");
  assert.match(lauf.zusammenfassung, /^\| Kennzahl \| Vorher \| Nachher \| Unterschied \| Urteil \|$/m);
  assert.match(lauf.zusammenfassung, /^\| Datenbankanweisungen je Anruf \| \d/m, "auch die Messung am Server steht im Bericht");
  assert.match(lauf.zusammenfassung, /^\| route_place_call \| 1000 ms \| 500 ms \| -50 % \| besser \|/m, "der alte Stand steht links, der neue rechts");
  assert.equal(lauf.lies("bericht.md").trim(), lauf.zusammenfassung.trim(), "bericht.md enthält denselben Bericht");
}

test("Lasttest ohne Angaben: drei Runden messen Produktion und Stand des Laufs gleichzeitig auf getrennten Kernen und tauschen sie in Runde 2, der Bericht steht in der Zusammenfassung, alle Ergebnisse liegen im Ordner", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { repo, commit: neu } = standDesLaufs();
  const alt = weitererCommit(repo, "Stand der Produktion");
  const docker = echtesDockerMitEingriff(t);
  const last = { [alt]: { ms: 1000 }, [neu]: { ms: 500, verhalten: { 1: "braucht laenger" } } };
  const lauf = await vergleiche(t, { repo, produktion: meldet(alt), pfad: npmMitPaketenDesLaufs(docker.pfad), last });

  assert.equal(lauf.status, 0, `der Vergleich endet mit 0:\n${lauf.ausgabe}`);
  await t.test("in jeder der drei Runden laufen beide Seiten gleichzeitig, und die nächste beginnt erst danach", () => pruefeRunden(lauf.protokoll, { alt, neu }));
  await t.test("beide Seiten rechnen auf getrennten Kernen und tauschen sie in Runde 2", () => pruefePlaetze(lauf.protokoll, { alt, neu }));
  await t.test("beide Seiten fahren die Art vergleich mit dem Lasttreiber aus dem Stand des Laufs", () => pruefeTreiber(lauf.protokoll, repo));
  await t.test("Hermes läuft ohne Mailversand, und der Lasttreiber kennt das Token von GitHub nicht", () => pruefeAbschottung(lauf.protokoll));
  await t.test("je Runde und Seite liegt eine Datei da, dazu der Bericht", () => assert.deepEqual(lauf.dateien, ERGEBNISDATEIEN));
  await t.test("der Bericht verlinkt beide Stände und nennt Urteil und Kennzahlen", () => pruefeBericht(lauf, { alt, neu }));
  await t.test("beide Aufbauten laufen über alle Runden weiter", () => assert.equal(docker.gestartet().length, CONTAINER_BEIDER_SEITEN));
  await t.test("danach bleiben weder Prozesse noch Ordner noch Container übrig", () => pruefeAufgeraeumt(lauf, docker));
});
