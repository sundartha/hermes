import { speicherBereiche } from "../../src/store/eingang.js";
import { kundeAusZustand } from "../helpers.js";

export async function kundenkontextAusZustand(state, tenantId) {
  const kunde = kundeAusZustand(state, tenantId);
  const { mandant } = speicherBereiche({ kundeOderRueckfall: async () => kunde });
  return { ...(await mandant.tenantContext(tenantId)), timezone: kunde.timezone };
}
