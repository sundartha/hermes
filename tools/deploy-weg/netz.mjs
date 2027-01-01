import { Abbruch, COMMIT_MUSTER } from "./ausgabe.mjs";
import { minuten } from "./takt.mjs";

const ANFRAGE_FRIST_MS = 15000;
const JSON_TYP = "application/json";
const FORMULAR_TYP = "application/x-www-form-urlencoded";
const GITHUB_TYP = "application/vnd.github+json";
const GITHUB_VERSION = "2022-11-28";
const KENNUNG = "hermes-deploy-weg";
const MCP_TYP = "application/json, text/event-stream";
const HTTP_OK = 200;
const STATUS_FRIST_MS = 5000;
const STOERUNG_STUFEN = Object.freeze(["minor", "major", "critical"]);
const KEINE_ANTWORT = 0;
const DEPLOY_PFAD = "/deploys";
const HEALTHZ_PFAD = "/healthz";
const ANRUFPAUSE_PFAD = "/intern/anrufpause";
const STATUS_PFAD = "/intern/status";
const LISTE_GROESSE = 20;
const DIENST_ID = /^srv-[a-z0-9]{1,60}$/;
const GRUPPEN_ID = /^evg-[a-z0-9]{1,60}$/;
export const DATENBANK_ID = /^dpg-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EREIGNIS_GROESSE = "100";
const LOG_GROESSE = "100";
const LOG_SEITEN_HOECHSTENS = 50;
const MESSWERT_AUFLOESUNG_S = "30";
const TOOLS_LIST = Object.freeze({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

function datenAus(text) {
  try {
    return text === "" ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function inhaltsTyp(koerper, formular) {
  if (formular !== undefined) return { "content-type": FORMULAR_TYP };
  return koerper === undefined ? {} : { "content-type": JSON_TYP };
}

export async function anfrage(
  url,
  { methode = "GET", kopf = {}, koerper, formular, fristMs = ANFRAGE_FRIST_MS } = {},
) {
  const headers = { accept: JSON_TYP, "user-agent": KENNUNG, ...kopf, ...inhaltsTyp(koerper, formular) };
  try {
    const antwort = await fetch(url, {
      method: methode,
      headers,
      body: formular ?? (koerper === undefined ? undefined : JSON.stringify(koerper)),
      redirect: "error",
      signal: AbortSignal.timeout(fristMs),
    });
    const typ = antwort.headers.get("content-type") ?? "";
    return { status: antwort.status, typ, daten: datenAus(await antwort.text()) };
  } catch {
    return { status: KEINE_ANTWORT, typ: "", daten: null };
  }
}

async function anbieterGestoert({ name, url }) {
  const { status, daten } = await anfrage(url, { fristMs: STATUS_FRIST_MS });
  const stufe = daten?.status?.indicator;
  return status === HTTP_OK && STOERUNG_STUFEN.includes(stufe) ? [name] : [];
}

export async function anbieterStoerungen(anbieter) {
  const gestoert = await Promise.all(anbieter.map(anbieterGestoert));
  return gestoert.flat();
}

function wachAntwort({ status, typ, daten }) {
  const commit = daten?.commit;
  return (
    status === HTTP_OK &&
    typ.startsWith(JSON_TYP) &&
    typeof commit === "string" &&
    COMMIT_MUSTER.test(commit)
  );
}

async function wachPruefen(url, { uhr, fristMs }) {
  const vorher = uhr.jetzt();
  const wach = wachAntwort(await anfrage(url, { fristMs }));
  return { wach, dauer: uhr.jetzt() - vorher };
}

export async function aufwecken(basisUrl, { uhr, takte, grenzeMs }) {
  const start = uhr.jetzt();
  const grenze = Math.min(takte.schutzgrenzeMs, grenzeMs);
  const url = basisUrl + HEALTHZ_PFAD;
  for (let runde = 0; ; runde += 1) {
    const vergangen = uhr.jetzt() - start;
    if (vergangen >= grenze) return { schutzgrenze: true, minuten: minuten(vergangen) };
    const fristMs = Math.min(takte.fristMs, grenze - vergangen);
    const { wach, dauer } = await wachPruefen(url, { uhr, fristMs });
    if (wach) return { frischGeweckt: runde > 0 || dauer > takte.frischAbMs };
    const rest = grenze - (uhr.jetzt() - start);
    if (rest > 0) await uhr.warten(Math.min(takte.taktMs, rest));
  }
}

export function githubZugang({ githubUrl, githubToken, repository }) {
  const kopf = {
    authorization: "Bearer " + githubToken,
    accept: GITHUB_TYP,
    "x-github-api-version": GITHUB_VERSION,
  };
  const basis = githubUrl + "/repos/" + repository;
  return Object.freeze({
    repository,
    lesen: (pfad) => anfrage(basis + pfad, { kopf }),
    senden: ({ methode, pfad, koerper }) => anfrage(basis + pfad, { methode, kopf, koerper }),
  });
}

function ereignisFilter(seit) {
  const filter = new URLSearchParams({
    type: "deploy_started",
    startTime: seit,
    limit: EREIGNIS_GROESSE,
  });
  return "/events?" + filter.toString();
}

export function renderZugang({ renderUrl, renderSchluessel, serviceId }) {
  const kopf = { authorization: "Bearer " + renderSchluessel };
  const dienst = renderUrl + "/services/" + encodeURIComponent(serviceId);
  const basis = dienst + DEPLOY_PFAD;
  const einzeln = (id) => basis + "/" + encodeURIComponent(id);
  const wert = (name) => dienst + "/env-vars/" + encodeURIComponent(name);
  return Object.freeze({
    ausloesen: (commit) => anfrage(basis, { methode: "POST", kopf, koerper: { commitId: commit } }),
    liste: () => anfrage(basis + "?limit=" + LISTE_GROESSE, { kopf }),
    lesen: (id) => anfrage(einzeln(id), { kopf }),
    abbrechen: (id) => anfrage(einzeln(id) + "/cancel", { methode: "POST", kopf }),
    dienst: () => anfrage(dienst, { kopf }),
    instanzen: () => anfrage(dienst + "/instances", { kopf }),
    neustarten: () => anfrage(dienst + "/restart", { methode: "POST", kopf }),
    dienstAendern: (koerper) => anfrage(dienst, { methode: "PATCH", kopf, koerper }),
    wertLesen: (name) => anfrage(wert(name), { kopf }),
    wertSetzen: (name, value) => anfrage(wert(name), { methode: "PUT", kopf, koerper: { value } }),
    wertEntfernen: (name) => anfrage(wert(name), { methode: "DELETE", kopf }),
    instanzenSetzen: (numInstances) =>
      anfrage(dienst + "/scale", { methode: "POST", kopf, koerper: { numInstances } }),
    skalierungSetzen: (koerper) => anfrage(dienst + "/autoscaling", { methode: "PUT", kopf, koerper }),
    skalierungEntfernen: () => anfrage(dienst + "/autoscaling", { methode: "DELETE", kopf }),
    zurueckrollen: (deployId) =>
      anfrage(dienst + "/rollback", { methode: "POST", kopf, koerper: { deployId } }),
    ereignisse: (seit) => anfrage(dienst + ereignisFilter(seit), { kopf }),
  });
}

function einzigerTreffer(daten, { art, name, id }) {
  const treffer = daten.map((eintrag) => eintrag?.[art]).filter((einer) => einer?.name === name);
  return treffer.length === 1 && id.test(treffer[0].id ?? "") ? treffer[0] : null;
}

export function renderKonto({ renderUrl, renderSchluessel }) {
  const kopf = { authorization: "Bearer " + renderSchluessel };
  const verknuepfung = (gruppe, serviceId) =>
    renderUrl + "/env-groups/" + encodeURIComponent(gruppe) + "/services/" + encodeURIComponent(serviceId);
  const sucheNamen = async (pfad, { art, name, id }) => {
    const filter = new URLSearchParams({ name, limit: String(LISTE_GROESSE) });
    const { status, daten } = await anfrage(renderUrl + pfad + "?" + filter.toString(), { kopf });
    if (status !== HTTP_OK || !Array.isArray(daten)) return { status, lesbar: false, treffer: null };
    return { status, lesbar: true, treffer: einzigerTreffer(daten, { art, name, id }) };
  };
  return Object.freeze({
    async dienstId(name) {
      const { treffer } = await sucheNamen("/services", { art: "service", name, id: DIENST_ID });
      return treffer?.id ?? null;
    },
    async gruppe(name) {
      const { treffer, ...antwort } = await sucheNamen("/env-groups", { art: "envGroup", name, id: GRUPPEN_ID });
      return { ...antwort, gruppe: treffer };
    },
    datenbank: (id) => anfrage(renderUrl + "/postgres/" + encodeURIComponent(id), { kopf }),
    async datenbankNamens(name) {
      const { treffer, ...antwort } = await sucheNamen("/postgres", { art: "postgres", name, id: DATENBANK_ID });
      return { ...antwort, datenbank: treffer };
    },
    gruppeVerknuepfen: (gruppe, serviceId) => anfrage(verknuepfung(gruppe, serviceId), { methode: "POST", kopf }),
    gruppeLoesen: (gruppe, serviceId) => anfrage(verknuepfung(gruppe, serviceId), { methode: "DELETE", kopf }),
    async logs({ ownerId, resource, text, startTime, endTime }) {
      const zeilen = [];
      let ausschnitt = { startTime, endTime };
      for (let seite = 0; seite < LOG_SEITEN_HOECHSTENS; seite += 1) {
        const filter = new URLSearchParams({ ownerId, resource, text, ...ausschnitt, direction: "forward", limit: LOG_GROESSE });
        const { status, daten } = await anfrage(renderUrl + "/logs?" + filter.toString(), { kopf });
        if (status !== HTTP_OK || !Array.isArray(daten?.logs)) return null;
        zeilen.push(...daten.logs);
        if (daten.hasMore !== true) return zeilen;
        ausschnitt = { startTime: daten.nextStartTime, endTime: daten.nextEndTime };
      }
      return null;
    },
    messwerte(groesse, { resource, startTime, endTime }) {
      const filter = new URLSearchParams({ resource, startTime, endTime, resolutionSeconds: MESSWERT_AUFLOESUNG_S });
      return anfrage(renderUrl + "/metrics/" + groesse + "?" + filter.toString(), { kopf });
    },
  });
}

export async function renderDienste(einstellungen, { namen, schritt }) {
  const konto = renderKonto(einstellungen);
  const dienste = [];
  for (const name of namen) {
    const serviceId = await konto.dienstId(name);
    if (serviceId === null) throw new Abbruch(schritt);
    dienste.push({ name, render: renderZugang({ ...einstellungen, serviceId }) });
  }
  return dienste;
}

function zaehler(wert) {
  return Number.isInteger(wert) ? wert : 0;
}

function fruehwarnungsZaehler(daten) {
  return {
    webhooksAbgewiesen: zaehler(daten?.webhooksAbgewiesen),
    anrufeUeberHoechstdauer: zaehler(daten?.anrufeUeberHoechstdauer),
  };
}

export function hermesZugang(basisUrl, deployToken = null) {
  const internKopf = { authorization: "Bearer " + deployToken, "cache-control": "no-store" };
  return Object.freeze({
    async commit() {
      const { status, daten } = await anfrage(basisUrl + HEALTHZ_PFAD);
      return status === HTTP_OK && typeof daten?.commit === "string" ? daten.commit : null;
    },
    async abgewieseneWebhooks() {
      const { daten } = await anfrage(basisUrl + HEALTHZ_PFAD);
      return {
        instanz: typeof daten?.instanz === "string" ? daten.instanz : "",
        abgewiesen: zaehler(daten?.webhooksAbgewiesen),
      };
    },
    aufwecken: (optionen) => aufwecken(basisUrl, optionen),
    async wachhalten() {
      await anfrage(basisUrl + HEALTHZ_PFAD);
    },
    anrufpauseLesen: () => anfrage(basisUrl + ANRUFPAUSE_PFAD, { kopf: internKopf }),
    anrufpauseSetzen: (an) =>
      anfrage(basisUrl + ANRUFPAUSE_PFAD, { methode: "POST", kopf: internKopf, koerper: { an } }),
    async webhook({ pfad, formular, kopf }) {
      const { status } = await anfrage(basisUrl + pfad, { methode: "POST", kopf, formular });
      return status;
    },
    async betriebsstatus(statusToken) {
      const kopf = { authorization: "Bearer " + statusToken, "cache-control": "no-store" };
      const { status, daten } = await anfrage(basisUrl + STATUS_PFAD, { kopf });
      const gesund = status === HTTP_OK && daten?.datenbank === true;
      return {
        status,
        gesund,
        commit: typeof daten?.commit === "string" ? daten.commit : null,
        telnyxSchluessel: status === HTTP_OK && daten?.telnyxSignaturSchluessel === "ok",
        ...fruehwarnungsZaehler(daten),
      };
    },
    async mcpOhneAnmeldung() {
      const kopf = { accept: MCP_TYP };
      const optionen = { methode: "POST", kopf, koerper: TOOLS_LIST };
      const { status } = await anfrage(basisUrl + "/mcp", optionen);
      return status;
    },
  });
}
