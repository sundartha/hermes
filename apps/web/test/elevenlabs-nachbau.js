import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

export const ELEVENLABS_API = "api.elevenlabs.io";
const REPLACED_LIBRARY = "export const Conversation = { startSession: (options) => window.elevenLabs.startSession(options) };";

function scriptsNamingElevenLabs(distDir) {
  const scripts = readdirSync(distDir, { recursive: true }).filter((name) => /\.m?js$/.test(name));
  return scripts.filter((name) => readFileSync(join(distDir, name), "utf8").includes(ELEVENLABS_API)).map((name) => `/${name.split(sep).join("/")}`);
}

export function libraryPaths(distDir) {
  const paths = scriptsNamingElevenLabs(distDir);
  assert.ok(paths.length > 0, `Die gebaute Website enthält die Gesprächsbibliothek nicht: Kein Skript nennt ${ELEVENLABS_API}`);
  return paths;
}

export function answerLibraryWith(distDir, reply) {
  const paths = scriptsNamingElevenLabs(distDir);
  return ({ url }) => (paths.includes(new URL(url).pathname) ? reply : null);
}

export function withReplacedLibrary(distDir) {
  return answerLibraryWith(distDir, { headers: { "Content-Type": "text/javascript; charset=utf-8" }, body: REPLACED_LIBRARY });
}

function imitateElevenLabs() {
  const FREQUENCIES = 1024;
  const tracks = [];
  const allowed = [];
  const line = {
    line: "steht sofort",
    permission: "sofort",
    microphoneError: null,
    questions: [],
    calls: [],
    sockets: [],
    allowMicrophone: () => allowed.splice(0).forEach((allow) => allow()),
    openMicrophones: () => tracks.filter((track) => track.readyState === "live").length,
    lastCall: () => line.calls.at(-1),
  };
  window.elevenLabs = line;
  window.WebSocket = class {
    constructor(url) {
      line.sockets.push(String(url));
      throw new Error("Tests bauen keine echte Verbindung auf");
    }
  };

  function openMicrophone() {
    const { stream } = new AudioContext().createMediaStreamDestination();
    tracks.push(...stream.getTracks());
    return stream;
  }

  MediaDevices.prototype.getUserMedia = async (wanted) => {
    line.questions.push(wanted);
    if (line.permission === "später") await new Promise((allow) => allowed.push(allow));
    if (line.microphoneError) throw new DOMException("Kein Mikrofon im Test", line.microphoneError);
    return openMicrophone();
  };

  async function loadAudioWorklet({ workletPaths }) {
    const ownPath = workletPaths?.rawAudioProcessor;
    const path = ownPath ?? URL.createObjectURL(new Blob([""], { type: "application/javascript" }));
    try {
      await new AudioContext().audioWorklet.addModule(path);
      return "geladen";
    } catch (error) {
      return `nicht geladen von ${path}: ${error.message}`;
    }
  }

  function whenAnswered(call) {
    if (line.line === "steht sofort") return Promise.resolve();
    if (line.line === "kommt nicht zustande") return Promise.reject(new Error("ElevenLabs API returned 500"));
    return new Promise((connect, refuse) => Object.assign(call, { connect, refuse: () => refuse(new Error("LiveKit: could not establish pc connection")) }));
  }

  line.startSession = async (options) => {
    const microphone = openMicrophone();
    const call = { options, state: "verbindet", audioWorklet: "lädt" };
    const stop = (state) => {
      call.state = state;
      call.endedAt = performance.now();
      microphone.getTracks().forEach((track) => track.stop());
    };
    call.end = (details) => {
      if (call.state !== "läuft") return;
      stop("beendet");
      options.onDisconnect?.(details);
    };
    call.mode = (mode) => options.onModeChange?.({ mode });
    call.says = (message) => {
      call.mode("speaking");
      options.onMessage?.({ source: "ai", role: "agent", message });
    };
    call.hearsVisitor = () => microphone.getTracks().some((track) => track.readyState === "live" && track.enabled);
    call.hears = (message) => options.onMessage?.({ source: "user", role: "user", message });
    line.calls.push(call);
    call.audioWorklet = await loadAudioWorklet(options);
    try {
      await whenAnswered(call);
    } catch (error) {
      stop("gescheitert");
      throw error;
    }
    call.state = "läuft";
    call.startedAt = performance.now();
    options.onConnect?.({ conversationId: "conv_test" });
    return {
      endSession: async () => call.end({ reason: "user" }),
      setMicMuted: (muted) => microphone.getTracks().forEach((track) => Object.assign(track, { enabled: !muted })),
      setVolume: () => {},
      getInputByteFrequencyData: () => new Uint8Array(FREQUENCIES),
      getOutputByteFrequencyData: () => new Uint8Array(FREQUENCIES),
      getInputVolume: () => 0,
      getOutputVolume: () => 0,
    };
  };
}

function makeTimeSkippable() {
  const MS_PER_SECOND = 1000;
  const start = window.setTimeout.bind(window);
  const stop = window.clearTimeout.bind(window);
  const today = Date.now.bind(Date);
  const sinceLoading = performance.now.bind(performance);
  const waiting = new Map();
  let skipped = 0;
  let count = 0;

  const now = () => sinceLoading() + skipped;
  const arm = (id, { due, run }) => {
    const running = start(() => {
      waiting.delete(id);
      run();
    }, Math.max(0, due - now()));
    waiting.set(id, { due, run, running });
  };
  Date.now = () => today() + skipped;
  window.Date = new Proxy(Date, { construct: (RealDate, given) => (given.length > 0 ? new RealDate(...given) : new RealDate(RealDate.now())) });
  performance.now = now;
  window.setTimeout = (run, ms = 0, ...args) => {
    count += 1;
    arm(count, { due: now() + Number(ms), run: () => run(...args) });
    return count;
  };
  window.clearTimeout = (id) => {
    const timer = waiting.get(id);
    if (!timer) return;
    stop(timer.running);
    waiting.delete(id);
  };
  window.skipSeconds = (seconds) => {
    skipped += seconds * MS_PER_SECOND;
    for (const [id, timer] of [...waiting]) {
      stop(timer.running);
      arm(id, timer);
    }
  };
  window.skipTo = (localTime) => window.skipSeconds((new Date(localTime).getTime() - Date.now()) / MS_PER_SECOND);
}

function blockStorage() {
  Object.defineProperty(window, "localStorage", {
    get() {
      throw new DOMException("Access is denied for this document.", "SecurityError");
    },
  });
}

function refuseToStore() {
  Storage.prototype.setItem = () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
}

export const ELEVENLABS = `(${imitateElevenLabs})();`;
export const SKIPPABLE_TIME = `(${makeTimeSkippable})();`;
export const STORAGE_BLOCKED = `(${blockStorage})();`;
export const STORAGE_REFUSES = `(${refuseToStore})();`;

export function whatReachesTheAgent() {
  const { agentId, signedUrl, conversationToken, overrides, dynamicVariables, customLlmExtraBody, userId } = window.elevenLabs.lastCall().options;
  return JSON.parse(JSON.stringify({ agentId, signedUrl, conversationToken, overrides, dynamicVariables, customLlmExtraBody, userId }));
}
