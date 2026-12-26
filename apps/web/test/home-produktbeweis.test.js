import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { wireProof } from "../src/scripts/home-proof.js";

const CONFIRMED_AT = 0.9;
const CALL_AT = 2.7;
const STATUS_TIMES = [0, CONFIRMED_AT, CALL_AT];
const BEFORE_CONFIRMED = 0.5;
const AFTER_CONFIRMED = 1.2;
const AFTER_CALL = 3;
const SECOND_LOOP_START = 0.2;
const NO_SOURCE = 3;
const LOADING = 2;

function sceneWithProof(times = STATUS_TIMES) {
  const rows = times.map((at, index) => `<li data-at="${at}">Status ${index + 1}</li>`).join("");
  return `<article class="scene"><div class="vslot">
    <video data-clip="uc3" muted></video>
    <div class="vproof"><span class="vproof-eg">Example</span><ol>${rows}</ol></div>
  </div></article>`;
}

function page(html, reduce = false) {
  const window = new Window({ url: "https://sundartha.test/" });
  const { document } = window;
  document.body.innerHTML = html;
  const video = document.querySelector("video");
  const film = { time: 0, paused: false };
  Object.defineProperties(video, {
    currentTime: { get: () => film.time },
    paused: { get: () => film.paused },
  });
  wireProof(document, reduce);
  const proof = document.querySelector(".vproof");
  const playTo = (time) => {
    film.time = time;
    video.dispatchEvent(new window.Event("timeupdate"));
  };
  const reached = () =>
    Array.from(document.querySelectorAll(".vproof li"), (row) => row.classList.contains("done"));
  return { proof, film, playTo, reached };
}

test("Szene III: ohne laufenden Film steht der ganze Beispielablauf lesbar da", () => {
  const { proof, reached } = page(sceneWithProof());
  assert.equal(proof.classList.contains("sync"), false);
  assert.deepEqual(reached(), [false, false, false]);
});

test("Szene III: die Statusfolge folgt der Filmzeit in der Reihenfolge Auftrag, bestätigt, Anruf", () => {
  const { proof, playTo, reached } = page(sceneWithProof());
  playTo(BEFORE_CONFIRMED);
  assert.equal(proof.classList.contains("sync"), true);
  assert.deepEqual(reached(), [true, false, false]);
  playTo(AFTER_CONFIRMED);
  assert.deepEqual(reached(), [true, true, false]);
  playTo(AFTER_CALL);
  assert.deepEqual(reached(), [true, true, true]);
});

test("Szene III: nach dem ersten Durchlauf bleibt der Endzustand in der zweiten Schleife stehen", () => {
  const { playTo, reached } = page(sceneWithProof());
  playTo(AFTER_CALL);
  playTo(SECOND_LOOP_START);
  assert.deepEqual(reached(), [true, true, true]);
  playTo(AFTER_CONFIRMED);
  assert.deepEqual(reached(), [true, true, true]);
});

test("Szene III: ein Sprung zurück nimmt keinen erreichten Status zurück", () => {
  const { playTo, reached } = page(sceneWithProof());
  playTo(AFTER_CONFIRMED);
  playTo(BEFORE_CONFIRMED);
  assert.deepEqual(reached(), [true, true, false]);
});

test("Szene III: ein angehaltener Film schaltet den Ablauf nicht weiter", () => {
  const { proof, film, playTo, reached } = page(sceneWithProof());
  film.paused = true;
  playTo(AFTER_CALL);
  assert.equal(proof.classList.contains("sync"), false);
  assert.deepEqual(reached(), [false, false, false]);
});

test("Szene III: mit reduzierter Bewegung bleibt der Ablauf im lesbaren Endzustand", () => {
  const { proof, playTo, reached } = page(sceneWithProof(), true);
  playTo(BEFORE_CONFIRMED);
  assert.equal(proof.classList.contains("sync"), false);
  assert.deepEqual(reached(), [false, false, false]);
});

test("Szene III: Szenen ohne Statusfolge bleiben unberührt", () => {
  const window = new Window({ url: "https://sundartha.test/" });
  window.document.body.innerHTML = `<article class="scene"><div class="vslot"><video muted></video></div></article>`;
  assert.doesNotThrow(() => wireProof(window.document, false));
});

function failingScene(networkState) {
  const html = sceneWithProof().replace("<video data-clip=\"uc3\" muted></video>", "<video data-clip=\"uc3\" muted><source src=\"/a/uc3.mp4\"></video>");
  const view = page(html);
  const video = view.proof.ownerDocument.querySelector("video");
  Object.defineProperty(video, "networkState", { get: () => networkState });
  const fail = (target) => target.dispatchEvent(new video.ownerDocument.defaultView.Event("error"));
  return { ...view, video, fail, source: video.querySelector("source") };
}

test("Szene III: meldet der Film einen Fehler, bleibt der ganze Ablauf stehen, auch nach dem zweiten Versuch", () => {
  const { playTo, reached, video, fail } = failingScene(LOADING);
  playTo(AFTER_CONFIRMED);
  assert.deepEqual(reached(), [true, true, false]);
  fail(video);
  assert.deepEqual(reached(), [true, true, true], "im Fehlerzustand ist der Ablauf nicht festgehalten");
  playTo(BEFORE_CONFIRMED);
  assert.deepEqual(reached(), [true, true, true], "nach dem zweiten Versuch fällt ein Status zurück");
});

test("Szene III: lädt keine Quelle des Films, bleibt der ganze Ablauf nach dem zweiten Versuch stehen", () => {
  const { playTo, reached, source, fail } = failingScene(NO_SOURCE);
  fail(source);
  playTo(BEFORE_CONFIRMED);
  assert.deepEqual(reached(), [true, true, true]);
});

test("Szene III: scheitert nur eine Quelle und der Film lädt weiter, läuft der Ablauf normal an", () => {
  const { playTo, reached, source, fail } = failingScene(LOADING);
  fail(source);
  playTo(BEFORE_CONFIRMED);
  assert.deepEqual(reached(), [true, false, false]);
});
