import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { frageOhneTreibertext, richteAbfragestatistikEin } from "./abfragen.mjs";
import { fuehreBefehlAus, umgebungOhneZugaenge } from "./befehl.mjs";
import { holeBestandAbbild } from "./bestand-abbild.mjs";
import { mitDatenbank, oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { GROESSE_GRENZE_BYTES, STANDARD_BESTAND, STUFEN } from "./bestand-stufen.mjs";
import { beendeMitErgebnis } from "./ergebnis-datei.mjs";
import { LASTDATENBANK, legeLastdatenbankNeuAn, leseLastdatenbank } from "./lastdatenbank.mjs";
import { stelleModusHer } from "./modus.mjs";
import { leseZugaenge, mitDatenbankAbhilfe, ZUGAENGE } from "./vorab.mjs";
import { abbruch } from "./ziel.mjs";

const EXIT_GRUEN = 0;
const GESAMTFRIST_MIN = 30;
const MS_JE_MINUTE = 60_000;
const GESAMTFRIST_MS = GESAMTFRIST_MIN * MS_JE_MINUTE;
const BYTES_JE_MB = 1_000_000;
const RECHT_FEHLT = Object.freeze({ 42501: "lastdatenbank_recht_fehlt" });
const OHNE_VERBINDUNG = /connection to server|could not translate host name|FATAL:/;
const FEHLER_VON_POSTGRES = /ERROR:.*/g;

const stufenNamen = new Intl.ListFormat("de", { type: "disjunction" }).format(Object.keys(STUFEN));
const inMb = (bytes) => `${Math.ceil(bytes / BYTES_JE_MB)} MB`;

function leseStufe({ BESTAND: bestand }) {
  const stufe = bestand || STANDARD_BESTAND;
  if (!Object.hasOwn(STUFEN, stufe)) abbruch("bestand_unerlaubt", `Eine Reihe gegen Staging braucht als „bestand“ genau eine Stufe: ${stufenNamen}.`);
  return stufe;
}

function inDatenbank(adresse, arbeit) {
  const oeffne = (ziel) => oeffneBestandDatenbank(ziel, { abfrageFristMs: GESAMTFRIST_MS });
  return mitDatenbankAbhilfe(() => mitDatenbank(oeffne, adresse, arbeit));
}

function pruefeGroesse({ stufe, datenbankBytes }, normaleBytes) {
  if (!Number.isSafeInteger(datenbankBytes) || datenbankBytes <= 0) {
    abbruch("abbild_ohne_groesse", `Das Abbild ${stufe} nennt die Größe seiner Datenbank nicht. Der Ablauf „Bestand“ muss für ${stufe} neu laufen.`);
  }
  if (normaleBytes + datenbankBytes > GROESSE_GRENZE_BYTES) {
    const belegt = `Die normale Datenbank belegt ${inMb(normaleBytes)}, der Bestand ${stufe} braucht ${inMb(datenbankBytes)}`;
    abbruch("speicher_reicht_nicht", `${belegt}, zusammen ist das mehr als die Grenze von ${inMb(GROESSE_GRENZE_BYTES)}.`);
  }
}

function grundVonPgRestore(meldung, ohneZugang) {
  if (OHNE_VERBINDUNG.test(meldung)) return `pg_restore kommt nicht in die Datenbank ${LASTDATENBANK}. Zugang und Zertifikat der Staging-Datenbank prüfen.`;
  const zeilen = meldung.match(FEHLER_VON_POSTGRES);
  if (zeilen === null) return "pg_restore konnte das Abbild nicht lesen oder nicht starten. Hilft ein neuer Lauf nicht, muss der Ablauf „Bestand“ neu laufen.";
  return `Postgres lehnt das Abbild ab: ${ohneZugang(zeilen.join(" | "))}`;
}

async function spieleAbbildEin(abbild, { zugang, ohneZugang }, signal) {
  const umgebung = { ...umgebungOhneZugaenge(), ...zugang, PGSSLMODE: "verify-full", PGSSLROOTCERT: "system" };
  try {
    await fuehreBefehlAus("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${LASTDATENBANK}`, abbild], { env: umgebung, signal });
  } catch (fehler) {
    abbruch("einspielen_gescheitert", grundVonPgRestore(fehler.message, ohneZugang));
  }
}

function pruefeZahlen(ist, soll) {
  if (ist.kunden === soll.kunden && ist.anrufe === soll.anrufe) return;
  abbruch("bestand_weicht_ab", `In ${LASTDATENBANK} liegen ${ist.kunden} Kunden und ${ist.anrufe} Anrufe, das Abbild nennt ${soll.kunden} Kunden und ${soll.anrufe} Anrufe.`);
}

async function holeBestand({ stufe, normaleAdresse, ordner }, signal) {
  const bestand = await holeBestandAbbild(stufe, { ordner, signal });
  pruefeGroesse(bestand, await inDatenbank(normaleAdresse, (datenbank) => datenbank.groesse()));
  return bestand;
}

async function baueLastdatenbankAuf(bestand, { stufe, normaleAdresse, last }, signal) {
  await inDatenbank(normaleAdresse, (datenbank) =>
    legeLastdatenbankNeuAn({ name: LASTDATENBANK, abfrage: (sql) => frageOhneTreibertext(datenbank, sql, RECHT_FEHLT) }),
  );
  await spieleAbbildEin(bestand.abbild, last, signal);
  const ist = await inDatenbank(last.adresse, async (datenbank) => {
    await richteAbfragestatistikEin(datenbank);
    await frageOhneTreibertext(datenbank, "ANALYZE");
    return datenbank.zaehleBestand();
  });
  pruefeZahlen(ist, bestand);
  console.log(`${LASTDATENBANK} ist neu aufgebaut: ${stufe} mit ${ist.kunden} Kunden und ${ist.anrufe} Anrufen, Abbild vom ${bestand.zeitpunkt}`);
}

function gesamtfrist() {
  let restMs = GESAMTFRIST_MS;
  return async (arbeit) => {
    const beginnMs = performance.now();
    const signal = AbortSignal.timeout(Math.max(0, Math.floor(restMs)));
    const abgelaufen = new Promise((_fertig, fehler) => {
      const melde = () => fehler(new Error(`Das Einspielen des Bestands wurde nach ${GESAMTFRIST_MIN} Minuten abgebrochen`));
      signal.addEventListener("abort", melde, { once: true });
    });
    try {
      return await Promise.race([arbeit(signal), abgelaufen]);
    } finally {
      restMs -= performance.now() - beginnMs;
    }
  };
}

async function main() {
  const stufe = leseStufe(env);
  const { datenbank: normaleAdresse } = leseZugaenge(env, { datenbank: ZUGAENGE.datenbank });
  const last = leseLastdatenbank(normaleAdresse);
  const ordner = await mkdtemp(join(tmpdir(), "hermes-bestand-"));
  try {
    const inDerFrist = gesamtfrist();
    const auftrag = { stufe, normaleAdresse, last, ordner };
    const bestand = await inDerFrist((signal) => holeBestand(auftrag, signal));
    await stelleModusHer({ modus: "normal", umgebung: env });
    await inDerFrist((signal) => baueLastdatenbankAuf(bestand, auftrag, signal));
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
  return EXIT_GRUEN;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await beendeMitErgebnis(main);
