import { kundeAusZustand } from "../helpers.js";

const ersterVorname = (name) => name.trim().split(/\s+/)[0];

export async function kundenkontextAusZustand(state, tenantId) {
  const kunde = kundeAusZustand(state, tenantId);
  const ownerName = kunde.ownerName ?? "";
  return {
    tenantId,
    ownerName,
    firstName: kunde.firstName || ersterVorname(ownerName),
    settings: kunde.settings,
    timezone: kunde.timezone,
    profile: kunde.profile,
  };
}
