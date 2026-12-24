import assert from "node:assert/strict";

function zellen(zeile) {
  const teile = zeile.trim().split(/(?<!\\)\|/);
  return teile.slice(1, -1).map((zelle) => zelle.trim());
}

export function tabelle(markdown) {
  const [kopf, trenner, ...rest] = markdown.split("\n").filter((zeile) => zeile.trim().startsWith("|"));
  assert.ok(kopf && trenner, `die Zusammenfassung enthält eine Tabelle, war: ${markdown}`);
  const namen = zellen(kopf);
  assert.match(kopf, /\bms\b/, "die Tabelle nennt die Einheit ms");
  const spalte = (muster) => {
    const stelle = namen.findIndex((name) => muster.test(name));
    assert.notEqual(stelle, -1, `die Tabelle hat eine Spalte ${muster}, Kopf: ${kopf}`);
    return stelle;
  };
  const [text, aufrufe, gesamt, mittel, hoechste] = [/abfrage/i, /aufrufe/i, /gesamt/i, /mittel|mittlere/i, /höchste/i].map(spalte);
  const zahl = (zelle) => Number.parseFloat(zelle.replace(",", "."));
  return rest.map((zeile) => {
    const werte = zellen(zeile);
    assert.equal(werte.length, namen.length, `jede Zeile hat so viele Zellen wie der Kopf: ${zeile}`);
    const code = /^(`+)([^`]*)\1$/.exec(werte[text]);
    assert.ok(code, `der Abfragetext steht als Code-Zelle ohne Backtick darin: ${werte[text]}`);
    return { text: code[2].replaceAll("\\|", "|").trim(), aufrufe: zahl(werte[aufrufe]), gesamt: zahl(werte[gesamt]), mittel: zahl(werte[mittel]), hoechste: zahl(werte[hoechste]) };
  });
}

export function eineZeile(zeilen, teil) {
  const treffer = zeilen.filter(({ text }) => text.includes(teil));
  assert.equal(treffer.length, 1, `genau eine Zeile nennt ${teil}, Tabelle: ${JSON.stringify(zeilen)}`);
  return treffer[0];
}
