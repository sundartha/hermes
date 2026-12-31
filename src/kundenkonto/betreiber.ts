interface Konto {
  role?: string | null | undefined;
  email?: string | null | undefined;
  kaufUnbestaetigt?: boolean | null | undefined;
}

export function istBetreiber(konto: Konto | null | undefined, adminEmails: readonly string[]): boolean {
  if (!konto || konto.kaufUnbestaetigt) return false;
  const adresse = konto.email?.toLowerCase();
  return konto.role === "admin" || adminEmails.some((eingetragen) => eingetragen.toLowerCase() === adresse);
}

export function betreiberKennzeichen(konto: Konto, adminEmails: readonly string[]): { betreiber?: true } {
  return istBetreiber(konto, adminEmails) ? { betreiber: true } : {};
}
