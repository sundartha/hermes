import { planProfileFor } from "../../src/begriffe/plans.ts";
import {
  mcpPost,
  readToolResult,
  seedState,
  startIdp,
  toolCall,
  EL_OUTBOUND_BOOT_ENV,
} from "../helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const KYC_CARD = "card";
const TENANT = "t_rf_tore";
const SUB = "sub-rf-tore";
const SENDER = "+4915110000091";
const TARGET = "+4915112340091";
const OBJECTIVE = "Termin vereinbaren";
const OPENING_SENTENCE_JE_SPRACHE = Object.freeze({
  de: `Es geht um Folgendes: ${OBJECTIVE}.`,
  en: `Here's what I'm calling about: ${OBJECTIVE}.`,
  fr: `Voici l'objet de mon appel : ${OBJECTIVE}.`,
});
export const ALLE_OFFEN = {
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
};

function seed({ allowConsult }) {
  return seedState({
    tenants: [
      {
        id: TENANT,
        idpSubject: SUB,
        status: "active",
        ownerName: "Tore Kunde",
        kycLevel: KYC_CARD,
        ...kontingentSaat(),
      },
    ],
    profiles: { [TENANT]: { ...planProfileFor("business"), allowConsult } },
    numbers: [
      {
        id: "num_t_rf_tore",
        e164: SENDER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_rf_tore_1",
      },
    ],
  });
}

export async function placeCall({ env, allowConsult = true, language = "de" }) {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ...vorspannMandantenUmgebung([TENANT]),
      MCP_UI_ENABLED: "true",
      ...env,
    },
    seed: seed({ allowConsult }),
  });
  try {
    const token = await idp.sign({ sub: SUB });
    const result = await readToolResult(
      await mcpPost(
        `${srv.localUrl}/mcp`,
        token,
        toolCall("place_call", { to: TARGET, objective: OBJECTIVE, opening_sentence: OPENING_SENTENCE_JE_SPRACHE[language], language }),
      ),
    );
    return { result, anrufe: (await srv.leseSpeicher()).calls.length };
  } finally {
    await srv.stop();
    await idp.close();
  }
}

const TORE = ["master", "kontext", "mandant", "in_call"];
export const geschlossen = (text) => TORE.filter((tor) => text.includes(`[${tor}]`));
export const ANFANG = "Note: the consult question to the principal is NOT released for this call (closed: ";
export const ANFANG_DE = "Hinweis: Die Rueckfrage an den Auftraggeber ist fuer diesen Anruf NICHT freigegeben (geschlossen: ";
export const BERECHTIGUNG =
  "Note: live questions during the call only reach this chat if the connector's tool permission is granted.";
export const hinweis = (tore) => `${ANFANG}${tore.map((tor) => `[${tor}]`).join(", ")}).`;
