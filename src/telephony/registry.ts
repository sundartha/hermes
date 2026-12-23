import { telnyxVoice, ASSIGNABLE_COST_RECORD_TYPES } from "./adapters/telnyx/voice.js";
import { telnyxMessaging } from "./adapters/telnyx/messaging.js";
import { renderDirectives as telnyxRenderDirectives, escapeXml } from "./adapters/telnyx/render.ts";
import { verifyInboundSignature as telnyxVerify, TS_HEADER } from "./adapters/telnyx/signature.ts";
import { telnyxSchluesselGueltig } from "./adapters/telnyx/schluessel.ts";
import { telnyxNumberProvisioning } from "./adapters/telnyx/numbers.js";
import { telnyxConfigRead } from "./adapters/telnyx/config-read.js";
import { telnyxWebhookEvents } from "./adapters/telnyx/webhook-events.js";
import { SPEAK_OUTCOME } from "./adapters/telnyx/speak-events.ts";
import { DEFAULT_PROVIDER, PROVIDER } from "../begriffe/nummern-vergabe.ts";
import { config } from "../config.ts";
import { umhuelleAnbieter } from "../utils/anbieter-messung.ts";
import crypto from "node:crypto";

export { CALL_CONTROL_EREIGNIS } from "./call-control-ereignis.ts";
export { DIRECTIVE, say, sayWithVoiceId, hangup, redirect, dialSip } from "./directives.ts";
export type {
  VoiceProfile,
  DialSipDirective,
  GatherDirective,
  HangupDirective,
  RedirectDirective,
  SayMitStimme,
} from "./directives.ts";
export { SPEAK_OUTCOME, ASSIGNABLE_COST_RECORD_TYPES, escapeXml, TS_HEADER };

const fakeVoice = {
  endCall: () => Promise.resolve(),
  endCallViaCallControl: () => Promise.resolve(),
  dialCallControl: () => Promise.resolve({ callControlId: `fake_cc_${crypto.randomUUID()}` }),
  playbackStart: () => Promise.resolve(),
  bridge: () => Promise.resolve(),
};

const PORT = Object.freeze({
  VOICE_CONTROL: "voiceControl",
  MESSAGING: "messaging",
  WEBHOOK_EVENTS: "webhookEvents",
  NUMBER_PROVISIONING: "numberProvisioning",
  PROVIDER_CONFIG_READ: "providerConfigRead",
  VOICE_RENDERER: "voiceRenderer",
});

const gemessen = <T extends object>(objekt: T): T => umhuelleAnbieter(PROVIDER.TELNYX, objekt);

interface RenderAdapter {
  renderDirectives: (direktiven: Parameters<typeof telnyxRenderDirectives>[0]) => ReturnType<typeof telnyxRenderDirectives>;
}

interface AdapterTabellen {
  readonly [PORT.VOICE_CONTROL]?: Readonly<Record<string, typeof telnyxVoice>>;
  readonly [PORT.MESSAGING]?: Readonly<Record<string, typeof telnyxMessaging>>;
  readonly [PORT.WEBHOOK_EVENTS]?: Readonly<Record<string, typeof telnyxWebhookEvents>>;
  readonly [PORT.NUMBER_PROVISIONING]?: Readonly<Record<string, typeof telnyxNumberProvisioning>>;
  readonly [PORT.PROVIDER_CONFIG_READ]?: Readonly<Record<string, typeof telnyxConfigRead>>;
  readonly [PORT.VOICE_RENDERER]?: Readonly<Record<string, RenderAdapter>>;
}

const ADAPTERS: AdapterTabellen = Object.freeze({
  [PORT.VOICE_CONTROL]: { [PROVIDER.TELNYX]: gemessen(telnyxVoice) },
  [PORT.MESSAGING]: { [PROVIDER.TELNYX]: gemessen(telnyxMessaging) },
  [PORT.WEBHOOK_EVENTS]: { [PROVIDER.TELNYX]: telnyxWebhookEvents },
  [PORT.NUMBER_PROVISIONING]: { [PROVIDER.TELNYX]: gemessen(telnyxNumberProvisioning) },
  [PORT.PROVIDER_CONFIG_READ]: { [PROVIDER.TELNYX]: gemessen(telnyxConfigRead) },
  [PORT.VOICE_RENDERER]: {
    [PROVIDER.TELNYX]: {
      renderDirectives: (direktiven: Parameters<typeof telnyxRenderDirectives>[0]) => telnyxRenderDirectives(direktiven, { sttProfile: config.voice.sttProfile }),
    },
  },
});

function pick(port: typeof PORT.VOICE_CONTROL, provider: string): typeof telnyxVoice;
function pick(port: typeof PORT.MESSAGING, provider: string): typeof telnyxMessaging;
function pick(port: typeof PORT.WEBHOOK_EVENTS, provider: string): typeof telnyxWebhookEvents;
function pick(port: typeof PORT.NUMBER_PROVISIONING, provider: string): typeof telnyxNumberProvisioning;
function pick(port: typeof PORT.PROVIDER_CONFIG_READ, provider: string): typeof telnyxConfigRead;
function pick(port: typeof PORT.VOICE_RENDERER, provider: string): RenderAdapter;
function pick(port: keyof AdapterTabellen, provider: string): unknown {
  const impl = ADAPTERS[port]?.[provider];
  if (impl === undefined)
    throw new Error(`Provider '${provider}' fuer Port '${port}' nicht unterstuetzt`);
  return impl;
}

export const CAPABILITY = Object.freeze({
  PLAY_AUDIO_TTS: "playAudioTts",
});

const PROVIDER_CAPABILITIES: Readonly<Record<string, Readonly<Record<string, boolean>>>> = Object.freeze({
  [PROVIDER.TELNYX]: Object.freeze({
    [CAPABILITY.PLAY_AUDIO_TTS]: true,
  }),
});

export function providerSupports(provider: string, capability: string): boolean {
  return PROVIDER_CAPABILITIES[provider]?.[capability] === true;
}

export const voiceControl = (provider: string = DEFAULT_PROVIDER): typeof fakeVoice | typeof telnyxVoice => {
  if (config.safety.fakeOriginate) return fakeVoice;
  return pick(PORT.VOICE_CONTROL, provider);
};

export const messaging = (provider: string = DEFAULT_PROVIDER): typeof telnyxMessaging => pick(PORT.MESSAGING, provider);

export const webhookEvents = (provider: string = DEFAULT_PROVIDER): typeof telnyxWebhookEvents => pick(PORT.WEBHOOK_EVENTS, provider);

export const numberProvisioning = (provider: string = PROVIDER.TELNYX): typeof telnyxNumberProvisioning =>
  pick(PORT.NUMBER_PROVISIONING, provider);

export const providerConfigRead = (provider: string = PROVIDER.TELNYX): typeof telnyxConfigRead =>
  pick(PORT.PROVIDER_CONFIG_READ, provider);

export const voiceRenderer = (provider: string = DEFAULT_PROVIDER): RenderAdapter => pick(PORT.VOICE_RENDERER, provider);

export function providerFromHeaders(headers: Readonly<Record<string, unknown>> | null | undefined): typeof PROVIDER.TELNYX | null {
  const kopfzeilen = headers ?? {};
  if (
    kopfzeilen["telnyx-signature-ed25519"] !== undefined &&
    kopfzeilen["telnyx-timestamp"] !== undefined
  )
    return PROVIDER.TELNYX;
  return null;
}

interface InboundSignaturePruefer {
  verifyInboundSignature: (req: Parameters<typeof telnyxVerify>[0]) => boolean;
  schluesselGueltig: (roh: unknown) => ReturnType<typeof telnyxSchluesselGueltig>;
}

export const inboundSignatureVerifier = (): InboundSignaturePruefer => ({
  verifyInboundSignature(req: Parameters<typeof telnyxVerify>[0]) {
    const provider = providerFromHeaders(req.headers);
    if (provider === PROVIDER.TELNYX) return telnyxVerify(req);
    return false;
  },
  schluesselGueltig: (roh: unknown) => telnyxSchluesselGueltig(roh),
});
