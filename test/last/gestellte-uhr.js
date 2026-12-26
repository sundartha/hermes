export const MESSUNG_FERTIG = ".fertig";

export function stelleUhr(beginnMs, vorgestelltMs = () => 0) {
  const EchtesDate = globalThis.Date;
  const gestartet = EchtesDate.now();
  const jetzt = () => beginnMs + (EchtesDate.now() - gestartet) + vorgestelltMs();
  globalThis.Date = class extends EchtesDate {
    constructor(...werte) {
      super(...(werte.length === 0 ? [jetzt()] : werte));
    }

    static now() {
      return jetzt();
    }
  };
}
