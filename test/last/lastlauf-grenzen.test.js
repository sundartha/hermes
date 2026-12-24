import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const ERSATZ = "https://ersatz-last.example.invalid";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const MCP_TOKEN = "mcp-zugriff-grenzen-wert";
const EIGENE_NUMMER = "+493012345678";
const START_MS = 1_800_000_000_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_KAPUTT = 500;
const TEXTE = Object.freeze({
  stundenlimit: "The hourly limit for outbound calls has been reached. No call was placed. Please try again later.",
  ziel_limit: "The repeat limit for this destination has been reached. No call was placed. Please try again later.",
  gleichzeitig_limit: "This Hermes account already has as many calls running at once as allowed. No call was placed. Please wait until a running call ends.",
  minutes:
    "The call minutes included in your plan are used up. No call was placed. For more minutes right away, upgrade your plan in the customer portal (Hermes dashboard, Billing).",
  ausgelastet: "Hermes is at capacity right now. No call was placed. Please try again in a few minutes.",
});
const NORMALE_KUNDEN = [0, 1, 2, 3, 4, 5];
const KUNDEN_EINES_LAUFS = 120;
const AUSGEHEND = 1;
const ANDERER_AUSGEHEND = 2;
const GRENZ_KUNDEN = ["grenze_gleichzeitig-0", "grenze_gleichzeitig-1", "grenze_gleichzeitig-2"];
const [ERSTER, BETROFFENER] = GRENZ_KUNDEN;
const VERSUCHE = 10;
const GRENZE = 2;
const LETZTER_VERSUCH = VERSUCHE - 1;
const GRENZ_GESPRAECH_MS = 60_000;
const UEBLICHES_GESPRAECH_MS = 50_000;
const WEIT_UEBER_DEM_BUDGET_MS = 30_000;
const ZEILEN_BIS_ZUM_INHALT = 2;
const DAUER_WEG = { dienst: "elevenlabs", methode: "POST", vorlage: "/ersatz/gespraechsdauer" };
const GESUND = Object.freeze({ cpu: 5, rueckfrageAnteil: 10, fehlerquote: 0 });
const INSTANZ_A = "srv-last-a";
const INSTANZ_B = "srv-last-b";
const ZWEI_INSTANZEN = [INSTANZ_A, INSTANZ_B];
const PLATZ_BEDARF = 20;
const RESERVE = 10;
const EIN_TAG_MS = 86_400_000;
const PRODUKTION = Object.freeze({ MAX_CALLS_PER_HOUR: 6, PER_TARGET_WINDOW_MS: EIN_TAG_MS, MINUTEN_STARTER: 30 });
const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
const JE_STUNDE = PRODUKTION.MAX_CALLS_PER_HOUR;
const JE_ZIEL = 3;
const JE_ZIEL_PRODUKTION = 10;
const WIRKSAM = Object.freeze({
  ...PRODUKTION,
  [ZIEL_GRENZE]: JE_ZIEL,
  AUSGEHEND_JE_KUNDE: GRENZE,
  MINUTEN_PRO: 121,
  FRISTEN_TAKT_MS: 14_000,
  RATE_LIMIT_PER_MIN: 5001,
  LOGIN_RATE_LIMIT_PER_MIN: 3001,
  SERVER_INSTANCES: 2,
  ELEVENLABS_PLAETZE: PLATZ_BEDARF + RESERVE,
  ELEVENLABS_PLAETZE_RESERVE: RESERVE,
  TELNYX_PLAETZE: PLATZ_BEDARF + RESERVE + 1,
  TELNYX_PLAETZE_RESERVE: RESERVE + 1,
});
const dreiKunden = (szenario) => [0, 1, 2].map((nummer) => `${szenario}-${nummer}`);
const STUNDE = Object.freeze({
  name: "Anrufe je Stunde",
  muster: /stunde/i,
  kunden: dreiKunden("grenze_stunde"),
  wert: JE_STUNDE,
  vorab: JE_STUNDE - 1,
  stoesse: 1,
  abgewiesen: new RegExp(`stundenlimit\\D*${VERSUCHE - 1}(?!\\d)`),
  dubletten: 0,
});
const ZIEL = Object.freeze({
  name: "Anrufe je Ziel",
  muster: /ziel/i,
  kunden: dreiKunden("grenze_ziel"),
  wert: JE_ZIEL,
  vorab: JE_ZIEL - 1,
  stoesse: 2,
  abgewiesen: new RegExp(`ziel_limit\\D*${VERSUCHE}(?!\\d)`),
  dubletten: VERSUCHE - 1,
});
const GLEICHZEITIG = /gleichzeitig/i;
const NACHEINANDER = [STUNDE, ZIEL];
const ALLE_GRENZ_KUNDEN = [...GRENZ_KUNDEN, ...STUNDE.kunden, ...ZIEL.kunden];
const versucheVon = ({ vorab, stoesse }) => vorab + stoesse * VERSUCHE;
const ALLE_VERSUCHE = GRENZ_KUNDEN.length * VERSUCHE + NACHEINANDER.reduce((summe, grenze) => summe + grenze.kunden.length * versucheVon(grenze), 0);
const KURZES_GESPRAECH_MS = 10_000;
const PLATZ_SPAET_FREI_MS = 9000;
const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
});

const json = (wert) => new Response(JSON.stringify(wert), { status: HTTP_OK });

function baueAbfrage({ status = GESUND, pfade = [DAUER_WEG], hermes = { grenzen: WIRKSAM }, instanzen = ZWEI_INSTANZEN, gefragt = [], statusroute } = {}) {
  let healthz = 0;
  const naechsteInstanz = () => instanzen[healthz++ % instanzen.length];
  const wege = {
    [`${STAGING_ADRESSE}/healthz`]: () => json({ ok: true, commit: COMMIT, instanz: naechsteInstanz() }),
    [`${STAGING_ADRESSE}/intern/status`]: statusroute ?? (() => new Response(JSON.stringify(hermes), { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } })),
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
    [`${ERSATZ}/status`]: () => json(status),
    [`${ERSATZ}/ersatz/pfade`]: () => json(pfade),
  };
  return async (adresse) => {
    const { origin, pathname } = new URL(adresse);
    gefragt.push(pathname);
    return wege[`${origin}${pathname}`]();
  };
}

async function laufe(t, { art = "grenzen", kunden = NORMALE_KUNDEN, faelle = {}, antworten } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-grenzen-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: "Tisch reserviert", texte: TEXTE, grenzen: { stunde: JE_STUNDE, ziel: JE_ZIEL } };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  try {
    const lauf = await fuehreStagingLastlaufAus({
      umgebung: { ...UMGEBUNG, ART: art },
      abfrage: baueAbfrage(antworten),
      jetztMs: () => START_MS,
      k6Befehl: [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)],
    });
    const angehaengt = [];
    const code = meldeLauf(lauf, { GITHUB_STEP_SUMMARY: "zusammenfassung.md" }, { schreibe: () => {}, haengeAn: (_datei, text) => angehaengt.push(text), ausgabe: (text) => ausgabe.push(text) });
    const { anfragen, anrufe } = JSON.parse(await readFile(protokoll, "utf8"));
    return { ...lauf, code, zusammenfassung: angehaengt.join("\n"), anfragen, anrufe, ausgabe: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Lauf ${art} endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

const zellen = (zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim());

function leseZeile(spalten, werte) {
  const unter = (anfang) => spalten.flatMap((name, stelle) => (name.startsWith(anfang) ? [`${name} ${werte[stelle]}`] : [])).join(" ");
  const zahl = (anfang) => Number(/\d+$/.exec(unter(anfang))?.[0]);
  return {
    kunde: werte[spalten.findIndex((name) => name.startsWith("kunde"))],
    grenze: unter("grenz"),
    abgewiesen: unter("abgewiesen"),
    versuche: zahl("versuche"),
    zugelassen: zahl("zugelassen"),
    angelegt: zahl("angelegt"),
    dubletten: zahl("dublette"),
    instanzen: zahl("instanzen"),
  };
}

function ganzeTabelle({ zusammenfassung }) {
  const zeilen = zusammenfassung.split("\n").map((zeile) => zeile.trim());
  const kopf = zeilen.findIndex((zeile) => zeile.startsWith("|") && /versuche/i.test(zeile) && /zugelassen/i.test(zeile));
  assert.ok(kopf >= 0, `die Zusammenfassung hat eine Tabelle mit den Spalten Kunde, Grenze, Versuche, zugelassen, abgewiesen und angelegt, war:\n${zusammenfassung}`);
  const spalten = zellen(zeilen[kopf]).map((name) => name.toLowerCase());
  const danach = [...zeilen.slice(kopf + ZEILEN_BIS_ZUM_INHALT), ""];
  return danach.slice(0, danach.findIndex((zeile) => !zeile.startsWith("|"))).map((zeile) => leseZeile(spalten, zellen(zeile)));
}

const tabelle = (lauf, muster = GLEICHZEITIG) => ganzeTabelle(lauf).filter(({ grenze }) => muster.test(grenze));
const zahlen = ({ versuche, zugelassen, angelegt }) => ({ versuche, zugelassen, angelegt });
const WIE_VORGESEHEN = Object.freeze({ versuche: VERSUCHE, zugelassen: GRENZE, angelegt: GRENZE });
const vonKunde = ({ anfragen }, kunde) => anfragen.filter((anfrage) => anfrage.iteration === kunde);
const werkzeug = ({ pfad, koerper }) => (pfad === "/mcp" ? JSON.parse(koerper).params : undefined);
const platzierungen = (lauf, kunde) => vonKunde(lauf, kunde).filter((anfrage) => werkzeug(anfrage)?.name === "place_call");
const angerufen = (anfrage) => werkzeug(anfrage).arguments.to;

function gruendeDerGrenze(lauf, muster = GLEICHZEITIG) {
  assert.equal(lauf.urteil.gruen, false, "der Lauf ist rot");
  assert.notEqual(lauf.code, 0, "der Workflow-Schritt scheitert");
  const gruende = lauf.urteil.gruende.filter((grund) => muster.test(grund));
  assert.ok(gruende.length > 0, `ein Grund nennt die Grenze ${muster}, waren: ${lauf.urteil.gruende.join(", ")}`);
  return gruende;
}

function pruefeKundeGenannt(gruende, kunde) {
  assert.ok(gruende.some((grund) => new RegExp(`(?<!\\w)${kunde}(?!\\w)`).test(grund)), `ein Grund nennt den Kunden ${kunde}, waren: ${gruende.join(", ")}`);
}

test("Lastlauf grenzen: nimmt Hermes je Kunde 2 von 10 gleichzeitigen Anrufen an und weist 8 mit gleichzeitig_limit ab, ist der Lauf gruen und die Zusammenfassung nennt das je Kunde", async (t) => {
  const lauf = await laufe(t);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  assert.equal(lauf.code, 0);
  const zeilen = tabelle(lauf);
  assert.equal(zeilen.length, GRENZ_KUNDEN.length);
  assert.equal(new Set(zeilen.map(({ kunde }) => kunde)).size, GRENZ_KUNDEN.length, "jeder der 3 Kunden hat eine eigene Zeile");
  for (const zeile of zeilen) {
    assert.deepEqual(zahlen(zeile), WIE_VORGESEHEN, `Kunde ${zeile.kunde}`);
    assert.match(zeile.grenze, /gleichzeitig/i, "die Zeile sagt, um welche Grenze es geht");
    assert.match(zeile.grenze, /(?<!\d)2(?!\d)/, "die Zeile nennt den Wert der Grenze");
    assert.match(zeile.abgewiesen, /gleichzeitig_limit\D*8(?!\d)/, "die Zeile nennt die Abweisungen mit ihrem Grund");
  }
});

test("Lastlauf grenzen: jeder der 3 Kunden schickt seine 10 Anrufe auf einmal, alle an verschiedene Nummern, die im ganzen Lauf kein normaler Kunde benutzt", async (t) => {
  const kunden = Array.from({ length: KUNDEN_EINES_LAUFS }, (_, nummer) => nummer);
  const lauf = await laufe(t, { kunden });
  for (const kunde of GRENZ_KUNDEN) {
    const anfragen = platzierungen(lauf, kunde);
    assert.equal(anfragen.length, VERSUCHE);
    const stapel = new Set(anfragen.map((anfrage) => anfrage.stapel));
    assert.ok(stapel.size === 1 && !stapel.has(undefined), `k6 sendet die ${VERSUCHE} Anrufe von ${kunde} wirklich zugleich, nicht nacheinander oder in Teilen (batchPerHost ist ohne Angabe 6)`);
  }
  const nummernDerGrenzkunden = GRENZ_KUNDEN.flatMap((kunde) => platzierungen(lauf, kunde).map(angerufen));
  assert.equal(new Set(nummernDerGrenzkunden).size, GRENZ_KUNDEN.length * VERSUCHE);
  const normale = new Set(lauf.anrufe.filter(({ iteration }) => kunden.includes(iteration)).map(({ nummer }) => nummer));
  assert.equal(normale.size, KUNDEN_EINES_LAUFS);
  assert.deepEqual(nummernDerGrenzkunden.filter((nummer) => normale.has(nummer)), []);
});

test("Lastlauf grenzen: keine zwei Kunden rufen dieselbe Nummer an, sonst gilt am Ersatz die gemeldete Gespraechsdauer des einen fuer den anderen", async (t) => {
  const kunden = Array.from({ length: KUNDEN_EINES_LAUFS }, (_, nummer) => nummer);
  const lauf = await laufe(t, { kunden });
  const jeKunde = [
    ...ALLE_GRENZ_KUNDEN.map((kunde) => [...new Set(platzierungen(lauf, kunde).map(angerufen))]),
    ...kunden.map((kunde) => lauf.anrufe.filter(({ iteration }) => iteration === kunde).map(({ nummer }) => nummer)),
  ];
  for (const nummern of jeKunde) assert.ok(nummern.length > 0, "jeder Kunde des Laufs ruft an oder wird angerufen");
  assert.equal(new Set(jeKunde.flat()).size, jeKunde.flat().length);
});

test("Lastlauf grenzen: nur die Anrufe der Kunden ueber der Grenze dauern 60 s, die der normalen Kunden so lange wie sonst", async (t) => {
  const lauf = await laufe(t);
  const dauern = (kunden) => [...new Set(lauf.anrufe.filter(({ iteration }) => kunden.includes(iteration)).map(({ beginn, ende }) => ende - beginn))];
  assert.deepEqual(dauern(GRENZ_KUNDEN), [GRENZ_GESPRAECH_MS]);
  assert.deepEqual(dauern(NORMALE_KUNDEN), [UEBLICHES_GESPRAECH_MS]);
});

test("Lastlauf grenzen: die normalen Kunden tun genau dasselbe wie in der Art last", async (t) => {
  const schritte = (lauf) =>
    lauf.anfragen
      .filter(({ iteration }) => NORMALE_KUNDEN.includes(iteration))
      .map(({ iteration, ms, methode, ursprung, pfad, koerper }) => ({ iteration, ms, methode, ursprung, pfad, werkzeug: werkzeug({ pfad, koerper }) }));
  const last = await laufe(t, { art: "last" });
  assert.ok(schritte(last).length > 0);
  assert.deepEqual(schritte(await laufe(t)), schritte(last));
});

for (const [zugelassen, name] of [
  [GRENZE + 1, "einen Anruf zu viel"],
  [GRENZE - 1, "einen Anruf zu wenig"],
]) {
  test(`Lastlauf grenzen: laesst Hermes bei einem Kunden ${name} zu, ist der Lauf rot und nennt Kunde und Grenze`, async (t) => {
    const lauf = await laufe(t, { faelle: { [BETROFFENER]: { grenze: zugelassen } } });
    const gruende = gruendeDerGrenze(lauf);
    const auffaellig = tabelle(lauf).filter((zeile) => zeile.zugelassen !== GRENZE);
    assert.deepEqual(auffaellig.map(zahlen), [{ versuche: VERSUCHE, zugelassen, angelegt: zugelassen }]);
    pruefeKundeGenannt(gruende, auffaellig[0].kunde);
  });
}

const FALSCHE_ANTWORTEN = [
  ["mit ausgelastet abgewiesen wird", { text: TEXTE.ausgelastet }],
  ["mit stundenlimit abgewiesen wird", { text: TEXTE.stundenlimit }],
  ["mit einem unbekannten Text abgewiesen wird", { text: "This number cannot be called." }],
  ["mit 502 beantwortet wird", { stoerung: "gateway" }],
  ["keine Antwort bekommt", { stoerung: "verbindungWeg" }],
  ["mit 200 ohne Inhalt beantwortet wird", { stoerung: "leer" }],
  ["mit abgeschnittenem Inhalt beantwortet wird", { stoerung: "abgeschnitten" }],
];

for (const [name, antwort] of FALSCHE_ANTWORTEN) {
  test(`Lastlauf grenzen: der Lauf ist rot, wenn einer der 10 Versuche ${name}, obwohl genau 2 zugelassen sind`, async (t) => {
    gruendeDerGrenze(await laufe(t, { faelle: { [BETROFFENER]: { versuche: { [LETZTER_VERSUCH]: antwort } } } }));
  });
}

const WEITERER_ANRUF = Object.freeze({ id: "call_zusaetzlich", status: "completed", startedAt: "2027-01-15T08:00:00.000Z" });
const ABWEICHENDE_LISTEN = [
  ["ein Anruf mehr angelegt als zugelassen", { zusaetzlichInListe: [{ ...WEITERER_ANRUF, direction: "outbound" }] }, GRENZE + 1],
  ["ein zugelassener Anruf nicht angelegt", { inListeHoechstens: GRENZE - 1 }, GRENZE - 1],
];

for (const [name, fall, angelegt] of ABWEICHENDE_LISTEN) {
  test(`Lastlauf grenzen: ist laut list_calls ${name}, ist der Lauf rot und nennt den Kunden`, async (t) => {
    const lauf = await laufe(t, { faelle: { [BETROFFENER]: fall } });
    const gruende = gruendeDerGrenze(lauf);
    const auffaellig = tabelle(lauf).filter((zeile) => zeile.angelegt !== GRENZE);
    assert.deepEqual(auffaellig.map(zahlen), [{ versuche: VERSUCHE, zugelassen: GRENZE, angelegt }]);
    pruefeKundeGenannt(gruende, auffaellig[0].kunde);
  });
}

test("Lastlauf grenzen: ein eingehender Anruf in list_calls zaehlt nicht als angelegter Versuch", async (t) => {
  const lauf = await laufe(t, { faelle: { [BETROFFENER]: { zusaetzlichInListe: [{ ...WEITERER_ANRUF, direction: "inbound" }] } } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  assert.deepEqual(tabelle(lauf).map(zahlen), GRENZ_KUNDEN.map(() => WIE_VORGESEHEN));
});

const FEHLENDE_ERGEBNISSE = [
  ["sich einer der 3 Kunden nicht anmelden kann", [BETROFFENER], { loginStatus: HTTP_KAPUTT }],
  ["sich keiner der 3 Kunden anmelden kann", GRENZ_KUNDEN, { loginStatus: HTTP_KAPUTT }],
  ["list_calls bei einem Kunden nie antwortet", [BETROFFENER], { listeStoerung: "gateway" }],
];

for (const [name, betroffene, fall] of FEHLENDE_ERGEBNISSE) {
  test(`Lastlauf grenzen: der Lauf ist rot mit der Grenze als Grund, wenn ${name}`, async (t) => {
    gruendeDerGrenze(await laufe(t, { faelle: Object.fromEntries(betroffene.map((kunde) => [kunde, fall])) }));
  });
}

for (const grund of ["stundenlimit", "ziel_limit", "gleichzeitig_limit", "minutes"]) {
  test(`Lastlauf grenzen: schon eine einzige Abweisung mit ${grund} bei einem normalen Kunden macht den Lauf rot`, async (t) => {
    const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { abweisung: TEXTE[grund] } } });
    assert.equal(lauf.urteil.gruen, false);
    assert.notEqual(lauf.code, 0);
    assert.ok(lauf.urteil.gruende.some((text) => text.includes(grund)), `ein Grund nennt ${grund}, waren: ${lauf.urteil.gruende.join(", ")}`);
    assert.match(lauf.zusammenfassung, new RegExp(`normal.*${grund}\\D*1(?!\\d)`, "i"), "die Zusammenfassung nennt Grund und Anzahl bei den normalen Kunden");
    assert.deepEqual(tabelle(lauf).map(zahlen), GRENZ_KUNDEN.map(() => WIE_VORGESEHEN), "die Kunden ueber der Grenze sind davon nicht betroffen");
  });
}

test("Lastlauf grenzen: die Zusammenfassung zaehlt Abweisungen normaler Kunden mit demselben Grund zusammen", async (t) => {
  const abgewiesen = { abweisung: TEXTE.stundenlimit };
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: abgewiesen, [ANDERER_AUSGEHEND]: abgewiesen } });
  assert.match(lauf.zusammenfassung, /normal.*stundenlimit\D*2(?!\d)/i);
});

test("Lastlauf grenzen: ist Hermes fuer einen normalen Kunden ausgelastet, bleibt der Lauf wie in last gruen", async (t) => {
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { abweisung: TEXTE.ausgelastet } } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

const LANGSAM = Object.freeze({ waehlenMs: WEIT_UEBER_DEM_BUDGET_MS });
const alleLangsam = (kunden) => Object.fromEntries(kunden.map((kunde) => [kunde, LANGSAM]));

test("Lastlauf grenzen: Abweisungen, Anrufe und langsame place_call der Kunden ueber der Grenze zaehlen nicht in Fehlerquote, verlorene Anrufe und Antwortzeiten", async (t) => {
  const lauf = await laufe(t, { faelle: alleLangsam(ALLE_GRENZ_KUNDEN) });
  assert.equal(lauf.ergebnis.fehlerquoteProzent, 0);
  assert.equal(lauf.ergebnis.verloreneAnrufe, 0);
  const { istMs } = lauf.ergebnis.routen.find(({ name }) => name === "route_place_call");
  assert.ok(istMs < WEIT_UEBER_DEM_BUDGET_MS, `route_place_call misst nur die normalen Kunden, war ${istMs} ms`);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("Lastlauf grenzen: die Schwellen aus last gelten weiter, langsame place_call der normalen Kunden machen den Lauf rot", async (t) => {
  const lauf = await laufe(t, { faelle: alleLangsam(NORMALE_KUNDEN) });
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["route_ueber_budget:route_place_call"] });
});

test("Lastlauf grenzen: stellen angenommene Anrufe eine Rueckfrage, beantwortet der Kunde sie, damit die Anrufe enden, und das Urteil bleibt gruen", async (t) => {
  const lauf = await laufe(t, { faelle: { [ERSTER]: { rueckfrage: true } } });
  const anrufe = lauf.anrufe.filter(({ iteration }) => iteration === ERSTER);
  assert.equal(anrufe.length, GRENZE);
  for (const { id, ende } of anrufe) assert.notEqual(ende, null, `${id} wartet noch auf eine Antwort und haelt seinen Platz besetzt`);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("Lastlauf grenzen: weder Ergebnis noch Protokoll oder Zusammenfassung enthalten Rufnummern oder Zugaenge", async (t) => {
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { abweisung: TEXTE.stundenlimit } } });
  const nummern = [...ALLE_GRENZ_KUNDEN, AUSGEHEND].flatMap((kunde) => platzierungen(lauf, kunde).map(angerufen));
  assert.equal(nummern.length, ALLE_VERSUCHE + 1);
  for (const text of [JSON.stringify(lauf.ergebnis), lauf.ausgabe, lauf.zusammenfassung]) {
    for (const geheim of [...nummern, EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
  }
});

const mitFehlerquote = (fehlerquote) => ({ status: { ...GESUND, fehlerquote } });
const FEHLERQUOTE = /Staging-Lastlauf abgebrochen: \w*fehlerquote/;
const ABBRUECHE = [
  ["der Ersatz 2 Prozent Fehler erfindet", mitFehlerquote(2), FEHLERQUOTE],
  ["der Ersatz auch nur 0,1 Prozent Fehler erfindet", mitFehlerquote(0.1), FEHLERQUOTE],
  ["der Ersatz keine Fehlerquote nennt", mitFehlerquote(undefined), FEHLERQUOTE],
  ["der Ersatz null als Fehlerquote nennt", mitFehlerquote(null), FEHLERQUOTE],
  ["der Ersatz die Fehlerquote als Text nennt", mitFehlerquote("0"), FEHLERQUOTE],
  ["der Ersatz den Weg fuer die Gespraechsdauer nicht nennt", { pfade: [{ ...DAUER_WEG, methode: "GET" }] }, /Staging-Lastlauf abgebrochen: ersatz_veraltet/],
];

for (const [name, antworten, grund] of ABBRUECHE) {
  test(`Lastlauf grenzen: startet k6 nicht, wenn ${name}`, async () => {
    const k6 = [];
    const fuehreAus = async (...argumente) => void k6.push(argumente);
    await assert.rejects(fuehreStagingLastlaufAus({ umgebung: { ...UMGEBUNG, ART: "grenzen" }, abfrage: baueAbfrage(antworten), fuehreAus }), grund);
    assert.deepEqual(k6, []);
  });
}

const mitWerten = (abweichend) => ({ hermes: { grenzen: { ...WIRKSAM, ...abweichend } } });

async function abbruchVorK6(antworten) {
  const k6 = [];
  const fuehreAus = async (...argumente) => void k6.push(argumente);
  const lauf = fuehreStagingLastlaufAus({ umgebung: { ...UMGEBUNG, ART: "grenzen" }, abfrage: baueAbfrage(antworten), fuehreAus });
  const fehler = await lauf.then(
    () => undefined,
    (grund) => grund,
  );
  assert.deepEqual(k6, [], "k6 darf nicht starten");
  assert.match(String(fehler?.message), /^Staging-Lastlauf abgebrochen: /);
  return fehler.message;
}

for (const name of Object.keys(PRODUKTION)) {
  test(`Lastlauf grenzen: weicht ${name} auf Staging vom Wert der Produktion ab, startet k6 nicht und die Meldung nennt Einstellung, Ist und Soll`, async () => {
    const ist = PRODUKTION[name] + 44;
    const meldung = await abbruchVorK6(mitWerten({ [name]: ist }));
    assert.match(meldung, new RegExp(`(?<!\\w)${name}(?!\\w)`));
    assert.match(meldung, new RegExp(`\\bist\\D*${ist}(?!\\d)`, "i"));
    assert.match(meldung, new RegExp(`\\bsoll\\D*${PRODUKTION[name]}(?!\\d)`, "i"));
  });

  test(`Lastlauf grenzen: nennt Staging ${name} nicht, startet k6 nicht`, async () => {
    assert.match(await abbruchVorK6(mitWerten({ [name]: undefined })), new RegExp(`(?<!\\w)${name}(?!\\w)`));
  });
}

for (const [fall, wert] of [
  ["so hoch wie das Stundenlimit", JE_STUNDE],
  ["wie in der Produktion ueber dem Stundenlimit", JE_ZIEL_PRODUKTION],
  ["auf 0", 0],
  ["ohne genannten Wert", undefined],
]) {
  test(`Lastlauf grenzen: steht die Grenze je Ziel auf Staging ${fall}, bliebe sie ungeprueft: k6 startet nicht und die Meldung nennt die Einstellung`, async () => {
    assert.match(await abbruchVorK6(mitWerten({ [ZIEL_GRENZE]: wert })), /(?<!\w)PER_TARGET_CALL_CAP(?!\w)/);
  });
}

test("Lastlauf grenzen: liegt die Grenze je Ziel auf Staging knapp unter dem Stundenlimit, startet k6", async () => {
  const gestartet = new Error("k6 gestartet");
  const fuehreAus = async () => {
    throw gestartet;
  };
  const abfrage = baueAbfrage(mitWerten({ [ZIEL_GRENZE]: JE_STUNDE - 1 }));
  await assert.rejects(fuehreStagingLastlaufAus({ umgebung: { ...UMGEBUNG, ART: "grenzen" }, abfrage, fuehreAus }), gestartet);
});

test("Lastlauf grenzen: nennt die Statusroute gar keine Grenzwerte, startet k6 nicht und die Meldung sagt, dass sie fehlen", async () => {
  assert.match(await abbruchVorK6({ hermes: {} }), /grenz|MAX_CALLS_PER_HOUR/i);
});

const MIT_ATTRAPPE = Object.freeze({ status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } });

function koerperBisZurNaechstenAbfrage(gefragt) {
  const beiErhalt = gefragt.length;
  const lies = (strom) => {
    if (gefragt.length > beiErhalt) return strom.error(new DOMException("This operation was aborted", "AbortError"));
    strom.enqueue(new TextEncoder().encode(JSON.stringify({ grenzen: WIRKSAM })));
    return strom.close();
  };
  return new Response(new ReadableStream({ pull: lies }, { highWaterMark: 0 }), MIT_ATTRAPPE);
}

test("Lastlauf grenzen: laeuft die Frist der Statusroute waehrend der naechsten Abfragen ab, sind die Grenzwerte schon gelesen und der Lauf ist gruen", async (t) => {
  const gefragt = [];
  const lauf = await laufe(t, { antworten: { gefragt, statusroute: () => koerperBisZurNaechstenAbfrage(gefragt) } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

for (const [name, koerper] of [
  ["bricht die Antwort der Statusroute beim Lesen ab", () => new ReadableStream({ pull: (strom) => strom.error(new DOMException("This operation was aborted", "AbortError")) })],
  ["ist die Antwort der Statusroute kein JSON", () => "<html>Bad Gateway</html>"],
]) {
  test(`Lastlauf grenzen: ${name}, startet k6 nicht und die Meldung nennt die Statusroute statt eines fehlenden Grenzwerts`, async () => {
    const meldung = await abbruchVorK6({ statusroute: () => new Response(koerper(), MIT_ATTRAPPE) });
    assert.match(meldung, /status/i);
    for (const einstellung of [...Object.keys(PRODUKTION), ZIEL_GRENZE]) assert.ok(!meldung.includes(einstellung), `die Meldung schiebt es auf ${einstellung}: ${meldung}`);
  });
}

const ZU_WENIG_PLAETZE = [
  ["ElevenLabs auf den Standardwerten 6 Plaetze und 2 Reserve steht", { ELEVENLABS_PLAETZE: 6, ELEVENLABS_PLAETZE_RESERVE: 2 }, /ELEVENLABS_PLAETZE/],
  ["bei ElevenLabs nach Abzug der Reserve ein Platz fehlt", { ELEVENLABS_PLAETZE: WIRKSAM.ELEVENLABS_PLAETZE - 1 }, /ELEVENLABS_PLAETZE/],
  ["bei Telnyx nach Abzug der Reserve ein Platz fehlt", { TELNYX_PLAETZE: WIRKSAM.TELNYX_PLAETZE - 1 }, /TELNYX_PLAETZE/],
  ["Staging die Plaetze von ElevenLabs nicht nennt", { ELEVENLABS_PLAETZE: undefined }, /ELEVENLABS_PLAETZE/],
  ["Staging die Reserve von Telnyx nicht nennt", { TELNYX_PLAETZE_RESERVE: undefined }, /TELNYX_PLAETZE/],
];

for (const [name, abweichend, grund] of ZU_WENIG_PLAETZE) {
  test(`Lastlauf grenzen: startet k6 nicht, wenn ${name}, weil Hermes Anrufe sonst einreiht und die Grenze ungeprueft bliebe`, async () => {
    assert.match(await abbruchVorK6(mitWerten(abweichend)), grund);
  });
}

for (const [name, instanzen] of [
  ["immer dieselbe Instanz antwortet", [INSTANZ_A]],
  ["/healthz keine Instanz nennt", [undefined]],
  ["neben einer Instanz nur Antworten ohne Instanz kommen", [INSTANZ_A, undefined]],
]) {
  test(`Lastlauf grenzen: startet k6 nicht, wenn ${name}`, async () => {
    assert.match(await abbruchVorK6({ instanzen }), /instanz/i);
  });
}

test("Lastlauf grenzen: antwortet die zweite Instanz erst beim fuenften Abruf von /healthz, laeuft der Lauf trotzdem", async (t) => {
  const lauf = await laufe(t, { antworten: { instanzen: [INSTANZ_A, INSTANZ_A, INSTANZ_A, INSTANZ_A, INSTANZ_B] } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

function pruefeAlleWerteGenannt({ zusammenfassung }) {
  for (const [name, wert] of Object.entries(WIRKSAM)) {
    assert.match(zusammenfassung, new RegExp(`(?<!\\w)${name}\\W+${wert}(?!\\d)`), `die Zusammenfassung nennt ${name} mit dem Wert ${wert}`);
  }
}

test("Lastlauf grenzen: die Zusammenfassung nennt alle wirksamen Grenzwerte von Staging, auch die hochgesetzten Bremsen je Adresse", async (t) => {
  pruefeAlleWerteGenannt(await laufe(t));
});

test("Lastlauf grenzen: auch bei einem roten Lauf nennt die Zusammenfassung alle wirksamen Grenzwerte", async (t) => {
  const lauf = await laufe(t, { faelle: { [BETROFFENER]: { grenze: GRENZE + 1 } } });
  assert.equal(lauf.urteil.gruen, false);
  pruefeAlleWerteGenannt(lauf);
});

const instanzenJeZeile = (lauf) => tabelle(lauf).map(({ instanzen }) => instanzen);
const versucheAuf = (kunden, versuchsInstanz) => Object.fromEntries(kunden.map((kunde) => [kunde, { versuchsInstanz }]));

test("Lastlauf grenzen: verteilen sich die Versuche einer Grenze auf beide Instanzen, nennt jede Zeile der Tabelle 2 Instanzen", async (t) => {
  const lauf = await laufe(t);
  assert.deepEqual(instanzenJeZeile(lauf), GRENZ_KUNDEN.map(() => 2));
  assert.equal(lauf.urteil.gruen, true);
});

for (const [name, instanz, anzahl] of [
  ["landen alle Versuche der Grenze auf einer Instanz", INSTANZ_A, 1],
  ["nennt keine Antwort auf die Versuche ihre Instanz", null, 0],
]) {
  test(`Lastlauf grenzen: ${name}, ist der Lauf rot, auch wenn die uebrigen Anfragen beide Instanzen erreichen`, async (t) => {
    const lauf = await laufe(t, { faelle: versucheAuf(GRENZ_KUNDEN, instanz) });
    const gruende = gruendeDerGrenze(lauf);
    assert.ok(gruende.some((grund) => /instanz/i.test(grund)), `ein Grund nennt die Instanzen, waren: ${gruende.join(", ")}`);
    assert.deepEqual(instanzenJeZeile(lauf), GRENZ_KUNDEN.map(() => anzahl));
  });
}

test("Lastlauf grenzen: gezaehlt wird je Grenze, nicht je Kunde: jeder Kunde auf nur einer Instanz ist gruen, solange die Grenze beide erreicht", async (t) => {
  const lauf = await laufe(t, { faelle: { ...versucheAuf(GRENZ_KUNDEN, INSTANZ_A), ...versucheAuf([BETROFFENER], INSTANZ_B) } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  assert.deepEqual(instanzenJeZeile(lauf), GRENZ_KUNDEN.map(() => 2));
});

test("Lastlauf last: laeuft wie bisher mit einer Instanz und ohne Grenzwerte in der Statusroute und fragt /healthz nur einmal", async (t) => {
  const gefragt = [];
  const lauf = await laufe(t, { art: "last", antworten: { hermes: {}, instanzen: [INSTANZ_A], gefragt } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  assert.equal(gefragt.filter((pfad) => pfad === "/healthz").length, 1);
});

const stoesseVon = (lauf, kunde) => Object.values(Object.groupBy(platzierungen(lauf, kunde).filter(({ stapel }) => stapel !== undefined), ({ stapel }) => stapel));
const vorabVon = (lauf, kunde) => platzierungen(lauf, kunde).filter(({ stapel }) => stapel === undefined);
const anrufeVon = (lauf, kunde) => lauf.anrufe.filter(({ iteration }) => iteration === kunde);

for (const grenze of NACHEINANDER) {
  const { name, muster, kunden, wert, vorab, stoesse } = grenze;
  const [erster, betroffener] = kunden;
  const wieVorgesehen = { versuche: versucheVon(grenze), zugelassen: wert, angelegt: wert };

  test(`Lastlauf grenzen, ${name}: laesst Hermes je Kunde genau ${wert} Anrufe zu, ist der Lauf gruen und die Zusammenfassung nennt Versuche, zugelassen, abgewiesen, Dubletten und angelegt`, async (t) => {
    const lauf = await laufe(t);
    assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
    const zeilen = tabelle(lauf, muster);
    assert.equal(new Set(zeilen.map(({ kunde }) => kunde)).size, kunden.length, "jeder der 3 Kunden hat eine eigene Zeile");
    assert.equal(ganzeTabelle(lauf).length, ALLE_GRENZ_KUNDEN.length, "die Tabelle zeigt alle Kunden aller Grenzen");
    for (const zeile of zeilen) {
      assert.deepEqual(zahlen(zeile), wieVorgesehen, `Kunde ${zeile.kunde}`);
      assert.match(zeile.grenze, new RegExp(`(?<!\\d)${wert}(?!\\d)`), "die Zeile nennt den Wert der Grenze");
      assert.match(zeile.abgewiesen, grenze.abgewiesen, "die Zeile nennt die Abweisungen mit ihrem Grund");
      assert.equal(zeile.dubletten, grenze.dubletten, "Dubletten stehen in einer eigenen Spalte");
      assert.equal(zeile.instanzen, ZWEI_INSTANZEN.length);
    }
  });

  test(`Lastlauf grenzen, ${name}: jeder Kunde beendet ${vorab} kurze Anrufe nacheinander und schickt danach ${VERSUCHE} zugleich (${stoesse} Mal), jedes Mal erst nach dem Ende des letzten Anrufs`, async (t) => {
    const lauf = await laufe(t);
    for (const kunde of kunden) {
      assert.equal(vorabVon(lauf, kunde).length, vorab);
      assert.deepEqual(stoesseVon(lauf, kunde).map((anfragen) => anfragen.length), Array(stoesse).fill(VERSUCHE), "k6 sendet jeden Stoss wirklich zugleich");
      const anrufe = anrufeVon(lauf, kunde);
      assert.equal(anrufe.length, wert);
      for (const { beginn, ende } of anrufe.slice(0, vorab)) assert.equal(ende - beginn, KURZES_GESPRAECH_MS, "auch bei gleicher Nummer wird die kurze Dauer vor jedem Anruf neu gemeldet");
      for (const [stelle, { ausgeloest }] of anrufe.slice(1).entries()) assert.ok(ausgeloest >= anrufe[stelle].ende, `Anruf ${stelle + 2} von ${kunde} startet erst nach dem Ende des vorigen`);
    }
  });

  test(`Lastlauf grenzen, ${name}: stellen die Anrufe eine Rueckfrage, beantwortet der Kunde sie, jeder Anruf endet und das Urteil bleibt gruen`, async (t) => {
    const lauf = await laufe(t, { faelle: { [erster]: { rueckfrage: true } } });
    const anrufe = anrufeVon(lauf, erster);
    assert.equal(anrufe.length, wert);
    for (const { id, ende } of anrufe) assert.notEqual(ende, null, `${id} wartet noch auf eine Antwort und haelt seinen Platz besetzt`);
    assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  });

  for (const zugelassen of [wert + 1, wert - 1]) {
    test(`Lastlauf grenzen, ${name}: laesst Hermes bei einem Kunden ${zugelassen} statt ${wert} Anrufe zu, ist der Lauf rot und nennt Kunde und Grenze`, async (t) => {
      const lauf = await laufe(t, { faelle: { [betroffener]: { stundenGrenze: zugelassen, zielGrenze: zugelassen } } });
      const gruende = gruendeDerGrenze(lauf, muster);
      const auffaellig = tabelle(lauf, muster).filter((zeile) => zeile.zugelassen !== wert);
      assert.deepEqual(auffaellig.map(zahlen), [{ versuche: wieVorgesehen.versuche, zugelassen, angelegt: zugelassen }]);
      pruefeKundeGenannt(gruende, auffaellig[0].kunde);
    });
  }

  const letzter = versucheVon(grenze) - 1;
  for (const [antwortName, antwort] of [
    ["mit ausgelastet abgewiesen wird", { text: TEXTE.ausgelastet }],
    ["mit gleichzeitig_limit abgewiesen wird", { text: TEXTE.gleichzeitig_limit }],
    ["mit dem Grund der anderen Grenze abgewiesen wird", { text: grenze === ZIEL ? TEXTE.stundenlimit : TEXTE.ziel_limit }],
    ["mit 502 beantwortet wird", { stoerung: "gateway" }],
    ["als Dublette eines unbekannten Anrufs beantwortet wird", { dublette: "call_unbekannt" }],
  ]) {
    test(`Lastlauf grenzen, ${name}: der Lauf ist rot, wenn der letzte Versuch ${antwortName}, obwohl genau ${wert} zugelassen sind`, async (t) => {
      const lauf = await laufe(t, { faelle: { [betroffener]: { versuche: { [letzter]: antwort } } } });
      pruefeKundeGenannt(gruendeDerGrenze(lauf, muster), betroffener);
    });
  }

  test(`Lastlauf grenzen, ${name}: der Lauf ist rot und nennt den Kunden, wenn schon ein Anruf vor dem Stoss abgewiesen wird und der Stoss sonst wie vorgesehen endet`, async (t) => {
    const abgewiesen = { text: grenze === ZIEL ? TEXTE.ziel_limit : TEXTE.stundenlimit };
    const nachDemNeuenAnruf = Array.from({ length: versucheVon(grenze) - vorab - 1 }, (_, stelle) => [vorab + 1 + stelle, abgewiesen]);
    const versuche = { [vorab - 1]: abgewiesen, ...Object.fromEntries(nachDemNeuenAnruf) };
    const lauf = await laufe(t, { faelle: { [betroffener]: { versuche } } });
    pruefeKundeGenannt(gruendeDerGrenze(lauf, muster), betroffener);
  });

  for (const [fallName, fall] of [
    ["kann sich ein Kunde nicht anmelden", { loginStatus: HTTP_KAPUTT }],
    ["antwortet list_calls bei einem Kunden nie", { listeStoerung: "gateway" }],
    ["zeigt list_calls bei einem Kunden einen Anruf mehr als zugelassen", { zusaetzlichInListe: [{ ...WEITERER_ANRUF, direction: "outbound" }] }],
    ["zeigt list_calls bei einem Kunden einen Anruf weniger als zugelassen", { inListeHoechstens: wert - 1 }],
    ["enden die Anrufe eines Kunden nie", { haengt: true }],
  ]) {
    test(`Lastlauf grenzen, ${name}: ${fallName}, ist der Lauf rot und nennt den Kunden`, async (t) => {
      const lauf = await laufe(t, { faelle: { [betroffener]: fall } });
      pruefeKundeGenannt(gruendeDerGrenze(lauf, muster), betroffener);
    });
  }

  test(`Lastlauf grenzen, ${name}: landen alle gleichzeitigen Versuche auf einer Instanz, ist der Lauf rot, auch wenn die Anrufe davor die andere erreichen`, async (t) => {
    const lauf = await laufe(t, { faelle: Object.fromEntries(kunden.map((kunde) => [kunde, { versuchsInstanz: INSTANZ_B, stapelInstanz: INSTANZ_A }])) });
    const gruende = gruendeDerGrenze(lauf, muster);
    assert.ok(gruende.some((grund) => /instanz/i.test(grund)), `ein Grund nennt die Instanzen, waren: ${gruende.join(", ")}`);
    assert.deepEqual(tabelle(lauf, muster).map(({ instanzen }) => instanzen), kunden.map(() => 1));
  });
}

const [ZIEL_KUNDE] = ZIEL.kunden;
const [STUNDEN_KUNDE] = STUNDE.kunden;
const ERSTE_RUNDE = Array.from({ length: VERSUCHE }, (_, stelle) => ZIEL.vorab + stelle);
const ZWEITE_RUNDE = ERSTE_RUNDE.map((stelle) => stelle + VERSUCHE);
const jeVersuch = (stellen, antwort) => Object.fromEntries(stellen.map((stelle) => [stelle, antwort]));
const ERSTER_ANRUF = `call_ausfall_${ZIEL_KUNDE}`;
const NEUER_ANRUF = `${ERSTER_ANRUF}_${ZIEL.vorab}`;

test("Lastlauf grenzen, Anrufe je Ziel: alle Versuche eines Kunden gehen an eine Nummer", async (t) => {
  const lauf = await laufe(t);
  for (const kunde of ZIEL.kunden) assert.equal(new Set(platzierungen(lauf, kunde).map(angerufen)).size, 1);
});

test("Lastlauf grenzen, Anrufe je Stunde: alle Versuche eines Kunden gehen an verschiedene Nummern", async (t) => {
  const lauf = await laufe(t);
  for (const kunde of STUNDE.kunden) assert.equal(new Set(platzierungen(lauf, kunde).map(angerufen)).size, versucheVon(STUNDE));
});

test("Lastlauf grenzen, Anrufe je Ziel: in der ersten Runde sind Dubletten und ziel_limit nebeneinander richtig", async (t) => {
  const lauf = await laufe(t, { faelle: { [ZIEL_KUNDE]: { versuche: jeVersuch(ERSTE_RUNDE.slice(-2), { text: TEXTE.ziel_limit }) } } });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  const zeile = tabelle(lauf, ZIEL.muster).find(({ kunde }) => kunde === ZIEL_KUNDE);
  assert.equal(zeile.dubletten, ZIEL.dubletten - 2);
  assert.match(zeile.abgewiesen, new RegExp(`ziel_limit\\D*${VERSUCHE + 2}(?!\\d)`));
});

test("Lastlauf grenzen, Anrufe je Ziel: nimmt Hermes erst den letzten der 10 Versuche an, sind die Dubletten davor trotzdem richtig", async (t) => {
  const lauf = await laufe(t, { faelle: { [ZIEL_KUNDE]: { letzterZuerst: true } } });
  assert.equal(tabelle(lauf, ZIEL.muster).find(({ kunde }) => kunde === ZIEL_KUNDE)?.dubletten, ZIEL.dubletten);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

for (const [name, versuche] of [
  ["eine Dublette der ersten Runde auf einen schon beendeten Anruf zeigt", { [ERSTE_RUNDE.at(-1)]: { dublette: ERSTER_ANRUF } }],
  ["ein Versuch der zweiten Runde als Dublette des beendeten Anrufs statt mit ziel_limit beantwortet wird", { [ZWEITE_RUNDE.at(-1)]: { dublette: NEUER_ANRUF } }],
  ["der dritte Anruf erst in der zweiten statt in der ersten Runde entsteht", jeVersuch(ERSTE_RUNDE, { text: TEXTE.ziel_limit })],
  ["ein Anruf vor dem Stoss nur eine Dublette war", { 1: { dublette: ERSTER_ANRUF } }],
]) {
  test(`Lastlauf grenzen, Anrufe je Ziel: der Lauf ist rot und nennt den Kunden, wenn ${name}, obwohl insgesamt ${JE_ZIEL} Anrufe entstehen`, async (t) => {
    const lauf = await laufe(t, { faelle: { [ZIEL_KUNDE]: { versuche } } });
    assert.equal(tabelle(lauf, ZIEL.muster).find(({ kunde }) => kunde === ZIEL_KUNDE).zugelassen, JE_ZIEL);
    pruefeKundeGenannt(gruendeDerGrenze(lauf, ZIEL.muster), ZIEL_KUNDE);
  });
}

test("Lastlauf grenzen, Anrufe je Stunde: gibt Hermes den Platz eines beendeten Anrufs erst nach 9 s frei, wartet der Kunde vor dem Stoss lange genug und der Lauf bleibt gruen", async (t) => {
  const lauf = await laufe(t, { faelle: Object.fromEntries(STUNDE.kunden.map((kunde) => [kunde, { platzFreiNachMs: PLATZ_SPAET_FREI_MS }])) });
  assert.deepEqual(STUNDE.kunden.map((kunde) => anrufeVon(lauf, kunde).length), STUNDE.kunden.map(() => JE_STUNDE));
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("Lastlauf grenzen, Anrufe je Stunde: weist Hermes schon einen Anruf vor dem Stoss ab und laesst dafuer im Stoss zwei zu, ist der Lauf rot, obwohl die Summe stimmt", async (t) => {
  const abgewiesen = { text: TEXTE.stundenlimit };
  const imStossNachZweiAnrufen = Array.from({ length: VERSUCHE - 2 }, (_, stelle) => STUNDE.vorab + 2 + stelle);
  const versuche = { [STUNDE.vorab - 1]: abgewiesen, ...jeVersuch(imStossNachZweiAnrufen, abgewiesen) };
  const lauf = await laufe(t, { faelle: { [STUNDEN_KUNDE]: { versuche } } });
  assert.equal(tabelle(lauf, STUNDE.muster).find(({ kunde }) => kunde === STUNDEN_KUNDE).zugelassen, JE_STUNDE);
  pruefeKundeGenannt(gruendeDerGrenze(lauf, STUNDE.muster), STUNDEN_KUNDE);
  assert.doesNotMatch(lauf.zusammenfassung, /normal.*stundenlimit/i, "die Abweisung gehoert zum Kunden ueber der Grenze, nicht zu den normalen Kunden");
});
