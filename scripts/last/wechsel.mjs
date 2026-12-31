import { abwarten, ECHTE_UHR } from "../../tools/deploy-weg/takt.mjs";
import { RENDER_API_STANDARD, standardOderLoopback } from "../../tools/deploy-weg/einstellungen.mjs";
import { renderKonto, renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { abbruch, STAGING_ADRESSE, STAGING_DIENST } from "./ziel.mjs";

const TAKT_MS = 5000;
const LOG_FRIST_MS = 300_000;
const HEALTHZ_FRIST_MS = 5000;
const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_ANGENOMMEN = 202;
const HTTP_ERFOLG_BIS = 300;
const HTTP_UNBEKANNT = 404;
const INSTANZ_LAEUFT = "RUNNING";
const LOG_SUCHE = "shutdown";
const ZEILE_SIGTERM = "[shutdown] Signal SIGTERM";
const ZEILE_ENDE = "[shutdown] Alle Schreibvorgänge abgeschlossen";
const ZEILE_GESAMTFRIST = "[shutdown] Gesamtfrist abgelaufen";

const EINGRIFFE = Object.freeze({
  neustart: Object.freeze({
    vorsilbe: "",
    ohneAusloesung: "umschalten_fehlt",
    angenommen: [HTTP_OK],
    ausloesen: (render) => render.neustarten(),
  }),
  deploy: Object.freeze({
    vorsilbe: "deploy_",
    ohneAusloesung: "deploy_ausgelassen",
    angenommen: [HTTP_ANGELEGT, HTTP_ANGENOMMEN],
    ausloesen: (render, commit) => render.ausloesen(commit),
  }),
});

export function leseRenderZugang(umgebung, renderSchluessel) {
  const renderUrl = umgebung.RENDER_API_URL || RENDER_API_STANDARD;
  if (!standardOderLoopback(RENDER_API_STANDARD)(renderUrl)) abbruch("RENDER_API_URL_unerlaubt", "RENDER_API_URL muss leer sein oder auf den eigenen Rechner zeigen.");
  return { renderUrl, renderSchluessel };
}

export const antwortText = (status) => (status === 0 ? "keine Antwort" : `HTTP ${status}`);

export async function fuehreRenderSchritt({ text, aendere }) {
  const { status } = await aendere();
  if (status >= HTTP_OK && status < HTTP_ERFOLG_BIS) return;
  abbruch("umstellen_gescheitert", `Schritt „${text}“ bei Render: ${antwortText(status)}. Prüfen, ob RENDER_API_KEY hermes-staging ändern darf und ob Render gestört ist.`);
}

export function renderNichtLesbar(status, was = "den Dienst hermes-staging") {
  return abbruch("render_nicht_lesbar", `Render gibt ${was} nicht lesbar heraus (${antwortText(status)}). Prüfen, ob RENDER_API_KEY gültig ist und ob Render gestört ist.`);
}

export async function leseRenderDienst(zugang) {
  const { status, daten } = await renderZugang({ ...zugang, serviceId: STAGING_DIENST }).dienst();
  if (status !== HTTP_OK && status !== HTTP_UNBEKANNT) renderNichtLesbar(status);
  if (daten?.serviceDetails?.url !== STAGING_ADRESSE) {
    abbruch("render_dienst_unerwartet", `Der Dienst ${STAGING_DIENST} ist bei Render nicht hermes-staging. Kennung und Adresse in scripts/last/ziel.mjs prüfen.`);
  }
  return daten;
}

export async function leseWertAmDienst(zugang, name) {
  const { status, daten } = await renderZugang({ ...zugang, serviceId: STAGING_DIENST }).wertLesen(name);
  if (status === HTTP_UNBEKANNT) return undefined;
  if (status !== HTTP_OK || typeof daten?.value !== "string") renderNichtLesbar(status, `den Wert ${name}`);
  return daten.value;
}

export function pruefeAutoDeployAus(daten) {
  if (daten.autoDeployTrigger !== "off") {
    abbruch("autodeploy_an", "Bei hermes-staging Auto-Deploy in Render abschalten, sonst wechselt der Stand mitten im Lauf.");
  }
}

export async function pruefeRenderDienst(zugang) {
  const daten = await leseRenderDienst(zugang);
  pruefeAutoDeployAus(daten);
  return { ...zugang, ownerId: daten.ownerId };
}

export async function leseInstanzen(zugang) {
  const { status, daten } = await renderZugang({ ...zugang, serviceId: STAGING_DIENST }).instanzen();
  if (status !== HTTP_OK || !Array.isArray(daten)) renderNichtLesbar(status, "die laufenden Instanzen von hermes-staging");
  return daten.filter((instanz) => (instanz?.status ?? INSTANZ_LAEUFT) === INSTANZ_LAEUFT);
}

export const laufendeInstanzen = async (zugang) => (await leseInstanzen(zugang)).map((instanz) => instanz?.id);

export const zaehleInstanzen = async (zugang) => (await laufendeInstanzen(zugang)).length;

export async function leseHealthz({ abfrage, basis }) {
  try {
    const antwort = await abfrage(`${basis}/healthz`, { redirect: "error", signal: AbortSignal.timeout(HEALTHZ_FRIST_MS) });
    return antwort.status === HTTP_OK ? await antwort.json() : undefined;
  } catch {
    return undefined;
  }
}

function leseAbschaltZeilen({ render, uhr }, abMs) {
  return renderKonto(render).logs({
    ownerId: render.ownerId,
    resource: STAGING_DIENST,
    text: LOG_SUCHE,
    startTime: new Date(abMs).toISOString(),
    endTime: new Date(uhr.jetzt()).toISOString(),
  });
}

function zeitDer(zeilen, instanz, anfang) {
  const zeile = zeilen.find(
    ({ message, labels }) => String(message).startsWith(anfang) && labels?.some(({ name, value }) => name === "instance" && value === instanz),
  );
  return zeile === undefined ? undefined : Date.parse(zeile.timestamp);
}

export async function leseBeendet({ render, uhr }, instanzen, abMs) {
  let beendet = instanzen.map((instanz) => ({ instanz, um: undefined }));
  await abwarten({ uhr, taktMs: TAKT_MS, schutzgrenzeMs: LOG_FRIST_MS }, async () => {
    const zeilen = (await leseAbschaltZeilen({ render, uhr }, abMs)) ?? [];
    beendet = beendet.map(({ instanz, um }) => ({ instanz, um: um ?? zeitDer(zeilen, instanz, ZEILE_SIGTERM) }));
    return beendet.every(({ um }) => um !== undefined) ? beendet : undefined;
  });
  return beendet;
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

async function loeseAus(wechsel, { gesehen, wechselListe }, { render, commit, uhr }) {
  const um = uhr.jetzt();
  const abgeloest = new Set(wechselListe.flatMap(({ ausloesung }) => ausloesung?.alte ?? []));
  const alte = [...gesehen.keys()].filter((instanz) => !abgeloest.has(instanz));
  const { ausloesen, angenommen } = wechsel.eingriff;
  const { status } = await ausloesen(renderZugang({ ...render, serviceId: STAGING_DIENST }), commit);
  return { um, alte, abgelehnt: !angenommen.includes(status) };
}

function umschaltSichtung({ plan, ausloesung }, neue) {
  if (ausloesung === undefined || ausloesung.abgelehnt) return undefined;
  return neue.find((um) => um >= ausloesung.um && um - ausloesung.um <= plan.umschaltenBisMs);
}

async function leseLogZeilen(wechsel, { neue }, mittel) {
  const sichtung = umschaltSichtung(wechsel, neue);
  if (sichtung === undefined || mittel.uhr.jetzt() - sichtung > LOG_FRIST_MS) return wechsel.zeilen;
  return (await leseAbschaltZeilen(mittel, wechsel.ausloesung.um)) ?? wechsel.zeilen;
}

function abschaltzeiten({ ausloesung, zeilen }) {
  return ausloesung.alte.map((instanz) => ({
    sigtermMs: zeitDer(zeilen, instanz, ZEILE_SIGTERM),
    endeMs: zeitDer(zeilen, instanz, ZEILE_GESAMTFRIST) === undefined ? zeitDer(zeilen, instanz, ZEILE_ENDE) : undefined,
  }));
}

function fehlenderBeleg(wechsel, neue) {
  const { name, eingriff, ausloesung } = wechsel;
  if (ausloesung === undefined) return eingriff.ohneAusloesung;
  if (ausloesung.abgelehnt) return `${name}_abgelehnt`;
  if (umschaltSichtung(wechsel, neue) === undefined) return `${eingriff.vorsilbe}umschalten_fehlt`;
  const zeiten = abschaltzeiten(wechsel);
  if (zeiten.length === 0 || zeiten.some(({ sigtermMs }) => sigtermMs === undefined)) return `${eingriff.vorsilbe}abschaltsignal_fehlt`;
  return zeiten.some(({ endeMs }) => endeMs === undefined) ? `${eingriff.vorsilbe}abschluss_fehlt` : undefined;
}

async function fuehreEingriffe(stand, mittel, start) {
  for (const [stelle, wechsel] of stand.wechselListe.entries()) {
    if (!wechsel.entschieden && mittel.uhr.jetzt() - start >= wechsel.plan.nachMs) {
      wechsel.entschieden = true;
      const fruehereBelegt = stand.wechselListe.slice(0, stelle).every((frueher) => fehlenderBeleg(frueher, stand.neue) === undefined);
      if (fruehereBelegt) wechsel.ausloesung = await loeseAus(wechsel, stand, mittel);
    }
    wechsel.zeilen = await leseLogZeilen(wechsel, stand, mittel);
  }
}

function imFenster(wechsel, neue, um) {
  const { plan, ausloesung } = wechsel;
  if (ausloesung === undefined || ausloesung.abgelehnt) return false;
  const bisMs = fehlenderBeleg(wechsel, neue) === undefined
    ? Math.max(...abschaltzeiten(wechsel).map(({ endeMs }) => endeMs))
    : ausloesung.um + plan.umschaltenBisMs + LOG_FRIST_MS;
  return um >= ausloesung.um && um <= bisMs;
}

function belegVon(wechsel, { gesehen, neue }) {
  const fehlt = fehlenderBeleg(wechsel, neue);
  if (fehlt !== undefined) return { fehlt };
  const zeiten = abschaltzeiten(wechsel);
  return {
    fenster: {
      umschaltenMs: Math.max(...wechsel.ausloesung.alte.map((instanz) => gesehen.get(instanz))),
      sigtermMs: Math.max(...zeiten.map(({ sigtermMs }) => sigtermMs)),
      endeMs: Math.max(...zeiten.map(({ endeMs }) => endeMs)),
      abschaltMs: Math.max(...zeiten.map(({ sigtermMs, endeMs }) => endeMs - sigtermMs)),
    },
  };
}

function befund(stand) {
  const gruende = [...stand.gruende];
  if (stand.neue.some((um) => !stand.wechselListe.some((wechsel) => imFenster(wechsel, stand.neue, um)))) gruende.push("instanz_unerwartet");
  const belege = Object.fromEntries(stand.wechselListe.map((wechsel) => [wechsel.name, belegVon(wechsel, stand)]));
  return { gruende, ...belege };
}

async function beobachte(mittel, laeuft) {
  const { plan, uhr } = mittel;
  const start = uhr.jetzt();
  const wechselListe = Object.entries(EINGRIFFE).map(([name, eingriff]) => ({ name, eingriff, plan: plan[name], zeilen: [] }));
  const stand = { gesehen: new Map(), neue: [], gruende: new Set(), wechselListe };
  while (laeuft()) {
    await sieheNach(stand, mittel);
    await fuehreEingriffe(stand, mittel, start);
    await uhr.warten(TAKT_MS);
  }
  return befund(stand);
}

export async function mitInstanzwechseln(lastlauf, { uhr = ECHTE_UHR, ...mittel }) {
  let laeuft = true;
  const last = lastlauf().finally(() => {
    laeuft = false;
  });
  const [ergebnis, wechsel] = await Promise.all([last, beobachte({ ...mittel, uhr }, () => laeuft)]);
  return { ergebnis, wechsel };
}
