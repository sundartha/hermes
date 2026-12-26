import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import { IM_KURZ, IM_LAST, missKurzUndLast, STUNDE_MS, WEICHT_AB, zeigtKeineZahl, zeigtWerte, ZU_WENIGE, zur } from "./abgleich-welt.js";
import { ANBIETER_DAUER, anbieterReihen, DIENSTE, JETZT_MS, ROUTEN_DAUER, routenReihen, starteGrafana } from "./grafana-welt.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";

const ZUGLEICH = Object.freeze({ concurrency: 4 });
const vorStunden = (stunden) => JETZT_MS - stunden * STUNDE_MS;
const HEUTE_NACHT = vorStunden(9);
const VOR_DEM_ZEITRAUM = vorStunden(30);

const imTest = (aufruf, ...gruppen) => routenReihen({ dienst: DIENSTE.test, aufruf, aufrufe: zur(IM_LAST, ...gruppen) });
const inProduktion = (aufruf, ...gruppen) => routenReihen({ dienst: DIENSTE.produktion, aufruf, aufrufe: zur(HEUTE_NACHT, ...gruppen) });
const mitStatus = ({ dienst, aufruf, umMs }, jeStatus) =>
  Object.entries(jeStatus).flatMap(([statusklasse, gruppe]) => routenReihen({ dienst, aufruf, statusklasse, aufrufe: zur(umMs, gruppe) }));
const aufInstanzen = (aufruf, anzahlen, ms) =>
  anzahlen.flatMap((anzahl, nummer) => routenReihen({ dienst: DIENSTE.produktion, instanz: `neu-${nummer}`, aufruf, aufrufe: zur(vorStunden(20 - 3 * nummer), [anzahl, ms]) }));
const mitNeustart = (aufruf, davor, danach) =>
  routenReihen({ dienst: DIENSTE.produktion, aufruf, aufrufe: [...davor, ...danach], neustartMs: vorStunden(10) });

let gemessen;
before(async () => {
  gemessen = await missKurzUndLast();
});

const nennt = ({ text }, aufruf) => ` ${text.split(/[\s|]+/).join(" ")} `.includes(` ${aufruf} `);

function zeileFuer({ zeilen, text }, aufruf) {
  const passende = zeilen.filter((zeile) => nennt(zeile, aufruf));
  assert.equal(passende.length, 1, `genau eine Zeile nennt ${aufruf}: ${text}`);
  return passende[0];
}

const ROUTEN = [
  {
    fall: "in der Produktion 1500 ms, im Test 5 ms: weicht ab",
    aufruf: "POST /mcp",
    reihen: [...imTest("POST /mcp", [20, 5]), ...inProduktion("POST /mcp", [37, 1500])],
    werte: { test: [5, 9.5], produktion: [1500, 2425] },
    urteil: WEICHT_AB,
  },
  {
    fall: "GET auf denselben Pfad wie POST ist eine eigene Zeile mit eigenen Werten",
    aufruf: "GET /mcp",
    reihen: [...imTest("GET /mcp", [20, 25]), ...inProduktion("GET /mcp", [20, 25])],
    werte: { test: [25, 29.5], produktion: [25, 29.5] },
  },
  {
    fall: "ähnlicher Durchschnitt, p95 bis 250 gegen 1000 bis 2500 ms: weicht ab",
    aufruf: "POST /voice/status",
    reihen: [...imTest("POST /voice/status", [20, 200]), ...inProduktion("POST /voice/status", [18, 100], [2, 1200])],
    werte: { test: [200, 242.5], produktion: [210, 1750] },
    urteil: WEICHT_AB,
  },
  {
    fall: "240 gegen 260 ms, nur die geschätzten p95 liegen weit auseinander: kein Urteil",
    aufruf: "GET /api/calls/:id",
    reihen: [...imTest("GET /api/calls/:id", [20, 240]), ...inProduktion("GET /api/calls/:id", [20, 260])],
    werte: { test: [240, 242.5], produktion: [260, 487.5] },
  },
  {
    fall: "Aufrufe mit verschiedenen Status zählen auf beiden Seiten zusammen",
    aufruf: "POST /oauth/token",
    reihen: [
      ...mitStatus({ dienst: DIENSTE.test, aufruf: "POST /oauth/token", umMs: IM_LAST }, { "2xx": [10, 150], "5xx": [10, 250] }),
      ...mitStatus({ dienst: DIENSTE.produktion, aufruf: "POST /oauth/token", umMs: HEUTE_NACHT }, { "2xx": [10, 100], "4xx": [10, 300] }),
    ],
    werte: { test: [200, 242.5], produktion: [200, 475] },
  },
  {
    fall: "19 Messungen der Produktion sind zu wenige",
    aufruf: "GET /neunzehn",
    reihen: [...imTest("GET /neunzehn", [20, 5]), ...inProduktion("GET /neunzehn", [19, 1500])],
    werte: { test: [5, 9.5] },
    urteil: ZU_WENIGE,
  },
  {
    fall: "20 Messungen auf fünf neu gestarteten Instanzen zählen alle",
    aufruf: "GET /verteilt",
    reihen: [...imTest("GET /verteilt", [20, 5]), ...aufInstanzen("GET /verteilt", [4, 4, 4, 4, 4], 1500)],
    werte: { test: [5, 9.5], produktion: [1500, 2425] },
    urteil: WEICHT_AB,
  },
  {
    fall: "Messungen der Produktion von vor mehr als 24 Stunden zählen nicht",
    aufruf: "GET /altbestand",
    reihen: [
      ...imTest("GET /altbestand", [20, 100]),
      ...routenReihen({ dienst: DIENSTE.produktion, aufruf: "GET /altbestand", aufrufe: [...zur(VOR_DEM_ZEITRAUM, [40, 9000]), ...zur(HEUTE_NACHT, [20, 100])] }),
    ],
    werte: { test: [100, 97.5], produktion: [100, 97.5] },
  },
  {
    fall: "gab es alle Messungen der Produktion vor mehr als 24 Stunden, sind es zu wenige",
    aufruf: "GET /nur-frueher",
    reihen: [
      ...imTest("GET /nur-frueher", [20, 100]),
      ...routenReihen({ dienst: DIENSTE.produktion, aufruf: "GET /nur-frueher", aufrufe: zur(VOR_DEM_ZEITRAUM, [40, 100]), lebtBisMs: JETZT_MS }),
    ],
    werte: { test: [100, 97.5] },
    urteil: ZU_WENIGE,
  },
  {
    fall: "startet die Produktion auf derselben Instanz neu, zählen die Messungen davor und danach",
    aufruf: "GET /neustart",
    reihen: [...imTest("GET /neustart", [20, 300]), ...mitNeustart("GET /neustart", zur(vorStunden(20), [100, 100]), zur(HEUTE_NACHT, [30, 1000]))],
    werte: { test: [300, 487.5], produktion: [307.7, 891.7] },
  },
  {
    fall: "startet eine lange laufende Instanz im Zeitraum neu, zählen ihre Messungen danach",
    aufruf: "GET /neustart-alt",
    reihen: [...imTest("GET /neustart-alt", [20, 200]), ...mitNeustart("GET /neustart-alt", zur(VOR_DEM_ZEITRAUM, [40, 9000]), zur(HEUTE_NACHT, [20, 200]))],
    werte: { test: [200, 242.5], produktion: [200, 242.5] },
  },
  {
    fall: "kennt die Produktion die Route nicht, sind es zu wenige",
    aufruf: "GET /nur-test",
    reihen: imTest("GET /nur-test", [20, 100]),
    werte: { test: [100, 97.5] },
    urteil: ZU_WENIGE,
  },
];
const NICHT_AUFGERUFEN = [
  { fall: "nur in der Produktion vorkommt, etwa von einem fremden Suchprogramm", aufruf: "GET /wp-login.php", reihen: inProduktion("GET /wp-login.php", [500, 5]) },
  {
    fall: "auf Staging nur vor dem Zeitfenster des Tests aufgerufen wurde",
    aufruf: "GET /vor-dem-fenster",
    reihen: [...routenReihen({ dienst: DIENSTE.test, aufruf: "GET /vor-dem-fenster", aufrufe: zur(IM_KURZ, [20, 5]), lebtBisMs: JETZT_MS }), ...inProduktion("GET /vor-dem-fenster", [20, 1500])],
  },
];
const VON_FREMDEM_DIENST = ROUTEN.flatMap(({ aufruf }) => routenReihen({ dienst: DIENSTE.fremd, aufruf, aufrufe: [...zur(HEUTE_NACHT, [500, 60_000]), ...zur(IM_LAST, [500, 60_000])] }));
const EIN_VORGANG = [
  ...anbieterReihen({ dienst: DIENSTE.test, vorgang: "anruf-waehlen", aufrufe: zur(IM_LAST, [20, 5]) }),
  ...anbieterReihen({ dienst: DIENSTE.produktion, vorgang: "anruf-waehlen", aufrufe: zur(HEUTE_NACHT, [20, 1500]) }),
];

describe("Lasttest: nach der Reihe nacht stehen je Route die Zeiten des Tests neben denen der Produktion aus den letzten 24 Stunden", () => {
  let abgleich;
  before(async (t) => {
    const grafana = await starteGrafana(t, [...[...ROUTEN, ...NICHT_AUFGERUFEN].flatMap(({ reihen }) => reihen), ...VON_FREMDEM_DIENST, ...EIN_VORGANG]);
    abgleich = (await fasseZusammen("nacht", { ergebnisse: gemessen, grafana })).abgleich("routen");
  });

  for (const { fall, aufruf, werte, urteil } of ROUTEN) {
    test(`${aufruf}: ${fall}`, () => {
      const zeile = zeileFuer(abgleich, aufruf);
      zeigtWerte(zeile, werte);
      if (werte.produktion === undefined) zeigtKeineZahl(zeile.produktion);
      assert.deepEqual([WEICHT_AB, ZU_WENIGE].filter((wort) => zeile.text.includes(wort)), [urteil].filter(Boolean), zeile.text);
    });
  }

  for (const { fall, aufruf } of NICHT_AUFGERUFEN) {
    test(`eine Route, die ${fall}, steht nicht da`, () => {
      assert.ok(abgleich.zeilen.length > 0, `die Tabelle der Routen steht da: ${abgleich.text}`);
      assert.ok(!nennt(abgleich, aufruf), abgleich.text);
    });
  }

  test("die abweichenden Routen stehen oben", () => {
    const abweichend = ROUTEN.filter(({ urteil }) => urteil === WEICHT_AB).length;
    assert.deepEqual(abgleich.zeilen.map(({ text }) => text.includes(WEICHT_AB)), ROUTEN.map((_route, stelle) => stelle < abweichend), abgleich.text);
  });

  test("der Abschnitt nennt die 24 Stunden der Produktion, aber nicht die Zahl ihrer Messungen", () => {
    assert.match(abgleich.text, /\b24 Stunden/);
    assert.doesNotMatch(zeileFuer(abgleich, "POST /mcp").text, /\b37\b/);
  });
});

const EINE_ROUTE = [...imTest("POST /mcp", [20, 5]), ...inProduktion("POST /mcp", [20, 1500])];
const TEILE = {
  routen: { name: "der Routen", metrik: ROUTEN_DAUER, zeile: "POST /mcp" },
  anbieter: { name: "der Anbieter", metrik: ANBIETER_DAUER, zeile: "telnyx anruf-waehlen" },
};

describe("Lasttest: lässt sich nur einer der beiden Abgleiche nicht lesen, fehlt nur er, und der andere steht da", ZUGLEICH, () => {
  for (const [gestoert, heil] of [["routen", "anbieter"], ["anbieter", "routen"]]) {
    for (const [seitenname, dienst, genannt] of [["die Produktion", DIENSTE.produktion, /Produktion/], ["das Zeitfenster des Tests", DIENSTE.test, /Staging|\bTest/]]) {
      test(`Grafana scheitert an den Zeiten ${TEILE[gestoert].name} für ${seitenname}`, async (t) => {
        const scheitert = (frage) => (frage.includes(TEILE[gestoert].metrik) && frage.includes(dienst) ? { status: 500, text: "{}" } : undefined);
        const seite = await fasseZusammen("nacht", { ergebnisse: gemessen, grafana: await starteGrafana(t, [...EINE_ROUTE, ...EIN_VORGANG], scheitert) });
        const [fehlend, vorhanden] = [seite.abgleich(gestoert), seite.abgleich(heil)];
        assert.equal(fehlend.fehlt.length, 1, `genau ein Satz sagt, dass der Abgleich ${TEILE[gestoert].name} fehlt: ${fehlend.text}`);
        const [satz] = fehlend.fehlt;
        assert.match(satz.slice(satz.indexOf("fehlt")), genannt);
        assert.deepEqual(fehlend.zeilen, []);
        assert.deepEqual(vorhanden.fehlt, []);
        const { text } = zeileFuer(vorhanden, TEILE[heil].zeile);
        assert.ok(text.includes(WEICHT_AB), text);
      });
    }
  }
});
