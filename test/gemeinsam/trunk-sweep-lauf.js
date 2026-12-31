import {
  INIT_WEBHOOK_TOKEN_MIN_LENGTH,
  SIP_PASSWORD_MIN_LENGTH,
  zugangsFingerabdruck,
} from "../../src/begriffe/inbound-path-decision.ts";

const SIP_BENUTZER = "sip-benutzer-trunk-sweep";
const AGENT = "agent_trunk_sweep";

export const SWEEP_FINGERABDRUCK = zugangsFingerabdruck(SIP_BENUTZER);

export const passendeLeitung = (e164) => ({
  phone_number: e164,
  assigned_agent: { agent_id: AGENT },
  inbound_trunk: { has_auth_credentials: true, username: SIP_BENUTZER, allowed_numbers: [e164] },
});

export const abweichendeLeitung = (e164) => ({ ...passendeLeitung(e164), inbound_trunk: null });

const ausLeitungen = (leitungen) => ({
  listPhoneNumbers: () =>
    Promise.all(Object.entries(leitungen).map(async ([registrierung, leitung]) => ({ phone_number_id: registrierung, ...(await leitung()) }))),
  fetchPhoneNumber: async (registrierung) => leitungen[registrierung](),
});

export async function sweepeLeitungen({ nummern, leitungen, elRead = ausLeitungen(leitungen), reparatur, jetztIso }) {
  const { makeTrunkSweep } = await import("../../src/nummern/eingang.ts");
  const zeilen = [];
  const notiere = (zeile) => zeilen.push(zeile);
  const sweep = makeTrunkSweep({
    store: nummern,
    config: {
      voice: {
        elevenLabsInbound: {
          sipUser: SIP_BENUTZER,
          sipPassword: "p".repeat(SIP_PASSWORD_MIN_LENGTH),
          initWebhookToken: "t".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH),
          scope: "allowlist",
        },
        elevenLabsOutbound: { apiKey: "schluessel-trunk-sweep", agentId: AGENT },
      },
    },
    elRead,
    reparatur,
    logger: { log: notiere, error: notiere },
    jetzt: () => new Date(jetztIso),
  });
  const gescheitert = await sweep.pruefeNummern().then(() => false, () => true);
  return { zeilen, gescheitert };
}
