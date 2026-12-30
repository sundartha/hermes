import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { env, execPath } from "node:process";
import { text as leseText } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { RENDER_SCHLUESSEL_BEISPIEL, TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_KENNWORT } from "./bestand-adressen.js";
import { DIENSTE, stelleAuslieferung } from "./modus-auslieferung.js";
import { stelleUhr } from "./staging-welt.js";
import { COMMIT, ERSATZ, ZUGAENGE as ZUGAENGE_ALLGEMEIN } from "./staging-zugaenge.js";

const PROGRAMM = "scripts/last/modus.mjs";
const VORSPANN = fileURLToPath(new URL("./modus-netz-vorspann.mjs", import.meta.url));
const NUR_FUER_NORMAL = ["RENDER_API_KEY", "STAGING_STATUS_TOKEN", "STAGING_DATENBANK_URL", "GITHUB_SHA"];
const OEFFENTLICH = [COMMIT, ERSATZ];
const DATENBANK_ROLLE = "rolle_erfunden";
const DATENBANK_KENNWORT_KODIERT = `${DATENBANK_KENNWORT}%2Fkodiert`;
const DATENBANK_KENNUNG = "dpg-modusprobe0123456789-a";
const ANDERE_DATENBANK_KENNUNG = "dpg-andereprobe987654321-a";
export const RECHNER_VON_AUSSEN = `${DATENBANK_KENNUNG}.frankfurt-postgres.render.com`;
const NORMALE_DATENBANK = "hermes_staging";

export const adresseAmDienst = (datenbank) =>
  `postgresql://${DATENBANK_ROLLE}:${DATENBANK_KENNWORT_KODIERT}@${DATENBANK_KENNUNG}:5433/${datenbank}?sslmode=require&application_name=hermes`;
const verteilerAdresse = (kennung) => `postgresql://${DATENBANK_ROLLE}:${DATENBANK_KENNWORT_KODIERT}@${kennung}:6432/${NORMALE_DATENBANK}`;
export const VERTEILER_EINER_ANDEREN_DATENBANK = verteilerAdresse(ANDERE_DATENBANK_KENNUNG);
export const adresseVonAussen = (datenbank = NORMALE_DATENBANK, rechner = RECHNER_VON_AUSSEN) =>
  `postgresql://${DATENBANK_ROLLE}:${DATENBANK_KENNWORT_KODIERT}@${rechner}/${datenbank}?sslmode=require`;

export const ZUGAENGE = Object.freeze({ ...ZUGAENGE_ALLGEMEIN, STAGING_DATENBANK_URL: adresseVonAussen() });
const AUS_DER_DATENBANKADRESSE = [DATENBANK_KENNUNG, ANDERE_DATENBANK_KENNUNG, DATENBANK_ROLLE, DATENBANK_KENNWORT, "postgresql://"];
const GEHEIM = [TELNYX_RESERVIERUNG_SCHLUESSEL, ...AUS_DER_DATENBANKADRESSE, ...Object.values(ZUGAENGE).filter((wert) => !OEFFENTLICH.includes(wert))];
const KEIN_UMGEBUNGSWERT = /\b\d+ Minuten\b|\bHTTP \d{3}\b/g;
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
  LLM_MODEL: "claude-haiku-4-5",
  PRECALL_BRIEFING_MODEL: "claude-sonnet-5",
  RETENTION_DAYS: "0",
});
export const WERTE_GRENZEN = Object.freeze({
  ...WERTE_LAST,
  MINUTEN_STARTER: "20,25,30",
  MAX_CALLS_PER_HOUR: "20",
  PER_TARGET_WINDOW_MS: "86400000",
  PER_TARGET_CALL_CAP: "3",
});

function werteImNormalmodus() {
  const { services } = parse(readFileSync(new URL("../../render-staging.yaml", import.meta.url), "utf8"));
  const { envVars } = services.find(({ name }) => name === DIENST_NAME);
  return Object.fromEntries(envVars.filter(({ key }) => key !== undefined).map(({ key, value }) => [key, value ?? `erfunden-${key}`]));
}

const NORMALWERTE = Object.freeze({ ...werteImNormalmodus(), DATABASE_URL: adresseAmDienst(NORMALE_DATENBANK), DATABASE_POOLER_URL: verteilerAdresse(DATENBANK_KENNUNG) });
const AUF_DER_LASTDATENBANK = Object.freeze({ DATABASE_URL: adresseAmDienst("hermes_last") });
export const NORMAL = Object.freeze({ gruppen: [GRUPPE_ECHT], instanzen: 1, werte: NORMALWERTE });
export const LAST = Object.freeze({ gruppen: [GRUPPE_LAST], instanzen: 1, werte: Object.freeze({ ...NORMALWERTE, ...AUF_DER_LASTDATENBANK, ...WERTE_LAST }) });
export const SKALIEREN = Object.freeze({ ...LAST, instanzen: 2 });
export const GRENZEN = Object.freeze({ gruppen: [GRUPPE_LAST], instanzen: 2, werte: Object.freeze({ ...NORMALWERTE, ...AUF_DER_LASTDATENBANK, ...WERTE_GRENZEN }) });

const UMGESTELLTE_WERTE = new Set(Object.keys(WERTE_GRENZEN).flatMap((name) => [NORMAL, LAST, GRENZEN].map(({ werte }) => werte[name])));
const nieInDerAusgabe = [...UMGESTELLTE_WERTE].filter((wert) => wert?.length >= KUERZESTER_GEPRUEFTER_WERT);

export function pruefeOhneWerte(ausgabe) {
  for (const geheim of GEHEIM) assert.ok(!ausgabe.includes(geheim), `ein Schlüssel steht in der Ausgabe: ${ausgabe}`);
  const ohneAndereZahlen = ausgabe.replace(KEIN_UMGEBUNGSWERT, "");
  for (const wert of nieInDerAusgabe) assert.doesNotMatch(ohneAndereZahlen, new RegExp(`(?<![\\w-])${wert}(?![\\w-])`), `der Wert ${wert} steht in der Ausgabe`);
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

function dienstWege({ instanzen, dienst, skaliereLaufende, automatik = {} }) {
  let anzahl = instanzen;
  let { skalierung, laufend: vonRenderGestartet } = automatik;
  if (vonRenderGestartet !== undefined) skaliereLaufende(vonRenderGestartet);
  return {
    anzahl: () => anzahl,
    startetBeimDeploy: () => vonRenderGestartet ?? anzahl,
    skalierung: () => skalierung,
    schalteSkalierungAb: () => {
      skalierung = undefined;
      return [HTTP_OHNE_INHALT];
    },
    zeige: () => [HTTP_OK, { id: STAGING_DIENST, name: DIENST_NAME, ownerId: "tea-erfunden", autoDeployTrigger: "off", ...dienst, serviceDetails: { url: STAGING_ADRESSE, numInstances: anzahl, ...(skalierung && { autoscaling: skalierung }), ...dienst.serviceDetails } }],
    skaliere: ({ numInstances }) => {
      if (!Number.isInteger(numInstances)) return [HTTP_UNGUELTIG, {}];
      if (skalierung?.enabled) return [HTTP_ANGENOMMEN];
      anzahl = numInstances;
      vonRenderGestartet = undefined;
      skaliereLaufende(anzahl);
      return [HTTP_ANGENOMMEN];
    },
  };
}

function deployWege({ deploys, zaehle, findeDienst }, abbild) {
  const ziel = `(${Object.keys(DIENSTE).join("|")})`;
  return [
    [new RegExp(`^POST /services/${ziel}/deploys$`), ([, dienst], { koerper }) => deploys[dienst].beauftrage(koerper?.commitId, abbild())],
    [new RegExp(`^GET /services/${ziel}/deploys$`), ([, dienst]) => deploys[dienst].liste()],
    [new RegExp(`^GET /services/${ziel}/deploys/([\\w-]+)$`), ([, dienst, id]) => deploys[dienst].lies(id)],
    [new RegExp(`^GET /services/${STAGING_DIENST}/instances$`), () => zaehle()],
    [/^GET \/services$/, (_, { suche }) => findeDienst(suche.get("name"))],
  ];
}

function baueAntworten(stand, auslieferung, abbild) {
  const gruppen = gruppenWege(stand.gruppen);
  const werte = werteWege(stand.werte);
  const wege = [
    [new RegExp(`^(GET|PUT|DELETE) /services/${STAGING_DIENST}/env-vars/(\\w+)$`), ([, methode, name], { koerper }) => werte[methode](name, koerper)],
    [new RegExp(`^(POST|DELETE) /env-groups/([\\w-]+)/services/${STAGING_DIENST}$`), ([, methode, id]) => gruppen[methode](id)],
    [/^GET \/env-groups\/([\w-]+)$/, ([, id]) => gruppen.lies(id)],
    [/^GET \/env-groups$/, (_, { suche }) => gruppen.finde(suche.get("name"))],
    [new RegExp(`^GET /services/${STAGING_DIENST}$`), () => stand.dienst.zeige()],
    [new RegExp(`^POST /services/${STAGING_DIENST}/scale$`), (_, { koerper }) => stand.dienst.skaliere(koerper)],
    [new RegExp(`^DELETE /services/${STAGING_DIENST}/autoscaling$`), () => stand.dienst.schalteSkalierungAb()],
    [new RegExp(`^${DATENBANK_BEI_RENDER}$`), () => [HTTP_OK, { id: DATENBANK_KENNUNG, name: "hermes-staging-db-last", connectionPool: stand.connectionPool }]],
    ...deployWege(auslieferung, abbild),
  ];
  return (anfrage) => {
    const gefragt = `${anfrage.methode} ${anfrage.pfad}`;
    const [muster, antworte] = wege.find(([eines]) => eines.test(gefragt)) ?? [];
    return antworte?.(muster.exec(gefragt), anfrage) ?? [HTTP_UNBEKANNT, { message: "not found" }];
  };
}

export const DATENBANK_BEI_RENDER = `GET /postgres/${DATENBANK_KENNUNG}`;
export const alsAnfrage = ({ methode, pfad, suche }) => `${methode} ${pfad}${suche.has("name") ? `?name=${suche.get("name")}` : ""}`;

const DEPLOY_AUFTRAG = /^\/services\/([\w-]+)\/deploys$/;
const istAuftrag = ({ methode, pfad }) => methode === "POST" && DEPLOY_AUFTRAG.test(pfad);
const istAenderung = (anfrage) => anfrage.methode !== "GET" && !istAuftrag(anfrage);
const alsAuftrag = ({ pfad, koerper, um }) => ({ dienst: DIENSTE[DEPLOY_AUFTRAG.exec(pfad)[1]], commit: koerper?.commitId, um });
function vorDerErsten(anfragen, trifft) {
  const stelle = anfragen.findIndex(trifft);
  return stelle === -1 ? anfragen : anfragen.slice(0, stelle);
}

async function leiteWeiter({ abfrage }, { url, headers, methode, text }, ausgang) {
  const [, , welcher, ...pfad] = url.split("/");
  const basis = welcher === "staging" ? STAGING_ADRESSE : ERSATZ;
  try {
    const antwort = await abfrage(`${basis}/${pfad.join("/")}`, { method: methode, headers: { authorization: headers.authorization ?? "" }, body: text });
    ausgang.writeHead(antwort.status, Object.fromEntries(antwort.headers)).end(await antwort.text());
  } catch {
    ausgang.destroy();
  }
}

export async function starteRender(t, { start = NORMAL, laeuft = start, dienst = {}, gruppen = (alle) => alle, stoerung = () => undefined, automatik, connectionPool = "pgbouncer", ...lage } = {}) {
  const uhr = stelleUhr();
  const auslieferung = stelleAuslieferung(uhr, { laeuft, ...lage });
  const stand = { connectionPool, werte: new Map(Object.entries(start.werte)), dienst: dienstWege({ instanzen: start.instanzen, dienst, skaliereLaufende: auslieferung.skaliere, automatik }), gruppen: gruppen(baueGruppen(start.gruppen)) };
  const anfragen = [];
  const verknuepftNachher = [];
  const verknuepft = () => stand.gruppen.filter(({ dienste }) => dienste.has(STAGING_DIENST)).map(({ name }) => name);
  const zeigeStand = () => ({ gruppen: verknuepft(), instanzen: stand.dienst.anzahl(), werte: Object.fromEntries(stand.werte) });
  const antworten = baueAntworten(stand, auslieferung, () => ({ ...zeigeStand(), instanzen: stand.dienst.startetBeimDeploy() }));
  const auftraege = () => anfragen.filter(istAuftrag).map(alsAuftrag);
  const beantworte = (anfrage, angemeldet) => {
    if (!angemeldet) return [HTTP_NICHT_ANGEMELDET, {}];
    const gestoert = stoerung(alsAnfrage(anfrage), { jetzt: uhr.jetzt(), auftraege: auftraege() });
    if (gestoert !== undefined) return gestoert;
    const antwort = antworten(anfrage);
    if (anfrage.methode !== "GET") verknuepftNachher.push(verknuepft());
    return antwort;
  };
  const server = createServer(async (eingang, ausgang) => {
    const text = eingang.method === "GET" ? undefined : await leseText(eingang);
    const { url, headers, method: methode } = eingang;
    if (url.startsWith("/welt/")) return leiteWeiter(auslieferung, { url, headers, methode, text }, ausgang);
    const { pathname, searchParams } = new URL(url, "http://render");
    const anfrage = { methode, pfad: pathname, suche: searchParams, koerper: text ? JSON.parse(text) : undefined, um: uhr.jetzt() };
    anfragen.push(anfrage);
    const antwort = beantworte(anfrage, headers.authorization === `Bearer ${RENDER_SCHLUESSEL_BEISPIEL}`);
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
    uhr,
    abfrage: auslieferung.abfrage,
    abgefragt: auslieferung.abgefragt,
    anfragen,
    verknuepftNachher,
    auftraege,
    aenderungen: () => anfragen.filter(istAenderung).map(alsAnfrage),
    ersteAenderungUm: () => anfragen.find(istAenderung)?.um,
    aenderungenVorDemAuftrag: () => vorDerErsten(anfragen, istAuftrag).filter(istAenderung).map(alsAnfrage),
    gelesen: () => [...new Set(vorDerErsten(anfragen, istAenderung).filter(({ methode, pfad }) => methode === "GET" && !pfad.includes("/deploys")).map(alsAnfrage))],
    stand: zeigeStand,
    skalierung: stand.dienst.skalierung,
    laufendeServer: () => auslieferung.zaehle()[1].length,
    fremdeVerknuepfungen: () => stand.gruppen.filter(({ dienste }) => dienste.has(FREMDER_DIENST)).length,
  };
}

export function zugaengeFuer(modus) {
  return modus === "normal" ? Object.fromEntries(NUR_FUER_NORMAL.map((name) => [name, ZUGAENGE[name]])) : { ...ZUGAENGE };
}

export async function rufeAuf(render, argumente, art) {
  const lauf = spawn(execPath, ["--import", VORSPANN, PROGRAMM, ...argumente], {
    env: {
      PATH: env.PATH,
      ...zugaengeFuer(argumente[0]),
      RENDER_API_URL: render.adresse,
      TEST_WELT: render.adresse,
      TEST_STAGING: STAGING_ADRESSE,
      TEST_ERSATZ: ERSATZ,
      ...(art === undefined ? {} : { ART: art }),
    },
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

export async function stelleHer(render, { zugaenge, ...auftrag }) {
  const { stelleModusHer } = await import("../../scripts/last/modus.mjs");
  const zeilen = [];
  const umgebung = { ...(zugaenge ?? zugaengeFuer(auftrag.modus)), RENDER_API_URL: render.adresse };
  const fehler = await stelleModusHer({ umgebung, abfrage: render.abfrage, uhr: render.uhr, ausgabe: (zeile) => zeilen.push(zeile), ...auftrag }).then(
    () => undefined,
    (grund) => grund,
  );
  return { fehler, ausgabe: zeilen.join("\n"), endeUm: render.uhr.jetzt() };
}
