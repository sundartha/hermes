export function stripeAboAttrappe(abosVonKunde) {
  return {
    listCustomerSubscriptions: async (kunde) => abosVonKunde(kunde),
    retrievePaymentMethodType: async () => null,
  };
}
