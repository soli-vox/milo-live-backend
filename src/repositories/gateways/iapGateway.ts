import {
  CheckoutSessionRequest,
  CheckoutSessionResult,
  PaymentGateway,
} from '../paymentGateway';

export class StoreIapGateway implements PaymentGateway {
  public readonly id = 'store_iap';
  public readonly displayName = 'Google Play / App Store';
  public readonly subtitle = 'Native in-app billing (Global)';
  public readonly icon = '📱';
  public readonly supportedCurrencies = [
    'USD',
    'EUR',
    'GBP',
    'AED',
    'AUD',
    'CAD',
    'SGD',
  ] as const;

  public get sandboxMode(): boolean {
    return !(process.env.IAP_SHARED_SECRET ?? '').trim();
  }

  public async createCheckoutSession(
    req: CheckoutSessionRequest,
  ): Promise<CheckoutSessionResult> {
    return {
      providerId: this.id,
      sessionId: `IAP_${req.pack.id}_${req.orderId}`,
      sandboxMode: this.sandboxMode,
      instructions: this.sandboxMode
        ? 'Sandbox Store Billing sheet ready — tap Confirm Payment to verify receipt and credit coins.'
        : 'Complete purchase via Google Play or Apple App Store.',
    };
  }

  public async verifyWebhook(rawBody: Buffer, _signatureHeader: string) {
    if (!process.env.IAP_SHARED_SECRET) {
      return { verified: false };
    }
    try {
      const payload = JSON.parse(rawBody.toString('utf8')) as {
        orderId?: string;
        transactionId?: string;
      };
      return {
        verified: Boolean(payload.orderId && payload.transactionId),
        orderId: payload.orderId,
        providerRef: payload.transactionId,
      };
    } catch {
      return { verified: false };
    }
  }
}
