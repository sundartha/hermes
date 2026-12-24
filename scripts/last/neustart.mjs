import { ECHTE_UHR } from "../../tools/deploy-weg/takt.mjs";
import { RENDER_API_STANDARD, standardOderLoopback } from "../../tools/deploy-weg/einstellungen.mjs";
import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { abbruch } from "./stress.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "./ziel.mjs";

const TAKT_MS = 5000;
const LOG_FRIST_MS = 300_000;
const HEALTHZ_FRIST_MS = 5000;
const HTTP_OK = 200;
const LOG_SUCHE = "shutdown";
const ZEILE_SIGTERM = "[shutdown] Signal SIGTERM";
const ZEILE_ENDE = "[shutdown] Finaler Store-Flush abgeschlossen";

export function leseRenderZugang(umgebung) {
  const renderSchluessel = (umgebung.RENDER_API_KEY ?? "").trim();
  if (renderSchluessel === "") abbruch("RENDER_API_KEY_fehlt");
  const renderUrl = umgebung.RENDER_API_URL || RENDER_API_STANDARD;
  if (!standardOderLoopback(RENDER_API_STANDARD)(renderUrl)) abbruch("RENDER_API_URL_unerlaubt");
  return { renderUrl, renderSchluessel };
}

export async function pruefeRenderDienst(zugang) {
  const { status, daten } = await renderZugang({ ...zugang, serviceId: STAGING_DIENST }).dienst();
  if (status !== HTTP_OK || daten?.serviceDetails?.url !== STAGING_ADRESSE) abbruch("render_dienst_unerwartet");
  if (daten.autoDeployTrigger !== "off") abbruch("autodeploy_an");
  return { ...zugang, ownerId: daten.ownerId };
}

async function leseHealthz({ abfrage, basis }) {
  try {
    const antwort = await abfrage(`${basis}/healthz`, { redirect: "error", signal: AbortSignal.timeout(HEALTHZ_FRIST_MS) });
    return antwort.status === HTTP_OK ? await antwort.json() : undefined;
  } catch {
    return undefined;
  }
}

function zeitDer(zeilen, instanz, anfang) {
  const zeile = zeilen.find(
    ({ message, labels }) => String(message).startsWith(anfang) && labels?.some(({ name, value }) => name === "instance" && value === instanz),
  );
  return zeile === undefined ? undefined : Date.parse(zeile.timestamp);
}

async function sieheNach({ gesehen, neue, gruende }, { abfrage, basis, commit, uhr }) {
  const antwort = await leseHealthz({ abfrage, basis });
  if (typeof antwort?.instanz !== "string") return;
  const um = uhr.jetzt();
  if (antwort.commit !== commit) gruende.add("stand_gewechselt");
  if (gesehen.size > 0 && !gesehen.has(antwort.instanz)) neue.push(um);
  gesehen.delete(antwort.instanz);
  gesehen.set(antwort.instanz, um);
}

async function loeseNeustartAus({ gesehen }, { render, uhr }) {
  const um = uhr.jetzt();
  const alte = [...gesehen.keys()].at(-1);
  const { status } = await renderZugang({ ...render, serviceId: STAGING_DIENST }).neustarten();
  return { um, alte, abgelehnt: status !== HTTP_OK };
}

function umschaltSichtung({ ausloesung, neue }, plan) {
  if (ausloesung === undefined || ausloesung.abgelehnt) return undefined;
  return neue.find((um) => um >= ausloesung.um && um - ausloesung.um <= plan.umschaltenBisMs);
}

async function leseAbschaltzeiten(stand, { plan, render, uhr }) {
  const sichtung = umschaltSichtung(stand, plan);
  if (sichtung === undefined || stand.zeiten.endeMs !== undefined || uhr.jetzt() - sichtung > LOG_FRIST_MS) return stand.zeiten;
  const zeilen = await renderKonto(render).logs({
    ownerId: render.ownerId,
    resource: STAGING_DIENST,
    text: LOG_SUCHE,
    startTime: new Date(stand.ausloesung.um).toISOString(),
    endTime: new Date(uhr.jetzt()).toISOString(),
  });
  if (zeilen === null) return stand.zeiten;
  const { alte } = stand.ausloesung;
  return { sigtermMs: zeitDer(zeilen, alte, ZEILE_SIGTERM), endeMs: zeitDer(zeilen, alte, ZEILE_ENDE) };
}

function fehlenderBeleg(stand, plan) {
  if (stand.ausloesung?.abgelehnt) return "neustart_abgelehnt";
  if (umschaltSichtung(stand, plan) === undefined) return "umschalten_fehlt";
  if (stand.zeiten.sigtermMs === undefined) return "abschaltsignal_fehlt";
  return stand.zeiten.endeMs === undefined ? "abschluss_fehlt" : undefined;
}

function imFenster({ ausloesung, zeiten }, plan, um) {
  if (ausloesung === undefined || ausloesung.abgelehnt) return false;
  return um >= ausloesung.um && um <= (zeiten.endeMs ?? ausloesung.um + plan.umschaltenBisMs + LOG_FRIST_MS);
}

function befund(stand, plan) {
  const gruende = [...stand.gruende];
  if (stand.neue.some((um) => !imFenster(stand, plan, um))) gruende.push("instanz_unerwartet");
  const fehlt = fehlenderBeleg(stand, plan);
  if (fehlt !== undefined) return { gruende: [...gruende, fehlt] };
  const fenster = { umschaltenMs: stand.gesehen.get(stand.ausloesung.alte), ...stand.zeiten };
  return { gruende, fenster };
}

async function beobachte(mittel, laeuft) {
  const { plan, uhr } = mittel;
  const start = uhr.jetzt();
  const stand = { gesehen: new Map(), neue: [], gruende: new Set(), ausloesung: undefined, zeiten: {} };
  while (laeuft()) {
    await sieheNach(stand, mittel);
    if (stand.ausloesung === undefined && uhr.jetzt() - start >= plan.nachMs) stand.ausloesung = await loeseNeustartAus(stand, mittel);
    stand.zeiten = await leseAbschaltzeiten(stand, mittel);
    await uhr.warten(TAKT_MS);
  }
  return befund(stand, plan);
}

export async function mitNeustart(lastlauf, { uhr = ECHTE_UHR, ...mittel }) {
  let laeuft = true;
  const last = lastlauf().finally(() => {
    laeuft = false;
  });
  const [ergebnis, neustart] = await Promise.all([last, beobachte({ ...mittel, uhr }, () => laeuft)]);
  return { ergebnis, neustart };
}
