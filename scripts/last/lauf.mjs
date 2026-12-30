import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { MCP_DENIAL_TEXTS } from "../../src/i18n/mcp-denial-texts.ts";
import { MCP_ERROR_CODE, MCP_TEXTS } from "../../src/i18n/mcp-texts.ts";
import { KUNDEN_GRENZEN } from "./arten.mjs";
import { umgebungOhneZugaenge } from "./befehl.mjs";
import { fasseFehlerZusammen, leseAnrufBelege, leseGrenzBelege, leseKaeuferBelege, leseKundenBelege, leseWarteBelege } from "./ergebnis.js";
import { bewerteLauf, nurFehlerquoteUeberGrenze } from "./schwellen.mjs";
import { fuehreAusWennErlaubt } from "./ziel.mjs";
import { zeitpunktS } from "./webhooks.mjs";

const ABLAEUFE = new URL("./ablaeufe.js", import.meta.url).pathname;
const UMGEBUNG_CI = "ci";
const EXIT_ROT = 1;
const ARGUMENTE_AB = 2;
const ROTPROBE_ARGUMENT = "--rotprobe=";
const BEGRENZER_SCHLUESSEL = Object.freeze(["ausgelastet", "gleichzeitig_limit"]);
const GRUND_SCHLUESSEL = Object.freeze([...KUNDEN_GRENZEN, "ausgelastet"]);
const UNKLARER_START = Object.freeze([
  MCP_ERROR_CODE.CALL_START_UNCONFIRMED,
  MCP_ERROR_CODE.CALL_START_REJECTED,
  MCP_ERROR_CODE.UPSTREAM_UNREACHABLE,
  MCP_ERROR_CODE.UPSTREAM_INCOMPLETE,
  MCP_ERROR_CODE.UPSTREAM_INVALID,
]);
const ROTPROBEN = Object.freeze(["fehler", "verwerfen"]);

function fuehreK6Aus(k6Befehl, dateien, signal) {
  const [programm, ...argumente] = k6Befehl;
  const werte = Object.entries(dateien).flatMap(([name, pfad]) => ["-e", `${name}=${pfad}`]);
  return new Promise((fertig, fehler) => {
    const kind = spawn(programm, [...argumente, "run", "--quiet", ...werte, ABLAEUFE], { env: umgebungOhneZugaenge(), stdio: ["inherit", "inherit", "pipe"], signal });
    let ausgabe = "";
    let grund;
    kind.stderr.setEncoding("utf8");
    kind.stderr.on("data", (teil) => {
      process.stderr.write(teil);
      ausgabe += teil;
    });
    kind.on("error", (ausloeser) => {
      grund = ausloeser;
    });
    kind.on("close", (code) => {
      const zeilen = ausgabe.split("\n");
      for (const zeile of fasseFehlerZusammen(zeilen)) process.stderr.write(`${zeile}\n`);
      if (grund !== undefined) fehler(grund);
      else if (code === 0) fertig(zeilen);
      else fehler(new Error(`k6 endete mit ${code}`));
    });
  });
}

function ablehnungstexte() {
  return Object.values(MCP_DENIAL_TEXTS).flatMap((sprache) => BEGRENZER_SCHLUESSEL.map((schluessel) => sprache[schluessel]));
}

function unklarTexte() {
  return Object.values(MCP_TEXTS).flatMap((sprache) => UNKLARER_START.map((kennung) => sprache.errors[kennung]));
}

function grundTexte() {
  return Object.fromEntries(Object.values(MCP_DENIAL_TEXTS).flatMap((sprache) => GRUND_SCHLUESSEL.map((grund) => [sprache[grund], grund])));
}

function leseGemeldeteKaeufer(zeilen, kaeufer) {
  const belege = leseKaeuferBelege(zeilen);
  if (belege.length === 0) throw new Error(`Der Lasttreiber hat keinen der ${kaeufer} Käufer gemeldet`);
  return belege;
}

function mitBelegen(ergebnis, konfiguration, zeilen) {
  if (konfiguration.grenzen) return { ...ergebnis, grenzBelege: leseGrenzBelege(zeilen) };
  if (konfiguration.aufraeumen) return { ...ergebnis, kundenBelege: leseKundenBelege(zeilen) };
  if (konfiguration.gleichzeitigeKunden) return { ...ergebnis, wartendeAnrufe: leseWarteBelege(zeilen) };
  if (konfiguration.kaeufer) return { ...ergebnis, kaeuferBelege: leseGemeldeteKaeufer(zeilen, konfiguration.kaeufer) };
  return konfiguration.belege ? { ...ergebnis, anrufe: leseAnrufBelege(zeilen) } : ergebnis;
}

export async function laufeMitDateien(k6Befehl, konfiguration, { signal } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-last-"));
  try {
    const konfigDatei = join(ordner, "konfiguration.json");
    const ergebnisDatei = join(ordner, "ergebnis.json");
    const texte = { ablehnungstexte: ablehnungstexte(), unklarTexte: unklarTexte(), ...(konfiguration.grenzen && { grundTexte: grundTexte() }) };
    await writeFile(konfigDatei, JSON.stringify({ ...konfiguration, ...texte }));
    const zeilen = await fuehreK6Aus(k6Befehl, { LAST_KONFIG: konfigDatei, LAST_ERGEBNIS: ergebnisDatei }, signal);
    const ergebnis = JSON.parse(await readFile(ergebnisDatei, "utf8"));
    return mitBelegen(ergebnis, konfiguration, zeilen);
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

function mitFrischenWebhooks(umgebung, jetztMs) {
  if (umgebung.signiereWebhooks === undefined) return umgebung.konfiguration;
  return { ...umgebung.konfiguration, webhooks: umgebung.signiereWebhooks(zeitpunktS(jetztMs())) };
}

function messeEinmal(umgebung, k6Befehl, jetztMs) {
  const geprueft = [];
  const messung = [...umgebung.ziele, ...(umgebung.konfiguration.ziele ?? umgebung.ziele)].reduceRight(
    (innen, ziel) => () =>
      fuehreAusWennErlaubt(ziel, UMGEBUNG_CI, (origin) => {
        geprueft.push(origin);
        return innen();
      }),
    () => laufeMitDateien(k6Befehl, { ...mitFrischenWebhooks(umgebung, jetztMs), ziele: geprueft.slice(umgebung.ziele.length) }),
  );
  return messung().then((ergebnis) => ({ ergebnis, urteil: bewerteLauf(ergebnis) }));
}

function beschreibeErstenLauf({ ergebnis }) {
  const aufteilung =
    ergebnis.httpFehlgeschlagen === undefined
      ? ""
      : ` (${ergebnis.anfragen} Anfragen, http_req_failed ${ergebnis.httpFehlgeschlagen}, ablauf_fehler ${ergebnis.ablaufFehler}, abgelehnt ${ergebnis.abgelehnt})`;
  return `Lastlauf: erster Lauf Fehlerquote ${ergebnis.fehlerquoteProzent} %${aufteilung}, einmalige Wiederholung`;
}

async function ladeUndStarteLokaleUmgebung(optionen) {
  const { starteLokaleUmgebung } = await import("./umgebung.mjs");
  return starteLokaleUmgebung(optionen);
}

export async function fuehreLastlaufAus({ k6Befehl = ["k6"], starte = ladeUndStarteLokaleUmgebung, rotprobe, jetztMs = Date.now } = {}) {
  if (rotprobe !== undefined && !ROTPROBEN.includes(rotprobe)) throw new Error(`Lastlauf abgebrochen: rotprobe ${rotprobe} unbekannt`);
  const umgebung = await starte({ rotprobe });
  try {
    const erster = await messeEinmal(umgebung, k6Befehl, jetztMs);
    if (!nurFehlerquoteUeberGrenze(erster.urteil)) return erster;
    console.error(beschreibeErstenLauf(erster));
    return { ...(await messeEinmal(umgebung, k6Befehl, jetztMs)), ersterLauf: erster };
  } finally {
    await umgebung.schliessen();
  }
}

async function main(argumente) {
  const rotprobe = argumente[0]?.startsWith(ROTPROBE_ARGUMENT) ? argumente[0].slice(ROTPROBE_ARGUMENT.length) : undefined;
  const k6Rest = rotprobe === undefined ? argumente : argumente.slice(1);
  const k6Befehl = k6Rest.length > 0 ? k6Rest : ["k6"];
  const { ergebnis, urteil, ersterLauf } = await fuehreLastlaufAus({ k6Befehl, rotprobe });
  console.log(JSON.stringify({ ergebnis, urteil, ersterLauf }));
  return urteil.gruen ? 0 : EXIT_ROT;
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
