import type { ErhobeneAngaben } from "../begriffe/eingang.ts";
import { messeAufruf } from "../utils/eingang.ts";

const CONVERSATION_PATH = "/v1/convai/conversations/";
const SIP_ANRUF_PATH = "/v1/convai/sip-trunk/outbound-call";
const PHONE_NUMBER_PATH = "/v1/convai/phone-numbers/";
const PHONE_NUMBERS_PATH = "/v1/convai/phone-numbers";
const CONVAI_SETTINGS_PATH = "/v1/convai/settings";
const CONVAI_SECRETS_PATH = "/v1/convai/secrets";
const CONVERSATIONS_PATH = "/v1/convai/conversations";
const AGENT_PATH = "/v1/convai/agents/";
const SECRET_TYP_NEU = "new";
const SECRET_TYP_UPDATE = "update";
const API_KEY_HEADER = "xi-api-key";

export interface ConvaiKonto {
  apiBase: string;
  apiKey: string;
}

export interface ConvaiZeile {
  role?: unknown;
  message?: string | null;
  time_in_call_secs?: unknown;
}

export interface ConvaiGespraech {
  status?: unknown;
  transcript?: (ConvaiZeile | null)[] | null;
  metadata?: {
    call_duration_secs?: unknown;
    start_time_unix_secs?: unknown;
    termination_reason?: unknown;
    error?: { code?: number | string | null; reason?: unknown } | null;
    phone_call?: { agent_number?: string | null; call_id?: string | null; call_sid?: unknown; phone_number_id?: string } | null;
  } | null;
  analysis?: { data_collection_results?: ErhobeneAngaben } | null;
}

interface ConvaiDaten extends ConvaiGespraech {
  conversation_id?: unknown;
  phone_number_id?: unknown;
  outbound_trunk?: { address?: unknown; username?: unknown } | null;
  conversations?: { conversation_id: string }[];
  has_more?: boolean;
  conversation_initiation_client_data?: { dynamic_variables?: { callee?: unknown; tenant_token?: unknown } };
  [schluessel: string]: unknown;
}

export interface ConvaiNummer {
  phone_number?: unknown;
  phone_number_id?: unknown;
  [schluessel: string]: unknown;
}

interface ConvaiAntwort {
  ok: boolean;
  status: number;
  json: () => Promise<ConvaiDaten | null>;
}

type ConvaiFetchImpl = (
  url: string,
  init: { method?: string; body?: string; headers: Record<string, string>; fristMs: number },
) => Promise<ConvaiAntwort>;

interface Verbindung {
  fetchImpl: ConvaiFetchImpl;
  account: ConvaiKonto;
}

type MitFrist = Verbindung & { timeoutMs?: number | undefined };

type ProviderFehler = Error & { providerStatus?: number };

export const REQUEST_TIMEOUT_MS = 120000;

function assertConvaiOk(res: ConvaiAntwort, op: string): void {
  if (res.ok) return;
  const err: ProviderFehler = new Error(`ElevenLabs ${op} fehlgeschlagen: HTTP ${String(res.status)}`);
  err.providerStatus = res.status;
  throw err;
}

interface Aufruf {
  path: string;
  op: string;
  vorgang: string;
  init: { method: string; body?: string };
}

async function sende({ fetchImpl, account, path, op, init, timeoutMs = REQUEST_TIMEOUT_MS }: MitFrist & Aufruf): Promise<ConvaiAntwort> {
  const res = await fetchImpl(`${account.apiBase}${path}`, {
    ...init,
    headers: { [API_KEY_HEADER]: account.apiKey, "content-type": "application/json" },
    fristMs: timeoutMs,
  });
  assertConvaiOk(res, op);
  return res;
}

function convaiFetch({
  istGelungen,
  ...aufruf
}: MitFrist & Aufruf & { istGelungen?: (antwort: ConvaiDaten | null) => boolean }): Promise<ConvaiDaten | null> {
  return messeAufruf({ anbieter: "elevenlabs", vorgang: aufruf.vorgang }, async () => (await sende(aufruf)).json(), istGelungen);
}

function wahrOderNull(wert: unknown): unknown {
  if (wert) return wert;
  return null;
}

export function fetchConversation({
  fetchImpl,
  account,
  conversationId,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: MitFrist & { conversationId: string }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: CONVERSATION_PATH + encodeURIComponent(conversationId),
    op: "Gespraechsabruf",
    vorgang: "gespraech-abfragen",
    init: { method: "GET" },
    timeoutMs,
  });
}

export function gespraechskennungVon(antwort: ConvaiDaten | null): string | null {
  const conversationId = antwort?.conversation_id;
  if (antwort?.["success"] === false || typeof conversationId !== "string" || !conversationId) return null;
  return conversationId;
}

export function startSipTrunkCall({ fetchImpl, account, body, timeoutMs }: MitFrist & { body: unknown }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: SIP_ANRUF_PATH,
    op: "Anrufauftrag",
    vorgang: "anruf-beauftragen",
    init: { method: "POST", body: JSON.stringify(body) },
    timeoutMs,
    istGelungen: (antwort) => gespraechskennungVon(antwort) !== null,
  });
}

async function fireAndForgetDelete(
  aufruf: MitFrist & Omit<Aufruf, "init">,
): Promise<{ accepted: boolean; status: number | null }> {
  try {
    const { status } = await messeAufruf({ anbieter: "elevenlabs", vorgang: aufruf.vorgang }, () =>
      sende({ ...aufruf, init: { method: "DELETE" } }),
    );
    return { accepted: true, status };
  } catch (fehler) {
    const status: unknown = Reflect.get(Object(fehler), "providerStatus");
    return { accepted: false, status: typeof status === "number" ? status : null };
  }
}

export function endConversation({
  fetchImpl,
  account,
  conversationId,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: MitFrist & { conversationId: string }): ReturnType<typeof fireAndForgetDelete> {
  return fireAndForgetDelete({
    fetchImpl,
    account,
    path: CONVERSATION_PATH + encodeURIComponent(conversationId),
    op: "Gespraechsende",
    vorgang: "gespraech-beenden",
    timeoutMs,
  });
}

export function fetchPhoneNumber({
  fetchImpl,
  account,
  phoneNumberId,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: MitFrist & { phoneNumberId: string }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: PHONE_NUMBER_PATH + encodeURIComponent(phoneNumberId),
    op: "Nummernabruf",
    vorgang: "nummer-abfragen",
    init: { method: "GET" },
    timeoutMs,
  });
}

export async function listPhoneNumbers({ fetchImpl, account, timeoutMs = REQUEST_TIMEOUT_MS }: MitFrist): Promise<ConvaiNummer[]> {
  const antwort = await convaiFetch({
    fetchImpl,
    account,
    path: PHONE_NUMBERS_PATH,
    op: "Nummernliste",
    vorgang: "nummern-auflisten",
    init: { method: "GET" },
    timeoutMs,
  });
  if (!Array.isArray(antwort)) throw new Error("ElevenLabs Nummernliste: Antwort ohne Liste");
  return antwort;
}

export async function createPhoneNumber({
  fetchImpl,
  account,
  body,
}: Verbindung & { body: unknown }): Promise<{ phoneNumberId: unknown }> {
  const antwort = await convaiFetch({
    fetchImpl,
    account,
    path: PHONE_NUMBERS_PATH,
    op: "Nummernregistrierung",
    vorgang: "nummer-registrieren",
    init: { method: "POST", body: JSON.stringify(body) },
  });
  return { phoneNumberId: wahrOderNull(antwort?.phone_number_id) };
}

export function deletePhoneNumber({
  fetchImpl,
  account,
  phoneNumberId,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: MitFrist & { phoneNumberId: string }): ReturnType<typeof fireAndForgetDelete> {
  return fireAndForgetDelete({
    fetchImpl,
    account,
    path: PHONE_NUMBER_PATH + encodeURIComponent(phoneNumberId),
    op: "Nummernloeschung",
    vorgang: "nummer-loeschen",
    timeoutMs,
  });
}

export function fetchConvaiSettings({ fetchImpl, account, timeoutMs = REQUEST_TIMEOUT_MS }: MitFrist): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: CONVAI_SETTINGS_PATH,
    op: "Workspace-Settings-Abruf",
    vorgang: "einstellungen-abfragen",
    init: { method: "GET" },
    timeoutMs,
  });
}

export function listConvaiSecrets({
  fetchImpl,
  account,
  search,
  pageSize,
}: Verbindung & { search: string; pageSize: number }): Promise<ConvaiDaten | null> {
  const query = new URLSearchParams({ search, page_size: String(pageSize) });
  return convaiFetch({
    fetchImpl,
    account,
    path: `${CONVAI_SECRETS_PATH}?${query.toString()}`,
    op: "Secret-Liste",
    vorgang: "geheimnisse-auflisten",
    init: { method: "GET" },
  });
}

export function createConvaiSecret({
  fetchImpl,
  account,
  name,
  value,
}: Verbindung & { name: string; value: string }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: CONVAI_SECRETS_PATH,
    op: "Secret-Anlegen",
    vorgang: "geheimnis-anlegen",
    init: { method: "POST", body: JSON.stringify({ type: SECRET_TYP_NEU, name, value }) },
  });
}

export function updateConvaiSecret({
  fetchImpl,
  account,
  secretId,
  name,
  value,
}: Verbindung & { secretId: string; name: string; value: string }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: `${CONVAI_SECRETS_PATH}/${encodeURIComponent(secretId)}`,
    op: "Secret-Aktualisieren",
    vorgang: "geheimnis-aendern",
    init: { method: "PATCH", body: JSON.stringify({ type: SECRET_TYP_UPDATE, name, value }) },
  });
}

export function patchPhoneNumber({
  fetchImpl,
  account,
  phoneNumberId,
  body,
}: Verbindung & { phoneNumberId: string; body: unknown }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: PHONE_NUMBER_PATH + encodeURIComponent(phoneNumberId),
    op: "Nummernregistrierung-Aendern",
    vorgang: "nummer-aendern",
    init: { method: "PATCH", body: JSON.stringify(body) },
  });
}

export function listConversations({
  fetchImpl,
  account,
  query,
}: Verbindung & { query: Record<string, string> }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: `${CONVERSATIONS_PATH}?${new URLSearchParams(query).toString()}`,
    op: "Gespraechsliste",
    vorgang: "gespraeche-auflisten",
    init: { method: "GET" },
  });
}

export function fetchAgent({
  fetchImpl,
  account,
  agentId,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: MitFrist & { agentId: string }): Promise<ConvaiDaten | null> {
  return convaiFetch({
    fetchImpl,
    account,
    path: AGENT_PATH + encodeURIComponent(agentId),
    op: "Agent-Abruf",
    vorgang: "agent-abfragen",
    init: { method: "GET" },
    timeoutMs,
  });
}
