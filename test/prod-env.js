import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parse } from "yaml";
import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, PLAN_PRICE_BOOT_ENV } from "./helpers.js";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "./gemeinsam/erfundene-geheimnisse.js";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const GATEWAY_DIENST = "Hermes";

function variablenAus(datei, name) {
  const { services } = parse(fs.readFileSync(path.join(REPO_ROOT, datei), "utf8"));
  const gefunden = services.find((dienst) => dienst.name === name);
  if (!gefunden) throw new Error(`Der Dienst ${name} fehlt in ${datei}`);
  return gefunden.envVars;
}

export function warteschlangeAus(datei, name) {
  const eintraege = variablenAus(datei, name).filter(({ key }) => key === "QUEUE_BACKEND");
  return Object.fromEntries(eintraege.map(({ key, value }) => [key, value]));
}

const GATEWAY_VARIABLEN = variablenAus("render.yaml", GATEWAY_DIENST);
const DASHBOARD_ONLY_KEYS = GATEWAY_VARIABLEN.filter((variable) => variable.sync === false).map((variable) => variable.key);

export const RENDER_ENV = Object.freeze(
  Object.fromEntries(GATEWAY_VARIABLEN.map(({ key, value }) => [key, String(value ?? "")])),
);

export const PROD_DUMMY_SECRETS = Object.freeze({
  ANTHROPIC_API_KEY: "test-anthropic-key",
  TELNYX_API_KEY: "",
  DASHBOARD_PASSWORD: "",
  MCP_AUTH_TOKEN: "",
  PROFILES_JSON: "",
  PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
  STRIPE_SECRET_KEY: BASE_ENV.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: BASE_ENV.STRIPE_WEBHOOK_SECRET,
  ...PLAN_PRICE_BOOT_ENV,
});

export const PROD_ENV_EXEMPTIONS = Object.freeze({
  DATABASE_URL: "die Adresse kommt vom Speicher der Testhilfe (pglite) oder vom Aufrufer, nie aus dem Blueprint",
  QUEUE_BACKEND: "pg-boss braucht echtes Postgres, pglite reicht nicht; k4-verdrahtung-serverstart startet mit dem ausgelieferten Wert",
  WEB_DIST_DIR: "setzt einen apps/web-Build voraus, der in der Suite nicht existiert",
});

export function prodEnv(overrides = {}) {
  const ausgeliefert = Object.entries(RENDER_ENV).filter(([key]) => !(key in PROD_ENV_EXEMPTIONS));
  return { ...Object.fromEntries(ausgeliefert), ...PROD_DUMMY_SECRETS, ...overrides };
}

export function divergentGateKeys() {
  return Object.keys(RENDER_ENV).filter(
    (key) =>
      key in BASE_ENV &&
      !DASHBOARD_ONLY_KEYS.includes(key) &&
      !(key in PROD_ENV_EXEMPTIONS) &&
      String(BASE_ENV[key]) !== RENDER_ENV[key],
  );
}
