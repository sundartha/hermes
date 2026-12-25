import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";

import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { STRIPE_LESEN_SCHLUESSEL, TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const ZEITGRENZE_MS = 120_000;
const TELNYX_NUMMER = "+491701234567";

const SKRIPTE = [
  ["bootstrap-tenant.js", [TELNYX_NUMMER, "telnyx"]],
  ["check-setup.js", []],
  ["el-nummern-registrierung.mjs", []],
  ["erase-tenant.js", ["fremd-a", "--confirm"]],
  ["grant-admin.js", ["betreiber@team.test"]],
  ["nummern-ohne-konto.mjs", []],
  ["reconcile-orphan-accounts.js", []],
  ["seed-owner-number.js", [TELNYX_NUMMER, "telnyx"]],
  ["seed-reviewer-demo.mjs", ["--apply", "--tenant", "owner", "--dienst-gestoppt"]],
  ["unlock-tenant.js", ["owner", "--apply"]],
  ["telnyx-call-latency.mjs", ["--call", "call_ohne_datenbank"]],
];

const SCHLUESSEL_BIS_ZUM_SPEICHER = {
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_attrappe",
  WORKOS_MANAGEMENT_API_KEY: "workos-attrappe",
};

async function lauschenderDienst(t) {
  const verbindungen = [];
  const dienst = net.createServer((socket) => {
    verbindungen.push(socket);
    socket.destroy();
  });
  dienst.listen(0, "127.0.0.1");
  await once(dienst, "listening");
  t.after(() => dienst.close());
  return { port: String(dienst.address().port), anzahl: () => verbindungen.length };
}

for (const [skript, argumente] of SKRIPTE) {
  test(`${skript} ohne DATABASE_URL bricht ab, nennt DATABASE_URL und verbindet sich nicht mit PGHOST`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const standardDatenbank = await lauschenderDienst(t);
    const env = kindUmgebung({
      ...BASE_ENV,
      ...SCHLUESSEL_BIS_ZUM_SPEICHER,
      DATA_DIR: tempDataDir(),
      DATABASE_URL: "",
      PGHOST: "127.0.0.1",
      PGPORT: standardDatenbank.port,
    });
    const { status: code, ausgabe } = await skriptLauf(skript, [process.execPath, path.join(ROOT, "scripts", skript), ...argumente], { cwd: ROOT, env });
    assert.notEqual(code, 0, `erwartet: ${skript} endet ohne DATABASE_URL mit Exit ungleich 0:\n${ausgabe}`);
    assert.match(ausgabe, /DATABASE_URL/, `erwartet: ${skript} nennt DATABASE_URL:\n${ausgabe}`);
    assert.equal(standardDatenbank.anzahl(), 0, `erwartet: ${skript} verbindet sich nicht mit PGHOST/PGPORT`);
  });
}
