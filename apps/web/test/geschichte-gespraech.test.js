import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { describe, test } from "node:test";
import { neuesGespraech } from "../src/scripts/geschichte/gespraech.js";
import { blasenBei, haltBei, standBei } from "../src/scripts/geschichte/halte.js";

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const story = readJson("../src/lib/geschichte/ablauf.json");
const recordings = readJson("../src/scripts/geschichte/aufnahmen.json");
const EVERY_LINE = ["a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2", "c3", "c4", "c5", "d1", "d2", "d3", "d4"];

const MP3_BYTES_PER_MS = 12;
const DURATION_TOLERANCE_MS = 100;
const FRAME_MS = 100;
const LINE_MS = 2000;
const THREE_DIGITS = 3;
const UNTIL_FIRST_LINE_MS = 1100;
const THREE_SCENES = [{ ab: 0 }, { ab: 0.4 }, { ab: 0.8 }];
const SCENE = { ab: 0.1, schritte: [{ bis: 0.2, ms: 1000 }, { satz: "a1", bis: 0.3 }, { bis: 0.4, ms: 500 }, { satz: "a2", bis: 0.5 }] };

function play({ forMs, talkingUntilMs = 0 }) {
  const heard = [];
  let now = 0;
  const talk = neuesGespraech(SCENE, {
    dauerMs: () => LINE_MS,
    sprich: (line) => heard.push(line),
    spricht: () => now < talkingUntilMs,
  });
  for (; now < forMs; now += FRAME_MS) talk.weiter(FRAME_MS);
  return { talk, heard };
}

const rounded = (value) => Number(value.toFixed(THREE_DIGITS));

describe("Geschichte: Das Gespräch einer Szene läuft von selbst", () => {
  for (const { name, forMs, talkingUntilMs, stand, heard, running } of [
    { name: "Beim Ankommen ist noch nichts gesagt", forMs: 0, stand: 0.1, heard: [], running: true },
    { name: "Erst fährt das Bild, dann beginnt der erste Satz", forMs: 1100, stand: 0.205, heard: ["a1"], running: true },
    { name: "Nach dem ersten Satz folgt der zweite, ohne dass jemand etwas drückt", forMs: 3600, stand: 0.405, heard: ["a1", "a2"], running: true },
    { name: "Nach dem letzten Satz bleibt die Szene stehen", forMs: 9000, stand: 0.5, heard: ["a1", "a2"], running: false },
    { name: "Redet eine Stimme länger als erwartet, wartet der nächste Satz", forMs: 4500, talkingUntilMs: 5000, stand: 0.3, heard: ["a1"], running: true },
    { name: "Hängt eine Aufnahme beim Laden, geht das Gespräch trotzdem weiter", forMs: 7600, talkingUntilMs: 60000, stand: 0.405, heard: ["a1", "a2"], running: true },
  ]) {
    test(name, () => {
      const { talk, heard: lines } = play({ forMs, talkingUntilMs });
      assert.deepEqual({ stand: rounded(talk.stand()), lines, running: talk.laeuft() }, { stand, lines: heard, running });
    });
  }

  test("Wer mitten im Satz weggeht und zurückkommt, hört diesen Satz noch einmal ganz", () => {
    const { talk, heard } = play({ forMs: 4000 });
    talk.unterbrich();
    talk.weiter(FRAME_MS);
    assert.deepEqual(heard, ["a1", "a2", "a2"]);
  });

  test("Von vorn beginnt es wieder mit dem ersten Satz", () => {
    const { talk, heard } = play({ forMs: 9000 });
    talk.vonVorn();
    assert.equal(talk.stand(), SCENE.ab);
    for (let ms = 0; ms < UNTIL_FIRST_LINE_MS; ms += FRAME_MS) talk.weiter(FRAME_MS);
    assert.deepEqual(heard, ["a1", "a2", "a1"]);
  });

  test("Wer weniger Bewegung eingestellt hat, sieht jeden Satz sofort fertig statt einer Kamerafahrt", () => {
    const [firstBubbleOpen] = SCENE.schritte;
    assert.equal(play({ forMs: FRAME_MS }).talk.stand(true), firstBubbleOpen.bis);
    assert.equal(play({ forMs: LINE_MS }).talk.stand(true), firstBubbleOpen.bis);
  });
});

describe("Geschichte: Was zwischen zwei Szenen zu sehen ist", () => {
  for (const { name, place, before = null, scene, stand, bubbles } of [
    { name: "Am Halt beginnt die Szene mit ihren Sprechblasen", place: 1, scene: 1, stand: 0.4, bubbles: 1 },
    { name: "Kurz vor der Ankunft fährt das Bild noch, und keine Sprechblase ist zu sehen", place: 0.94, scene: null, stand: 0.376, bubbles: 0 },
    { name: "Wer im Gespräch den Finger auf dem Bildschirm etwas bewegt, bleibt in derselben Szene, und die Sprechblasen fahren nicht mit", place: 1.1, before: 1, scene: 1, stand: 0.44, bubbles: 0 },
    { name: "Wer weiter wegfährt, beendet das Gespräch", place: 1.2, before: 1, scene: null, stand: 0.48, bubbles: 0 },
    { name: "Auf halbem Weg spricht niemand, und das Bild ist halb hinübergefahren", place: 1.5, scene: null, stand: 0.6, bubbles: 0 },
    { name: "Am letzten Halt ist die Geschichte zu Ende", place: 2, scene: 2, stand: 0.8, bubbles: 1 },
  ]) {
    test(name, () => {
      const seen = { scene: haltBei(place, before), stand: rounded(standBei(place, THREE_SCENES.map(({ ab }) => ab))), bubbles: rounded(blasenBei(place)) };
      assert.deepEqual(seen, { scene, stand, bubbles });
    });
  }
});

describe("Geschichte: Skript und Aufnahmen passen zusammen", () => {
  const steps = story.szenen.flatMap(({ schritte = [] }) => schritte);

  test("Die Szenen sagen jeden Satz der Geschichte genau einmal, in der Reihenfolge des Skripts", () => {
    assert.deepEqual(steps.flatMap(({ satz }) => satz ?? []), EVERY_LINE);
  });

  test("Kein Satz erklingt, bevor seine Sprechblase ganz zu lesen ist, und keine Blase öffnet sich, solange noch der Satz davor läuft", () => {
    const bubbles = Object.fromEntries(story.blasen.flatMap(({ texte, ab, da }) => texte.map((text, index) => {
      const replacesText = ab[index] > da;
      return [text.replace("tag.", ""), replacesText ? { appears: ab[index], open: ab[index] } : { appears: da - story.rampe, open: da }];
    })));
    const wrong = steps.flatMap(({ satz, bis }, index) => {
      if (!satz) return [];
      const next = EVERY_LINE[EVERY_LINE.indexOf(satz) + 1];
      const tooEarly = steps[index - 1].bis < bubbles[satz].open ? [`${satz} erklingt vor seiner Blase`] : [];
      const tooLate = next && bis > bubbles[next].appears ? [`${next} ist schon zu lesen, während ${satz} läuft`] : [];
      return [...tooEarly, ...tooLate];
    });
    assert.deepEqual(wrong, []);
  });

  for (const language of ["de", "en"]) {
    test(`Jeder Satz hat eine Aufnahme (${language}), und das Gespräch rechnet mit ihrer echten Länge`, () => {
      assert.deepEqual(Object.keys(recordings[language]), EVERY_LINE);
      const wrong = Object.entries(recordings[language]).flatMap(([line, { datei, dauerMs }]) => {
        const realMs = statSync(new URL(`../public${datei}`, import.meta.url)).size / MP3_BYTES_PER_MS;
        return Math.abs(realMs - dauerMs) > DURATION_TOLERANCE_MS ? [`${line}: ${dauerMs} ms angegeben, ${Math.round(realMs)} ms lang`] : [];
      });
      assert.deepEqual(wrong, []);
    });
  }
});
