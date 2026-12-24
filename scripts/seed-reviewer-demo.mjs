#!/usr/bin/env node
import { env } from "node:process";
import { parseArgs } from "node:util";
import {
  REVIEWER_SEED_CALLS,
  applyReviewerSeedAndPersist,
  leseSeedAnrufe,
  reviewerSeedEndedAtIso,
  zaehleSeedAnrufeImFenster,
} from "./lib/reviewer-demo-seed.mjs";
import { KYC_OUTBOUND_MIN } from "../src/begriffe/mandant.ts";

const EXIT_ABORT = 1;
const PREFIX = "[seed-reviewer-demo]";
const USAGE =
  "Aufruf: node scripts/seed-reviewer-demo.mjs [--apply --tenant <ID> [--dienst-gestoppt]]\n" +
  "Ohne --apply: Trockenlauf, es wird nichts geschrieben.\n" +
  "--apply braucht in HERMES_TEST_POSTGRES_URL ein lokales Postgres fuer den Schema-Vergleich.";
const PG_ABORT =
  "Abbruch: --apply verlangt --dienst-gestoppt. Den Dienst VOR dem Lauf stoppen und " +
  "danach starten - der pg-Flush schreibt ALLE Mandanten zurueck und loescht fehlende Zeilen; " +
  "bei laufendem Dienst gingen die Seed-Zeilen verloren oder dessen Schreibungen (auch " +
  "Nutzungs- und Budget-Zaehler) wuerden ueberschrieben.";

function abort(message) {
  console.error(`${PREFIX} ${message}`);
  process.exit(EXIT_ABORT);
}

async function orAbort(action) {
  try {
    return await action();
  } catch (err) {
    return abort(`Abbruch: ${err.message || err.code || String(err)}`);
  }
}

function readOptions() {
  try {
    return parseArgs({
      options: {
        apply: { type: "boolean", default: false },
        tenant: { type: "string" },
        "dienst-gestoppt": { type: "boolean", default: false },
      },
    }).values;
  } catch (err) {
    return abort(`${err.message}\n${USAGE}`);
  }
}

function printDryRun() {
  for (const entry of REVIEWER_SEED_CALLS) {
    console.log(`${PREFIX} Anruf eingehend von ${entry.from}: ${entry.summary}`);
    for (const text of entry.actionItems) console.log(`${PREFIX}   Action Item: ${text}`);
  }
  console.log(`${PREFIX} Trockenlauf - nichts geschrieben. Schreiben mit --apply --tenant <ID>.`);
}

async function warnIfNotSubscriber(store, tenantId) {
  if (await store.tenantActiveSubscriber(tenantId, KYC_OUTBOUND_MIN)) return;
  console.warn(
    `${PREFIX} Hinweis: Outbound bleibt gesperrt, bis Abo und Verifikation echt bestehen.`,
  );
}

async function warnIfInsideCostWindow(store, tenantId, endedAtIso) {
  const calls = await leseSeedAnrufe(store, tenantId);
  const inside = await zaehleSeedAnrufeImFenster(store, tenantId, { endedAtIso, calls });
  if (inside === 0) return;
  console.warn(
    `${PREFIX} Hinweis: ${inside} vorhandene Seed-Anrufe liegen in den Fenstern der ` +
      "Kosten-Ueberwachung (Fenster seit dem ersten Lauf vergroessert?) - moeglicher " +
      "Fehlalarm. Das Skript datiert vorhandene Anrufe nicht um.",
  );
}

const BELEG_FENSTER_TAGE = 7;
const HERZSCHLAG_FENSTER_H = 6;
const MS_JE_TAG = 86_400_000;

function seedEndedAtIso() {
  return reviewerSeedEndedAtIso({
    nowMs: Date.now(),
    belegFensterMs: BELEG_FENSTER_TAGE * MS_JE_TAG,
    heartbeatFensterH: HERZSCHLAG_FENSTER_H,
  });
}

async function openStore({ databaseUrl }) {
  const { expectedSchemaColumns, openPgStoreWithoutMigration } =
    await import("./lib/pg-schema-abgleich.mjs");
  const { createPgPoolRunner } = await import("../src/store/pg-runner.js");
  const { runner, close } = await createPgPoolRunner(databaseUrl);
  try {
    const expected = await expectedSchemaColumns(env.HERMES_TEST_POSTGRES_URL);
    return { store: await openPgStoreWithoutMigration(runner, expected), close };
  } catch (err) {
    await close();
    throw err;
  }
}

async function applySeed(store, tenantId) {
  const endedAtIso = seedEndedAtIso();
  const counts = await orAbort(() => applyReviewerSeedAndPersist(store, tenantId, endedAtIso));
  await warnIfNotSubscriber(store, tenantId);
  await warnIfInsideCostWindow(store, tenantId, endedAtIso);
  const { callsCreated, itemsCreated } = counts;
  if (callsCreated === 0 && itemsCreated === 0) console.log(`${PREFIX} nichts zu tun.`);
  else console.log(`${PREFIX} angelegt: ${callsCreated} Anrufe, ${itemsCreated} Action Items.`);
  return counts;
}

async function main() {
  const options = readOptions();
  if (!options.apply) return printDryRun();
  if (!options.tenant) return abort(`--apply verlangt --tenant <ID>.\n${USAGE}`);
  const { config } = await import("../src/config.ts");
  if (!options["dienst-gestoppt"]) return abort(PG_ABORT);
  const { store, close } = await orAbort(() => openStore(config.store));
  await applySeed(store, options.tenant);
  return close();
}

await main();
