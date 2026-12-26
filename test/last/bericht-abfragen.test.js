import assert from "node:assert/strict";
import { test } from "node:test";

import { baueBericht } from "../../scripts/last/bericht.mjs";
import { laeufe } from "./bericht-welt.js";

const ANRUFE = "select * from anrufe where id = $1";
const MANDANTEN = "select * from mandanten where id = $1";

const abfrage = (text, aufrufe, zeitMs) => ({ text, aufrufe, zeitMs });

function berichtMit(vorher, nachher, { gepaart = true, felder = {} } = {}) {
  const seite = (listen) => laeufe(felder, listen.length).map((lauf, nummer) => (listen[nummer] === undefined ? lauf : { ...lauf, abfragen: listen[nummer] }));
  return baueBericht({ vorher: seite(vorher), nachher: seite(nachher), gepaart });
}

function zellen(zeile) {
  return zeile.split(/(?<!\\)\|/).slice(1, -1).map((zelle) => zelle.trim());
}

function abfragenTabellen({ markdown }) {
  return markdown.split(/\n(?!\|)/).map((block) => block.split("\n").filter((zeile) => zeile.startsWith("|"))).filter(([kopf]) => /Aufrufe/.test(kopf ?? ""));
}

function abfragenZeilen(bericht) {
  const tabellen = abfragenTabellen(bericht);
  assert.equal(tabellen.length, 1, `der Bericht hat eine Tabelle der Abfragen: ${bericht.markdown}`);
  const [kopf, , ...zeilen] = tabellen[0].map(zellen);
  const spalte = (was, seite) => {
    const stelle = kopf.findIndex((name) => was.test(name) && seite.test(name));
    assert.notEqual(stelle, -1, `die Tabelle hat eine Spalte ${was} ${seite}: ${kopf}`);
    return stelle;
  };
  const spalten = [[/Aufrufe/i, /vorher/i], [/Zeit/i, /vorher/i], [/Aufrufe/i, /nachher/i], [/Zeit/i, /nachher/i]].map(([was, seite]) => spalte(was, seite));
  return zeilen.map((werte) => {
    assert.equal(werte.length, kopf.length, `jede Zeile hat so viele Zellen wie der Kopf: ${werte}`);
    const code = /^`([^`]+)`$/.exec(werte[0]);
    assert.ok(code, `der Abfragetext steht als Code ohne Backtick darin: ${werte[0]}`);
    return [code[1].replaceAll("\\|", "|"), ...spalten.map((stelle) => (werte[stelle] === "–" ? "–" : Number.parseFloat(werte[stelle])))];
  });
}

test("Dieselbe Abfrage steht mit Aufrufen und Zeit beider Seiten in einer Zeile, auch bei anderer Reihenfolge", () => {
  const bericht = berichtMit([[abfrage(ANRUFE, 10, 500), abfrage(MANDANTEN, 20, 300)]], [[abfrage(MANDANTEN, 21, 310), abfrage(ANRUFE, 11, 400)]]);
  assert.deepEqual(abfragenZeilen(bericht), [
    [ANRUFE, 10, 500, 11, 400],
    [MANDANTEN, 20, 300, 21, 310],
  ]);
});

test("Lange Abfragen, die sich erst am Ende unterscheiden, bleiben getrennt", () => {
  const lang = `select ${"spalte, ".repeat(60)}id from anrufe where `;
  const bericht = berichtMit([[abfrage(`${lang}a = $1`, 10, 500), abfrage(`${lang}b = $1`, 20, 300)]], [[abfrage(`${lang}b = $1`, 21, 310), abfrage(`${lang}a = $1`, 11, 400)]]);
  assert.deepEqual(abfragenZeilen(bericht).map(([, ...werte]) => werte), [
    [10, 500, 11, 400],
    [20, 300, 21, 310],
  ]);
});

test("Gezeigt wird der Durchschnitt der Läufe, die eine Abfrage nennen, mehrfache Nennung in einem Lauf wird summiert", () => {
  const bericht = berichtMit(
    [[abfrage(ANRUFE, 10, 100), abfrage(ANRUFE, 20, 200)], [abfrage(ANRUFE, 50, 500)], [abfrage(MANDANTEN, 1, 150)]],
    [[abfrage(ANRUFE, 10, 200)], undefined, [abfrage(ANRUFE, 30, 220)]],
  );
  assert.deepEqual(abfragenZeilen(bericht), [
    [ANRUFE, 40, 400, 20, 210],
    [MANDANTEN, 1, 150, "–", "–"],
  ]);
});

test("Nennt nur eine Seite Abfragen, steht auf der anderen ein Strich statt 0", () => {
  assert.deepEqual(abfragenZeilen(berichtMit([undefined], [[abfrage(ANRUFE, 10, 500)]])), [[ANRUFE, "–", "–", 10, 500]]);
  assert.deepEqual(abfragenZeilen(berichtMit([[abfrage(ANRUFE, 10, 500)]], [undefined])), [[ANRUFE, 10, 500, "–", "–"]]);
});

test("Oben steht die teuerste Abfrage nach der höheren Zeit beider Seiten, höchstens 20", () => {
  const nummern = Array.from({ length: 25 }, (_, nummer) => nummer + 1);
  const name = (nummer) => `select ${nummer} from anrufe`;
  const vorher = nummern.map((nummer) => abfrage(name(nummer), 1, nummer % 2 === 0 ? nummer * 100 : 1));
  const nachher = nummern.map((nummer) => abfrage(name(nummer), 1, nummer % 2 === 0 ? 1 : nummer * 100));
  const texte = abfragenZeilen(berichtMit([vorher], [nachher])).map(([text]) => text);
  assert.deepEqual(texte, nummern.toReversed().slice(0, 20).map(name));
});

test("Eine viel teurere Abfrage ändert kein Urteil und bekommt selbst keines", () => {
  const bericht = berichtMit([[abfrage(ANRUFE, 10, 100)]], [[abfrage(ANRUFE, 10, 9000)]]);
  assert.equal(bericht.urteil, "kein Unterschied");
  assert.deepEqual(bericht.zeilen.map(({ kennzahl }) => kennzahl), ["fehler", "verloreneAnrufe", "abgelehnt"]);
  const [tabelle] = abfragenTabellen(bericht);
  assert.ok(tabelle, bericht.markdown);
  assert.doesNotMatch(tabelle.join("\n"), /Urteil|schlechter|auffällig/i);
});

for (const [name, gepaart] of [["Vergleich", true], ["Verlauf", false]]) {
  test(`Im ${name} stehen die Abfragen unter allen Kennzahlen und Routen`, () => {
    const liste = [abfrage(ANRUFE, 10, 500)];
    const bericht = berichtMit([liste, liste, liste], [liste, liste, liste], { gepaart, felder: { routen: { route_app: { istMs: [100, 100, 100] } } } });
    assert.deepEqual(abfragenZeilen(bericht), [[ANRUFE, 10, 500, 10, 500]]);
    const tabellenzeilen = bericht.markdown.split("\n").filter((zeile) => zeile.startsWith("|"));
    assert.ok(tabellenzeilen.at(-1).includes(ANRUFE), bericht.markdown);
    assert.ok(tabellenzeilen.some((zeile) => zeile.includes("route_app")), bericht.markdown);
  });

  test(`Im ${name} entfällt der Abschnitt, wenn keine Seite Abfragen nennt`, () => {
    for (const leer of [undefined, []]) {
      const { markdown } = berichtMit([leer, leer, leer], [leer, leer, leer], { gepaart });
      assert.doesNotMatch(markdown, /Abfrage/i);
    }
  });
}

test("Senkrechter Strich, Backtick und Zeilenumbruch im Text zerstören die Tabelle nicht", () => {
  const liste = [abfrage("select a || b,\n  `c`\r\nfrom anrufe", 10, 500)];
  const zeilen = abfragenZeilen(berichtMit([liste], [liste]));
  assert.equal(zeilen.length, 1);
  const [text, ...werte] = zeilen[0];
  assert.match(text, /^select a \|\| b, .c. from anrufe$/);
  assert.deepEqual(werte, [10, 500, 10, 500]);
});
