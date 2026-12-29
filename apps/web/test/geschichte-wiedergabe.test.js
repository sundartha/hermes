import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neueWiedergabe } from "../src/scripts/geschichte/wiedergabe.js";

const STOPS = { title: 0, bedroom: 1, tavern: 2, senate: 3, garden: 4, end: 5 };
const FRAME_MS = 100;
const LONGER_THAN_THE_BREATHER_MS = 2000;

function story({ at }) {
  const travels = [];
  const playback = neueWiedergabe({ letzterHalt: STOPS.end, fahreZu: (stop) => travels.push(stop), beimWechsel: () => {} });
  const wait = ({ stop, finished, forMs = LONGER_THAN_THE_BREATHER_MS }) => {
    for (let ms = 0; ms < forMs; ms += FRAME_MS) playback.weiter(FRAME_MS, { halt: stop, fertig: finished });
  };
  playback.kommtAn(at);
  return { playback, travels, wait };
}

describe("Geschichte: Mit „Geschichte abspielen“ läuft sie ohne Scrollen durch", () => {
  test("Vom Titel geht es sofort in die erste Szene", () => {
    const { playback, travels, wait } = story({ at: STOPS.title });
    playback.spiele();
    wait({ stop: STOPS.title, finished: true, forMs: FRAME_MS });
    assert.deepEqual(travels, [STOPS.bedroom]);
  });

  test("Erst wenn das Gespräch zu Ende ist, kommt nach einer Atempause die nächste Szene", () => {
    const { playback, travels, wait } = story({ at: STOPS.bedroom });
    playback.spiele();
    wait({ stop: STOPS.bedroom, finished: false });
    assert.deepEqual(travels, []);
    wait({ stop: STOPS.bedroom, finished: true, forMs: FRAME_MS });
    assert.deepEqual(travels, []);
    wait({ stop: STOPS.bedroom, finished: true });
    assert.deepEqual(travels, [STOPS.tavern]);
  });

  test("Am Schluss der Geschichte ist das Abspielen vorbei", () => {
    const { playback, travels, wait } = story({ at: STOPS.garden });
    playback.spiele();
    wait({ stop: STOPS.garden, finished: true });
    playback.kommtAn(STOPS.end);
    wait({ stop: STOPS.end, finished: true });
    assert.deepEqual({ travels, playing: playback.spielt() }, { travels: [STOPS.end], playing: false });
  });

  for (const { name, act, playing, paused } of [
    { name: "Wer selbst in eine andere Szene geht, bestimmt ab da wieder selbst", act: (playback) => playback.kommtAn(STOPS.senate), playing: false, paused: false },
    { name: "Wer kurz wackelt und in der Szene bleibt, unterbricht nichts", act: (playback) => playback.kommtAn(STOPS.bedroom), playing: true, paused: false },
    { name: "„Anhalten“ hält die Szene an", act: (playback) => playback.halteAn(), playing: false, paused: true },
    { name: "Wer die Geschichte verlässt, beendet das Abspielen", act: (playback) => playback.brichAb(), playing: false, paused: false },
  ]) {
    test(name, () => {
      const { playback } = story({ at: STOPS.bedroom });
      playback.spiele();
      act(playback);
      assert.deepEqual({ playing: playback.spielt(), paused: playback.angehalten() }, { playing, paused });
    });
  }

  test("Eine angehaltene Szene fährt nicht weiter, bis man wieder abspielt", () => {
    const { playback, travels, wait } = story({ at: STOPS.bedroom });
    playback.spiele();
    playback.halteAn();
    wait({ stop: STOPS.bedroom, finished: true });
    assert.deepEqual(travels, []);
    playback.spiele();
    wait({ stop: STOPS.bedroom, finished: true });
    assert.deepEqual(travels, [STOPS.tavern]);
  });
});
