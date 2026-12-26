import assert from "node:assert/strict";

const JE_ANRUF = ["anweisungen", "serverCpuMs", "datenbankCpuMs", "datenbankZeitMs"];
export const GRUND = "Ersatz-Server über 80 % CPU";
export const VERLORENE_ANRUFE = /verlorene[nr]? Anrufe?/i;
export const FEHLT = undefined;

function ergebnis(felder, nummer) {
  const { routen = {}, ...werte } = felder;
  const gebaut = { verpassteStarts: 0, jeAnruf: {} };
  for (const [name, reihe] of Object.entries(werte)) {
    const ziel = JE_ANRUF.includes(name) ? gebaut.jeAnruf : gebaut;
    ziel[name] = reihe[nummer];
  }
  gebaut.routen = Object.entries(routen).map(([name, { mittelMs, istMs }]) => ({ name, mittelMs: mittelMs?.[nummer], istMs: istMs?.[nummer] }));
  return gebaut;
}

export function laeufe(felder = {}, anzahl = 3) {
  const nullen = Array.from({ length: anzahl }, () => 0);
  return nullen.map((_, nummer) => ergebnis({ httpFehlgeschlagen: nullen, ablaufFehler: nullen, abgelehnt: nullen, fehlerquoteProzent: nullen, verloreneAnrufe: nullen, ...felder }, nummer));
}

export function ersterSatz({ markdown }) {
  return markdown.split("\n")[0];
}

export function zeile({ zeilen }, kennzahl, route) {
  const treffer = zeilen.filter((eintrag) => eintrag.kennzahl === kennzahl && eintrag.route === route);
  assert.equal(treffer.length, 1, `genau eine Zeile ${kennzahl} ${route ?? ""}, war: ${JSON.stringify(zeilen)}`);
  return treffer[0];
}

function fast(ist, soll, was) {
  assert.ok(typeof ist === "number" && Math.abs(ist - soll) < 1e-6, `${was}: erwartet ${soll}, war ${ist}`);
}

export function zeigt(eintrag, { vorher, nachher, unterschiedProzent, urteil }) {
  for (const [feld, soll] of Object.entries({ vorher, nachher, unterschiedProzent })) {
    if (soll === null) assert.equal(eintrag[feld], null, `${eintrag.kennzahl} ${feld}`);
    else fast(eintrag[feld], soll, `${eintrag.kennzahl} ${feld}`);
  }
  assert.equal(eintrag.urteil, urteil);
}

export function nenntZahl(satz, zahl) {
  assert.match(satz, new RegExp(`(?<![\\d.,])${zahl}(?!\\d|[.,]\\d)`), `der erste Satz nennt die Zahl ${zahl}`);
}
