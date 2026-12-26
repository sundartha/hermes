import tonBaustein from "@elevenlabs/client/worklets/rawAudioProcessor.js?url";
import { getLang } from "../../lib/i18n.js";

const AGENT = "agent_7601mama9pk4ehjb8jbtzhg5vcps";
const HOECHSTENS_MS = 150_000;

async function frageNachMikrofon() {
  const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const spur of probe.getTracks()) spur.stop();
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
    await frageNachMikrofon();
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

  verbinde().catch(() => beende(() => fehler("ruf.nichtErreichbar")));
  return () => beende();
}
