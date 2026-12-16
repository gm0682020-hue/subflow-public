export type ProviderKey = string;

export type PricingMode = 'fixed_variants' | 'custom_builder' | 'both';

export type OrderType = 'purchase' | 'renew' | 'trial';
export type PaymentMethod = 'wallet' | 'card_to_card' | 'free';

export type OrderStatus =
  | 'awaiting_receipt'
  | 'paid_provisioning'
  | 'provisioning_in_progress'
  | 'completed'
  | 'paid_provisioning_failed'
  | 'rejected'
  | 'refunded';

export type ReceiptPurpose = 'wallet_topup' | 'order_payment';
export type ReceiptStatus = 'pending' | 'approved' | 'rejected';
export type ReceiptEnforcementStatus = 'none' | 'auto_revoked' | 'manual_pending' | 'manual_resolved';

export type WalletTxType =
  | 'receipt_topup'
  | 'order_debit'
  | 'order_refund'
  | 'admin_credit'
  | 'admin_debit'
  | 'referral_commission'
  | 'fraud_clawback';

export type SubscriptionStatus = 'active' | 'expired' | 'limited' | 'disabled' | 'on_hold';
