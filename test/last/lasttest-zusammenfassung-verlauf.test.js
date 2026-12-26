import assert from "node:assert/strict";
import { test } from "node:test";

import { abbruch, frueher, gemessen, nachRotemLastlauf, ungueltig, zeigeVerlauf } from "./lasttest-verlauf-welt.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";
import { hielt } from "./stress-dateien.js";

const RUHIG = 150;
const FEHLT = /fehlt/i;
const NENNT_KENNZAHL = /p95|%|→/;

const route = (name, istMs) => ({ name, budgetMs: 500, mittelMs: 80, istMs });
const mitRouten = (routen, felder) => gemessen(RUHIG, { routen: Object.entries(routen).map(([name, istMs]) => route(name, istMs)), ...felder });
const app = (istMs, felder) => mitRouten({ route_app: istMs }, felder);
const dreimal = (inhalt) => Array.from({ length: 3 }, () => frueher(inhalt));
const nach = (vorher, dieser, weitere) => ({ vorher: dreimal(vorher), dieser, ...weitere });
const UNAUFFAELLIG = nach(app(RUHIG), app(RUHIG));

async function fahreReihe(was, laeufe, optionen) {
  const jobs = await Promise.all(Object.entries(laeufe).map(async ([art, lauf]) => [art, await (lauf.lastlaufRot ? nachRotemLastlauf : zeigeVerlauf)({ art, ...lauf })]));
  return fasseZusammen(was, { ...optionen, ergebnisse: Object.fromEntries(jobs) });
}

function verlaufBei(seite, art) {
  const zeilen = seite.verlauf.filter((zeile) => zeile.art === art);
  assert.equal(zeilen.length, 1, `unter „Verlauf“ hat ${art} auf der Seite der Reihe genau eine Zeile: ${seite.text}`);
  return zeilen[0].text;
}

test("Lasttest: steigt eine Route bei last von 150 auf 450 ms, nennt die Seite der Reihe sie bei last mit +200 %, und last bleibt grün", async () => {
  const seite = await fahreReihe("nacht", { kurz: UNAUFFAELLIG, last: nach(app(RUHIG), app(450)) });
  assert.match(verlaufBei(seite, "last"), /p95 route_app\b.*\+200 %/);
  assert.match(seite.zeile("last").urteil, /^grün/);
  assert.match(verlaufBei(seite, "kurz"), /\bunauffällig/);
  assert.doesNotMatch(verlaufBei(seite, "kurz"), NENNT_KENNZAHL);
});

test("Lasttest: sind bei einer Art mehrere Kennzahlen auffällig oder schlechter, nennt die Seite der Reihe alle und keine unauffällige", async () => {
  const ressourcen = (prozent) => ({ ressourcen: { server: { speicher: { hoechstProzent: prozent } } } });
  const vorher = mitRouten({ route_app: 150, route_abo: 100, route_place_call: 200 }, ressourcen(40));
  const dieser = mitRouten({ route_app: 450, route_abo: 150, route_place_call: 201 }, { ...ressourcen(60), verloreneAnrufe: 2, fehlerquoteProzent: 1 });
  const zeile = verlaufBei(await fahreReihe("nacht", { kurz: UNAUFFAELLIG, last: nach(vorher, dieser) }), "last");
  for (const erwartet of [/p95 route_app\b[^,;]*\+200 %/, /p95 route_abo\b[^,;]*\+50 %/, /Arbeitsspeicher Server[^,;]*\+50 %/i, /verlorene Anrufe[^,;]*\b2\b/i, /Fehlerquote[^,;]*\+300 %/i]) assert.match(zeile, erwartet);
  assert.doesNotMatch(zeile, /route_place_call|abgelehnte/);
});

test("Lasttest: die Seite der Reihe nennt Auffälliges bei der Art, bei der es auftrat, auch bei roten Arten und bei der höchsten Stufe von stress", async () => {
  const { ergebnis } = app(RUHIG);
  const [vorher, dieser] = await Promise.all([hielt(ergebnis, 100), hielt(ergebnis, 50)]);
  const spitze = { ...nach(app(RUHIG), app(900, { gruende: ["route_ueber_budget:route_app"] })), lastlaufRot: true };
  const seite = await fahreReihe("voll", { kurz: UNAUFFAELLIG, last: nach(app(RUHIG), app(300)), spitze, stress: nach(vorher, dieser), dauer: UNAUFFAELLIG, ausfall: nach(app(RUHIG), app(75)), grenzen: UNAUFFAELLIG }, { ausgaenge: { spitze: "failure" } });
  for (const [art, erwartet] of [["last", /\+100 %/], ["spitze", /\+500 %/], ["ausfall", /-50 %/]]) assert.match(verlaufBei(seite, art), new RegExp(`p95 route_app\\b.*${erwartet.source}`));
  assert.match(verlaufBei(seite, "stress"), /höchste Stufe ohne Engpass.*-50 %/i);
  assert.doesNotMatch(verlaufBei(seite, "stress"), /route_app/);
  for (const art of ["kurz", "dauer", "grenzen"]) assert.match(verlaufBei(seite, art), /\bunauffällig/);
  assert.match(seite.zeile("spitze").urteil, /^rot/);
});

for (const [fall, lauf, urteil] of [
  ["liegt alles im Rahmen", UNAUFFAELLIG, /\bunauffällig/],
  ["gibt es erst zwei frühere Läufe", { vorher: dreimal(app(RUHIG)).slice(1), dieser: app(450) }, /noch kein Verlauf/],
  ["war die Messung ungültig", nach(app(RUHIG), ungueltig(450)), /kein Urteil/],
]) {
  test(`Lasttest: ${fall}, steht auf der Seite der Reihe ${urteil.source.replace(String.raw`\b`, "")} statt einer Kennzahl`, async () => {
    const zeile = verlaufBei(await fahreReihe("kurz", { kurz: lauf }), "kurz");
    assert.match(zeile, urteil);
    assert.doesNotMatch(zeile, NENNT_KENNZAHL);
  });
}

const abgeschnitten = ({ hochgeladen }) => Object.fromEntries(Object.entries(hochgeladen).map(([name, inhalt]) => [name, name === "ergebnis.json" ? inhalt : inhalt.slice(0, inhalt.length / 2)]));

for (const [fall, stoerung, verdirb = ({ hochgeladen }) => hochgeladen] of [
  ["ließen sich die früheren Läufe nicht laden", { github: "gestört" }],
  ["stürzte der Verlauf ab und legte nichts ab", { skriptStuerztAb: true }],
  ["ist der abgelegte Verlauf nicht lesbar", {}, abgeschnitten],
]) {
  test(`Lasttest: ${fall}, sagt die Seite der Reihe bei dieser Art, dass der Verlauf fehlt, und zeigt die Tabelle trotzdem`, async () => {
    const last = await zeigeVerlauf({ art: "last", ...nach(app(RUHIG), app(450)), ...stoerung });
    const kurz = await zeigeVerlauf({ art: "kurz", ...UNAUFFAELLIG });
    const seite = await fasseZusammen("nacht", { ergebnisse: { kurz, last: { hochgeladen: verdirb(last) } } });
    assert.match(verlaufBei(seite, "last"), FEHLT);
    assert.doesNotMatch(verlaufBei(seite, "last"), /noch kein Verlauf|auffällig/);
    assert.doesNotMatch(verlaufBei(seite, "kurz"), FEHLT);
    assert.deepEqual(seite.arten, ["kurz", "last"]);
    assert.match(seite.zeile("last").urteil, /^grün/);
  });
}

test("Lasttest: Arten ohne Ergebnis aus diesem Versuch haben auf der Seite der Reihe keinen Verlauf", async () => {
  const auffaellig = nach(app(RUHIG), app(450));
  const laeufe = { kurz: UNAUFFAELLIG, last: { ...nach(app(RUHIG), abbruch("Staging-Lastlauf abgebrochen: autodeploy_an")), lastlaufRot: true }, spitze: auffaellig, grenzen: auffaellig };
  const seite = await fahreReihe("voll", laeufe, { ausgaenge: { last: "failure", spitze: "failure" }, vonHandAbgebrochenBei: "stress" });
  assert.deepEqual(["last", "spitze", "stress", "grenzen"].map((art) => seite.zeile(art).urteil), ["abgebrochen", "abgebrochen", "abgebrochen", "nicht gestartet"]);
  assert.deepEqual(seite.verlauf.map(({ art }) => art), ["kurz"]);
});
