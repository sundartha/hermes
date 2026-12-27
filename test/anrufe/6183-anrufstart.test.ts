import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AnrufStart } from "../../src/begriffe/anrufstart.ts";

const DE = { language: "de", providerLanguage: "de", voiceId: "voice-1" };
const PT = { language: "pt", providerLanguage: "pt", voiceId: "voice-1" };
const DRITT = "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.";
const BEGRUESSUNG = "Guten Tag, hier spricht der KI-Assistent von Jonas Beispiel.";
const BESITZER = "Hallo Jonas. Ich rufe an wegen Ihres Termins.";

const EINGABE = { sprachen: DE, dritt: DRITT, ownerEroeffnung: "", eroeffnungGesagt: false };

type VorspannTyp = Extract<AnrufStart, { sprecher: "vorspann" }>;
type AgentTyp = Extract<AnrufStart, { sprecher: "agent" }>;

export const vorspannTraegtKeinenFolgesatz: VorspannTyp extends { folgesatz: unknown } ? false : true = true;
export const agentTraegtKeinenFolgesatz: AgentTyp extends { folgesatz: unknown } ? false : true = true;

const modul = () => import("../../src/begriffe/anrufstart.ts");

type Erzeuger = Awaited<ReturnType<typeof modul>>["anrufStart"];

function vorspannStart(anrufStart: Erzeuger, eingabe: Parameters<Erzeuger>[0]): AnrufStart {
  let start: AnrufStart | undefined;
  assert.doesNotThrow(() => {
    start = anrufStart(eingabe);
  }, "der Vorspann-Weg braucht keinen Folgesatz");
  assert.ok(start);
  return start;
}

describe("anrufStart: ein Erzeuger fuer Sprache und Eroeffnung", () => {
  it("Dritter in gleicher Sprache: Eroeffnung als Variable, keine erste Nachricht im Override", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart(EINGABE);
    assert.equal(start.sprecher, "agent");
    assert.equal(start.sprache, "de");
    assert.equal(start.firstMessage, null);
    assert.equal(start.eroeffnung, DRITT);
    assert.deepEqual(start.override, { agent: { language: "de" }, tts: { voice_id: "voice-1" } });
  });

  it("Dritter auf Portugiesisch: wie auf Deutsch steht die Eroeffnung nur als Variable, ohne erste Nachricht", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, sprachen: PT });
    assert.equal(start.sprecher, "agent");
    assert.equal(start.sprache, "pt");
    assert.equal(start.eroeffnung, DRITT);
    assert.equal(start.firstMessage, null);
    assert.deepEqual(start.override, { agent: { language: "pt" }, tts: { voice_id: "voice-1" } });
  });

  it("leere Eroeffnung auf Portugiesisch: keine erste Nachricht", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, sprachen: PT, dritt: "" });
    assert.equal(start.eroeffnung, "");
    assert.equal(start.firstMessage, null);
    assert.deepEqual(start.override, { agent: { language: "pt" }, tts: { voice_id: "voice-1" } });
  });

  it("eigene Nummer: die Besitzer-Eroeffnung ist Variable und erste Nachricht, auch in gleicher Sprache", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, ownerEroeffnung: BESITZER });
    assert.equal(start.eroeffnung, BESITZER);
    assert.equal(start.firstMessage, BESITZER);
    assert.equal(start.override.agent.first_message, BESITZER);
  });

  it("Vorspann: sprecher vorspann, Variable leer, erste Nachricht ausdruecklich leer", async () => {
    const { anrufStart } = await modul();
    const start = vorspannStart(anrufStart, { ...EINGABE, ownerEroeffnung: BESITZER, eroeffnungGesagt: true });
    assert.equal(start.sprecher, "vorspann");
    assert.equal(start.eroeffnung, "");
    assert.equal(start.firstMessage, "", "nach dem Vorspann spricht der Agent keinen festen Starttext");
    assert.deepEqual(start.override, { agent: { language: "de", first_message: "" }, tts: { voice_id: "voice-1" } });
  });

  it("Vorspann auf Portugiesisch: erste Nachricht ebenfalls ausdruecklich leer", async () => {
    const { anrufStart } = await modul();
    const start = vorspannStart(anrufStart, { ...EINGABE, sprachen: PT, eroeffnungGesagt: true });
    assert.equal(start.sprecher, "vorspann");
    assert.deepEqual(start.override, { agent: { language: "pt", first_message: "" }, tts: { voice_id: "voice-1" } });
  });

  it("eingehend, Anrufer ist ein Dritter: die Begruessung ist die erste Nachricht, auch in gleicher Sprache", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, dritt: BEGRUESSUNG, eingehend: true });
    assert.equal(start.sprecher, "agent");
    assert.equal(start.firstMessage, BEGRUESSUNG);
    assert.deepEqual(start.override, { agent: { language: "de", first_message: BEGRUESSUNG }, tts: { voice_id: "voice-1" } });
  });

  it("eingehend, Anrufer ist der Auftraggeber: dessen Begruessung ersetzt die fremde", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, dritt: BEGRUESSUNG, ownerEroeffnung: BESITZER, eingehend: true });
    assert.equal(start.firstMessage, BESITZER);
    assert.equal(start.override.agent.first_message, BESITZER);
  });

  it("ohne Stimme steht keine tts im Override", async () => {
    const { anrufStart } = await modul();
    const start = anrufStart({ ...EINGABE, sprachen: { ...DE, voiceId: "" } });
    assert.deepEqual(start.override, { agent: { language: "de" } });
  });
});
