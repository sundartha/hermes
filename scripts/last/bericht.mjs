import { HOECHSTENS_ZEILEN, zelle } from "./abfragen.mjs";

export const SCHWELLEN_PROZENT = Object.freeze({
  anweisungen: 3,
  serverCpuMs: 10,
  datenbankCpuMs: 10,
  serverSpeicherHoechstMb: 10,
  datenbankZeitMs: 15,
  mittelMs: 15,
  istMs: 15,
  serverCpuProzent: 10,
  serverSpeicherProzent: 10,
  datenbankCpuProzent: 10,
  datenbankSpeicherProzent: 10,
  dbPoolWartend: 15,
  eventloopP99Ms: 15,
  hoechsteStufeOhneEngpass: 0,
});

const PROZENT = 100;
const ANSTIEG_VON_NULL = Infinity;
const RUNDUNGSREST = 1e-9;
const GANZZAHLIG_AB = 100;
const GUELTIGE_STELLEN = 3;
const VERLAUF_AB = 3;
const LEER = "–";
const URTEIL = Object.freeze({
  besser: "besser",
  schlechter: "schlechter",
  gleich: "kein Unterschied",
  auffaellig: "auffällig",
  unauffaellig: "unauffällig",
  ohneVerlauf: "noch kein Verlauf",
  unvergleichbar: "nicht vergleichbar",
  keines: "kein Urteil",
});
const NENNT_FEHLER = new Set([URTEIL.schlechter, URTEIL.unvergleichbar]);
const OHNE_UNTERSCHIED = new Set([URTEIL.unvergleichbar, URTEIL.ohneVerlauf]);
const OHNE_BEFUND = new Set([URTEIL.gleich, URTEIL.unauffaellig]);
const OHNE_NEUE_FEHLER = new Set([URTEIL.besser, ...OHNE_BEFUND]);

const ausErgebnis = (feld) => (ergebnis) => ergebnis[feld];
const jeAnruf = (feld) => (ergebnis) => ergebnis.jeAnruf?.[feld];
const ausRessourcen = (ort, groesse, feld) => ({ ressourcen }) => {
  const messwert = ressourcen?.[ort]?.[groesse];
  return messwert?.[feld];
};
const ausRoute = (feld) => (ergebnis, route) => ergebnis.routen?.find(({ name }) => name === route)?.[feld];

function anzahlFehler({ httpFehlgeschlagen, ablaufFehler }) {
  return istVollstaendig([httpFehlgeschlagen, ablaufFehler]) ? httpFehlgeschlagen + ablaufFehler : undefined;
}

const FEHLERZAHL = Object.freeze({ feld: "fehler", name: "Fehler", einheit: "", lies: anzahlFehler, istFehler: true });
const FEHLERQUOTE = Object.freeze({ feld: "fehlerquoteProzent", name: "Fehlerquote", einheit: " %", lies: ausErgebnis("fehlerquoteProzent"), istFehler: true });
const GEMEINSAME_KENNZAHLEN = Object.freeze([
  { feld: "verloreneAnrufe", name: "verlorene Anrufe", einheit: "", lies: ausErgebnis("verloreneAnrufe"), istFehler: true },
  { feld: "abgelehnt", name: "abgelehnte Anrufe", einheit: "", lies: ausErgebnis("abgelehnt"), istFehler: true },
  { feld: "anweisungen", name: "Datenbankanweisungen je Anruf", einheit: "", lies: jeAnruf("anweisungen") },
  { feld: "serverCpuMs", name: "CPU-Zeit Server je Anruf", einheit: " ms", lies: jeAnruf("serverCpuMs") },
  { feld: "datenbankCpuMs", name: "CPU-Zeit Datenbank je Anruf", einheit: " ms", lies: jeAnruf("datenbankCpuMs") },
  { feld: "datenbankZeitMs", name: "Datenbankzeit je Anruf", einheit: " ms", lies: jeAnruf("datenbankZeitMs") },
  { feld: "serverSpeicherHoechstMb", name: "höchster Arbeitsspeicher", einheit: " MB", lies: ausErgebnis("serverSpeicherHoechstMb") },
]);
const STAGING_KENNZAHLEN = Object.freeze([
  { feld: "hoechsteStufeOhneEngpass", name: "höchste Stufe ohne Engpass (Anrufe je Minute)", einheit: "", lies: ausErgebnis("hoechsteStufeOhneEngpass") },
  { feld: "serverCpuProzent", name: "CPU Server", einheit: " %", lies: ausRessourcen("server", "cpu", "durchschnittProzent") },
  { feld: "serverSpeicherProzent", name: "höchster Arbeitsspeicher Server", einheit: " %", lies: ausRessourcen("server", "speicher", "hoechstProzent") },
  { feld: "datenbankCpuProzent", name: "CPU Datenbank", einheit: " %", lies: ausRessourcen("datenbank", "cpu", "durchschnittProzent") },
  { feld: "datenbankSpeicherProzent", name: "höchster Arbeitsspeicher Datenbank", einheit: " %", lies: ausRessourcen("datenbank", "speicher", "hoechstProzent") },
  { feld: "dbPoolWartend", name: "wartende Datenbankzugriffe (Höchstwert)", einheit: "", lies: ausRessourcen("server", "dbPoolWartend", "hoechst") },
  { feld: "eventloopP99Ms", name: "Verzögerung der Ereignisschleife (p99, Höchstwert)", einheit: " ms", lies: ausRessourcen("server", "eventloopP99Ms", "hoechst") },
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

function ueberSchwelle(zahlen, schwelle) {
  return abweichung(zahlen) - schwelle > RUNDUNGSREST;
}

function gemeinsameRichtung(paare) {
  const [erste, ...weitere] = paare.map(richtung);
  return weitere.every((eine) => eine === erste) ? erste : 0;
}

function urteilNachRichtung(wohin) {
  if (wohin === 0) return URTEIL.gleich;
  return wohin > 0 ? URTEIL.schlechter : URTEIL.besser;
}

function urteilFehlerPaare({ paare, zahlen }) {
  const vollstaendig = paare.filter(istVollstaendig);
  if (vollstaendig.length > 0 && richtung([zahlen.vorher, zahlen.nachher]) > 0) return URTEIL.schlechter;
  if (vollstaendig.length < paare.length) return URTEIL.unvergleichbar;
  return gemeinsameRichtung(paare) < 0 ? URTEIL.besser : URTEIL.gleich;
}

function urteilLeistungPaare({ paare, zahlen }, schwelle) {
  if (!paare.every(istVollstaendig)) return URTEIL.unvergleichbar;
  if (!ueberSchwelle(zahlen, schwelle)) return URTEIL.gleich;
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

function messePaare(vorher, nachher) {
  const paare = vorher.map((wert, nummer) => [wert, nachher[nummer]]);
  return { paare, zahlen: zahlenAus(paare), ohnePaar: hoechsterOhnePaar(paare) };
}

function messeVerlauf(alle, neue) {
  const alte = alle.filter(istVorhanden);
  const [vorher, nachher] = [mittel(alte), mittel(neue)];
  const letzter = alle.at(-1);
  const zahlen = {
    letzter: istVorhanden(letzter) ? letzter : null,
    vorher,
    nachher,
    unterschiedProzent: istVollstaendig([vorher, nachher]) ? unterschied(vorher, nachher) : null,
    spanne: alte.length === 0 ? null : { min: Math.min(...alte), max: Math.max(...alte) },
  };
  return { zahlen, hatVerlauf: alte.length >= VERLAUF_AB, istLueckenhaft: !neue.every(istVorhanden), ohnePaar: 0 };
}

function urteilFehlerVerlauf({ zahlen: { nachher, spanne }, hatVerlauf, istLueckenhaft }) {
  if (!hatVerlauf) return URTEIL.ohneVerlauf;
  if (istVorhanden(nachher) && richtung([spanne.max, nachher]) > 0) return URTEIL.schlechter;
  return istLueckenhaft ? URTEIL.unvergleichbar : URTEIL.unauffaellig;
}

function urteilLeistungVerlauf({ zahlen, hatVerlauf, istLueckenhaft }, schwelle) {
  if (!hatVerlauf) return URTEIL.ohneVerlauf;
  if (istLueckenhaft) return URTEIL.unvergleichbar;
  const { nachher, spanne } = zahlen;
  const istAusserhalb = richtung([spanne.max, nachher]) > 0 || richtung([spanne.min, nachher]) < 0;
  return istAusserhalb && ueberSchwelle(zahlen, schwelle) ? URTEIL.auffaellig : URTEIL.unauffaellig;
}

function beurteileKennzahl({ kennzahl, route }, { vorher, nachher, modus, schwellen, hatMangel }) {
  const [alte, neue] = [vorher, nachher].map((laeufe) => laeufe.map((lauf) => kennzahl.lies(lauf, route)));
  if (![...alte, ...neue].some(istVorhanden)) return [];
  const messung = modus.messe(alte, neue);
  const leistung = () => (hatMangel ? URTEIL.keines : modus.urteilLeistung(messung, schwellen[kennzahl.feld]));
  const urteil = kennzahl.istFehler ? modus.urteilFehler(messung) : leistung();
  const zeile = { kennzahl: kennzahl.feld, ...(route === undefined ? {} : { route }), ...messung.zahlen, urteil };
  return [{ kennzahl, zeile, ohnePaar: messung.ohnePaar }];
}

function messreihen(laeufe, kennzahlen) {
  const routen = new Set(laeufe.flatMap((lauf) => lauf.routen ?? []).map(({ name }) => name));
  return [
    ...kennzahlen.map((kennzahl) => ({ kennzahl })),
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

function ungemesseneFehler(eintraege, kennzahlen) {
  return kennzahlen.filter((kennzahl) => kennzahl.istFehler && !eintraege.some((eintrag) => eintrag.kennzahl === kennzahl));
}

function istOhneNeueFehler({ eintraege, ungemessen }) {
  const fehler = eintraege.filter(({ kennzahl }) => kennzahl.istFehler);
  return ungemessen.length === 0 && fehler.every(({ zeile }) => OHNE_NEUE_FEHLER.has(zeile.urteil));
}

function gesamturteil({ eintraege, maengel, ungemessen }) {
  const gibtEs = (urteil) => eintraege.some(({ zeile }) => zeile.urteil === urteil);
  const fehlerOffen = ungemessen.length > 0 || eintraege.some(({ kennzahl, zeile }) => kennzahl.istFehler && zeile.urteil === URTEIL.unvergleichbar);
  const rangfolge = [
    [maengel.length > 0, URTEIL.keines],
    [gibtEs(URTEIL.schlechter), URTEIL.schlechter],
    [gibtEs(URTEIL.auffaellig), URTEIL.auffaellig],
    [fehlerOffen, URTEIL.unvergleichbar],
    [gibtEs(URTEIL.besser), URTEIL.besser],
    [gibtEs(URTEIL.gleich), URTEIL.gleich],
    [gibtEs(URTEIL.unauffaellig), URTEIL.unauffaellig],
    [gibtEs(URTEIL.ohneVerlauf), URTEIL.ohneVerlauf],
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

function spannenText(spanne, einheit) {
  return spanne === null ? LEER : `${zahlText(spanne.min)} bis ${wertText(spanne.max, einheit)}`;
}

function zahlenImSatz({ vorher, nachher, unterschiedProzent, urteil }, einheit) {
  if (urteil === URTEIL.unvergleichbar) return [];
  if (urteil === URTEIL.ohneVerlauf) return [nachher === null ? "dieser Lauf nicht gemessen" : `dieser Lauf ${wertText(nachher, einheit)}`];
  return [unterschiedProzent === null ? `${wertText(vorher, einheit)} → ${wertText(nachher, einheit)}` : unterschiedText(unterschiedProzent)];
}

function benenne({ kennzahl, zeile, ohnePaar }) {
  const angaben = [
    ...zahlenImSatz(zeile, kennzahl.einheit),
    ...(ohnePaar > 0 ? [`nachher bis zu ${wertText(ohnePaar, kennzahl.einheit)} ohne Vergleichswert`] : []),
  ];
  const name = zeile.route === undefined ? kennzahl.name : `${kennzahl.name} ${zeile.route}`;
  return angaben.length === 0 ? name : `${name} (${angaben.join(", ")})`;
}

function groessterUnterschied(eintraege) {
  const groesste = Math.max(0, ...eintraege.map(({ zeile }) => abweichung(zeile)));
  return groesste === 0 ? [] : [eintraege.find(({ zeile }) => abweichung(zeile) === groesste)];
}

const mussGenanntWerden = ({ kennzahl, zeile }) =>
  kennzahl.istFehler && (NENNT_FEHLER.has(zeile.urteil) || (zeile.urteil === URTEIL.ohneVerlauf && zeile.nachher !== 0));

function nenneKennzahlen(eintraege, urteil, gesamt) {
  const passend = eintraege.filter(({ zeile }) => zeile.urteil === urteil);
  const groesster = urteil === gesamt && !OHNE_UNTERSCHIED.has(urteil) ? groessterUnterschied(passend) : [];
  const genannt = [...new Set([...passend.filter(mussGenanntWerden), ...groesster])].map(benenne);
  if (genannt.length === 0) return urteil === gesamt ? [urteil] : [];
  const vorsatz = OHNE_BEFUND.has(urteil) ? "größte Abweichung " : "";
  return [`${urteil}: ${vorsatz}${genannt.join(", ")}`];
}

function nenneAnzahlen(eintraege) {
  const anzahl = (urteil) => eintraege.filter(({ zeile }) => zeile.urteil === urteil).length;
  const [besser, schlechter, offen, ohneVerlauf] = [URTEIL.besser, URTEIL.schlechter, URTEIL.unvergleichbar, URTEIL.ohneVerlauf].map(anzahl);
  return [
    ...(besser > 0 && schlechter > 0 ? [`Kennzahlen besser: ${besser}, schlechter: ${schlechter}`] : []),
    ...(offen > 0 ? [`Kennzahlen nicht vergleichbar: ${offen}`] : []),
    ...(ohneVerlauf > 0 ? [`Kennzahlen ohne Verlauf: ${ohneVerlauf}`] : []),
  ];
}

function ersterSatz({ eintraege, maengel, ungemessen }, gesamt) {
  const urteile = new Set([gesamt, URTEIL.schlechter, URTEIL.unvergleichbar, URTEIL.ohneVerlauf]);
  urteile.delete(URTEIL.keines);
  const teile = [
    ...(maengel.length > 0 ? [`${URTEIL.keines} zur Leistung: ${maengel.join(", ")}`] : []),
    ...[...urteile].flatMap((urteil) => nenneKennzahlen(eintraege, urteil, gesamt)),
    ...(ungemessen.length > 0 ? [`nicht gemessen: ${ungemessen.map(({ name }) => name).join(", ")}`] : []),
    ...nenneAnzahlen(eintraege),
  ];
  const satz = teile.join("; ");
  return `${satz[0].toUpperCase()}${satz.slice(1)}.`;
}

function fasseKurz({ eintraege, maengel }, gesamt) {
  const teile = [URTEIL.schlechter, URTEIL.auffaellig].flatMap((urteil) => {
    const genannt = eintraege.filter(({ zeile }) => zeile.urteil === urteil).map(benenne);
    return genannt.length === 0 ? [] : [`${urteil}: ${genannt.join(", ")}`];
  });
  if (teile.length === 0) return gesamt;
  return [...(maengel.length > 0 ? [`${URTEIL.keines} zur Leistung`] : []), ...teile].join("; ");
}

const SPALTE = Object.freeze({
  vorher: { kopf: "Vorher", zelle: ({ vorher }, einheit) => wertText(vorher, einheit) },
  nachher: { kopf: "Nachher", zelle: ({ nachher }, einheit) => wertText(nachher, einheit) },
  unterschied: { kopf: "Unterschied", zelle: ({ unterschiedProzent }) => unterschiedText(unterschiedProzent) },
  urteil: { kopf: "Urteil", zelle: ({ urteil }) => urteil },
});
const SPALTEN_VERLAUF = Object.freeze([
  { kopf: "letzter Lauf", zelle: ({ letzter }, einheit) => wertText(letzter, einheit) },
  { ...SPALTE.vorher, kopf: "Durchschnitt der letzten Läufe" },
  { kopf: "Spanne", zelle: ({ spanne }, einheit) => spannenText(spanne, einheit) },
  { ...SPALTE.nachher, kopf: "dieser Lauf" },
  { ...SPALTE.unterschied, kopf: "Unterschied zum Durchschnitt" },
  SPALTE.urteil,
]);

const VERGLEICH = Object.freeze({
  kennzahlen: [FEHLERZAHL, ...GEMEINSAME_KENNZAHLEN],
  messe: messePaare,
  urteilFehler: urteilFehlerPaare,
  urteilLeistung: urteilLeistungPaare,
  spalten: [SPALTE.vorher, SPALTE.nachher, SPALTE.unterschied, SPALTE.urteil],
  neueSeite: "nachher",
});
const VERLAUF = Object.freeze({
  kennzahlen: [FEHLERQUOTE, ...GEMEINSAME_KENNZAHLEN, ...STAGING_KENNZAHLEN],
  messe: messeVerlauf,
  urteilFehler: urteilFehlerVerlauf,
  urteilLeistung: urteilLeistungVerlauf,
  spalten: SPALTEN_VERLAUF,
  neueSeite: "dieser Lauf",
});

function zellen(eintrag, spalten) {
  return spalten.map((spalte) => (eintrag === undefined ? LEER : spalte.zelle(eintrag.zeile, eintrag.kennzahl.einheit)));
}

function tabelle(kopf, reihen) {
  if (reihen.length === 0) return [];
  return ["", ...[kopf, kopf.map(() => "---"), ...reihen].map((reihe) => `| ${reihe.join(" | ")} |`)];
}

function kennzahlenTabellen(eintraege, spalten) {
  const allgemein = eintraege.filter(({ zeile }) => zeile.route === undefined);
  const routen = [...new Set(eintraege.map(({ zeile }) => zeile.route))].filter((route) => route !== undefined);
  const zuRoute = (route) => ROUTEN_KENNZAHLEN.flatMap((kennzahl) => zellen(eintraege.find((eintrag) => eintrag.kennzahl === kennzahl && eintrag.zeile.route === route), spalten));
  const routenKopf = ROUTEN_KENNZAHLEN.flatMap(({ name }) => spalten.map(({ kopf }) => `${name}: ${kopf}`));
  return [
    ...tabelle(["Kennzahl", ...spalten.map(({ kopf }) => kopf)], allgemein.map((eintrag) => [eintrag.kennzahl.name, ...zellen(eintrag, spalten)])),
    ...tabelle(["Route", ...routenKopf], routen.map((route) => [route, ...zuRoute(route)])),
  ];
}

function abfragenEinerSeite(laeufe) {
  const jeText = new Map();
  for (const lauf of laeufe) {
    for (const { text, aufrufe, zeitMs } of lauf.abfragen ?? []) {
      const summe = jeText.get(text) ?? { aufrufe: 0, zeitMs: 0, genanntIn: new Set() };
      jeText.set(text, { aufrufe: summe.aufrufe + aufrufe, zeitMs: summe.zeitMs + zeitMs, genanntIn: summe.genanntIn.add(lauf) });
    }
  }
  return new Map([...jeText].map(([text, { aufrufe, zeitMs, genanntIn }]) => [text, { aufrufe: aufrufe / genanntIn.size, zeitMs: zeitMs / genanntIn.size }]));
}

function abfragenTabelle(vorher, nachher) {
  const seiten = [vorher, nachher].map(abfragenEinerSeite);
  const texte = [...new Set(seiten.flatMap((seite) => [...seite.keys()]))];
  const hoechsteZeit = (text) => Math.max(...seiten.map((seite) => seite.get(text)?.zeitMs ?? 0));
  const werte = (abfrage) => (abfrage === undefined ? [LEER, LEER] : [zahlText(abfrage.aufrufe), wertText(abfrage.zeitMs, " ms")]);
  const teuerste = texte.sort((erste, zweite) => hoechsteZeit(zweite) - hoechsteZeit(erste)).slice(0, HOECHSTENS_ZEILEN);
  return tabelle(
    ["Teuerste Abfragen", "Aufrufe vorher", "Zeit vorher", "Aufrufe nachher", "Zeit nachher"],
    teuerste.map((text) => [zelle(text), ...seiten.flatMap((seite) => werte(seite.get(text)))]),
  );
}

function pruefeLaeufe({ vorher, nachher, gepaart }) {
  if (nachher.length === 0 || (gepaart && vorher.length !== nachher.length)) {
    const bedarf = gepaart ? "Paare brauchen auf beiden Seiten gleich viele Läufe und mindestens einen" : "Der Verlauf braucht mindestens einen neuen Lauf";
    throw new Error(`${bedarf}, waren ${vorher.length} vorher und ${nachher.length} nachher`);
  }
}

export function baueBericht({ vorher, nachher, gepaart, schwellen = SCHWELLEN_PROZENT, kopf = [] }) {
  pruefeLaeufe({ vorher, nachher, gepaart });
  const modus = gepaart ? VERGLEICH : VERLAUF;
  const maengel = [...maengelEinerSeite(vorher, "vorher"), ...maengelEinerSeite(nachher, modus.neueSeite)];
  const umfeld = { vorher, nachher, modus, schwellen: { ...SCHWELLEN_PROZENT, ...schwellen }, hatMangel: maengel.length > 0 };
  const eintraege = messreihen([...vorher, ...nachher], modus.kennzahlen).flatMap((reihe) => beurteileKennzahl(reihe, umfeld));
  const befund = { eintraege, maengel, ungemessen: ungemesseneFehler(eintraege, modus.kennzahlen) };
  const urteil = gesamturteil(befund);
  const markdown = [ersterSatz(befund, urteil), ...kopf, ...kennzahlenTabellen(eintraege, modus.spalten), ...abfragenTabelle(vorher, nachher), ""].join("\n");
  return { urteil, kurzfassung: fasseKurz(befund, urteil), ohneNeueFehler: istOhneNeueFehler(befund), zeilen: eintraege.map(({ zeile }) => zeile), markdown };
}
