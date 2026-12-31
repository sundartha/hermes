import assert from "node:assert/strict";
import { test } from "node:test";

import { abbruch, abgelaufen, ausDiesemLauf, ausEinemFork, commitVon, frueher, gemessen, nachRotemLastlauf, ROUTE, UNGUELTIG, ungueltig, zeigeVerlauf } from "./lasttest-verlauf-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

const COMMIT_KURZ = 7;
const NOCH_KEINER = /noch kein Verlauf/i;
const VERLAUF_FEHLT = /Verlauf[^.]*fehlt|fehlt[^.]*Verlauf/i;
const FUENF = [140, 145, 150, 155, 160];

const laeufe = (werte) => werte.map((istMs) => frueher(gemessen(istMs)));

function vergleichtMit(seite, commit) {
  assert.ok(seite.vergleich, `die Seite verlinkt den Vergleich der Commits: ${seite.roh}`);
  for (const [stelle, erwartet] of [commit, COMMIT].entries()) {
    assert.ok(seite.vergleich[stelle].length >= COMMIT_KURZ && erwartet.startsWith(seite.vergleich[stelle]), `der Link führt von ${commit} zu ${COMMIT}: ${seite.vergleich.join("...")}`);
    assert.ok(seite.ohneAdressen.includes(erwartet.slice(0, COMMIT_KURZ)), `die Seite nennt den Commit ${erwartet}: ${seite.ohneAdressen}`);
  }
}

function zeigtFuenfUm150(seite, dieser) {
  const { letzter, durchschnitt, spanne, dieser: jetzt } = seite.p95(ROUTE);
  assert.deepEqual({ letzter, durchschnitt, spanne, jetzt }, { letzter: "160 ms", durchschnitt: "150 ms", spanne: "140 bis 160 ms", jetzt: dieser });
}

test("Lasttest: im Job stehen letzter Lauf, Durchschnitt und Spanne der letzten fünf Läufe derselben Art neben diesem Lauf", async () => {
  const seite = await zeigeVerlauf({ art: "kurz", vorher: laeufe([900, ...FUENF]), andereArten: { last: laeufe([700, 700, 700, 700, 700, 700, 700]) }, dieser: gemessen(152) });
  zeigtFuenfUm150(seite, "152 ms");
  assert.equal(seite.p95(ROUTE).urteil, "unauffällig");
  vergleichtMit(seite, commitVon(5));
});

test("Lasttest: steigt eine Route von 150 auf 450 ms, heißt sie auffällig, obwohl ihr Budget 500 ms ist, und der Job bleibt grün", async () => {
  const seite = await zeigeVerlauf({ vorher: laeufe(FUENF), dieser: gemessen(450) });
  zeigtFuenfUm150(seite, "450 ms");
  assert.equal(seite.p95(ROUTE).urteil, "auffällig");
  assert.equal(seite.p95(ROUTE).unterschied, "+200 %");
});

test("Lasttest: ohne früheren Lauf steht „noch kein Verlauf“ statt eines Urteils", async () => {
  const seite = await zeigeVerlauf({ vorher: [], dieser: gemessen(450) });
  assert.match(seite.text, NOCH_KEINER);
  assert.doesNotMatch(seite.text, VERLAUF_FEHLT);
  assert.equal(seite.p95(ROUTE).urteil, "noch kein Verlauf");
  assert.equal(seite.p95(ROUTE).dieser, "450 ms");
  assert.ok(seite.ohneAdressen.includes(COMMIT.slice(0, COMMIT_KURZ)), seite.text);
  assert.doesNotMatch(seite.roh, /\/compare\//);
});

test("Lasttest: ungültige, abgebrochene und unlesbare Läufe, abgelaufene und fremde Artefakte und der erste Versuch desselben Laufs zählen nicht zum Verlauf, statt ihrer zählen die nächstälteren", async () => {
  const [a, b, c, d, e] = laeufe(FUENF);
  const vorher = [
    a,
    b,
    frueher(ungueltig(900)),
    frueher(abbruch("Der Lauf wurde ohne Ergebnis beendet")),
    frueher(undefined, { dateien: { "kapazitaetskurve.json": "[]" } }),
    c,
    d,
    e,
    frueher(undefined, { dateien: { "ergebnis.json": '{"art":"last","ergeb' } }),
    abgelaufen(gemessen(900)),
    ausEinemFork(gemessen(900)),
    ausDiesemLauf(gemessen(900)),
  ];
  const seite = await zeigeVerlauf({ vorher, dieser: gemessen(152) });
  zeigtFuenfUm150(seite, "152 ms");
  vergleichtMit(seite, commitVon(vorher.indexOf(e)));
});

test("Lasttest: ein früherer roter Lauf zählt zum Verlauf, wenn seine Messung gültig war", async () => {
  const rot = frueher(gemessen(160, { gruende: ["fehlerquote"] }));
  zeigtFuenfUm150(await zeigeVerlauf({ vorher: [...laeufe([900, ...FUENF.slice(0, 4)]), rot], dieser: gemessen(152) }), "152 ms");
});

const mitDownload = (download) => laeufe(FUENF).map((lauf, stelle) => (stelle === 2 ? { ...lauf, download } : lauf));
const LAEDT_NICHT = [
  ["GitHub die Liste mit 500 beantwortet", { github: "gestört" }, /500/],
  ["GitHub nicht erreichbar ist", { github: "nicht erreichbar" }, /fetch failed|nicht erreichbar/i],
  ["GitHub auf die Frage nach der Liste nie antwortet", { github: "hängt", fristLaeuftBeimHaengenAb: true }, /Frist von 120 Sekunden/],
  ["einer der Downloads scheitert", { vorher: mitDownload("scheitert") }, /502/],
  ["einer der Downloads hängt", { vorher: mitDownload("hängt"), fristLaeuftBeimHaengenAb: true }, /Frist von 120 Sekunden/],
];

for (const [fall, lage, grund] of LAEDT_NICHT) {
  test(`Lasttest: wenn ${fall}, bleibt der Job grün, und auf seiner Seite steht, dass der Verlauf fehlt und warum`, async () => {
    const seite = await zeigeVerlauf({ vorher: laeufe(FUENF), dieser: gemessen(450), ...lage });
    assert.match(seite.text, VERLAUF_FEHLT);
    assert.match(seite.text, grund);
    assert.doesNotMatch(seite.text, NOCH_KEINER);
    assert.doesNotMatch(seite.text, /auffällig/i, "aus einer unvollständigen Auswahl entsteht kein Urteil");
  });
}

test("Lasttest: stürzt der Verlauf selbst ab, bleibt der Job trotzdem beim Urteil des Lastlaufs", async () => {
  const { faerbtRot } = await zeigeVerlauf({ vorher: laeufe(FUENF), dieser: gemessen(152), skriptStuerztAb: true });
  assert.equal(faerbtRot, false);
});

test("Lasttest: auch nach einem roten Lastlauf steht der Verlauf im Job", async () => {
  const seite = await nachRotemLastlauf({ vorher: laeufe(FUENF), dieser: gemessen(900, { gruende: [`route_ueber_budget:${ROUTE}`] }) });
  zeigtFuenfUm150(seite, "900 ms");
  assert.equal(seite.p95(ROUTE).urteil, "auffällig");
});

for (const [fall, dieser] of [["bricht der Lastlauf ab", abbruch("Staging-Lastlauf abgebrochen: autodeploy_an")], ["scheitert der Job vor dem Lastlauf", undefined]]) {
  test(`Lasttest: ${fall}, steht kein Verlauf auf der Seite, nur eine Zeile im Protokoll`, async () => {
    const { roh, ausgabe } = await nachRotemLastlauf({ vorher: laeufe(FUENF), dieser });
    assert.equal(roh, "");
    assert.equal(ausgabe.trim().split("\n").length, 1, ausgabe);
    assert.notEqual(ausgabe.trim(), "");
  });
}

test("Lasttest: war die Messung dieses Laufs ungültig, gibt es mit Grund kein Urteil zur Leistung, Fehler werden trotzdem beurteilt", async () => {
  const seite = await zeigeVerlauf({ vorher: laeufe(FUENF.slice(0, 3)), dieser: ungueltig(450, { verloreneAnrufe: 2 }) });
  assert.match(seite.text, /kein Urteil zur Leistung/i);
  assert.ok(seite.text.includes(UNGUELTIG), seite.text);
  assert.equal(seite.p95(ROUTE).urteil, "kein Urteil");
  assert.equal(seite.kennzahl("verlorene Anrufe").urteil, "schlechter");
  assert.equal(seite.kennzahl("Fehlerquote").urteil, "unauffällig");
});
