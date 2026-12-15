export interface CoinPack {
  id: string;
  coins: number;
  bonusCoins: number;
  priceUsdCents: number;
  label: string;
  tag?: string;
}

export interface CheckoutSessionRequest {
  orderId: string;
  userId: string;
  miloId: string;
  pack: CoinPack;
  currency: string;
}

export interface CheckoutSessionResult {
  providerId: string;
  sessionId: string;
  sandboxMode: boolean;
  checkoutUrl?: string;
  clientSecret?: string;
  depositAddress?: string;
  cryptoNetwork?: string;
  cryptoAmount?: string;
  instructions: string;
}

export interface PaymentProviderSummary {
  id: string;
  displayName: string;
  subtitle: string;
  icon: string;
  supportedCurrencies: readonly string[];
  sandboxMode: boolean;
}

/**
 * Open/Closed Strategy interface for international coin recharge providers
 * (Stripe, PayPal, USDT/Crypto, Google Play / Apple IAP).
 * New gateways register with PaymentGatewayRegistry without modifying checkout routes.
 */
export interface PaymentGateway {
  readonly id: string;
  readonly displayName: string;
  readonly subtitle: string;
  readonly icon: string;
  readonly supportedCurrencies: readonly string[];
  readonly sandboxMode: boolean;

  createCheckoutSession(
    req: CheckoutSessionRequest,
  ): Promise<CheckoutSessionResult>;

  verifyWebhook(rawBody: Buffer, signatureHeader: string): Promise<{
    verified: boolean;
    orderId?: string;
    providerRef?: string;
  }>;
}

export class PaymentGatewayRegistry {
  private readonly providers = new Map<string, PaymentGateway>();

  public register(gateway: PaymentGateway): void {
    this.providers.set(gateway.id, gateway);
  }

  public get(id: string): PaymentGateway | undefined {
    return this.providers.get(id);
  }

  public list(): PaymentProviderSummary[] {
    return [...this.providers.values()].map((g) => ({
      id: g.id,
      displayName: g.displayName,
      subtitle: g.subtitle,
      icon: g.icon,
      supportedCurrencies: g.supportedCurrencies,
      sandboxMode: g.sandboxMode,
    }));
  }
}
