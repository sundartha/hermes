import { config } from "../config.ts";
import { leseVerbindung, schreibVerbindung } from "../store/eingang.js";
import { macheTtsAblage } from "./tts/satz-ablage.ts";
import { macheZeichenzaehler } from "./tts/zeichen-zaehler.ts";

export const ttsAblage = macheTtsAblage({ lesend: leseVerbindung, ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs });
export const zeichenzaehler = macheZeichenzaehler({ schreibend: schreibVerbindung });

export { macheTtsAblage, macheZeichenzaehler };
export { makeDirectiveSynth } from "./tts/directive-synth.ts";
export { createTtsStore } from "./tts/store.ts";
export { makeAblageBisFreigabe } from "./tts/ablage-bis-freigabe.ts";
export { summarizeCall } from "./claude.js";
export { fetchPrecallBriefing } from "./precall-briefing.js";
