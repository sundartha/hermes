import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GATE_ONLY_ROUTES, PUBLIC_ROUTES, routeKey } from "../../src/kundenkonto/eingang.ts";

const PROBE_SKRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "probe-auth.sh",
);
const TABELLE_START = "<<'TABELLE'";
const TABELLE_ENDE = "TABELLE";
const SPALTEN = 6;
const ART = Object.freeze({
  SITZUNG: "sitzung",
  OEFFENTLICH: "oeffentlich",
  STATISCH: "statisch",
  FEHLT: "fehlt",
});
const ANTWORTET = Object.freeze({
  INTERNAL: "internal",
  WEBAUTH: "webauth",
  MCPAUTH: "mcpauth",
  KEINE: "keine",
});
const SCHUTZ_STATUS = Object.freeze(["401", "403"]);
const GLEICHWERTIGE_STATUS = /^[1-5][0-9]{2}(\/[1-5][0-9]{2})*$/;
const nurSchutzStatus = (status) => status.split("/").every((einzelner) => SCHUTZ_STATUS.includes(einzelner));

function leseTabelle() {
  const zeilen = fs.readFileSync(PROBE_SKRIPT, "utf8").split("\n");
  const start = zeilen.findIndex((zeile) => zeile.includes(TABELLE_START));
  assert.ok(start >= 0, `Tabellenanfang ${TABELLE_START} nicht in ${PROBE_SKRIPT} gefunden`);
  const ende = zeilen.indexOf(TABELLE_ENDE, start + 1);
  assert.ok(ende > start, `Tabellenende '${TABELLE_ENDE}' nicht in ${PROBE_SKRIPT} gefunden`);

  return zeilen.slice(start + 1, ende).map((zeile, index) => {
    const felder = zeile.split("|");
    assert.equal(
      felder.length,
      SPALTEN,
      `Zeile ${index + 1} der Erwartungstabelle hat ${felder.length} statt ${SPALTEN} Spalten: ${zeile}`,
    );
    const [art, methode, pfad, status, antwortet] = felder;
    return {
      art,
      methode,
      pfad,
      status,
      antwortet,
      schluessel: routeKey(methode, pfad),
    };
  });
}

const TABELLE = leseTabelle();
const TABELLEN_SCHLUESSEL = new Map(TABELLE.map((zeile) => [zeile.schluessel, zeile]));
const PUBLIC_KEYS = new Set(PUBLIC_ROUTES.map((r) => routeKey(r.method, r.path)));
const GATE_ONLY_KEYS = new Set(GATE_ONLY_ROUTES.map((r) => routeKey(r.method, r.path)));

test("Probe-Tabelle: jede Zeile ist wohlgeformt und kommt genau einmal vor", () => {
  assert.ok(TABELLE.length > 0, "Die Erwartungstabelle ist leer - die Probe misst nichts.");
  assert.equal(
    TABELLEN_SCHLUESSEL.size,
    TABELLE.length,
    "Doppelte Zeilen in der Erwartungstabelle - eine davon ist tot und wird nie gepflegt.",
  );
  const unbekannteArt = TABELLE.filter((zeile) => !Object.values(ART).includes(zeile.art));
  assert.deepEqual(
    unbekannteArt.map((zeile) => `${zeile.schluessel} (${zeile.art})`),
    [],
    `Unbekannte ART. Erlaubt: ${Object.values(ART).join(", ")}.`,
  );
  const unbekannteSchicht = TABELLE.filter(
    (zeile) => !Object.values(ANTWORTET).includes(zeile.antwortet),
  );
  assert.deepEqual(
    unbekannteSchicht.map((zeile) => `${zeile.schluessel} (${zeile.antwortet})`),
    [],
    `Unbekannte antwortende Schicht. Erlaubt: ${Object.values(ANTWORTET).join(", ")}.`,
  );
  const kaputterStatus = TABELLE.filter((zeile) => !GLEICHWERTIGE_STATUS.test(zeile.status));
  assert.deepEqual(
    kaputterStatus.map((zeile) => `${zeile.schluessel} -> ${zeile.status}`),
    [],
    "Erwarteter Status ist kein HTTP-Statuscode und keine Liste davon wie 200/503.",
  );
});

test("Probe-Tabelle: jede Route aus src/kundenkonto/route-policy.ts wird auch live geprueft", () => {
  const fehlend = [...PUBLIC_KEYS, ...GATE_ONLY_KEYS].filter(
    (schluessel) => !TABELLEN_SCHLUESSEL.has(schluessel),
  );
  assert.deepEqual(
    fehlend,
    [],
    "Diese Routen stehen in src/kundenkonto/route-policy.ts, aber nicht in der Erwartungstabelle von " +
      "scripts/probe-auth.sh. Die Probe deckt die VOLLSTAENDIGE Routenliste ab " +
      "(Owner-Entscheidung 2026-08-02) - eine ungeprueft gebliebene Route ist genau die, " +
      "bei der niemand merkt, dass sie offen steht.",
  );
});

const istOeffentlich = ({ schluessel }) => PUBLIC_KEYS.has(schluessel);
const istNurAmTor = ({ schluessel }) => GATE_ONLY_KEYS.has(schluessel);

for (const { regel, verstoesst } of [
  { regel: "Eine Route aus PUBLIC_ROUTES steht als oeffentlich da", verstoesst: (zeile) => istOeffentlich(zeile) && zeile.art !== ART.OEFFENTLICH },
  { regel: "Als oeffentlich steht nur eine Route aus PUBLIC_ROUTES da", verstoesst: (zeile) => !istOeffentlich(zeile) && zeile.art === ART.OEFFENTLICH },
  { regel: "Vor einer oeffentlichen Route antwortet keine Sicherung", verstoesst: (zeile) => istOeffentlich(zeile) && zeile.antwortet !== ANTWORTET.KEINE },
  { regel: "Eine Route aus GATE_ONLY_ROUTES steht als sitzungspflichtig da", verstoesst: (zeile) => istNurAmTor(zeile) && zeile.art !== ART.SITZUNG },
  { regel: "Eine interne Route steht als sitzungspflichtig da", verstoesst: (zeile) => zeile.antwortet === ANTWORTET.INTERNAL && zeile.art !== ART.SITZUNG },
  { regel: "Vor einer sitzungspflichtigen Route antwortet eine Sicherung", verstoesst: (zeile) => zeile.art === ART.SITZUNG && zeile.antwortet === ANTWORTET.KEINE },
  { regel: "Eine Route, die es nicht geben darf, antwortet 404 ohne Sicherung", verstoesst: (zeile) => zeile.art === ART.FEHLT && (zeile.antwortet !== ANTWORTET.KEINE || zeile.status !== "404") },
]) {
  test(`Probe-Tabelle: ${regel}`, () => {
    assert.deepEqual(TABELLE.filter(verstoesst), [], "Diese Zeilen in scripts/probe-auth.sh widersprechen src/kundenkonto/route-policy.ts oder sich selbst");
  });
}

test("Probe-Tabelle: sitzungspflichtige Routen erwarten 401 oder 403, nie 404 oder 2xx", () => {
  const falsch = TABELLE.filter(
    (zeile) => zeile.art === ART.SITZUNG && !nurSchutzStatus(zeile.status),
  ).map((zeile) => `${zeile.schluessel} -> ${zeile.status}`);
  assert.deepEqual(
    falsch,
    [],
    "Fuer eine sitzungspflichtige Route ist NUR 401/403 ein Bestehen (W6). Ein erwarteter " +
      "404 wuerde eine nicht gemountete Route (guardedBoot fail-open) als Erfolg verbuchen, " +
      "ein erwarteter 2xx eine offene Tuer.",
  );
});

const INTERNE_UND_BETREIBER_ROUTEN = [
  "POST /api/calls",
  "POST /api/calls/:id/cancel",
  "GET /api/calls/:id/consult",
  "POST /api/calls/:id/consult/answer",
  "GET /api/state",
  "GET /api/calls/:id",
  "GET /api/tenant-data/export",
  "GET /api/billing/platform-costs",
  "POST /api/onboard",
  "POST /api/onboard/retry",
];

test("Probe-Tabelle: interne und Betreiber-Routen (Anrufe, Transkripte, Nummernkauf) werden live als geschuetzt geprueft", () => {
  assert.deepEqual(
    INTERNE_UND_BETREIBER_ROUTEN.filter((schluessel) => TABELLEN_SCHLUESSEL.get(schluessel)?.art !== ART.SITZUNG),
    [],
    "Diese Routen fehlen in scripts/probe-auth.sh oder gelten dort nicht als sitzungspflichtig. " +
      "Stuende eine davon live offen, merkte es die Probe nicht.",
  );
});
