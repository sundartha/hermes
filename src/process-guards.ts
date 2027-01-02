import path from "node:path";
import { maskiereStrom } from "./sperrdaten/eingang.ts";
import { SCHADEN_FEHLER, fehlerStapel, meldeSchaden, mitAnfrageKennung } from "./utils/eingang.ts";

const STDIO_MCP_EINSTIEG = "mcp-server";

export function onUnhandledRejection(reason: unknown): void {
  console.error("[guard] unhandledRejection:", fehlerStapel(reason));
}

export function onUncaughtException(err: unknown): void {
  meldeSchaden(SCHADEN_FEHLER);
  console.error("[guard] uncaughtException:", fehlerStapel(err));
}

export function installProcessGuards(): void {
  maskiereStrom(process.stderr, mitAnfrageKennung);
  if (path.parse(String(process.argv[1])).name !== STDIO_MCP_EINSTIEG) maskiereStrom(process.stdout, mitAnfrageKennung);
  process.removeListener("unhandledRejection", onUnhandledRejection);
  process.removeListener("uncaughtException", onUncaughtException);
  process.on("unhandledRejection", onUnhandledRejection);
  process.on("uncaughtException", onUncaughtException);
}

installProcessGuards();
