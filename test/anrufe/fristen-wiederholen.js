import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";

export const wiederholeFristenBis = (t, srv, { was, bedingung }) =>
  warteAuf(
    () => was,
    (signal) =>
      srv.warteBis({ signal }, async () => {
        await srv.hintergrund.starte("fristen");
        return bedingung();
      }),
    t.signal,
  );
