import { z } from "zod";
import { EMAIL_HINDERNIS } from "../begriffe/eingang.ts";
import { anfrage, fristSignal, HTTP_BAD_REQUEST, HTTP_NOT_FOUND, HTTP_SERVER_ERROR } from "../utils/eingang.ts";
const NUTZER_PRUEFEN_FRIST_MS = 10_000;
const NUTZER = z.object({ id: z.string().min(1), external_id: z.string().nullish() });
const NUTZER_LISTE = z.object({ data: z.array(NUTZER) });
const ABLEHNUNG = z.object({ code: z.string() });

type Nutzer = z.infer<typeof NUTZER>;
type Hindernis = (typeof EMAIL_HINDERNIS)[keyof typeof EMAIL_HINDERNIS];

interface NeuerNutzer {
  email: string;
  firstName: string | undefined;
  lastName: string | undefined;
  externalId: string;
}

interface WorkosManagement {
  createUser: (angaben: NeuerNutzer) => Promise<Nutzer | null>;
  userByExternalId: (externalId: string) => Promise<Nutzer | null>;
  usersByEmail: (email: string) => Promise<Nutzer[]>;
  updateUserEmail: (subject: string, email: string) => Promise<Hindernis | null>;
  userExists: (subject: string) => Promise<boolean>;
  deleteUser: (subject: string) => Promise<void>;
}

interface Zugang {
  auth: { workosApiBase: string; workosManagementApiKey: string };
}

interface Aufruf {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

const HINDERNIS_JE_ABLEHNUNG = new Map<string | undefined, Hindernis>([
  ["email_already_verified", EMAIL_HINDERNIS.BESTAETIGT],
  ["email_not_available", EMAIL_HINDERNIS.VERGEBEN],
]);

export function makeWorkosManagement(config: Zugang, { _fetch = anfrage }: { _fetch?: typeof anfrage } = {}): WorkosManagement {
  const usersEndpoint = `${config.auth.workosApiBase}/user_management/users`;

  const rufe = (pfad: string, { headers = {}, ...optionen }: Aufruf = {}): ReturnType<typeof anfrage> =>
    _fetch(`${usersEndpoint}${pfad}`, {
      ...optionen,
      headers: { Authorization: `Bearer ${config.auth.workosManagementApiKey}`, ...headers },
      signal: fristSignal(NUTZER_PRUEFEN_FRIST_MS),
      fristMs: NUTZER_PRUEFEN_FRIST_MS,
    });

  return {
    async createUser({ email, firstName, lastName, externalId }) {
      const response = await rufe("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, first_name: firstName, last_name: lastName, external_id: externalId }),
      });
      if (response.status >= HTTP_BAD_REQUEST && response.status < HTTP_SERVER_ERROR) return null;
      if (!response.ok) throw new Error(`workos_management createUser HTTP ${String(response.status)}`);
      return NUTZER.parse(await response.json());
    },

    async userByExternalId(externalId) {
      const response = await rufe(`/external_id/${encodeURIComponent(externalId)}`);
      if (response.status === HTTP_NOT_FOUND) return null;
      if (!response.ok) throw new Error(`workos_management userByExternalId HTTP ${String(response.status)}`);
      return NUTZER.parse(await response.json());
    },

    async usersByEmail(email) {
      const response = await rufe(`?${new URLSearchParams({ email }).toString()}`);
      if (!response.ok) throw new Error(`workos_management usersByEmail HTTP ${String(response.status)}`);
      return NUTZER_LISTE.parse(await response.json()).data;
    },

    async updateUserEmail(subject, email) {
      const response = await rufe(`/${encodeURIComponent(subject)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, email_verified: false }),
      });
      if (response.ok) return null;
      const ablehnung = response.status === HTTP_BAD_REQUEST ? ABLEHNUNG.safeParse(await response.json()).data?.code : undefined;
      const hindernis = HINDERNIS_JE_ABLEHNUNG.get(ablehnung);
      if (!hindernis) throw new Error(`workos_management updateUserEmail HTTP ${String(response.status)}`);
      return hindernis;
    },

    async userExists(subject) {
      const response = await rufe(`/${encodeURIComponent(subject)}`);
      if (response.status === HTTP_NOT_FOUND) return false;
      if (!response.ok) throw new Error(`workos_management userExists HTTP ${String(response.status)}`);
      return true;
    },

    async deleteUser(subject) {
      if (!config.auth.workosManagementApiKey) throw new Error("workos_management deleteUser: kein Management-Schluessel");
      const response = await rufe(`/${encodeURIComponent(subject)}`, { method: "DELETE" });
      if (response.status === HTTP_NOT_FOUND) return;
      if (!response.ok) throw new Error(`workos_management deleteUser HTTP ${String(response.status)}`);
    },
  };
}
