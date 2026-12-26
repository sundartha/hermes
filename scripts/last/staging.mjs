import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { ECHTE_UHR } from "../../tools/deploy-weg/takt.mjs";
import { setzeAbfragenZurueck } from "./abfragen.mjs";
import { anrufProfil, ART_STRESS, ERSATZ_WERTE_LASTLAUF, ersatzWerte, waehleArt, wechselPlan } from "./arten.mjs";
import { mitNachschau } from "./aufraeumen.mjs";
import { bewerteAusfall } from "./ausfall.mjs";
import { mitDatenbank, oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { bewerteGrenzen, messeFristenRunde } from "./grenzen.mjs";
import { bestandAnzahl } from "./kundenwahl.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { fensterSeit } from "./metrik.mjs";
import { mitRessourcen, ressourcenTabelle } from "./ressourcen.mjs";
import { fasseZusammen, laufeStufen, letzteAnsteigendeStufe } from "./stress.mjs";
import { leseStagingStand } from "./umgebungsstand.mjs";
import { leseErsatzStatus, leseVorabKontext, mitDatenbankAbhilfe, ohneGeheimnisse, pruefeVoraussetzungen, sendeErsatzWerte } from "./vorab.mjs";
import { mitInstanzwechseln } from "./wechsel.mjs";
import { abbruch, fuehreAusWennErlaubt, STAGING_ADRESSE } from "./ziel.mjs";

const UMGEBUNG_STAGING = "staging";
const HTTP_OK = 200;
const EXIT_ROT = 1;
const ARGUMENTE_AB = 2;
const KURZLAUF_STUFE = 0;
const KURVE_STANDARD = "kapazitaetskurve.json";
const ABFRAGEN_BEREIT = "abfragen=zurueckgesetzt\n";
const OHNE_ERGEBNIS = "Der Lauf wurde ohne Ergebnis beendet";

export async function stelleErsatzEin({ abfrage, ersatz, zugang, werte }) {
  const gesetzt = await sendeErsatzWerte({ abfrage, ersatz, zugang, werte });
  if (gesetzt !== HTTP_OK) abbruch("ersatz_einstellungen_nicht_bestaetigt", `Das Setzen endete mit HTTP ${gesetzt}`);
  const status = await leseErsatzStatus({ abfrage, ersatz });
  const abweichungen = Object.entries(werte)
    .filter(([name, soll]) => status[name] !== soll)
    .map(([name, soll]) => `${name} soll ${soll}, ist ${JSON.stringify(status[name]) ?? "nicht gemeldet"}`);
  if (abweichungen.length > 0) abbruch("ersatz_einstellungen_nicht_bestaetigt", abweichungen.join("; "));
}

async function stelleFehlerquoteZurueck(ersatzServer) {
  try {
    await stelleErsatzEin({ ...ersatzServer, werte: { fehlerquote: 0 } });
    return undefined;
  } catch (fehler) {
    return `Die Fehlerquote des Ersatz-Servers steht nicht wieder auf 0 (${fehler.text ?? fehler.message})`;
  }
}

async function mitErsatzWerten({ werte, ...ersatzServer }, arbeit) {
  const messung = async () => {
    await stelleErsatzEin({ ...ersatzServer, werte });
    return arbeit();
  };
  if (werte.fehlerquote === 0) return messung();
  let lauf;
  try {
    lauf = await messung();
  } catch (fehler) {
    const mangel = await stelleFehlerquoteZurueck(ersatzServer);
    if (mangel === undefined) throw fehler;
    throw new Error(`${fehler.message} | ${mangel}`, { cause: fehler });
  }
  const mangel = await stelleFehlerquoteZurueck(ersatzServer);
  if (mangel === undefined) return lauf;
  return { ...lauf, urteil: { gruen: false, gruende: [...lauf.urteil.gruende, mangel] } };
}

export function baueKonfiguration({ basis, werte, art, ersatz }) {
  const { wartezeiten } = ERSATZ_WERTE_LASTLAUF;
  return { art, kundenweg: true, ziele: [basis], ersatz, ersatzZugang: werte.ersatzZugang, wartezeiten, ...anrufProfil(art) };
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
  kerne,
} = {}) {
  const art = waehleArt(umgebung.ART);
  const vorab = leseVorabKontext({ art, umgebung, abfrage, oeffneDatenbank, uhr });
  const { werte, ersatz, zugangRender, metrik: zugang, datenbank } = vorab;
  const plan = wechselPlan(art);
  return fuehreAusWennErlaubt(adresse, UMGEBUNG_STAGING, async (basis) => {
    const { grenzwerte, render } = await pruefeVoraussetzungen({ ...vorab, basis });
    const stand = await leseStagingStand(zugangRender, werte.datenbank);
    const lauf = await mitErsatzWerten({ abfrage, ersatz, zugang: werte.ersatzZugang, werte: ersatzWerte(art) }, async () => {
      const profil = baueKonfiguration({ basis, werte, art, ersatz });
      const bestandskunden = await mitDatenbankAbhilfe(async () => {
        const gewaehlt = profil.grenzen ? undefined : await waehleBestandskunden({ oeffneDatenbank, adresse: werte.datenbank, jetztMs });
        await setzeAbfragenZurueck(datenbank);
        return gewaehlt;
      });
      if (umgebung.GITHUB_OUTPUT) appendFileSync(umgebung.GITHUB_OUTPUT, ABFRAGEN_BEREIT);
      const konfiguration = { ...profil, bestandskunden };
      const messeAus = mitRessourcen({ abfrage, ersatz, datenbank, metrik: { zugang, jetztMs }, render: { zugang: zugangRender, jetztMs }, fuehreAus, kerne });
      if (art === ART_STRESS) {
        return laufeStufen({ fuehreAus: messeAus, k6Befehl, konfiguration, jetztMs });
      }
      const lastlauf = () => messeAus(k6Befehl, { ...konfiguration, grenzwerte, aufrufkennung: `${jetztMs()}-${KURZLAUF_STUFE}` });
      if (plan !== undefined) {
        const { ergebnis, wechsel } = await mitInstanzwechseln(lastlauf, { plan, render, uhr, abfrage, basis, commit: werte.commit });
        return bewerteAusfall(ergebnis, konfiguration, wechsel);
      }
      if (konfiguration.aufraeumen) return mitNachschau(lastlauf, { abfrage, ersatz, datenbank, uhr });
      const beginn = jetztMs();
      const ergebnis = await lastlauf();
      if (konfiguration.grenzen) {
        const runde = await messeFristenRunde(zugang, fensterSeit(beginn, jetztMs()));
        return bewerteGrenzen(ergebnis, grenzwerte, runde);
      }
      return { ergebnis, urteil: bewerteLauf(ergebnis) };
    });
    return { ...lauf, stand };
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

function ressourcenBericht({ ergebnis, kurve }) {
  const stufe = kurve === undefined ? undefined : letzteAnsteigendeStufe(kurve);
  const ressourcen = (stufe ?? ergebnis).ressourcen;
  if (ressourcen === undefined) return undefined;
  const ueberschrift = stufe === undefined ? "## Ressourcen" : `## Ressourcen in Stufe ${stufe.anrufeJeMinute} (Anrufe je Minute)`;
  return `${ueberschrift}\n\n${ressourcenTabelle(ressourcen)}`;
}

function baueZusammenfassung(lauf) {
  const { ergebnis, fragen, kurve, grenzBericht, aufraeumBericht } = lauf;
  return [
    ergebnis.gueltig === false ? `Ergebnis ungültig: ${ergebnis.grund}` : undefined,
    kurve === undefined ? undefined : `## Kapazitätskurve\n\n${fasseZusammen(lauf)}`,
    fragen === undefined ? undefined : zeilenJeFrage(ergebnis, fragen),
    grenzBericht,
    aufraeumBericht,
    ressourcenBericht(lauf),
  ].filter((block) => block !== undefined);
}

function legeErgebnisAb(inhalt, umgebung, schreibe) {
  if (!umgebung.ERGEBNIS_DATEI) return;
  schreibe(umgebung.ERGEBNIS_DATEI, JSON.stringify({ art: umgebung.ART, commit: umgebung.GITHUB_SHA, ...inhalt }));
}

export function meldeLauf(lauf, umgebung, { schreibe, haengeAn, ausgabe }) {
  const { ergebnis, urteil, kurve, engpass, hoechsteStufeOhneEngpass, ueberlast, erholung, stand } = lauf;
  if (kurve !== undefined) schreibe(umgebung.KURVE_DATEI ?? KURVE_STANDARD, JSON.stringify(kurve));
  const bloecke = baueZusammenfassung(lauf);
  if (bloecke.length > 0 && umgebung.GITHUB_STEP_SUMMARY) haengeAn(umgebung.GITHUB_STEP_SUMMARY, `${bloecke.join("\n\n")}\n`);
  const protokoll = { ergebnis, urteil, engpass, hoechsteStufeOhneEngpass, ueberlast, erholung, stand };
  ausgabe(JSON.stringify(protokoll));
  legeErgebnisAb(protokoll, umgebung, schreibe);
  return urteil.gruen ? 0 : EXIT_ROT;
}

function schreibeOhneGeheimnisse(datei, json) {
  mkdirSync(dirname(datei), { recursive: true });
  writeFileSync(datei, ohneGeheimnisse(json, env));
}

async function main(argumente) {
  legeErgebnisAb({ abbruch: OHNE_ERGEBNIS }, env, schreibeOhneGeheimnisse);
  const lauf = await fuehreStagingLastlaufAus({ k6Befehl: argumente.length > 0 ? argumente : ["k6"] });
  return meldeLauf(lauf, env, { schreibe: schreibeOhneGeheimnisse, haengeAn: appendFileSync, ausgabe: console.log });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(ARGUMENTE_AB)).then(
    (code) => process.exit(code),
    (fehler) => {
      console.error(fehler.message);
      legeErgebnisAb({ abbruch: fehler.message }, env, schreibeOhneGeheimnisse);
      process.exit(EXIT_ROT);
    },
  );
}
