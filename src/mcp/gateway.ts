import { CONSULT_POLL_ABORT_MS, NO_EVENT } from "../consult/delivery.ts";
import { resolveGatewayUrl, config } from "../config.ts";
import { placeCallHopFristMs } from "../anrufe/eingang.ts";
import { MCP_ERROR_CODE } from "../i18n/eingang.ts";
import { ToolError, feld } from "./fehler.ts";
import { CALL_ARGS_EXEMPT_KEYS, rejectRestrictedData } from "./eingabe.ts";
import { anfrage as anfrageJs, MS_PER_MINUTE } from "../utils/eingang.ts";

const BAD_REQUEST_STATUS = 400;

type FeldArt = "array" | "object" | "string" | "number" | "boolean";

interface HopAnfrage {
  method: string;
  path: string;
  body?: unknown;
  identity: string | null;
  scopedTenant: string | null;
}

interface HopFehler extends Error {
  httpStatus?: number;
  reason?: string;
  minutenfaktor?: number;
  restminuten?: number;
  inputError?: string;
  inputField?: string;
  inputMax?: number;
}

interface HopAntwort {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

const anfrage: (
  url: string,
  optionen: { method: string; headers: Record<string, string>; body: string | null; fristMs: number },
) => Promise<HopAntwort> = anfrageJs;

const KENNUNG = /^[a-z0-9_]+$/;

function eingabehinweis(json: unknown, hinweis: string): Partial<HopFehler> {
  if (!KENNUNG.test(hinweis)) return {};
  const field = feld(json, "field");
  const max = feld(json, "max");
  return {
    inputError: hinweis,
    ...(typeof field === "string" ? { inputField: field } : {}),
    ...(typeof max === "number" ? { inputMax: max } : {}),
  };
}

function ablehnungsgrund(json: unknown, reason: string): Partial<HopFehler> {
  const minutenfaktor = feld(json, "minutenfaktor");
  const restminuten = feld(json, "restminuten");
  return {
    reason,
    ...(typeof minutenfaktor === "number" ? { minutenfaktor } : {}),
    ...(typeof restminuten === "number" ? { restminuten } : {}),
  };
}

async function api({ method, path, body, identity, scopedTenant, timeoutMs }: HopAnfrage & { timeoutMs: number }): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (identity) headers["X-Internal-Identity"] = identity;
  if (scopedTenant) headers["X-Internal-Tenant"] = scopedTenant;
  const res = await anfrage(resolveGatewayUrl() + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null,
    fristMs: timeoutMs,
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: HopFehler = new Error("upstream_status");
    err.httpStatus = res.status;
    const reason = feld(json, "reason");
    const hinweis = feld(json, "error");
    if (typeof reason === "string") Object.assign(err, ablehnungsgrund(json, reason));
    else if (res.status === BAD_REQUEST_STATUS && typeof hinweis === "string") Object.assign(err, eingabehinweis(json, hinweis));
    throw err;
  }
  return json;
}

export function requireFields<T>(obj: T, specs: Readonly<Record<string, FeldArt>>): T {
  if (obj == null || typeof obj !== "object") throw new ToolError(MCP_ERROR_CODE.UPSTREAM_INVALID);
  for (const [field, type] of Object.entries(specs)) {
    const value = feld(obj, field);
    const ok =
      type === "array"
        ? Array.isArray(value)
        : type === "object"
          ? value != null && typeof value === "object"
          : typeof value === type;
    if (!ok) throw new ToolError(MCP_ERROR_CODE.UPSTREAM_INCOMPLETE);
  }
  return obj;
}

const ABORT_ERROR_NAMES = new Set(["AbortError", "TimeoutError"]);
const isAbortError = (err: unknown): boolean => ABORT_ERROR_NAMES.has(String(feld(err, "name")));

export const PLACE_CALL_HOP_TIMEOUT_MS = placeCallHopFristMs(config.llm.briefingTimeoutMs);

export const MCP_HOP_TIMEOUT_MS = MS_PER_MINUTE;

export async function boundedHop(request: HopAnfrage): Promise<unknown> {
  try {
    return await api({ ...request, timeoutMs: MCP_HOP_TIMEOUT_MS });
  } catch (err) {
    if (isAbortError(err)) throw new ToolError(MCP_ERROR_CODE.HOP_TIMEOUT);
    throw err;
  }
}

const SERVER_ERROR_STATUS_MIN = 500;
const SERVER_ERROR_STATUS_MAX = 599;

function isServerErrorWithoutReason(err: unknown): boolean {
  const httpStatus = feld(err, "httpStatus");
  return (
    typeof feld(err, "reason") !== "string" &&
    typeof httpStatus === "number" &&
    httpStatus >= SERVER_ERROR_STATUS_MIN &&
    httpStatus <= SERVER_ERROR_STATUS_MAX
  );
}

export async function placeCallHop({ identity, scopedTenant, body }: Omit<HopAnfrage, "method" | "path">): Promise<unknown> {
  rejectRestrictedData(body, CALL_ARGS_EXEMPT_KEYS);
  try {
    return await api({
      method: "POST",
      path: "/api/calls",
      body,
      identity,
      scopedTenant,
      timeoutMs: PLACE_CALL_HOP_TIMEOUT_MS,
    });
  } catch (err) {
    if (isAbortError(err)) throw new ToolError(MCP_ERROR_CODE.CALL_START_UNCONFIRMED);
    if (isServerErrorWithoutReason(err)) throw new ToolError(MCP_ERROR_CODE.CALL_START_REJECTED);
    throw err;
  }
}

export async function pollConsultHop({ identity, scopedTenant, path }: Omit<HopAnfrage, "method" | "body">): Promise<unknown> {
  try {
    return await api({
      method: "GET",
      path,
      identity,
      scopedTenant,
      timeoutMs: CONSULT_POLL_ABORT_MS,
    });
  } catch (err) {
    if (isAbortError(err)) return NO_EVENT;
    throw err;
  }
}
