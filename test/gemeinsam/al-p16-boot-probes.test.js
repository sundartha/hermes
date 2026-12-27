import test from "node:test";
import assert from "node:assert/strict";
import { capabilityProbeLines } from "../../src/boot.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ANBIETER_SCHLUESSEL = "exa-al-p16-darf-nirgends-auftauchen";
const ZEITGRENZE_MS = 120_000;
const AUFBEWAHRUNG_TAGE = 23;

const ALLES_AUS = {
  tenancy: { precallBriefingEnabled: false, consultEnabled: false, assistantContextEnabled: false },
  research: { researchEnabled: false, exaApiKey: "" },
  privacy: { evidenceRetentionDays: 0 },
};

const FUNKTIONEN = [
  { schalter: "PRECALL_BRIEFING_ENABLED", bereich: "tenancy", an: { precallBriefingEnabled: true } },
  { schalter: "RESEARCH_ENABLED", bereich: "research", an: { researchEnabled: true } },
  { schalter: "EXA_API_KEY", bereich: "research", an: { exaApiKey: ANBIETER_SCHLUESSEL } },
  { schalter: "CONSULT_ENABLED", bereich: "tenancy", an: { consultEnabled: true } },
  { schalter: "EVIDENCE_RETENTION_DAYS", bereich: "privacy", an: { evidenceRetentionDays: AUFBEWAHRUNG_TAGE } },
];

function meldungZu(zeilen, schalter) {
  const treffer = zeilen.filter((zeile) => new RegExp(`\\b${schalter}\\b`).test(zeile));
  assert.equal(treffer.length, 1, `Der Start meldet ${schalter} in genau einer Zeile:\n${zeilen.join("\n")}`);
  return treffer[0];
}

const istAktiv = (zeile) => /\baktiv\b/i.test(zeile);

const gemeldeterStand = (zeilen) => Object.fromEntries(FUNKTIONEN.map(({ schalter }) => [schalter, istAktiv(meldungZu(zeilen, schalter))]));

const nurAktiv = (aktiver) => Object.fromEntries(FUNKTIONEN.map(({ schalter }) => [schalter, schalter === aktiver]));

test("Sind alle Funktionen abgeschaltet, meldet der Start keine als aktiv", () => {
  assert.deepEqual(gemeldeterStand(capabilityProbeLines(ALLES_AUS)), nurAktiv(null));
});

for (const { schalter, bereich, an } of FUNKTIONEN) {
  test(`Ist nur ${schalter} gesetzt, meldet der Start genau diese Funktion als aktiv`, () => {
    const zeilen = capabilityProbeLines({ ...ALLES_AUS, [bereich]: { ...ALLES_AUS[bereich], ...an } });
    assert.deepEqual(gemeldeterStand(zeilen), nurAktiv(schalter));
  });
}

test("Die Meldung selbst enthält den Recherche-Schlüssel nicht, auch ohne die Logmaske", () => {
  const zeilen = capabilityProbeLines({ ...ALLES_AUS, research: { researchEnabled: true, exaApiKey: ANBIETER_SCHLUESSEL } });
  assert.ok(!zeilen.join("\n").includes(ANBIETER_SCHLUESSEL), "der Schlüssel steht in einer Meldung");
});

test("Werden Zitate aufbewahrt, nennt der Start die Zahl der Tage", () => {
  const zeilen = capabilityProbeLines({ ...ALLES_AUS, privacy: { evidenceRetentionDays: AUFBEWAHRUNG_TAGE } });
  assert.match(meldungZu(zeilen, "EVIDENCE_RETENTION_DAYS"), new RegExp(`\\b${AUFBEWAHRUNG_TAGE}\\b`));
});

test("Mit gesetztem Recherche-Schlüssel meldet der Start das Nachschlagen als aktiv, und der Schlüssel steht in keiner Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { EXA_API_KEY: ANBIETER_SCHLUESSEL } });
  t.after(() => srv.stop());
  await srv.warteBis(t, () => FUNKTIONEN.every(({ schalter }) => srv.stdout.includes(schalter)));
  assert.deepEqual(gemeldeterStand(srv.stdout.split("\n")), nurAktiv("EXA_API_KEY"));
  assert.ok(!srv.stdout.includes(ANBIETER_SCHLUESSEL), "der Schlüssel steht im Startprotokoll");
});
