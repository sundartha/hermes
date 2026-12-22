import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { GESPRAECH_MS_HOECHSTENS, GROESSE_GRENZE_BYTES, STUFEN, teileVon } from "./bestand-stufen.mjs";
import { leseErsatzUrsprung, pruefeErsatzStatus, pruefeLoginAmErsatz, pruefeStand, pruefeTelefonie } from "./staging.mjs";
import { abbruch } from "./stress.mjs";
import { fuehreAusWennErlaubt, STAGING_ADRESSE } from "./ziel.mjs";

const UMGEBUNG_STAGING = "staging";
const EXIT_ROT = 1;
const EXIT_GRUEN = 0;
const ARGUMENTE_AB = 2;
const MS_JE_SEKUNDE = 1000;
const RENDER_ADRESSE = "https://api.render.com/v1";
const STAGING_DIENST = "hermes-staging";
const WARTE_TAKT_MS = 5000;
const WARTE_FRIST_MS = 600_000;
const LOESCHEN_FRIST_MS = 10_800_000;
const NACHLAUF_MS = 60_000;
const HEALTHZ_FRIST_MS = 15_000;
const HTTP_OK = 200;
const HTTP_KLASSE = 100;
const HTTP_ERFOLG_KLASSE = 2;
const GEHEIMNISSE = Object.freeze({
  statusToken: "STAGING_STATUS_TOKEN",
  ersatzZugang: "STAGING_ERSATZ_ZUGANG",
  ersatzAdresse: "STAGING_ERSATZ_ADRESSE",
  datenbank: "STAGING_DATENBANK_URL",
  commit: "GITHUB_SHA",
});
const NUR_DATENBANK = Object.freeze({ datenbank: GEHEIMNISSE.datenbank });

function leseWerte(umgebung, namen) {
  return Object.fromEntries(
    Object.entries(namen).map(([schluessel, name]) => {
      const wert = (umgebung[name] ?? "").trim();
      if (wert === "") abbruch(`${name}_fehlt`);
      return [schluessel, wert];
    }),
  );
}

function leseStufe(umgebung) {
  const stufe = (umgebung.BESTAND ?? "").trim();
  if (!Object.hasOwn(STUFEN, stufe)) abbruch("stufe_unbekannt");
  return stufe;
}

function leseZahl(umgebung, name) {
  const text = (umgebung[name] ?? "").trim();
  if (text === "") abbruch(`${name}_fehlt`);
  const wert = Number(text);
  if (!Number.isSafeInteger(wert) || wert < 0) abbruch(`${name}_unlesbar`);
  return wert;
}

async function pruefeGespraech(abfrage, ersatz) {
  const status = await pruefeErsatzStatus({ abfrage, ersatz });
  if (!(status.gespraechMs <= GESPRAECH_MS_HOECHSTENS)) abbruch("gespraech_zu_lang");
}

async function mitDatenbank(oeffne, adresse, arbeit) {
  const datenbank = await oeffne(adresse);
  try {
    return await arbeit(datenbank);
  } finally {
    await datenbank.schliessen();
  }
}

function vorbereiten(stufe, kontext) {
  const werte = leseWerte(kontext.umgebung, GEHEIMNISSE);
  const ersatz = leseErsatzUrsprung(werte.ersatzAdresse);
  return fuehreAusWennErlaubt(kontext.adresse, UMGEBUNG_STAGING, async (basis) => {
    await pruefeStand({ abfrage: kontext.abfrage, basis, commit: werte.commit });
    await pruefeTelefonie({ abfrage: kontext.abfrage, basis, statusToken: werte.statusToken });
    await pruefeGespraech(kontext.abfrage, ersatz);
    await pruefeLoginAmErsatz({ abfrage: kontext.abfrage, basis, ersatz });
    return mitDatenbank(kontext.oeffneDatenbank, werte.datenbank, async (datenbank) => {
      const bestand = await datenbank.zaehleBestand();
      if (bestand.kunden > 0) abbruch("bestand_vorhanden_erst_loeschen");
      const groesse = await datenbank.groesse();
      const teile = teileVon(stufe).map(({ teil }) => teil);
      kontext.haengeAn(kontext.umgebung.GITHUB_OUTPUT, `teile=${JSON.stringify(teile)}\ngroesse_vorher=${groesse}\nbeginn_ms=${kontext.jetztMs()}\n`);
      return EXIT_GRUEN;
    });
  });
}

function teil(stufe, kontext) {
  const werte = leseWerte(kontext.umgebung, GEHEIMNISSE);
  const ersatz = leseErsatzUrsprung(werte.ersatzAdresse);
  const nummer = leseZahl(kontext.umgebung, "TEIL");
  const eintrag = teileVon(stufe)[nummer];
  if (eintrag === undefined) abbruch("teil_unbekannt");
  return fuehreAusWennErlaubt(kontext.adresse, UMGEBUNG_STAGING, async (basis) => {
    await pruefeTelefonie({ abfrage: kontext.abfrage, basis, statusToken: werte.statusToken });
    await pruefeGespraech(kontext.abfrage, ersatz);
    const groesse = await mitDatenbank(kontext.oeffneDatenbank, werte.datenbank, (datenbank) => datenbank.groesse());
    if (groesse >= GROESSE_GRENZE_BYTES) abbruch("groessengrenze");
    const { kundenAb, kunden } = eintrag;
    const bestand = { stufe, teil: nummer, kundenAb, kunden, anrufe: STUFEN[stufe].anrufe };
    const ergebnis = await kontext.fuehreAus(kontext.k6Befehl, { bestand, ziele: [basis], ersatz, ersatzZugang: werte.ersatzZugang });
    kontext.ausgabe(JSON.stringify({ stufe, teil: nummer, ablaufFehler: ergebnis?.ablaufFehler ?? 0, verpassteStarts: ergebnis?.verpassteStarts ?? 0 }));
    return EXIT_GRUEN;
  });
}

const ABBRUCH_VORSATZ = "Staging-Lastlauf abgebrochen: ";

async function meldeGrund(kontext, arbeit) {
  try {
    return await arbeit();
  } catch (fehler) {
    const meldung = String(fehler?.message ?? "");
    if (meldung.startsWith(ABBRUCH_VORSATZ)) kontext.haengeAn(kontext.umgebung.GITHUB_OUTPUT, `grund=${meldung.slice(ABBRUCH_VORSATZ.length)}\n`);
    throw fehler;
  }
}

function fasseZusammen(ergebnis) {
  return [
    `## Bestand ${ergebnis.stufe}`,
    "",
    `- Testkunden: ${ergebnis.kunden} von ${ergebnis.sollKunden}`,
    `- Anrufe gezählt: ${ergebnis.anrufe} (Soll ${ergebnis.sollAnrufe})`,
    `- Laufzeit in Sekunden: ${ergebnis.laufzeitS}`,
    `- Größe der Datenbank vorher in Bytes: ${ergebnis.groesseVorherBytes}`,
    `- Größe der Datenbank nachher in Bytes: ${ergebnis.groesseNachherBytes}`,
    `- Anlegen: ${ergebnis.anlegen}${ergebnis.anlegenGrund ? ` (Grund: ${ergebnis.anlegenGrund})` : ""}`,
    "",
  ].join("\n");
}

async function abschliessen(stufe, kontext) {
  const { datenbank: adresse } = leseWerte(kontext.umgebung, NUR_DATENBANK);
  const vorher = leseZahl(kontext.umgebung, "GROESSE_VORHER");
  const beginn = leseZahl(kontext.umgebung, "BEGINN_MS");
  const { bestand, nachher } = await mitDatenbank(kontext.oeffneDatenbank, adresse, async (datenbank) => ({
    bestand: await datenbank.zaehleBestand(),
    nachher: await datenbank.groesse(),
  }));
  const { kunden, anrufe } = STUFEN[stufe];
  const ergebnis = {
    stufe,
    sollKunden: kunden,
    sollAnrufe: kunden * anrufe,
    kunden: bestand.kunden,
    anrufe: bestand.anrufe,
    laufzeitS: Math.round((kontext.jetztMs() - beginn) / MS_JE_SEKUNDE),
    groesseVorherBytes: vorher,
    groesseNachherBytes: nachher,
    anlegen: (kontext.umgebung.ANLEGEN_ERGEBNIS ?? "").trim() || "unbekannt",
    anlegenGrund: (kontext.umgebung.ANLEGEN_GRUND ?? "").trim(),
  };
  if (kontext.umgebung.GITHUB_STEP_SUMMARY) kontext.haengeAn(kontext.umgebung.GITHUB_STEP_SUMMARY, fasseZusammen(ergebnis));
  kontext.ausgabe(JSON.stringify(ergebnis));
  return bestand.kunden < kunden || bestand.anrufe < bestand.kunden ? EXIT_ROT : EXIT_GRUEN;
}

const LOESCHEN_GEHEIMNISSE = Object.freeze({
  renderSchluessel: "RENDER_API_KEY",
  datenbank: GEHEIMNISSE.datenbank,
});

async function oeffneRenderStandard(schluessel) {
  const konfig = { renderUrl: RENDER_ADRESSE, renderSchluessel: schluessel };
  const id = await renderKonto(konfig).dienstId(STAGING_DIENST);
  if (id === null) abbruch("render_dienst_unbekannt");
  const zugang = renderZugang({ ...konfig, serviceId: id });
  const pruefe = (antwort) => {
    if (!Number.isInteger(antwort.status) || Math.floor(antwort.status / HTTP_KLASSE) !== HTTP_ERFOLG_KLASSE) abbruch("render_antwort_unerwartet");
  };
  return {
    aussetzen: async () => pruefe(await zugang.aussetzen()),
    fortsetzen: async () => pruefe(await zugang.fortsetzen()),
    istAusgesetzt: () => zugang.istAusgesetzt(),
    ausgesetztStatus: () => zugang.ausgesetztStatus(),
  };
}

async function healthzAntwort(kontext, basis) {
  try {
    const antwort = await kontext.abfrage(`${basis}/healthz`, { redirect: "error", signal: AbortSignal.timeout(HEALTHZ_FRIST_MS) });
    const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => ({})) : undefined;
    return { oben: antwort.status === HTTP_OK, commit: koerper?.commit };
  } catch {
    return { oben: false, commit: undefined };
  }
}

async function warteBis(kontext, bedingung) {
  const ende = kontext.jetztMs() + WARTE_FRIST_MS;
  for (;;) {
    if (await bedingung()) return true;
    if (kontext.jetztMs() >= ende) return false;
    await kontext.warten(WARTE_TAKT_MS);
  }
}

async function setzeAus(kontext, render, basis) {
  await render.aussetzen();
  const ausgesetzt = await warteBis(kontext, async () => (await render.istAusgesetzt()) && !(await healthzAntwort(kontext, basis)).oben);
  if (!ausgesetzt) abbruch("aussetzen_nicht_bestaetigt");
  await kontext.warten(NACHLAUF_MS);
}

const STABIL_TAKTE = 3;

function nachFehler(status, fehler, { gesendet, versucht }) {
  const abgelehnt = String(fehler?.message ?? "").endsWith("render_antwort_unerwartet");
  return { gesendet, versucht: versucht || (status === true && abgelehnt), still: 0 };
}

function nachErfolg(status, { gesendet, versucht, still = 0 }) {
  const ruhig = status === false && !versucht ? still + 1 : 0;
  return { gesendet: status === true || gesendet || ruhig >= STABIL_TAKTE, versucht: versucht || status === true, still: ruhig };
}

async function versucheFortsetzen(render, zustand) {
  let status;
  try {
    status = await render.ausgesetztStatus();
    if (status === true) await render.fortsetzen();
  } catch (fehler) {
    return nachFehler(status, fehler, zustand);
  }
  const naechster = nachErfolg(status, zustand);
  if (status === false && naechster.gesendet && !zustand.gesendet) await render.fortsetzen().catch(() => undefined);
  return naechster;
}

async function setzeFort(kontext, { render, basis, commit }) {
  let zustand = { gesendet: false, versucht: false, still: 0 };
  return warteBis(kontext, async () => {
    zustand = await versucheFortsetzen(render, zustand);
    const antwort = await healthzAntwort(kontext, basis);
    return zustand.gesendet && antwort.oben && antwort.commit === commit;
  });
}

async function beobachteNachwirkung(kontext, { render, basis, commit }) {
  const ende = kontext.jetztMs() + WARTE_FRIST_MS;
  let zurueck = true;
  while (kontext.jetztMs() < ende) {
    await kontext.warten(WARTE_TAKT_MS);
    const status = await render.ausgesetztStatus().catch(() => null);
    if (status === true) {
      await render.fortsetzen().catch(() => undefined);
      zurueck = false;
    } else if (!zurueck || status === null) {
      const antwort = await healthzAntwort(kontext, basis);
      zurueck = antwort.oben && antwort.commit === commit && status === false;
    }
  }
  return zurueck;
}

function fasseLoeschenZusammen(ergebnis) {
  return [
    "## Bestand löschen",
    "",
    `- Gelöschte Testkunden: ${ergebnis.geloescht}`,
    `- Testkunden danach: ${ergebnis.rest}`,
    `- Größe der Datenbank vorher in Bytes: ${ergebnis.groesseVorherBytes}`,
    `- Größe der Datenbank nachher in Bytes: ${ergebnis.groesseNachherBytes}`,
    `- Hermes wieder erreichbar: ${ergebnis.hermesZurueck}`,
    ergebnis.grund ? `- Grund: ${ergebnis.grund}` : "",
    "",
  ].join("\n");
}

function meldeLoeschen(kontext, ergebnis) {
  if (kontext.umgebung.GITHUB_STEP_SUMMARY) kontext.haengeAn(kontext.umgebung.GITHUB_STEP_SUMMARY, fasseLoeschenZusammen(ergebnis));
  kontext.ausgabe(JSON.stringify(ergebnis));
  return ergebnis.rest > 0 || ergebnis.grund !== "" || !ergebnis.hermesZurueck ? EXIT_ROT : EXIT_GRUEN;
}

async function loescheMitAussetzen(kontext, datenbank, { werte, basis }) {
  const render = await kontext.oeffneRender(werte.renderSchluessel);
  const ergebnis = { geloescht: 0, grund: "", hermesZurueck: false };
  const vorher = await healthzAntwort(kontext, basis);
  const frist = kontext.jetztMs() + LOESCHEN_FRIST_MS;
  if (!vorher.oben || typeof vorher.commit !== "string" || vorher.commit === "") abbruch("stand_unbekannt");
  try {
    const vorbereitet = await datenbank.bereiteLoeschenVor();
    if (kontext.umgebung.GITHUB_OUTPUT) kontext.haengeAn(kontext.umgebung.GITHUB_OUTPUT, "ausgesetzt=true\n");
    await setzeAus(kontext, render, basis);
    ergebnis.geloescht = await datenbank.loescheBestand({ vorbereitet, vorCommit: () => render.istAusgesetzt(), weiter: () => kontext.jetztMs() < frist });
  } catch (fehler) {
    ergebnis.grund = String(fehler?.message ?? "fehler").replace(ABBRUCH_VORSATZ, "");
  }
  const stand = { render, basis, commit: vorher.commit };
  ergebnis.hermesZurueck = await setzeFort(kontext, stand);
  if (ergebnis.grund.endsWith("aussetzen_nicht_bestaetigt")) ergebnis.hermesZurueck = (await beobachteNachwirkung(kontext, stand)) && ergebnis.hermesZurueck;
  return ergebnis;
}

function loeschen(_stufe, kontext) {
  const werte = leseWerte(kontext.umgebung, LOESCHEN_GEHEIMNISSE);
  return fuehreAusWennErlaubt(kontext.adresse, UMGEBUNG_STAGING, (basis) =>
    mitDatenbank(kontext.oeffneDatenbank, werte.datenbank, async (datenbank) => {
      const vorher = await datenbank.groesse();
      const vorhanden = (await datenbank.zaehleBestand({ nurKunden: true })).kunden;
      const ergebnis = vorhanden === 0 ? { geloescht: 0, grund: "", hermesZurueck: true } : await loescheMitAussetzen(kontext, datenbank, { werte, basis });
      const rest = (await datenbank.zaehleBestand({ nurKunden: true })).kunden;
      ergebnis.geloescht = Math.max(ergebnis.geloescht, vorhanden - rest);
      const nachher = await datenbank.groesse();
      return meldeLoeschen(kontext, { ...ergebnis, rest, groesseVorherBytes: vorher, groesseNachherBytes: nachher });
    }),
  );
}

async function stelleFortGesetzt(render) {
  const status = await render.ausgesetztStatus();
  if (status === null) abbruch("ausgesetzt_unbekannt");
  if (status) await render.fortsetzen();
}

function fortsetzenFallsAusgesetzt(_stufe, kontext) {
  const { renderSchluessel } = leseWerte(kontext.umgebung, { renderSchluessel: LOESCHEN_GEHEIMNISSE.renderSchluessel });
  return fuehreAusWennErlaubt(kontext.adresse, UMGEBUNG_STAGING, async () => {
    const ende = kontext.jetztMs() + WARTE_FRIST_MS;
    let beobachtet = 0;
    let render;
    for (;;) {
      try {
        render ??= await kontext.oeffneRender(renderSchluessel);
        await stelleFortGesetzt(render);
        if (++beobachtet >= STABIL_TAKTE) return EXIT_GRUEN;
      } catch (fehler) {
        if (kontext.jetztMs() >= ende) throw fehler;
      }
      await kontext.warten(WARTE_TAKT_MS);
    }
  });
}

const MODI = Object.freeze({ loeschen, fortsetzen: fortsetzenFallsAusgesetzt, vorbereiten, teil: (stufe, kontext) => meldeGrund(kontext, () => teil(stufe, kontext)), abschliessen });

function standardWerkzeuge() {
  return {
    umgebung: env,
    abfrage: fetch,
    oeffneDatenbank: oeffneBestandDatenbank,
    fuehreAus: laufeMitDateien,
    k6Befehl: ["k6"],
    oeffneRender: oeffneRenderStandard,
    warten: (ms) => new Promise((fertig) => setTimeout(fertig, ms)),
    jetztMs: Date.now,
    haengeAn: appendFileSync,
    ausgabe: console.log,
    adresse: STAGING_ADRESSE,
  };
}

export function fuehreBestandAus(modus, optionen = {}) {
  if (!Object.hasOwn(MODI, modus)) return Promise.reject(new Error("Staging-Lastlauf abgebrochen: modus_unbekannt"));
  const kontext = { ...standardWerkzeuge(), ...optionen };
  return Promise.resolve().then(() => MODI[modus](["loeschen", "fortsetzen"].includes(modus) ? "" : leseStufe(kontext.umgebung), kontext));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  fuehreBestandAus(process.argv[ARGUMENTE_AB]).then(
    (code) => process.exit(code),
    (fehler) => {
      console.error(fehler.message);
      process.exit(EXIT_ROT);
    },
  );
}
