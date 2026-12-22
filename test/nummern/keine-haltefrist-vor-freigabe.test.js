import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mock, test } from "node:test";

import express from "express";

import { config } from "../../src/config.ts";
import { nummernFreigabe, runNummernAbgleich } from "../../src/nummern/eingang.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { ROOT } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_keine_haltefrist";
const NUMMER = "+4915799990091";
const NUMMER_ID = "num_keine_haltefrist";
const ANBIETER_NUMMER_ID = "pnum_keine_haltefrist";
const ABO = "sub_keine_haltefrist";
const HALTEFRIST_TAGE = "30";
const SEIT_MEHR_ALS_VIERZIG_TAGEN_GESPERRT = "2020-01-01T00:00:00.000Z";
const ALTER_FREIGABE_LAUF = "did-release";

function konfigurationAusUmgebung(umgebung) {
  const skript = [
    'import("./src/config.ts").then(({ config: geladen }) => {',
    "process.stdout.write(JSON.stringify(geladen));",
    "});",
  ].join("\n");
  const env = kindUmgebung({ NODE_ENV: "test", ...umgebung });
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", skript], { cwd: ROOT, env, encoding: "utf8" }));
}

async function gesperrterMandantMitLaufendemAbo(store, db) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject, suspended_at) VALUES ($1, 'suspended', $1, $2)`, [
    MANDANT,
    SEIT_MEHR_ALS_VIERZIG_TAGEN_GESPERRT,
  ]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [NUMMER_ID, MANDANT, NUMMER, ANBIETER_NUMMER_ID],
  );
  await store.init();
  await store.setTenantSubscription(MANDANT, { dauerhaft: true, zustand: "aktiv", subscriptionId: ABO });
}

function anbieterFreigabenAbfangen(t) {
  const freigaben = [];
  const schluesselVorher = config.telephony.telnyxApiKey;
  config.telephony.telnyxApiKey = TELNYX_RESERVIERUNG_SCHLUESSEL;
  t.after(() => {
    config.telephony.telnyxApiKey = schluesselVorher;
  });
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (methode === "DELETE" && String(adresse).endsWith(`/${ANBIETER_NUMMER_ID}`)) {
      freigaben.push(ANBIETER_NUMMER_ID);
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${String(adresse)})`);
  });
  return freigaben;
}

async function alleZeitplaeneLaufen({ store, runner, provisioning }) {
  const plaene = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: { ...webLoginBasisKonfiguration("https://api.workos.test"), provisioning },
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, eintrag) => plaene.push({ name, ...eintrag }) },
    nummern: { freigabe: nummernFreigabe, abgleich: runNummernAbgleich },
  });
  await zeitplaeneAnmelden();
  for (const plan of plaene) await plan.lauf().catch(plan.beiFehler);
  return plaene.map((plan) => plan.name);
}

async function nummernStatus(db) {
  const { rows } = await db.query(`SELECT status FROM number WHERE id = $1`, [NUMMER_ID]);
  return rows[0].status;
}

test("Kriterium 12: RELEASE_GRACE_DAYS=30 ändert an der Konfiguration nichts, der Wert wird nicht mehr gelesen", () => {
  const ohne = konfigurationAusUmgebung({});
  const mitHaltefrist = konfigurationAusUmgebung({ RELEASE_GRACE_DAYS: HALTEFRIST_TAGE });
  assert.deepEqual(mitHaltefrist, ohne, "RELEASE_GRACE_DAYS wird nicht mehr gelesen; die Konfiguration ist mit und ohne den Wert gleich");
});

test("Kriterium 12: mit RELEASE_GRACE_DAYS=30 bleibt die Nummer eines seit mehr als 40 Tagen gesperrten Kontos mit laufendem Abo nach allen Zeitplänen active, und did-release wird nicht angelegt", async (t) => {
  const { store, db, runner } = await makePgTestStore();
  await gesperrterMandantMitLaufendemAbo(store, db);
  const freigaben = anbieterFreigabenAbfangen(t);
  const stumm = [mock.method(console, "log", () => {}), mock.method(console, "warn", () => {}), mock.method(console, "error", () => {})];
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });

  const { provisioning } = konfigurationAusUmgebung({ RELEASE_GRACE_DAYS: HALTEFRIST_TAGE });
  const plaene = await alleZeitplaeneLaufen({ store, runner, provisioning });

  assert.equal(plaene.includes(ALTER_FREIGABE_LAUF), false, `der Zeitplan did-release wird nicht mehr angelegt (angelegt: ${plaene.join(",")})`);
  assert.deepEqual(freigaben, [], "ohne beendetes Abo geht keine Freigabe an Telnyx, auch nach Ablauf einer Haltefrist");
  assert.equal(await nummernStatus(db), "active", "die Nummer eines gesperrten Kontos mit laufendem Abo bleibt active");
});
