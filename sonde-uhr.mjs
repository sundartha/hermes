const off = Number(process.env.UHR_VERSCHIEBUNG_MS || 0);
if (off) {
  const Echt = Date;
  const jetzt = () => Echt.now() + off;
  class Verschoben extends Echt {
    constructor(...a) { if (a.length === 0) super(jetzt()); else super(...a); }
    static now() { return jetzt(); }
  }
  globalThis.Date = Verschoben;
}
