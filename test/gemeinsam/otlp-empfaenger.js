import { EventEmitter } from "node:events";
import http from "node:http";

const HTTP_OK = 200;
const EREIGNIS_AENDERUNG = "aenderung";

export function startEmpfaenger() {
  const exporte = [];
  const ereignisse = new EventEmitter();
  const empfaenger = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      exporte.push(JSON.parse(Buffer.concat(teile).toString("utf8")));
      ereignisse.emit(EREIGNIS_AENDERUNG, "otlp");
      res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
    });
  });
  return new Promise((resolve) => {
    empfaenger.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${empfaenger.address().port}/otlp`,
        exporte,
        ereignisse,
        stop: () => new Promise((fertig) => empfaenger.close(fertig)),
      });
    });
  });
}

export const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);

export const messwerte = (export_) =>
  Object.fromEntries(
    metrikenVon(export_)
      .filter((m) => m.gauge)
      .map((m) => [m.name, { einheit: m.unit, punkte: m.gauge.dataPoints }]),
  );

function letzterPassenderExport(empfaenger, pruefung, ab) {
  const neue = empfaenger.exporte.slice(ab);
  return neue.map(messwerte).findLast(pruefung);
}

export async function warteAufExport(empfaenger, pruefung, { ab = 0, t } = {}) {
  const { warteBis } = await import("../pg-helpers.js");
  return warteBis(t, { quellen: [empfaenger.ereignisse] }, () => letzterPassenderExport(empfaenger, pruefung, ab));
}

export const wert = (punkte) => Number(punkte[0].asDouble ?? punkte[0].asInt);
