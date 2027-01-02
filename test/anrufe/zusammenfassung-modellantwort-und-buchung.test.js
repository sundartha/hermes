import assert from "node:assert/strict";
import { test } from "node:test";

import { makeJsonMessage } from "../anthropic-sse-fixtures.js";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { halteTabelleAn, oeffneSpeicherMitHaltestellen, ohneZuWarten } from "../gemeinsam/speicher-mit-haltestellen.js";

const KUNDE = "t_zusammenfassung_modellantwort";
const MODELL = Object.freeze({ methode: "POST", pfad: "/v1/messages" });
const FALL_GRENZE = { timeout: 30_000 };

async function starteUmgebung(t) {
  const nachbau = await starteNachbau(t);
  process.env.ANTHROPIC_BASE_URL = nachbau.url;
  const lage = await oeffneSpeicherMitHaltestellen(t, { llm: { anthropicApiKey: LLM_SCHLUESSEL_BEISPIEL } });
  if (!lage) return null;
  await lage.sql("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [KUNDE]);
  await lage.store.updateSettings(KUNDE, { allowSummaries: true });
  const { ladeSprachdienste } = await import("../../src/elevenlabs/registry.ts");
  const { summarizeCall } = await ladeSprachdienste();
  return { ...lage, nachbau, summarizeCall, sperren: await sperrAenderungen(t, lage.db.adresse) };
}

async function gefuehrtesGespraech({ store }) {
  const { id } = store.createCall({ direction: "outbound", from: "+4930555000402", to: "+4915112340012", goal: "Termin", tenantId: KUNDE, provider: "telnyx" });
  await store.persistCall(id);
  await store.addTranscript(id, "caller", "Donnerstag um zehn passt.");
  return store.leseCall(id);
}

const modellSchreibt = ({ nachbau }, text) =>
  nachbau.bestelle({ ...MODELL, status: 200, inhalt: JSON.stringify(makeJsonMessage("msg_zusammenfassung")([{ type: "text", text }])) });

const gespeicherteZusammenfassung = async ({ sql }, callId) => (await sql("SELECT summary FROM call WHERE id = $1", [callId])).rows[0].summary;

const gebuchteTokens = async ({ sql }) =>
  (await sql("SELECT coalesce(sum(input_tokens + output_tokens), 0)::int AS tokens FROM usage WHERE tenant_id = $1", [KUNDE])).rows[0].tokens;

const haengendeBuchungen = async ({ sql }) =>
  (await sql("SELECT count(*)::int AS anzahl FROM pg_locks WHERE NOT granted AND relation = 'usage'::regclass")).rows[0].anzahl;

test("Zusammenfassung nach dem Anruf", { timeout: 120_000 }, async (t) => {
  const lage = await starteUmgebung(t);
  if (!lage) return;

  for (const { fall, text } of [
    { fall: "nur Fließtext", text: "Der Termin ist am Donnerstag." },
    { fall: "abgeschnittenes JSON", text: '{"summary": "Der Termin ist am' },
    { fall: "kaputtes JSON", text: '{"summary": Der Termin}' },
    { fall: "ein JSON ohne summary", text: '{"objective_achieved": true}' },
    { fall: "eine leere summary", text: '{"summary": "  "}' },
    { fall: "eine summary, die kein Text ist", text: '{"summary": ["Der Termin ist am Donnerstag."]}' },
  ])
    await t.test(`liefert das Modell ${fall}, scheitert sie mit „Modellantwort ohne Zusammenfassung“, und am Anruf steht keine`, FALL_GRENZE, async () => {
      const anruf = await gefuehrtesGespraech(lage);
      await modellSchreibt(lage, text);
      await assert.rejects(lage.summarizeCall(anruf, null, { imPosteingang: false }), { message: "Modellantwort ohne Zusammenfassung" });
      assert.equal(await gespeicherteZusammenfassung(lage, anruf.id), null);
    });

  await t.test("hängt das Buchen der Modellkosten, ist sie trotzdem sofort da, und die Kosten werden danach gebucht", FALL_GRENZE, async (t) => {
    const anruf = await gefuehrtesGespraech(lage);
    await lage.store.schreibvorgaengeAbwarten();
    const vorher = await gebuchteTokens(lage);
    await modellSchreibt(lage, '{"summary": "Der Termin ist am Donnerstag um zehn."}');
    const buchung = await halteTabelleAn(t, lage, { tabelle: "usage" });

    const ergebnis = await lage.summarizeCall(anruf, null, { imPosteingang: false });
    await ohneZuWarten(buchung.angekommen, "Das Buchen der Modellkosten kam nicht bei der Datenbank an");
    const haengend = await haengendeBuchungen(lage);
    await buchung.weiter();
    await lage.store.schreibvorgaengeAbwarten();

    assert.equal(haengend, 1, "die Zusammenfassung kam erst, als das Buchen nicht mehr hing: sie hat darauf gewartet");
    assert.equal(ergebnis.summary, "Der Termin ist am Donnerstag um zehn.");
    assert.equal(await gespeicherteZusammenfassung(lage, anruf.id), "Der Termin ist am Donnerstag um zehn.");
    const nachher = await gebuchteTokens(lage);
    assert.ok(nachher > vorher, `nach dem Hängen gebucht: ${nachher} Tokens, vorher ${vorher}`);
  });
});
