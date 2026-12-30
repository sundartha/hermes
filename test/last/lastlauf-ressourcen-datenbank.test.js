import assert from "node:assert/strict";
import { test } from "node:test";

import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { DATENBANK_ADRESSE, DATENBANK_KENNWORT } from "./bestand-adressen.js";
import { gestellterBestand, MESSUNG, verbunden } from "./bestand-welt.js";
import { DATENBANK_BEI_RENDER, DATENBANK_ID, renderMetriken, stelleRender } from "./render-metriken.js";
import { GRUEN, istNichtGemessen, laufe, nenntZahl, ressourcenTabelle, ruhe, TAKT_MS, teil } from "./ressourcen-welt.js";

const { hostname: RECHNER, username: NUTZER } = new URL(DATENBANK_ADRESSE);
const IM_TAKT = ["verbindungenOffen", "verbindungenAktiv", "verbindungenWartend", "laengsteTransaktionS", "toteZeilen", "groesseBytes"];
const ZAEHLER = ["abgebrocheneTransaktionen", "deadlocks"];
const ABLESUNGEN = 5;
const HOECHSTENS_LAENGER_MS = 12_000;
const UHR_SCHRITT_MS = 100;
const CACHE_DATEI_VON_POSTGRES_BYTES = 200_000;
const OFFEN_S = 1.2;
const LANGSAME_ABFRAGE = "SELECT pg_sleep(30)";
const LANGSAME_LAEUFT = `(SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query = '${LANGSAME_ABFRAGE}')`;
const WARTENDE = "(SELECT count(*) FROM pg_locks WHERE NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database()))";
const ALTER_DER_TRANSAKTION_S = "extract(epoch FROM clock_timestamp() - now())";
const NOTBREMSE = Object.freeze({ timeout: 20_000 });
const MINUTE_MS = 60_000;
const RUHIG_BEI_RENDER = { einheit: "cpu", hoechstens: 1, instanzen: [[[10, 0.5]]] };
const GRUENES_URTEIL = Object.freeze({ gruen: true, gruende: [] });

const haengt = (stand, _weiter, bis = new Promise(() => {})) => {
  const vorbei = () => stand.haenger.delete(bis);
  stand.haenger.add(bis);
  bis.then(vorbei, vorbei);
  return bis;
};
const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

function messzugang(t, adresse, stoerung = {}) {
  const stand = { unterwegs: 0, haenger: new Set(), geoeffnet: 0, geschlossen: 0, abfragen: 0, adressen: new Set() };
  const verbindungen = [];
  t.after(() => Promise.allSettled(verbindungen.map((verbindung) => verbindung.end())));
  let gezaehlt = false;
  let vorabFertig = false;
  const vorab = gestellterBestand({
    notiere: (schritt) => {
      if (schritt === "gezählt") gezaehlt = true;
      if (schritt === "zurückgesetzt") vorabFertig = gezaehlt;
    },
  });
  const verfolge = async (arbeit) => {
    stand.unterwegs += 1;
    try {
      return await arbeit();
    } finally {
      stand.unterwegs -= 1;
    }
  };
  const gestoert = (schritt, sonst) => verfolge(() => (stoerung[schritt] ?? ((_stand, weiter) => weiter()))(stand, sonst));
  const oeffneMessung = async () => {
    const verbindung = await verbunden(adresse);
    verbindung.on("error", () => undefined);
    verbindungen.push(verbindung);
    stand.geoeffnet += 1;
    const nummer = stand.geoeffnet;
    return {
      abfrage: (text, werte) => {
        if (!MESSUNG.test(text)) return verfolge(() => verbindung.query(text, werte));
        stand.abfragen += 1;
        stand.verbindung = nummer;
        return gestoert("abfrage", (stattdessen) => (stattdessen === undefined ? verbindung.query(text, werte) : verbindung.query(stattdessen)));
      },
      schliessen: () =>
        gestoert("schliessen", async () => {
          stand.geschlossen += 1;
          await verbindung.end();
        }),
    };
  };
  const oeffneDatenbank = async (ziel) => {
    if (vorabFertig) stand.adressen.add(ziel);
    return vorabFertig ? gestoert("oeffnen", oeffneMessung) : vorab(ziel);
  };
  const arbeitet = () => stand.unterwegs > stand.haenger.size;
  const beruhigt = async () => {
    do {
      while (arbeitet()) await naechsteRunde();
      await ruhe();
    } while (arbeitet());
  };
  return { stand, optionen: { oeffneDatenbank, beruhigt } };
}

async function mitAnderen(adresse, anzahl, arbeit) {
  const verbindungen = [];
  try {
    for (let nummer = 0; nummer < anzahl; nummer += 1) verbindungen.push(await verbunden(adresse));
    return await arbeit(...verbindungen);
  } finally {
    await Promise.all(verbindungen.map((verbindung) => verbindung.end()));
  }
}

const brichAb = (adresse, anzahl) =>
  mitAnderen(adresse, 1, async (verbindung) => {
    for (let nummer = 0; nummer < anzahl; nummer += 1) await verbindung.query("BEGIN; SELECT 1; ROLLBACK");
  });

const verklemme = (adresse) =>
  mitAnderen(adresse, 2, async (links, rechts) => {
    await links.query("BEGIN; LOCK TABLE eins");
    await rechts.query("BEGIN; LOCK TABLE zwei");
    const ausgaenge = await Promise.allSettled([
      links.query("LOCK TABLE zwei").finally(() => links.query("COMMIT")),
      rechts.query("LOCK TABLE eins").finally(() => rechts.query("COMMIT")),
    ]);
    assert.deepEqual(ausgaenge.map(({ reason }) => reason?.code).filter(Boolean), ["40P01"], "genau eine der beiden Transaktionen scheitert am Deadlock");
  });

async function lies(verbindung, ausdruck) {
  const { rows } = await verbindung.query(`SELECT ${ausdruck} AS wert`);
  return Number(rows[0].wert);
}

async function mitTabellen(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  await mitAnderen(db.adresse, 1, (verbindung) =>
    verbindung.query("CREATE TABLE eins (id int) WITH (autovacuum_enabled = false); CREATE TABLE zwei (id int) WITH (autovacuum_enabled = false)"),
  );
  return db.adresse;
}

const inJederAblesung = (wert) => ({ durchschnitt: wert, hoechst: wert, messungen: ABLESUNGEN });

function nichtsGemessen(datenbank, namen = [...IM_TAKT, ...ZAEHLER]) {
  for (const name of namen) istNichtGemessen(datenbank[name], name);
}

function ohneZugangsdaten(ausgabe) {
  for (const angabe of [DATENBANK_ADRESSE, RECHNER, DATENBANK_KENNWORT, `${NUTZER}@`, `"${NUTZER}"`]) assert.ok(!ausgabe.includes(angabe), `${angabe} erscheint in einer Ausgabe`);
}

test("Lastlauf Datenbank: wartet eine Verbindung waehrend zwei von fuenf Ablesungen auf eine Sperre, nennen Ergebnis und Tabelle sie als wartend und aktiv", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  stelleRender(t, renderMetriken({ [DATENBANK_ID]: { cpu: RUHIG_BEI_RENDER, memory: RUHIG_BEI_RENDER } }));
  const { stand, optionen } = messzugang(t, adresse);
  await mitAnderen(adresse, 3, async (sperrt, wartet) => {
    let wartende;
    const waehrend = async ({ takt }) => {
      if (takt === 1) {
        await sperrt.query("BEGIN; LOCK TABLE eins");
        wartende = wartet.query("LOCK TABLE eins; SELECT 1");
        while ((await lies(sperrt, WARTENDE)) === 0) await naechsteRunde();
      }
      if (takt === 3) {
        await sperrt.query("COMMIT");
        await wartende;
      }
    };
    const lauf = await laufe(t, { ...optionen, waehrend, dauerMs: MINUTE_MS, umgebung: { STAGING_DATENBANK_URL: DATENBANK_BEI_RENDER } });
    const datenbank = teil(lauf, "datenbank");
    const zweiVonFuenf = { durchschnitt: 0.4, hoechst: 1, messungen: ABLESUNGEN };
    assert.deepEqual(datenbank.verbindungenWartend, zweiVonFuenf);
    assert.deepEqual(datenbank.verbindungenAktiv, zweiVonFuenf, "nur die wartende Verbindung arbeitet, die Messung zaehlt sich nicht mit");
    assert.deepEqual(datenbank.verbindungenOffen, inJederAblesung(3), "die Messung zaehlt sich nicht mit");
    const zeile = ressourcenTabelle(lauf.zusammenfassung).datenbank();
    nenntZahl(zeile.auslastung, 3);
    nenntZahl(zeile.stau, 1);
    for (const zelle of Object.values(zeile)) assert.doesNotMatch(zelle, /nicht gemessen|undefined|NaN/);
  });
  assert.deepEqual([...stand.adressen], [DATENBANK_BEI_RENDER.replace(/\/hermes$/, "/hermes_last")], "gemessen wird an hermes_last, der Datenbank des Laufs");
  assert.equal(stand.geschlossen, stand.geoeffnet, "nach dem Lauf ist keine Verbindung der Messung mehr offen");
});

test("Lastlauf Datenbank: in einer ruhigen Datenbank sind wartende Verbindungen, laengste Transaktion, Abbrueche und Deadlocks 0 und nicht ungemessen, auch wenn dieselbe Rolle in einer anderen Datenbank arbeitet", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  const lauf = await mitVerbindung(adresseFuer(adresse, verwaltung.pathname.slice(1) || "postgres"), async (woanders) => {
    await woanders.query("BEGIN; SELECT 1");
    return laufe(t, messzugang(t, adresse).optionen);
  });
  const datenbank = teil(lauf, "datenbank");
  for (const name of ["verbindungenOffen", "verbindungenAktiv", "verbindungenWartend", "laengsteTransaktionS"]) assert.deepEqual(datenbank[name], inJederAblesung(0), name);
  for (const name of [...ZAEHLER, "gescheiterteAblesungen"]) assert.deepEqual(datenbank[name], { wert: 0 }, name);
  assert.deepEqual([lauf.ergebnis.gueltig, lauf.urteil], [true, GRUENES_URTEIL]);
});

test("Lastlauf Datenbank: eine Transaktion, die offen bleibt und nichts tut, zaehlt als laengste Transaktion in Sekunden", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  await mitAnderen(adresse, 2, async (alte, junge) => {
    const waehrend = async ({ takt }) => {
      if (takt !== 1) return;
      await alte.query("BEGIN; SELECT 1");
      await alte.query(`SELECT pg_sleep(${OFFEN_S})`);
      await junge.query("BEGIN; SELECT 1");
    };
    const { laengsteTransaktionS } = teil(await laufe(t, { ...messzugang(t, adresse).optionen, waehrend }), "datenbank");
    const hoechstens = Math.ceil(await lies(alte, ALTER_DER_TRANSAKTION_S));
    const { hoechst } = laengsteTransaktionS;
    assert.ok(hoechst >= Math.floor(OFFEN_S) && hoechst <= hoechstens, `die aeltere Transaktion war zwischen ${OFFEN_S} und ${hoechstens} s offen, gemessen: ${hoechst}`);
  });
});

test("Lastlauf Datenbank: tote Zeilen zaehlen ueber alle Tabellen, und die Groesse ist die der Datenbank", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  await mitAnderen(adresse, 1, (verbindung) =>
    verbindung.query("INSERT INTO eins SELECT generate_series(1, 30); INSERT INTO zwei SELECT generate_series(1, 20)").then(() => verbindung.query("DELETE FROM eins; DELETE FROM zwei WHERE id <= 12")),
  );
  const groesse = () => mitAnderen(adresse, 1, (verbindung) => lies(verbindung, "pg_database_size(current_database())"));
  const vorher = await groesse();
  const { toteZeilen, groesseBytes } = teil(await laufe(t, messzugang(t, adresse).optionen), "datenbank");
  const nachher = await groesse();
  assert.deepEqual(toteZeilen, inJederAblesung(42));
  assert.equal(groesseBytes.messungen, ABLESUNGEN);
  for (const wert of [groesseBytes.durchschnitt, groesseBytes.hoechst]) {
    const [mindestens, hoechstens] = [vorher - CACHE_DATEI_VON_POSTGRES_BYTES, nachher + CACHE_DATEI_VON_POSTGRES_BYTES];
    assert.ok(wert >= mindestens && wert <= hoechstens, `${wert} liegt zwischen ${mindestens} und ${hoechstens} Bytes`);
  }
});

test("Lastlauf Datenbank: abgebrochene Transaktionen und Deadlocks zaehlen nur, wenn sie waehrend des Laufs geschehen, und stehen in der Tabelle als Fehler", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  await brichAb(adresse, 2);
  await verklemme(adresse);
  const waehrend = async ({ takt }) => {
    if (takt === 1) await brichAb(adresse, 6);
    if (takt === 2) await verklemme(adresse);
  };
  const lauf = await laufe(t, { ...messzugang(t, adresse).optionen, waehrend });
  const datenbank = teil(lauf, "datenbank");
  assert.deepEqual(datenbank.deadlocks, { wert: 1 });
  assert.deepEqual(datenbank.abgebrocheneTransaktionen, { wert: 7 }, "sechs von Hand und die am Deadlock gescheiterte");
  const { fehler } = ressourcenTabelle(lauf.zusammenfassung).datenbank();
  nenntZahl(fehler, 7);
  nenntZahl(fehler, 1);
  assert.deepEqual([lauf.ergebnis.gueltig, lauf.urteil], [true, GRUENES_URTEIL], "die Werte der Datenbank aendern weder Gueltigkeit noch Urteil");
});

test("Lastlauf Datenbank: beginnt die Statistik der Datenbank im Lauf von vorn, ist die Zahl der Abbrueche nicht gemessen statt negativ", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  await brichAb(adresse, 5);
  const alsVerwaltung = adresseFuer(process.env[POSTGRES_VARIABLE], new URL(adresse).pathname.slice(1));
  const waehrend = async ({ takt }) => {
    if (takt === 2) await mitVerbindung(alsVerwaltung, (verwaltung) => verwaltung.query("SELECT pg_stat_reset()"));
  };
  const { abgebrocheneTransaktionen } = teil(await laufe(t, { ...messzugang(t, adresse).optionen, waehrend }), "datenbank");
  istNichtGemessen(abgebrocheneTransaktionen, "abgebrocheneTransaktionen");
});

test("Stresslauf Datenbank: jeder Kurvenpunkt zaehlt nur die Abbrueche seiner eigenen Stufe", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  const lauf = await laufe(t, {
    ...messzugang(t, adresse).optionen,
    art: "stress",
    waehrend: async ({ k6Starts, takt }) => {
      if (k6Starts === 2 && takt === 1) await brichAb(adresse, 4);
    },
    k6: ({ rate }) => ({ ...GRUEN, fehlerquoteProzent: rate === 10 ? 0.7 : 0.1 }),
  });
  assert.deepEqual(
    lauf.kurve.map(({ anrufeJeMinute, ressourcen }) => [anrufeJeMinute, ressourcen.datenbank?.abgebrocheneTransaktionen]),
    [[5, { wert: 0 }], [10, { wert: 4 }], [10, { wert: 0 }], [5, { wert: 0 }]],
  );
});

const treiberfehler = (code) => Object.assign(new Error(`connect ${code} ${RECHNER}:5432, Nutzer "${NUTZER}", Kennwort ${DATENBANK_KENNWORT}, ${DATENBANK_ADRESSE}`), { code });

test("Lastlauf Datenbank: bricht die Verbindung mitten im Lauf ab, misst die naechste Ablesung ueber eine neue weiter, und die gelungenen Werte bleiben", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  let takt = 0;
  let getrennt;
  const abfrage = ({ verbindung }, weiter) => {
    if (takt === 2) getrennt ??= verbindung;
    if (verbindung === getrennt) throw treiberfehler("ECONNRESET");
    return weiter();
  };
  const waehrend = async (stand) => {
    takt = stand.takt;
    if (takt === 3) await brichAb(adresse, 2);
  };
  const lauf = await laufe(t, { ...messzugang(t, adresse, { abfrage }).optionen, waehrend });
  const datenbank = teil(lauf, "datenbank");
  assert.deepEqual(datenbank.verbindungenOffen, { durchschnitt: 0, hoechst: 0, messungen: ABLESUNGEN - 1 });
  assert.deepEqual(datenbank.abgebrocheneTransaktionen, { wert: 2 });
  assert.deepEqual(datenbank.gescheiterteAblesungen, { wert: 1 });
  assert.deepEqual(lauf.urteil, GRUENES_URTEIL);
});

for (const [name, scheitert, gescheitert] of [
  ["am Ende des Laufs nicht mehr", ({ takt }) => takt >= 2, 3],
  ["am Anfang des Laufs noch nicht", ({ takt }) => takt === 0, 1],
]) {
  test(`Lastlauf Datenbank: antwortet die Datenbank ${name}, sind Abbrueche und Deadlocks nicht gemessen statt zu niedrig, und Ergebnis und Tabelle nennen die gescheiterten Ablesungen`, async (t) => {
    const adresse = await mitTabellen(t);
    if (!adresse) return;
    let lage = { takt: 0 };
    const abfrage = async (_stand, weiter) => {
      if (!scheitert(lage)) return weiter();
      await brichAb(adresse, 1);
      throw treiberfehler("ETIMEDOUT");
    };
    const waehrend = ({ takt }) => {
      lage = { takt };
    };
    const lauf = await laufe(t, { ...messzugang(t, adresse, { abfrage }).optionen, waehrend });
    const datenbank = teil(lauf, "datenbank");
    nichtsGemessen(datenbank, ZAEHLER);
    for (const zaehler of ZAEHLER) assert.equal(datenbank[zaehler].nichtGemessen, "datenbank_nicht_erreichbar", zaehler);
    assert.deepEqual(datenbank.verbindungenOffen, { durchschnitt: 0, hoechst: 0, messungen: ABLESUNGEN - gescheitert }, "die gelungenen Ablesungen bleiben");
    assert.deepEqual(datenbank.gescheiterteAblesungen, { wert: gescheitert });
    nenntZahl(ressourcenTabelle(lauf.zusammenfassung).datenbank().fehler, gescheitert);
    assert.deepEqual([lauf.ergebnis.gueltig, lauf.urteil], [true, GRUENES_URTEIL]);
  });
}

test("Lastlauf Datenbank: laeuft eine zu langsame Abfrage der Messung auf dem Server weiter, zaehlt die naechste Ablesung sie nicht als Verbindung oder Transaktion der Anwendung", NOTBREMSE, async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  await mitAnderen(adresse, 1, async (anwendung) => {
    const abfrage = (stand, weiter) => (stand.abfragen === 2 ? haengt(stand, weiter, weiter(LANGSAME_ABFRAGE)) : weiter());
    const waehrend = async ({ takt }) => {
      if (takt === 2) while ((await lies(anwendung, LANGSAME_LAEUFT)) === 0 && !t.signal.aborted) await naechsteRunde();
    };
    const fristLaeuftZwischenDenTaktenAb = [{ ms: TAKT_MS }, { ms: TAKT_MS / 2 }, { ms: TAKT_MS / 2 }];
    const datenbank = teil(await laufe(t, { ...messzugang(t, adresse, { abfrage }).optionen, waehrend, abschnitte: fristLaeuftZwischenDenTaktenAb }), "datenbank");
    const inDenDreiGelungenen = (wert) => ({ durchschnitt: wert, hoechst: wert, messungen: 3 });
    assert.deepEqual(datenbank.verbindungenOffen, inDenDreiGelungenen(1), "nur die Verbindung der Anwendung ist offen");
    assert.deepEqual(datenbank.verbindungenAktiv, inDenDreiGelungenen(0), "die Anwendung arbeitet nicht");
    assert.deepEqual(datenbank.laengsteTransaktionS, inDenDreiGelungenen(0), "die Anwendung hat keine Transaktion offen");
    assert.deepEqual(datenbank.gescheiterteAblesungen, { wert: 1 });
  });
});

for (const [name, schritt, code] of [
  ["nimmt die Datenbank keine Verbindung an", "oeffnen", "ECONNREFUSED"],
  ["lehnt die Datenbank die Anmeldung ab", "oeffnen", "28P01"],
  ["scheitert jede Abfrage", "abfrage", "42501"],
]) {
  test(`Lastlauf Datenbank: ${name}, endet der Lauf mit seinem Urteil, nennt einen festen Grund und verraet keine Zugangsdaten`, async (t) => {
    const adresse = await mitTabellen(t);
    if (!adresse) return;
    const gesagt = [];
    for (const kanal of ["log", "error", "warn"]) t.mock.method(console, kanal, (...teile) => gesagt.push(teile.map(String).join(" ")));
    const lauf = await laufe(t, messzugang(t, adresse, { [schritt]: () => Promise.reject(treiberfehler(code)) }).optionen);
    const datenbank = teil(lauf, "datenbank");
    nichtsGemessen(datenbank);
    assert.deepEqual(datenbank.gescheiterteAblesungen, { wert: ABLESUNGEN });
    assert.deepEqual([lauf.ergebnis.gueltig, lauf.urteil, lauf.code], [true, GRUENES_URTEIL, 0]);
    const { nichtGemessen } = datenbank.verbindungenOffen;
    assert.match(nichtGemessen, /^datenbank_(nicht_erreichbar|fehler)$/);
    for (const zelle of Object.values(ressourcenTabelle(lauf.zusammenfassung).datenbank())) assert.ok(zelle.includes(`nicht gemessen (${nichtGemessen})`), `die Zelle nennt den Grund, war: ${zelle}`);
    ohneZugangsdaten([lauf.ausgabe, ...gesagt].join("\n"));
  });
}

const nachDerErsten = (stand, weiter) => (stand.abfragen > 1 ? haengt(stand) : weiter());
const HAENGER = [
  ["schon beim Verbinden", { oeffnen: haengt }, (datenbank) => nichtsGemessen(datenbank)],
  [
    "nach der ersten Ablesung ganz",
    { abfrage: nachDerErsten, schliessen: haengt, oeffnen: (stand, weiter) => (stand.geoeffnet > 0 ? haengt(stand) : weiter()) },
    (datenbank) => {
      assert.deepEqual(datenbank.verbindungenOffen, { durchschnitt: 0, hoechst: 0, messungen: 1 });
      nichtsGemessen(datenbank, ZAEHLER);
    },
  ],
  ["nur beim Schliessen", { schliessen: haengt }, (datenbank) => assert.deepEqual(datenbank.deadlocks, { wert: 0 })],
];

async function laufeMitHaenger(t, { stand, optionen }) {
  let k6Fertig = false;
  let lauf;
  const k6 = () => {
    k6Fertig = true;
    return GRUEN;
  };
  const gestartet = laufe(t, { ...optionen, abschnitte: [], k6 }).then((ergebnis) => (lauf = ergebnis));
  while (!k6Fertig && !t.signal.aborted) await naechsteRunde();
  for (let vergangenMs = 0; lauf === undefined && !t.signal.aborted; ) {
    if (vergangenMs < HOECHSTENS_LAENGER_MS && stand.haenger.size > 0) {
      vergangenMs += UHR_SCHRITT_MS;
      t.mock.timers.tick(UHR_SCHRITT_MS);
    }
    await naechsteRunde();
  }
  return gestartet;
}

for (const [name, stoerung, pruefe] of HAENGER) {
  test(`Lastlauf Datenbank: haengt die Datenbank ${name}, startet k6 trotzdem, und der Lauf endet hoechstens etwa 10 s nach k6 mit seinem Urteil`, NOTBREMSE, async (t) => {
    const adresse = await mitTabellen(t);
    if (!adresse) return;
    const { stand, optionen } = messzugang(t, adresse, stoerung);
    const beruhigt = stoerung.oeffnen === haengt ? ruhe : optionen.beruhigt;
    const lauf = await laufeMitHaenger(t, { stand, optionen: { ...optionen, beruhigt } });
    pruefe(teil(lauf, "datenbank"));
    assert.deepEqual([lauf.urteil, lauf.code], [GRUENES_URTEIL, 0]);
  });
}

test("Lastlauf Datenbank: kommt eine Verbindung der Messung erst nach dem Lauf zustande, wird sie wieder geschlossen", NOTBREMSE, async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  let antworte;
  const spaet = new Promise((weiter) => (antworte = weiter));
  const oeffnen = (stand, weiter) => haengt(stand, weiter, spaet).then(weiter);
  const { stand, optionen } = messzugang(t, adresse, { oeffnen });
  nichtsGemessen(teil(await laufeMitHaenger(t, { stand, optionen: { ...optionen, beruhigt: ruhe } }), "datenbank"));
  assert.equal(stand.geoeffnet, 0, "waehrend des Laufs kam keine Verbindung zustande");
  antworte();
  await optionen.beruhigt();
  assert.ok(stand.geoeffnet > 0, "die Datenbank hat nach dem Lauf doch noch geantwortet");
  assert.equal(stand.geschlossen, stand.geoeffnet, "keine Verbindung der Messung bleibt offen");
});

test("Lastlauf Datenbank: scheitert k6, meldet der Lauf dessen Fehler, und die Verbindung der Messung ist wieder geschlossen", async (t) => {
  const adresse = await mitTabellen(t);
  if (!adresse) return;
  const { stand, optionen } = messzugang(t, adresse);
  const k6 = () => Promise.reject(new Error("k6 abgebrochen"));
  await assert.rejects(laufe(t, { ...optionen, k6 }), /k6 abgebrochen/);
  await optionen.beruhigt();
  assert.ok(stand.geoeffnet > 0, "waehrend k6 lief, wurde gemessen");
  assert.equal(stand.geschlossen, stand.geoeffnet, "keine Verbindung der Messung bleibt offen");
});
