import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const ERSATZ = "https://ersatz-last.example.invalid";
const AUFRUFKENNUNG = "1800000000000-0";
const NEUE_NUMMER = "+493012345678";
const BESTAND_EMAIL = /^k6-bestand-(\d+)@last\.invalid$/;
const ABO_PFAD = "/ersatz/kasse-bezahlen";
const KONTOSTAND_PFAD = "/api/self-service/state";
const EINGEHEND_PFAD = "/ersatz/eingehend";
const PROZENT = 100;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;
const STAGING_KONFIG = Object.freeze({ kundenweg: true, ziele: [STAGING_ADRESSE], ersatz: ERSATZ, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: AUFRUFKENNUNG });
const CI_KONFIG = Object.freeze({ ziele: [STAGING_ADRESSE], ersatz: ERSATZ, tokens: ["mcp-zugriff-ci-wert"] });
const TAUSEND = Object.freeze([{ ab: 0, kunden: 1000 }]);
const MIT_LUECKE = Object.freeze([
  { ab: 0, kunden: 3 },
  { ab: 10, kunden: 2 },
]);
const NUMMERN_MIT_LUECKE = [0, 1, 2, 10, 11];

const reihe = (anzahl) => Array.from({ length: anzahl }, (_, nummer) => nummer);
const ohneDoppelte = (liste) => [...new Set(liste)];
const aufsteigend = (liste) => liste.toSorted((links, rechts) => links - rechts);

async function laufe(t, { art = "last", kunden = 0, bestandskunden, konfig = STAGING_KONFIG, ...welt }) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-bestandskunden-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const vorgabe = { kunden: reihe(kunden), protokoll, token: "mcp-zugriff-bestand-wert", eigeneNummer: NEUE_NUMMER, zusammenfassung: "Tisch reserviert" };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  try {
    const ergebnis = await laufeMitDateien([process.execPath, K6_ATTRAPPE, JSON.stringify({ ...vorgabe, ...welt })], { art, ...konfig, bestandskunden });
    const { anfragen, anrufe } = JSON.parse(await readFile(protokoll, "utf8"));
    return { ergebnis, anfragen, anrufe, wege: reihe(kunden).map((nummer) => wegVon({ anfragen, anrufe }, nummer)), ausgabe: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Lauf ${art} endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

function wegVon({ anfragen, anrufe }, nummer) {
  const eigene = anfragen.filter(({ iteration }) => iteration === nummer);
  const emails = ohneDoppelte(eigene.map(({ kunde }) => kunde).filter(Boolean));
  assert.equal(emails.length, 1, `Kundenweg ${nummer} gehört von der Anmeldung bis zum Anruf einem einzigen Kunden, waren: ${emails.join(", ")}`);
  const bestand = BESTAND_EMAIL.exec(emails[0]);
  return { nummer, anfragen: eigene, email: emails[0], bestandsnummer: bestand ? Number(bestand[1]) : undefined, anrufe: anrufe.filter(({ iteration }) => iteration === nummer) };
}

const vonBestand = ({ wege }) => wege.filter(({ bestandsnummer }) => bestandsnummer !== undefined);
const vonNeuen = ({ wege }) => wege.filter(({ bestandsnummer }) => bestandsnummer === undefined);
const bestandsnummern = (lauf) => vonBestand(lauf).map(({ bestandsnummer }) => bestandsnummer);
const anzahlAn = (anfragen, pfad) => anfragen.filter((anfrage) => anfrage.pfad === pfad).length;
const werkzeuge = (anfragen) => anfragen.filter(({ pfad }) => pfad === "/mcp").map(({ koerper }) => JSON.parse(koerper).params.name);
const richtungen = (wege) => wege.flatMap(({ anrufe }) => anrufe.map(({ richtung }) => richtung));

test("Lastlauf: bei 1.000 Bestandskunden kommen von 200 Kundenwegen 5 bis 15 von neuen Kunden mit Abo, die übrigen von Bestandskunden ohne neues Abo, und das Ergebnis nennt beide Zahlen", async (t) => {
  const lauf = await laufe(t, { kunden: 200, bestandskunden: { bereiche: TAUSEND, start: 990 } });
  const neue = vonNeuen(lauf);
  const bestand = vonBestand(lauf);
  assert.ok(neue.length >= 5 && neue.length <= 15, `5 bis 15 neue Kunden, waren ${neue.length}`);
  for (const { nummer, email, anfragen } of neue) {
    assert.equal(email, `k6-${AUFRUFKENNUNG}-kunde-${nummer}@last.invalid`, "ein neuer Kunde hat eine E-Mail, die es noch nicht gab");
    assert.equal(anzahlAn(anfragen, ABO_PFAD), 1, `der neue Kunde ${email} kauft ein Abo`);
  }
  for (const { email, anfragen } of bestand) assert.equal(anzahlAn(anfragen, ABO_PFAD), 0, `${email} hat schon ein Abo und kauft keines`);
  assert.deepEqual(lauf.ergebnis.kundenwege, { bestandskunden: bestand.length, neukunden: neue.length });
  assert.equal(new Set(bestandsnummern(lauf)).size, bestand.length, "kein Bestandskunde führt zwei Kundenwege, auch wenn die Reihe über den letzten Kunden hinaus vorn weitergeht");
  assert.ok(bestandsnummern(lauf).every((nummer) => nummer >= 0 && nummer < 1000), "jeder angemeldete Bestandskunde gehört zum Bestand");
});

test("Lastlauf: neue Kunden und Bestandskunden werden beide zu rund 20 Prozent angerufen und rufen sonst selbst an", async (t) => {
  const lauf = await laufe(t, { kunden: 200, bestandskunden: { bereiche: TAUSEND, start: 0 } });
  const bestand = richtungen(vonBestand(lauf));
  const anteil = (bestand.filter((richtung) => richtung === "eingehend").length / bestand.length) * PROZENT;
  assert.ok(anteil >= 15 && anteil <= 25, `rund 20 Prozent der Bestandskunden werden angerufen, waren ${anteil}`);
  const neue = richtungen(vonNeuen(lauf));
  assert.deepEqual(ohneDoppelte(neue).toSorted(), ["ausgehend", "eingehend"], "unter den neuen Kunden kommen beide Richtungen vor");
  assert.ok(neue.filter((richtung) => richtung === "eingehend").length < neue.length / 2, `die meisten neuen Kunden rufen selbst an, waren ${neue.join(", ")}`);
});

test("Lastlauf kurz: zwei Kundenwege von Bestandskunden ergeben einen eingehenden Anruf auf die vorhandene Nummer und einen ausgehenden, beide bis zum Ergebnis", async (t) => {
  const lauf = await laufe(t, { art: "kurz", kunden: 2, bestandskunden: { bereiche: TAUSEND, start: 0 } });
  assert.equal(vonBestand(lauf).length, 2, "beide Kundenwege führt ein Bestandskunde");
  assert.deepEqual(richtungen(lauf.wege).toSorted(), ["ausgehend", "eingehend"]);
  for (const { email, bestandsnummer, anfragen, anrufe } of lauf.wege) {
    assert.equal(anzahlAn(anfragen, KONTOSTAND_PFAD), 1, `${email} liest seine Nummer einmal`);
    assert.ok(anfragen.some(({ loginHinweis, pfad }) => loginHinweis === email && pfad === "/oauth/authorize"), `${email} holt sein eigenes Token`);
    if (anrufe[0].richtung === "ausgehend") {
      assert.equal(werkzeuge(anfragen).at(-1), "get_call_result", "der ausgehende Anruf läuft bis zum Ergebnis");
    } else {
      const meldung = anfragen.find(({ pfad }) => pfad === EINGEHEND_PFAD);
      assert.equal(JSON.parse(meldung.koerper).to, `+4930${String(bestandsnummer).padStart(8, "0")}`, "angerufen wird die Nummer, die der Bestandskunde schon hat");
      assert.equal(werkzeuge(anfragen).at(-1), "list_calls", "der eingehende Anruf wird bis zum Ende verfolgt");
    }
  }
  assert.equal(lauf.ergebnis.verloreneAnrufe, 0);
  assert.equal(lauf.ergebnis.ablaufFehler, 0);
});

test("Lastlauf: endet der eingehende Anruf eines Bestandskunden nicht, zählt sein früherer, schon beendeter eingehender Anruf nicht an seiner Stelle", async (t) => {
  const frueher = { iteration: null, kunde: "k6-bestand-0@last.invalid", id: "call_frueher", nummer: "+4915100000001", richtung: "eingehend", ausgeloest: 0, beginn: 0, ende: 1, dauerMs: 1, regulaeresEnde: 1, rueckfrage: null, gestoerteAbfragen: 0, fall: {} };
  const beendete = async (faelle) => (await laufe(t, { art: "kurz", kunden: 1, bestandskunden: { bereiche: TAUSEND, start: 0 }, fruehereAnrufe: [frueher], faelle })).ergebnis.verloreneAnrufe;
  assert.equal(await beendete({}), 0, "ein beendeter Anruf ist nicht verloren");
  assert.equal(await beendete({ 0: { haengt: true } }), 1, "der hängende Anruf ist verloren");
});

test("Lastlauf: gibt es mehr Kundenwege als Bestandskunden, kommt jeder einmal dran, bevor einer zum zweiten Mal kommt", async (t) => {
  const lauf = await laufe(t, { kunden: 40, bestandskunden: { bereiche: [{ ab: 0, kunden: 7 }], start: 3 } });
  const nummern = bestandsnummern(lauf);
  assert.ok(nummern.length > 14, `der Bestand reicht für mehrere Runden, Kundenwege waren ${nummern.length}`);
  for (let ab = 0; ab < nummern.length; ab += 7) {
    const runde = nummern.slice(ab, ab + 7);
    assert.equal(new Set(runde).size, runde.length, `in einer Runde kommt jeder höchstens einmal dran, war ${runde.join(", ")}`);
  }
});

test("Lastlauf: ein zweiter Lauf, der hinter den Bestandskunden des ersten startet, nutzt keinen davon noch einmal", async (t) => {
  const erster = await laufe(t, { kunden: 20, bestandskunden: { bereiche: TAUSEND, start: 0 } });
  const zweiter = await laufe(t, { kunden: 20, bestandskunden: { bereiche: TAUSEND, start: vonBestand(erster).length } });
  assert.ok(vonBestand(erster).length > 0 && vonBestand(zweiter).length > 0, "in beiden Läufen rufen Bestandskunden an");
  assert.deepEqual(bestandsnummern(zweiter).filter((nummer) => bestandsnummern(erster).includes(nummer)), []);
});

test("Lastlauf: fehlen im Bestand Nummern, melden sich nur die vorhandenen Kunden an und jeder kommt dran", async (t) => {
  const lauf = await laufe(t, { kunden: 20, bestandskunden: { bereiche: MIT_LUECKE, start: 4 } });
  assert.deepEqual(aufsteigend(ohneDoppelte(bestandsnummern(lauf))), NUMMERN_MIT_LUECKE);
});

test("Lastlauf: Besuche im Kundenbereich macht ein zufälliger Bestandskunde, auch der erste und der letzte, aber keiner aus einer Lücke", async (t) => {
  const besucher = [];
  for (const zufall of [0, 0.3, 0.5, 0.7, 0.9999]) {
    const { anfragen, ergebnis } = await laufe(t, { bestandskunden: { bereiche: MIT_LUECKE, start: 0 }, zufall });
    const [{ loginHinweis }] = anfragen.filter((anfrage) => anfrage.loginHinweis);
    assert.match(loginHinweis, BESTAND_EMAIL, "den Besuch macht ein Bestandskunde");
    besucher.push(Number(BESTAND_EMAIL.exec(loginHinweis)[1]));
    assert.equal(anzahlAn(anfragen, "/app/"), 1, "der Bestandskunde öffnet den Kundenbereich");
    assert.deepEqual(ergebnis.kundenwege, { bestandskunden: 0, neukunden: 0 }, "ein Besuch zählt nicht als Kundenweg");
  }
  assert.deepEqual(aufsteigend(besucher), NUMMERN_MIT_LUECKE);
});

for (const [name, bestandskunden] of [
  ["ohne Angabe zum Bestand", undefined],
  ["mit leerem Bestand", { bereiche: [], start: 0 }],
]) {
  test(`Lastlauf ${name}: alle Kundenwege und der Web-Besuch kommen von neuen Kunden, das Ergebnis nennt null Bestandskunden`, async (t) => {
    const lauf = await laufe(t, { kunden: 6, bestandskunden });
    assert.equal(vonNeuen(lauf).length, 6);
    const besuch = lauf.anfragen.find(({ szenario, loginHinweis }) => szenario === "web" && loginHinweis);
    assert.equal(besuch.loginHinweis, `k6-${AUFRUFKENNUNG}-kunde-0@last.invalid`, "den Besuch macht ein Kunde dieses Laufs");
    assert.deepEqual(lauf.ergebnis.kundenwege, { bestandskunden: 0, neukunden: 6 });
  });
}

test("Lastlauf spitze: die Welle neuer Kunden bleibt trotz Bestand eine Welle neuer Kunden und zählt nicht als Kundenweg", async (t) => {
  const lauf = await laufe(t, { art: "spitze", kunden: 2, neukundenWelle: 3, bestandskunden: { bereiche: TAUSEND, start: 0 } });
  const welle = lauf.anfragen.filter(({ szenario }) => szenario === "neukunden");
  assert.deepEqual(welle.map(({ loginHinweis }) => loginHinweis).filter(Boolean), reihe(3).map((nummer) => `k6-${AUFRUFKENNUNG}-neukunden-${nummer}@last.invalid`));
  assert.equal(anzahlAn(welle, ABO_PFAD), 3, "jeder Kunde der Welle kauft ein Abo");
  assert.deepEqual(lauf.ergebnis.kundenwege, { bestandskunden: 2, neukunden: 0 });
});

test("Lastlauf der CI: das Ergebnis nennt keine Kundenwege, weil es dort keine gibt", async (t) => {
  const { ergebnis } = await laufe(t, { konfig: CI_KONFIG });
  assert.equal(Object.hasOwn(ergebnis, "kundenwege"), false);
});

for (const [name, welt, grund] of [
  ["hat ein Bestandskunde keine aktive Nummer", { ohneNummer: [0] }, /ablauf_fehler \| kunde \| route_kontostand \| nummer_fehlt/],
  ["bremst Hermes die Abfrage der Nummer", { kontostandStatus: HTTP_ZU_VIELE }, /ablauf_fehler \| kunde \| route_kontostand \| kontostand_begrenzt/],
  ["ist Hermes bei der Abfrage der Nummer gestört", { kontostandStatus: HTTP_NICHT_VERFUEGBAR }, /ablauf_fehler \| kunde \| route_kontostand \| .*HTTP 503/],
]) {
  test(`Lastlauf: ${name}, meldet der Lauf das nach einer Abfrage, ohne Abo, ohne Anruf und ohne auf einen neuen Kunden auszuweichen`, async (t) => {
    const lauf = await laufe(t, { kunden: 1, bestandskunden: { bereiche: TAUSEND, start: 0 }, ...welt });
    const [weg] = lauf.wege;
    assert.equal(weg.bestandsnummer, 0, `der erste Bestandskunde meldet sich an, war ${weg.email}`);
    assert.equal(anzahlAn(weg.anfragen, KONTOSTAND_PFAD), 1, "eine Abfrage genügt, seine Nummer gibt es oder nicht");
    assert.match(lauf.ausgabe, grund);
    assert.equal(lauf.ergebnis.ablaufFehler, 1);
    assert.equal(anzahlAn(weg.anfragen, ABO_PFAD), 0);
    assert.deepEqual(weg.anrufe, []);
    assert.deepEqual(lauf.ergebnis.kundenwege, { bestandskunden: 1, neukunden: 0 });
  });
}
