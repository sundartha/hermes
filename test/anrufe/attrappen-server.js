import { EventEmitter } from "node:events";
import http from "node:http";

const HTTP_OK = 200;
const EREIGNIS_AENDERUNG = "aenderung";

export function starteAttrappe(behandeln) {
  const ereignisse = new EventEmitter();
  const server = http.createServer((anfrage, antwort) => {
    antwort.on("finish", () => ereignisse.emit(EREIGNIS_AENDERUNG, "attrappe"));
    return behandeln(anfrage, antwort);
  });
  return new Promise((bereit) => {
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = server.address();
      bereit({
        url: `http://127.0.0.1:${port}`,
        ereignisse,
        close: () => new Promise((geschlossen) => server.close(geschlossen)),
      });
    });
  });
}

export function starteJsonAttrappe(antwort, status = HTTP_OK) {
  return starteAttrappe((anfrage, antwortStrom) => {
    anfrage.resume();
    anfrage.on("end", () => {
      antwortStrom.writeHead(status, { "content-type": "application/json" });
      antwortStrom.end(JSON.stringify(typeof antwort === "function" ? antwort() : antwort));
    });
  });
}
