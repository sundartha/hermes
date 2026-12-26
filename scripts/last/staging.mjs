import { appendFileSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { anrufProfil, ART_STRESS, ERSATZ_WERTE_LASTLAUF, INSTANZEN_MINDESTENS, waehleArt, wechselPlan } from "./arten.mjs";
import { bewerteAusfall } from "./ausfall.mjs";
import { mitDatenbank, oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { bewerteGrenzen, leseFristenMesswerte, pruefeGrenzwerte } from "./grenzen.mjs";
import { bestandAnzahl } from "./kundenwahl.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { fensterSeit } from "./metrik.mjs";
import { fasseZusammen, laufeStufen } from "./stress.mjs";
import { leseRenderZugang, mitInstanzwechseln, pruefeRenderDienst } from "./wechsel.mjs";
import { abbruch, fuehreAusWennErlaubt, STAGING_ADRESSE } from "./ziel.mjs";

const UMGEBUNG_STAGING = "staging";
const ANRUFE_KOPF = "x-hermes-anrufe";
const OHNE_ECHTE_TELEFONIE = "attrappe";
const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG_AB = 300;
const HTTP_WEITERLEITUNG_BIS = 400;
const HTTP_NICHT_UMGESETZT = 501;
const EXIT_ROT = 1;
const ARGUMENTE_AB = 2;
const LOGIN_PFAD = "/auth/login";
const ERSATZ_STATUS_PFAD = "/status";
const ERSATZ_EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const KURZLAUF_STUFE = 0;
const CPU_TAKT_MS = 10_000;
const CPU_FRIST_MS = 5000;
const INSTANZ_ABFRAGEN = 20;
const GEHEIMNISSE = Object.freeze({
  statusToken: "STAGING_STATUS_TOKEN",
  ersatzZugang: "STAGING_ERSATZ_ZUGANG",
  ersatzAdresse: "STAGING_ERSATZ_ADRESSE",
  commit: "GITHUB_SHA",
});
const GEHEIMNISSE_METRIK = Object.freeze({ metrikUrl: "STAGING_METRIK_URL", metrikToken: "STAGING_METRIK_TOKEN" });
const GEHEIMNISSE_BESTAND = Object.freeze({ datenbank: "STAGING_DATENBANK_URL" });
const KURVE_STANDARD = "kapazitaetskurve.json";

function leseGeheimnisse(umgebung, art) {
  const { grenzen } = anrufProfil(art);
  const benoetigt = {
    ...GEHEIMNISSE,
    ...((art === ART_STRESS || grenzen) && GEHEIMNISSE_METRIK),
    ...(!grenzen && GEHEIMNISSE_BESTAND),
  };
  return Object.fromEntries(
    Object.entries(benoetigt).map(([schluessel, name]) => {
      const wert = (umgebung[name] ?? "").trim();
      if (wert === "") abbruch(`${name}_fehlt`);
      return [schluessel, wert];
    }),
  );
}

export function leseErsatzUrsprung(adresse) {
  const ziel = URL.canParse(adresse) ? new URL(adresse) : undefined;
  if (ziel === undefined || ziel.protocol !== "https:" || ziel.username !== "" || ziel.password !== "") abbruch("ersatz_adresse_unerlaubt");
  return ziel.origin;
}

async function hole(abfrage, url, { methode = "GET", kopf = {}, koerper, umleitung = "error", grund = "staging_nicht_erreichbar" } = {}) {
  try {
    return await abfrage(url, { method: methode, headers: kopf, body: koerper, redirect: umleitung, signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) });
  } catch {
    return abbruch(grund);
  }
}

export async function pruefeStand({ abfrage, basis, commit }) {
  const antwort = await hole(abfrage, `${basis}/healthz`);
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => ({})) : {};
  if (koerper.commit !== commit) abbruch("stand_unerwartet");
}

export async function pruefeTelefonie({ abfrage, basis, statusToken }) {
  const antwort = await hole(abfrage, `${basis}/intern/status`, { kopf: { authorization: `Bearer ${statusToken}` } });
  if (antwort.headers.get(ANRUFE_KOPF) !== OHNE_ECHTE_TELEFONIE) abbruch("anrufe_nicht_belegt_ohne_echte_telefonie");
  return antwort;
}

async function leseStatus(statusAntwort, { grenzen }) {
  if (!grenzen) return undefined;
  try {
    return await statusAntwort.json();
  } catch {
    return abbruch("statusroute_nicht_lesbar");
  }
}

async function pruefeZweiInstanzen({ abfrage, basis }) {
  const gesehen = new Set();
  for (let nummer = 0; nummer < INSTANZ_ABFRAGEN && gesehen.size < INSTANZEN_MINDESTENS; nummer += 1) {
    const antwort = await hole(abfrage, `${basis}/healthz`);
    const instanz = antwort.status === HTTP_OK ? (await antwort.json().catch(() => undefined))?.instanz : undefined;
    if (instanz) gesehen.add(instanz);
  }
  if (gesehen.size < INSTANZEN_MINDESTENS) abbruch("zweite_instanz_fehlt");
}

async function pruefeGrenzVoraussetzungen({ abfrage, basis, status }) {
  const grenzwerte = pruefeGrenzwerte(status?.grenzen);
  await pruefeZweiInstanzen({ abfrage, basis });
  return grenzwerte;
}

async function setzeErsatzWerte({ abfrage, ersatz, zugang, werte }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_EINSTELLUNGEN_PFAD}`, {
    methode: "POST",
    kopf: { authorization: `Bearer ${zugang}`, "content-type": "application/json" },
    koerper: JSON.stringify(werte),
    grund: "ersatz_nicht_erreichbar",
  });
  if (antwort.status === HTTP_NICHT_UMGESETZT) {
    abbruch("ersatz_veraltet: Der Ersatz-Server kennt das Setzen der Einstellungen nicht und muss auf den Stand des Laufs ausgeliefert werden");
  }
  if (antwort.status !== HTTP_OK) abbruch(`ersatz_einstellungen_nicht_bestaetigt: Das Setzen endete mit HTTP ${antwort.status}`);
}

async function leseErsatzStatus({ abfrage, ersatz }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_STATUS_PFAD}`, { grund: "ersatz_nicht_erreichbar" });
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => undefined) : undefined;
  if (koerper === undefined || koerper === null || typeof koerper !== "object") abbruch("ersatz_nicht_erreichbar");
  return koerper;
}

export async function stelleErsatzEin({ abfrage, ersatz, zugang, werte }) {
  await setzeErsatzWerte({ abfrage, ersatz, zugang, werte });
  const status = await leseErsatzStatus({ abfrage, ersatz });
  const abweichungen = Object.entries(werte)
    .filter(([name, soll]) => status[name] !== soll)
    .map(([name, soll]) => `${name} soll ${soll}, ist ${JSON.stringify(status[name]) ?? "nicht gemeldet"}`);
  if (abweichungen.length > 0) abbruch(`ersatz_einstellungen_nicht_bestaetigt: ${abweichungen.join("; ")}`);
}

async function leseErsatzCpu({ abfrage, ersatz }) {
  try {
    const antwort = await abfrage(`${ersatz}${ERSATZ_STATUS_PFAD}`, { redirect: "error", signal: AbortSignal.timeout(CPU_FRIST_MS) });
    const cpu = antwort.status === HTTP_OK ? (await antwort.json())?.cpu : undefined;
    return Number.isFinite(cpu) ? cpu : undefined;
  } catch {
    return undefined;
  }
}

function fasseCpuZusammen(werte) {
  const messungen = werte.filter((wert) => wert !== undefined);
  if (messungen.length === 0) return null;
  const summe = messungen.reduce((gesamt, wert) => gesamt + wert, 0);
  return { mittelProzent: summe / messungen.length, hoechstProzent: Math.max(...messungen), messungen: messungen.length };
}

function mitErsatzCpu({ abfrage, ersatz, fuehreAus }) {
  return async (befehl, konfiguration) => {
    const abrufe = [];
    const takt = setInterval(() => abrufe.push(leseErsatzCpu({ abfrage, ersatz })), CPU_TAKT_MS);
    try {
      const ergebnis = await fuehreAus(befehl, konfiguration);
      return { ...ergebnis, ersatzCpu: fasseCpuZusammen(await Promise.all(abrufe)) };
    } finally {
      clearInterval(takt);
    }
  };
}

function zeigtAufUrsprung(antwort, basis, ursprung) {
  const ziel = antwort.status >= HTTP_WEITERLEITUNG_AB && antwort.status < HTTP_WEITERLEITUNG_BIS ? antwort.headers.get("location") : null;
  return ziel !== null && URL.canParse(ziel, basis) && new URL(ziel, basis).origin === ursprung;
}

export async function pruefeLoginAmErsatz({ abfrage, basis, ersatz }) {
  const antwort = await hole(abfrage, `${basis}${LOGIN_PFAD}`, { umleitung: "manual" });
  if (!zeigtAufUrsprung(antwort, basis, ersatz)) abbruch("ersatz_nicht_angebunden");
}

export function baueKonfiguration({ basis, werte, art, ersatz }) {
  return { art, kundenweg: true, ziele: [basis], ersatz, ersatzZugang: werte.ersatzZugang, ...anrufProfil(art) };
}

async function waehleBestandskunden({ oeffneDatenbank, adresse, jetztMs }) {
  const { bereiche } = await mitDatenbank(oeffneDatenbank, adresse, (datenbank) => datenbank.zaehleBestand());
  const anzahl = bestandAnzahl({ bereiche });
  return { bereiche, start: anzahl === 0 ? 0 : jetztMs() % anzahl };
}

export async function fuehreStagingLastlaufAus({
  umgebung = env,
  abfrage = fetch,
  oeffneDatenbank = oeffneBestandDatenbank,
  k6Befehl = ["k6"],
  fuehreAus = laufeMitDateien,
  jetztMs = Date.now,
  adresse = STAGING_ADRESSE,
  uhr,
} = {}) {
  const art = waehleArt(umgebung.ART);
  const werte = leseGeheimnisse(umgebung, art);
  const ersatz = leseErsatzUrsprung(werte.ersatzAdresse);
  const plan = wechselPlan(art);
  const zugangRender = plan === undefined ? undefined : leseRenderZugang(umgebung);
  return fuehreAusWennErlaubt(adresse, UMGEBUNG_STAGING, async (basis) => {
    await pruefeStand({ abfrage, basis, commit: werte.commit });
    const statusAntwort = await pruefeTelefonie({ abfrage, basis, statusToken: werte.statusToken });
    const status = await leseStatus(statusAntwort, anrufProfil(art));
    await stelleErsatzEin({ abfrage, ersatz, zugang: werte.ersatzZugang, werte: ERSATZ_WERTE_LASTLAUF });
    await pruefeLoginAmErsatz({ abfrage, basis, ersatz });
    const profil = baueKonfiguration({ basis, werte, art, ersatz });
    const grenzwerte = profil.grenzen ? await pruefeGrenzVoraussetzungen({ abfrage, basis, status }) : undefined;
    const render = plan === undefined ? undefined : await pruefeRenderDienst(zugangRender);
    const bestandskunden = profil.grenzen ? undefined : await waehleBestandskunden({ oeffneDatenbank, adresse: werte.datenbank, jetztMs });
    const konfiguration = { ...profil, bestandskunden };
    const messeAus = mitErsatzCpu({ abfrage, ersatz, fuehreAus });
    const zugang = { abfrage, adresse: werte.metrikUrl, token: werte.metrikToken };
    if (art === ART_STRESS) {
      return laufeStufen({ fuehreAus: messeAus, k6Befehl, konfiguration, jetztMs, zugang });
    }
    const lastlauf = () => messeAus(k6Befehl, { ...konfiguration, grenzwerte, aufrufkennung: `${jetztMs()}-${KURZLAUF_STUFE}` });
    if (plan !== undefined) {
      const { ergebnis, wechsel } = await mitInstanzwechseln(lastlauf, { plan, render, uhr, abfrage, basis, commit: werte.commit });
      return bewerteAusfall(ergebnis, konfiguration, wechsel);
    }
    const beginn = jetztMs();
    const ergebnis = await lastlauf();
    if (konfiguration.grenzen) {
      const messwerte = await leseFristenMesswerte(zugang, fensterSeit(beginn, jetztMs()));
      return bewerteGrenzen(ergebnis, grenzwerte, messwerte);
    }
    return { ergebnis, urteil: bewerteLauf(ergebnis) };
  });
}

function zeilenJeFrage({ q9, q10 }, fragen) {
  const farbe = (gruen) => (gruen ? "grün" : "rot");
  const abschaltzeit = q10.abschaltMs === null ? "keine Abschaltzeit belegt" : `alte Instanz nach ${q10.abschaltMs} ms beendet`;
  return [
    `Q9 (Neustart unter Last): ${farbe(fragen.q9)}, ${q9.ueberstanden} Anrufe überstanden`,
    `Q10 (Deploy unter Last): ${farbe(fragen.q10)}, ${abschaltzeit}, ${q10.ueberstanden} Anrufe überstanden`,
  ].join("\n");
}

export function meldeLauf(lauf, umgebung, { schreibe, haengeAn, ausgabe }) {
  const { ergebnis, urteil, fragen, kurve, engpass, hoechsteStufeOhneEngpass, ueberlast, erholung, grenzBericht } = lauf;
  if (kurve !== undefined) {
    schreibe(umgebung.KURVE_DATEI ?? KURVE_STANDARD, JSON.stringify(kurve));
    if (umgebung.GITHUB_STEP_SUMMARY) haengeAn(umgebung.GITHUB_STEP_SUMMARY, `## Kapazitätskurve\n\n${fasseZusammen(lauf)}\n`);
  }
  if (fragen !== undefined && umgebung.GITHUB_STEP_SUMMARY) haengeAn(umgebung.GITHUB_STEP_SUMMARY, `${zeilenJeFrage(ergebnis, fragen)}\n`);
  if (grenzBericht !== undefined && umgebung.GITHUB_STEP_SUMMARY) haengeAn(umgebung.GITHUB_STEP_SUMMARY, `${grenzBericht}\n`);
  ausgabe(JSON.stringify({ ergebnis, urteil, engpass, hoechsteStufeOhneEngpass, ueberlast, erholung }));
  return urteil.gruen ? 0 : EXIT_ROT;
}

async function main(argumente) {
  const lauf = await fuehreStagingLastlaufAus({ k6Befehl: argumente.length > 0 ? argumente : ["k6"] });
  return meldeLauf(lauf, env, { schreibe: writeFileSync, haengeAn: appendFileSync, ausgabe: console.log });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(ARGUMENTE_AB)).then(
    (code) => process.exit(code),
    (fehler) => {
      console.error(fehler.message);
      process.exit(EXIT_ROT);
    },
  );
}
