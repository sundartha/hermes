import { cwd } from "node:process";

import { Abbruch } from "./ausgabe.mjs";

const GITHUB_API_STANDARD = "https://api.github.com";
const GITHUB_SERVER_STANDARD = "https://github.com";
export const RENDER_API_STANDARD = "https://api.render.com/v1";
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[\w./-]*)?$/;
const BETTER_STACK_HOST = /^(?:[a-z0-9-]+\.)*(?:betterstack\.com|betteruptime\.com)$/;
const DIENST_ADRESSE = /^https:\/\/[a-z0-9.-]{1,200}(?::\d{1,5})?\/?$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/;
const PFAD = /^\S.{0,1023}$/;
const SCHLUSS_STRICH = /\/+$/;
const STATUS_TELNYX_STANDARD = "https://status.telnyx.com/api/v2/status.json";
const STATUS_ELEVENLABS_STANDARD = "https://status.elevenlabs.io/api/v2/status.json";
const HEARTBEAT_NACHTLAUF = "BETTER_STACK_HEARTBEAT_NACHTLAUF";
const METRIK_ZUGAENGE = ["STAGING_METRIK_URL", "STAGING_METRIK_TOKEN"];

export const STAGING_BAU_SCHWELLE = 30;
export const STAGING_SOFORT_PFADE = Object.freeze([
  "src/telephony/**",
  "src/routes/**",
  "src/mcp/routen/**",
  "src/kundenkonto/routen/**",
  "src/kundenkonto/request-tenant.ts",
  "src/elevenlabs/**",
  "src/consult/**",
  "src/anrufe/**",
  "src/begriffe/**",
  "src/utils/ergebnis-oder-null.ts",
  "src/nummern/inbound-trunk-beleg.ts",
  "src/nummern/nummern-port.ts",
  "src/nummern/nummern-registrierung.ts",
]);
export const RENDER_AUSGENOMMENE_PFADE = Object.freeze([
  "docs/**",
  "**/*.md",
  "test/**",
  "apps/web/test/**",
  "scripts/**",
  "tools/**",
  ".github/**",
]);

function muster(ausdruck) {
  return (wert) => ausdruck.test(wert);
}

function jsonObjekt(wert) {
  try {
    const daten = JSON.parse(wert);
    return typeof daten === "object" && !Array.isArray(daten);
  } catch {
    return false;
  }
}

export function standardOderLoopback(standard) {
  return (wert) => wert === standard || LOOPBACK.test(wert);
}

function httpsOderLoopback(wert) {
  return /^https:\/\/\S{1,1000}$/.test(wert) || LOOPBACK.test(wert);
}

function betterStackAdresse(wert) {
  if (LOOPBACK.test(wert)) return true;
  if (!URL.canParse(wert)) return false;
  const { protocol, hostname, username, password } = new URL(wert);
  return protocol === "https:" && !username && !password && BETTER_STACK_HOST.test(hostname);
}

function dienstAdresse(wert) {
  return DIENST_ADRESSE.test(wert) || LOOPBACK.test(wert);
}

const REGELN = new Map([
  ["GITHUB_TOKEN", muster(/^\S{1,1024}$/)],
  ["GITHUB_REPOSITORY", muster(/^[\w.-]{1,100}\/[\w.-]{1,100}$/)],
  ["GITHUB_API_URL", standardOderLoopback(GITHUB_API_STANDARD)],
  ["GITHUB_SERVER_URL", standardOderLoopback(GITHUB_SERVER_STANDARD)],
  ["GITHUB_RUN_ID", muster(/^\d{1,20}$/)],
  ["GITHUB_EVENT_NAME", muster(/^[a-z_]{1,40}$/)],
  ["GITHUB_EVENT_PATH", muster(PFAD)],
  ["GITHUB_ACTOR", muster(LOGIN)],
  ["GITHUB_TRIGGERING_ACTOR", muster(LOGIN)],
  ["GITHUB_REF", muster(/^refs\/[\w./-]{1,200}$/)],
  ["GITHUB_OUTPUT", muster(PFAD)],
  ["GITHUB_STEP_SUMMARY", muster(PFAD)],
  ["GITHUB_WORKSPACE", muster(PFAD)],
  ["STAGING_URL", dienstAdresse],
  ["PRODUKTION_URL", dienstAdresse],
  ["ABSICHTLICH_ROT", muster(/^(?:true|false)$/)],
  ["LOESCHEN_BESTAETIGT", muster(/^(?:true|false)$/)],
  ["AUSROLLEN_STAND", jsonObjekt],
  ["RENDER_API_KEY", muster(/^\S{1,512}$/)],
  ["RENDER_API_URL", standardOderLoopback(RENDER_API_STANDARD)],
  ["RENDER_SERVICE_ID", muster(/^srv-[a-z0-9]{1,60}$/)],
  ["HERMES_DEPLOY_TOKEN", muster(/^\S{32,512}$/)],
  ["STAGING_STATUS_TOKEN", muster(/^\S{32,512}$/)],
  ["BETTER_STACK_ALERT_URL", betterStackAdresse],
  ["SLACK_ALERT_URL", httpsOderLoopback],
  [HEARTBEAT_NACHTLAUF, httpsOderLoopback],
  ["STATUS_TELNYX_URL", standardOderLoopback(STATUS_TELNYX_STANDARD)],
  ["STATUS_ELEVENLABS_URL", standardOderLoopback(STATUS_ELEVENLABS_STANDARD)],
  ["GITHUB_ACTIONS", muster(/^(?:true|false)$/)],
  ["STAGING_METRIK_URL", httpsOderLoopback],
  ["STAGING_METRIK_TOKEN", muster(/^\S{1,1024}$/)],
]);

const GITHUB_PFLICHT = ["GITHUB_TOKEN", "GITHUB_REPOSITORY"];
const GEHEIM = [
  "GITHUB_TOKEN",
  "RENDER_API_KEY",
  "HERMES_DEPLOY_TOKEN",
  "STAGING_STATUS_TOKEN",
  "BETTER_STACK_ALERT_URL",
  "SLACK_ALERT_URL",
  HEARTBEAT_NACHTLAUF,
  ...METRIK_ZUGAENGE,
];
const NOTFALL_AKTEURE = ["GITHUB_ACTIONS", "GITHUB_ACTOR", "GITHUB_TRIGGERING_ACTOR"];

const BEFEHLE = new Map([
  [
    "staging",
    {
      pflicht: ["STAGING_URL", "STAGING_STATUS_TOKEN", ...GITHUB_PFLICHT],
      freiwillig: ["GITHUB_API_URL", "ABSICHTLICH_ROT", "RENDER_API_KEY", "RENDER_API_URL"],
    },
  ],
  [
    "staging-entscheiden",
    {
      pflicht: [...GITHUB_PFLICHT, "GITHUB_EVENT_NAME"],
      freiwillig: ["GITHUB_API_URL", "GITHUB_OUTPUT"],
    },
  ],
  ["staging-bauen", { pflicht: ["RENDER_API_KEY"], freiwillig: ["RENDER_API_URL"] }],
  ["staging-autodeploy", { pflicht: ["RENDER_API_KEY"], freiwillig: ["RENDER_API_URL"] }],
  [
    "hoertest",
    {
      pflicht: [...GITHUB_PFLICHT, "GITHUB_RUN_ID"],
      freiwillig: [
        "GITHUB_API_URL",
        "GITHUB_SERVER_URL",
        "SLACK_ALERT_URL",
        "STATUS_TELNYX_URL",
        "STATUS_ELEVENLABS_URL",
      ],
      tolerant: ["BETTER_STACK_ALERT_URL"],
    },
  ],
  [
    "alarmprobe",
    {
      pflicht: ["GITHUB_REPOSITORY", "GITHUB_RUN_ID"],
      freiwillig: ["GITHUB_SERVER_URL", "SLACK_ALERT_URL"],
    },
  ],
  [
    "pruefung",
    {
      pflicht: ["GITHUB_REPOSITORY", "GITHUB_RUN_ID"],
      freiwillig: ["GITHUB_SERVER_URL", "GITHUB_STEP_SUMMARY", "SLACK_ALERT_URL"],
    },
  ],
  [
    "zurueckrollen",
    {
      pflicht: ["RENDER_API_KEY", "RENDER_SERVICE_ID", "PRODUKTION_URL"],
      freiwillig: ["RENDER_API_URL", "GITHUB_WORKSPACE", ...NOTFALL_AKTEURE],
    },
  ],
  [
    "ausrollen",
    {
      pflicht: [...GITHUB_PFLICHT, "PRODUKTION_URL", "RENDER_API_KEY"],
      freiwillig: [
        "GITHUB_API_URL",
        "RENDER_API_URL",
        "GITHUB_WORKSPACE",
        "GITHUB_OUTPUT",
        "LOESCHEN_BESTAETIGT",
        ...NOTFALL_AKTEURE,
      ],
    },
  ],
  [
    "ausrollen-melden",
    {
      pflicht: ["GITHUB_REPOSITORY", "GITHUB_RUN_ID", "AUSROLLEN_STAND"],
      freiwillig: ["GITHUB_SERVER_URL", "SLACK_ALERT_URL"],
    },
  ],
  [
    "ausrollen-nachschau",
    {
      pflicht: ["GITHUB_REPOSITORY", "GITHUB_RUN_ID", "AUSROLLEN_STAND", "RENDER_SERVICE_ID"],
      freiwillig: ["GITHUB_SERVER_URL", "SLACK_ALERT_URL"],
      tolerant: METRIK_ZUGAENGE,
    },
  ],
  [
    "anrufpause",
    {
      pflicht: ["HERMES_DEPLOY_TOKEN", "PRODUKTION_URL"],
      freiwillig: NOTFALL_AKTEURE,
    },
  ],
  ["heartbeat", { pflicht: [], freiwillig: [], tolerant: [HEARTBEAT_NACHTLAUF] }],
]);

function gueltig(name, wert) {
  return typeof wert === "string" && REGELN.get(name)(wert);
}

function gueltigOderNull(name, umgebung) {
  return gueltig(name, umgebung[name]) ? umgebung[name] : null;
}

function ungueltigeNamen({ pflicht, freiwillig }, umgebung) {
  const fehlend = pflicht.filter((name) => !gueltig(name, umgebung[name]));
  const falsch = freiwillig.filter(
    (name) => Boolean(umgebung[name]) && !gueltig(name, umgebung[name]),
  );
  return [...fehlend, ...falsch];
}

function adresse(wert, standard) {
  return (wert || standard).replace(SCHLUSS_STRICH, "");
}

function anbieterStatusBauen(umgebung) {
  return [
    { name: "Telnyx", url: umgebung.STATUS_TELNYX_URL || STATUS_TELNYX_STANDARD },
    { name: "ElevenLabs", url: umgebung.STATUS_ELEVENLABS_URL || STATUS_ELEVENLABS_STANDARD },
  ];
}

function werteBauen(umgebung) {
  return {
    githubUrl: adresse(umgebung.GITHUB_API_URL, GITHUB_API_STANDARD),
    githubToken: umgebung.GITHUB_TOKEN,
    repository: umgebung.GITHUB_REPOSITORY,
    serverUrl: adresse(umgebung.GITHUB_SERVER_URL, GITHUB_SERVER_STANDARD),
    runId: umgebung.GITHUB_RUN_ID,
    ereignisName: umgebung.GITHUB_EVENT_NAME,
    ereignisPfad: umgebung.GITHUB_EVENT_PATH,
    akteure: [umgebung.GITHUB_ACTOR, umgebung.GITHUB_TRIGGERING_ACTOR].filter(Boolean),
    inActions: umgebung.GITHUB_ACTIONS === "true",
    ref: umgebung.GITHUB_REF || null,
    ausgabeDatei: umgebung.GITHUB_OUTPUT || null,
    schrittZusammenfassung: umgebung.GITHUB_STEP_SUMMARY || null,
    repoDir: umgebung.GITHUB_WORKSPACE || cwd(),
    stagingUrl: umgebung.STAGING_URL && adresse(umgebung.STAGING_URL),
    produktionUrl: umgebung.PRODUKTION_URL && adresse(umgebung.PRODUKTION_URL),
    absichtlichRot: umgebung.ABSICHTLICH_ROT === "true",
    loeschenBestaetigt: umgebung.LOESCHEN_BESTAETIGT === "true",
    ausrollenStand: umgebung.AUSROLLEN_STAND,
    renderUrl: adresse(umgebung.RENDER_API_URL, RENDER_API_STANDARD),
    renderSchluessel: umgebung.RENDER_API_KEY,
    serviceId: umgebung.RENDER_SERVICE_ID,
    deployToken: umgebung.HERMES_DEPLOY_TOKEN,
    statusToken: umgebung.STAGING_STATUS_TOKEN,
    vorfallUrl: gueltigOderNull("BETTER_STACK_ALERT_URL", umgebung),
    slackUrl: umgebung.SLACK_ALERT_URL || null,
    anbieterStatus: anbieterStatusBauen(umgebung),
    metrikUrl: gueltigOderNull("STAGING_METRIK_URL", umgebung),
    metrikToken: gueltigOderNull("STAGING_METRIK_TOKEN", umgebung),
    heartbeatNachtlaufUrl: gueltigOderNull(HEARTBEAT_NACHTLAUF, umgebung),
  };
}

function maskenWirken(regeln, umgebung) {
  return umgebung.GITHUB_ACTIONS === "true" || !regeln.freiwillig.includes("GITHUB_ACTIONS");
}

export function einstellungenLesen(befehl, umgebung, ausgabe) {
  const regeln = BEFEHLE.get(befehl);
  const falsch = ungueltigeNamen(regeln, umgebung);
  for (const name of falsch) ausgabe.melde("einstellung_ungueltig", { name });
  if (falsch.length > 0) throw new Abbruch("einstellungen");
  for (const name of regeln.tolerant ?? [])
    if (name === "BETTER_STACK_ALERT_URL" && umgebung[name] && !gueltig(name, umgebung[name]))
      ausgabe.melde("betterstack_adresse_verworfen", { name });
  const eigene = [...regeln.pflicht, ...regeln.freiwillig, ...(regeln.tolerant ?? [])];
  const geheimnisse = GEHEIM.filter(
    (name) => eigene.includes(name) && gueltig(name, umgebung[name]),
  ).map((name) => umgebung[name]);
  if (maskenWirken(regeln, umgebung)) ausgabe.maskiere(geheimnisse);
  return Object.freeze(werteBauen(umgebung));
}
