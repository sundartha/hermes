import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const ANRUF = (await ausgelieferteWidgets()).call;
const SKRIPT = kartenSkript(ANRUF);
const BILDER = 6;
const ANSTOSS = "[data-wing-nudge]";
const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : "kein Chromium gefunden (CHROME_BIN setzen)", timeout: 120000 };
const FERTIG = "hermesAnstossGemessen";
const STATUS = ["dialing", "in_progress", "completed", "failed", "cancelled"];

const MESSUNG = `<script>
addEventListener("load", async () => {
  const nachricht = (daten) => new Promise((fertig) => {
    addEventListener("message", (ereignis) => { if (ereignis.data === "zugestellt") fertig(); });
    postMessage(daten, "*");
    postMessage("zugestellt", "*");
  });
  const angestossen = {};
  for (const status of ${JSON.stringify(STATUS)}) {
    await nachricht({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { call_id: "c1", status } } });
    angestossen[status] = document.querySelector("${ANSTOSS}").getAnimations()
      .some((lauf) => lauf.playState === "running" && lauf.effect.getComputedTiming().iterations === Infinity);
  }
  ${FERTIG}(JSON.stringify(angestossen));
});
</script>`;

async function anstossJeStatus(bewegung) {
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const { send, nextBinding } = client;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: bewegung }] }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: FERTIG }, sessionId);
    const gemessen = nextBinding();
    await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(ANRUF + MESSUNG).toString("base64")}` }, sessionId);
    return JSON.parse(await gemessen);
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
  }
}

test("Der Flügel wird regelmäßig angestoßen, solange gewählt wird, und sonst nicht", IM_BROWSER, async () => {
  assert.deepEqual(await anstossJeStatus("no-preference"), { dialing: true, in_progress: false, completed: false, failed: false, cancelled: false });
});

test("Bei reduzierter Bewegung wird der Flügel nie angestoßen", IM_BROWSER, async () => {
  assert.deepEqual(await anstossJeStatus("reduce"), Object.fromEntries(STATUS.map((status) => [status, false])));
});

test("Ein Anstoß lässt den Flügel beim Wählen neu ausholen", () => {
  const ruhig = anrufkarteMitFluegel(SKRIPT);
  const angestossen = anrufkarteMitFluegel(SKRIPT);
  assert.deepEqual(angestossen.fluegel.bilder(BILDER), ruhig.fluegel.bilder(BILDER));

  angestossen.hole(ANSTOSS).loeseAus("animationiteration");
  const danach = angestossen.fluegel.bilder(BILDER);
  assert.equal(danach.length, BILDER, "der Flügel zeichnet nach dem Anstoß weiter");
  assert.notDeepEqual(danach, ruhig.fluegel.bilder(BILDER));
});

test("Ohne Flügel-Engine bleibt der Anstoß ohne Wirkung und ohne Fehler", () => {
  const { hole, fluegel } = anrufkarteMitFluegel(SKRIPT, { zeichenflaeche: false });
  assert.doesNotThrow(() => hole(ANSTOSS).loeseAus("animationiteration"));
  assert.deepEqual(fluegel.bilder(BILDER), []);
});
