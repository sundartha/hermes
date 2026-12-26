import tonBaustein from "@elevenlabs/client/worklets/rawAudioProcessor.js?url";
import { getLang } from "../../lib/i18n.js";

const AGENT = "agent_7601mama9pk4ehjb8jbtzhg5vcps";
const HOECHSTENS_MS = 150_000;
const HOECHSTENS_AM_TAG = 3;
const ZAEHLER = "hermes-gespraeche";
const MIKROFON_HINDERNIS = {
  NotAllowedError: "ruf.mikrofonGesperrt",
  SecurityError: "ruf.mikrofonGesperrt",
  NotFoundError: "ruf.keinMikrofon",
  OverconstrainedError: "ruf.keinMikrofon",
};

const heute = () => new Date().toDateString();

function gespraecheHeute() {
  try {
    const gemerkt = JSON.parse(localStorage.getItem(ZAEHLER));
    return gemerkt?.tag === heute() ? gemerkt.anzahl : 0;
  } catch {
    return 0;
  }
}

function zaehleGespraech() {
  try {
    localStorage.setItem(ZAEHLER, JSON.stringify({ tag: heute(), anzahl: gespraecheHeute() + 1 }));
  } catch {
  }
}

function hindernisVorDemMikrofon() {
  if (gespraecheHeute() >= HOECHSTENS_AM_TAG) return "ruf.genug";
  if (!navigator.onLine) return "ruf.keinNetz";
  if (!navigator.mediaDevices?.getUserMedia) return "ruf.browserOhneMikrofon";
  return null;
}

async function hindernisAmMikrofon() {
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const spur of probe.getTracks()) spur.stop();
    return null;
  } catch (fehler) {
    return MIKROFON_HINDERNIS[fehler.name] ?? "ruf.mikrofonGehtNicht";
  }
}

const istAbgerissen = ({ reason, context }) => reason === "error" && context?.type !== "max_duration_exceeded";

export function starteGespraech({ verbunden, modus, satz, ende, fehler }) {
  const language = getLang();
  let vorbei = false;
  let leitung;
  let uhr;

  const trenne = () => leitung?.endSession().catch(() => {});
  const beende = (melde = () => {}) => {
    if (vorbei) return;
    vorbei = true;
    clearTimeout(uhr);
    trenne();
    melde();
  };

  const verbinde = async () => {
    const hindernis = hindernisVorDemMikrofon() ?? (await hindernisAmMikrofon());
    if (hindernis) beende(() => fehler(hindernis));
    if (vorbei) return;
    const { Conversation } = await import("@elevenlabs/client");
    if (vorbei) return;
    leitung = await Conversation.startSession({
      agentId: AGENT,
      connectionType: "webrtc",
      workletPaths: { rawAudioProcessor: tonBaustein },
      overrides: { agent: { language } },
      onConnect() {
        if (vorbei) return;
        uhr = setTimeout(() => beende(ende), HOECHSTENS_MS);
        zaehleGespraech();
        verbunden();
      },
      onModeChange({ mode }) {
        if (!vorbei) modus({ spricht: mode === "speaking" });
      },
      onMessage({ role, message }) {
        if (!vorbei && role === "agent") satz(message);
      },
      onDisconnect: (grund) => beende(istAbgerissen(grund) ? () => fehler("ruf.abgerissen") : ende),
    });
    if (vorbei) trenne();
  };

  const nachDerRueckgabe = Promise.resolve();
  nachDerRueckgabe.then(verbinde).catch(() => beende(() => fehler(navigator.onLine ? "ruf.nichtErreichbar" : "ruf.keinNetz")));
  return { beende: () => beende(), schalteStumm: (stumm) => leitung?.setMicMuted(stumm) };
}
