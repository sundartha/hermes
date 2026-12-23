import assert from "node:assert/strict";

export function anmeldungsSpeicher(zuordnung = {}, { lesefehler = null } = {}) {
  const calls = [];
  return {
    calls,
    async mandantZuAnmeldung(sub) {
      calls.push(sub);
      if (lesefehler) throw lesefehler;
      return Object.prototype.hasOwnProperty.call(zuordnung, sub) ? zuordnung[sub] : null;
    },
  };
}

export function antwortAttrappe() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(koerper) {
      this.body = koerper;
      return this;
    },
  };
}

export function durchlaufen(mandantAufloesen, req) {
  assert.equal(typeof mandantAufloesen, "function", "der Resolver liefert die Middleware mandantAufloesen");
  return new Promise((fertig, fehler) => {
    const res = {
      ...antwortAttrappe(),
      json(koerper) {
        this.body = koerper;
        fertig({ weiter: false, res });
        return this;
      },
    };
    const weiter = (err) => (err ? fehler(err) : fertig({ weiter: true, res }));
    Promise.resolve()
      .then(() => mandantAufloesen(req, res, weiter))
      .catch(fehler);
  });
}

export function mitAufloesung({ requestTenant, requireTenant, mandantAufloesen }) {
  const aufloesen = async (req) => {
    const { weiter, res } = await durchlaufen(mandantAufloesen, req);
    assert.equal(weiter, true, `mandantAufloesen hält die Anfrage an: ${res.statusCode} ${JSON.stringify(res.body)}`);
  };
  return {
    requestTenant: async (req) => {
      await aufloesen(req);
      return requestTenant(req);
    },
    requireTenant: async (req, res) => {
      await aufloesen(req);
      return requireTenant(req, res);
    },
  };
}

export const kundeKommtVomTestSelbst = (_anfrage, _antwort, weiter) => weiter();
