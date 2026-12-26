import { SITE_URL } from "../lib/agent-docs.js";
import { GATEWAY_URL } from "../lib/routes.js";
import { umzugsziel } from "../lib/umzugsziel.js";

export function ziehtUm() {
  const ziel = umzugsziel(location.href, { website: SITE_URL, gateway: GATEWAY_URL });
  if (ziel) location.replace(ziel);
  return Boolean(ziel);
}
