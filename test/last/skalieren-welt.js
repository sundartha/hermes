import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { DATENBANK_BEI_RENDER, DATENBANK_ID, renderMetriken } from "./render-metriken.js";
import { stelleUhr, treibe } from "./render-neustart-welt.js";
import { melde } from "./ressourcen-welt.js";
import { ART_SKALIEREN, laufend, renderAntwort } from "./staging-soll.js";
import { baueStaging } from "./staging-welt.js";
import { RENDER_LOKAL, UMGEBUNG } from "./staging-zugaenge.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const MINUTE_MS = 60_000;
const STUFE_MIN = 5;
const MESSPUNKT_ALLE_S = 30;
const MESSPUNKTE = 360;
const PROZENT = 100;
const KUNDEN = [0, 1, 2];
const GEHALTEN = Object.freeze({
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  unklareAnrufstarts: 0,
  abgelehnt: 0,
  wartezeitSekunden: 3,
  verpassteStarts: 0,
  kundenwege: { bestandskunden: 500, neukunden: 1 },
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});

export const WAECHST_IN_DER_ERSTEN_STUFE = ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 3);
export const BLEIBT_BEI_ZWEI = () => 2;

const gleichbleibend = (wert) => Array.from({ length: MESSPUNKTE }, (_, nummer) => [nummer * MESSPUNKT_ALLE_S, wert]);
const verbrauch = (prozent) => ({ cpu: { einheit: "cpu", hoechstens: 1, instanzen: [gleichbleibend(prozent / PROZENT)] }, memory: { einheit: "GB", hoechstens: 1, instanzen: [gleichbleibend(0.5)] } });

async function fahreEchtenKundenweg(t, konfiguration, faelle) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-skalieren-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden: KUNDEN, faelle, protokoll, token: "mcp-zugriff-skalieren-wert", eigeneNummer: "+493012345678", zusammenfassung: "Tisch reserviert" };
  const ergebnis = await laufeMitDateien([process.execPath, K6_ATTRAPPE, JSON.stringify(welt)], konfiguration);
  return { ergebnis, anrufe: JSON.parse(await readFile(protokoll, "utf8")).anrufe };
}

export async function laufeSkalieren(t, { server = WAECHST_IN_DER_ERSTEN_STUFE, datenbankProzent = 85, k6 = () => ({}), faelle, bereiche, skalierungAntwort = () => Response.json({}), instanzenStoerung = () => undefined } = {}) {
  const gestellt = stelleUhr();
  const { uhr } = gestellt;
  const stand = { echterProzess: undefined };
  const aenderungen = [];
  const stufen = [];
  const metriken = renderMetriken({ [STAGING_DIENST]: verbrauch(70), [DATENBANK_ID]: verbrauch(datenbankProzent) });
  let abrufeInDerLast = 0;

  const instanzen = () => {
    if (stufen.length === 0) return laufend(2);
    abrufeInDerLast += 1;
    const stoerung = instanzenStoerung(abrufeInDerLast);
    if (stoerung !== undefined) return stoerung;
    return laufend(server({ stufe: stufen.length, minute: (uhr.jetzt() - stufen.at(-1).um) / MINUTE_MS }));
  };
  const render = (adresse, optionen) => {
    const { method = "GET", body } = optionen;
    const pfad = String(adresse).slice(RENDER_LOKAL.length).split("?")[0];
    if (method !== "GET") aenderungen.push({ um: uhr.jetzt(), weg: `${method} ${pfad}`, koerper: body && JSON.parse(body) });
    if (pfad.startsWith("/metrics/")) return metriken(adresse, optionen);
    if (pfad.endsWith("/autoscaling")) return skalierungAntwort();
    if (pfad.endsWith("/instances")) {
      const antwort = instanzen();
      return antwort instanceof Response ? antwort : Response.json(antwort);
    }
    return renderAntwort(adresse, { art: ART_SKALIEREN });
  };
  const staging = baueStaging({ art: ART_SKALIEREN, ersatz: baueErsatz().abfrage });
  const mitBewegung = (antworte) => async (adresse, optionen = {}) => {
    gestellt.stand.bewegung += 1;
    return antworte(adresse, optionen);
  };
  t.mock.method(globalThis, "fetch", mitBewegung(render));
  t.mock.method(process.stderr, "write", () => true);

  const fahreStufe = async (konfiguration) => {
    if (faelle === undefined) return { ergebnis: { ...GEHALTEN, ...k6(stufen.length) } };
    stand.echterProzess = fahreEchtenKundenweg(t, konfiguration, faelle);
    try {
      return await stand.echterProzess;
    } finally {
      stand.echterProzess = undefined;
    }
  };
  const fuehreAus = async (_befehl, konfiguration) => {
    const stufe = { um: uhr.jetzt(), rate: konfiguration.rate, start: konfiguration.bestandskunden?.start, aenderungenDavor: aenderungen.length };
    stufen.push(stufe);
    const { ergebnis, anrufe } = await fahreStufe(konfiguration);
    stufe.anrufe = anrufe;
    await uhr.warten(STUFE_MIN * MINUTE_MS);
    return ergebnis;
  };

  const lauf = fuehreStagingLastlaufAus({
    umgebung: { ...UMGEBUNG, ART: ART_SKALIEREN, STAGING_DATENBANK_URL: DATENBANK_BEI_RENDER },
    abfrage: mitBewegung(staging),
    oeffneDatenbank: gestellterBestand({ bereiche }),
    fuehreAus,
    uhr,
    jetztMs: uhr.jetzt,
  });
  const beendet = await treibe(lauf, gestellt, stand).then(
    (ergebnis) => ({ ergebnis }),
    (abbruch) => ({ abbruch }),
  );
  return { ...beendet, stufen, aenderungen };
}

export async function laufeBisZumErgebnis(t, fall) {
  const { ergebnis, abbruch, ...lauf } = await laufeSkalieren(t, fall);
  assert.equal(abbruch, undefined, `der Lauf „skalieren“ endet mit einem Ergebnis, brach aber ab: ${abbruch?.message}`);
  const { code, urteil, zusammenfassung: seite } = melde(ergebnis);
  return { ...lauf, code, urteil, seite, raten: lauf.stufen.map(({ rate }) => rate) };
}
