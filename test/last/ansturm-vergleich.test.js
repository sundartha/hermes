import assert from "node:assert/strict";
import test from "node:test";

import { COMMIT, DIESER_LAUF, frueher, gemessen, GROESSE, nachtlaufMit, nachtlaufNach, NICHTS_ABGELEGT, ueberDurchgang, ungueltig } from "./ansturm-lauf-welt.js";

const FRIST_MS = 300;
const COMMIT_DAVOR = "a".repeat(40);
const COMMIT_ANDERER = "b".repeat(40);
const NOCH_KEIN_VERGLEICH = /noch kein Vergleich/i;
const VERGLEICH_FEHLT = /Vergleich[^.]*fehlt|fehlt[^.]*Vergleich/i;
const FAST_NIEMAND = "In dieser Größe kommt fast niemand an, eine Verschlechterung ist kaum messbar.";
const UEBERLASTET = "Lasttreiber mit 92 % CPU";

const fuenfMal = (angekommen) => Array.from({ length: 5 }, () => gemessen(angekommen));

function laufJson(durchschnitt, abstand, abweichend = {}) {
  const angekommen = [durchschnitt, durchschnitt - abstand / 2, durchschnitt + abstand / 2, durchschnitt, durchschnitt];
  const durchgaenge = angekommen.map((anzahl, stelle) => ({ durchgang: stelle + 1, gueltig: true, angekommen: anzahl }));
  return { commit: COMMIT_DAVOR, groesse: GROESSE, kaeufer: 1000, gueltig: true, durchschnitt, abstand, durchgaenge, ...abweichend };
}

const andere = (abweichend) => laufJson(500, 300, { commit: COMMIT_ANDERER, ...abweichend });
const mitServer = (abweichend) => ({ ...GROESSE, server: { ...GROESSE.server, ...abweichend } });
const mitDatenbank = (abweichend) => ({ ...GROESSE, datenbank: { ...GROESSE.datenbank, ...abweichend } });
const NUR_ZWEI_GUELTIG = andere({
  gueltig: false,
  grund: "nur 2 von 5 Durchgängen sind gültig",
  durchschnitt: undefined,
  abstand: undefined,
  durchgaenge: [1, 2, 3, 4, 5].map((durchgang) => ({ durchgang, gueltig: durchgang <= 2, angekommen: 500 })),
});

const ohneTabelleUndAdressen = (seite) => seite.replace(/^\|.*$/gm, "").replace(/https?:\/\/[^\s)]+/g, "");
const nenntZahl = (text, zahl) => new RegExp(`(?<![\\w,])${zahl}(?![\\w]|,\\d)`).test(text);

function vergleichtMit(seite, { dieser, letzter, schwankung, commit = COMMIT_DAVOR }) {
  const text = ohneTabelleUndAdressen(seite);
  assert.match(text, /Schwankung/, `die Seite nennt die übliche Schwankung: ${seite}`);
  const fehlend = [dieser, letzter, schwankung].filter((zahl) => !nenntZahl(text, zahl));
  assert.deepEqual(fehlend, [], `diese Zahlen fehlen neben der Tabelle: ${text}`);
  assert.ok(seite.includes(`https://github.com/sundartha/hermes/compare/${commit}...${COMMIT}`), `die Seite verlinkt den Vergleich der Commits ${commit} und ${COMMIT}: ${seite}`);
}

test("Kommen 891 statt 912 Käufer an und schwankt es sonst um 20, ist der Lauf rot, nennt den Vergleich und legt sein Ergebnis trotzdem ab", async () => {
  const { rot, seite, laufJson: abgelegt } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20))] }, ...fuenfMal(891));
  vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20 });
  assert.match(ohneTabelleUndAdressen(seite), /schlechter/i);
  assert.equal(rot, true, "21 Käufer weniger sind mehr als die Schwankung von 20");
  assert.equal(abgelegt?.durchschnitt, 891, "das Ergebnis liegt auch am roten Lauf");
});

test("Kommen 892 statt 912 Käufer an und schwankt es sonst um 20, ist der Lauf grün und nennt denselben Vergleich", async () => {
  const { rot, seite, ausgabe } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20))] }, ...fuenfMal(892));
  vergleichtMit(seite, { dieser: 892, letzter: 912, schwankung: 20 });
  assert.equal(rot, false, ausgabe);
});

test("Was ein Lauf ablegt, ist in der nächsten Nacht der Maßstab", async () => {
  const gestern = await nachtlaufMit(gemessen(902), gemessen(922), gemessen(912), gemessen(912), gemessen(912));
  const { rot, seite } = await nachtlaufNach({ vorher: [frueher(gestern.laufJson)] }, ...fuenfMal(891));
  vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20, commit: COMMIT });
  assert.equal(rot, true, "21 Käufer weniger sind mehr als die Schwankung von 20");
});

test("Die Schwankung stammt aus den letzten fünf Läufen, ein sechster davor zählt nicht mehr", async () => {
  const vorher = [laufJson(912, 300), laufJson(912, 30), laufJson(912, 4), laufJson(912, 4), laufJson(912, 4), laufJson(912, 4)].map((lauf) => frueher(lauf));
  const { rot, seite, ausgabe } = await nachtlaufNach({ vorher }, ...fuenfMal(885));
  vergleichtMit(seite, { dieser: 885, letzter: 912, schwankung: 30 });
  assert.equal(rot, false, ausgabe);
});

for (const [fall, ausgenommen] of [
  ["ein Lauf eines anderen Zweigs", frueher(andere(), { zweig: "feature/probe" })],
  ["ein Lauf aus einem Fork, dessen Zweig auch master heißt", frueher(andere(), { ausFork: true })],
  ["ein abgelaufenes Artefakt", frueher(andere(), { abgelaufen: true })],
  ["ein ungültiger Lauf", frueher(NUR_ZWEI_GUELTIG)],
  ["der eigene Lauf aus einem früheren Versuch", frueher(andere(), { lauf: DIESER_LAUF })],
  ["ein Lauf aus der Zeit mit nur einem Durchgang", frueher(undefined, { dateien: gemessen(500) })],
  ["ein Lauf mit 250 Käufern", frueher(andere({ kaeufer: 250, durchschnitt: 200, abstand: 100 }))],
  ["ein Lauf mit einem Server mehr", frueher(andere({ groesse: mitServer({ anzahl: 3 }) }))],
  ["ein Lauf mit mehr CPU je Server", frueher(andere({ groesse: mitServer({ cpu: 1 }) }))],
  ["ein Lauf mit mehr Speicher je Server", frueher(andere({ groesse: mitServer({ speicherMb: 2048 }) }))],
  ["ein Lauf mit mehr CPU für die Datenbank", frueher(andere({ groesse: mitDatenbank({ cpu: 0.5 }) }))],
  ["ein Lauf mit mehr Speicher für die Datenbank", frueher(andere({ groesse: mitDatenbank({ speicherMb: 1024 }) }))],
]) {
  test(`Maßstab des Ansturms: ${fall} zählt nicht, verglichen wird mit dem Lauf davor`, async () => {
    const { rot, seite } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20)), ausgenommen] }, ...fuenfMal(891));
    vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20 });
    assert.equal(rot, true, "gegenüber dem Lauf davor ist es schlechter geworden");
  });
}

test("Ein Lauf auf einem Zweig vergleicht sich mit master und nicht mit dem letzten Lauf seines Zweigs", async () => {
  const zweig = "feature/probe";
  const vorher = [frueher(laufJson(912, 20)), frueher(andere(), { zweig })];
  const { rot, seite } = await nachtlaufNach({ zweig, vorher }, ...fuenfMal(891));
  vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20 });
  assert.equal(rot, true, "gegenüber master ist es schlechter geworden");
});

test("Gibt es keinen früheren Lauf, steht „noch kein Vergleich“ da, und der Lauf ist grün", async () => {
  const { rot, seite, ausgabe } = await nachtlaufMit(...fuenfMal(1));
  assert.match(seite, NOCH_KEIN_VERGLEICH);
  assert.doesNotMatch(seite, VERGLEICH_FEHLT);
  assert.equal(rot, false, ausgabe);
});

const mitAndererGroesse = (anzahl) => Array.from({ length: anzahl }, () => frueher(andere({ groesse: mitServer({ anzahl: 3 }) })));

test("Zählt erst der 30. Lauf vor diesem, ist er der Maßstab, auch wenn dazwischen Läufe anderer Zweige liegen", async () => {
  const vorher = [frueher(laufJson(912, 20)), ...mitAndererGroesse(29), frueher(andere(), { zweig: "feature/probe" }), frueher(andere(), { zweig: "feature/probe" })];
  const { rot, seite } = await nachtlaufNach({ vorher }, ...fuenfMal(891));
  vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20 });
  assert.equal(rot, true, "gegenüber dem 30. Lauf davor ist es schlechter geworden");
});

test("Zählt unter den letzten 30 Läufen von master keiner, steht „noch kein Vergleich“ da, und der Lauf ist grün", async () => {
  const { rot, seite, ausgabe } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20)), ...mitAndererGroesse(30)] }, ...fuenfMal(891));
  assert.match(seite, NOCH_KEIN_VERGLEICH);
  assert.equal(rot, false, ausgabe);
});

for (const [fall, lage, grund] of [
  ["GitHub die Liste mit 500 beantwortet", { github: "gestört" }, /500/],
  ["GitHub nicht erreichbar ist", { github: "nicht erreichbar" }, /fetch failed|nicht erreichbar/i],
  ["GitHub auf die Frage nach der Liste nie antwortet", { github: "hängt", fristMs: FRIST_MS }, /Frist/],
  ["der Download scheitert", { vorher: [frueher(laufJson(912, 20), { download: "scheitert" })] }, /502/],
  ["der Download hängt", { vorher: [frueher(laufJson(912, 20), { download: "hängt" })], fristMs: FRIST_MS }, /Frist/],
]) {
  test(`Wenn ${fall}, ist der Lauf rot, sagt, dass der Vergleich fehlt und warum, und zeigt sein Ergebnis trotzdem`, async () => {
    const { rot, seite, laufJson: abgelegt } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20))], ...lage }, ...fuenfMal(912));
    assert.match(seite, VERGLEICH_FEHLT);
    assert.match(ohneTabelleUndAdressen(seite), grund);
    assert.doesNotMatch(seite, NOCH_KEIN_VERGLEICH);
    assert.equal(rot, true, "sonst bliebe eine Verschlechterung unbemerkt");
    assert.match(seite, /Im Durchschnitt kamen 912 von 1000 Käufern/);
    assert.equal(abgelegt?.durchschnitt, 912, "das Ergebnis liegt trotzdem am Lauf");
  });
}

test("Ein ungültiger Lauf wird nicht verglichen und ist nicht rot, auch wenn GitHub gerade gestört ist", async () => {
  const durchgaenge = [gemessen(300), gemessen(300), ungueltig(10, UEBERLASTET), ungueltig(10, UEBERLASTET), ungueltig(10, UEBERLASTET)];
  const { rot, seite, ausgabe } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20))], github: "gestört" }, ...durchgaenge);
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /^Ungültig: nur 2 von 5 Durchgängen sind gültig/);
  assert.doesNotMatch(seite, /\/compare\/|Vergleich[^.]*fehlt/);
});

test("Hat ein Durchgang kein Ergebnis, steht der Vergleich der übrigen vier trotzdem auf der Seite des roten Laufs", async () => {
  const { rot, seite } = await nachtlaufNach({ vorher: [frueher(laufJson(912, 20))] }, gemessen(891), gemessen(891), NICHTS_ABGELEGT, gemessen(891), gemessen(891));
  assert.equal(rot, true, "ein Durchgang ohne Ergebnis macht den Lauf rot");
  assert.match(ueberDurchgang(seite, 3), /hat nichts abgelegt/);
  vergleichtMit(seite, { dieser: 891, letzter: 912, schwankung: 20 });
});

test("Kam in der Nacht davor niemand an und jetzt wieder niemand, ist der Lauf grün und sagt, dass eine Verschlechterung kaum messbar ist", async () => {
  const { rot, seite, ausgabe } = await nachtlaufNach({ vorher: [frueher(laufJson(0, 0))] }, ...fuenfMal(0));
  assert.ok(seite.includes(FAST_NIEMAND), seite);
  assert.equal(rot, false, ausgabe);
});

test("Kamen im Vergleichslauf 49 von 1000 Käufern an, steht da, dass eine Verschlechterung kaum messbar ist", async () => {
  const { seite } = await nachtlaufNach({ vorher: [frueher(laufJson(49, 2))] }, ...fuenfMal(60));
  assert.ok(seite.includes(FAST_NIEMAND), seite);
});

test("Kamen im Vergleichslauf 50 von 1000 Käufern an, fehlt der Hinweis, dass eine Verschlechterung kaum messbar ist", async () => {
  const { seite } = await nachtlaufNach({ vorher: [frueher(laufJson(50, 2))] }, ...fuenfMal(40));
  vergleichtMit(seite, { dieser: 40, letzter: 50, schwankung: 2 });
  assert.ok(!seite.includes(FAST_NIEMAND), seite);
});
