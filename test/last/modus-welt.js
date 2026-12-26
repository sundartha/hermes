import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { env, execPath } from "node:process";
import { json as leseJson } from "node:stream/consumers";

import { parse } from "yaml";

import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { RENDER_SCHLUESSEL_BEISPIEL, TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const PROGRAMM = "scripts/last/modus.mjs";
const DIENST_NAME = "hermes-staging";
const FREMDER_DIENST = "srv-fremderfunden9";
const HTTP_OK = 200;
const HTTP_ANGENOMMEN = 202;
const HTTP_OHNE_INHALT = 204;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_UNBEKANNT = 404;
const KUERZESTER_GEPRUEFTER_WERT = 2;
export const KEINE_ANTWORT = "keine Antwort";
export const OHNE_JSON = "HTTP 200 ohne JSON";
export const GRUPPE_LAST = "staging-last";
export const GRUPPE_ECHT = "staging-echt";
export const ABGEBROCHEN = /^Staging-Lastlauf abgebrochen: \S/;

export const WERTE_LAST = Object.freeze({
  MINUTEN_STARTER: "200",
  MAX_CALLS_PER_HOUR: "60",
  LOGIN_RATE_LIMIT_PER_MIN: "1000",
  RATE_LIMIT_PER_MIN: "20000",
  SHUTDOWN_DRAIN_TIMEOUT_MS: "25000",
  LLM_PROVIDER: "anthropic",
  CLAUDE_MODEL: "claude-haiku-4-5",
  PRECALL_BRIEFING_MODEL: "claude-sonnet-5",
  SERVER_INSTANCES: "1",
});
export const WERTE_GRENZEN = Object.freeze({
  ...WERTE_LAST,
  MINUTEN_STARTER: "30",
  MAX_CALLS_PER_HOUR: "20",
  PER_TARGET_WINDOW_MS: "86400000",
  PER_TARGET_CALL_CAP: "3",
  SERVER_INSTANCES: "2",
});

function werteImNormalmodus() {
  const { services } = parse(readFileSync(new URL("../../render-staging.yaml", import.meta.url), "utf8"));
  const { envVars } = services.find(({ name }) => name === DIENST_NAME);
  return Object.fromEntries(envVars.filter(({ key }) => key !== undefined).map(({ key, value }) => [key, value ?? `erfunden-${key}`]));
}

const NORMALWERTE = Object.freeze(werteImNormalmodus());
export const NORMAL = Object.freeze({ gruppen: [GRUPPE_ECHT], instanzen: 1, werte: NORMALWERTE });
export const LAST = Object.freeze({ gruppen: [GRUPPE_LAST], instanzen: 1, werte: Object.freeze({ ...NORMALWERTE, ...WERTE_LAST }) });
export const GRENZEN = Object.freeze({ gruppen: [GRUPPE_LAST], instanzen: 2, werte: Object.freeze({ ...NORMALWERTE, ...WERTE_GRENZEN }) });

const UMGESTELLTE_WERTE = new Set(Object.keys(WERTE_GRENZEN).flatMap((name) => [NORMAL, LAST, GRENZEN].map(({ werte }) => werte[name])));
const nieInDerAusgabe = [...UMGESTELLTE_WERTE].filter((wert) => wert?.length >= KUERZESTER_GEPRUEFTER_WERT);

export function pruefeOhneWerte(ausgabe) {
  for (const geheim of [RENDER_SCHLUESSEL_BEISPIEL, TELNYX_RESERVIERUNG_SCHLUESSEL]) assert.ok(!ausgabe.includes(geheim), `ein Schlüssel steht in der Ausgabe: ${ausgabe}`);
  for (const wert of nieInDerAusgabe) assert.doesNotMatch(ausgabe, new RegExp(`(?<![\\w-])${wert}(?![\\w-])`), `der Wert ${wert} steht in der Ausgabe`);
}

function baueGruppen(verknuepft) {
  const gruppe = (id, name) => ({ id, name, dienste: new Set([FREMDER_DIENST, ...(verknuepft.includes(name) ? [STAGING_DIENST] : [])]) });
  return [gruppe("evg-aehnlich1", `${GRUPPE_LAST}-alt`), gruppe("evg-last2", GRUPPE_LAST), gruppe("evg-echt3", GRUPPE_ECHT), gruppe("evg-aehnlich4", `${GRUPPE_ECHT}-alt`)];
}

const zeigeGruppe = ({ id, name, dienste }) => ({ id, name, serviceLinks: [...dienste].map((dienst) => ({ id: dienst })), envVars: [{ key: "TELNYX_API_KEY", value: TELNYX_RESERVIERUNG_SCHLUESSEL }] });

function gruppenWege(gruppen) {
  const aendere = (id, wie) => {
    const gruppe = gruppen.find((eine) => eine.id === id);
    if (gruppe === undefined) return [HTTP_UNBEKANNT, {}];
    gruppe.dienste[wie](STAGING_DIENST);
    return [HTTP_OK, { envGroup: zeigeGruppe(gruppe) }];
  };
  return {
    finde: (name) => [HTTP_OK, gruppen.filter((eine) => eine.name.includes(name ?? "")).map((eine) => ({ cursor: "c", envGroup: { ...zeigeGruppe(eine), envVars: undefined } }))],
    lies: (id) => {
      const gruppe = gruppen.find((eine) => eine.id === id);
      return gruppe === undefined ? [HTTP_UNBEKANNT, {}] : [HTTP_OK, zeigeGruppe(gruppe)];
    },
    POST: (id) => aendere(id, "add"),
    DELETE: (id) => aendere(id, "delete"),
  };
}

function werteWege(werte) {
  const unbekannt = [HTTP_UNBEKANNT, { message: "not found" }];
  return {
    GET: (name) => (werte.has(name) ? [HTTP_OK, { key: name, value: werte.get(name) }] : unbekannt),
    PUT: (name, koerper) => {
      if (typeof koerper?.value !== "string") return [HTTP_UNGUELTIG, { message: "value must be a string" }];
      werte.set(name, koerper.value);
      return [HTTP_OK, { key: name, value: koerper.value }];
    },
    DELETE: (name) => (werte.delete(name) ? [HTTP_OHNE_INHALT] : unbekannt),
  };
}

function dienstWege(instanzen, dienst) {
  let anzahl = instanzen;
  return {
    anzahl: () => anzahl,
    zeige: () => [HTTP_OK, { id: STAGING_DIENST, name: DIENST_NAME, ownerId: "tea-erfunden", autoDeployTrigger: "off", ...dienst, serviceDetails: { url: STAGING_ADRESSE, numInstances: anzahl, ...dienst.serviceDetails } }],
    skaliere: ({ numInstances }) => {
      if (!Number.isInteger(numInstances)) return [HTTP_UNGUELTIG, {}];
      anzahl = numInstances;
      return [HTTP_ANGENOMMEN];
    },
  };
}

function baueAntworten(stand) {
  const gruppen = gruppenWege(stand.gruppen);
  const werte = werteWege(stand.werte);
  const wege = [
    [new RegExp(`^(GET|PUT|DELETE) /services/${STAGING_DIENST}/env-vars/(\\w+)$`), ([, methode, name], { koerper }) => werte[methode](name, koerper)],
    [new RegExp(`^(POST|DELETE) /env-groups/([\\w-]+)/services/${STAGING_DIENST}$`), ([, methode, id]) => gruppen[methode](id)],
    [/^GET \/env-groups\/([\w-]+)$/, ([, id]) => gruppen.lies(id)],
    [/^GET \/env-groups$/, (_, { suche }) => gruppen.finde(suche.get("name"))],
    [new RegExp(`^GET /services/${STAGING_DIENST}$`), () => stand.dienst.zeige()],
    [new RegExp(`^POST /services/${STAGING_DIENST}/scale$`), (_, { koerper }) => stand.dienst.skaliere(koerper)],
  ];
  return (anfrage) => {
    const gefragt = `${anfrage.methode} ${anfrage.pfad}`;
    const [muster, antworte] = wege.find(([eines]) => eines.test(gefragt)) ?? [];
    return antworte?.(muster.exec(gefragt), anfrage) ?? [HTTP_UNBEKANNT, { message: "not found" }];
  };
}

export const alsAnfrage = ({ methode, pfad, suche }) => `${methode} ${pfad}${suche.has("name") ? `?name=${suche.get("name")}` : ""}`;

export async function starteRender(t, { start = NORMAL, dienst = {}, gruppen = (alle) => alle, stoerung = () => undefined } = {}) {
  const stand = { werte: new Map(Object.entries(start.werte)), dienst: dienstWege(start.instanzen, dienst), gruppen: gruppen(baueGruppen(start.gruppen)) };
  const anfragen = [];
  const verknuepftNachher = [];
  const verknuepft = () => stand.gruppen.filter(({ dienste }) => dienste.has(STAGING_DIENST)).map(({ name }) => name);
  const antworten = baueAntworten(stand);
  const beantworte = (anfrage, angemeldet) => {
    if (!angemeldet) return [HTTP_NICHT_ANGEMELDET, {}];
    const gestoert = stoerung(alsAnfrage(anfrage));
    if (gestoert !== undefined) return gestoert;
    const antwort = antworten(anfrage);
    if (anfrage.methode !== "GET") verknuepftNachher.push(verknuepft());
    return antwort;
  };
  const server = createServer(async (eingang, ausgang) => {
    const { pathname, searchParams } = new URL(eingang.url, "http://render");
    const koerper = eingang.headers["content-type"] === undefined ? undefined : await leseJson(eingang);
    const anfrage = { methode: eingang.method, pfad: pathname, suche: searchParams, koerper };
    anfragen.push(anfrage);
    const antwort = beantworte(anfrage, eingang.headers.authorization === `Bearer ${RENDER_SCHLUESSEL_BEISPIEL}`);
    if (antwort === KEINE_ANTWORT) return ausgang.destroy();
    if (antwort === OHNE_JSON) return ausgang.writeHead(HTTP_OK, { "content-type": "text/html" }).end("<html></html>");
    const [status, daten] = antwort;
    return ausgang.writeHead(status, { "content-type": "application/json" }).end(daten === undefined ? undefined : JSON.stringify(daten));
  });
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    adresse: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    verknuepftNachher,
    aenderungen: () => anfragen.filter(({ methode }) => methode !== "GET").map(alsAnfrage),
    gelesen: () => [...new Set(anfragen.filter(({ methode }) => methode === "GET").map(alsAnfrage))],
    stand: () => ({ gruppen: verknuepft(), instanzen: stand.dienst.anzahl(), werte: Object.fromEntries(stand.werte) }),
    fremdeVerknuepfungen: () => stand.gruppen.filter(({ dienste }) => dienste.has(FREMDER_DIENST)).length,
  };
}

export async function rufeAuf(render, argumente, art) {
  const lauf = spawn(execPath, [PROGRAMM, ...argumente], {
    env: { PATH: env.PATH, RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, RENDER_API_URL: render.adresse, ...(art === undefined ? {} : { ART: art }) },
  });
  const texte = { stdout: "", stderr: "" };
  for (const kanal of Object.keys(texte)) {
    lauf[kanal].setEncoding("utf8").on("data", (stueck) => {
      texte[kanal] += stueck;
    });
  }
  const code = await new Promise((fertig) => lauf.on("close", fertig));
  return { code, ...texte };
}

export async function stelleHer(render, auftrag) {
  const { stelleModusHer } = await import("../../scripts/last/modus.mjs");
  const zeilen = [];
  const umgebung = { RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, RENDER_API_URL: render.adresse };
  const fehler = await stelleModusHer({ umgebung, ausgabe: (zeile) => zeilen.push(zeile), ...auftrag }).then(
    () => undefined,
    (grund) => grund,
  );
  return { fehler, ausgabe: zeilen.join("\n") };
}
