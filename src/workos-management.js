import { anfrage } from "./utils/anfrage.ts";
import { HTTP_NOT_FOUND } from "./utils/http.ts";
import { fristSignal } from "./utils/zeitquelle.ts";
const NUTZER_LOESCHEN_FRIST_MS = 15_000;
const NUTZER_PRUEFEN_FRIST_MS = 10_000;

export function makeWorkosManagement(config, { _fetch = anfrage } = {}) {
  const usersEndpoint = `${config.auth.workosApiBase}/user_management/users`;

  return {
    async deleteUser(subject) {
      const response = await _fetch(`${usersEndpoint}/${encodeURIComponent(subject)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${config.auth.workosManagementApiKey}` },
        signal: fristSignal(NUTZER_LOESCHEN_FRIST_MS),
        fristMs: NUTZER_LOESCHEN_FRIST_MS,
      });
      if (response.status === HTTP_NOT_FOUND) return { deleted: true, alreadyGone: true };
      if (!response.ok) throw new Error(`workos_management deleteUser HTTP ${response.status}`);
      return { deleted: true, alreadyGone: false };
    },

    async userExists(subject) {
      const response = await _fetch(`${usersEndpoint}/${encodeURIComponent(subject)}`, {
        headers: { Authorization: `Bearer ${config.auth.workosManagementApiKey}` },
        signal: fristSignal(NUTZER_PRUEFEN_FRIST_MS),
        fristMs: NUTZER_PRUEFEN_FRIST_MS,
      });
      if (response.status === HTTP_NOT_FOUND) return false;
      if (!response.ok) throw new Error(`workos_management userExists HTTP ${response.status}`);
      return true;
    },
  };
}
