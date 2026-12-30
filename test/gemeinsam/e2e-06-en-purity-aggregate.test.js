import { test } from "node:test";
import assert from "node:assert/strict";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { seedLaufenderAnruf, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { mcpErrorTexts } from "./ausgelieferte-ablehnungen.js";
import { GERMAN_STOPWORDS } from "./deutsch-erkennung.mjs";
import { mitGespraech, starteFertigeGespraeche } from "./fertige-gespraeche.js";
import { kontingentSaat } from "./kontingent-saat.js";

const ZEITGRENZE_MS = 120_000;
const KUNDE = "t_e2e06_en";
const ANRUF = "call_e2e06_en";

const beendetesGespraechAufEnglisch = () =>
  mitGespraech(
    seedLaufenderAnruf({
      id: ANRUF,
      tenantId: KUNDE,
      direction: "outbound",
      language: "en",
      from: "+12025550188",
      to: "+12025550199",
      transcript: [{ role: "caller", text: "Tuesday at 7 works.", at: "2026-01-01T00:00:00.000Z" }],
    }),
  );

test("Nach einem englischen Anruf bekommt der Kunde genau eine Benachrichtigung, mit englischem Titel und Betreff", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = beendetesGespraechAufEnglisch();
  const gespraeche = await starteFertigeGespraeche([anruf]);
  const modell = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_e2e06")([text(JSON.stringify({ summary: "The table is booked.", reached: "person" }))])));
  });
  const srv = await starteHermesAufTestdatenbank({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-e2e06-key" },
    seed: seedState({
      tenants: [{ id: KUNDE, status: "active", ownerName: "Bob Example", ...kontingentSaat() }],
      settings: { allowSummaries: true },
      calls: [anruf],
    }),
  });
  try {
    const gemeldet = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(gemeldet.status, 200);
    const benachrichtigungen = async () => (await srv.leseSpeicher()).notifications.filter((eintrag) => eintrag.callId === ANRUF);
    await srv.warteBis(t, async () => (await benachrichtigungen()).length > 0);
    await srv.hintergrund.abwarten();
    assert.deepEqual(
      (await benachrichtigungen()).map(({ title, body }) => ({ title, body })),
      [{ title: "New call summary", body: "Call to +12025550199: The table is booked." }],
    );
  } finally {
    await srv.stop();
    await modell.close();
    await gespraeche.close();
  }
});

test("Kann Hermes einen Auftrag des KI-Assistenten nicht ausführen, steht in keiner Fehlermeldung Deutsch", async () => {
  const meldungen = await mcpErrorTexts();
  assert.deepEqual(meldungen.filter((meldung) => GERMAN_STOPWORDS.test(meldung)), []);
});
