import assert from "node:assert/strict";
import { test } from "node:test";

import { ART_IM_TEXT, fasseZusammen, LAUF, linkZumJob, VOLL } from "./lasttest-zusammenfassung-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

const COMMIT_KURZ = COMMIT.slice(0, 7);
const NICHT_GEMESSEN = "nicht gemessen";

const messung = (felder = {}) => ({ gueltig: true, fehlerquoteProzent: 0.25, verloreneAnrufe: 0, wartezeitSekunden: 1, routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 100 }], ...felder });
const gruen = (felder) => ({ ergebnis: messung(felder), urteil: { gruen: true, gruende: [] } });
const rot = (gruende, felder) => ({ ergebnis: messung(felder), urteil: { gruen: false, gruende } });
const abbruch = (text) => ({ abbruch: text });

function nenntBei({ text }, art, erwartet) {
  const stelle = text.indexOf(erwartet);
  assert.notEqual(stelle, -1, `auf der Seite steht „${erwartet}“: ${text}`);
  assert.equal(text.slice(0, stelle).match(ART_IM_TEXT)?.at(-1), art, `„${erwartet}“ steht bei ${art}: ${text}`);
}

const urteilsworte = (seite) => VOLL.map((art) => /^(grün|rot|abgebrochen|nicht gestartet)/.exec(seite.zeile(art).urteil)?.[0]);
const sagtKurzWarNichtGruen = ({ ausserhalb }) => ausserhalb.some((zeile) => /\bkurz\b/.test(zeile) && zeile.includes("nicht grün"));
const alleGruen = (arten) => Object.fromEntries(arten.map((art) => [art, gruen()]));

for (const [was, arten] of [["nacht", ["kurz", "last"]], ["voll", VOLL], ["grenzen", ["kurz", "grenzen"]], ["skalieren", ["kurz", "skalieren"]], ["kurz", ["kurz"]]]) {
  test(`Lasttest: nach der Reihe ${was} steht auf der Seite des Laufs der Commit und je gefahrener Art Urteil, Kennzahlen und Link zum Job`, async () => {
    const seite = await fasseZusammen(was, { ergebnisse: alleGruen(arten) });
    assert.ok(seite.kopf.includes(COMMIT_KURZ), `über der Tabelle steht der Commit: ${seite.kopf}`);
    assert.deepEqual(seite.arten, arten);
    for (const art of arten) {
      const { urteil, fehlerquote, verlorene, route, link } = seite.zeile(art);
      assert.match(urteil, /^grün/, art);
      assert.match(fehlerquote, /^0[.,]25 ?%$/, art);
      assert.equal(verlorene, "0", art);
      assert.equal(route, "route_place_call: 100 von 1000 ms (10 %)", art);
      assert.ok(link.includes(`(${linkZumJob(art)})`), `${art}: ${link}`);
    }
    assert.ok(!sagtKurzWarNichtGruen(seite), seite.text);
  });
}

test("Lasttest: bei jeder roten Art stehen ihre eigenen Gründe, die anderen Arten bleiben grün", async () => {
  const ergebnisse = { ...alleGruen(VOLL), last: rot(["fehlerquote", "route_ueber_budget:route_app"]), dauer: rot(["verlorene_anrufe"], { verloreneAnrufe: 3 }) };
  const seite = await fasseZusammen("voll", { ergebnisse, ausgaenge: { last: "failure", dauer: "failure" } });
  assert.deepEqual(urteilsworte(seite), ["grün", "rot", "grün", "grün", "rot", "grün", "grün", "grün"]);
  nenntBei(seite, "last", "fehlerquote");
  nenntBei(seite, "last", "route_ueber_budget:route_app");
  nenntBei(seite, "dauer", "verlorene_anrufe");
  assert.equal(seite.zeile("dauer").verlorene, "3");
});

const OHNE_ZAHLEN = [
  ["bricht vor der Messung ab", "failure", abbruch("Staging-Lastlauf abgebrochen: autodeploy_an: Auto-Deploy abschalten"), "autodeploy_an: Auto-Deploy abschalten"],
  ["wird an der Frist beendet", "cancelled", abbruch("Der Lauf wurde ohne Ergebnis beendet"), "Der Lauf wurde ohne Ergebnis beendet"],
  ["scheitert, bevor es ein Ergebnis gibt", "failure", undefined, "kein Ergebnis"],
  ["endet grün, ihr Ergebnis fehlt aber", "success", undefined, "kein Ergebnis"],
];

for (const [fall, ausgang, ergebnis, erwartet] of OHNE_ZAHLEN) {
  test(`Lasttest: eine Art ${fall}: auf der Seite steht abgebrochen mit dem Grund und keine Zahl`, async () => {
    const seite = await fasseZusammen("nacht", { ergebnisse: { kurz: gruen(), last: ergebnis }, ausgaenge: { last: ausgang } });
    const { urteil, fehlerquote, verlorene, route, link } = seite.zeile("last");
    assert.match(urteil, /^abgebrochen/);
    nenntBei(seite, "last", erwartet);
    assert.deepEqual([fehlerquote, verlorene, route], [NICHT_GEMESSEN, NICHT_GEMESSEN, NICHT_GEMESSEN]);
    assert.ok(link.includes(`(${linkZumJob("last")})`), link);
    assert.match(seite.zeile("kurz").urteil, /^grün/);
  });
}

test("Lasttest: grün heißt eine Art nur, wenn ihr Job und ihr Ergebnis grün sind", async () => {
  const ergebnisse = { ...alleGruen(["kurz", "last", "spitze"]), spitze: rot(["wartezeit"]) };
  const seite = await fasseZusammen("voll", { ergebnisse, ausgaenge: { last: "failure" } });
  assert.match(seite.zeile("kurz").urteil, /^grün/);
  assert.match(seite.zeile("last").urteil, /^(rot|abgebrochen)/, "der Job war rot, etwa weil sein Artefakt von einem früheren Versuch stammt");
  assert.match(seite.zeile("spitze").urteil, /^rot/, "das Ergebnis war rot");
});

test("Lasttest: ist die Messung einer Art ungültig, steht das mit Grund beim Urteil", async () => {
  const seite = await fasseZusammen("nacht", { ergebnisse: { kurz: gruen(), last: gruen({ gueltig: false, grund: "Ersatz ausgelastet: CPU 97 %" }) } });
  assert.match(seite.zeile("last").urteil, /ungültig/);
  nenntBei(seite, "last", "Ersatz ausgelastet: CPU 97 %");
  assert.doesNotMatch(seite.zeile("kurz").urteil, /ungültig/);
});

for (const [ausgang, ergebnis, urteil] of [["failure", rot(["fehlerquote"]), /^rot/], ["cancelled", undefined, /^abgebrochen/]]) {
  test(`Lasttest: endet die kurze Probe mit ${ausgang}, steht jede weitere geplante Art als nicht gestartet da und der Grund dabei`, async () => {
    const seite = await fasseZusammen("voll", { ergebnisse: { kurz: ergebnis }, ausgaenge: { kurz: ausgang } });
    assert.deepEqual(seite.arten, VOLL);
    assert.match(seite.zeile("kurz").urteil, urteil);
    for (const art of VOLL.slice(1)) {
      const { urteil: ohneStart, fehlerquote, verlorene, route } = seite.zeile(art);
      assert.match(ohneStart, /^nicht gestartet/, art);
      assert.doesNotMatch(`${fehlerquote}${verlorene}${route}`, /\d/, art);
    }
    assert.ok(sagtKurzWarNichtGruen(seite), `ein Satz sagt, dass kurz nicht grün war: ${seite.text}`);
  });
}

test("Lasttest: bricht jemand die Reihe von Hand ab, zeigt die Seite den Stand bis dahin und schiebt es nicht auf die kurze Probe", async () => {
  const seite = await fasseZusammen("voll", { ergebnisse: { ...alleGruen(["kurz", "last"]), spitze: abbruch("Der Lauf wurde ohne Ergebnis beendet") }, vonHandAbgebrochenBei: "spitze" });
  assert.deepEqual(urteilsworte(seite), ["grün", "grün", "abgebrochen", ...Array(5).fill("nicht gestartet")]);
  assert.ok(!sagtKurzWarNichtGruen(seite), seite.text);
});

const route = (name, istMs, budgetMs) => ({ name, istMs, budgetMs });
const LANGSAMSTE = [
  ["die mit dem höchsten Anteil am Budget, nicht die mit den meisten Millisekunden", [route("route_place_call", 700, 1000), route("route_anruf_status", 450, 500)], "route_anruf_status: 450 von 500 ms (90 %)"],
  ["auch über ihrem Budget genannt, in ganzen Millisekunden", [route("route_place_call", 1199.6, 1000), route("route_app", 1100.2, 1000)], "route_place_call: 1200 von 1000 ms (120 %)"],
  ["nie eine ohne Budget oder ohne Messwert", [route("route_abo", 9000, null), route("route_app_login", undefined, 1000), route("route_app", 100, 1000)], "route_app: 100 von 1000 ms (10 %)"],
  ["nicht gemessen, wenn keine Route Budget und Messwert hat", [route("route_abo", 9000, null), route("route_app", undefined, 1000)], NICHT_GEMESSEN],
];

for (const [fall, routen, erwartet] of LANGSAMSTE) {
  test(`Lasttest: die langsamste Route ist ${fall}`, async () => {
    const seite = await fasseZusammen("kurz", { ergebnisse: { kurz: gruen({ routen }) } });
    assert.equal(seite.zeile("kurz").route, erwartet);
  });
}

for (const [fall, fehlt] of [["fehlen", undefined], ["leer sind", null]]) {
  test(`Lasttest: wenn Messwerte ${fall}, steht dort „nicht gemessen“ und nie 0`, async () => {
    const ergebnis = rot(["messwert_fehlt:fehlerquote"], { fehlerquoteProzent: fehlt, verloreneAnrufe: fehlt, routen: fehlt });
    const { fehlerquote, verlorene, route: langsamste } = (await fasseZusammen("kurz", { ergebnisse: { kurz: ergebnis }, ausgaenge: { kurz: "failure" } })).zeile("kurz");
    assert.deepEqual([fehlerquote, verlorene, langsamste], [NICHT_GEMESSEN, NICHT_GEMESSEN, NICHT_GEMESSEN]);
  });
}

test("Lasttest: bei stress sagt die Seite, dass die Zahlen für die erste Stufe gelten, ohne stress nicht", async () => {
  assert.match((await fasseZusammen("stress", { ergebnisse: alleGruen(["kurz", "stress"]) })).text, /erste[nr]? Stufe/);
  assert.doesNotMatch((await fasseZusammen("nacht", { ergebnisse: alleGruen(["kurz", "last"]) })).text, /erste[nr]? Stufe/);
});

for (const github of ["gestört", "nicht erreichbar"]) {
  test(`Lasttest: ist GitHub bei der Frage nach den Jobs ${github}, erscheint die Tabelle trotzdem und verlinkt den Lauf`, async () => {
    const seite = await fasseZusammen("nacht", { github, ergebnisse: { kurz: gruen(), last: rot(["fehlerquote"]) }, ausgaenge: { last: "failure" } });
    assert.match(seite.zeile("kurz").urteil, /^grün/);
    assert.match(seite.zeile("last").urteil, /^rot/);
    for (const art of ["kurz", "last"]) assert.ok(seite.zeile(art).link.includes(`(${LAUF})`), seite.zeile(art).link);
  });
}

test("Lasttest: lassen sich die Ergebnisse nicht laden, erscheint die Tabelle trotzdem, und keine Art steht als grün da", async () => {
  const seite = await fasseZusammen("nacht", { ergebnisse: alleGruen(["kurz", "last"]), ladenScheitert: true });
  assert.deepEqual(seite.arten, ["kurz", "last"]);
  for (const art of seite.arten) assert.match(seite.zeile(art).urteil, /^abgebrochen/, art);
});

test("Lasttest: senkrechte Striche und Zeilenumbrüche in einem Abbruchtext zerreißen die Tabelle nicht", async () => {
  const text = "Staging-Lastlauf abgebrochen: autodeploy_an: abschalten | zugaenge_fehlen: anlegen\n\n| noch | eine | Zeile |\r\nEnde";
  const seite = await fasseZusammen("voll", { ergebnisse: { ...alleGruen(VOLL), last: abbruch(text) }, ausgaenge: { last: "failure" } });
  assert.deepEqual(seite.arten, VOLL);
  assert.match(seite.zeile("last").urteil, /^abgebrochen/);
  nenntBei(seite, "last", "autodeploy_an: abschalten | zugaenge_fehlen: anlegen | noch | eine | Zeile | Ende");
  assert.deepEqual(seite.ausserhalb.filter((zeile) => zeile.startsWith("|")), [], "der Abbruchtext bringt keine eigenen Tabellenzeilen mit");
});
