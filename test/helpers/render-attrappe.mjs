import { createServer } from "node:http";

const SEITE_STANDARD = 20;
const SEITE_HOECHSTENS = 100;
const HERMES_REPO = "https://github.com/sundartha/hermes";
const BAU_AGENT = "npm install";
const START_AGENT = "npm start";
const BAU_WEB = "npm ci && npm run build";
const REGION = "frankfurt";
const ROUTE = { type: "rewrite", source: "/app/*", destination: "/app/index.html" };
const KOPFZEILE = { path: "/*", name: "X-Frame-Options", value: "DENY" };

function dateiAgent() {
  return {
    type: "web",
    name: "vodafone-agent",
    repo: HERMES_REPO,
    branch: "master",
    region: REGION,
    runtime: "node",
    plan: "starter",
    buildCommand: BAU_AGENT,
    startCommand: START_AGENT,
    healthCheckPath: "/healthz",
    autoDeploy: false,
    domains: ["app.sundartha.com"],
    buildFilter: { ignoredPaths: ["docs/**", "test/**"] },
    envVars: [
      { key: "ANTHROPIC_API_KEY", sync: false },
      { key: "CLAUDE_MODEL", value: "claude-haiku-4-5" },
      { key: "CALL_SUMMARY_TIMEOUT_MS", value: "20000" },
      { key: "ALLOWED_COUNTRY_CODES", value: "+49,+33,+44" },
      { key: "ELEVENLABS_TTS_TOKEN_TTL_MS", value: "60000" },
    ],
  };
}

function dateiWeb() {
  return {
    type: "web",
    runtime: "static",
    name: "hermes-web",
    repo: HERMES_REPO,
    branch: "master",
    autoDeployTrigger: "off",
    rootDir: "apps/web",
    buildCommand: BAU_WEB,
    staticPublishPath: "dist",
    envVars: [{ key: "PUBLIC_GATEWAY_URL", value: "https://app.sundartha.com" }],
    buildFilter: { paths: ["apps/web/**"], ignoredPaths: ["apps/web/test/**"] },
    routes: [{ ...ROUTE }],
    headers: [{ ...KOPFZEILE }],
  };
}

export function blaupause() {
  return {
    services: [dateiAgent(), dateiWeb()],
    databases: [
      {
        name: "hermes-db",
        plan: "basic_256mb",
        region: REGION,
        postgresMajorVersion: "16",
        databaseName: "hermes_daten",
        user: "hermes_nutzer",
        diskSizeGB: 15,
      },
    ],
  };
}

export function dienstAmRender(name, abweichend = {}) {
  return {
    id: `srv-${name.replaceAll("-", "")}`,
    name,
    slug: name,
    ownerId: "tea-erfunden",
    type: "web_service",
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
    dashboardUrl: `https://dashboard.render.com/web/${name}`,
    serviceDetails: {
      env: "node",
      runtime: "node",
      envSpecificDetails: { buildCommand: BAU_AGENT, startCommand: START_AGENT },
      plan: "starter",
      region: REGION,
      numInstances: 1,
      buildPlan: "starter",
      healthCheckPath: "/healthz",
      maxShutdownDelaySeconds: 30,
      openPorts: [{ port: 10000, protocol: "TCP" }],
      previews: { generation: "off" },
      pullRequestPreviewsEnabled: "no",
      renderSubdomainPolicy: "enabled",
      url: `https://${name}.onrender.com`,
    },
    ...abweichend,
  };
}

function webAmRender() {
  return dienstAmRender("hermes-web", {
    type: "static_site",
    rootDir: "apps/web",
    buildFilter: { paths: ["apps/web/**"], ignoredPaths: ["apps/web/test/**"] },
    serviceDetails: {
      buildCommand: BAU_WEB,
      publishPath: "dist",
      buildPlan: "starter",
      previews: { generation: "off" },
      pullRequestPreviewsEnabled: "no",
      renderSubdomainPolicy: "enabled",
      url: "https://hermes-web.onrender.com",
    },
  });
}

export function datenbankAmRender(name, abweichend = {}) {
  return {
    id: `dpg-${name.replaceAll("-", "")}`,
    name,
    plan: "basic_256mb",
    region: REGION,
    version: "16",
    databaseName: "hermes_daten",
    databaseUser: "hermes_nutzer",
    diskSizeGB: 15,
    diskAutoscalingEnabled: false,
    highAvailabilityEnabled: false,
    connectionPool: "none",
    readReplicas: [],
    role: "primary",
    status: "available",
    suspended: "not_suspended",
    suspenders: [],
    ipAllowList: [{ cidrBlock: "203.0.113.7/32", description: "buero" }],
    owner: { id: "tea-erfunden", name: "Erfunden", email: "erfunden@example.com", type: "team" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    dashboardUrl: `https://dashboard.render.com/d/${name}`,
    ...abweichend,
  };
}

export function renderStand(geheimerWert) {
  return {
    dienste: [
      dienstAmRender("vodafone-agent", { buildFilter: { paths: [], ignoredPaths: ["docs/**", "test/**"] } }),
      webAmRender(),
    ],
    variablen: {
      "vodafone-agent": {
        ANTHROPIC_API_KEY: geheimerWert,
        CLAUDE_MODEL: "claude-haiku-4-5",
        CALL_SUMMARY_TIMEOUT_MS: "20000",
        ALLOWED_COUNTRY_CODES: "+49,+33,+44",
        ELEVENLABS_TTS_TOKEN_TTL_MS: "60000",
      },
      "hermes-web": { PUBLIC_GATEWAY_URL: "https://app.sundartha.com" },
    },
    domains: { "vodafone-agent": ["app.sundartha.com"] },
    routen: { "hermes-web": [{ ...ROUTE }] },
    kopfzeilen: { "hermes-web": [{ ...KOPFZEILE }] },
    datenbanken: [datenbankAmRender("hermes-db")],
    gruppen: [],
    speicher: [],
  };
}

function domainAntwort(name) {
  return {
    id: "cdm-erfunden",
    name,
    domainType: "subdomain",
    publicSuffix: "com",
    redirectForName: "",
    verificationStatus: "verified",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function dienstTeil(stand, dienst, teil) {
  switch (teil) {
    case "env-vars":
      return ["envVar", Object.entries(stand.variablen[dienst.name] ?? {}).map(([key, value]) => ({ key, value }))];
    case "custom-domains":
      return ["customDomain", (stand.domains[dienst.name] ?? []).map(domainAntwort)];
    case "routes":
      return ["route", (stand.routen[dienst.name] ?? []).map((route, priority) => ({ id: `rdr-${priority}`, priority, ...route }))];
    case "headers":
      return ["header", (stand.kopfzeilen[dienst.name] ?? []).map((zeile, stelle) => ({ id: `hdr-${stelle}`, ...zeile }))];
    default:
      return null;
  }
}

function kontoListe(stand, art) {
  const listen = {
    services: ["service", stand.dienste],
    postgres: ["postgres", stand.datenbanken],
    "env-groups": ["envGroup", stand.gruppen.map((gruppe) => ({ ...gruppe, envVars: undefined }))],
    "key-value": ["keyValue", stand.speicher],
    disks: ["disk", []],
  };
  return listen[art] ?? null;
}

function einzeln(stand, art, id) {
  const bestand = { services: stand.dienste, postgres: stand.datenbanken, "env-groups": stand.gruppen, "key-value": stand.speicher };
  return bestand[art]?.find((eintrag) => eintrag.id === id) ?? null;
}

function seite([huelle, eintraege], url, ohneCursor) {
  const groesse = Math.min(Number(url.searchParams.get("limit")) || SEITE_STANDARD, SEITE_HOECHSTENS);
  const cursor = url.searchParams.get("cursor");
  const ab = cursor === null ? 0 : Number(cursor.replace("cur", "")) + 1;
  return eintraege
    .slice(ab, ab + groesse)
    .map((eintrag, stelle) => (ohneCursor ? { [huelle]: eintrag } : { [huelle]: eintrag, cursor: `cur${ab + stelle}` }));
}

function antwortDaten(stand, url, ohneCursor) {
  const [art, id, teil] = url.pathname.split("/").slice(1);
  if (id === undefined) {
    const liste = kontoListe(stand, art);
    return liste && seite(liste, url, ohneCursor);
  }
  const eintrag = einzeln(stand, art, id);
  if (eintrag === null || teil === undefined) return eintrag;
  const liste = dienstTeil(stand, eintrag, teil);
  return liste && seite(liste, url, ohneCursor);
}

export async function renderAttrappe(stand, { schluessel, stoerung = null, ohneCursor = false }) {
  const aufrufe = [];
  const server = createServer((anfrage, rueckgabe) => {
    const url = new URL(anfrage.url, "http://render.example");
    aufrufe.push({ methode: anfrage.method, pfad: url.pathname });
    const senden = (status, text) => {
      rueckgabe.writeHead(status, { "content-type": "application/json" });
      rueckgabe.end(text);
    };
    if (anfrage.headers.authorization !== `Bearer ${schluessel}`) return senden(401, "{}");
    if (stoerung?.trifft(url)) return senden(stoerung.status, stoerung.text);
    const daten = antwortDaten(stand, url, ohneCursor);
    return daten === null ? senden(404, "{}") : senden(200, JSON.stringify(daten));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    adresse: `http://127.0.0.1:${server.address().port}`,
    aufrufe,
    schliessen: () => server.close(),
  };
}
