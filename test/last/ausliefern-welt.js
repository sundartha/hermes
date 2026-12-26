import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { baueErsatz } from "./ersatz-attrappe.js";
import { instanzenDerArt, laufend } from "./staging-soll.js";
import { starteLauf, stelleUhr, VOM_LETZTEN_LAUF } from "./staging-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

export const MINUTE_MS = 60_000;
export const ALTER_COMMIT = "f".repeat(COMMIT.length);
const NEUESTER_AUF_MASTER = "e".repeat(COMMIT.length);
export const STAGING = "hermes-staging";
export const ERSATZ_SERVER = "hermes-ersatz";
const DIENSTE = Object.freeze({ [STAGING]: STAGING_DIENST, [ERSATZ_SERVER]: "srv-ersatzerfunden1", "hermes-web-staging": "srv-weberfunden2" });
const HTTP_ANGELEGT = 201;
const BAU_MS = 3 * MINUTE_MS;
const NACHEINANDER_MS = 2 * MINUTE_MS;
const ALTE_ANTWORTET_NOCH_MS = MINUTE_MS;
const NACH_NEUSTART = Object.freeze({ fehlerquote: 0, rueckfrageAnteil: 0, gespraechMs: 1000, wartezeiten: "aus" });

function stelleRender(uhr, { unbekannt = [], ablehnung = () => undefined }) {
  const auftraege = [];
  const angenommen = (dienst) => auftraege.find((auftrag) => auftrag.dienst === dienst && auftrag.angenommen);
  const loeseAus = (dienst, { body }) => {
    const abgelehnt = ablehnung(dienst);
    auftraege.push({ dienst, commit: JSON.parse(body ?? "{}").commitId ?? NEUESTER_AUF_MASTER, um: uhr.jetzt(), angenommen: abgelehnt === undefined });
    return abgelehnt ?? Response.json({ id: "dep-erfunden", status: "created" }, { status: HTTP_ANGELEGT });
  };
  const antwort = (adresse, optionen) => {
    const { pathname, searchParams } = new URL(adresse);
    if (pathname === "/services") {
      const name = searchParams.get("name");
      const kennt = name in DIENSTE && !unbekannt.includes(name);
      return Response.json(kennt ? [{ cursor: "c1", service: { id: DIENSTE[name], name } }] : []);
    }
    const ziel = Object.keys(DIENSTE).find((name) => pathname === `/services/${DIENSTE[name]}/deploys`);
    return ziel !== undefined && optionen.method === "POST" ? loeseAus(ziel, optionen) : undefined;
  };
  return { auftraege, angenommen, antwort };
}

function instanzWechsel({ auftrag, bauMs, nacheinanderMs }, alte) {
  return alte.map((alt, stelle) => {
    const bereitUm = auftrag === undefined ? Infinity : auftrag.um + bauMs + (stelle === 0 ? 0 : stelle * nacheinanderMs);
    return { alt, neu: `${alt}-neu`, bereitUm, altEndetUm: bereitUm + ALTE_ANTWORTET_NOCH_MS };
  });
}

function stelleStaging({ uhr, render, art, vorher = {}, nachher = {}, bauMs = BAU_MS, nacheinanderMs = NACHEINANDER_MS }) {
  const wechsel = () => instanzWechsel({ auftrag: render.angenommen(STAGING), bauMs, nacheinanderMs }, instanzenDerArt(art));
  const lage = () => {
    const jetzt = uhr.jetzt();
    const jeInstanz = {};
    for (const [stelle, { alt, neu, bereitUm, altEndetUm }] of wechsel().entries()) {
      if (jetzt >= bereitUm) jeInstanz[neu] = { commit: render.angenommen(STAGING).commit, ...nachher, ...nachher.jeStelle?.[stelle] };
      if (jetzt < altEndetUm) jeInstanz[alt] = { ...vorher, ...vorher.jeStelle?.[stelle] };
    }
    return { instanzen: Object.keys(jeInstanz), jeInstanz };
  };
  return { lage, fertigUm: () => Math.max(...wechsel().map(({ altEndetUm }) => altEndetUm)) };
}

function stelleErsatzServer({ uhr, render, vorher = {}, nachher = {}, bauMs = BAU_MS, ausfallMs = 0 }) {
  const alt = baueErsatz({ ...vorher, vorher: VOM_LETZTEN_LAUF });
  let neu;
  const fertigUm = () => (render.angenommen(ERSATZ_SERVER)?.um ?? Infinity) + bauMs;
  const laeuft = () => {
    if (uhr.jetzt() < fertigUm()) return alt;
    neu ??= baueErsatz({ commit: render.angenommen(ERSATZ_SERVER).commit, ...nachher, vorher: NACH_NEUSTART });
    return neu;
  };
  const abfrage = async (adresse, optionen) => {
    if (uhr.jetzt() < fertigUm() && uhr.jetzt() >= fertigUm() - ausfallMs) throw new TypeError("fetch failed");
    return laeuft().abfrage(adresse, optionen);
  };
  return { abfrage, werte: () => laeuft().werte(), fertigUm };
}

export async function laufeMitAusliefern(t, { starte = starteLauf, art = "kurz", staging = {}, ersatz = {}, beiRender = {}, metrik, ...fall } = {}) {
  const uhr = stelleUhr();
  const render = stelleRender(uhr, beiRender);
  const stagingServer = stelleStaging({ uhr, render, art, ...staging });
  const ersatzServer = stelleErsatzServer({ uhr, render, ...ersatz });
  const { anzahl = () => stagingServer.lage().instanzen.length, dienst } = beiRender;
  const beimStart = {};
  const lauf = await starte(t, {
    ...fall,
    art,
    uhr,
    ersatz: ersatzServer.abfrage,
    staging: { lage: stagingServer.lage, metrik },
    beiRender: { dienst, antwort: render.antwort, instanzenAntwort: () => Response.json(laufend(anzahl())) },
    beiK6: () => {
      beimStart.um ??= uhr.jetzt();
      beimStart.werte ??= ersatzServer.werte();
    },
  });
  return {
    ...lauf,
    auftraege: render.auftraege,
    beimStart,
    endeUm: uhr.jetzt(),
    werteAmEnde: ersatzServer.werte(),
    stagingFertigUm: stagingServer.fertigUm(),
    ersatzFertigUm: ersatzServer.fertigUm(),
  };
}
