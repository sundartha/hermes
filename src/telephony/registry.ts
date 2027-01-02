export type { Wahl } from "./adapters/telnyx/voice.ts";
import { telnyxVoice } from "./adapters/telnyx/voice.ts";
import { telnyxMessaging } from "./adapters/telnyx/messaging.ts";
import { renderDirectives as telnyxRenderDirectives } from "./adapters/telnyx/render.ts";
import { verifyInboundSignature as telnyxVerify, TS_HEADER } from "./adapters/telnyx/signature.ts";
import { telnyxSchluesselGueltig } from "./adapters/telnyx/schluessel.ts";
import { telnyxNumberProvisioning } from "./adapters/telnyx/numbers.ts";
import { telnyxPreisliste } from "./adapters/telnyx/preisliste.ts";
import { telnyxWebhookEvents } from "./adapters/telnyx/webhook-events.ts";
import { SPEAK_OUTCOME } from "./adapters/telnyx/speak-events.ts";
import { DEFAULT_PROVIDER, PROVIDER } from "../begriffe/eingang.ts";
import { config } from "../config.ts";
import { umhuelleAnbieter, escapeXml } from "../utils/eingang.ts";
import crypto from "node:crypto";

export { CALL_CONTROL_EREIGNIS } from "./call-control-ereignis.ts";
export { SPEAK_OUTCOME, escapeXml, TS_HEADER };

const fakeVoice = {
  endCall: () => Promise.resolve(),
  endCallViaCallControl: () => Promise.resolve(),
  dialCallControl: () => Promise.resolve({ callControlId: `fake_cc_${crypto.randomUUID()}` }),
  leitungsstand: () => Promise.resolve({ stand: "lebt" as const }),
  texmlStand: () => Promise.resolve({ stand: "lebt" as const }),
  playbackStart: () => Promise.resolve(),
  bridge: () => Promise.resolve(),
};

const PORT = Object.freeze({
  VOICE_CONTROL: "voiceControl",
  MESSAGING: "messaging",
  WEBHOOK_EVENTS: "webhookEvents",
  NUMBER_PROVISIONING: "numberProvisioning",
  VOICE_RENDERER: "voiceRenderer",
  PREISLISTE: "preisliste",
});

const gemessen = <T extends object>(objekt: T): T => umhuelleAnbieter(PROVIDER.TELNYX, objekt);

interface RenderAdapter {
  renderDirectives: typeof telnyxRenderDirectives;
}

interface AdapterTabellen {
  readonly [PORT.VOICE_CONTROL]?: Readonly<Record<string, typeof telnyxVoice>>;
  readonly [PORT.MESSAGING]?: Readonly<Record<string, typeof telnyxMessaging>>;
  readonly [PORT.WEBHOOK_EVENTS]?: Readonly<Record<string, typeof telnyxWebhookEvents>>;
  readonly [PORT.NUMBER_PROVISIONING]?: Readonly<Record<string, typeof telnyxNumberProvisioning>>;
  readonly [PORT.VOICE_RENDERER]?: Readonly<Record<string, RenderAdapter>>;
  readonly [PORT.PREISLISTE]?: Readonly<Record<string, typeof telnyxPreisliste>>;
}

const ADAPTERS: AdapterTabellen = Object.freeze({
  [PORT.VOICE_CONTROL]: { [PROVIDER.TELNYX]: gemessen(telnyxVoice) },
  [PORT.MESSAGING]: { [PROVIDER.TELNYX]: gemessen(telnyxMessaging) },
  [PORT.WEBHOOK_EVENTS]: { [PROVIDER.TELNYX]: telnyxWebhookEvents },
  [PORT.NUMBER_PROVISIONING]: { [PROVIDER.TELNYX]: gemessen(telnyxNumberProvisioning) },
  [PORT.VOICE_RENDERER]: { [PROVIDER.TELNYX]: { renderDirectives: telnyxRenderDirectives } },
  [PORT.PREISLISTE]: { [PROVIDER.TELNYX]: gemessen(telnyxPreisliste) },
});

function pick(port: typeof PORT.VOICE_CONTROL, provider: string): typeof telnyxVoice;
function pick(port: typeof PORT.MESSAGING, provider: string): typeof telnyxMessaging;
function pick(port: typeof PORT.WEBHOOK_EVENTS, provider: string): typeof telnyxWebhookEvents;
function pick(port: typeof PORT.NUMBER_PROVISIONING, provider: string): typeof telnyxNumberProvisioning;
function pick(port: typeof PORT.VOICE_RENDERER, provider: string): RenderAdapter;
function pick(port: typeof PORT.PREISLISTE, provider: string): typeof telnyxPreisliste;
function pick(port: keyof AdapterTabellen, provider: string): unknown {
  const impl = ADAPTERS[port]?.[provider];
  if (impl === undefined)
    throw new Error(`Provider '${provider}' fuer Port '${port}' nicht unterstuetzt`);
  return impl;
}

type Sprachsteuerung = (typeof fakeVoice & { redirectCall?: undefined }) | typeof telnyxVoice;

export const voiceControl: { fuer(provider?: string | null): Sprachsteuerung }["fuer"] = (provider: string = DEFAULT_PROVIDER): Sprachsteuerung => {
  if (config.safety.fakeOriginate) return fakeVoice;
  return pick(PORT.VOICE_CONTROL, provider);
};

export const messaging = (provider: string = DEFAULT_PROVIDER): typeof telnyxMessaging => pick(PORT.MESSAGING, provider);

export const webhookEvents = (provider: string = DEFAULT_PROVIDER): typeof telnyxWebhookEvents => pick(PORT.WEBHOOK_EVENTS, provider);

export const numberProvisioning = (provider: string = PROVIDER.TELNYX): typeof telnyxNumberProvisioning =>
  pick(PORT.NUMBER_PROVISIONING, provider);

export const preisliste = (provider: string = PROVIDER.TELNYX): typeof telnyxPreisliste => pick(PORT.PREISLISTE, provider);

export const voiceRenderer: { fuer(provider?: string | null): RenderAdapter }["fuer"] = (provider: string = DEFAULT_PROVIDER) => pick(PORT.VOICE_RENDERER, provider);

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
