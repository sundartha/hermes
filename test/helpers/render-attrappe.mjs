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
const HEADER_PFAD = "/*";

export function webInDatei(header) {
  return {
    type: "web",
    runtime: "static",
    name: WEB,
    autoDeploy: false,
    buildCommand: BAU_AGENT,
    staticPublishPath: "dist",
    routes: [{ type: "rewrite", source: "/*", destination: "/index.html" }],
    headers: [{ path: HEADER_PFAD, name: "X-Frame-Options", value: header }],
  };
}

export function webAmRender(header) {
  const web = grunddienst(WEB, "static_site", {
    buildCommand: BAU_AGENT,
    publishPath: "dist",
    url: `https://${WEB}.onrender.com`,
    buildPlan: "starter",
  });
  for (const feld of ["plan", "region", "numInstances", "env", "runtime", "maxShutdownDelaySeconds"]) {
    Reflect.deleteProperty(web.serviceDetails, feld);
  }
  return { dienst: web, header: [{ id: "hdr-web", path: HEADER_PFAD, name: "X-Frame-Options", value: header }] };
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

export function arbeiterAmRender(name = ARBEITER) {
  return grunddienst(name, "background_worker", {
    envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: START_ARBEITER },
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
    gruppen: [{ id: "evg-gemeinsam", name: GRUPPE, ownerId: "tea-erfunden", serviceLinks: [{ id: agent.id, name: AGENT, type: "web_service" }] }],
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

function dienstTeil(stand, dienst, teil) {
  if (teil === "custom-domains" && !ARTEN_MIT_EIGENEN_DOMAINS.has(dienst.type)) return null;
  const listen = {
    "env-vars": () => ["envVar", Object.entries(stand.variablen[dienst.id] ?? {}).map(([key, value]) => ({ key, value }))],
    "custom-domains": () => ["customDomain", (stand.domains[dienst.id] ?? []).map(domainAntwort)],
    headers: () => ["header", stand.header?.[dienst.id] ?? []],
  };
  return listen[teil]?.() ?? null;
}

function kontoListe(stand, art) {
  const listen = {
    services: () => ["service", stand.dienste],
    "env-groups": () => ["envGroup", stand.gruppen],
    postgres: () => ["postgres", []],
    "key-value": () => ["keyValue", []],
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
    const liste = kontoListe(stand, art);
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
