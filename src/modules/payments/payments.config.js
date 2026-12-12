export function getPaymentConfig(env = process.env) {
  const provider = (env.PAYMENT_PROVIDER || 'razorpay').trim().toLowerCase()
  const mode = (env.PAYMENT_MODE || 'test').trim().toLowerCase()
  const keyId = (env.RAZORPAY_KEY_ID || '').trim()
  const keySecret = (env.RAZORPAY_KEY_SECRET || '').trim()
  const webhookSecret = (env.RAZORPAY_WEBHOOK_SECRET || '').trim()

  if (provider !== 'razorpay') {
    const err = new Error('Unsupported payment provider configuration.')
    err.status = 500
    err.code = 'invalid_payment_provider'
    throw err
  }
  if (mode !== 'test') {
    const err = new Error('Only Razorpay test mode is permitted in this phase.')
    err.status = 500
    err.code = 'payment_mode_rejected'
    throw err
  }
  if (keyId && !keyId.startsWith('rzp_test_')) {
    const err = new Error('Live Razorpay credentials are rejected in test/development mode.')
    err.status = 500
    err.code = 'live_credentials_rejected'
    throw err
  }

  return {
    provider,
    mode,
    keyId,
    keySecret,
    webhookSecret,
    isConfigured: Boolean(keyId && keySecret),
    isWebhookConfigured: Boolean(webhookSecret),
  }
}
