import assert from "node:assert/strict";
import { test } from "node:test";

import { bewerteGrenzen } from "../../scripts/last/grenzen.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { gestellterBestand } from "./bestand-welt.js";
import {
  abbruchVorK6,
  baueAbfrage,
  dreiKunden,
  EIGENE_NUMMER,
  HTTP_OK,
  INSTANZ_A,
  INSTANZ_B,
  JE_STUNDE,
  JE_ZIEL,
  laufe,
  MCP_TOKEN,
  mitWerten,
  NORMALE_KUNDEN,
  PRODUKTION,
  TEXTE,
  UMGEBUNG,
  werkzeug,
  WIRKSAM,
  zellen,
  ZIEL_GRENZE,
  ZWEI_INSTANZEN,
} from "./grenzen-welt.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";

const GRUEN = Object.freeze({ gruen: true, gruende: [] });
const BESTANDENER_LAUF = Object.freeze({
  fehlerquoteProzent: 0,
  verloreneAnrufe: 0,
  wartezeitSekunden: 0,
  routen: [{ name: "route_place_call", istMs: 1, budgetMs: 1000 }],
  ressourcen: { server: { versaeumteFristen: { wert: 0 } } },
});
const RUHIGE_RUNDE = Object.freeze({ hoechst: 5 });
const RESTMINUTEN_EINGEHALTEN = dreiKunden("grenze_minuten").flatMap((kunde) => [
  { kunde, rest: 360 },
  ...["m1", "m2", "m3", "m4"].map((anruf) => ({ kunde, anruf, beginn: 0, ende: 107_500 })),
]);

const zugelassen = (anruf) => ({ ausgang: "zugelassen", anruf });
const dublette = (anruf) => ({ ausgang: "dublette", anruf });
const abgewiesen = (grund) => ({ ausgang: "abgewiesen", grund });
const OFFEN = Object.freeze({ ausgang: "offen" });
const mal = (anzahl, beleg) => Array(anzahl).fill(beleg);
const anrufe = (anzahl) => Array.from({ length: anzahl }, (_, nummer) => zugelassen(`vorher-${nummer}`));

const GLEICHZEITIG_STOSS = [zugelassen("neu-0"), zugelassen("neu-1"), ...mal(8, abgewiesen("gleichzeitig_limit"))];
const STUNDE_STOSS = [zugelassen("neu"), ...mal(9, abgewiesen("stundenlimit"))];
const ZIEL_STOSS = [zugelassen("neu"), ...mal(9, dublette("neu"))];
const ZIEL_ZWEITER_STOSS = mal(10, abgewiesen("ziel_limit"));
const WIE_VORGESEHEN = Object.freeze({
  ...Object.fromEntries(dreiKunden("grenze_gleichzeitig").map((kunde) => [kunde, { vorher: [], stoesse: [GLEICHZEITIG_STOSS], angelegt: 2 }])),
  ...Object.fromEntries(dreiKunden("grenze_stunde").map((kunde) => [kunde, { vorher: anrufe(19), stoesse: [STUNDE_STOSS], angelegt: 20 }])),
  ...Object.fromEntries(dreiKunden("grenze_ziel").map((kunde) => [kunde, { vorher: anrufe(2), stoesse: [ZIEL_STOSS, ZIEL_ZWEITER_STOSS], angelegt: 3 }])),
});
const ABWECHSELND = [ZWEI_INSTANZEN, ZWEI_INSTANZEN];

function belegeVon(kunde, { vorher, stoesse, angelegt, instanzVorher, instanzen = ABWECHSELND }) {
  const imStoss = (stoss, nummer) => stoss.map((beleg, stelle) => ({ ...beleg, kunde, runde: nummer + 1, instanz: instanzen[nummer][stelle % instanzen[nummer].length] }));
  return [...vorher.map((beleg) => ({ ...beleg, kunde, runde: 0, instanz: instanzVorher })), ...stoesse.flatMap(imStoss), { kunde, angelegt }];
}

function bewerte(abweichend = {}, normale = []) {
  const kunden = Object.entries(WIE_VORGESEHEN).flatMap(([kunde, vorgesehen]) => belegeVon(kunde, { ...vorgesehen, ...abweichend[kunde] }));
  const grenzBelege = [...kunden, ...RESTMINUTEN_EINGEHALTEN, ...normale];
  return bewerteGrenzen({ ...BESTANDENER_LAUF, grenzBelege }, WIRKSAM, RUHIGE_RUNDE);
}

const KEIN_ERGEBNIS = Object.freeze({ vorher: [], stoesse: [], angelegt: undefined });

for (const [fall, kunde, abweichung, grund] of [
  ["3 statt 2 gleichzeitige Anrufe angenommen", "grenze_gleichzeitig-1", { stoesse: [[...anrufe(3), ...mal(7, abgewiesen("gleichzeitig_limit"))]], angelegt: 3 }, "gleichzeitig_limit"],
  ["1 statt 2 gleichzeitige Anrufe angenommen", "grenze_gleichzeitig-1", { stoesse: [[...anrufe(1), ...mal(9, abgewiesen("gleichzeitig_limit"))]], angelegt: 1 }, "gleichzeitig_limit"],
  ["ein gleichzeitiger Anruf mit stundenlimit abgewiesen", "grenze_gleichzeitig-1", { stoesse: [GLEICHZEITIG_STOSS.with(9, abgewiesen("stundenlimit"))] }, "gleichzeitig_limit"],
  ["ein gleichzeitiger Anruf mit unbekanntem Grund abgewiesen", "grenze_gleichzeitig-1", { stoesse: [GLEICHZEITIG_STOSS.with(9, abgewiesen("unbekannt"))] }, "gleichzeitig_limit"],
  ["ein gleichzeitiger Anruf ohne klare Antwort", "grenze_gleichzeitig-1", { stoesse: [GLEICHZEITIG_STOSS.with(9, OFFEN)] }, "gleichzeitig_limit"],
  ["nur 9 der 10 gleichzeitigen Anrufe belegt", "grenze_gleichzeitig-1", { stoesse: [GLEICHZEITIG_STOSS.slice(0, 9)] }, "gleichzeitig_limit"],
  ["kein Ergebnis eines Kunden mit gleichzeitigen Anrufen", "grenze_gleichzeitig-1", KEIN_ERGEBNIS, "gleichzeitig_limit"],
  ["keine Anrufliste eines Kunden mit gleichzeitigen Anrufen", "grenze_gleichzeitig-1", { angelegt: undefined }, "gleichzeitig_limit"],
  ["2 gleichzeitige Anrufe angenommen, aber 3 angelegt", "grenze_gleichzeitig-1", { angelegt: 3 }, "gleichzeitig_limit"],
  ["2 gleichzeitige Anrufe angenommen, aber 1 angelegt", "grenze_gleichzeitig-1", { angelegt: 1 }, "gleichzeitig_limit"],

  ["21 statt 20 Anrufe in der Stunde angenommen", "grenze_stunde-1", { stoesse: [[zugelassen("neu"), zugelassen("zu-viel"), ...mal(8, abgewiesen("stundenlimit"))]], angelegt: 21 }, "stundenlimit"],
  ["19 statt 20 Anrufe in der Stunde angenommen", "grenze_stunde-1", { stoesse: [mal(10, abgewiesen("stundenlimit"))], angelegt: 19 }, "stundenlimit"],
  ["ein Anruf ueber dem Stundenlimit mit ziel_limit abgewiesen", "grenze_stunde-1", { stoesse: [STUNDE_STOSS.with(9, abgewiesen("ziel_limit"))] }, "stundenlimit"],
  ["ein Anruf ueber dem Stundenlimit ohne klare Antwort", "grenze_stunde-1", { stoesse: [STUNDE_STOSS.with(9, OFFEN)] }, "stundenlimit"],
  ["ein Anruf ueber dem Stundenlimit als Dublette beantwortet, obwohl jede Nummer eine andere ist", "grenze_stunde-1", { stoesse: [STUNDE_STOSS.with(9, dublette("neu"))] }, "stundenlimit"],
  ["ein Anruf vor dem Stoss abgewiesen, der Stoss wie vorgesehen", "grenze_stunde-1", { vorher: anrufe(19).with(18, abgewiesen("stundenlimit")), angelegt: 19 }, "stundenlimit"],
  ["ein Anruf vor dem Stoss abgewiesen, dafuer im Stoss zwei angenommen, zusammen 20", "grenze_stunde-1", { vorher: anrufe(19).with(18, abgewiesen("stundenlimit")), stoesse: [[zugelassen("neu"), zugelassen("ersatz"), ...mal(8, abgewiesen("stundenlimit"))]] }, "stundenlimit"],
  ["kein Ergebnis eines Kunden am Stundenlimit", "grenze_stunde-1", KEIN_ERGEBNIS, "stundenlimit"],
  ["20 Anrufe in der Stunde angenommen, aber 21 angelegt", "grenze_stunde-1", { angelegt: 21 }, "stundenlimit"],
  ["20 Anrufe in der Stunde angenommen, aber 19 angelegt", "grenze_stunde-1", { angelegt: 19 }, "stundenlimit"],

  ["4 statt 3 Anrufe an ein Ziel angenommen", "grenze_ziel-1", { stoesse: [ZIEL_STOSS, [zugelassen("zu-viel"), ...mal(9, abgewiesen("ziel_limit"))]], angelegt: 4 }, "ziel_limit"],
  ["2 statt 3 Anrufe an ein Ziel angenommen", "grenze_ziel-1", { stoesse: [ZIEL_ZWEITER_STOSS, ZIEL_ZWEITER_STOSS], angelegt: 2 }, "ziel_limit"],
  ["ein Anruf ueber dem Ziellimit mit stundenlimit abgewiesen", "grenze_ziel-1", { stoesse: [ZIEL_STOSS, ZIEL_ZWEITER_STOSS.with(9, abgewiesen("stundenlimit"))] }, "ziel_limit"],
  ["ein Anruf ueber dem Ziellimit ohne klare Antwort", "grenze_ziel-1", { stoesse: [ZIEL_STOSS, ZIEL_ZWEITER_STOSS.with(9, OFFEN)] }, "ziel_limit"],
  ["ein Anruf als Dublette eines unbekannten Anrufs beantwortet", "grenze_ziel-1", { stoesse: [ZIEL_STOSS.with(9, dublette("unbekannt")), ZIEL_ZWEITER_STOSS] }, "ziel_limit"],
  ["eine Dublette der ersten Runde zeigt auf einen schon beendeten Anruf", "grenze_ziel-1", { stoesse: [ZIEL_STOSS.with(9, dublette("vorher-0")), ZIEL_ZWEITER_STOSS] }, "ziel_limit"],
  ["ein Versuch der zweiten Runde ist Dublette des beendeten Anrufs statt ziel_limit", "grenze_ziel-1", { stoesse: [ZIEL_STOSS, ZIEL_ZWEITER_STOSS.with(9, dublette("neu"))] }, "ziel_limit"],
  ["der dritte Anruf entsteht erst in der zweiten Runde", "grenze_ziel-1", { stoesse: [ZIEL_ZWEITER_STOSS, ZIEL_STOSS] }, "ziel_limit"],
  ["ein Anruf vor dem Stoss war nur eine Dublette, zusammen 3 Anrufe", "grenze_ziel-1", { vorher: [zugelassen("vorher-0"), dublette("vorher-0")], stoesse: [ZIEL_STOSS, [zugelassen("dritter"), ...mal(9, dublette("dritter"))]] }, "ziel_limit"],
  ["ein Anruf vor dem Stoss abgewiesen, der Stoss wie vorgesehen", "grenze_ziel-1", { vorher: anrufe(2).with(1, abgewiesen("ziel_limit")), angelegt: 2 }, "ziel_limit"],
  ["kein Ergebnis eines Kunden am Ziellimit", "grenze_ziel-1", KEIN_ERGEBNIS, "ziel_limit"],
  ["3 Anrufe an ein Ziel angenommen, aber 4 angelegt", "grenze_ziel-1", { angelegt: 4 }, "ziel_limit"],
  ["3 Anrufe an ein Ziel angenommen, aber 2 angelegt", "grenze_ziel-1", { angelegt: 2 }, "ziel_limit"],
]) {
  test(`Lastlauf grenzen, Urteil rot: ${fall}, der Grund nennt Grenze und Kunde`, () => {
    assert.deepEqual(bewerte({ [kunde]: abweichung }).urteil, { gruen: false, gruende: [`${grund}:${kunde}`] });
  });
}

const alleKunden = (szenario, abweichung) => Object.fromEntries(dreiKunden(szenario).map((kunde) => [kunde, abweichung]));
const NUR_A = [[INSTANZ_A], [INSTANZ_A]];
const NUR_B = [[INSTANZ_B], [INSTANZ_B]];
const OHNE_INSTANZ = [[undefined], [undefined]];

for (const [fall, abweichend, grund] of [
  ["alle gleichzeitigen Anrufe auf einer Instanz", alleKunden("grenze_gleichzeitig", { instanzen: NUR_A }), "gleichzeitig_limit"],
  ["keine Antwort auf die gleichzeitigen Anrufe nennt eine Instanz", alleKunden("grenze_gleichzeitig", { instanzen: OHNE_INSTANZ }), "gleichzeitig_limit"],
  ["der Stoss am Stundenlimit auf einer Instanz, nur die Anrufe davor auf der anderen", alleKunden("grenze_stunde", { instanzVorher: INSTANZ_B, instanzen: NUR_A }), "stundenlimit"],
  ["die Stoesse am Ziellimit auf einer Instanz, nur die Anrufe davor auf der anderen", alleKunden("grenze_ziel", { instanzVorher: INSTANZ_B, instanzen: NUR_A }), "ziel_limit"],
  ["der erste Stoss am Ziellimit auf einer Instanz, erst der zweite auf der anderen", alleKunden("grenze_ziel", { instanzen: [[INSTANZ_A], [INSTANZ_B]] }), "ziel_limit"],
]) {
  test(`Lastlauf grenzen, Urteil rot: ${fall}, denn die Grenze ist nur auf einer Instanz geprueft`, () => {
    assert.deepEqual(bewerte(abweichend).urteil, { gruen: false, gruende: [`${grund}:nur_eine_instanz`] });
  });
}

for (const [fall, abweichend] of [
  ["alles wie vorgesehen", {}],
  ["in der ersten Runde stehen Dubletten und ziel_limit nebeneinander", { "grenze_ziel-0": { stoesse: [ZIEL_STOSS.with(8, abgewiesen("ziel_limit")).with(9, abgewiesen("ziel_limit")), ZIEL_ZWEITER_STOSS] } }],
  ["Hermes nimmt erst den letzten der 10 Versuche an, die Dubletten davor zeigen auf ihn", { "grenze_ziel-0": { stoesse: [ZIEL_STOSS.toReversed(), ZIEL_ZWEITER_STOSS] } }],
  ["jeder Kunde erreicht nur eine Instanz, alle zusammen beide", { ...alleKunden("grenze_gleichzeitig", { instanzen: NUR_A }), "grenze_gleichzeitig-1": { instanzen: NUR_B } }],
]) {
  test(`Lastlauf grenzen, Urteil gruen: ${fall}`, () => {
    assert.deepEqual(bewerte(abweichend).urteil, GRUEN);
  });
}

for (const [grund, anzahl] of [
  ["stundenlimit", 1],
  ["stundenlimit", 2],
  ["ziel_limit", 1],
  ["gleichzeitig_limit", 1],
  ["minutes", 1],
]) {
  test(`Lastlauf grenzen, Urteil rot: normale Kunden werden ${anzahl} Mal mit ${grund} abgewiesen, der Bericht nennt Grund und Anzahl`, () => {
    const { urteil, grenzBericht } = bewerte({}, mal(anzahl, { gruppe: "normal", ...abgewiesen(grund) }));
    assert.deepEqual(urteil, { gruen: false, gruende: [`normaler_kunde_abgewiesen:${grund}`] });
    assert.match(grenzBericht, new RegExp(`^Normale Kunden.*: ${grund} ${anzahl}$`, "m"));
  });
}

const HTTP_KAPUTT = 500;
const VIELE_KUNDEN = Array.from({ length: 120 }, (_, nummer) => nummer);
const AUSGEHEND = 1;
const VERSUCHE = 10;
const GRENZ_GESPRAECH_MS = 60_000;
const KURZES_GESPRAECH_MS = 10_000;
const UEBLICHES_GESPRAECH_MS = 50_000;
const WEIT_UEBER_DEM_BUDGET_MS = 30_000;
const PLATZ_SPAET_FREI_MS = 9000;
const ZEILEN_BIS_ZUM_INHALT = 2;
const GLEICHZEITIG = Object.freeze({ kunden: dreiKunden("grenze_gleichzeitig"), wert: 2, vorab: 0, stoesse: 1 });
const STUNDE = Object.freeze({ kunden: dreiKunden("grenze_stunde"), wert: JE_STUNDE, vorab: JE_STUNDE - 1, stoesse: 1 });
const ZIEL = Object.freeze({ kunden: dreiKunden("grenze_ziel"), wert: JE_ZIEL, vorab: JE_ZIEL - 1, stoesse: 2 });
const ALLE_GRENZEN = [GLEICHZEITIG, STUNDE, ZIEL];
const ALLE_GRENZ_KUNDEN = ALLE_GRENZEN.flatMap(({ kunden }) => kunden);
const MINUTEN_KUNDEN = dreiKunden("grenze_minuten");
const ALLE_VERSUCHE = 3 * (10 + 29 + 22);
const EINGEHENDER_ANRUF = Object.freeze({ id: "call_zusaetzlich", status: "completed", startedAt: "2027-01-15T08:00:00.000Z", direction: "inbound" });

function tabelle({ zusammenfassung }) {
  const zeilen = zusammenfassung.split("\n").map((zeile) => zeile.trim());
  const kopf = zeilen.findIndex((zeile) => zeile.startsWith("| Kunde | Grenze |"));
  assert.ok(kopf >= 0, `die Zusammenfassung hat eine Tabelle je Kunde und Grenze, war:\n${zusammenfassung}`);
  const spalten = zellen(zeilen[kopf]);
  const danach = [...zeilen.slice(kopf + ZEILEN_BIS_ZUM_INHALT), ""];
  const inhalt = danach.slice(0, danach.findIndex((zeile) => !zeile.startsWith("|")));
  return Object.fromEntries(inhalt.map((zeile) => [zellen(zeile)[0], Object.fromEntries(zellen(zeile).map((wert, stelle) => [spalten[stelle], wert]))]));
}

const platzierungen = (lauf, kunde) => lauf.anfragen.filter((anfrage) => anfrage.iteration === kunde && werkzeug(anfrage)?.name === "place_call");
const angerufen = (anfrage) => werkzeug(anfrage).arguments.to;
const nummernVon = (lauf, kunde) => platzierungen(lauf, kunde).map(angerufen);
const anrufeVon = (lauf, kunde) => lauf.anrufe.filter(({ iteration }) => iteration === kunde);
const stoesseVon = (lauf, kunde) => Object.values(Object.groupBy(platzierungen(lauf, kunde).filter(({ stapel }) => stapel !== undefined), ({ stapel }) => stapel));
const vorabVon = (lauf, kunde) => platzierungen(lauf, kunde).filter(({ stapel }) => stapel === undefined);
const jeKunde = (kunden, fall) => Object.fromEntries(kunden.map((kunde) => [kunde, fall]));

function pruefeAlleWerteGenannt({ zusammenfassung }) {
  for (const [name, wert] of Object.entries(WIRKSAM)) {
    assert.match(zusammenfassung, new RegExp(`(?<!\\w)${name}\\W+${wert}(?!\\d)`), `die Zusammenfassung nennt ${name} mit dem Wert ${wert}`);
  }
}

test("Lastlauf grenzen: haelt Hermes jede Grenze ein", async (t) => {
  const lauf = await laufe(t, { kunden: VIELE_KUNDEN, faelle: { "grenze_gleichzeitig-1": { zusaetzlichInListe: [EINGEHENDER_ANRUF] } } });

  await t.test("ist der Lauf gruen, auch wenn die Anrufliste eines Kunden einen eingehenden Anruf nennt", () => {
    assert.deepEqual(lauf.urteil, GRUEN);
    assert.equal(lauf.code, 0);
  });

  await t.test("nennt die Zusammenfassung je Kunde Grenze, Versuche, Annahmen, Abweisungen, Dubletten, angelegte Anrufe und beide Instanzen", () => {
    const gleichzeitig = { Grenze: "gleichzeitig", Grenzwert: "2", Versuche: "10", zugelassen: "2", abgewiesen: "gleichzeitig_limit 8", Dubletten: "0", "ohne klare Antwort": "0", angelegt: "2", Instanzen: "2" };
    const stunde = { Grenze: "stunde", Grenzwert: "20", Versuche: "29", zugelassen: "20", abgewiesen: "stundenlimit 9", Dubletten: "0", "ohne klare Antwort": "0", angelegt: "20", Instanzen: "2" };
    const ziel = { Grenze: "ziel", Grenzwert: "3", Versuche: "22", zugelassen: "3", abgewiesen: "ziel_limit 10", Dubletten: "9", "ohne klare Antwort": "0", angelegt: "3", Instanzen: "2" };
    assert.deepEqual(tabelle(lauf), {
      "grenze_gleichzeitig-0": { Kunde: "grenze_gleichzeitig-0", ...gleichzeitig },
      "grenze_gleichzeitig-1": { Kunde: "grenze_gleichzeitig-1", ...gleichzeitig },
      "grenze_gleichzeitig-2": { Kunde: "grenze_gleichzeitig-2", ...gleichzeitig },
      "grenze_stunde-0": { Kunde: "grenze_stunde-0", ...stunde },
      "grenze_stunde-1": { Kunde: "grenze_stunde-1", ...stunde },
      "grenze_stunde-2": { Kunde: "grenze_stunde-2", ...stunde },
      "grenze_ziel-0": { Kunde: "grenze_ziel-0", ...ziel },
      "grenze_ziel-1": { Kunde: "grenze_ziel-1", ...ziel },
      "grenze_ziel-2": { Kunde: "grenze_ziel-2", ...ziel },
    });
  });

  await t.test("nennt die Zusammenfassung alle wirksamen Grenzwerte von Staging, auch die hochgesetzten Bremsen je Adresse", () => {
    pruefeAlleWerteGenannt(lauf);
  });

  await t.test("beendet jeder Kunde erst seine kurzen Anrufe nacheinander und schickt dann je Stoss 10 Anrufe wirklich zugleich", () => {
    for (const { kunden, vorab, stoesse, wert } of ALLE_GRENZEN) {
      for (const kunde of kunden) {
        assert.equal(vorabVon(lauf, kunde).length, vorab, `${kunde}: Anrufe vor dem Stoss`);
        assert.deepEqual(stoesseVon(lauf, kunde).map((anfragen) => anfragen.length), Array(stoesse).fill(VERSUCHE), `${kunde}: k6 sendet jeden Stoss auf einmal, nicht in Teilen (batchPerHost ist ohne Angabe 6)`);
        assert.equal(anrufeVon(lauf, kunde).length, wert, `${kunde}: entstandene Anrufe`);
      }
    }
    for (const kunde of [...STUNDE.kunden, ...ZIEL.kunden]) {
      const eigene = anrufeVon(lauf, kunde);
      for (const [stelle, { ausgeloest }] of eigene.slice(1).entries()) assert.ok(ausgeloest >= eigene[stelle].ende, `Anruf ${stelle + 2} von ${kunde} startet erst nach dem Ende des vorigen`);
    }
  });

  await t.test("dauern gleichzeitige Anrufe 60 s, Anrufe vor einem Stoss 10 s und die der normalen Kunden so lange wie sonst", () => {
    const dauern = (liste) => [...new Set(liste.map(({ beginn, ende }) => ende - beginn))];
    assert.deepEqual(dauern(GLEICHZEITIG.kunden.flatMap((kunde) => anrufeVon(lauf, kunde))), [GRENZ_GESPRAECH_MS]);
    assert.deepEqual(dauern(STUNDE.kunden.flatMap((kunde) => anrufeVon(lauf, kunde).slice(0, STUNDE.vorab))), [KURZES_GESPRAECH_MS]);
    assert.deepEqual(dauern(ZIEL.kunden.flatMap((kunde) => anrufeVon(lauf, kunde).slice(0, ZIEL.vorab))), [KURZES_GESPRAECH_MS], "auch bei gleicher Nummer wird die kurze Dauer vor jedem Anruf neu gemeldet");
    assert.deepEqual(dauern(VIELE_KUNDEN.flatMap((kunde) => anrufeVon(lauf, kunde))), [UEBLICHES_GESPRAECH_MS]);
  });

  await t.test("ruft nur ein Kunde am Ziellimit immer dieselbe Nummer an, die anderen jedes Mal eine neue", () => {
    for (const kunde of GLEICHZEITIG.kunden) assert.equal(new Set(nummernVon(lauf, kunde)).size, 10, kunde);
    for (const kunde of STUNDE.kunden) assert.equal(new Set(nummernVon(lauf, kunde)).size, 29, kunde);
    for (const kunde of ZIEL.kunden) assert.equal(new Set(nummernVon(lauf, kunde)).size, 1, kunde);
  });

  await t.test("rufen keine zwei Kunden dieselbe Nummer an, sonst gilt am Ersatz die gemeldete Gespraechsdauer des einen fuer den anderen", () => {
    const nummern = [
      ...ALLE_GRENZ_KUNDEN.map((kunde) => [...new Set(nummernVon(lauf, kunde))]),
      ...[...MINUTEN_KUNDEN, ...VIELE_KUNDEN].map((kunde) => anrufeVon(lauf, kunde).map(({ nummer }) => nummer)),
    ];
    assert.deepEqual(nummern.filter((liste) => liste.length === 0), [], "jeder Kunde des Laufs ruft an oder wird angerufen");
    assert.equal(new Set(nummern.flat()).size, nummern.flat().length);
  });
});

test("Lastlauf grenzen: geht bei jedem Kunden etwas anderes schief", async (t) => {
  const lauf = await laufe(t, {
    faelle: {
      "grenze_gleichzeitig-0": { versuche: { 9: { stoerung: "gateway" } } },
      "grenze_gleichzeitig-1": { versuche: { 9: { stoerung: "verbindungWeg" } } },
      "grenze_gleichzeitig-2": { versuche: { 9: { stoerung: "leer" } } },
      "grenze_stunde-0": { versuche: { 28: { stoerung: "abgeschnitten" } } },
      "grenze_stunde-1": { versuche: { 28: { text: "This number cannot be called." } } },
      "grenze_stunde-2": { loginStatus: HTTP_KAPUTT },
      "grenze_ziel-0": { listeStoerung: "gateway" },
      "grenze_ziel-1": { haengt: true },
      "grenze_ziel-2": { versuche: { 0: { text: TEXTE.ziel_limit } } },
    },
  });

  await t.test("ist der Lauf rot, der Workflow-Schritt scheitert und je Kunde steht sein Grund da", () => {
    assert.equal(lauf.urteil.gruen, false);
    assert.notEqual(lauf.code, 0);
    assert.deepEqual(lauf.urteil.gruende.filter((grund) => grund.includes(":grenze_")), [
      "gleichzeitig_limit:grenze_gleichzeitig-0",
      "gleichzeitig_limit:grenze_gleichzeitig-1",
      "gleichzeitig_limit:grenze_gleichzeitig-2",
      "stundenlimit:grenze_stunde-0",
      "stundenlimit:grenze_stunde-1",
      "stundenlimit:grenze_stunde-2",
      "ziel_limit:grenze_ziel-0",
      "ziel_limit:grenze_ziel-1",
      "ziel_limit:grenze_ziel-2",
    ]);
  });

  await t.test("zaehlen 502, abgebrochene Verbindung, leere und abgeschnittene Antwort als ohne klare Antwort, ein fremder Text als unbekannt", () => {
    const zeilen = tabelle(lauf);
    const ohneKlareAntwort = (kunde) => zeilen[kunde]["ohne klare Antwort"];
    assert.equal(ohneKlareAntwort("grenze_gleichzeitig-0"), "1", "502");
    assert.equal(ohneKlareAntwort("grenze_gleichzeitig-1"), "1", "Verbindung weg");
    assert.equal(ohneKlareAntwort("grenze_gleichzeitig-2"), "1", "leer");
    assert.equal(ohneKlareAntwort("grenze_stunde-0"), "1", "abgeschnitten");
    assert.equal(zeilen["grenze_stunde-1"].abgewiesen, "stundenlimit 8, unbekannt 1");
  });

  await t.test("gehoert eine Abweisung vor dem Stoss zum Kunden an der Grenze, nicht zu den normalen Kunden", () => {
    assert.deepEqual(lauf.urteil.gruende.filter((grund) => grund.startsWith("normaler_kunde_abgewiesen")), []);
  });

  await t.test("nennt die Zusammenfassung trotzdem alle wirksamen Grenzwerte", () => {
    pruefeAlleWerteGenannt(lauf);
  });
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

test("Lastlauf grenzen: ist Hermes fuer einen normalen Kunden ausgelastet, bleibt der Lauf wie in last gruen", async (t) => {
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { abweisung: TEXTE.ausgelastet } } });
  assert.deepEqual(lauf.urteil, GRUEN);
});

const LANGSAM = Object.freeze({ waehlenMs: WEIT_UEBER_DEM_BUDGET_MS });

test("Lastlauf grenzen: Abweisungen, Anrufe und langsame place_call der Kunden ueber der Grenze zaehlen nicht in Fehlerquote, verlorene Anrufe und Antwortzeiten", async (t) => {
  const lauf = await laufe(t, { faelle: jeKunde([...ALLE_GRENZ_KUNDEN, ...MINUTEN_KUNDEN], LANGSAM) });
  assert.equal(lauf.ergebnis.fehlerquoteProzent, 0);
  assert.equal(lauf.ergebnis.verloreneAnrufe, 0);
  const { istMs } = lauf.ergebnis.routen.find(({ name }) => name === "route_place_call");
  assert.ok(istMs < WEIT_UEBER_DEM_BUDGET_MS, `route_place_call misst nur die normalen Kunden, war ${istMs} ms`);
  assert.deepEqual(lauf.urteil, GRUEN);
});

test("Lastlauf grenzen: die Schwellen aus last gelten weiter, langsame place_call der normalen Kunden machen den Lauf rot", async (t) => {
  const lauf = await laufe(t, { faelle: jeKunde(NORMALE_KUNDEN, LANGSAM) });
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["route_ueber_budget:route_place_call"] });
});

test("Lastlauf grenzen: stellen die Anrufe eine Rueckfrage, beantwortet der Kunde sie, jeder Anruf endet und das Urteil bleibt gruen", async (t) => {
  const lauf = await laufe(t, { faelle: jeKunde(["grenze_gleichzeitig-0", "grenze_stunde-0", "grenze_ziel-0"], { rueckfrage: true }) });
  for (const [kunde, anzahl] of [["grenze_gleichzeitig-0", 2], ["grenze_stunde-0", 20], ["grenze_ziel-0", 3]]) {
    const eigene = anrufeVon(lauf, kunde);
    assert.equal(eigene.length, anzahl, kunde);
    for (const { id, ende } of eigene) assert.notEqual(ende, null, `${id} wartet noch auf eine Antwort und haelt seinen Platz besetzt`);
  }
  assert.deepEqual(lauf.urteil, GRUEN);
});

test("Lastlauf grenzen: wird ein normaler Kunde mit stundenlimit abgewiesen, ist der Lauf nur deshalb rot, und weder Ergebnis noch Protokoll oder Zusammenfassung enthalten Rufnummern oder Zugaenge", async (t) => {
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { abweisung: TEXTE.stundenlimit } } });
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["normaler_kunde_abgewiesen:stundenlimit"] });
  const nummern = [...ALLE_GRENZ_KUNDEN, AUSGEHEND].flatMap((kunde) => nummernVon(lauf, kunde));
  assert.equal(nummern.length, ALLE_VERSUCHE + 1);
  for (const text of [JSON.stringify(lauf.ergebnis), lauf.ausgabe, lauf.zusammenfassung]) {
    for (const geheim of [...nummern, EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
  }
});

for (const { name, soll, ist } of [
  { name: "MAX_CALLS_PER_HOUR", soll: 20, ist: 64 },
  { name: "PER_TARGET_WINDOW_MS", soll: 86_400_000, ist: 86_400_044 },
  { name: "MINUTEN_STARTER", soll: "20,25,30", ist: [20, 25, 31] },
]) {
  test(`Lastlauf grenzen: weicht ${name} auf Staging vom Wert der Produktion ab, startet k6 nicht und die Meldung nennt Einstellung, Ist und Soll`, async () => {
    const meldung = await abbruchVorK6(mitWerten({ [name]: ist }));
    assert.match(meldung, new RegExp(`(?<!\\w)${name}(?!\\w)`));
    assert.match(meldung, new RegExp(`\\bist\\D*${ist}(?!\\d)`, "i"));
    assert.match(meldung, new RegExp(`\\bsoll\\D*${soll}(?!\\d)`, "i"));
  });

  test(`Lastlauf grenzen: nennt Staging ${name} nicht, startet k6 nicht`, async () => {
    assert.match(await abbruchVorK6(mitWerten({ [name]: undefined })), new RegExp(`(?<!\\w)${name}(?!\\w)`));
  });
}

for (const [fall, wert] of [
  ["so hoch wie das Stundenlimit", JE_STUNDE],
  ["ueber dem Stundenlimit", JE_STUNDE + 1],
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
  await assert.rejects(fuehreMitRenderAus({ umgebung: { ...UMGEBUNG, ART: "grenzen" }, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus }), gestartet);
});

test("Lastlauf grenzen: nennt die Statusroute gar keine Grenzwerte, startet k6 nicht und die Meldung sagt, dass sie fehlen", async () => {
  assert.match(await abbruchVorK6({ grenzen: null }), /grenz|MAX_CALLS_PER_HOUR/i);
});

const alleGleichzeitigenAbfragenLaufen = () => new Promise((weiter) => setImmediate(weiter));
const MIT_ATTRAPPE = Object.freeze({ status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } });

async function koerperBisZurNaechstenAbfrage(gefragt, antwort) {
  const koerper = await antwort.bytes();
  await alleGleichzeitigenAbfragenLaufen();
  const beiErhalt = gefragt.length;
  const lies = (strom) => {
    if (gefragt.length > beiErhalt) return strom.error(new DOMException("This operation was aborted", "AbortError"));
    strom.enqueue(koerper);
    return strom.close();
  };
  return new Response(new ReadableStream({ pull: lies }, { highWaterMark: 0 }), MIT_ATTRAPPE);
}

test("Lastlauf grenzen: laeuft die Frist der Statusroute waehrend der naechsten Abfragen ab, sind die Grenzwerte schon gelesen und der Lauf ist gruen", async (t) => {
  const gefragt = [];
  const lauf = await laufe(t, { antworten: { gefragt, statusroute: (antwort) => koerperBisZurNaechstenAbfrage(gefragt, antwort) } });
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
  ["Staging in der Statusroute keine Instanz nennt", [undefined]],
  ["neben einer Instanz nur Antworten ohne Instanz kommen", [INSTANZ_A, undefined]],
]) {
  test(`Lastlauf grenzen: startet k6 nicht, wenn ${name}`, async () => {
    assert.match(await abbruchVorK6({ instanzen }), /instanz/i);
  });
}

test("Lastlauf grenzen: antwortet die zweite Instanz erst beim fuenften Abruf der Statusroute, laeuft der Lauf trotzdem", async (t) => {
  const lauf = await laufe(t, { antworten: { instanzen: [INSTANZ_A, INSTANZ_A, INSTANZ_A, INSTANZ_A, INSTANZ_B] } });
  assert.deepEqual(lauf.urteil, GRUEN);
});

test("Lastlauf grenzen, Anrufe je Stunde: gibt Hermes den Platz eines beendeten Anrufs erst nach 9 s frei, wartet der Kunde vor dem Stoss lange genug und der Lauf bleibt gruen", async (t) => {
  const lauf = await laufe(t, { faelle: jeKunde(STUNDE.kunden, { platzFreiNachMs: PLATZ_SPAET_FREI_MS }) });
  assert.deepEqual(STUNDE.kunden.map((kunde) => anrufeVon(lauf, kunde).length), STUNDE.kunden.map(() => JE_STUNDE));
  assert.deepEqual(lauf.urteil, GRUEN);
});
