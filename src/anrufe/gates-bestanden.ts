export interface Ablehnung {
  status: number;
  body: { error: string };
  audit: { event: string; grund: string; detail: string };
}

export interface OffeneAblehnung {
  status: number;
  body: { error: string; minutenfaktor?: number; restminuten?: number };
  audit: Ablehnung["audit"] | null;
}

export interface Tor<K, A extends OffeneAblehnung = Ablehnung> {
  name: string;
  run: (ctx: K) => Promise<A | null | undefined> | A | null | undefined;
}

export type BeiTorFehler<K, A extends OffeneAblehnung = Ablehnung> = (tor: Tor<K, A>, ctx: K, fehler: unknown) => A;

const SCHLUESSEL: unique symbol = Symbol("gates-bestanden");

let ausstellen: () => GatesBestanden;

export class GatesBestanden {
  readonly #nachweis: boolean;

  private constructor(schluessel: typeof SCHLUESSEL) {
    if (schluessel !== SCHLUESSEL) throw new TypeError("GatesBestanden wird nur von fuehreToreAus ausgestellt");
    this.#nachweis = true;
  }

  static {
    ausstellen = () => new GatesBestanden(SCHLUESSEL);
  }

  get gilt(): boolean {
    return this.#nachweis;
  }
}

export async function fuehreToreAus<K, A extends OffeneAblehnung = Ablehnung>(
  tore: readonly Tor<K, A>[],
  ctx: K,
  beiTorFehler: BeiTorFehler<K, A>,
): Promise<A | GatesBestanden> {
  for (const tor of tore) {
    let ablehnung: A | null | undefined;
    try {
      ablehnung = await tor.run(ctx);
    } catch (fehler) {
      return beiTorFehler(tor, ctx, fehler);
    }
    if (ablehnung) return ablehnung;
  }
  return ausstellen();
}
