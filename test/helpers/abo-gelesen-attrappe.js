export function mitAboGelesen(speicher) {
  const attrappe = {
    ...speicher,
    aboGelesen: async (tenantId) => ({
      abo: attrappe.tenantSubscription?.(tenantId) ?? {},
      stripe: attrappe.tenantStripe?.(tenantId) ?? {},
    }),
    kundeMitAbo: async (tenantId) => ({
      ...(await attrappe.kundeOderRueckfall(tenantId)),
      aboLesung: await attrappe.aboGelesen(tenantId),
      handyFenster: null,
      konten: [],
    }),
    imArbeitsschritt: async (_kunde, arbeit) => arbeit(),
  };
  return attrappe;
}

export function mitStripeKundeFallsLeer(speicher) {
  const attrappe = {
    ...mitAboGelesen(speicher),
    stripeKundeSetzenFallsLeer: async (tenantId, customerId) => {
      const { customerId: vorhanden } = attrappe.tenantStripe(tenantId);
      if (vorhanden) return vorhanden;
      const gespeichert = customerId ?? null;
      await attrappe.setTenantStripe(tenantId, { customerId: gespeichert });
      return gespeichert;
    },
  };
  return attrappe;
}
