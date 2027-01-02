export const HTTP_OK = 200;
export const HTTP_NO_CONTENT = 204;
export const HTTP_MOVED_PERMANENTLY = 301;
export const HTTP_FOUND = 302;
export const HTTP_BAD_REQUEST = 400;
export const HTTP_UNAUTHORIZED = 401;
export const HTTP_PAYMENT_REQUIRED = 402;
export const HTTP_FORBIDDEN = 403;
export const HTTP_NOT_FOUND = 404;
export const HTTP_METHOD_NOT_ALLOWED = 405;
export const HTTP_REQUEST_TIMEOUT = 408;
export const HTTP_CONFLICT = 409;
export const HTTP_TOO_MANY_REQUESTS = 429;
export const HTTP_SERVER_ERROR = 500;
export const HTTP_STATUS_MAX = 599;
export const HTTP_BAD_GATEWAY = 502;
export const HTTP_SERVICE_UNAVAILABLE = 503;

interface Antwort {
  status: (code: number) => { json: (koerper: unknown) => unknown };
}

export function antworteFehler(res: Antwort, status: number, code: string): unknown {
  return res.status(status).json({ error: code });
}

export function lehneEingabeAb(res: Antwort, ungueltig: boolean, meldung: string): boolean {
  if (ungueltig) antworteFehler(res, HTTP_BAD_REQUEST, meldung);
  return ungueltig;
}
