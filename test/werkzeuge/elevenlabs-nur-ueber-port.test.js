import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { innereienBefunde, kartenPruefungAusModulen, neueBefunde } from "../helpers/karten-innereien.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ADAPTER = "src/elevenlabs/convai.ts";
const REGISTRY = /src\/elevenlabs\/registry\.[jt]s/;
const GROSSE_AUSGABE = 268_435_456;

function gesperrt(von) {
  const befunde = innereienBefunde(von, ADAPTER);
  assert.equal(befunde.length, 1, `${von} → ${ADAPTER} muss einen innereien-Befund der Karten-Prüfung ergeben`);
  assert.match(befunde[0], REGISTRY);
}

test("Import des ElevenLabs-Adapters aus src/routes/ ist ein Befund in innereien der Bausteinkarte", () => {
  gesperrt("src/routes/probe.ts");
});

test("Import des ElevenLabs-Adapters aus src/telephony/ ist ein Befund in innereien der Bausteinkarte", () => {
  gesperrt("src/telephony/probe.ts");
});

test("Import des ElevenLabs-Adapters innerhalb von src/elevenlabs/ bleibt erlaubt", () => {
  assert.deepEqual(neueBefunde([{ von: "src/elevenlabs/probe.ts", nach: ADAPTER }]), []);
});

test("Import der Registry src/elevenlabs/registry.ts aus src/routes/ bleibt erlaubt", () => {
  assert.deepEqual(neueBefunde([{ von: "src/routes/probe.ts", nach: "src/elevenlabs/registry.ts" }]), []);
});

test("Der Anrufbereich in src/ spricht ElevenLabs nur über die Registry an", () => {
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  const { eingaenge, innereien } = kartenPruefungAusModulen(JSON.parse(lauf.stdout).modules);
  assert.deepEqual({ eingaenge, innereien }, { eingaenge: [], innereien: [] });
});

test("Der Konto-Port holt ein Gespräch mit Schlüssel und Frist über die ElevenLabs-API", async () => {
  const aufrufe = [];
  const fetchImpl = async (url, init) => {
    aufrufe.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ conversation_id: "c1" }) };
  };
  const konto = { apiBase: "https://el.test", apiKey: "k-test" };
  const { elevenlabsConvai } = await import("../../src/elevenlabs/registry.ts");
  const antwort = await elevenlabsConvai().fetchConversation({ fetchImpl, account: konto, conversationId: "c 1" });
  assert.deepEqual(antwort, { conversation_id: "c1" });
  assert.equal(aufrufe[0].url, "https://el.test/v1/convai/conversations/c%201");
  const { headers } = aufrufe[0].init;
  assert.equal(headers["xi-api-key"], "k-test");
});

test("Der Konto-Port holt eine Rufnummer über die ElevenLabs-API", async () => {
  const aufrufe = [];
  const fetchImpl = async (url) => {
    aufrufe.push(url);
    return { ok: true, status: 200, json: async () => ({ phone_number_id: "p1" }) };
  };
  const konto = { apiBase: "https://el.test", apiKey: "k-test" };
  const { elevenlabsConvai } = await import("../../src/elevenlabs/registry.ts");
  const antwort = await elevenlabsConvai().fetchPhoneNumber({ fetchImpl, account: konto, phoneNumberId: "p1" });
  assert.deepEqual(antwort, { phone_number_id: "p1" });
  assert.equal(aufrufe[0], "https://el.test/v1/convai/phone-numbers/p1");
});
