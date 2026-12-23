export function mitAboGelesen(speicher) {
  const attrappe = {
    ...speicher,
    aboGelesen: async (tenantId) => ({
      abo: attrappe.tenantSubscription?.(tenantId) ?? {},
      stripe: attrappe.tenantStripe?.(tenantId) ?? {},
    }),
  };
  return attrappe;
}

export function mitStripeKundeFallsLeer(speicher) {
  const attrappe = {
    ...mitAboGelesen(speicher),
    stripeKundeSetzenFallsLeer: async (tenantId, customerId) => {
      const { customerId: vorhanden } = attrappe.tenantStripe(tenantId);
      if (vorhanden) return vorhanden;
      await attrappe.setTenantStripe(tenantId, { customerId });
      return customerId;
    },
  };
  return attrappe;
}
