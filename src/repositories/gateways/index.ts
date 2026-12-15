import { PaymentGatewayRegistry } from '../paymentGateway';
import { StoreIapGateway } from './iapGateway';
import { PayPalPaymentGateway } from './paypalGateway';
import { StripePaymentGateway } from './stripeGateway';
import { UsdtCryptoGateway } from './usdtGateway';

export function createDefaultPaymentRegistry(): PaymentGatewayRegistry {
  const registry = new PaymentGatewayRegistry();
  registry.register(new StripePaymentGateway());
  registry.register(new PayPalPaymentGateway());
  registry.register(new UsdtCryptoGateway());
  registry.register(new StoreIapGateway());
  return registry;
}
