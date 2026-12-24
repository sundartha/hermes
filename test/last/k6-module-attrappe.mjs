const KRYPTO = `
import { createHash, createHmac, randomBytes as zufall } from "node:crypto";
const alsPuffer = (wert) => (typeof wert === "string" ? Buffer.from(wert) : Buffer.from(wert));
const alsArrayBuffer = (puffer) => puffer.buffer.slice(puffer.byteOffset, puffer.byteOffset + puffer.byteLength);
const kodiere = (puffer, art) => {
  if (art === "hex") return puffer.toString("hex");
  if (art === "base64") return puffer.toString("base64");
  if (art === "base64rawurl") return puffer.toString("base64url");
  if (art === "base64url") return puffer.toString("base64").replace(/\\+/g, "-").replace(/\\//g, "_");
  if (art === "base64rawstd" || art === "rawstd") return puffer.toString("base64").replace(/=+$/, "");
  return alsArrayBuffer(puffer);
};
export const sha256 = (eingabe, art) => kodiere(createHash("sha256").update(alsPuffer(eingabe)).digest(), art);
export const hmac = (verfahren, schluessel, eingabe, art) => kodiere(createHmac(verfahren, schluessel).update(alsPuffer(eingabe)).digest(), art);
export const randomBytes = (laenge) => alsArrayBuffer(zufall(laenge));
export default { sha256, hmac, randomBytes };
`;

const KODIERUNG = `
const alsPuffer = (wert) => (typeof wert === "string" ? Buffer.from(wert) : Buffer.from(wert));
export const b64encode = (eingabe, art = "std") => {
  const text = alsPuffer(eingabe).toString("base64");
  if (art === "rawurl") return alsPuffer(eingabe).toString("base64url");
  if (art === "url") return text.replace(/\\+/g, "-").replace(/\\//g, "_");
  if (art === "rawstd") return text.replace(/=+$/, "");
  return text;
};
export const b64decode = (eingabe, art = "std", format) => {
  const puffer = Buffer.from(eingabe, art === "url" || art === "rawurl" ? "base64url" : "base64");
  return format === "s" ? puffer.toString() : puffer.buffer.slice(puffer.byteOffset, puffer.byteOffset + puffer.byteLength);
};
export default { b64encode, b64decode };
`;

const HTTP = `
const istBereich = (wert) => wert !== null && typeof wert === "object" && !Array.isArray(wert) && Number.isInteger(wert.min) && Number.isInteger(wert.max);
const expectedStatuses = (...status) => {
  status.forEach((wert, stelle) => {
    if (!Number.isInteger(wert) && !istBereich(wert)) {
      throw new TypeError("argument number " + (stelle + 1) + " to expectedStatuses was neither an integer nor an object like {min:100, max:329}");
    }
  });
  return { erwarteteStatus: status };
};
const request = (m, u, k, o) => globalThis.__k6.antwort(m, u, k, o);
const alsAnfrage = (eintrag) => {
  if (typeof eintrag === "string") return ["GET", eintrag, null, undefined];
  if (Array.isArray(eintrag)) return eintrag;
  if (typeof eintrag?.url !== "string") throw new TypeError("batch expects [method, url, body, params] or { method, url, body, params }");
  return [eintrag.method ?? "GET", eintrag.url, eintrag.body, eintrag.params];
};
const batch = (eintraege) => {
  const namen = Object.keys(eintraege);
  const anfragen = namen.map((name) => alsAnfrage(eintraege[name]));
  const antworten = globalThis.__k6.stapel?.(anfragen) ?? anfragen.map((anfrage) => request(...anfrage));
  return Array.isArray(eintraege) ? antworten : Object.fromEntries(namen.map((name, stelle) => [name, antworten[stelle]]));
};
export default { request, batch, get: (u, o) => request("GET", u, null, o), post: (u, k, o) => request("POST", u, k, o), expectedStatuses };
`;

const MODULE = {
  "k6/http": HTTP,
  "k6/execution": "export default globalThis.__k6.exec;",
  k6: "export const sleep = (sekunden) => globalThis.__k6.schlafe?.(sekunden); export const check = () => true; export default { sleep, check };",
  "k6/metrics":
    "export class Counter { constructor(n) { this.n = n; } add(w) { globalThis.__k6.zaehler.push([this.n, w]); } } export class Trend { constructor(n) { this.n = n; } add(w) { globalThis.__k6.trends?.push([this.n, w]); } }",
  "k6/crypto": KRYPTO,
  "k6/encoding": KODIERUNG,
};

export async function resolve(spezifizierer, kontext, weiter) {
  if (Object.hasOwn(MODULE, spezifizierer)) {
    return { url: `data:text/javascript,${encodeURIComponent(MODULE[spezifizierer])}`, shortCircuit: true };
  }
  return weiter(spezifizierer, kontext);
}
