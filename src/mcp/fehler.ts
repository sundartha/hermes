import { MCP_ERROR_CODE, MCP_TEXTS } from "../i18n/mcp-texts.ts";

type FehlerText = string | ((feldName: string) => string);

interface TextTabellen {
  errors: Readonly<Record<string, FehlerText>>;
  denials: Readonly<Record<string, string>>;
}

export class ToolError extends Error {
  declare code: string;
  declare field: string | undefined;

  constructor(code: string, field?: string) {
    super(code);
    this.code = code;
    this.field = field;
  }
}

const NOT_FOUND_STATUS = 404;
const NOT_PERMITTED_STATUS = 403;
const TOO_MANY_REQUESTS_STATUS = 429;
const CLIENT_ERROR_STATUS_MIN = 400;
const CLIENT_ERROR_STATUS_MAX = 499;

const DENIAL_WARN_MAX_LEN = 40;

export function feld(err: unknown, name: string): unknown {
  return Reflect.get(Object(err), name);
}

function sanitizedDenialReason(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[^a-z_]/g, "")
    .slice(0, DENIAL_WARN_MAX_LEN);
}

function knownToolErrorCodeText(err: unknown, texts: TextTabellen): FehlerText | undefined {
  const code = feld(err, "code");
  const entry = typeof code === "string" ? texts.errors[code] : undefined;
  return typeof entry === "function" ? entry(String(feld(err, "field"))) : entry;
}

function denialReasonText(err: unknown, texts: TextTabellen): FehlerText | undefined {
  const reason = feld(err, "reason");
  if (typeof reason !== "string") return undefined;
  const denialText = texts.denials[reason];
  if (denialText) return denialText;
  console.warn("[mcp] unbekannter Ablehnungsgrund:", sanitizedDenialReason(reason));
  return texts.errors[MCP_ERROR_CODE.DENIAL_UNKNOWN];
}

function httpStatusClassText(httpStatus: unknown, texts: TextTabellen): FehlerText | undefined {
  if (httpStatus === NOT_FOUND_STATUS) return texts.errors[MCP_ERROR_CODE.NOT_FOUND];
  if (httpStatus === NOT_PERMITTED_STATUS) return texts.errors[MCP_ERROR_CODE.NOT_PERMITTED];
  if (httpStatus === TOO_MANY_REQUESTS_STATUS) return texts.errors[MCP_ERROR_CODE.TOO_MANY_REQUESTS];
  const isClientError =
    typeof httpStatus === "number" &&
    httpStatus >= CLIENT_ERROR_STATUS_MIN &&
    httpStatus <= CLIENT_ERROR_STATUS_MAX;
  return isClientError ? texts.errors[MCP_ERROR_CODE.REQUEST_REJECTED] : undefined;
}

function resolvedToolErrorText(err: unknown, texts: TextTabellen): FehlerText | undefined {
  const known = knownToolErrorCodeText(err, texts);
  if (known) return known;
  const denial = denialReasonText(err, texts);
  if (denial) return denial;
  const inputHint = feld(err, "inputHint");
  if (typeof inputHint === "string") return inputHint;
  const statusText = httpStatusClassText(feld(err, "httpStatus"), texts);
  if (statusText) return statusText;
  console.error("[mcp] Tool-Fehler ohne bekannte Kennung:", feld(err, "name"), feld(err, "message"));
  return texts.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];
}

const LAST_RESORT_ERROR_TEXT = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];

function withTextTables(texts: Partial<TextTabellen> | null | undefined): TextTabellen {
  return { errors: texts?.errors ?? {}, denials: texts?.denials ?? {} };
}

export function toolErrorText(err: unknown, texts?: Partial<TextTabellen> | null): string {
  const text = resolvedToolErrorText(err, withTextTables(texts));
  return typeof text === "string" && text.trim() !== "" ? text : LAST_RESORT_ERROR_TEXT;
}
