import pg from "pg";

pg.Pool = class WerfenderPool {
  constructor() {
    if (process.env.POOL_FEHLER === "ohne-meldung") throw Object.assign(new AggregateError([], "entfaellt"), { message: "" });
    throw new Error("mit-meldung");
  }
};
