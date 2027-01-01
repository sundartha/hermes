import crypto from "crypto";
import type { IncomingHttpHeaders } from "http";
import type { Response } from "express";
import { MS_PER_DAY, MS_PER_SECOND, safeEqual } from "../utils/eingang.ts";
import { SESSION_AUFBEWAHRUNG_TAGE } from "./session-aufbewahrung.ts";

export const SESSION_COOKIE_NAME = "__Host-session";
export const KAUF_COOKIE = "__Host-kauf";

const SITZUNG_ABMELDBAR_SEKUNDEN = (SESSION_AUFBEWAHRUNG_TAGE * MS_PER_DAY) / MS_PER_SECOND;

interface MitCookies {
  headers: Pick<IncomingHttpHeaders, "cookie">;
}

type CookieEintrag = readonly [name: string, wert: string | null, maxAge: number];

interface SitzungsCookie {
  id: string;
  secret: string;
  ttlSeconds: number;
}

const signatur = (value: string, secret: string): string =>
  crypto.createHmac("sha256", secret).update(value).digest("base64url");

export function signValue(value: string, secret: string): string {
  return `${value}.${signatur(value, secret)}`;
}

export function verifyValue(signed: string, secret: string): string | null {
  const i = signed.lastIndexOf(".");
  if (i < 1) return null;
  const value = signed.slice(0, i);
  return safeEqual(signed.slice(i + 1), signatur(value, secret)) ? value : null;
}

export function readCookie(req: MitCookies, name: string): string | null {
  const header = req.headers.cookie ?? "";
  for (const part of header.split("; ")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    if (part.slice(0, i) === name) {
      try {
        return decodeURIComponent(part.slice(i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function readSignedCookie(req: MitCookies, name: string, secret: string): string | null {
  const raw = readCookie(req, name);
  return raw ? verifyValue(raw, secret) : null;
}

export function setCookies(res: Response, entries: readonly CookieEintrag[]): void {
  for (const [name, value, maxAge] of entries) {
    const encoded = encodeURIComponent(value ?? "");
    const age = value === null ? 0 : maxAge;
    res.append("Set-Cookie", `${name}=${encoded}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${String(age)}`);
  }
}

export function clearCookies(res: Response, names: readonly string[]): void {
  setCookies(
    res,
    names.map((name) => [name, null, 0]),
  );
}

export function setzeSitzungsCookie(res: Response, { id, secret, ttlSeconds }: SitzungsCookie): void {
  setCookies(res, [[SESSION_COOKIE_NAME, signValue(id, secret), ttlSeconds + SITZUNG_ABMELDBAR_SEKUNDEN]]);
}
