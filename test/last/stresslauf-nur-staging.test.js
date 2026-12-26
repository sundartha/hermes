import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import * as ziel from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_WEITERLEITUNG = 302;
const JETZT_MS = 1_800_000_000_000;
const ERSATZ = "https://ersatz-last.example.invalid";
const STUFEN_JE_MINUTE = Object.freeze([5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 100, 5]);
const PRODUKTION = "srv-d8m0fhflk1mc73bno570-68f8bd56b6-hb8jm";
const UMGEBUNG = Object.freeze({
  ART: "stress",
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  GITHUB_SHA: COMMIT,
  STAGING_METRIK_URL: "https://metriken.example.invalid",
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
});
const EVENTLOOP = "hermes_eventloop_delay_p99_milliseconds";
const POOL = "hermes_db_pool_waiting";
const ALTER = "hermes_queue_oldest_age_seconds";

const staging = (rest = "abc-1") => `${ziel.STAGING_DIENST}-${rest}`;
const reihen = (instance, { eventloop, pool, alter, poolAmEnde = pool }) => [
  { name: EVENTLOOP, instance, wert: eventloop },
  { name: POOL, instance, wert: pool, amEnde: poolAmEnde },
  { name: ALTER, instance, wert: alter },
];
const STAGING_WERTE = Object.freeze({ eventloop: 20, pool: 0, alter: 1 });
const PRODUKTION_WERTE = Object.freeze({ eventloop: 5000, pool: 7, alter: 900 });

const HOECHSTWERT = /^max_over_time\(max\((\w+)(?:\{([^}]*)\})?\)\[\d+s:\]\)$/;
const ENDWERT = /^max\(last_over_time\((\w+)(?:\{([^}]*)\})?\[\d+s\]\)\)$/;
const MATCHER = /(\w+)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/g;
const PRUEFE = {
  "=": (wert, soll) => wert === soll,
  "!=": (wert, soll) => wert !== soll,
  "=~": (wert, soll) => new RegExp(`^(?:${soll})$`).test(wert),
  "!~": (wert, soll) => !new RegExp(`^(?:${soll})$`).test(wert),
};

function grafanaWertetSelektorWiePrometheusAus(alleReihen, frage) {
  const endwert = frage.match(ENDWERT);
  const treffer = endwert ?? frage.match(HOECHSTWERT);
  const lies = ({ wert, amEnde = wert }) => (endwert === null ? wert : amEnde);
  if (treffer === null) return { status: HTTP_UNGUELTIG, koerper: { status: "error", error: `unlesbar: ${frage}` } };
  const [, name, selektor = ""] = treffer;
  const matcher = [...selektor.matchAll(MATCHER)].map(([, label, art, roh]) => [label, art, JSON.parse(`"${roh}"`)]);
  const passend = alleReihen.filter(
    (reihe) => reihe.name === name && matcher.every(([label, art, soll]) => PRUEFE[art](label === "instance" ? reihe.instance : "", soll)),
  );
  const result = passend.length === 0 ? [] : [{ metric: {}, value: [0, String(Math.max(...passend.map(lies)))] }];
  return { status: HTTP_OK, koerper: { status: "success", data: { resultType: "vector", result } } };
}

function aufbau(alleReihen) {
  const stand = { k6: [], fragen: [] };
  const ersatz = baueErsatz();
  const abfrage = async (url, anfrage) => {
    const adresse = new URL(url);
    if (adresse.origin === UMGEBUNG.STAGING_METRIK_URL) {
      const frage = adresse.searchParams.get("query");
      stand.fragen.push(frage);
      const { status, koerper } = grafanaWertetSelektorWiePrometheusAus(alleReihen, frage);
      return new Response(JSON.stringify(koerper), { status });
    }
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, anfrage);
    if (adresse.pathname === "/healthz") return new Response(JSON.stringify({ commit: COMMIT }), { status: HTTP_OK });
    if (adresse.pathname === "/auth/login") return new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } });
    return new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } });
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push(konfiguration);
    return {
      fehlerquoteProzent: 0.1,
      verloreneAnrufe: 0,
      wartezeitSekunden: 3,
      routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
      ...(konfiguration.belege && { anrufe: [] }),
    };
  };
  return { stand, optionen: { umgebung: UMGEBUNG, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"], jetztMs: () => JETZT_MS } };
}

const serverwerte = (kurve) => kurve.map(({ eventloopP99Ms, dbPoolWartend, warteschlangeAlterS }) => ({ eventloopP99Ms, dbPoolWartend, warteschlangeAlterS }));

test("Stresslauf: hoehere Werte einer Produktions-Instanz in derselben Grafana aendern keine Stufe, gemessen wird nur Staging", async () => {
  const { stand, optionen } = aufbau([...reihen(staging(), STAGING_WERTE), ...reihen(PRODUKTION, PRODUKTION_WERTE)]);
  const lauf = await fuehreStagingLastlaufAus(optionen);
  assert.deepEqual(stand.k6.map((konfig) => konfig.rate), STUFEN_JE_MINUTE, "ohne Staging-Engpass laeuft der Lauf alle Stufen durch");
  assert.deepEqual(
    serverwerte(lauf.kurve),
    STUFEN_JE_MINUTE.map(() => ({ eventloopP99Ms: 20, dbPoolWartend: 0, warteschlangeAlterS: 1 })),
    `jeder Punkt traegt die Staging-Werte, nicht die der Produktion; Abfragen waren z. B. ${stand.fragen[0]}`,
  );
  assert.equal(lauf.engpass, undefined, "ein Engpass der Produktion ist kein Engpass von Staging");
});

test("Stresslauf: hat eine Metrik nur Reihen der Produktion, bricht der Lauf mit metrik_unlesbar ab statt deren Wert zu nehmen", async () => {
  const ohneStagingEventloop = reihen(staging(), STAGING_WERTE).filter((reihe) => reihe.name !== EVENTLOOP);
  const { stand, optionen } = aufbau([...ohneStagingEventloop, ...reihen(PRODUKTION, PRODUKTION_WERTE)]);
  await assert.rejects(fuehreStagingLastlaufAus(optionen), /Staging-Lastlauf abgebrochen: metrik_unlesbar/);
  assert.equal(stand.k6.length, 1, "der Lauf endet nach der ersten Stufe, ohne einen Punkt mit dem Produktionswert");
});

test("Stresslauf: bei mehreren Staging-Instanzen zaehlt der hoechste Staging-Wert", async () => {
  const { optionen } = aufbau([
    ...reihen(staging("abc-1"), STAGING_WERTE),
    ...reihen(staging("abc-2"), { eventloop: 40, pool: 0, alter: 3 }),
    ...reihen(PRODUKTION, PRODUKTION_WERTE),
  ]);
  const lauf = await fuehreStagingLastlaufAus(optionen);
  assert.deepEqual(serverwerte(lauf.kurve).at(0), { eventloopP99Ms: 40, dbPoolWartend: 0, warteschlangeAlterS: 3 });
  assert.equal(lauf.kurve.length, STUFEN_JE_MINUTE.length);
});

test("Stresslauf: ein Stau der Produktion verhindert das Urteil erholt fuer Staging nicht", async () => {
  const { optionen } = aufbau([...reihen(staging(), STAGING_WERTE), ...reihen(PRODUKTION, PRODUKTION_WERTE)]);
  const lauf = await fuehreStagingLastlaufAus(optionen);
  assert.deepEqual(lauf.erholung, { erholt: true, gruende: [], anrufeOhneEndstatus: 0 });
  assert.equal(lauf.kurve.at(-1).dbPoolWartendAmEnde, STAGING_WERTE.pool);
});

test("Stresslauf: haengt am Ende nur eine von zwei Staging-Instanzen, gilt Hermes nicht als erholt", async () => {
  const { optionen } = aufbau([...reihen(staging("abc-1"), STAGING_WERTE), ...reihen(staging("abc-2"), { ...STAGING_WERTE, poolAmEnde: 2 })]);
  const lauf = await fuehreStagingLastlaufAus(optionen);
  assert.deepEqual(lauf.erholung, { erholt: false, gruende: ["db_pool_wartend"], anrufeOhneEndstatus: 0 });
});

const INSTANZEN = [
  ["Instanz des Staging-Dienstes", () => staging("x-y"), true],
  ["Dienstkennung ohne Instanz-Endung", () => `${ziel.STAGING_DIENST}`, false],
  ["Dienstkennung mit angehaengtem Zeichen", () => `${ziel.STAGING_DIENST}x-y`, false],
  ["Instanz der Produktion", () => "srv-d8m0fhflk1mc73bno570-x-y", false],
  ["Zeichen vor der Dienstkennung", () => `x${staging("x-y")}`, false],
];

for (const [name, instanz, zaehlt] of INSTANZEN) {
  test(`Stresslauf: eine Reihe mit instance = ${name} ${zaehlt ? "zaehlt" : "zaehlt nicht"}`, async () => {
    const { optionen } = aufbau(reihen(instanz(), { eventloop: 33, pool: 0, alter: 2 }));
    if (zaehlt) {
      const lauf = await fuehreStagingLastlaufAus(optionen);
      assert.deepEqual(serverwerte(lauf.kurve).at(0), { eventloopP99Ms: 33, dbPoolWartend: 0, warteschlangeAlterS: 2 });
    } else {
      await assert.rejects(fuehreStagingLastlaufAus(optionen), /Staging-Lastlauf abgebrochen: metrik_unlesbar/);
    }
  });
}

function dateien(ordner) {
  return readdirSync(join(WURZEL, ordner), { recursive: true, withFileTypes: true })
    .filter((eintrag) => eintrag.isFile())
    .map((eintrag) => relative(WURZEL, join(eintrag.parentPath, eintrag.name)));
}

test("Stresslauf: die Kennung des Staging-Dienstes ist eine Render-Dienstkennung und steht unter scripts/ und .github/ nur in scripts/last/ziel.mjs", () => {
  assert.match(String(ziel.STAGING_DIENST), /^srv-[a-z0-9]+$/, "scripts/last/ziel.mjs exportiert STAGING_DIENST als Render-Dienstkennung");
  const fundorte = [...dateien("scripts"), ...dateien(".github")].filter((pfad) => readFileSync(join(WURZEL, pfad), "utf8").includes(ziel.STAGING_DIENST));
  assert.deepEqual(fundorte, ["scripts/last/ziel.mjs"]);
});
