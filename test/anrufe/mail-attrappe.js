import { starteAttrappe } from "./attrappen-server.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_SERVER_ERROR = 500;
const VERSAND_PFAD = "/v3/smtp/email";
export const BREVO_ADRESSE = "https://api.brevo.com";
const API_SCHLUESSEL = "mail-attrappe-schluessel";
const ABSENDER = "hermes@mail-attrappe.invalid";

export function umleitungVonBrevo(ziel) {
  const skript = [
    "const echt = globalThis.fetch;",
    `globalThis.fetch = (url, optionen) => echt(String(url).replace(${JSON.stringify(BREVO_ADRESSE)}, ${JSON.stringify(ziel)}), optionen);`,
  ].join("\n");
  return `--import=data:text/javascript,${encodeURIComponent(skript)}`;
}

function antworte(res, status) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end("{}");
}

export async function starteMailAttrappe() {
  const angekommen = [];
  const versuche = [];
  const abgelehnt = new Set();
  const angehalten = new Map();
  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", async () => {
      if (req.method !== "POST" || req.url !== VERSAND_PFAD) return antworte(res, HTTP_OK);
      const mail = JSON.parse(roh);
      const an = mail.to[0].email;
      versuche.push(an);
      attrappe.ereignisse.emit("aenderung", "versuch");
      await angehalten.get(an);
      if (abgelehnt.has(an)) return antworte(res, HTTP_SERVER_ERROR);
      angekommen.push({ an, betreff: mail.subject, text: mail.textContent, html: mail.htmlContent });
      return antworte(res, HTTP_CREATED);
    });
  });
  return {
    umgebung: {
      BREVO_API_KEY: API_SCHLUESSEL,
      MAIL_FROM: ABSENDER,
      NODE_OPTIONS: umleitungVonBrevo(attrappe.url),
    },
    fetchMitUmleitung: (echt) => (url, optionen) => echt(String(url).replace(BREVO_ADRESSE, attrappe.url), optionen),
    ereignisse: attrappe.ereignisse,
    lehneAb: (adresse) => {
      abgelehnt.add(adresse);
      return () => abgelehnt.delete(adresse);
    },
    halteAn: (adresse) => {
      const { promise, resolve } = Promise.withResolvers();
      angehalten.set(adresse, promise);
      return () => {
        angehalten.delete(adresse);
        resolve();
      };
    },
    versuche: (adresse) => versuche.filter((an) => adresse === undefined || an === adresse).length,
    an: (adresse) => angekommen.filter((mail) => mail.an === adresse),
    schliessen: attrappe.close,
  };
}
