import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { zaehleBestand } from "../../scripts/last/bestand-datenbank.mjs";
import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { DATENBANK_ADRESSE, DATENBANK_KENNWORT, UNERREICHBARE_DATENBANK } from "./bestand-adressen.js";
import { befuellteDatenbank, gestellterBestand, statistikErlaubt, verbunden } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { baueAbfrage as baueGrenzAbfrage, UMGEBUNG as UMGEBUNG_GRENZEN } from "./grenzen-welt.js";
import { baueWelt, START_MS, UMGEBUNG } from "./render-neustart-welt.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";

const LASTDATENBANK_ADRESSE = DATENBANK_ADRESSE.replace(/\/hermes$/, "/hermes_last");
const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const K6_ATTRAPPE_UMGEBUNG = fileURLToPath(new URL("./k6-attrappe-umgebung.mjs", import.meta.url));
const ERSATZ = UMGEBUNG.STAGING_ERSATZ_ADRESSE;
const HTTP_WEITERLEITUNG = 302;
const MINUTEN_JE_STUFE = 3;
const SPAETER_MS = 1_234_567;
const BESTAND_EMAIL = /^k6-bestand-(\d+)@last\.invalid$/;
const ARTEN_MIT_BESTAND = ["kurz", "last", "spitze", "dauer", "ausfall", "stress"];
const BEREICHE = Object.freeze([
  { ab: 0, kunden: 600 },
  { ab: 700, kunden: 400 },
]);
const BESTANDSKUNDEN = 1000;
const GRUEN = Object.freeze({ fehlerquoteProzent: 0.1, verloreneAnrufe: 0, wartezeitSekunden: 3, routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }] });

const WEGE = {
  [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
};
const baueSonst = (ersatz) => async (adresse, optionen) => {
  const { origin, pathname } = new URL(adresse);
  if (origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
  return WEGE[`${origin}${pathname}`]();
};

const kundenwegeBei = (rate = 1) => ({ bestandskunden: rate * MINUTEN_JE_STUFE - 1, neukunden: 1 });

function stagingLauf(t, art) {
  const welt = baueWelt(t, { sonst: baueSonst(baueErsatz()) });
  const k6 = [];
  const fuehreAus = async (_befehl, konfiguration) => {
    k6.push(konfiguration);
    return { ...GRUEN, kundenwege: kundenwegeBei(konfiguration.rate), ...(konfiguration.belege && { anrufe: [] }) };
  };
  const umgebung = { ...UMGEBUNG, ART: art };
  if (art === "ausfall") return { welt, k6: welt.stand.k6, laufe: (optionen) => welt.laufe({ umgebung, ...optionen }) };
  return { welt, k6, laufe: (optionen) => fuehreStagingLastlaufAus({ umgebung, abfrage: welt.abfrage, fuehreAus, jetztMs: () => START_MS, ...optionen }) };
}

function startstelle({ bestandskunden }) {
  assert.ok(Number.isSafeInteger(bestandskunden?.start) && bestandskunden.start >= 0, `der Lasttreiber bekommt eine Startstelle, war ${JSON.stringify(bestandskunden)}`);
  return bestandskunden.start % BESTANDSKUNDEN;
}

function ruecksetzenVorK6Geprueft(schritte) {
  const zurueckgesetzt = schritte.findLastIndex(([schritt]) => schritt === "zurückgesetzt");
  const vorDerMessung = schritte.slice(0, zurueckgesetzt + 2);
  assert.ok(vorDerMessung.every(([, k6Laeufe]) => k6Laeufe === 0), "nach dem Start von k6 spricht nur noch die Messung die Datenbank an");
  const namen = vorDerMessung.map(([schritt]) => schritt);
  const geoeffnet = namen.filter((schritt) => schritt.startsWith("geöffnet"));
  assert.deepEqual([...new Set(geoeffnet)].toSorted(), [`geöffnet: ${DATENBANK_ADRESSE}`, `geöffnet: ${LASTDATENBANK_ADRESSE}`], "geöffnet werden nur die normale Datenbank und hermes_last");
  assert.equal(geoeffnet.at(-1), `geöffnet: ${DATENBANK_ADRESSE}`, "zurückgesetzt wird über die normale Datenbank, nur dort hat die Rolle das Recht");
  assert.equal(namen.filter((schritt) => schritt === "geschlossen").length, geoeffnet.length, "jede Datenbankverbindung ist vor dem ersten k6-Aufruf wieder zu");
  assert.deepEqual(namen.slice(-2), ["zurückgesetzt", "geschlossen"], "die Abfragestatistik wird als letzter Datenbankschritt vor k6 zurückgesetzt");
}

for (const art of ARTEN_MIT_BESTAND) {
  test(`Lastlauf ${art} gegen Staging: vor der Last wird der Bestand einmal gezählt, und jeder k6-Aufruf bekommt genau diese Kunden`, async (t) => {
    const { k6, laufe } = stagingLauf(t, art);
    const schritte = [];
    await laufe({ oeffneDatenbank: gestellterBestand({ bereiche: BEREICHE, notiere: (schritt) => schritte.push([schritt, k6.length]) }) });
    assert.equal(schritte.filter(([schritt]) => schritt === "gezählt").length, 1, "der Bestand wird einmal gezählt, später öffnet nur noch die Messung die Datenbank");
    ruecksetzenVorK6Geprueft(schritte);
    assert.ok(k6.length > 0, "k6 startet");
    for (const konfiguration of k6) {
      assert.deepEqual(konfiguration.bestandskunden?.bereiche, BEREICHE);
      startstelle(konfiguration);
    }
  });
}

test("Lastlauf gegen Staging: k6 bekommt die Bestandskunden aus hermes_last, Kunden der normalen Datenbank ruft er nie an", async (t) => {
  const { k6, laufe } = stagingLauf(t, "last");
  const ausDemAbbild = [{ ab: 0, kunden: 3 }];
  const inDerNormalen = [{ ab: 5000, kunden: 7 }];
  await laufe({ oeffneDatenbank: async (adresse) => gestellterBestand({ bereiche: new URL(adresse).pathname === "/hermes_last" ? ausDemAbbild : inDerNormalen })(adresse) });
  assert.ok(k6.length > 0, "k6 startet");
  for (const { bestandskunden } of k6) assert.deepEqual(bestandskunden?.bereiche, ausDemAbbild);
});

async function laufeMitKundenwegen(t, { kunden, oeffneDatenbank }) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-staging-bestand-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden: [...Array(kunden).keys()], protokoll, token: "mcp-zugriff-bestand-wert", eigeneNummer: "+493012345678", zusammenfassung: "Tisch reserviert" };
  t.mock.method(process.stderr, "write", () => true);
  const { ergebnis } = await stagingLauf(t, "last").laufe({ oeffneDatenbank, fuehreAus: laufeMitDateien, k6Befehl: [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)] });
  const { anfragen } = JSON.parse(await readFile(protokoll, "utf8"));
  const emails = welt.kunden.map((nummer) => anfragen.find(({ iteration, kunde }) => iteration === nummer && kunde)?.kunde);
  return { ergebnis, emails };
}

test("Lastlauf gegen Staging: aus den Nummern 0, 1, 2, 5 und 10, Nummer 1 ohne Anruf, rufen nur 0, 2, 5 und 10 an", async (t) => {
  const db = await befuellteDatenbank(t, [
    { mandant: "e-zehn", konten: ["k6-bestand-10@last.invalid"], anrufe: 1 },
    { mandant: "d-null", konten: ["k6-bestand-0@last.invalid"], anrufe: 2 },
    { mandant: "c-eins-ohne-anruf", konten: ["k6-bestand-1@last.invalid"], anrufe: 0 },
    { mandant: "b-zwei", konten: ["k6-bestand-2@last.invalid"], anrufe: 1 },
    { mandant: "a-fuenf", konten: ["k6-bestand-5@last.invalid"], anrufe: 1 },
    { mandant: "f-fremd", konten: ["kunde@beispiel.invalid"], anrufe: 1 },
  ]);
  if (!db) return;
  const oeffneDatenbank = async () => {
    const verbindung = await verbunden(db.adresse);
    return { abfrage: statistikErlaubt, zaehleBestand: () => zaehleBestand(verbindung), schliessen: () => verbindung.end() };
  };
  const { ergebnis, emails } = await laufeMitKundenwegen(t, { kunden: 8, oeffneDatenbank });
  const nummern = emails.map((email) => Number(BESTAND_EMAIL.exec(email)?.[1] ?? assert.fail(`${email} ist kein Bestandskunde`)));
  assert.deepEqual(nummern.toSorted((links, rechts) => links - rechts), [0, 0, 2, 2, 5, 5, 10, 10]);
  assert.deepEqual(ergebnis.kundenwege, { bestandskunden: 8, neukunden: 0 });
});

test("Lastlauf gegen Staging: findet die Zählung keinen nutzbaren Bestandskunden, läuft er mit neuen Kunden, und das Ergebnis nennt null Bestandskunden", async (t) => {
  const schritte = [];
  const { ergebnis, emails } = await laufeMitKundenwegen(t, { kunden: 3, oeffneDatenbank: gestellterBestand({ bereiche: [], notiere: (schritt) => schritte.push(schritt) }) });
  assert.ok(schritte.includes("gezählt"), "der Lauf hat nach Bestandskunden gesehen");
  assert.deepEqual(emails, [0, 1, 2].map((nummer) => `k6-${START_MS}-0-kunde-${nummer}@last.invalid`));
  assert.deepEqual(ergebnis.kundenwege, { bestandskunden: 0, neukunden: 3 });
});

test("Lastlauf gegen Staging: ist die Datenbank nicht erreichbar, startet k6 nicht, und die Meldung nennt den Grund ohne Adresse und Kennwort", async (t) => {
  const { k6, laufe } = stagingLauf(t, "last");
  const meldung = await laufe({ umgebung: { ...UMGEBUNG, ART: "last", STAGING_DATENBANK_URL: UNERREICHBARE_DATENBANK } }).then(
    () => "kein Abbruch",
    (fehler) => String(fehler.message),
  );
  assert.match(meldung, /datenbank_nicht_erreichbar/);
  for (const teil of [DATENBANK_KENNWORT, "127.0.0.1", "postgres://"]) assert.ok(!meldung.includes(teil), `${teil} erscheint nicht in der Meldung`);
  assert.deepEqual(k6, []);
});

test("Lastlauf gegen Staging: scheitert die Zählung, startet k6 nicht, und die Verbindung wird trotzdem geschlossen", async (t) => {
  const { k6, laufe } = stagingLauf(t, "last");
  const schritte = [];
  const zaehlung = () => Promise.reject(new Error("datenbank_fehler"));
  await assert.rejects(laufe({ oeffneDatenbank: gestellterBestand({ zaehlung, notiere: (schritt) => schritte.push(schritt) }) }), /datenbank_fehler/);
  assert.equal(schritte.at(-1), "geschlossen");
  assert.deepEqual(k6, []);
});

test("Lastlauf grenzen gegen Staging: der Bestand wird nicht gezählt, k6 bekommt keine Bestandskunden, und die Abfragestatistik wird trotzdem vor k6 zurückgesetzt", async () => {
  const schritte = [];
  const k6 = [];
  const gestartet = new Error("k6 gestartet");
  const fuehreAus = async (_befehl, konfiguration) => {
    k6.push(konfiguration);
    throw gestartet;
  };
  const oeffneDatenbank = gestellterBestand({ bereiche: BEREICHE, notiere: (schritt) => schritte.push([schritt, k6.length]) });
  await assert.rejects(fuehreMitRenderAus({ umgebung: { ...UMGEBUNG_GRENZEN, ART: "grenzen" }, abfrage: baueGrenzAbfrage(), oeffneDatenbank, fuehreAus }), gestartet);
  assert.ok(!schritte.some(([schritt]) => schritt === "gezählt"));
  ruecksetzenVorK6Geprueft(schritte);
  assert.equal(k6[0].bestandskunden, undefined);
});

test("Stresslauf gegen Staging: jede Stufe, auch Überlast und Erholung, beginnt hinter den Bestandskunden der vorigen, und jeder Kurvenpunkt nennt die Kundenwege seiner Stufe", async (t) => {
  const { k6, laufe } = stagingLauf(t, "stress");
  const { kurve } = await laufe({ oeffneDatenbank: gestellterBestand({ bereiche: BEREICHE }) });
  let erwartet = startstelle(k6[0]);
  for (const konfiguration of k6) {
    assert.equal(startstelle(konfiguration), erwartet, `Stufe ${konfiguration.rate} macht dort weiter, wo die vorige aufgehört hat`);
    erwartet = (erwartet + kundenwegeBei(konfiguration.rate).bestandskunden) % BESTANDSKUNDEN;
  }
  assert.deepEqual(kurve.map(({ kundenwege }) => kundenwege), k6.map(({ rate }) => kundenwegeBei(rate)));
});

test("Lastlauf gegen Staging: zwei Läufe zu verschiedenen Zeiten beginnen bei verschiedenen Bestandskunden", async (t) => {
  const { k6, laufe } = stagingLauf(t, "last");
  for (const beginn of [START_MS, START_MS + SPAETER_MS]) await laufe({ jetztMs: () => beginn, oeffneDatenbank: gestellterBestand({ bereiche: BEREICHE }) });
  const [erster, zweiter] = k6.map(startstelle);
  assert.notEqual(erster, zweiter);
});

test("Lastlauf gegen Staging: k6 bekommt die Datenbankadresse nicht, obwohl der Schritt sie kennt", async (t) => {
  const vorher = process.env.STAGING_DATENBANK_URL;
  process.env.STAGING_DATENBANK_URL = DATENBANK_ADRESSE;
  t.after(() => {
    if (vorher === undefined) delete process.env.STAGING_DATENBANK_URL;
    else process.env.STAGING_DATENBANK_URL = vorher;
  });
  const { ergebnis } = await stagingLauf(t, "last").laufe({ oeffneDatenbank: gestellterBestand({ bereiche: BEREICHE }), fuehreAus: laufeMitDateien, k6Befehl: [process.execPath, K6_ATTRAPPE_UMGEBUNG] });
  assert.ok(ergebnis.umgebungsvariablen.includes("PATH"), "k6 behält die übrige Umgebung");
  assert.ok(!ergebnis.umgebungsvariablen.includes("STAGING_DATENBANK_URL"), "der Prozess k6 kennt die Datenbankadresse nicht");
});
