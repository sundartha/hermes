export const SCHWELLEN_PROZENT = Object.freeze({
  anweisungen: 3,
  serverCpuMs: 10,
  datenbankCpuMs: 10,
  serverSpeicherHoechstMb: 10,
  datenbankZeitMs: 15,
  mittelMs: 15,
  istMs: 15,
});

const PROZENT = 100;
const ANSTIEG_VON_NULL = Infinity;
const RUNDUNGSREST = 1e-9;
const GANZZAHLIG_AB = 100;
const GUELTIGE_STELLEN = 3;
const LEER = "–";
const URTEIL = Object.freeze({
  besser: "besser",
  schlechter: "schlechter",
  gleich: "kein Unterschied",
  unvergleichbar: "nicht vergleichbar",
  keines: "kein Urteil",
});

const ausErgebnis = (feld) => (ergebnis) => ergebnis[feld];
const jeAnruf = (feld) => (ergebnis) => ergebnis.jeAnruf?.[feld];
const ausRoute = (feld) => (ergebnis, route) => ergebnis.routen?.find(({ name }) => name === route)?.[feld];

const KENNZAHLEN = Object.freeze([
  { feld: "fehlerquoteProzent", name: "Fehlerquote", einheit: " %", lies: ausErgebnis("fehlerquoteProzent"), istFehler: true },
  { feld: "verloreneAnrufe", name: "verlorene Anrufe", einheit: "", lies: ausErgebnis("verloreneAnrufe"), istFehler: true },
  { feld: "anweisungen", name: "Datenbankanweisungen je Anruf", einheit: "", lies: jeAnruf("anweisungen") },
  { feld: "serverCpuMs", name: "CPU-Zeit Server je Anruf", einheit: " ms", lies: jeAnruf("serverCpuMs") },
  { feld: "datenbankCpuMs", name: "CPU-Zeit Datenbank je Anruf", einheit: " ms", lies: jeAnruf("datenbankCpuMs") },
  { feld: "datenbankZeitMs", name: "Datenbankzeit je Anruf", einheit: " ms", lies: jeAnruf("datenbankZeitMs") },
  { feld: "serverSpeicherHoechstMb", name: "höchster Arbeitsspeicher", einheit: " MB", lies: ausErgebnis("serverSpeicherHoechstMb") },
]);
const ROUTEN_KENNZAHLEN = Object.freeze([
  { feld: "mittelMs", name: "Durchschnitt", einheit: " ms", lies: ausRoute("mittelMs") },
  { feld: "istMs", name: "p95", einheit: " ms", lies: ausRoute("istMs") },
]);

const istVorhanden = (wert) => Number.isFinite(wert);
const istVollstaendig = (paar) => paar.every(istVorhanden);

function mittel(werte) {
  const vorhanden = werte.filter(istVorhanden);
  return vorhanden.length === 0 ? null : vorhanden.reduce((summe, wert) => summe + wert, 0) / vorhanden.length;
}

function richtung([vorher, nachher]) {
  const rest = RUNDUNGSREST * Math.max(Math.abs(vorher), Math.abs(nachher));
  return Math.abs(nachher - vorher) <= rest ? 0 : Math.sign(nachher - vorher);
}

function unterschied(vorher, nachher) {
  if (richtung([vorher, nachher]) === 0) return 0;
  return vorher === 0 ? null : ((nachher - vorher) / Math.abs(vorher)) * PROZENT;
}

function abweichung({ unterschiedProzent }) {
  return unterschiedProzent === null ? ANSTIEG_VON_NULL : Math.abs(unterschiedProzent);
}

function gemeinsameRichtung(paare) {
  const [erste, ...weitere] = paare.map(richtung);
  return weitere.every((eine) => eine === erste) ? erste : 0;
}

function urteilNachRichtung(wohin) {
  if (wohin === 0) return URTEIL.gleich;
  return wohin > 0 ? URTEIL.schlechter : URTEIL.besser;
}

function urteilFehler(paare, zahlen) {
  const vollstaendig = paare.filter(istVollstaendig);
  if (vollstaendig.length > 0 && richtung([zahlen.vorher, zahlen.nachher]) > 0) return URTEIL.schlechter;
  if (vollstaendig.length < paare.length) return URTEIL.unvergleichbar;
  return gemeinsameRichtung(paare) < 0 ? URTEIL.besser : URTEIL.gleich;
}

function urteilLeistung(paare, zahlen, schwelle) {
  if (!paare.every(istVollstaendig)) return URTEIL.unvergleichbar;
  if (abweichung(zahlen) - schwelle <= RUNDUNGSREST) return URTEIL.gleich;
  return urteilNachRichtung(gemeinsameRichtung(paare));
}

function zahlenAus(paare) {
  const vollstaendig = paare.filter(istVollstaendig);
  const basis = vollstaendig.length > 0 ? vollstaendig : paare;
  const vorher = mittel(basis.map(([links]) => links));
  const nachher = mittel(basis.map(([, rechts]) => rechts));
  return { vorher, nachher, unterschiedProzent: vollstaendig.length > 0 ? unterschied(vorher, nachher) : null };
}

function hoechsterOhnePaar(paare) {
  return Math.max(0, ...paare.filter((paar) => !istVollstaendig(paar)).map(([, nachher]) => nachher).filter(istVorhanden));
}

function vergleicheKennzahl({ kennzahl, route }, { vorher, nachher, schwellen, hatMangel }) {
  const paare = vorher.map((lauf, nummer) => [kennzahl.lies(lauf, route), kennzahl.lies(nachher[nummer], route)]);
  if (!paare.flat().some(istVorhanden)) return [];
  const zahlen = zahlenAus(paare);
  const leistung = () => (hatMangel ? URTEIL.keines : urteilLeistung(paare, zahlen, schwellen[kennzahl.feld]));
  const urteil = kennzahl.istFehler ? urteilFehler(paare, zahlen) : leistung();
  const zeile = { kennzahl: kennzahl.feld, ...(route === undefined ? {} : { route }), ...zahlen, urteil };
  return [{ kennzahl, zeile, ohnePaar: hoechsterOhnePaar(paare) }];
}

function messreihen(laeufe) {
  const routen = new Set(laeufe.flatMap((lauf) => lauf.routen ?? []).map(({ name }) => name));
  return [
    ...KENNZAHLEN.map((kennzahl) => ({ kennzahl })),
    ...[...routen].flatMap((route) => ROUTEN_KENNZAHLEN.map((kennzahl) => ({ kennzahl, route }))),
  ];
}

function maengelEinerSeite(laeufe, seite) {
  const gruende = laeufe
    .filter(({ gueltig }) => gueltig === false)
    .map(({ grund }) => String(grund ?? "").replace(/\s+/g, " ").trim() || "kein Grund angegeben");
  const verpasst = laeufe.map(({ verpassteStarts }) => verpassteStarts).filter((anzahl) => anzahl > 0);
  return [
    ...[...new Set(gruende)].map((grund) => `${seite} ungültig (${grund})`),
    ...(verpasst.length > 0 ? [`${seite} verpasste Starts: ${verpasst.reduce((summe, anzahl) => summe + anzahl, 0)}`] : []),
  ];
}

function gesamturteil(eintraege, maengel) {
  const gibtEs = (urteil) => eintraege.some(({ zeile }) => zeile.urteil === urteil);
  const fehlerOffen = eintraege.some(({ kennzahl, zeile }) => kennzahl.istFehler && zeile.urteil === URTEIL.unvergleichbar);
  const rangfolge = [
    [maengel.length > 0, URTEIL.keines],
    [gibtEs(URTEIL.schlechter), URTEIL.schlechter],
    [fehlerOffen, URTEIL.unvergleichbar],
    [gibtEs(URTEIL.besser), URTEIL.besser],
    [gibtEs(URTEIL.gleich), URTEIL.gleich],
    [true, URTEIL.unvergleichbar],
  ];
  return rangfolge.find(([trifftZu]) => trifftZu)[1];
}

function zahlText(zahl) {
  return String(Math.abs(zahl) >= GANZZAHLIG_AB ? Math.round(zahl) : Number(zahl.toPrecision(GUELTIGE_STELLEN)));
}

function wertText(wert, einheit) {
  return wert === null ? LEER : `${zahlText(wert)}${einheit}`;
}

function unterschiedText(prozent) {
  return prozent === null ? LEER : `${prozent > 0 ? "+" : ""}${zahlText(prozent)} %`;
}

function benenne({ kennzahl, zeile, ohnePaar }) {
  const { route, vorher, nachher, unterschiedProzent, urteil } = zeile;
  const spanne = `${wertText(vorher, kennzahl.einheit)} → ${wertText(nachher, kennzahl.einheit)}`;
  const angaben = [
    ...(urteil === URTEIL.unvergleichbar ? [] : [unterschiedProzent === null ? spanne : unterschiedText(unterschiedProzent)]),
    ...(ohnePaar > 0 ? [`nachher bis zu ${wertText(ohnePaar, kennzahl.einheit)} ohne Vergleichswert`] : []),
  ];
  const name = route === undefined ? kennzahl.name : `${kennzahl.name} ${route}`;
  return angaben.length === 0 ? name : `${name} (${angaben.join(", ")})`;
}

function groessterUnterschied(eintraege) {
  const groesste = Math.max(0, ...eintraege.map(({ zeile }) => abweichung(zeile)));
  return groesste === 0 ? [] : [eintraege.find(({ zeile }) => abweichung(zeile) === groesste)];
}

function nenneKennzahlen(eintraege, urteil, gesamt) {
  const passend = eintraege.filter(({ zeile }) => zeile.urteil === urteil);
  const fehler = urteil === URTEIL.schlechter || urteil === URTEIL.unvergleichbar ? passend.filter(({ kennzahl }) => kennzahl.istFehler) : [];
  const groesster = urteil === gesamt && urteil !== URTEIL.unvergleichbar ? groessterUnterschied(passend) : [];
  const genannt = [...new Set([...fehler, ...groesster])].map(benenne);
  if (genannt.length === 0) return urteil === gesamt ? [urteil] : [];
  const vorsatz = urteil === URTEIL.gleich ? "größte Abweichung " : "";
  return [`${urteil}: ${vorsatz}${genannt.join(", ")}`];
}

function nenneAnzahlen(eintraege) {
  const anzahl = (urteil) => eintraege.filter(({ zeile }) => zeile.urteil === urteil).length;
  const [besser, schlechter, offen] = [URTEIL.besser, URTEIL.schlechter, URTEIL.unvergleichbar].map(anzahl);
  return [
    ...(besser > 0 && schlechter > 0 ? [`Kennzahlen besser: ${besser}, schlechter: ${schlechter}`] : []),
    ...(offen > 0 ? [`Kennzahlen nicht vergleichbar: ${offen}`] : []),
  ];
}

function ersterSatz(eintraege, maengel, gesamt) {
  const urteile = new Set([gesamt, URTEIL.schlechter, URTEIL.unvergleichbar]);
  urteile.delete(URTEIL.keines);
  const teile = [
    ...(maengel.length > 0 ? [`${URTEIL.keines} zur Leistung: ${maengel.join(", ")}`] : []),
    ...[...urteile].flatMap((urteil) => nenneKennzahlen(eintraege, urteil, gesamt)),
    ...nenneAnzahlen(eintraege),
  ];
  const satz = teile.join("; ");
  return `${satz[0].toUpperCase()}${satz.slice(1)}.`;
}

function zellen(eintrag) {
  if (eintrag === undefined) return [LEER, LEER, LEER, LEER];
  const { kennzahl, zeile } = eintrag;
  return [wertText(zeile.vorher, kennzahl.einheit), wertText(zeile.nachher, kennzahl.einheit), unterschiedText(zeile.unterschiedProzent), zeile.urteil];
}

function tabelle(kopf, reihen) {
  if (reihen.length === 0) return [];
  return ["", ...[kopf, kopf.map(() => "---"), ...reihen].map((reihe) => `| ${reihe.join(" | ")} |`)];
}

function baueMarkdown(satz, eintraege) {
  const allgemein = eintraege.filter(({ zeile }) => zeile.route === undefined);
  const routen = [...new Set(eintraege.map(({ zeile }) => zeile.route))].filter((route) => route !== undefined);
  const zuRoute = (route) => ROUTEN_KENNZAHLEN.flatMap((kennzahl) => zellen(eintraege.find((eintrag) => eintrag.kennzahl === kennzahl && eintrag.zeile.route === route)));
  const routenKopf = ROUTEN_KENNZAHLEN.flatMap(({ name }) => [`${name} vorher`, `${name} nachher`, "Unterschied", "Urteil"]);
  return [
    satz,
    ...tabelle(["Kennzahl", "Vorher", "Nachher", "Unterschied", "Urteil"], allgemein.map((eintrag) => [eintrag.kennzahl.name, ...zellen(eintrag)])),
    ...tabelle(["Route", ...routenKopf], routen.map((route) => [route, ...zuRoute(route)])),
    "",
  ].join("\n");
}

function pruefePaare({ vorher, nachher, gepaart }) {
  if (gepaart !== true) throw new Error("Der Bericht vergleicht bisher nur gepaarte Läufe (gepaart: true)");
  if (vorher.length === 0 || vorher.length !== nachher.length) {
    throw new Error(`Paare brauchen auf beiden Seiten gleich viele Läufe und mindestens einen, waren ${vorher.length} vorher und ${nachher.length} nachher`);
  }
}

export function baueBericht({ vorher, nachher, gepaart, schwellen = SCHWELLEN_PROZENT }) {
  pruefePaare({ vorher, nachher, gepaart });
  const maengel = [...maengelEinerSeite(vorher, "vorher"), ...maengelEinerSeite(nachher, "nachher")];
  const umfeld = { vorher, nachher, schwellen: { ...SCHWELLEN_PROZENT, ...schwellen }, hatMangel: maengel.length > 0 };
  const eintraege = messreihen([...vorher, ...nachher]).flatMap((reihe) => vergleicheKennzahl(reihe, umfeld));
  const urteil = gesamturteil(eintraege, maengel);
  const markdown = baueMarkdown(ersterSatz(eintraege, maengel, urteil), eintraege);
  return { urteil, zeilen: eintraege.map(({ zeile }) => zeile), markdown };
}
