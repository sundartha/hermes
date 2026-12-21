import { createServer } from "node:http";

const SEITE_STANDARD = 20;
const SEITE_HOECHSTENS = 100;
export const HERMES_REPO = "https://github.com/sundartha/hermes";
export const AGENT = "vodafone-agent";
export const ARBEITER = "hermes-arbeiter";
export const GRUPPE = "hermes-gemeinsam";
const BAU_AGENT = "npm ci";
const START_AGENT = "npm start";
const START_ARBEITER = "node arbeiter.js";
const REGION = "frankfurt";
const DOMAIN = "app.sundartha.com";
const FILTER = ["docs/**", "test/**"];

function dateiAgent() {
  return {
    type: "web",
    name: AGENT,
    region: REGION,
    runtime: "node",
    plan: "starter",
    buildCommand: BAU_AGENT,
    startCommand: START_AGENT,
    healthCheckPath: "/healthz",
    autoDeploy: false,
    domains: [DOMAIN],
    buildFilter: { ignoredPaths: [...FILTER] },
    envVars: [
      { key: "ANTHROPIC_API_KEY", sync: false },
      { key: "DATABASE_URL", sync: false },
      { key: "CLAUDE_MODEL", value: "claude-haiku-4-5" },
      { key: "CALL_SUMMARY_TIMEOUT_MS", value: "20017" },
      { key: "ALLOWED_COUNTRY_CODES", value: "+49,+43" },
      { fromGroup: GRUPPE },
    ],
  };
}

function dateiArbeiter() {
  return {
    type: "worker",
    name: ARBEITER,
    region: REGION,
    runtime: "node",
    plan: "starter",
    buildCommand: BAU_AGENT,
    startCommand: START_ARBEITER,
    autoDeployTrigger: "off",
    envVars: [{ key: "LOG_REQUEST_ID", value: "true" }],
  };
}

export const WEB = "hermes-web";

export function statischeSeiteInDatei(name = WEB) {
  return { type: "web", runtime: "static", name, buildCommand: BAU_AGENT, staticPublishPath: "dist" };
}

export function statischeSeiteAmRender(name = WEB) {
  const seite = grunddienst(name, "static_site", { buildCommand: BAU_AGENT, publishPath: "dist", renderSubdomainPolicy: "enabled", url: `https://${name}.onrender.com` });
  for (const feld of ["plan", "region", "numInstances", "env", "runtime", "maxShutdownDelaySeconds"]) {
    Reflect.deleteProperty(seite.serviceDetails, feld);
  }
  return seite;
}

export const SEITEN_ROUTE = { type: "rewrite", source: "/app/*", destination: "/app/index.html" };
export const SEITEN_WEITERLEITUNG = { type: "redirect", source: "/alt/*", destination: "/neu/:splat" };
export const SEITEN_KOPF_RAHMEN = { path: "/*", name: "X-Frame-Options", value: "DENY" };
export const SEITEN_KOPF_RICHTLINIE = { path: "/*", name: "Content-Security-Policy", value: "default-src 'self' abgleich-bisher.example" };
export const SEITEN_GATEWAY = "https://app.sundartha.com";

export function webSeiteInDatei() {
  return {
    ...statischeSeiteInDatei(WEB),
    autoDeploy: false,
    routes: [{ ...SEITEN_ROUTE }, { ...SEITEN_WEITERLEITUNG }],
    headers: [{ ...SEITEN_KOPF_RAHMEN }, { ...SEITEN_KOPF_RICHTLINIE }],
    envVars: [{ key: "PUBLIC_GATEWAY_URL", value: SEITEN_GATEWAY }],
  };
}

export function webSeiteInStand(stand) {
  const seite = statischeSeiteAmRender(WEB);
  stand.dienste.push(seite);
  Object.assign(stand.variablen, { [seite.id]: { PUBLIC_GATEWAY_URL: SEITEN_GATEWAY } });
  Object.assign(stand.routen, { [seite.id]: [{ ...SEITEN_ROUTE }, { ...SEITEN_WEITERLEITUNG }] });
  Object.assign(stand.kopfzeilen, { [seite.id]: [{ ...SEITEN_KOPF_RAHMEN }, { ...SEITEN_KOPF_RICHTLINIE }] });
  return seite;
}

const DATENBANK_PLAN = "basic_256mb";
const DATENBANK_VERSION = "16";
const DATENBANK_PLATTE_GB = 15;

export function datenbankInDatei(name) {
  return {
    name,
    plan: DATENBANK_PLAN,
    region: REGION,
    postgresMajorVersion: DATENBANK_VERSION,
    databaseName: "hermes_daten",
    user: "hermes_nutzer",
    diskSizeGB: DATENBANK_PLATTE_GB,
  };
}

export function datenbankAmRender(name, abweichend = {}) {
  return {
    id: `dpg-${name.replaceAll("-", "")}`,
    name,
    plan: DATENBANK_PLAN,
    region: REGION,
    version: DATENBANK_VERSION,
    databaseName: "hermes_daten",
    databaseUser: "hermes_nutzer",
    diskSizeGB: DATENBANK_PLATTE_GB,
    diskAutoscalingEnabled: false,
    highAvailabilityEnabled: false,
    readReplicas: [],
    role: "primary",
    status: "available",
    suspended: "not_suspended",
    suspenders: [],
    ipAllowList: [],
    owner: { id: "tea-erfunden", name: "Erfunden", email: "erfunden@example.com", type: "team" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    dashboardUrl: `https://dashboard.render.com/d/${name}`,
    connectionPool: "disabled",
    ...abweichend,
  };
}

export function lesekopieAmRender(name, haupt) {
  haupt.readReplicas.push({ id: `dpg-${name.replaceAll("-", "")}`, name });
  return { ...datenbankAmRender(name), role: "replica", primaryPostgresID: haupt.id };
}

export function speicherAmRender(name, abweichend = {}) {
  return {
    id: `red-${name.replaceAll("-", "")}`,
    name,
    plan: "starter",
    region: REGION,
    status: "available",
    version: "8.1.4",
    ipAllowList: [],
    options: { maxmemoryPolicy: "allkeys_lru" },
    owner: { id: "tea-erfunden", name: "Erfunden", email: "erfunden@example.com", type: "team" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    dashboardUrl: `https://dashboard.render.com/r/${name}`,
    ...abweichend,
  };
}

export function blaupause() {
  return { services: [dateiAgent(), dateiArbeiter()] };
}

function grunddienst(name, typ, details) {
  return {
    id: `srv-${name.replaceAll("-", "")}`,
    name,
    slug: name,
    ownerId: "tea-erfunden",
    type: typ,
    repo: HERMES_REPO,
    branch: "master",
    rootDir: "",
    autoDeploy: "no",
    autoDeployTrigger: "off",
    notifyOnFail: "default",
    suspended: "not_suspended",
    suspenders: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    dashboardUrl: `https://dashboard.render.com/${typ}/${name}`,
    serviceDetails: {
      env: "node",
      runtime: "node",
      plan: "starter",
      region: REGION,
      numInstances: 1,
      buildPlan: "starter",
      maxShutdownDelaySeconds: 30,
      previews: { generation: "off" },
      pullRequestPreviewsEnabled: "no",
      ...details,
    },
  };
}

export function dienstAmRender(name, abweichend = {}) {
  const dienst = grunddienst(name, "web_service", {
    envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: START_AGENT },
    healthCheckPath: "/healthz",
    openPorts: [{ port: 10000, protocol: "TCP" }],
    renderSubdomainPolicy: "enabled",
    url: `https://${name}.onrender.com`,
  });
  return { ...dienst, buildFilter: { paths: [], ignoredPaths: [...FILTER] }, ...abweichend };
}

export function dockerUmgebung() {
  return { dockerCommand: "", dockerContext: ".", dockerfilePath: "./Dockerfile" };
}

export function cronJobAmRender(name, abweichend = {}) {
  const dienst = grunddienst(name, "cron_job", {
    envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: "node tools/nichts.mjs" },
    schedule: "0 3 * * *",
  });
  for (const feld of ["numInstances", "maxShutdownDelaySeconds", "previews", "pullRequestPreviewsEnabled"]) {
    Reflect.deleteProperty(dienst.serviceDetails, feld);
  }
  return { ...dienst, id: `crn-${name.replaceAll("-", "")}`, ...abweichend };
}

export function arbeiterAmRender(name = ARBEITER) {
  return grunddienst(name, "background_worker", {
    envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: START_ARBEITER },
  });
}

export function privaterDienstAmRender(name = ARBEITER) {
  return grunddienst(name, "private_service", {
    envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: START_ARBEITER },
    openPorts: [{ port: 10000, protocol: "TCP" }],
    url: `${name}:10000`,
  });
}

export function renderStand(geheim) {
  const agent = dienstAmRender(AGENT);
  const arbeiter = arbeiterAmRender();
  return {
    dienste: [agent, arbeiter],
    variablen: {
      [agent.id]: {
        ANTHROPIC_API_KEY: geheim.schluessel,
        DATABASE_URL: geheim.adresse,
        CLAUDE_MODEL: "claude-haiku-4-5",
        CALL_SUMMARY_TIMEOUT_MS: "20017",
        ALLOWED_COUNTRY_CODES: "+49,+43",
      },
      [arbeiter.id]: { LOG_REQUEST_ID: "true" },
    },
    domains: { [agent.id]: [DOMAIN] },
    routen: {},
    kopfzeilen: {},
    datenbanken: [],
    speicher: [],
    kopienTrotzIncludeReplicas: false,
    gruppen: [{
      id: "evg-gemeinsam",
      name: GRUPPE,
      ownerId: "tea-erfunden",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      serviceLinks: [{ id: agent.id, name: AGENT, type: "web_service" }],
    }],
  };
}

function domainAntwort(name) {
  return {
    id: `cdm-${name.replaceAll(".", "")}`,
    name,
    domainType: "subdomain",
    publicSuffix: "com",
    redirectForName: "",
    verificationStatus: "verified",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

const ARTEN_MIT_EIGENEN_DOMAINS = new Set(["web_service", "static_site"]);
const NUR_STATISCH = new Set(["routes", "headers"]);

function dienstTeil(stand, dienst, teil) {
  if (teil === "custom-domains" && !ARTEN_MIT_EIGENEN_DOMAINS.has(dienst.type)) return null;
  if (NUR_STATISCH.has(teil) && dienst.type !== "static_site") return null;
  const listen = {
    "env-vars": () => ["envVar", Object.entries(stand.variablen[dienst.id] ?? {}).map(([key, value]) => ({ key, value }))],
    "custom-domains": () => ["customDomain", (stand.domains[dienst.id] ?? []).map(domainAntwort)],
    routes: () => ["route", (stand.routen[dienst.id] ?? []).map((route, priority) => ({ id: `rdr-${priority}`, priority, ...route }))],
    headers: () => ["header", (stand.kopfzeilen[dienst.id] ?? []).map((zeile, stelle) => ({ id: `hdr-${stelle}`, ...zeile }))],
  };
  return listen[teil]?.() ?? null;
}

function datenbankListe(stand, url) {
  const ohneKopien = url.searchParams.get("includeReplicas") === "false" && !stand.kopienTrotzIncludeReplicas;
  return ohneKopien ? stand.datenbanken.filter((eintrag) => eintrag.role !== "replica") : stand.datenbanken;
}

function kontoListe(stand, art, url) {
  const listen = {
    services: () => ["service", stand.dienste],
    "env-groups": () => ["envGroup", stand.gruppen],
    postgres: () => ["postgres", datenbankListe(stand, url)],
    "key-value": () => ["keyValue", stand.speicher],
  };
  return listen[art]?.() ?? null;
}

function seite([huelle, eintraege], url) {
  const groesse = Math.min(Number(url.searchParams.get("limit")) || SEITE_STANDARD, SEITE_HOECHSTENS);
  const cursor = url.searchParams.get("cursor");
  const ab = cursor === null ? 0 : Number(cursor.replace("cur", "")) + 1;
  return eintraege
    .slice(ab, ab + groesse)
    .map((eintrag, stelle) => ({ [huelle]: eintrag, cursor: `cur${ab + stelle}` }));
}

function antwortDaten(stand, url) {
  const [art, id, teil] = url.pathname.split("/").slice(1);
  if (id === undefined) {
    const liste = kontoListe(stand, art, url);
    return liste && seite(liste, url);
  }
  const dienst = art === "services" ? stand.dienste.find((eintrag) => eintrag.id === id) : undefined;
  if (dienst === undefined) return null;
  if (teil === undefined) return dienst;
  const liste = dienstTeil(stand, dienst, teil);
  return liste && seite(liste, url);
}

export async function renderAttrappe(stand, { schluessel, stoerung = null }) {
  const aufrufe = [];
  const server = createServer((anfrage, rueckgabe) => {
    const url = new URL(anfrage.url, "http://render.example");
    aufrufe.push({ methode: anfrage.method, pfad: url.pathname, abfrage: url.searchParams });
    const senden = (status, text) => {
      rueckgabe.writeHead(status, { "content-type": "application/json" });
      rueckgabe.end(text);
    };
    if (anfrage.headers.authorization !== `Bearer ${schluessel}`) return senden(401, "{}");
    if (stoerung?.trifft(url)) return senden(stoerung.status, stoerung.text);
    const daten = antwortDaten(stand, url);
    return daten === null ? senden(404, "{}") : senden(200, JSON.stringify(daten));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    adresse: `http://127.0.0.1:${server.address().port}`,
    aufrufe,
    schliessen: () => server.close(),
  };
}
