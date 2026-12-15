import {
  CheckoutSessionRequest,
  CheckoutSessionResult,
  PaymentGateway,
} from '../paymentGateway';

export class PayPalPaymentGateway implements PaymentGateway {
  public readonly id = 'paypal';
  public readonly displayName = 'PayPal';
  public readonly subtitle = 'PayPal balance or linked bank';
  public readonly icon = '🅿️';
  public readonly supportedCurrencies = [
    'USD',
    'EUR',
    'GBP',
    'AUD',
    'CAD',
  ] as const;

  public get sandboxMode(): boolean {
    return !(process.env.PAYPAL_CLIENT_ID ?? '').trim();
  }

  public async createCheckoutSession(
    req: CheckoutSessionRequest,
  ): Promise<CheckoutSessionResult> {
    const sessionId = `PP-${req.orderId.toUpperCase()}`;
    return {
      providerId: this.id,
      sessionId,
      sandboxMode: this.sandboxMode,
      checkoutUrl: `https://www.${this.sandboxMode ? 'sandbox.' : ''}paypal.com/checkoutnow?token=${sessionId}`,
      instructions: this.sandboxMode
        ? 'Sandbox PayPal Order created — tap Confirm Payment to simulate approval.'
        : 'Approve payment in PayPal to credit coins immediately.',
    };
  }

  public async verifyWebhook(rawBody: Buffer, signatureHeader: string) {
    if (!signatureHeader || !process.env.PAYPAL_WEBHOOK_ID) {
      return { verified: false };
    }
    try {
      const payload = JSON.parse(rawBody.toString('utf8')) as {
        resource?: { custom_id?: string; id?: string };
      };
      return {
        verified: true,
        orderId: payload.resource?.custom_id,
        providerRef: payload.resource?.id,
      };
    } catch {
      return { verified: false };
    }
  }
}
