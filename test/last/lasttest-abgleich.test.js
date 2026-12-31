import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import { abgleichsblock } from "../../scripts/last/abgleich.mjs";
import { reiheNachts } from "../helpers/lasttest-reihe.js";
import { IM_KURZ, IM_LAST, missKurzUndLast, STUNDE_MS, TAG_MS, um, WEICHT_AB, zeigtKeineZahl, zeigtWerte, ZU_WENIGE, zur } from "./abgleich-welt.js";
import { anbieterReihen, DIENSTE, JETZT_MS, starteGrafana, UNERREICHBAR } from "./grafana-welt.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";
import { ZUGAENGE } from "./staging-zugaenge.js";

const FENSTER_KURZ = [["04:30", "04:35"], ["05:30", "05:35"]];
const FENSTER_LAST = [["06:00", "06:15"], ["07:00", "07:15"]];
const KURZ_VOR_ENDE = um("06:15:00");
const NACH_DEM_LAST = um("06:30:00");
const VOR_ZWEI_TAGEN = JETZT_MS - 2 * TAG_MS;
const VOR_DEM_ZEITRAUM = JETZT_MS - 7 * TAG_MS - 12 * STUNDE_MS;
const NICHT_IM_TEST = "im Test nicht gemessen";

const imTest = (vorgang, ...gruppen) => anbieterReihen({ dienst: DIENSTE.test, vorgang, aufrufe: zur(IM_LAST, ...gruppen) });
const inProduktion = (vorgang, ...gruppen) => anbieterReihen({ dienst: DIENSTE.produktion, vorgang, aufrufe: zur(VOR_ZWEI_TAGEN, ...gruppen) });
const aufInstanzen = (vorgang, anzahlen, ms) =>
  anzahlen.flatMap((anzahl, nummer) => anbieterReihen({ dienst: DIENSTE.produktion, instanz: `neu-${nummer}`, vorgang, aufrufe: zur(VOR_ZWEI_TAGEN + nummer * 3 * STUNDE_MS, [anzahl, ms]) }));
const mitAltbestand = (vorgang, anzahl) =>
  anbieterReihen({ dienst: DIENSTE.produktion, vorgang, aufrufe: [...zur(VOR_DEM_ZEITRAUM, [40, 9000]), ...zur(VOR_ZWEI_TAGEN, [anzahl, 100])], lebtBisMs: JETZT_MS });

let gemessen;
before(async () => {
  gemessen = await missKurzUndLast();
});

function mitUrteil({ hochgeladen }, urteil) {
  return { hochgeladen: Object.fromEntries(Object.entries(hochgeladen).map(([name, inhalt]) => [name, JSON.stringify({ ...JSON.parse(inhalt), urteil })])) };
}

function zeileFuer({ zeilen, text }, vorgang) {
  const passende = zeilen.filter((zeile) => zeile.text.split(/[\s|/:,()]+/).includes(vorgang));
  assert.equal(passende.length, 1, `genau eine Zeile nennt ${vorgang}: ${text}`);
  return passende[0];
}

const nenntFenster = (text, fenster) => fenster.some((zeiten) => zeiten.every((zeit) => text.includes(zeit)));
const ohneGeheimnis = ({ veroeffentlicht }, { geheim }) => {
  for (const wert of geheim) assert.ok(!veroeffentlicht.includes(wert), `${wert} steht auf der Seite oder im Protokoll`);
};

const URTEILE = [
  { fall: "in der Produktion 1500 ms und im Test 5 ms", vorgang: "p-lang", test: [[20, 5]], produktion: [[37, 1500]], werte: { test: [5, 9.5], produktion: [1500, 2425] }, abweichend: ["Durchschnitt", "p95"] },
  { fall: "in der Produktion 5 ms und im Test 1500 ms", vorgang: "t-lang", test: [[20, 1500]], produktion: [[20, 5]], werte: { test: [1500, 2425], produktion: [5, 9.5] }, abweichend: ["Durchschnitt", "p95"] },
  { fall: "genau das Doppelte im Durchschnitt", vorgang: "a-doppelt", test: [[20, 1000]], produktion: [[20, 2000]], werte: { test: [1000, 975], produktion: [2000, 2425] }, abweichend: [] },
  { fall: "mehr als das Doppelte im Durchschnitt", vorgang: "ueber-doppelt", test: [[20, 1000]], produktion: [[20, 2001]], werte: { test: [1000, 975], produktion: [2001, 2425] }, abweichend: ["Durchschnitt"] },
  { fall: "240 gegen 260 ms, nur die geschätzten p95 liegen weit auseinander", vorgang: "a-stufe-250", test: [[20, 240]], produktion: [[20, 260]], werte: { test: [240, 242.5], produktion: [260, 487.5] }, abweichend: [] },
  { fall: "990 gegen 1010 ms, nur die geschätzten p95 liegen weit auseinander", vorgang: "a-stufe-1000", test: [[20, 990]], produktion: [[20, 1010]], werte: { test: [990, 975], produktion: [1010, 2425] }, abweichend: [] },
  { fall: "ähnlicher Durchschnitt, p95 bis 250 gegen 1000 bis 2500 ms", vorgang: "p95-klar", test: [[20, 200]], produktion: [[18, 100], [2, 1200]], werte: { test: [200, 242.5], produktion: [210, 1750] }, abweichend: ["p95"] },
  { fall: "ähnlicher Durchschnitt, p95 bis 250 gegen 500 bis 1000 ms, umgekehrt", vorgang: "p95-knapp", test: [[18, 200], [2, 600]], produktion: [[20, 240]], werte: { test: [240, 750], produktion: [240, 242.5] }, abweichend: ["p95"] },
  { fall: "p95 der Produktion über der letzten Stufe, p95 im Test bis 1000 ms", vorgang: "p95-offen", test: [[20, 1000]], produktion: [[18, 600], [2, 11_000]], werte: { test: [1000, 975], produktion: [1640, "über 10000 ms"] }, abweichend: ["p95"] },
  { fall: "p95 der Produktion über der letzten Stufe, p95 im Test eine Stufe darunter", vorgang: "a-offen", test: [[20, 9000]], produktion: [[20, 11_000]], werte: { test: [9000, 9625], produktion: [11_000, "über 10000 ms"] }, abweichend: [] },
];

describe("Lasttest: nach der Reihe nacht stehen je Anbieter und Vorgang die Zeiten des Tests neben denen der Produktion aus den letzten 7 Tagen", () => {
  let grafana;
  let seite;
  let abgleich;
  before(async (t) => {
    const reihen = URTEILE.flatMap(({ vorgang, test: hier, produktion }) => [...imTest(vorgang, ...hier), ...inProduktion(vorgang, ...produktion)]);
    const fremd = URTEILE.flatMap(({ vorgang }) => anbieterReihen({ dienst: DIENSTE.fremd, vorgang, aufrufe: [...zur(VOR_ZWEI_TAGEN, [500, 60_000]), ...zur(IM_LAST, [500, 60_000])] }));
    grafana = await starteGrafana(t, [...reihen, ...fremd]);
    seite = await fasseZusammen("nacht", { ergebnisse: gemessen, grafana });
    abgleich = seite.abgleich();
  });

  for (const { fall, vorgang, werte, abweichend } of URTEILE) {
    test(`${fall}: ${abweichend.length > 0 ? `„weicht ab“ wegen ${abweichend.join(" und ")}` : "kein „weicht ab“"}, und Reihen anderer Dienste zählen nicht mit`, () => {
      const zeile = zeileFuer(abgleich, vorgang);
      zeigtWerte(zeile, werte);
      assert.equal(zeile.text.includes(WEICHT_AB), abweichend.length > 0, zeile.text);
      assert.ok(!zeile.text.includes(ZU_WENIGE), zeile.text);
      const urteil = zeile.text.replaceAll(vorgang, "");
      if (abweichend.length > 0) assert.deepEqual(["Durchschnitt", "p95"].filter((wert) => urteil.includes(wert)), abweichend, `die Zeile nennt, welcher Wert abweicht: ${zeile.text}`);
    });
  }

  test("die abweichenden Zeilen stehen oben", () => {
    const anzahl = URTEILE.filter(({ abweichend }) => abweichend.length > 0).length;
    assert.deepEqual(abgleich.zeilen.map(({ text }) => text.includes(WEICHT_AB)), URTEILE.map((_fall, stelle) => stelle < anzahl), abgleich.text);
  });

  test("der Abschnitt nennt Anbieter, Art und Zeitfenster des Tests, die 7 Tage der Produktion und p95 als Schätzung", () => {
    assert.match(zeileFuer(abgleich, "p-lang").text, /telnyx/);
    assert.match(abgleich.text, /\blast\b/);
    assert.ok(nenntFenster(abgleich.text, FENSTER_LAST), `der Test lief von 06:00 bis 06:15 UTC: ${abgleich.text}`);
    assert.match(abgleich.text, /\b7 Tage/);
    assert.match(abgleich.text, /geschätzt|Schätzung/);
  });

  test("Grafana wird nur gelesen, und weder Adresse und Token noch die Zahl der Messungen in der Produktion werden öffentlich", () => {
    assert.ok(grafana.anfragen.length > 0, "Grafana wird gefragt");
    assert.deepEqual(grafana.anfragen.filter(({ methode }) => methode !== "GET"), []);
    ohneGeheimnis(seite, grafana);
    assert.doesNotMatch(zeileFuer(abgleich, "p-lang").text, /\b37\b/);
  });
});

describe("Lasttest: der Abgleich zählt genau die Messungen im Zeitraum und urteilt erst ab 20 Messungen der Produktion", () => {
  let abgleich;
  before(async (t) => {
    const grafana = await starteGrafana(t, [
      ...["neunzehn", "zwanzig", "verteilt-19", "verteilt-20", "verteilt-25"].flatMap((vorgang) => imTest(vorgang, [20, 5])),
      ...inProduktion("neunzehn", [19, 1500]),
      ...inProduktion("zwanzig", [20, 1500]),
      ...aufInstanzen("verteilt-19", [5, 5, 5, 4], 1500),
      ...aufInstanzen("verteilt-20", [5, 5, 5, 5], 1500),
      ...aufInstanzen("verteilt-25", [5, 5, 5, 5, 5], 1500),
      ...["altbestand-19", "altbestand-20", "nur-frueher"].flatMap((vorgang) => imTest(vorgang, [20, 100])),
      ...mitAltbestand("altbestand-19", 19),
      ...mitAltbestand("altbestand-20", 20),
      ...anbieterReihen({ dienst: DIENSTE.produktion, vorgang: "nur-frueher", aufrufe: zur(VOR_DEM_ZEITRAUM, [40, 9000]), lebtBisMs: JETZT_MS }),
      ...imTest("neustart", [20, 300]),
      ...anbieterReihen({ dienst: DIENSTE.produktion, vorgang: "neustart", aufrufe: [...zur(VOR_ZWEI_TAGEN, [100, 100]), ...zur(VOR_ZWEI_TAGEN + 6 * STUNDE_MS, [30, 1000])], neustartMs: VOR_ZWEI_TAGEN + 5 * STUNDE_MS }),
      ...inProduktion("nur-produktion", [20, 1500]),
      ...anbieterReihen({ dienst: DIENSTE.test, vorgang: "vor-dem-fenster", aufrufe: zur(IM_KURZ, [20, 1500]), lebtBisMs: JETZT_MS }),
      ...inProduktion("vor-dem-fenster", [20, 1500]),
      ...imTest("nur-test", [20, 100]),
      ...anbieterReihen({ dienst: DIENSTE.test, vorgang: "am-rand", aufrufe: [...zur(IM_KURZ, [50, 9000]), ...zur(IM_LAST, [10, 100]), ...zur(KURZ_VOR_ENDE, [10, 300]), ...zur(NACH_DEM_LAST, [50, 9000])], lebtBisMs: JETZT_MS }),
      ...inProduktion("am-rand", [20, 200]),
    ]);
    abgleich = (await fasseZusammen("nacht", { ergebnisse: gemessen, grafana })).abgleich();
  });

  for (const [fall, vorgang] of [["19 Messungen", "neunzehn"], ["19 Messungen auf vier neu gestarteten Instanzen", "verteilt-19"], ["19 Messungen im Zeitraum und 40 davor", "altbestand-19"], ["40 Messungen, alle vor dem Zeitraum", "nur-frueher"], ["gar keine Messung", "nur-test"]]) {
    test(`hat die Produktion ${fall}, steht „zu wenige Messungen“ statt eines Urteils`, () => {
      const { text } = zeileFuer(abgleich, vorgang);
      assert.ok(text.includes(ZU_WENIGE) && !text.includes(WEICHT_AB), text);
      assert.doesNotMatch(text.replaceAll(vorgang, ""), /\b(19|40|59)\b/, "die Zahl der Messungen bleibt geheim");
    });
  }

  for (const [fall, vorgang] of [["20 Messungen", "zwanzig"], ["20 Messungen auf vier neu gestarteten Instanzen", "verteilt-20"], ["25 Messungen auf fünf neu gestarteten Instanzen", "verteilt-25"]]) {
    test(`hat die Produktion ${fall}, steht ein Urteil, und alle zählen`, () => {
      const zeile = zeileFuer(abgleich, vorgang);
      assert.ok(zeile.text.includes(WEICHT_AB) && !zeile.text.includes(ZU_WENIGE), zeile.text);
      zeigtWerte(zeile, { test: [5, 9.5], produktion: [1500, 2425] });
    });
  }

  test("langsame Messungen der Produktion von vor den 7 Tagen verändern die Werte nicht", () => {
    const zeile = zeileFuer(abgleich, "altbestand-20");
    zeigtWerte(zeile, { test: [100, 97.5], produktion: [100, 97.5] });
    assert.ok(!zeile.text.includes(WEICHT_AB) && !zeile.text.includes(ZU_WENIGE), zeile.text);
  });

  test("startet die Produktion auf derselben Instanz neu, zählen die Messungen davor und danach", () => {
    const zeile = zeileFuer(abgleich, "neustart");
    zeigtWerte(zeile, { test: [300, 487.5], produktion: [307.7, 891.7] });
    assert.ok(!zeile.text.includes(WEICHT_AB) && !zeile.text.includes(ZU_WENIGE), zeile.text);
  });

  test("beim Test zählen die Aufrufe bis zu seinem Ende, aber keine davor oder danach", () => {
    zeigtWerte(zeileFuer(abgleich, "am-rand"), { test: [200, 475], produktion: [200, 242.5] });
  });

  for (const [fall, vorgang] of [["nur in der Produktion vor", "nur-produktion"], ["auf Staging nur vor dem Zeitfenster des Tests vor", "vor-dem-fenster"]]) {
    test(`kommt ein Vorgang ${fall}, steht „im Test nicht gemessen“ da und nie 0 ms`, () => {
      const zeile = zeileFuer(abgleich, vorgang);
      assert.ok(zeile.text.includes(NICHT_IM_TEST) && !zeile.text.includes(WEICHT_AB), zeile.text);
      zeigtKeineZahl(zeile.test);
      zeigtWerte(zeile, { produktion: [1500, 2425] });
    });
  }

  test("kommt ein Vorgang nur im Test vor, stehen seine Werte da und bei der Produktion keine Zahl", () => {
    const zeile = zeileFuer(abgleich, "nur-test");
    zeigtWerte(zeile, { test: [100, 97.5] });
    zeigtKeineZahl(zeile.produktion);
  });
});

const EIN_VORGANG = { test: imTest("anruf-waehlen", [20, 5]), produktion: inProduktion("anruf-waehlen", [20, 1500]) };
const BEIDE_SEITEN = Object.values(EIN_VORGANG).flat();

test("Lasttest: auch der nächtliche Start gleicht mit der Produktion ab", async (t) => {
  const { lage } = await reiheNachts();
  const seite = await fasseZusammen("nacht", { start: lage, ergebnisse: gemessen, grafana: await starteGrafana(t, BEIDE_SEITEN) });
  assert.ok(zeileFuer(seite.abgleich(), "anruf-waehlen").text.includes(WEICHT_AB));
});

test("Lasttest: hat last kein Ergebnis, gilt für den Abgleich das Zeitfenster von kurz", async (t) => {
  const reihen = anbieterReihen({ dienst: DIENSTE.test, vorgang: "anruf-waehlen", aufrufe: [...zur(IM_KURZ, [20, 1500]), ...zur(IM_LAST, [20, 5])], lebtBisMs: JETZT_MS });
  const ergebnisse = { ...gemessen, last: { abbruch: "Der Lauf wurde ohne Ergebnis beendet" } };
  const seite = await fasseZusammen("nacht", { ergebnisse, ausgaenge: { last: "failure" }, grafana: await starteGrafana(t, [...reihen, ...EIN_VORGANG.produktion]) });
  const abgleich = seite.abgleich();
  const zeile = zeileFuer(abgleich, "anruf-waehlen");
  zeigtWerte(zeile, { test: [1500, 2425], produktion: [1500, 2425] });
  assert.ok(!zeile.text.includes(WEICHT_AB), zeile.text);
  assert.match(abgleich.text, /\bkurz\b/);
  assert.ok(nenntFenster(abgleich.text, FENSTER_KURZ), `kurz lief von 04:30 bis 04:35 UTC: ${abgleich.text}`);
});

test("Lasttest: nach einem Start mit voll gibt es keinen Abgleich und keine Anfrage an Grafana", async (t) => {
  const grafana = await starteGrafana(t, BEIDE_SEITEN);
  const seite = await fasseZusammen("voll", { ergebnisse: gemessen, grafana });
  assert.doesNotMatch(seite.text, /Abgleich/);
  assert.deepEqual(grafana.anfragen, []);
});

test("Lasttest: hat nach nacht keine Art ein Ergebnis, sagt die Seite, dass der Abgleich deshalb fehlt", async (t) => {
  const seite = await fasseZusammen("nacht", { ergebnisse: {}, ausgaenge: { kurz: "failure" }, grafana: await starteGrafana(t, BEIDE_SEITEN) });
  const { fehlt, zeilen } = seite.abgleich();
  assert.equal(fehlt.length, 1, seite.text);
  assert.match(fehlt[0], /Ergebnis/);
  assert.deepEqual(zeilen, []);
});

test("Lasttest: antwortet Grafana zur Produktion mit einem Fehler, sagt ein Satz, dass der Abgleich fehlt, alles andere erscheint wie sonst und nichts Geheimes wird öffentlich", async (t) => {
  const grafana = await starteGrafana(t, BEIDE_SEITEN, (frage) => (frage.includes(DIENSTE.produktion) ? { status: 500, text: JSON.stringify({ error: `${grafana.geheim.join(" ")} failed` }) } : undefined));
  const ergebnisse = { ...gemessen, last: mitUrteil(gemessen.last, { gruen: false, gruende: ["verlorene_anrufe"] }) };
  const seite = await fasseZusammen("nacht", { ergebnisse, ausgaenge: { last: "failure" }, grafana });
  const { fehlt, zeilen, text } = seite.abgleich();
  assert.equal(fehlt.length, 1, `genau ein Satz sagt, dass der Abgleich fehlt: ${text}`);
  assert.deepEqual(zeilen, []);
  assert.match(seite.zeile("kurz").urteil, /^grün/);
  assert.match(seite.zeile("last").urteil, /^rot/);
  assert.match(seite.text, /verlorene_anrufe/);
  assert.deepEqual(seite.verlauf.map(({ art }) => art), ["kurz", "last"]);
  assert.match(seite.umgebungen().serverPlan.produktion, /\w/);
  ohneGeheimnis(seite, grafana);
});

const UNLESBAR = /lesbar|lesen|liefer/i;
const NUR_PRODUKTION = { genannt: /die Produktion/, nichtGenannt: /Staging \(|für Staging/ };
const STOERUNGEN = [
  { fall: "Produktion: Grafana antwortet nicht", dienst: DIENSTE.produktion, antwort: UNERREICHBAR, ...NUR_PRODUKTION, grund: /antworten nicht/ },
  { fall: "Produktion: Grafana lehnt den Zugang ab", dienst: DIENSTE.produktion, antwort: { status: 401, text: "unauthorized" }, ...NUR_PRODUKTION, grund: UNLESBAR },
  { fall: "Produktion: Grafana antwortet mit einem Fehler", dienst: DIENSTE.produktion, antwort: { status: 500, text: "{}" }, ...NUR_PRODUKTION, grund: UNLESBAR },
  { fall: "Produktion: Grafana antwortet ohne JSON", dienst: DIENSTE.produktion, antwort: { status: 200, text: "<html>Anmeldung</html>" }, ...NUR_PRODUKTION, grund: UNLESBAR },
  { fall: "Produktion: Grafana antwortet ohne Ergebnis", dienst: DIENSTE.produktion, antwort: { status: 200, text: JSON.stringify({ status: "success" }) }, ...NUR_PRODUKTION, grund: UNLESBAR },
  { fall: "Produktion: Grafana kennt keine Reihe", dienst: DIENSTE.produktion, antwort: { status: 200, text: JSON.stringify({ status: "success", data: { result: [] } }) }, ...NUR_PRODUKTION, grund: /kein/i },
  { fall: "Test: Grafana antwortet mit einem Fehler", dienst: DIENSTE.test, antwort: { status: 500, text: "{}" }, genannt: /Staging/, nichtGenannt: /Produktion/, grund: UNLESBAR },
];

for (const { fall, dienst, antwort, genannt, nichtGenannt, grund } of STOERUNGEN) {
  test(`Lasttest, Abgleich je Anbieter. ${fall}: der Satz, dass er fehlt, nennt diese Seite und den Grund`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
    const grafana = await starteGrafana(t, BEIDE_SEITEN, (frage) => (frage.includes(dienst) ? antwort : undefined));
    const umgebung = { STAGING_METRIK_URL: grafana.adresse, STAGING_METRIK_TOKEN: ZUGAENGE.STAGING_METRIK_TOKEN };
    const block = await abgleichsblock([{ art: "last", zeitfenster: { beginnMs: um("06:00:05"), endeMs: um("06:15:05") } }], umgebung);
    const saetze = block.split("\n").filter((zeile) => zeile.startsWith("Der Abgleich der Anbieter fehlt:"));
    assert.equal(saetze.length, 1, block);
    assert.match(saetze[0], genannt);
    assert.doesNotMatch(saetze[0], nichtGenannt, "nur die betroffene Seite ist genannt");
    assert.match(saetze[0], grund);
  });
}
