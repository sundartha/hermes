import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { after, mock, test } from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { labelNamen, messungenVon, mitTelemetrie } from "../gemeinsam/anbieter-messung-export.mjs";
import { ELEVENLABS_FEHLERSTATUS_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { messuhrAnhalten, messuhrVorstellen } from "../gemeinsam/simulierte-messuhr.js";
import { sayWithVoiceId, VOICE_PROFILE } from "../../src/begriffe/directives.ts";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const { makeDirectiveSynth } = await ladeSprachdienste();

const FRIST = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const HTTP_FEHLER = 500;
const REST_NACH_MS = 300;
const FRIST_ERSTES_STUECK_MS = 2000;
const FRIST_GANZER_TON_MS = 10_000;
const ERSTES_STUECK = "ID3";
const REST = "rest";
const TEXT = "Der Termin von Frau Beispiel ist um zehn";
const STIMME = "stimme-geheim-9280";
const FEHLERTEXT = "Konto +4915100000001 gesperrt, code 429";
const SPRACHAUSGABE = { anbieter: "elevenlabs", vorgang: "sprachausgabe" };

messuhrAnhalten();
steuereTestUhr({ art: "anhalten" });

function vergehen(ms) {
  messuhrVorstellen(ms);
  steuereTestUhr({ art: "vorstellen", ms });
}

const elevenLabs = { antworte: null, ereignisse: new EventEmitter() };
const server = await starteAttrappe((req, res) => {
  req.resume();
  req.on("end", () => {
    elevenLabs.antworte(res);
    elevenLabs.ereignisse.emit("anfrage", res);
  });
});
const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, () => {}));

after(async () => {
  for (const ausgabe of stumm) ausgabe.mock.restore();
  await server.close();
});

function synth(ttsStore) {
  return makeDirectiveSynth({
    config: withConfigNamespaces({
      publicUrl: "https://agent.test",
      elevenLabsPlayTts: {
        enabled: true,
        apiKey: ELEVENLABS_FEHLERSTATUS_SCHLUESSEL,
        voiceId: STIMME,
        model: "eleven_flash_v2_5",
        apiBase: server.url,
        outputFormat: "mp3_44100_128",
        synthTimeoutMs: FRIST_ERSTES_STUECK_MS,
        synthTotalTimeoutMs: FRIST_GANZER_TON_MS,
      },
    }),
    ttsStore,
    store: { recordTtsCharacters: () => null },
  });
}

const WEGE = [
  {
    weg: "Eroeffnung eines Anrufs",
    async sprich() {
      const ergebnis = await synth({ put: () => "unbenutzt" }).synthesizeVorspann(TEXT, STIMME);
      return ergebnis.ok ? { bytes: ergebnis.wert.audio.then((ton) => ton.bytes) } : null;
    },
  },
  {
    weg: "Ansage im Gespraech",
    async sprich() {
      const abgelegt = [];
      const ablage = { put: (ton) => `ton-${abgelegt.push(ton)}` };
      const ansage = sayWithVoiceId({ text: TEXT, voiceProfile: VOICE_PROFILE.DE_FEMALE_NEURAL, voiceId: STIMME });
      const [direktive] = await synth(ablage).synthesizeDirectiveAudio({ provider: "telnyx" }, [ansage]);
      assert.equal(direktive.text, TEXT, "der Text bleibt fuer die Ersatzstimme stehen");
      return direktive.audioUrl ? { bytes: abgelegt[0].bytes } : null;
    },
  },
];

const lehneAb = (status) => (res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ detail: FEHLERTEXT }));
};
const beginneTon = (res) => {
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.write(ERSTES_STUECK);
};

const FAELLE = [
  {
    fall: "kommt das erste Stueck sofort und der Rest nach 300 ms",
    antworte: beginneTon,
    nachErstemStueck: (res) => {
      vergehen(REST_NACH_MS);
      res.end(REST);
    },
    ton: ERSTES_STUECK + REST,
    ergebnis: "ok",
    mindestensMs: REST_NACH_MS,
  },
  { fall: "drosselt ElevenLabs mit 429", antworte: lehneAb(HTTP_ZU_VIELE), ergebnis: "429" },
  { fall: "antwortet ElevenLabs mit 500 und '429' im Fehlertext", antworte: lehneAb(HTTP_FEHLER), ergebnis: "fehler" },
  { fall: "bricht die Verbindung vor der Antwort ab", antworte: (res) => res.destroy(), ergebnis: "fehler" },
  { fall: "kommt eine Antwort ohne Ton", antworte: (res) => res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" }).end(), ergebnis: "fehler" },
  { fall: "bricht der Ton nach dem ersten Stueck ab", antworte: beginneTon, nachErstemStueck: (res) => res.destroy(), ton: ERSTES_STUECK, ergebnis: "fehler" },
  {
    fall: "kommt bis zur Frist kein erstes Stueck",
    antworte: () => {},
    nachAnfrage: () => vergehen(FRIST_ERSTES_STUECK_MS),
    ergebnis: "zeitueberschreitung",
    mindestensMs: FRIST_ERSTES_STUECK_MS,
  },
  {
    fall: "bleibt der Ton nach dem ersten Stueck bis zur Frist stehen",
    antworte: beginneTon,
    nachErstemStueck: () => vergehen(FRIST_GANZER_TON_MS),
    ton: ERSTES_STUECK,
    ergebnis: "zeitueberschreitung",
    mindestensMs: FRIST_GANZER_TON_MS,
  },
];

async function sprichUndHoere({ sprich }, { antworte, nachAnfrage, nachErstemStueck }) {
  elevenLabs.antworte = antworte;
  const angekommen = once(elevenLabs.ereignisse, "anfrage");
  const gesprochen = sprich();
  const [res] = await angekommen;
  nachAnfrage?.();
  const ton = await gesprochen;
  if (!ton) return undefined;
  nachErstemStueck?.(res);
  return String(await ton.bytes);
}

for (const weg of WEGE)
  for (const fall of FAELLE)
    test(`${weg.weg}: ${fall.fall}, zaehlt die Sprachausgabe einmal als ${fall.ergebnis}`, FRIST, async () => {
      await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
        assert.equal(await sprichUndHoere(weg, fall), fall.ton, "zu hoeren ist dasselbe wie ohne Messung");
        await telemetrie.spuele();
        const { aufrufe, dauern, dauerMs } = messungenVon(exporte, SPRACHAUSGABE);
        assert.deepEqual(aufrufe, { [fall.ergebnis]: 1 });
        assert.equal(dauern, 1);
        assert.ok(dauerMs >= (fall.mindestensMs ?? 0), `gemeldete Dauer ${dauerMs} ms`);
        assert.deepEqual(labelNamen(exporte), { aufrufe: ["anbieter", "ergebnis", "vorgang"], dauer: ["anbieter", "vorgang"] });
        const roh = JSON.stringify(exporte);
        for (const verboten of [TEXT, STIMME, FEHLERTEXT, "+4915100000001"]) assert.ok(!roh.includes(verboten), `steht im Export: ${verboten}`);
      });
    });

for (const weg of WEGE)
  test(`${weg.weg}: scheitert das Erfassen der Messung, ist der Ton trotzdem vollstaendig`, FRIST, async () => {
    await mitTelemetrie(starteTelemetrie, async ({ telemetrie }) => {
      const erfassen = mock.method(telemetrie, "messeAnbieter", () => {
        throw new Error("Erfassen kaputt");
      });
      assert.equal(await sprichUndHoere(weg, FAELLE[0]), ERSTES_STUECK + REST);
      assert.equal(erfassen.mock.callCount(), 1, "die Sprachausgabe wird genau einmal erfasst");
    });
  });
