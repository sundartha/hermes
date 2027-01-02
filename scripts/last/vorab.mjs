import { ANRUFE_KOPF } from "../../src/begriffe/betriebswege.ts";
import { Abbruch, ausgabeAnlegen, COMMIT_MUSTER } from "../../tools/deploy-weg/ausgabe.mjs";
import { stagingBauenAusloesen } from "../../tools/deploy-weg/staging.mjs";
import { abwarten, STAGING_TAKTE } from "../../tools/deploy-weg/takt.mjs";
import { setzeAbfragenZurueck } from "./abfragen.mjs";
import { festerGrund } from "./bestand-datenbank.mjs";
import { fehlercode } from "./fehlercode.mjs";
import { leseLastdatenbank } from "./lastdatenbank.mjs";
import { probeMesswerte } from "./metrik.mjs";
import { ERSATZ_STATUS_PFAD } from "./ressourcen.mjs";
import { abweichungenVomSoll, sollDerArt } from "./soll.mjs";
import { antwortText, leseHealthz, leseRenderZugang, pruefeRenderDienst, zaehleInstanzen } from "./wechsel.mjs";
import { abbruch, LastlaufAbbruch } from "./ziel.mjs";

const OHNE_ECHTE_TELEFONIE = "attrappe";
const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG_AB = 300;
const HTTP_WEITERLEITUNG_BIS = 400;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_UMGESETZT = 501;
const ERSATZ_VERALTET = "ersatz_veraltet";
const LOGIN_PFAD = "/auth/login";
const ERSATZ_EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const INSTANZ_ABFRAGEN = 20;
const INSTANZ_MUSTER = /^[\w.-]{1,100}$/;
export const DIENST_STAGING = "hermes-staging";
const DIENST_ERSATZ = "hermes-ersatz";

const STAGING_OHNE_DATENBANK = Object.freeze([
  "staging_ohne_datenbank",
  "Eine Instanz von Staging erreicht ihre Datenbank nicht. DATABASE_URL am Dienst hermes-staging prüfen und ob die Datenbank läuft.",
]);
const UMSTELLEN = "Staging mit ART=<art> node scripts/last/modus.mjs last umstellen.";
const TELEFONIE_NICHT_BELEGT = Object.freeze([
  "anrufe_nicht_belegt_ohne_echte_telefonie",
  "Staging belegt nicht, dass es gegen den Ersatz-Server telefoniert. Dessen Adresse und OUTBOUND_FROZEN in staging-last prüfen.",
]);

export const ZUGAENGE = Object.freeze({
  statusToken: "STAGING_STATUS_TOKEN",
  ersatzZugang: "STAGING_ERSATZ_ZUGANG",
  ersatzAdresse: "STAGING_ERSATZ_ADRESSE",
  datenbank: "STAGING_DATENBANK_URL",
  metrikUrl: "STAGING_METRIK_URL",
  metrikToken: "STAGING_METRIK_TOKEN",
  renderSchluessel: "RENDER_API_KEY",
  commit: "GITHUB_SHA",
});
const OEFFENTLICHE_ZUGAENGE = Object.freeze([ZUGAENGE.ersatzAdresse, ZUGAENGE.commit]);
const GESCHWAERZT = "***";

function lastadresseWennLesbar(normaleAdresse) {
  try {
    return leseLastdatenbank(normaleAdresse).adresse;
  } catch {
    return "";
  }
}

export function ohneGeheimnisse(json, umgebung) {
  const namen = Object.values(ZUGAENGE).filter((name) => !OEFFENTLICHE_ZUGAENGE.includes(name));
  const wertVon = (name) => (umgebung[name] ?? "").trim();
  const lastadresse = lastadresseWennLesbar(wertVon(ZUGAENGE.datenbank));
  const werte = [...namen.map(wertVon), lastadresse].filter((wert) => wert !== "");
  const laengsteZuerst = werte.sort((einer, anderer) => anderer.length - einer.length);
  return laengsteZuerst.reduce((text, wert) => text.replaceAll(JSON.stringify(wert).slice(1, -1), GESCHWAERZT), json);
}

const NICHT_ERREICHBAR = Object.freeze({
  staging: ["staging_nicht_erreichbar", "Prüfen, ob hermes-staging bei Render läuft."],
  ersatz: ["ersatz_nicht_erreichbar", "Prüfen, ob hermes-ersatz bei Render läuft und STAGING_ERSATZ_ADRESSE stimmt."],
});

const DATENBANK_ABHILFE = Object.freeze({
  datenbank_nicht_erreichbar: "Prüfen, ob die Staging-Datenbank läuft und STAGING_DATENBANK_URL ihre externe Adresse mit gültigem Kennwort ist.",
  datenbank_fehler: "Prüfen, ob STAGING_DATENBANK_URL eine lesbare Adresse ist und die Staging-Datenbank Abfragen beantwortet.",
  datenbank_ohne_tls: "In STAGING_DATENBANK_URL sslmode=require setzen und andere TLS-Angaben entfernen.",
  lastdatenbank_recht_fehlt: "Der Rolle aus STAGING_DATENBANK_URL erlauben, die Datenbank für Lasttests anzulegen und zu löschen (CREATEDB).",
  abfragen_leserecht_fehlt: "STAGING_DATENBANK_URL auf die Rolle umstellen, mit der Hermes verbunden ist, und prüfen, dass Hermes läuft.",
  abfragen_erweiterung_fehlt: "Auf der Staging-Datenbank die Erweiterung pg_stat_statements anlegen oder bei Render vorladen lassen.",
  abfragen_ruecksetzrecht_fehlt: "Der Rolle aus STAGING_DATENBANK_URL in der normalen Staging-Datenbank das Ausführen von pg_stat_statements_reset erlauben.",
});

export function leseZugaenge(umgebung, verlangt = ZUGAENGE) {
  const werte = Object.fromEntries(Object.entries(verlangt).map(([schluessel, name]) => [schluessel, (umgebung[name] ?? "").trim()]));
  const fehlend = Object.entries(verlangt).filter(([schluessel]) => werte[schluessel] === "").map(([, name]) => name);
  if (fehlend.length > 0) abbruch("zugaenge_fehlen", `Nicht gesetzt: ${fehlend.join(", ")}. Im Repository als Secret anlegen, die Ersatz-Adresse als Variable.`);
  return werte;
}

function leseErsatzUrsprung(adresse) {
  const ziel = URL.canParse(adresse) ? new URL(adresse) : undefined;
  if (ziel === undefined || ziel.protocol !== "https:" || ziel.username !== "" || ziel.password !== "") {
    abbruch("ersatz_adresse_unerlaubt", "STAGING_ERSATZ_ADRESSE muss eine https-Adresse ohne Zugangsdaten sein.");
  }
  return ziel.origin;
}

async function hole(abfrage, url, { methode = "GET", kopf = {}, koerper, umleitung = "error", dienst = "staging" } = {}) {
  try {
    return await abfrage(url, { method: methode, headers: kopf, body: koerper, redirect: umleitung, signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) });
  } catch {
    return abbruch(...NICHT_ERREICHBAR[dienst]);
  }
}

async function holeStatus({ abfrage, basis, statusToken }) {
  const antwort = await hole(abfrage, `${basis}/intern/status`, { kopf: { authorization: `Bearer ${statusToken}` } });
  if (antwort.status === HTTP_NICHT_ANGEMELDET) abbruch("status_token_abgelehnt", "Staging lehnt den Status-Token ab, STAGING_STATUS_TOKEN prüfen.");
  return antwort;
}

const telefoniertOhneEchte = (antwort) => antwort.headers.get(ANRUFE_KOPF) === OHNE_ECHTE_TELEFONIE;

function zeigtAufUrsprung(antwort, basis, ursprung) {
  const ziel = antwort.status >= HTTP_WEITERLEITUNG_AB && antwort.status < HTTP_WEITERLEITUNG_BIS ? antwort.headers.get("location") : null;
  return ziel !== null && URL.canParse(ziel, basis) && new URL(ziel, basis).origin === ursprung;
}

async function pruefeLoginAmErsatz({ abfrage, basis, ersatz }) {
  const antwort = await hole(abfrage, `${basis}${LOGIN_PFAD}`, { umleitung: "manual" });
  if (!zeigtAufUrsprung(antwort, basis, ersatz)) {
    abbruch("ersatz_nicht_angebunden", "Staging leitet den Login nicht an den Ersatz-Server weiter. Dessen Adresse in staging-last mit STAGING_ERSATZ_ADRESSE vergleichen.");
  }
}

export async function sendeErsatzWerte({ abfrage, ersatz, zugang, werte }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_EINSTELLUNGEN_PFAD}`, {
    methode: "POST",
    kopf: { authorization: `Bearer ${zugang}`, "content-type": "application/json" },
    koerper: JSON.stringify(werte),
    dienst: "ersatz",
  });
  if (antwort.status === HTTP_NICHT_ANGEMELDET) {
    abbruch("ersatz_zugang_abgelehnt", "Der Ersatz-Server lehnt den Zugang ab. Prüfen, ob STAGING_ERSATZ_ZUGANG mit seinem ERSATZ_ZUGANG übereinstimmt.");
  }
  if (antwort.status === HTTP_NICHT_UMGESETZT) {
    abbruch(ERSATZ_VERALTET, "Der Ersatz-Server kennt das Setzen der Einstellungen nicht. Es muss ein Stand ausgeliefert werden, der es kennt.");
  }
  return antwort.status;
}

export async function leseErsatzStatus({ abfrage, ersatz }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_STATUS_PFAD}`, { dienst: "ersatz" });
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => undefined) : undefined;
  if (koerper === undefined || koerper === null || typeof koerper !== "object") {
    abbruch("ersatz_nicht_erreichbar", `Der Ersatz-Server nennt unter ${ERSATZ_STATUS_PFAD} keinen lesbaren Stand (HTTP ${antwort.status}).`);
  }
  return koerper;
}

async function pruefeErsatzZugang(ziel) {
  const status = await sendeErsatzWerte({ ...ziel, werte: {} });
  if (status === HTTP_UNGUELTIG) return;
  const [grund, satz] = NICHT_ERREICHBAR.ersatz;
  abbruch(grund, `Der Ersatz-Server antwortet auf die Probe mit HTTP ${status}. ${satz}`);
}

async function pruefeErsatz({ commit: soll, ...ziel }) {
  const { commit } = await leseErsatzStatus(ziel);
  const veraltet = commit !== soll;
  await pruefeErsatzZugang(ziel).catch((fehler) => {
    if (!(veraltet && fehler.grund === ERSATZ_VERALTET)) throw fehler;
  });
  return { veraltet, gemeldet: commit };
}

export async function mitDatenbankAbhilfe(arbeit) {
  try {
    return await arbeit();
  } catch (fehler) {
    const { grund } = fehler instanceof LastlaufAbbruch ? fehler : festerGrund(fehler);
    return abbruch(grund, DATENBANK_ABHILFE[grund]);
  }
}

function alsMangel(fehler) {
  if (fehler instanceof LastlaufAbbruch) return fehler;
  return new LastlaufAbbruch(`vorabpruefung_gescheitert (${fehlercode(fehler)})`, "Eine Prüfung endete mit einem unerwarteten Fehler, der Lauf hat nichts gemessen.");
}

function meldeMaengel(maengel) {
  const texte = new Set(maengel.map(({ text }) => text));
  if (texte.size > 0) abbruch([...texte].join(" | "));
}

async function pruefeAlle(pruefungen) {
  const ergebnisse = await Promise.allSettled(Object.values(pruefungen));
  meldeMaengel(ergebnisse.filter(({ status }) => status === "rejected").map(({ reason }) => alsMangel(reason)));
  return Object.fromEntries(Object.keys(pruefungen).map((name, stelle) => [name, ergebnisse[stelle].value]));
}

export async function leseInstanz(zugang) {
  const antwort = await holeStatus(zugang);
  const ohneEchteTelefonie = telefoniertOhneEchte(antwort);
  const status = await antwort.json().catch(() => undefined);
  if (status === undefined || status === null) {
    abbruch(...(ohneEchteTelefonie ? ["statusroute_nicht_lesbar", "Staging antwortet auf /intern/status ohne lesbares JSON."] : TELEFONIE_NICHT_BELEGT));
  }
  const { commit, datenbank, grenzen, instanz } = status;
  return { http: antwort.status, ohneEchteTelefonie, ohneDatenbank: datenbank === false, commit, grenzen, instanz: INSTANZ_MUSTER.test(instanz ?? "") ? instanz : undefined };
}

async function leseInstanzen(liesEine, gesucht) {
  const antworten = new Map();
  const genannte = () => [...antworten.keys()].filter((instanz) => instanz !== undefined).length;
  for (let nummer = 0; nummer < INSTANZ_ABFRAGEN && genannte() < gesucht; nummer += 1) {
    const antwort = await liesEine();
    if (!antworten.has(antwort.instanz)) antworten.set(antwort.instanz, antwort);
  }
  return { antworten: [...antworten.values()], genannt: genannte() };
}

function maengelDerInstanz({ ohneEchteTelefonie, ohneDatenbank, grenzen, instanz }, soll, veraltet) {
  const abweichungen = veraltet ? [] : abweichungenVomSoll(soll, grenzen);
  return [
    ohneEchteTelefonie ? undefined : TELEFONIE_NICHT_BELEGT,
    ohneDatenbank ? STAGING_OHNE_DATENBANK : undefined,
    abweichungen.length === 0
      ? undefined
      : ["grenzwerte_unerwartet", `${abweichungen.join("; ")} (Instanz ${instanz ?? "nicht genannt"}). ${UMSTELLEN} Was der Befehl nicht setzt, in staging-last anpassen und Staging neu ausliefern.`],
  ]
    .filter((mangel) => mangel !== undefined)
    .map((mangel) => new LastlaufAbbruch(...mangel));
}

async function pruefeAnzahl(zaehlung, soll) {
  const laufend = await zaehlung;
  if (laufend !== soll.instanzen) {
    abbruch("instanzen_unerwartet", `Zahl der Instanzen von hermes-staging bei Render: soll ${soll.instanzen}, ist ${laufend}. ${UMSTELLEN}`);
  }
}

async function pruefeInstanzen({ zugang, soll, commit, zaehlung }) {
  const laufend = await zaehlung.catch(() => undefined);
  const gesucht = laufend === soll.instanzen ? laufend : 1;
  const { antworten, genannt } = await leseInstanzen(() => leseInstanz(zugang), gesucht);
  const alte = antworten.find((antwort) => antwort.commit !== commit);
  const veraltet = alte !== undefined;
  const maengel = antworten.flatMap((antwort) => maengelDerInstanz(antwort, soll, veraltet));
  if (!veraltet && genannt < gesucht) {
    maengel.push(new LastlaufAbbruch("instanzen_antworten_nicht", `Auf /intern/status sollen sich ${gesucht} Instanzen von Staging melden, genannt haben sich ${genannt}. Prüfen, ob alle bereit sind.`));
  }
  meldeMaengel(maengel);
  return { veraltet, gemeldet: alte?.commit, grenzwerte: antworten[0].grenzen };
}

function pruefeStaende({ art, werte, abfrage, basis, ersatz, metrik, zugangRender, datenbank }) {
  const soll = sollDerArt(art);
  const zaehlung = zaehleInstanzen(zugangRender);
  return pruefeAlle({
    render: pruefeRenderDienst(zugangRender),
    anzahl: pruefeAnzahl(zaehlung, soll),
    staging: pruefeInstanzen({ zugang: { abfrage, basis, statusToken: werte.statusToken }, soll, commit: werte.commit, zaehlung }),
    login: pruefeLoginAmErsatz({ abfrage, basis, ersatz }),
    ersatz: pruefeErsatz({ abfrage, ersatz, zugang: werte.ersatzZugang, commit: werte.commit }),
    messwerte: probeMesswerte(metrik),
    abfragen: mitDatenbankAbhilfe(() => setzeAbfragenZurueck(datenbank)),
  });
}

async function leseStandAmErsatz({ abfrage, ersatz, werte }) {
  const { commit } = await leseErsatzStatus({ abfrage, ersatz });
  return { fertig: commit === werte.commit, gemeldet: commit };
}

async function leseStandVonStaging({ art, abfrage, basis, werte, zugangRender }) {
  const { instanzen: soll } = sollDerArt(art);
  const liesEine = async () => (await leseHealthz({ abfrage, basis })) ?? abbruch(...NICHT_ERREICHBAR.staging);
  const { antworten, genannt } = await leseInstanzen(liesEine, soll);
  const alte = antworten.find(({ commit }) => commit !== werte.commit);
  if (alte !== undefined) return { fertig: false, gemeldet: alte.commit };
  const laufend = await zaehleInstanzen(zugangRender);
  return { fertig: laufend === soll && genannt === soll, gemeldet: werte.commit, zusatz: ` Instanzen: soll ${soll}, bei Render laufen ${laufend}, gemeldet haben sich ${genannt}.` };
}

const ERSATZ_AUSLIEFERN = Object.freeze({ name: DIENST_ERSATZ, stand: ({ ersatz }) => ersatz, lies: leseStandAmErsatz });
const AUSLIEFERUNGEN = Object.freeze([
  ERSATZ_AUSLIEFERN,
  { name: DIENST_STAGING, stand: ({ staging }) => staging, lies: leseStandVonStaging },
]);

const commitText = (commit) => (COMMIT_MUSTER.test(commit ?? "") ? commit : "keinen lesbaren Commit");

function standNichtErreicht(name, soll, { gemeldet, zusatz = "" }) {
  return new LastlaufAbbruch("stand_nicht_erreicht", `${name} soll mit dem Commit ${soll} laufen, meldet nach dem Ausliefern aber ${commitText(gemeldet)}.${zusatz} Den Deploy bei Render ansehen.`);
}

export async function beauftrage(name, { werte, zugangRender }) {
  try {
    await stagingBauenAusloesen({ einstellungen: zugangRender, commit: werte.commit, ausgabe: ausgabeAnlegen(), namen: [name] });
  } catch (fehler) {
    if (!(fehler instanceof Abbruch)) throw alsMangel(fehler);
    if (fehler.http === null) abbruch("render_dienst_unbekannt", `Render nennt keinen Dienst ${name}. Prüfen, ob es ihn gibt und ob RENDER_API_KEY ihn sehen darf.`);
    abbruch("ausliefern_abgelehnt", `Render nimmt das Ausliefern von ${name} nicht an (${antwortText(fehler.http)}). Prüfen, ob RENDER_API_KEY ausliefern darf und ob Render gestört ist.`);
  }
}

async function liefereAus({ name, stand, lies }, kontext, staende) {
  let letzter = stand(staende);
  await beauftrage(name, kontext);
  const { schutzgrenze } = await abwarten({ uhr: kontext.uhr, ...STAGING_TAKTE }, async () => {
    letzter = await lies(kontext).catch(() => letzter);
    return letzter.fertig ? true : undefined;
  });
  if (schutzgrenze) throw standNichtErreicht(name, kontext.werte.commit, letzter);
}

export async function bringeErsatzAufStand(kontext) {
  const ersatz = await leseStandAmErsatz(kontext);
  if (!ersatz.fertig) await liefereAus(ERSATZ_AUSLIEFERN, kontext, { ersatz });
}

const veraltete = (staende) => AUSLIEFERUNGEN.filter(({ stand }) => stand(staende).veraltet);

async function bringeAufStand(kontext, staende) {
  for (const auslieferung of veraltete(staende)) await liefereAus(auslieferung, kontext, staende);
  const danach = await pruefeStaende(kontext);
  meldeMaengel(veraltete(danach).map(({ name, stand }) => standNichtErreicht(name, kontext.werte.commit, stand(danach))));
  return danach;
}

export function leseVorabKontext({ art, umgebung, abfrage, oeffneDatenbank, uhr }) {
  const zugaenge = leseZugaenge(umgebung);
  const werte = { ...zugaenge, datenbank: leseLastdatenbank(zugaenge.datenbank).adresse };
  return {
    art,
    werte,
    abfrage,
    uhr,
    ersatz: leseErsatzUrsprung(werte.ersatzAdresse),
    zugangRender: leseRenderZugang(umgebung, werte.renderSchluessel),
    metrik: { abfrage, adresse: werte.metrikUrl, token: werte.metrikToken },
    datenbank: { oeffneDatenbank, adresse: werte.datenbank, normaleAdresse: zugaenge.datenbank, warte: uhr.warten },
  };
}

export async function pruefeVoraussetzungen(kontext) {
  const vorher = await pruefeStaende(kontext);
  const { staging, render } = veraltete(vorher).length === 0 ? vorher : await bringeAufStand(kontext, vorher);
  return { grenzwerte: staging.grenzwerte, render };
}
