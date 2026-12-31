interface Konto {
  role?: string | null | undefined;
  email?: string | null | undefined;
  kaufUnbestaetigt?: boolean | null | undefined;
}

export function istEingetragen(konto: Konto | null | undefined, adminEmails: readonly string[]): boolean {
  if (!konto || konto.kaufUnbestaetigt) return false;
  const adresse = konto.email?.toLowerCase();
  return adminEmails.some((eingetragen) => eingetragen.toLowerCase() === adresse);
}

export function istBetreiber(konto: Konto | null | undefined, adminEmails: readonly string[]): boolean {
  if (!konto || konto.kaufUnbestaetigt) return false;
  return konto.role === "admin" || istEingetragen(konto, adminEmails);
}

export function betreiberKennzeichen(konto: Konto, adminEmails: readonly string[]): { betreiber?: true } {
  return istEingetragen(konto, adminEmails) ? { betreiber: true } : {};
}
