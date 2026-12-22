import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";
import pg from "pg";

import { config } from "../../src/config.ts";
import { hauptPoolOptionen } from "../../src/utils/pg-pool.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { BASE_ENV, ROOT, makeConfigOverrides, tempDataDir } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const ADRESSE = "postgres://pool-attrappe.invalid/hermes";
const PORTAL_ROLLE_OHNE_RLS_UMGEHUNG = { is_su: "off", rolbypassrls: false };
const KIND_FRIST_MS = 30_000;
const POOL_ZEILE = "POOL ";

const ZAEHLENDER_POOL_IM_KIND = `import pg from "pg";
import { EventEmitter } from "node:events";
pg.Pool = class ZaehlenderPool extends EventEmitter {
  constructor(optionen) { super(); console.log(${JSON.stringify(POOL_ZEILE)} + JSON.stringify(optionen)); }
  async connect() { throw new Error("die Attrappe verbindet nicht"); }
  async end() {}
};
const speicher = await import("./src/store.js");
await speicher.oeffneSpeicher();`;

const { withConfig } = makeConfigOverrides(config);

function zaehlenderPool(t) {
  const echterPool = pg.Pool;
  t.after(() => {
    pg.Pool = echterPool;
  });
  const erzeugt = [];
  pg.Pool = class ZaehlenderPool extends EventEmitter {
    constructor(optionen) {
      super();
      erzeugt.push(optionen);
    }

    async connect() {
      return { query: async () => ({ rows: [PORTAL_ROLLE_OHNE_RLS_UMGEHUNG] }), release: () => {} };
    }

    async end() {}
  };
  return erzeugt;
}

async function fehlerVon(aufgabe) {
  try {
    await aufgabe();
  } catch (fehler) {
    return fehler;
  }
  return null;
}

function webLoginVerdrahten() {
  return wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config,
    store: {},
    audit: () => {},
    provision: async () => ({ ok: true }),
    zeitplan: { plane: async () => {} },
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
}

function speicherOeffnenImKind(datenbankAdresse) {
  const lauf = spawnSync(process.execPath, ["--input-type=module", "-e", ZAEHLENDER_POOL_IM_KIND], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, DATA_DIR: tempDataDir(), DATABASE_URL: datenbankAdresse }),
    encoding: "utf8",
    timeout: KIND_FRIST_MS,
  });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  const poolZeilen = lauf.stdout.split("\n").filter((zeile) => zeile.startsWith(POOL_ZEILE));
  const pools = poolZeilen.map((zeile) => JSON.parse(zeile.slice(POOL_ZEILE.length)));
  return { status: lauf.status, ausgabe, pools };
}

test("Web-Login ohne Datenbankadresse: das Portal lehnt mit DATABASE_URL ab und legt keinen Pool an", async (t) => {
  const erzeugt = zaehlenderPool(t);
  const fehler = await withConfig("databaseUrl", "", () => fehlerVon(webLoginVerdrahten));
  assert.match(fehler?.message ?? "", /DATABASE_URL/, "erwartet: der Portal-Pool ohne Datenbankadresse wirft einen Fehler, der DATABASE_URL nennt");
  assert.equal(erzeugt.length, 0, "erwartet: ohne Datenbankadresse entsteht kein pg.Pool");
});

test("Speicher ohne Datenbankadresse: oeffneSpeicher bricht mit DATABASE_URL ab und legt keinen Pool an", () => {
  const { status, ausgabe, pools } = speicherOeffnenImKind("");
  assert.notEqual(status, 0, `erwartet: ohne Datenbankadresse oeffnet der Speicher nicht:\n${ausgabe}`);
  assert.match(ausgabe, /DATABASE_URL/, `erwartet: der Abbruch nennt DATABASE_URL:\n${ausgabe}`);
  assert.deepEqual(pools, [], "erwartet: ohne Datenbankadresse entsteht kein pg.Pool");
});

test("Speicher mit Datenbankadresse: genau ein Pool mit den Optionen des Haupt-Pools", () => {
  const { ausgabe, pools } = speicherOeffnenImKind(ADRESSE);
  assert.deepEqual(pools, [hauptPoolOptionen(ADRESSE)], `erwartet: genau ein Pool mit hauptPoolOptionen der Adresse:\n${ausgabe}`);
});
