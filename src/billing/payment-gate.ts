import { HTTP_SERVER_ERROR } from "../utils/eingang.ts";

interface Antwort {
  status: (code: number) => { json: (koerper: unknown) => unknown };
}

export const ERROR_SERVER_UNCONFIGURED = "server_unconfigured";

export function requirePublicUrl(res: Antwort, config: { server: { publicUrl: string | null | undefined } }): boolean {
  if (config.server.publicUrl) return true;
  res.status(HTTP_SERVER_ERROR).json({ error: ERROR_SERVER_UNCONFIGURED });
  return false;
}
