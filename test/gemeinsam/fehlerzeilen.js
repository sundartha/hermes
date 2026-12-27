import { EventEmitter } from "node:events";

export function fehlerzeilen(t) {
  const zeilen = [];
  const quelle = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    quelle.emit("aenderung", "fehlerzeile");
  });
  return { zeilen, quelle };
}
