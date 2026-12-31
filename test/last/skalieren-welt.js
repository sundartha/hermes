import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { DATENBANK_BEI_RENDER } from "./render-metriken.js";
import { stelleUhr, treibe } from "./render-neustart-welt.js";
import { melde } from "./ressourcen-welt.js";
import { baueSkalierRender, STUFE_MIN, WAECHST_IN_DER_ERSTEN_STUFE } from "./skalieren-render.js";
import { ART_SKALIEREN } from "./staging-soll.js";
import { baueStaging } from "./staging-welt.js";
import { UMGEBUNG } from "./staging-zugaenge.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const MINUTE_MS = 60_000;
const SCHRUMPFPHASE_MIN = 22;
const WARTENDE = 120;
const WARTENDER_ALLE_MS = 10_000;
const WARTET_MS = 16_000;
const ERSTER_WARTET_AB_MS = 120_000;
const KUNDEN = [0, 1, 2];
const ERGEBNIS_DATEI = "ergebnis.json";
export const OFFENE_VERBINDUNGEN = 42;
const MESSUNG_DER_DATENBANK = Object.freeze({
  verbindungenOffen: OFFENE_VERBINDUNGEN,
  verbindungenAktiv: 7,
  verbindungenWartend: 0,
  laengsteTransaktionS: 0,
  toteZeilen: 0,
  groesseBytes: 1_000_000,
  abgebrocheneTransaktionen: 0,
  deadlocks: 0,
  zaehltSeit: "2026-12-26",
});
const GEHALTEN = Object.freeze({
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  unklareAnrufstarts: 0,
  abgelehnt: 0,
  antworten503: 0,
  wartezeitSekunden: 3,
  verpassteStarts: 0,
  kundenwege: { bestandskunden: 500, neukunden: 1 },
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});

const LEITUNGEN = Object.freeze({ ELEVENLABS_PLAETZE: 62, ELEVENLABS_PLAETZE_RESERVE: 2, TELNYX_PLAETZE: 100, TELNYX_PLAETZE_RESERVE: 10 });

const immerWartetEiner = (abMs) =>
  Array.from({ length: WARTENDE }, (_, nummer) => {
    const von = abMs + ERSTER_WARTET_AB_MS + nummer * WARTENDER_ALLE_MS;
    return { von, bis: von + WARTET_MS };
  });

async function fahreEchtenKundenweg(t, konfiguration, { kunden = KUNDEN, faelle }) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-skalieren-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: "mcp-zugriff-skalieren-wert", eigeneNummer: "+493012345678", zusammenfassung: "Tisch reserviert" };
  const ergebnis = await laufeMitDateien([process.execPath, K6_ATTRAPPE, JSON.stringify(welt)], konfiguration);
  return { ergebnis, anrufe: JSON.parse(await readFile(protokoll, "utf8")).anrufe };
}

export async function laufeSkalieren(t, { server = WAECHST_IN_DER_ERSTEN_STUFE, datenbankProzent = 85, k6 = () => ({}), faelle, bereiche, skalierungAntwort = () => Response.json({}), instanzenStoerung, antwortetNachS, ersatzStatus = () => ({}), beimSchrumpfen = {} } = {}) {
  const gestellt = stelleUhr();
  const { uhr } = gestellt;
  const stand = { echterProzess: undefined };
  const stufen = [];
  const schrumpfphasen = [];
  const { antworte: render, aenderungen, antwortendeServer } = baueSkalierRender({ uhr, stufen, schrumpfphasen, server, datenbankProzent, skalierungAntwort, instanzenStoerung, antwortetNachS, beimSchrumpfen });
  const status = (koerper) => {
    const antwort = ersatzStatus({ stufen: stufen.length, schrumpfphasen: schrumpfphasen.length, auftraege: aenderungen.length, seitLastendeMs: uhr.jetzt() - (schrumpfphasen.at(-1)?.endeUm ?? Infinity) });
    return antwort instanceof Response ? antwort : Response.json({ ...koerper, ...antwort });
  };
  const staging = baueStaging({ art: ART_SKALIEREN, ersatz: baueErsatz({ status }).abfrage, werte: LEITUNGEN, lage: () => ({ instanzen: antwortendeServer(), jeInstanz: {} }) });
  const mitBewegung = (antworte) => async (adresse, optionen = {}) => {
    gestellt.stand.bewegung += 1;
    return antworte(adresse, optionen);
  };
  t.mock.method(globalThis, "fetch", mitBewegung(render));
  t.mock.method(process.stderr, "write", () => true);

  const fahre = async (konfiguration, echteKunden, gestelltesErgebnis) => {
    if (echteKunden === undefined) return { ergebnis: gestelltesErgebnis };
    stand.echterProzess = fahreEchtenKundenweg(t, konfiguration, echteKunden);
    try {
      return await stand.echterProzess;
    } finally {
      stand.echterProzess = undefined;
    }
  };
  const schrumpfe = async (konfiguration) => {
    const phase = { um: uhr.jetzt(), gleichzeitigeKunden: konfiguration.gleichzeitigeKunden, aenderungenDavor: aenderungen.length };
    schrumpfphasen.push(phase);
    const { ergebnis, anrufe } = await fahre(konfiguration, beimSchrumpfen.echteKunden, { ...GEHALTEN, wartendeAnrufe: immerWartetEiner(phase.um), ...beimSchrumpfen.k6 });
    Object.assign(phase, { ergebnis, anrufe });
    await uhr.warten(SCHRUMPFPHASE_MIN * MINUTE_MS);
    phase.endeUm = uhr.jetzt();
    return ergebnis;
  };
  const fuehreAus = async (_befehl, konfiguration) => {
    if (konfiguration.gleichzeitigeKunden !== undefined) return schrumpfe(konfiguration);
    const stufe = { um: uhr.jetzt(), rate: konfiguration.rate, start: konfiguration.bestandskunden?.start, aenderungenDavor: aenderungen.length };
    stufen.push(stufe);
    const { ergebnis, anrufe } = await fahre(konfiguration, faelle && { faelle }, { ...GEHALTEN, ...k6(stufen.length) });
    stufe.anrufe = anrufe;
    await uhr.warten(STUFE_MIN * MINUTE_MS);
    return ergebnis;
  };

  const lauf = fuehreStagingLastlaufAus({
    umgebung: { ...UMGEBUNG, ART: ART_SKALIEREN, STAGING_DATENBANK_URL: DATENBANK_BEI_RENDER },
    abfrage: mitBewegung(staging),
    oeffneDatenbank: gestellterBestand({ bereiche, messung: MESSUNG_DER_DATENBANK }),
    fuehreAus,
    uhr,
    jetztMs: uhr.jetzt,
  });
  const beendet = await treibe(lauf, gestellt, stand).then(
    (ergebnis) => ({ ergebnis }),
    (abbruch) => ({ abbruch }),
  );
  return { ...beendet, stufen, schrumpfphasen, aenderungen };
}

function artefaktVon(lauf) {
  const artefakt = {};
  meldeLauf(lauf, { ...UMGEBUNG, ART: ART_SKALIEREN, ERGEBNIS_DATEI }, { schreibe: (datei, text) => (artefakt[datei] = text), haengeAn: () => {}, ausgabe: () => {} });
  return artefakt;
}

export async function laufeBisZumErgebnis(t, fall) {
  const { ergebnis, abbruch, ...lauf } = await laufeSkalieren(t, fall);
  assert.equal(abbruch, undefined, `der Lauf „skalieren“ endet mit einem Ergebnis, brach aber ab: ${abbruch?.message}`);
  const { code, urteil, zusammenfassung: seite } = melde(ergebnis);
  return { ...lauf, code, urteil, seite, artefakt: artefaktVon(ergebnis), raten: lauf.stufen.map(({ rate }) => rate) };
}
