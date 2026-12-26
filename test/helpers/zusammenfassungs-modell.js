import http from "node:http";

const HTTP_OK = 200;

export async function starteGelingendesZusammenfassungsModell(zusammenfassung) {
  let anfragen = 0;
  const gelesen = [];
  const server = http.createServer((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      anfragen += 1;
      const rumpf = Buffer.concat(teile).toString();
      gelesen.push(rumpf);
      const summary = typeof zusammenfassung === "function" ? zusammenfassung(rumpf) : zusammenfassung;
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end(JSON.stringify({
        id: "msg_zusammenfassung",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: JSON.stringify({ summary, actionItems: [], objective_achieved: true }) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 5 },
      }));
    });
  });
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen: () => anfragen,
    hatGelesen: (text) => gelesen.some((rumpf) => rumpf.includes(text)),
    close: () => {
      server.closeAllConnections();
      return new Promise((zu) => server.close(zu));
    },
  };
}
