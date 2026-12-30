import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { zugangsFingerabdruck } from "../../src/begriffe/inbound-path-decision.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { TRUNK_BENUTZER, nummernEintrag, starteNummernkonto } from "./el-nummernkonto.js";
import { SIP_PASSWORT_BEISPIEL } from "./erfundene-geheimnisse.js";

export const FRUEHER = "2026-12-01T08:00:00.123Z";
export const FINGERABDRUCK = zugangsFingerabdruck(EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER);
export const BELEG = { elInboundTrunkBelegtAt: FRUEHER, elInboundTrunkZugangFp: FINGERABDRUCK };
export const LAUF_NUMMERNPRUEFUNG = "nummern-elevenlabs";
const LAUF_ZU_ENDE = /\[el-trunk\] sweep (fertig|uebersprungen).*\n/;
export const REPARATUR_AN = { PROVISIONING_ENABLED: "true" };
export const MIT_TRUNK_ZUGANG = { TELNYX_SIP_TRUNK_USERNAME: TRUNK_BENUTZER, TELNYX_SIP_TRUNK_PASSWORD: SIP_PASSWORT_BEISPIEL };

export const e164Von = (stelle) => `+1202555${String(stelle).padStart(4, "0")}`;
export const kennungVon = (stelle) => `phnum_abgleich_${stelle}`;
export const eintrag = (stelle, abweichung) => nummernEintrag(kennungVon(stelle), e164Von(stelle), abweichung);

export const nummer = (stelle, felder = {}) => ({
  id: `num_abgleich_${stelle}`,
  tenantId: BOOTSTRAP_TENANT_ID,
  e164: e164Von(stelle),
  provider: "telnyx",
  status: "active",
  providerNumberId: `pnum_abgleich_${stelle}`,
  providerAgentPhoneNumberId: kennungVon(stelle),
  ...felder,
});

async function ergebnisDesAbgleichs(t, srv) {
  await srv.hintergrund.starte(LAUF_NUMMERNPRUEFUNG);
  await srv.warteBis(t, () => LAUF_ZU_ENDE.test(srv.stdout));
  return LAUF_ZU_ENDE.exec(srv.stdout)[0].trim();
}

export async function gleicheNummernAb(t, { nummern, env = {}, vorStart = [], ...konto }) {
  const { anfragen, aenderungen, beiElevenLabs, umgebung } = await starteNummernkonto(t, konto);
  let srv = await starteHermesAufTestdatenbank({ env: { ...umgebung, ...env }, seed: seedState({ numbers: nummern }), vorStart });
  t.after(() => srv.stop());
  const ergebnis = await ergebnisDesAbgleichs(t, srv);
  const { numbers } = await srv.leseSpeicher();
  const zeitpunktDesBelegs = (stelle) => numbers.find(({ id }) => id === `num_abgleich_${stelle}`).elInboundTrunkBelegtAt ?? null;
  const starteErneut = async (neueUmgebung) => {
    srv = await srv.neustart({ env: neueUmgebung });
    return ergebnisDesAbgleichs(t, srv);
  };
  return { srv, anfragen: [...anfragen], aenderungen, beiElevenLabs, protokoll: srv.stdout, ergebnis, zeitpunktDesBelegs, starteErneut };
}
