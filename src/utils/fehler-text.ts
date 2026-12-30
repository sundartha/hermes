export function fehlerText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function fehlerKennung(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const code: unknown = Reflect.get(Object(err), "code");
  return typeof code === "string" ? `${name} ${code}` : name;
}

export function fehlerStapel(err: unknown): string {
  return err instanceof Error && err.stack ? err.stack : String(err);
}

export function istFristfehler(err: unknown): boolean {
  return Reflect.get(Object(err), "frist") === true;
}
