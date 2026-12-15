import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CheckoutSessionRequest,
  CheckoutSessionResult,
  PaymentGateway,
} from '../paymentGateway';

export class StripePaymentGateway implements PaymentGateway {
  public readonly id = 'stripe';
  public readonly displayName = 'Cards / Apple & Google Pay';
  public readonly subtitle = 'Visa, Mastercard, Amex via Stripe';
  public readonly icon = '💳';
  public readonly supportedCurrencies = [
    'USD',
    'EUR',
    'GBP',
    'AUD',
    'CAD',
    'AED',
    'SGD',
  ] as const;

  public get sandboxMode(): boolean {
    return !(process.env.STRIPE_SECRET_KEY ?? '').startsWith('sk_live_');
  }

  public async createCheckoutSession(
    req: CheckoutSessionRequest,
  ): Promise<CheckoutSessionResult> {
    const sessionId = `cs_${this.sandboxMode ? 'test' : 'live'}_${req.orderId}`;
    return {
      providerId: this.id,
      sessionId,
      sandboxMode: this.sandboxMode,
      checkoutUrl: `https://checkout.stripe.com/pay/${sessionId}`,
      instructions: this.sandboxMode
        ? 'Sandbox Stripe Checkout ready — tap Confirm Payment to credit coins instantly.'
        : 'Complete card or wallet payment on Stripe Checkout.',
    };
  }

  public async verifyWebhook(rawBody: Buffer, signatureHeader: string) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET ?? '';
    if (!secret) {
      return { verified: false };
    }
    const expected = createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(signatureHeader);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { verified: false };
    }
    try {
      const event = JSON.parse(rawBody.toString('utf8')) as {
        data?: { object?: { metadata?: { orderId?: string }; id?: string } };
      };
      return {
        verified: true,
        orderId: event.data?.object?.metadata?.orderId,
        providerRef: event.data?.object?.id,
      };
    } catch {
      return { verified: false };
    }
  }
}
