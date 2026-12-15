import {
  CheckoutSessionRequest,
  CheckoutSessionResult,
  PaymentGateway,
} from '../paymentGateway';

export class UsdtCryptoGateway implements PaymentGateway {
  public readonly id = 'usdt';
  public readonly displayName = 'USDT Crypto';
  public readonly subtitle = 'TRC-20 / BEP-20 • Zero border fees';
  public readonly icon = '₮';
  public readonly supportedCurrencies = ['USDT', 'USD'] as const;

  public get sandboxMode(): boolean {
    return !(process.env.USDT_TREASURY_ADDRESS ?? '').trim();
  }

  public async createCheckoutSession(
    req: CheckoutSessionRequest,
  ): Promise<CheckoutSessionResult> {
    const address =
      process.env.USDT_TREASURY_ADDRESS?.trim() ||
      'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
    const usdtAmount = (req.pack.priceUsdCents / 100).toFixed(2);
    return {
      providerId: this.id,
      sessionId: `USDT_${req.orderId}`,
      sandboxMode: this.sandboxMode,
      depositAddress: address,
      cryptoNetwork: 'TRC-20 (Tron)',
      cryptoAmount: `${usdtAmount} USDT`,
      instructions: this.sandboxMode
        ? `Send ${usdtAmount} USDT (TRC-20) to the address above with memo ${req.miloId}, or tap Confirm Payment in Sandbox mode.`
        : `Send exactly ${usdtAmount} USDT on TRC-20 and include Milo ID ${req.miloId}.`,
    };
  }

  public async verifyWebhook(rawBody: Buffer, signatureHeader: string) {
    if (!signatureHeader || !process.env.CRYPTO_WEBHOOK_SECRET) {
      return { verified: false };
    }
    try {
      const payload = JSON.parse(rawBody.toString('utf8')) as {
        orderId?: string;
        txHash?: string;
      };
      return {
        verified: Boolean(payload.orderId && payload.txHash),
        orderId: payload.orderId,
        providerRef: payload.txHash,
      };
    } catch {
      return { verified: false };
    }
  }
}
