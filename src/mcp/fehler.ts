import { MCP_ERROR_CODE, MCP_TEXTS, MCP_EINGABE_TEXTE } from "../i18n/eingang.ts";

type FehlerText = string | ((feldName: string) => string);

const TEXTE: {
  errors: Readonly<Record<string, FehlerText>>;
  denials: Readonly<Record<string, string>>;
} = MCP_TEXTS.en;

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

function knownToolErrorCodeText(err: unknown): FehlerText | undefined {
  const code = feld(err, "code");
  const entry = typeof code === "string" ? TEXTE.errors[code] : undefined;
  return typeof entry === "function" ? entry(String(feld(err, "field"))) : entry;
}

function zuWenigMinutenText(err: unknown): string | undefined {
  const minutenfaktor = feld(err, "minutenfaktor");
  const restminuten = feld(err, "restminuten");
  if (typeof minutenfaktor !== "number" || typeof restminuten !== "number") return undefined;
  return MCP_TEXTS.en.notEnoughMinutes(minutenfaktor, restminuten);
}

function denialReasonText(err: unknown): FehlerText | undefined {
  const reason = feld(err, "reason");
  if (typeof reason !== "string") return undefined;
  const denialText = (reason === "minutes" ? zuWenigMinutenText(err) : undefined) ?? TEXTE.denials[reason];
  if (denialText) return denialText;
  console.warn("[mcp] unbekannter Ablehnungsgrund:", sanitizedDenialReason(reason));
  return TEXTE.errors[MCP_ERROR_CODE.DENIAL_UNKNOWN];
}

function httpStatusClassText(httpStatus: unknown): FehlerText | undefined {
  if (httpStatus === NOT_FOUND_STATUS) return TEXTE.errors[MCP_ERROR_CODE.NOT_FOUND];
  if (httpStatus === NOT_PERMITTED_STATUS) return TEXTE.errors[MCP_ERROR_CODE.NOT_PERMITTED];
  if (httpStatus === TOO_MANY_REQUESTS_STATUS) return TEXTE.errors[MCP_ERROR_CODE.TOO_MANY_REQUESTS];
  const isClientError =
    typeof httpStatus === "number" &&
    httpStatus >= CLIENT_ERROR_STATUS_MIN &&
    httpStatus <= CLIENT_ERROR_STATUS_MAX;
  return isClientError ? TEXTE.errors[MCP_ERROR_CODE.REQUEST_REJECTED] : undefined;
}

function eingabeFehlerText(err: unknown): FehlerText | undefined {
  const kennung = feld(err, "inputError");
  if (typeof kennung !== "string") return undefined;
  const eintrag = Object.hasOwn(MCP_EINGABE_TEXTE, kennung) ? MCP_EINGABE_TEXTE[kennung] : undefined;
  if (!eintrag) return TEXTE.errors[MCP_ERROR_CODE.REQUEST_REJECTED];
  const field = feld(err, "inputField");
  const max = feld(err, "inputMax");
  return eintrag({
    ...(typeof field === "string" ? { field } : {}),
    ...(typeof max === "number" ? { max } : {}),
  });
}

function resolvedToolErrorText(err: unknown): FehlerText | undefined {
  const known = knownToolErrorCodeText(err);
  if (known) return known;
  const denial = denialReasonText(err);
  if (denial) return denial;
  const eingabe = eingabeFehlerText(err);
  if (eingabe) return eingabe;
  const statusText = httpStatusClassText(feld(err, "httpStatus"));
  if (statusText) return statusText;
  console.error("[mcp] Tool-Fehler ohne bekannte Kennung:", feld(err, "name"), feld(err, "message"));
  return TEXTE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];
}

const LAST_RESORT_ERROR_TEXT = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];

export function toolErrorText(err: unknown): string {
  const text = resolvedToolErrorText(err);
  return typeof text === "string" && text.trim() !== "" ? text : LAST_RESORT_ERROR_TEXT;
}
