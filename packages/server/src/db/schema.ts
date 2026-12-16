import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  integer,
  real,
  text,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey(), // Telegram User ID directly
    username: text('username'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    walletBalance: integer('wallet_balance').notNull().default(0),
    isBanned: integer('is_banned').notNull().default(0),
    banReason: text('ban_reason'),
    instantDeliveryBlocked: integer('instant_delivery_blocked').notNull().default(0),
    instantTrustNote: text('instant_trust_note'),
    botState: text('bot_state'),
    referredByUserId: integer('referred_by_user_id'),
    referralCode: text('referral_code'),
    botBlockedAt: integer('bot_blocked_at'),
    customCommissionPercent: real('custom_commission_percent'),
    adminNotes: text('admin_notes'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_users_username').on(table.username),
    index('idx_users_bot_blocked').on(table.botBlockedAt),
    uniqueIndex('idx_users_referral_code').on(table.referralCode),
    check('chk_users_wallet_non_negative', sql`${table.walletBalance} >= 0`),
  ],
);

export const adminUsers = sqliteTable('admin_users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  telegramUserId: integer('telegram_user_id').unique(),
  isActive: integer('is_active').notNull().default(1),
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: integer('totp_enabled').notNull().default(0),
  lastUsedTotpStep: integer('last_used_totp_step'),
  recoveryCodesJson: text('recovery_codes_json'),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  lockedUntil: integer('locked_until'),
  createdAt: integer('created_at').notNull(),
});

export const adminSessions = sqliteTable(
  'admin_sessions',
  {
    id: text('id').primaryKey(), // SHA-256 hex hash of opaque 256-bit cookie token
    adminUserId: integer('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    lastActivityAt: integer('last_activity_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_admin_sessions_admin_user').on(table.adminUserId)],
);

export const adminLoginAttempts = sqliteTable(
  'admin_login_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ipAddress: text('ip_address').notNull(),
    username: text('username').notNull(),
    attemptedAt: integer('attempted_at').notNull(),
    succeeded: integer('succeeded').notNull(),
  },
  (table) => [
    index('idx_admin_login_attempts_ip_time').on(table.ipAddress, table.attemptedAt),
    index('idx_admin_login_attempts_user_time').on(table.username, table.attemptedAt),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
  updatedBy: integer('updated_by'),
});

export const products = sqliteTable(
  'products',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    providerKey: text('provider_key').notNull().default('solidlayer'),
    pricingMode: text('pricing_mode', {
      enum: ['fixed_variants', 'custom_builder', 'both'],
    })
      .notNull()
      .default('fixed_variants'),
    minDays: integer('min_days').notNull().default(1),
    maxDays: integer('max_days').notNull().default(100),
    daysStep: integer('days_step').notNull().default(1),
    minGb: integer('min_gb').notNull().default(1),
    maxGb: integer('max_gb').notNull().default(1000),
    gbStep: integer('gb_step').notNull().default(1),
    customBasePriceToman: integer('custom_base_price_toman').notNull().default(0),
    customPricePerDayToman: integer('custom_price_per_day_toman').notNull().default(0),
    customPricePerGbToman: integer('custom_price_per_gb_toman').notNull().default(0),
    usePanelPricing: integer('use_panel_pricing').notNull().default(0),
    costMode: text('cost_mode', { enum: ['inherit_panel', 'per_gb', 'fixed'] })
      .notNull()
      .default('inherit_panel'),
    costPricePerGbToman: integer('cost_price_per_gb_toman').notNull().default(0),
    costPriceToman: integer('cost_price_toman').notNull().default(0),
    providerConfigJson: text('provider_config_json').notNull().default('{}'),
    prePurchaseMessageFa: text('pre_purchase_message_fa'),
    deliveryMessageFa: text('delivery_message_fa'),
    allowInstantDelivery: integer('allow_instant_delivery').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: integer('is_active').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    check('chk_products_min_days', sql`${table.minDays} >= 1`),
    check('chk_products_max_days', sql`${table.maxDays} >= ${table.minDays}`),
    check('chk_products_days_step', sql`${table.daysStep} >= 1`),
    check('chk_products_min_gb', sql`${table.minGb} >= 1`),
    check('chk_products_max_gb', sql`${table.maxGb} >= ${table.minGb}`),
    check('chk_products_gb_step', sql`${table.gbStep} >= 1`),
  ],
);

export const productVariants = sqliteTable(
  'product_variants',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    trafficGb: integer('traffic_gb').notNull(),
    durationDays: integer('duration_days').notNull(),
    priceToman: integer('price_toman').notNull(),
    costPriceToman: integer('cost_price_toman').notNull().default(0),
    inheritPrice: integer('inherit_price').notNull().default(0),
    inheritCost: integer('inherit_cost').notNull().default(1),
    solidlayerParamsJson: text('solidlayer_params_json').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: integer('is_active').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_variants_product').on(table.productId),
    check('chk_variants_price_non_negative', sql`${table.priceToman} >= 0`),
  ],
);

export const walletTransactions = sqliteTable(
  'wallet_transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    type: text('type', {
      enum: [
        'receipt_topup',
        'order_debit',
        'order_refund',
        'admin_credit',
        'admin_debit',
        'referral_commission',
        'fraud_clawback',
      ],
    }).notNull(),
    amountToman: integer('amount_toman').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    referenceType: text('reference_type'),
    referenceId: integer('reference_id'),
    note: text('note'),
    createdByAdminId: integer('created_by_admin_id'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_wallet_tx_user').on(table.userId),
    index('idx_wallet_tx_created').on(table.createdAt, table.id),
  ],
);

export const orders = sqliteTable(
  'orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    orderType: text('order_type', { enum: ['purchase', 'renew', 'trial'] }).notNull(),
    paymentMethod: text('payment_method', {
      enum: ['wallet', 'card_to_card', 'free'],
    }).notNull(),
    providerKey: text('provider_key').notNull().default('solidlayer'),
    productId: integer('product_id').references(() => products.id),
    variantId: integer('variant_id').references(() => productVariants.id),
    targetSubscriptionId: integer('target_subscription_id'),
    requestedDays: integer('requested_days'),
    requestedGb: integer('requested_gb'),
    desiredUsername: text('desired_username'),
    renewalWarningAcknowledged: integer('renewal_warning_acknowledged').notNull().default(0),
    amountToman: integer('amount_toman').notNull(),
    costTomanSnapshot: integer('cost_toman_snapshot'),
    promoCodeId: integer('promo_code_id'),
    discountToman: integer('discount_toman').notNull().default(0),
    cardId: integer('card_id'),
    cardNumberSnapshot: text('card_number_snapshot'),
    cardHolderSnapshot: text('card_holder_snapshot'),
    status: text('status', {
      enum: [
        'awaiting_receipt',
        'paid_provisioning',
        'provisioning_in_progress',
        'completed',
        'paid_provisioning_failed',
        'rejected',
        'refunded',
      ],
    }).notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    isProvisional: integer('is_provisional').notNull().default(0),
    provisionAttempts: integer('provision_attempts').notNull().default(0),
    lastError: text('last_error'),
    renewalAppliedAt: integer('renewal_applied_at'),
    renewalCheckpointJson: text('renewal_checkpoint_json'),
    deliveryClaimedAt: integer('delivery_claimed_at'),
    deliveredToUserAt: integer('delivered_to_user_at'),
    nextRetryAt: integer('next_retry_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (table) => [
    index('idx_orders_user').on(table.userId),
    index('idx_orders_status').on(table.status),
    index('idx_orders_type_status').on(table.orderType, table.status),
    index('idx_orders_created').on(table.createdAt, table.id),
    index('idx_orders_assurance').on(table.status, table.deliveredToUserAt, table.nextRetryAt),
    check('chk_orders_amount_non_negative', sql`${table.amountToman} >= 0`),
  ],
);

export const receipts = sqliteTable(
  'receipts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    purpose: text('purpose', { enum: ['wallet_topup', 'order_payment'] }).notNull(),
    orderId: integer('order_id').references(() => orders.id),
    amountToman: integer('amount_toman').notNull(),
    referenceCode: text('reference_code'),
    imagePath: text('image_path'),
    imageSha256: text('image_sha256'),
    telegramFileId: text('telegram_file_id'),
    cardId: integer('card_id'),
    cardNumberSnapshot: text('card_number_snapshot'),
    cardHolderSnapshot: text('card_holder_snapshot'),
    approvedAmountToman: integer('approved_amount_toman'),
    status: text('status', { enum: ['pending', 'approved', 'rejected'] })
      .notNull()
      .default('pending'),
    instantProvisioned: integer('instant_provisioned').notNull().default(0),
    provisionalWalletCreditToman: integer('provisional_wallet_credit_toman').notNull().default(0),
    enforcementStatus: text('enforcement_status', {
      enum: ['none', 'auto_revoked', 'manual_pending', 'manual_resolved'],
    })
      .notNull()
      .default('none'),
    enforcementSummaryJson: text('enforcement_summary_json'),
    reviewedByAdminId: integer('reviewed_by_admin_id').references(() => adminUsers.id),
    reviewedVia: text('reviewed_via', { enum: ['web', 'telegram'] }),
    rejectionReason: text('rejection_reason'),
    reviewedAt: integer('reviewed_at'),
    archiveStatus: text('archive_status', {
      enum: ['not_queued', 'disabled', 'pending', 'archived', 'failed'],
    })
      .notNull()
      .default('not_queued'),
    archiveChannelId: text('archive_channel_id'),
    archiveMessageId: integer('archive_message_id'),
    archiveAttempts: integer('archive_attempts').notNull().default(0),
    archiveError: text('archive_error'),
    archivedAt: integer('archived_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_receipts_user').on(table.userId),
    index('idx_receipts_status').on(table.status),
    index('idx_receipts_archive_status').on(table.archiveStatus),
    index('idx_receipts_image_sha256').on(table.imageSha256),
    check('chk_receipts_amount_positive', sql`${table.amountToman} > 0`),
  ],
);

export const receiptAdminMessages = sqliteTable(
  'receipt_admin_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    receiptId: integer('receipt_id')
      .notNull()
      .references(() => receipts.id, { onDelete: 'cascade' }),
    chatId: integer('chat_id').notNull(),
    messageId: integer('message_id').notNull(),
    hasPhoto: integer('has_photo').notNull().default(0),
  },
  (table) => [index('idx_receipt_admin_msgs_receipt').on(table.receiptId)],
);

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    orderId: integer('order_id').references(() => orders.id),
    productId: integer('product_id').references(() => products.id),
    variantId: integer('variant_id').references(() => productVariants.id),
    providerKey: text('provider_key').notNull().default('solidlayer'),
    isTrial: integer('is_trial').notNull().default(0),
    upstreamId: text('upstream_id').notNull(),
    subscriptionUrl: text('subscription_url').notNull(),
    label: text('label').notNull(),
    supersededBySubscriptionId: integer('superseded_by_subscription_id'),
    cachedStatus: text('cached_status'),
    cachedUsedBytes: integer('cached_used_bytes'),
    cachedTotalBytes: integer('cached_total_bytes'),
    cachedExpiresAt: integer('cached_expires_at'),
    lastSyncedAt: integer('last_synced_at'),
    expiry3dNotifiedAt: integer('expiry_3d_notified_at'),
    expiry24hNotifiedAt: integer('expiry_24h_notified_at'),
    lowTrafficNotifiedAt: integer('low_traffic_notified_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_subscriptions_user').on(table.userId),
    index('idx_subscriptions_status_expires').on(table.cachedStatus, table.cachedExpiresAt),
    uniqueIndex('idx_subscriptions_provider_upstream').on(table.providerKey, table.upstreamId),
    uniqueIndex('idx_subscriptions_order_unique')
      .on(table.orderId)
      .where(sql`${table.orderId} IS NOT NULL`),
  ],
);

export const freeTrials = sqliteTable(
  'free_trials',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    orderId: integer('order_id').references(() => orders.id),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id),
    providerKey: text('provider_key').notNull().default('solidlayer'),
    volumeGb: integer('volume_gb').notNull(),
    durationHours: integer('duration_hours').notNull(),
    claimedAt: integer('claimed_at').notNull(),
    resetAt: integer('reset_at'),
    resetByAdminId: integer('reset_by_admin_id'),
  },
  (table) => [
    index('idx_free_trials_active_user_provider')
      .on(table.userId, table.providerKey)
      .where(sql`${table.resetAt} IS NULL`),
  ],
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    adminUserId: integer('admin_user_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    payloadJson: text('payload_json').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_audit_logs_created').on(table.createdAt)],
);

export const processedTelegramUpdates = sqliteTable('processed_telegram_updates', {
  updateId: integer('update_id').primaryKey(),
  processedAt: integer('processed_at').notNull(),
});

export const bankCards = sqliteTable('bank_cards', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  label: text('label').notNull().default(''),
  cardNumber: text('card_number').notNull(),
  cardHolder: text('card_holder').notNull(),
  dailyCapToman: integer('daily_cap_toman').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  sortOrder: integer('sort_order').notNull().default(0),
  lastAssignedAt: integer('last_assigned_at').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const healthSnapshots = sqliteTable(
  'health_snapshots',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    dayKey: text('day_key').notNull(),
    overallOk: integer('overall_ok').notNull(),
    subsystemsJson: text('subsystems_json').notNull(),
    checkedAt: integer('checked_at').notNull(),
  },
  (table) => [index('idx_health_snapshots_day').on(table.dayKey, table.checkedAt)],
);

export const systemIncidents = sqliteTable(
  'system_incidents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subsystem: text('subsystem').notNull(),
    severity: text('severity').notNull(),
    message: text('message').notNull(),
    resolvedAt: integer('resolved_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_system_incidents_created').on(table.createdAt)],
);

export const telegramAdmins = sqliteTable(
  'telegram_admins',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    telegramUserId: integer('telegram_user_id').unique(),
    username: text('username').unique(),
    displayName: text('display_name'),
    role: text('role', { enum: ['super_admin', 'admin'] })
      .notNull()
      .default('admin'),
    isActive: integer('is_active').notNull().default(1),
    addedBy: text('added_by').notNull().default('system'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('idx_telegram_admins_username').on(table.username),
    index('idx_telegram_admins_active').on(table.isActive),
  ],
);

export const systemLogs = sqliteTable(
  'system_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    level: text('level', { enum: ['info', 'warn', 'error'] }).notNull(),
    module: text('module').notNull(),
    message: text('message').notNull(),
    reqId: text('req_id'),
    userId: integer('user_id'),
    orderId: integer('order_id'),
    providerKey: text('provider_key'),
    metaJson: text('meta_json').notNull().default('{}'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_system_logs_created').on(table.createdAt),
    index('idx_system_logs_level_module').on(table.level, table.module),
    index('idx_system_logs_user').on(table.userId),
  ],
);

export const promoCodes = sqliteTable(
  'promo_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull(),
    discountType: text('discount_type', { enum: ['percent', 'fixed_toman'] }).notNull(),
    discountValue: integer('discount_value').notNull(),
    maxDiscountToman: integer('max_discount_toman').notNull().default(0),
    minOrderToman: integer('min_order_toman').notNull().default(0),
    maxTotalUses: integer('max_total_uses').notNull().default(0),
    usedCount: integer('used_count').notNull().default(0),
    maxUsesPerUser: integer('max_uses_per_user').notNull().default(1),
    appliesToProductId: integer('applies_to_product_id'),
    startsAt: integer('starts_at'),
    expiresAt: integer('expires_at'),
    appliesToFlow: text('applies_to_flow', { enum: ['all', 'new', 'renewal'] })
      .notNull()
      .default('all'),
    firstOrderOnly: integer('first_order_only').notNull().default(0),
    restrictedUserId: integer('restricted_user_id').references(() => users.id),
    restrictedUserIdsJson: text('restricted_user_ids_json'),
    requiredReferrerUserId: integer('required_referrer_user_id').references(() => users.id),
    note: text('note'),
    isActive: integer('is_active').notNull().default(1),
    createdByAdminId: integer('created_by_admin_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('idx_promo_codes_code').on(table.code)],
);

export const promoRedemptions = sqliteTable(
  'promo_redemptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    promoCodeId: integer('promo_code_id')
      .notNull()
      .references(() => promoCodes.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    orderId: integer('order_id').references(() => orders.id),
    discountToman: integer('discount_toman').notNull(),
    status: text('status', { enum: ['reserved', 'redeemed', 'released'] })
      .notNull()
      .default('redeemed'),
    releasedAt: integer('released_at'),
    releaseReason: text('release_reason'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_promo_redemptions_order').on(table.orderId),
    index('idx_promo_redemptions_promo_user').on(table.promoCodeId, table.userId),
    index('idx_promo_redemptions_promo_user_status').on(
      table.promoCodeId,
      table.userId,
      table.status,
    ),
  ],
);

export const campaigns = sqliteTable(
  'campaigns',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    messageText: text('message_text').notNull(),
    audience: text('audience').notNull().default('all'),
    ctaLabel: text('cta_label'),
    ctaType: text('cta_type', { enum: ['none', 'shop', 'url'] })
      .notNull()
      .default('none'),
    ctaUrl: text('cta_url'),
    status: text('status', {
      enum: ['draft', 'sending', 'paused', 'completed', 'cancelled', 'failed'],
    })
      .notNull()
      .default('sending'),
    totalTargets: integer('total_targets').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    lastSentUserId: integer('last_sent_user_id').notNull().default(0),
    pausedAt: integer('paused_at'),
    cancelledAt: integer('cancelled_at'),
    errorSummary: text('error_summary'),
    createdByAdminId: integer('created_by_admin_id'),
    createdAt: integer('created_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (table) => [index('idx_campaigns_created').on(table.createdAt)],
);

export const providerInstances = sqliteTable(
  'provider_instances',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceKey: text('instance_key').notNull(),
    adapterType: text('adapter_type', {
      enum: ['solidlayer', 'pasargad', 'sanaei', 'custom_http'],
    }).notNull(),
    displayName: text('display_name').notNull(),
    baseUrl: text('base_url').notNull(),
    credentialsEnc: text('credentials_enc').notNull(),
    configJson: text('config_json').notNull().default('{}'),
    isEnabled: integer('is_enabled').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_provider_instances_key').on(table.instanceKey),
    index('idx_provider_instances_enabled').on(table.isEnabled, table.sortOrder),
  ],
);

export const userMessages = sqliteTable(
  'user_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    kind: text('kind').notNull().default('bot_reply'),
    method: text('method').notNull().default('sendMessage'),
    text: text('text').notNull(),
    deliveryStatus: text('delivery_status', { enum: ['sent', 'failed'] })
      .notNull()
      .default('sent'),
    telegramMessageId: integer('telegram_message_id'),
    errorMessage: text('error_message'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_user_messages_user_created').on(table.userId, table.createdAt, table.id),
  ],
);
