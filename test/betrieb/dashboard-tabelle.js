import assert from "node:assert/strict";

const NACHKOMMASTELLEN = 3;
const ALS_ANTEIL = "percentunit";
const OHNE_EINHEIT = new Set([undefined, "none", "short"]);

function alsTabelle({ refId, reihen }, anzahlAbfragen) {
  const wertspalte = anzahlAbfragen > 1 ? `Value #${refId}` : "Value";
  const zeilen = reihen.map(({ metric, value: [zeit, wert] }) => ({ Time: zeit, ...metric, [wertspalte]: Number(wert) }));
  return { spalten: [...new Set(zeilen.flatMap(Object.keys))], zeilen };
}

const merkmaleVon = (zeile) => JSON.stringify(Object.entries(zeile).filter(([spalte]) => !spalte.startsWith("Value")).toSorted(([a], [b]) => a.localeCompare(b)));

function verschmelze(tabellen) {
  const zeilen = new Map();
  for (const zeile of tabellen.flatMap((tabelle) => tabelle.zeilen)) {
    zeilen.set(merkmaleVon(zeile), { ...zeilen.get(merkmaleVon(zeile)), ...zeile });
  }
  return { spalten: [...new Set(tabellen.flatMap(({ spalten }) => spalten))], zeilen: [...zeilen.values()] };
}

function ordne({ spalten, zeilen }, { excludeByName: versteckt = {}, indexByName: platz = {}, renameByName: neuerName = {} }) {
  const platzVon = (spalte) => platz[spalte] ?? Number.MAX_SAFE_INTEGER;
  const sichtbar = spalten.filter((spalte) => !versteckt[spalte]).toSorted((eins, zwei) => platzVon(eins) - platzVon(zwei));
  const name = (spalte) => neuerName[spalte] || spalte;
  return {
    spalten: sichtbar.map(name),
    zeilen: zeilen.map((zeile) => Object.fromEntries(sichtbar.filter((spalte) => spalte in zeile).map((spalte) => [name(spalte), zeile[spalte]]))),
  };
}

const WANDLE_UM = {
  merge: (tabellen) => [verschmelze(tabellen)],
  organize: (tabellen, options) => tabellen.map((tabelle) => ordne(tabelle, options)),
};

function wandleUm(tabellen, { id, options }) {
  assert.ok(WANDLE_UM[id], `Die Umwandlung ${id} kennt der Nachbau der Tabelle nicht`);
  return WANDLE_UM[id](tabellen, options);
}

const vergleiche = (eins, zwei) => (typeof eins === "string" ? eins.localeCompare(zwei) : eins - zwei);

function sortiere(zeilen, [sortierung]) {
  if (sortierung === undefined) return zeilen;
  const { displayName: spalte, desc: absteigend } = sortierung;
  const aufsteigend = zeilen.toSorted((eins, zwei) => vergleiche(eins[spalte], zwei[spalte]));
  return absteigend ? aufsteigend.toReversed() : aufsteigend;
}

function darstellung(spalte, { defaults = {}, overrides = [] } = {}) {
  const eigene = overrides.filter(({ matcher }) => matcher.id === "byName" && matcher.options === spalte).flatMap(({ properties }) => properties);
  return { ...defaults, ...Object.fromEntries(eigene.map(({ id, value }) => [id, value])) };
}

function lesbarerName(wert, namen) {
  const zuordnungen = namen.filter(({ type }) => type === "value").map(({ options }) => options[wert]);
  return zuordnungen.find(Boolean)?.text ?? wert;
}

function alsText(wert, { unit: einheit, mappings: namen = [] }) {
  if (typeof wert === "string") return lesbarerName(wert, namen);
  const gerundet = Number((einheit === ALS_ANTEIL ? wert * 100 : wert).toFixed(NACHKOMMASTELLEN));
  if (einheit === ALS_ANTEIL) return `${gerundet} %`;
  return OHNE_EINHEIT.has(einheit) ? gerundet : `${gerundet} ${einheit}`;
}

export function alsZeilen({ title, transformations = [], options = {}, fieldConfig }, antworten) {
  const tabellen = transformations.reduce(wandleUm, antworten.map((antwort) => alsTabelle(antwort, antworten.length)));
  assert.equal(tabellen.length, 1, `${title}: Grafana zeigt nur eine von ${tabellen.length} Tabellen, die Abfragen sind nicht verschmolzen`);
  return sortiere(tabellen[0].zeilen, options.sortBy ?? []).map((zeile) =>
    Object.fromEntries(Object.entries(zeile).map(([spalte, wert]) => [spalte, alsText(wert, darstellung(spalte, fieldConfig))])),
  );
}
