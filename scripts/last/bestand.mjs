import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { laufeMitDateien } from "./lauf.mjs";
import { oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { GESPRAECH_MS_HOECHSTENS, GROESSE_GRENZE_BYTES, sollAnrufe, STUFEN, teileVon, vorigeStufe } from "./bestand-stufen.mjs";
import { leseErsatzUrsprung, pruefeErsatzStatus, pruefeLoginAmErsatz, pruefeStand, pruefeTelefonie } from "./staging.mjs";
import { abbruch } from "./stress.mjs";
import { fuehreAusWennErlaubt, STAGING_ADRESSE } from "./ziel.mjs";

const UMGEBUNG_STAGING = "staging";
const EXIT_ROT = 1;
const EXIT_GRUEN = 0;
const ARGUMENTE_AB = 2;
const MS_JE_SEKUNDE = 1000;
const ZEICHEN_WEG = Object.freeze({ loeschen: "loeschen_noch_nicht_gebaut" });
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
  if (Object.hasOwn(ZEICHEN_WEG, stufe)) abbruch(ZEICHEN_WEG[stufe]);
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

function istVollstaendig(bestand, sollKunden) {
  return bestand.kunden === sollKunden && bestand.ohneAnruf === 0;
}

function pruefeAusgangsbestand(stufe, bestand) {
  const von = STUFEN[vorigeStufe(stufe)]?.kunden ?? 0;
  const bis = STUFEN[stufe].kunden;
  if (bestand.kunden !== 0 && (bestand.kunden < von || bestand.kunden > bis)) {
    abbruch(`bestand_passt_nicht: ${bestand.kunden} Testkunden gefunden, erlaubt sind ${von === 0 ? "" : "0 oder "}${von} bis ${bis}`);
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
      pruefeAusgangsbestand(stufe, bestand);
      const groesse = await datenbank.groesse();
      const teile = teileVon(stufe, bestand.kunden, bestand.naechsteNummer).map(({ teil }) => teil);
      kontext.haengeAn(kontext.umgebung.GITHUB_OUTPUT, `teile=${JSON.stringify(teile)}\nkunden_vorher=${bestand.kunden}\nnummer_ab=${bestand.naechsteNummer}\nanrufe_vorher=${bestand.anrufe}\ngroesse_vorher=${groesse}\nbeginn_ms=${kontext.jetztMs()}\n`);
      return EXIT_GRUEN;
    });
  });
}

function teil(stufe, kontext) {
  const werte = leseWerte(kontext.umgebung, GEHEIMNISSE);
  const ersatz = leseErsatzUrsprung(werte.ersatzAdresse);
  const nummer = leseZahl(kontext.umgebung, "TEIL");
  const eintrag = teileVon(stufe, leseZahl(kontext.umgebung, "KUNDEN_VORHER"), leseZahl(kontext.umgebung, "NUMMER_AB"))[nummer];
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
    `- Davon vorhanden: ${ergebnis.kundenVorher}, neu angelegt: ${ergebnis.kundenNeu}`,
    `- Testkunden ohne Anruf: ${ergebnis.ohneAnruf}`,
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
  const kundenVorher = leseZahl(kontext.umgebung, "KUNDEN_VORHER");
  const anrufeVorher = leseZahl(kontext.umgebung, "ANRUFE_VORHER");
  const { bestand, nachher } = await mitDatenbank(kontext.oeffneDatenbank, adresse, async (datenbank) => ({
    bestand: await datenbank.zaehleBestand(),
    nachher: await datenbank.groesse(),
  }));
  const { kunden } = STUFEN[stufe];
  const ergebnis = {
    stufe,
    sollKunden: kunden,
    sollAnrufe: sollAnrufe(stufe, kundenVorher, anrufeVorher),
    kundenVorher,
    kundenNeu: bestand.kunden - kundenVorher,
    kunden: bestand.kunden,
    ohneAnruf: bestand.ohneAnruf,
    anrufe: bestand.anrufe,
    laufzeitS: Math.round((kontext.jetztMs() - beginn) / MS_JE_SEKUNDE),
    groesseVorherBytes: vorher,
    groesseNachherBytes: nachher,
    anlegen: (kontext.umgebung.ANLEGEN_ERGEBNIS ?? "").trim() || "unbekannt",
    anlegenGrund: (kontext.umgebung.ANLEGEN_GRUND ?? "").trim(),
  };
  if (kontext.umgebung.GITHUB_STEP_SUMMARY) kontext.haengeAn(kontext.umgebung.GITHUB_STEP_SUMMARY, fasseZusammen(ergebnis));
  kontext.ausgabe(JSON.stringify(ergebnis));
  return istVollstaendig(bestand, kunden) ? EXIT_GRUEN : EXIT_ROT;
}

const MODI = Object.freeze({ vorbereiten, teil: (stufe, kontext) => meldeGrund(kontext, () => teil(stufe, kontext)), abschliessen });

function standardWerkzeuge() {
  return {
    umgebung: env,
    abfrage: fetch,
    oeffneDatenbank: oeffneBestandDatenbank,
    fuehreAus: laufeMitDateien,
    k6Befehl: ["k6"],
    jetztMs: Date.now,
    haengeAn: appendFileSync,
    ausgabe: console.log,
    adresse: STAGING_ADRESSE,
  };
}

export function fuehreBestandAus(modus, optionen = {}) {
  if (!Object.hasOwn(MODI, modus)) return Promise.reject(new Error("Staging-Lastlauf abgebrochen: modus_unbekannt"));
  const kontext = { ...standardWerkzeuge(), ...optionen };
  return Promise.resolve().then(() => MODI[modus](leseStufe(kontext.umgebung), kontext));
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
