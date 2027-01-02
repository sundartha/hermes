import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { haengendeAnfrage } from "./haengende-anfrage.mjs";
import { warteAuf } from "./instanz-ausgabe.js";

const ZEITGRENZE_MS = 120_000;
const ABSCHALTFRIST_MS = 2000;
const LOG_SIGNAL = /\[shutdown\] Signal SIGTERM/;
const LOG_TEILFRIST_START = "[shutdown] Teilfrist abgelaufen";
const LOG_TEILFRIST = `${LOG_TEILFRIST_START} - 1 offene Anfragen abgebrochen`;

function sendeSigterm(srv) {
  const prozessEnde = warteAuf(() => "Ende des Hermes-Prozesses nach SIGTERM", async () => (await once(srv.child, "close"))[0]);
  srv.child.kill("SIGTERM");
  return prozessEnde;
}

function raeumeAuf(t, srv, modell) {
  t.after(async () => {
    if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
    await modell?.close();
  });
}

test("B2: ohne offene Anfrage endet der Prozess sofort mit Exit 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  raeumeAuf(t, srv, null);

  const exitCode = await sendeSigterm(srv);

  assert.equal(exitCode, 0);
  assert.ok(!srv.stdout.includes(LOG_TEILFRIST_START), srv.stdout);
});

test("Strg+C (SIGINT) beendet Hermes wie ein Deploy geordnet mit Exit 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  raeumeAuf(t, srv, null);

  const prozessEnde = warteAuf(() => "Ende des Hermes-Prozesses nach SIGINT", () => once(srv.child, "close"));
  srv.child.kill("SIGINT");
  const [exitCode, toedlichesSignal] = await prozessEnde;

  assert.deepEqual({ exitCode, toedlichesSignal }, { exitCode: 0, toedlichesSignal: null });
});

test("B4: endet die erste von zwei offenen Anfragen, wartet der Stopp weiter auf die zweite", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { SHUTDOWN_DRAIN_TIMEOUT_MS: String(ABSCHALTFRIST_MS) } });
  raeumeAuf(t, srv, null);

  const erste = haengendeAnfrage(srv);
  const zweite = haengendeAnfrage(srv);
  await abrufMitFrist(`${srv.localUrl}/healthz`);
  const prozessEnde = sendeSigterm(srv);
  await srv.warteBis(t, () => LOG_SIGNAL.test(srv.stdout));
  erste.vervollstaendige();
  await erste.ausgang;
  const exitCode = await prozessEnde;

  assert.ok(srv.stdout.includes(LOG_TEILFRIST), `${LOG_TEILFRIST} fehlt:\n${srv.stdout}`);
  assert.equal(exitCode, 0);
  assert.equal(await zweite.ausgang, "abgebrochen", "die zweite Anfrage wurde nach der Teilfrist abgebrochen");
});
