import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bewerteAusfall } from "../../scripts/last/ausfall.mjs";
import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { baueWelt, UMGEBUNG } from "./render-neustart-welt.js";
import { UNKLARE_STARTMELDUNGEN } from "./unklare-startmeldungen.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const ERSATZ = "https://ersatz-last.example.invalid";
const MCP_TOKEN = "mcp-zugriff-ausfall-wert";
const EIGENE_NUMMER = "+493012345678";
const ZUSAMMENFASSUNG = "Tisch fuer zwei am Freitag reserviert";
const HTTP_WEITERLEITUNG = 302;
const HTTP_ZU_VIELE = 429;
const GESPRAECH_MS = 150_000;
const ANRUF_FRIST_MS = 240_000;
const FAST_BIS_ZUR_FRIST_MS = 230_000;
const LAUFENDES_WARTEN_MS = 20_000;
const ERGEBNIS_SPAETER_MS = 60_000;
const ERGEBNIS_NIE_MS = 3_600_000;
const FRUEH_ABGEBROCHEN_MS = 20_000;
const NUR_GERUNDET_KUERZER_MS = 148_000;
const ALLE_KUNDEN = [0, 1, 2, 3, 4, 5];
const richtungVon = (kunde) => (kunde % 5 === 0 ? "eingehend" : "ausgehend");

function baueAbfrage() {
  const ersatz = baueErsatz();
  const wege = {
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
  };
  return async (adresse, optionen) => {
    const { origin, pathname } = new URL(adresse);
    if (origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
    return wege[`${origin}${pathname}`]();
  };
}

async function laufe(t, { art = "ausfall", kunden = ALLE_KUNDEN, faelle = {} } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-ausfall-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: ZUSAMMENFASSUNG };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  try {
    const { ergebnis, urteil } = await baueWelt(t, { sonst: baueAbfrage() }).laufe({
      umgebung: { ...UMGEBUNG, ART: art },
      echtesK6: laufeMitDateien,
      k6Befehl: [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)],
    });
    const { anfragen, anrufe } = JSON.parse(await readFile(protokoll, "utf8"));
    return { ergebnis, urteil, anfragen, wahrheit: anrufe, ausgabe: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Lauf ${art} endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

function belege({ ergebnis }) {
  assert.ok(Array.isArray(ergebnis.anrufe), `das Ergebnis nennt unter anrufe jeden Anruf einzeln, hatte nur ${Object.keys(ergebnis).join(", ")}`);
  return ergebnis.anrufe.toSorted((links, rechts) => links.kennung - rechts.kennung);
}
const belegVon = (lauf, kunde) => belege(lauf).find((anruf) => anruf.kennung === kunde);
const wahrerAnruf = (lauf, kunde) => lauf.wahrheit.find((anruf) => anruf.iteration === kunde);
const anrufGruende = ({ urteil }) => urteil.gruende.filter((grund) => grund.startsWith("anruf_"));
const vonKunde = ({ anfragen }, kunde) => anfragen.filter((anfrage) => anfrage.iteration === kunde);
const istDauerMeldung = ({ pfad }) => pfad === "/ersatz/gespraechsdauer";

function angerufeneNummer({ pfad, koerper }) {
  if (pfad === "/ersatz/eingehend") return JSON.parse(koerper).from;
  const { name, arguments: argumente } = pfad === "/mcp" ? JSON.parse(koerper).params : {};
  return name === "place_call" ? argumente.to : undefined;
}
const loestAnrufAus = (anfrage) => angerufeneNummer(anfrage) !== undefined;

test("Lastlauf ausfall ohne Stoerung", async (t) => {
  const lauf = await laufe(t);

  await t.test("jeder Kunde meldet dem Ersatz vor seinem Anruf 150 s Gespraechsdauer fuer die Nummer der Gegenseite, aus- wie eingehend", () => {
    for (const kunde of ALLE_KUNDEN) {
      const anfragen = vonKunde(lauf, kunde);
      const meldungen = anfragen.filter(istDauerMeldung);
      assert.equal(meldungen.length, 1, `Kunde ${kunde} meldet genau eine Gespraechsdauer`);
      const [meldung] = meldungen;
      const anruf = anfragen.find(loestAnrufAus);
      assert.ok(anfragen.indexOf(meldung) < anfragen.indexOf(anruf), `Kunde ${kunde} meldet die Dauer, bevor der Anruf beginnt`);
      assert.equal(meldung.ursprung, ERSATZ);
      assert.equal(meldung.methode, "POST");
      assert.equal(meldung.kopf.Authorization, `Bearer ${ERSATZ_ZUGANG_TESTWERT}`);
      assert.deepEqual(JSON.parse(meldung.koerper), { nummer: angerufeneNummer(anruf), dauerMs: GESPRAECH_MS }, `Kunde ${kunde}`);
    }
  });

  await t.test("weder Ergebnis noch Protokoll des Laufs enthalten Rufnummern, Zugaenge oder Gespraechstext", () => {
    assert.equal(belege(lauf).length, ALLE_KUNDEN.length);
    const nummern = lauf.anfragen.map(angerufeneNummer).filter((nummer) => nummer !== undefined);
    assert.equal(nummern.length, ALLE_KUNDEN.length);
    for (const text of [JSON.stringify(lauf.ergebnis), lauf.ausgabe]) {
      for (const geheim of [...nummern, EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT, ZUSAMMENFASSUNG]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
    }
  });

  await t.test("get_call_result darf 4500 ms brauchen, weil die Kunden auch eingehende Ergebnisse lesen und dabei auf die Uebersetzung warten", () => {
    const { routen } = lauf.ergebnis;
    assert.equal(routen.find(({ name }) => name === "route_anruf_ergebnis").budgetMs, 4500);
  });

  await t.test("die Belege der Anrufe zaehlen nicht als Fehler", () => {
    assert.equal(belege(lauf).length, ALLE_KUNDEN.length);
    assert.equal(lauf.ergebnis.ablaufFehler, 0);
    assert.equal(lauf.ergebnis.fehlerquoteProzent, 0);
  });
});

test("Lastlauf last: meldet keine Gespraechsdauer und nennt keine einzelnen Anrufe", async (t) => {
  const lauf = await laufe(t, { art: "last" });
  assert.equal(lauf.wahrheit.length, ALLE_KUNDEN.length, "jeder Kunde hat telefoniert");
  assert.deepEqual(lauf.anfragen.filter(istDauerMeldung), []);
  assert.equal(Object.hasOwn(lauf.ergebnis, "anrufe"), false);
  assert.deepEqual(anrufGruende(lauf), []);
});

test("Lastlauf ausfall: lehnt der Ersatz die Gespraechsdauer ab, zaehlt das als Ablauf-Fehler und es beginnt weder ein ausgehender noch ein eingehender Anruf", async (t) => {
  const abgelehnt = [0, 1];
  const lauf = await laufe(t, { faelle: { 0: { meldungStatus: HTTP_ZU_VIELE }, 1: { meldungStatus: HTTP_ZU_VIELE } } });
  for (const kunde of abgelehnt) {
    const anfragen = vonKunde(lauf, kunde);
    assert.equal(anfragen.filter(istDauerMeldung).length, 1, `Kunde ${kunde} hat die Dauer gemeldet`);
    assert.deepEqual(anfragen.filter(loestAnrufAus), [], `Kunde ${kunde}: ohne angenommene Dauer kein Anruf`);
  }
  assert.equal(lauf.ergebnis.ablaufFehler, 2);
  assert.deepEqual(belege(lauf).map(({ kennung }) => kennung), [2, 3, 4, 5], "nie ausgeloeste Anrufe fehlen im Ergebnis, die der anderen Kunden stehen darin");
});

test("Lastlauf ausfall: das Ergebnis nennt jeden Anruf mit Richtung, Zeiten des Servers und wer erreicht wurde, aber ohne Nummer, Token und Gespraechstext, und keiner gilt als falsch", async (t) => {
  const mailbox = { reached: "mailbox" };
  const unbekannt = { reached: null };
  const person = { reached: "person" };
  const eigene = { 2: mailbox, 5: unbekannt };
  const lauf = await laufe(t, { faelle: { 2: { ergebnis: mailbox }, 5: { ergebnis: unbekannt } } });
  const erwartet = ALLE_KUNDEN.map((kunde) => {
    const { richtung, beginn } = wahrerAnruf(lauf, kunde);
    return { kennung: kunde, richtung, beginn, ende: beginn + GESPRAECH_MS, status: "completed", ...(eigene[kunde] ?? person), zusammenfassung: true };
  });
  const genannt = belege(lauf).map((beleg, stelle) => Object.fromEntries(Object.keys(erwartet[stelle] ?? {}).map((feld) => [feld, beleg[feld]])));
  assert.deepEqual(genannt, erwartet, "die Kennung ist die Nummer des Kunden im Lauf");
  assert.deepEqual(anrufGruende(lauf), []);
});

const RICHTIGE = [
  { kunde: 1, name: "ein ausgehender Anruf von 230 s endet innerhalb der Frist von 240 s", fall: { gespraechMs: FAST_BIS_ZUR_FRIST_MS }, dauer: FAST_BIS_ZUR_FRIST_MS },
  { kunde: 0, name: "ein eingehender Anruf von 230 s endet innerhalb der Frist von 240 s", fall: { gespraechMs: FAST_BIS_ZUR_FRIST_MS }, dauer: FAST_BIS_ZUR_FRIST_MS },
  { kunde: 2, name: "ein ausgehender Anruf ist nur durch Rundung 2 s kuerzer als 150 s", fall: { gespraechMs: NUR_GERUNDET_KUERZER_MS }, dauer: NUR_GERUNDET_KUERZER_MS },
  { kunde: 5, name: "ein eingehender Anruf ist nur durch Rundung 2 s kuerzer als 150 s", fall: { gespraechMs: NUR_GERUNDET_KUERZER_MS }, dauer: NUR_GERUNDET_KUERZER_MS },
  { kunde: 3, name: "das Ergebnis eines ausgehenden Anrufs ist erst 60 s nach dem Ende fertig, der Kunde fragt weiter", fall: { ergebnisOffenMs: ERGEBNIS_SPAETER_MS }, dauer: GESPRAECH_MS },
  { kunde: 10, name: "das Ergebnis eines eingehenden Anrufs ist erst 60 s nach dem Ende fertig, der Kunde fragt weiter", fall: { ergebnisOffenMs: ERGEBNIS_SPAETER_MS }, dauer: GESPRAECH_MS },
];

const kundenAus = (faelle) => faelle.map(({ kunde }) => kunde);
const faelleJeKunde = (faelle) => Object.fromEntries(faelle.map(({ kunde, fall }) => [kunde, fall]));
const laufeMitFaellen = (t, faelle) => laufe(t, { kunden: kundenAus(faelle), faelle: faelleJeKunde(faelle) });

test("Lastlauf ausfall: lange, gerundet kuerzere und spaet ausgewertete Anrufe gelten als richtig", async (t) => {
  const lauf = await laufeMitFaellen(t, RICHTIGE);
  for (const { kunde, name, dauer } of RICHTIGE) {
    await t.test(name, () => {
      const { richtung, beginn, ende, status, zusammenfassung, reached } = belegVon(lauf, kunde) ?? {};
      assert.deepEqual(
        { richtung, dauer: ende - beginn, status, zusammenfassung, reached },
        { richtung: richtungVon(kunde), dauer, status: "completed", zusammenfassung: true, reached: "person" },
      );
    });
  }
  assert.deepEqual(anrufGruende(lauf), []);
});

const VERLORENE_ANTWORTEN = [
  { kunde: 1, name: "ausgehend, mit 502 beantwortet", fall: { startAntwort: "gateway" } },
  { kunde: 2, name: "ausgehend, keine Antwort wegen abgerissener Verbindung", fall: { startAntwort: "verbindungWeg" } },
  { kunde: 3, name: "ausgehend, 200 ohne Inhalt", fall: { startAntwort: "leer" } },
  { kunde: 4, name: "ausgehend, 200 mit abgeschnittenem Inhalt", fall: { startAntwort: "abgeschnitten" } },
  { kunde: 6, name: "ausgehend, laut Hermes nicht rechtzeitig bestaetigt", fall: { startFehlertext: UNKLARE_STARTMELDUNGEN.nichtBestaetigt } },
  { kunde: 0, name: "eingehend, mit 502 beantwortet", fall: { startAntwort: "gateway" } },
  { kunde: 5, name: "eingehend, keine Antwort wegen abgerissener Verbindung", fall: { startAntwort: "verbindungWeg" } },
];

function pruefeOhneEnde(lauf, kunde) {
  const { ausgeloest, beginn: angenommen } = wahrerAnruf(lauf, kunde);
  const beleg = belegVon(lauf, kunde);
  assert.ok(beleg, "der Anruf laeuft, fehlt aber im Ergebnis");
  assert.equal(beleg.richtung, richtungVon(kunde));
  assert.equal(beleg.ende ?? null, null, "der Anruf hat kein Ende");
  assert.equal(beleg.status ?? null, null, "der Anruf gilt als haengend");
  assert.ok(beleg.beginn >= ausgeloest && beleg.beginn <= angenommen, `der Beginn liegt zwischen Ausloesen ${ausgeloest} und Annahme ${angenommen}, war ${beleg.beginn}`);
}

test("Lastlauf ausfall: geht die Antwort auf den Start eines Anrufs verloren, steht er ohne Ende im Ergebnis und der Lauf ist rot mit anruf_haengt", async (t) => {
  const lauf = await laufeMitFaellen(t, VERLORENE_ANTWORTEN);
  for (const { kunde, name } of VERLORENE_ANTWORTEN) {
    await t.test(name, () => {
      pruefeOhneEnde(lauf, kunde);
      assert.equal(vonKunde(lauf, kunde).filter(loestAnrufAus).length, 1, "der Kunde ruft nicht ein zweites Mal an");
    });
  }
  assert.deepEqual(anrufGruende(lauf), ["anruf_haengt"]);
});

test("Lastlauf ausfall: wird ein Anruf abgelehnt, gab es keinen Anruf, der haengen koennte", async (t) => {
  const lauf = await laufe(t, { faelle: { 0: { eingehendStatus: HTTP_ZU_VIELE }, 1: { abgelehnt: true }, 2: { ausgelastet: true } } });
  assert.deepEqual(belege(lauf).map(({ kennung }) => kennung), [3, 4, 5], "nur die angenommenen Anrufe stehen im Ergebnis");
  assert.equal(lauf.ergebnis.ablaufFehler, 2, "der Ersatz lehnt mit 429 ab, Hermes lehnt die Nummer ab");
  assert.equal(lauf.ergebnis.abgelehnt, 1, "Hermes lehnt wegen Auslastung ab");
  assert.deepEqual(anrufGruende(lauf), []);
});

const AUSSETZER = [
  { kunde: 1, name: "ausgehend, sie scheitert mit 502", fall: { standStoerung: "gateway" } },
  { kunde: 2, name: "ausgehend, sie wird wegen Auslastung abgelehnt", fall: { standStoerung: "begrenzt" } },
  { kunde: 0, name: "eingehend, sie scheitert mit 502", fall: { standStoerung: "gateway" } },
  { kunde: 5, name: "eingehend, sie wird wegen Auslastung abgelehnt", fall: { standStoerung: "begrenzt" } },
];

test("Lastlauf ausfall: ein richtig beendeter Anruf bleibt richtig, wenn die erste Statusabfrage nach seinem Ende ausfaellt", async (t) => {
  const lauf = await laufeMitFaellen(t, AUSSETZER);
  for (const { kunde, name } of AUSSETZER) {
    await t.test(name, () => {
      const wahr = wahrerAnruf(lauf, kunde);
      assert.equal(wahr.gestoerteAbfragen, 1, "die Statusabfrage nach dem Ende ist einmal gescheitert");
      const { beginn, ende, status, zusammenfassung } = belegVon(lauf, kunde) ?? {};
      assert.deepEqual({ beginn, ende, status, zusammenfassung }, { beginn: wahr.beginn, ende: wahr.ende, status: "completed", zusammenfassung: true });
    });
  }
  assert.deepEqual(anrufGruende(lauf), []);
});

const HAENGENDE = [
  { kunde: 1, name: "ein ausgehender Anruf endet nicht", fall: { haengt: true } },
  { kunde: 0, name: "ein eingehender Anruf endet nicht", fall: { haengt: true } },
  { kunde: 5, name: "ein eingehender Anruf taucht nie in der Anrufliste auf", fall: { nieInListe: true } },
];

test("Lastlauf ausfall: ein haengender Anruf steht nach 240 s ohne Ende im Ergebnis und der Lauf ist rot mit anruf_haengt", async (t) => {
  const lauf = await laufe(t, { faelle: faelleJeKunde(HAENGENDE) });
  for (const { kunde, name } of HAENGENDE) {
    await t.test(name, () => {
      pruefeOhneEnde(lauf, kunde);
      const gewartet = vonKunde(lauf, kunde).at(-1).ms - wahrerAnruf(lauf, kunde).ausgeloest;
      assert.ok(gewartet > ANRUF_FRIST_MS - LAUFENDES_WARTEN_MS && gewartet <= ANRUF_FRIST_MS + LAUFENDES_WARTEN_MS, `der Kunde wartet etwa 240 s auf das Ende, waren ${gewartet} ms`);
    });
  }
  assert.deepEqual(anrufGruende(lauf), ["anruf_haengt"]);
  assert.equal(lauf.urteil.gruen, false);
  assert.deepEqual(belege(lauf).filter(({ ende }) => Number.isInteger(ende)).map(({ kennung }) => kennung), [2, 3, 4], "die uebrigen Anrufe haben ein Ende");
});

const FALSCHE = [
  { kunden: [1, 0], name: "endet mit failed", fall: { endstatus: "failed" }, beleg: { status: "failed", dauer: GESPRAECH_MS, zusammenfassung: true } },
  { kunden: [2, 5], name: "bleibt ohne Zusammenfassung", fall: { ohneZusammenfassung: true }, beleg: { status: "completed", dauer: GESPRAECH_MS, zusammenfassung: false } },
  { kunden: [3, 10], name: "hat keine Annahmezeit", fall: { ohneAnnahmezeit: true }, beleg: { status: "completed", dauer: null, zusammenfassung: true } },
  { kunden: [4, 15], name: "hat bis zur Frist kein fertiges Ergebnis", fall: { ergebnisOffenMs: ERGEBNIS_NIE_MS }, beleg: { status: "completed", dauer: GESPRAECH_MS, zusammenfassung: false } },
  { kunden: [6, 20], name: "bricht nach 20 statt 150 s ab und meldet completed", fall: { gespraechMs: FRUEH_ABGEBROCHEN_MS }, beleg: { status: "completed", dauer: FRUEH_ABGEBROCHEN_MS, zusammenfassung: true } },
  { kunden: [7, 25], name: "nennt seine Zeiten bis zur Frist nicht", fall: { standStoerung: "gateway", standStoerungen: Number.MAX_SAFE_INTEGER }, beleg: { status: "completed", dauer: null, zusammenfassung: true } },
];

test("Lastlauf ausfall: was an einem Anruf falsch war, steht in seinem Beleg, aus- wie eingehend", async (t) => {
  const faelle = FALSCHE.flatMap(({ kunden, fall }) => kunden.map((kunde) => ({ kunde, fall })));
  const lauf = await laufeMitFaellen(t, faelle);
  for (const { kunden, name, beleg: erwartet } of FALSCHE) {
    await t.test(`der Anruf ${name}`, () => {
      const gelesen = kunden.map((kunde) => {
        const { richtung, status, beginn, ende, zusammenfassung } = belegVon(lauf, kunde) ?? {};
        return { richtung, status, dauer: Number.isInteger(ende) ? ende - beginn : null, zusammenfassung };
      });
      assert.deepEqual(gelesen, [
        { richtung: "ausgehend", ...erwartet },
        { richtung: "eingehend", ...erwartet },
      ]);
    });
  }
  assert.deepEqual(anrufGruende(lauf), ["anruf_ergebnis_falsch"]);
  assert.equal(lauf.urteil.gruen, false);
});

const URTEILE = [
  { status: "completed", dauer: 148_000, zusammenfassung: true, gruende: [] },
  { status: "completed", dauer: 147_999, zusammenfassung: true, gruende: ["anruf_ergebnis_falsch"] },
  { status: "completed", dauer: null, zusammenfassung: true, gruende: ["anruf_ergebnis_falsch"] },
  { status: "failed", dauer: 150_000, zusammenfassung: true, gruende: ["anruf_ergebnis_falsch"] },
  { status: "completed", dauer: 150_000, zusammenfassung: false, gruende: ["anruf_ergebnis_falsch"] },
  { status: null, dauer: null, zusammenfassung: false, gruende: ["anruf_haengt"] },
];

for (const { status, dauer, zusammenfassung, gruende } of URTEILE) {
  test(`Lastlauf ausfall: Status ${status}, Dauer ${dauer} ms, Zusammenfassung ${zusammenfassung} ergibt ${gruende.join() || "keinen Grund"}`, () => {
    const beginn = 1_000_000;
    const anruf = { kennung: 0, richtung: "ausgehend", beginn, ende: dauer === null ? null : beginn + dauer, status, reached: "person", zusammenfassung };
    const { urteil } = bewerteAusfall({ anrufe: [anruf] }, { gespraechMs: 150_000 }, { gruende: [], neustart: { fehlt: "neustart_fehlt" }, deploy: { fehlt: "deploy_fehlt" } });
    assert.deepEqual(anrufGruende({ urteil }), gruende);
  });
}
