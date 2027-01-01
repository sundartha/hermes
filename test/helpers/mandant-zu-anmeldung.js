import { makeMandantZuAnmeldung } from "../../src/kundenkonto/eingang.ts";

export const mandantZuAnmeldungIn = ({ leseVerbindung, schreibVerbindung }) =>
  makeMandantZuAnmeldung({ lesend: leseVerbindung, schreibend: schreibVerbindung });
