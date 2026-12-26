import { appendFileSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { ECHTE_UHR } from "../../tools/deploy-weg/takt.mjs";
import { setzeAbfragenZurueck } from "./abfragen.mjs";
import { anrufProfil, ART_STRESS, ERSATZ_WERTE_LASTLAUF, waehleArt, wechselPlan } from "./arten.mjs";
import { bewerteAusfall } from "./ausfall.mjs";
import { mitDatenbank, oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { bewerteGrenzen, leseFristenMesswerte } from "./grenzen.mjs";
import { bestandAnzahl } from "./kundenwahl.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { fensterSeit } from "./metrik.mjs";
import { fasseZusammen, laufeStufen } from "./stress.mjs";
import { hole, leseErsatzUrsprung, leseZugaenge, mitDatenbankAbhilfe, pruefeVoraussetzungen, sendeErsatzWerte } from "./vorab.mjs";
import { leseRenderZugang, mitInstanzwechseln } from "./wechsel.mjs";
import { abbruch, fuehreAusWennErlaubt, STAGING_ADRESSE } from "./ziel.mjs";

const UMGEBUNG_STAGING = "staging";
const HTTP_OK = 200;
const EXIT_ROT = 1;
const ARGUMENTE_AB = 2;
const ERSATZ_STATUS_PFAD = "/status";
const KURZLAUF_STUFE = 0;
const CPU_TAKT_MS = 10_000;
const CPU_FRIST_MS = 5000;
const KURVE_STANDARD = "kapazitaetskurve.json";
const ABFRAGEN_BEREIT = "abfragen=zurueckgesetzt\n";

async function leseErsatzStatus({ abfrage, ersatz }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_STATUS_PFAD}`, { dienst: "ersatz" });
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => undefined) : undefined;
  if (koerper === undefined || koerper === null || typeof koerper !== "object") {
    abbruch("ersatz_nicht_erreichbar", `Der Ersatz-Server nennt unter ${ERSATZ_STATUS_PFAD} keinen lesbaren Stand (HTTP ${antwort.status}).`);
  }
  return koerper;
}

export async function stelleErsatzEin({ abfrage, ersatz, zugang, werte }) {
  const gesetzt = await sendeErsatzWerte({ abfrage, ersatz, zugang, werte });
  if (gesetzt !== HTTP_OK) abbruch("ersatz_einstellungen_nicht_bestaetigt", `Das Setzen endete mit HTTP ${gesetzt}`);
  const status = await leseErsatzStatus({ abfrage, ersatz });
  const abweichungen = Object.entries(werte)
    .filter(([name, soll]) => status[name] !== soll)
    .map(([name, soll]) => `${name} soll ${soll}, ist ${JSON.stringify(status[name]) ?? "nicht gemeldet"}`);
  if (abweichungen.length > 0) abbruch("ersatz_einstellungen_nicht_bestaetigt", abweichungen.join("; "));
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
  uhr = ECHTE_UHR,
} = {}) {
  const art = waehleArt(umgebung.ART);
  const werte = leseZugaenge(umgebung);
  const ersatz = leseErsatzUrsprung(werte.ersatzAdresse);
  const zugangRender = leseRenderZugang(umgebung, werte.renderSchluessel);
  const plan = wechselPlan(art);
  const zugang = { abfrage, adresse: werte.metrikUrl, token: werte.metrikToken };
  const datenbank = { oeffneDatenbank, adresse: werte.datenbank, warte: uhr.warten };
  return fuehreAusWennErlaubt(adresse, UMGEBUNG_STAGING, async (basis) => {
    const { grenzwerte, render } = await pruefeVoraussetzungen({ art, werte, abfrage, basis, ersatz, metrik: zugang, zugangRender, datenbank });
    await stelleErsatzEin({ abfrage, ersatz, zugang: werte.ersatzZugang, werte: ERSATZ_WERTE_LASTLAUF });
    const profil = baueKonfiguration({ basis, werte, art, ersatz });
    const bestandskunden = await mitDatenbankAbhilfe(async () => {
      const gewaehlt = profil.grenzen ? undefined : await waehleBestandskunden({ oeffneDatenbank, adresse: werte.datenbank, jetztMs });
      await setzeAbfragenZurueck(datenbank);
      return gewaehlt;
    });
    if (umgebung.GITHUB_OUTPUT) appendFileSync(umgebung.GITHUB_OUTPUT, ABFRAGEN_BEREIT);
    const konfiguration = { ...profil, bestandskunden };
    const messeAus = mitErsatzCpu({ abfrage, ersatz, fuehreAus });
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
