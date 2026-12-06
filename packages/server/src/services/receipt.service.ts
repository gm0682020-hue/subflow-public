import fs from 'node:fs';
import path from 'node:path';
import { and, count, desc, eq, like, or, sql, type SQL } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { AppError, RenewalWarningRequiredError } from '../core/domain/errors.js';
import { normalizeCustomUsername } from '../core/domain/username.js';
import {
  detectImageExtension,
  removeReceiptImageSafe,
  saveReceiptImageBuffer,
} from '../core/security/upload.js';
import type { AppDatabase } from '../db/index.js';
import {
  auditLogs,
  orders,
  receiptAdminMessages,
  receipts,
  subscriptions,
  users,
} from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { PricingService } from './pricing.service.js';
import type { PromoService } from './promo.service.js';
import type { SettingsService } from './settings.service.js';
import type { WalletService } from './wallet.service.js';

export { detectImageExtension, saveReceiptImageBuffer };

const MAX_TOPUP_TOMAN = 500_000_000;

export class ReceiptService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly walletService: WalletService,
    private readonly pricingService: PricingService,
    private readonly receiptsDir: string,
    private readonly settingsService?: SettingsService,
    private readonly promoService?: PromoService,
  ) {}

  submitTopupReceipt(input: {
    userId: number;
    amountToman: number;
    referenceCode?: string;
    imageBuffer?: Buffer;
    telegramFileId?: string;
    cardId?: number | null;
    cardNumberSnapshot?: string | null;
    cardHolderSnapshot?: string | null;
  }) {
    if (
      !Number.isInteger(input.amountToman) ||
      input.amountToman <= 0 ||
      input.amountToman > MAX_TOPUP_TOMAN
    ) {
      throw new Error('Amount must be a positive integer within allowed bounds');
    }
    const imagePath = input.imageBuffer
      ? saveReceiptImageBuffer(input.imageBuffer, this.receiptsDir)
      : null;

    try {
      return runImmediateTx(this.sqlite, this.db, (txDb) => {
        const user = txDb.select().from(users).where(eq(users.id, input.userId)).get();
        if (!user || user.isBanned === 1) {
          throw new Error('User is banned or does not exist');
        }

        const now = Date.now();
        return txDb
          .insert(receipts)
          .values({
            userId: input.userId,
            purpose: 'wallet_topup',
            orderId: null,
            amountToman: input.amountToman,
            referenceCode: input.referenceCode?.trim() || null,
            imagePath,
            telegramFileId: input.telegramFileId ?? null,
            cardId: input.cardId ?? null,
            cardNumberSnapshot: input.cardNumberSnapshot ?? null,
            cardHolderSnapshot: input.cardHolderSnapshot ?? null,
            status: 'pending',
            createdAt: now,
          })
          .returning()
          .get();
      });
    } catch (err) {
      removeReceiptImageSafe(this.receiptsDir, imagePath);
      throw err;
    }
  }

  submitOrderReceipt(input: {
    userId: number;
    orderType: 'purchase' | 'renew';
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    desiredUsername?: string;
    promoCode?: string;
    expectedAmountToman?: number;
    targetSubscriptionId?: number;
    renewalWarningAcknowledged?: boolean;
    referenceCode?: string;
    imageBuffer?: Buffer;
    telegramFileId?: string;
    idempotencyKey: string;
    cardId?: number | null;
    cardNumberSnapshot?: string | null;
    cardHolderSnapshot?: string | null;
  }) {
    const normalizedUsername = input.desiredUsername?.trim()
      ? normalizeCustomUsername(input.desiredUsername)
      : null;
    const imagePath = input.imageBuffer
      ? saveReceiptImageBuffer(input.imageBuffer, this.receiptsDir)
      : null;

    try {
      return runImmediateTx(this.sqlite, this.db, (txDb) => {
        const existingOrder = txDb
          .select()
          .from(orders)
          .where(eq(orders.idempotencyKey, input.idempotencyKey))
          .get();
        if (existingOrder) {
          const existingReceipt = txDb
            .select()
            .from(receipts)
            .where(eq(receipts.orderId, existingOrder.id))
            .get();
          if (!existingReceipt) {
            throw new AppError('CONFLICT', 'سفارش تکراری بدون رسید مرتبط وجود دارد.', 409);
          }
          removeReceiptImageSafe(this.receiptsDir, imagePath);
          return { order: existingOrder, receipt: existingReceipt };
        }

        const user = txDb.select().from(users).where(eq(users.id, input.userId)).get();
        if (!user || user.isBanned === 1) {
          throw new Error('User is banned or does not exist');
        }

        const hasPromo = Boolean(input.promoCode?.trim()) && Boolean(this.promoService);
        const quote = this.pricingService.quoteOrder({
          variantId: input.variantId,
          productId: input.productId,
          days: input.days,
          gb: input.gb,
          expectedAmountToman: hasPromo ? undefined : input.expectedAmountToman,
        });

        const promoEval =
          hasPromo && this.promoService
            ? this.promoService.evaluateForOrder(
                {
                  code: input.promoCode!,
                  userId: input.userId,
                  productId: quote.productId,
                  originalAmountToman: quote.amountToman,
                  flow: input.orderType === 'renew' ? 'renewal' : 'new',
                },
                txDb,
              )
            : null;
        const finalAmountToman = promoEval ? promoEval.finalAmountToman : quote.amountToman;
        if (hasPromo && input.expectedAmountToman !== undefined && finalAmountToman !== input.expectedAmountToman) {
          throw new AppError('PRICE_CHANGED', 'Price changed after applying discount; please refresh.', 409);
        }

        let providerKey = quote.providerKey;
        if (input.orderType === 'renew') {
          if (!input.targetSubscriptionId) {
            throw new AppError('VALIDATION_ERROR', 'انتخاب اشتراک هدف برای تمدید الزامی است.', 400);
          }
          const sub = txDb
            .select()
            .from(subscriptions)
            .where(
              and(
                eq(subscriptions.id, input.targetSubscriptionId),
                eq(subscriptions.userId, input.userId),
              ),
            )
            .get();
          if (!sub || sub.isTrial === 1 || sub.supersededBySubscriptionId !== null) {
            throw new AppError('NOT_FOUND', 'اشتراک قابل تمدید یافت نشد.', 404);
          }
          if (sub.providerKey !== quote.providerKey) {
            throw new AppError(
              'PROVIDER_MISMATCH',
              'تعرفه انتخاب‌شده با سرویس‌دهنده این اشتراک همخوانی ندارد.',
              400,
            );
          }
          providerKey = sub.providerKey;
          if (!quote.preservesSubscriptionUrlOnRenew && !input.renewalWarningAcknowledged) {
            throw new RenewalWarningRequiredError();
          }
        }

        const now = Date.now();
        const order = txDb
          .insert(orders)
          .values({
            userId: input.userId,
            orderType: input.orderType,
            paymentMethod: 'card_to_card',
            providerKey,
            productId: quote.productId,
            variantId: quote.variantId,
            targetSubscriptionId: input.targetSubscriptionId ?? null,
            requestedDays: quote.days,
            requestedGb: quote.gb,
            desiredUsername: normalizedUsername,
            renewalWarningAcknowledged: input.renewalWarningAcknowledged ? 1 : 0,
            amountToman: finalAmountToman,
            promoCodeId: promoEval?.promoCodeId ?? null,
            discountToman: promoEval?.discountToman ?? 0,
            cardId: input.cardId ?? null,
            cardNumberSnapshot: input.cardNumberSnapshot ?? null,
            cardHolderSnapshot: input.cardHolderSnapshot ?? null,
            status: 'awaiting_receipt',
            idempotencyKey: input.idempotencyKey,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();

        if (promoEval && this.promoService) {
          this.promoService.redeemInTx(txDb, {
            promoCodeId: promoEval.promoCodeId,
            userId: input.userId,
            orderId: order.id,
            discountToman: promoEval.discountToman,
            status: 'reserved',
          });
        }

        const receipt = txDb
          .insert(receipts)
          .values({
            userId: input.userId,
            purpose: 'order_payment',
            orderId: order.id,
            amountToman: finalAmountToman,
            referenceCode: input.referenceCode?.trim() || null,
            imagePath,
            telegramFileId: input.telegramFileId ?? null,
            cardId: input.cardId ?? null,
            cardNumberSnapshot: input.cardNumberSnapshot ?? null,
            cardHolderSnapshot: input.cardHolderSnapshot ?? null,
            status: 'pending',
            createdAt: now,
          })
          .returning()
          .get();

        return { order, receipt };
      });
    } catch (err) {
      removeReceiptImageSafe(this.receiptsDir, imagePath);
      throw err;
    }
  }

  recordAdminMessages(
    receiptId: number,
    messages: Array<{ chatId: number; messageId: number; hasPhoto: boolean }>,
  ): void {
    if (messages.length === 0) return;
    runImmediateTx(this.sqlite, this.db, (txDb) => {
      for (const m of messages) {
        txDb
          .insert(receiptAdminMessages)
          .values({
            receiptId,
            chatId: m.chatId,
            messageId: m.messageId,
            hasPhoto: m.hasPhoto ? 1 : 0,
          })
          .run();
      }
    });
  }

  getById(receiptId: number) {
    return this.db.select().from(receipts).where(eq(receipts.id, receiptId)).get() ?? null;
  }

  hasAdminMessage(receiptId: number, chatId: number, messageId: number): boolean {
    const row = this.db
      .select({ id: receiptAdminMessages.id })
      .from(receiptAdminMessages)
      .where(
        and(
          eq(receiptAdminMessages.receiptId, receiptId),
          eq(receiptAdminMessages.chatId, chatId),
          eq(receiptAdminMessages.messageId, messageId),
        ),
      )
      .get();
    return Boolean(row);
  }

  getReceiptImagePath(receiptId: number): string | null {
    const row = this.getById(receiptId);
    if (!row?.imagePath) return null;
    const resolved = path.resolve(this.receiptsDir, path.basename(row.imagePath));
    return fs.existsSync(resolved) ? resolved : null;
  }

  listReceipts(
    status?: 'pending' | 'approved' | 'rejected',
    limit = 50,
    offset = 0,
    q?: string,
  ) {
    const conds: SQL[] = [];
    if (status) {
      conds.push(eq(receipts.status, status));
    }
    const cleanQ = q?.trim().replace(/^@+/, '');
    if (cleanQ) {
      const idNum = Number(cleanQ.replace(/^#/, ''));
      const searchConds: SQL[] = [
        like(users.username, `%${cleanQ}%`),
        like(users.firstName, `%${cleanQ}%`),
        like(receipts.referenceCode, `%${cleanQ}%`),
        like(receipts.cardNumberSnapshot, `%${cleanQ}%`),
      ];
      if (Number.isInteger(idNum) && idNum > 0) {
        searchConds.push(eq(receipts.id, idNum), eq(receipts.userId, idNum), eq(receipts.orderId, idNum));
      }
      const joined = or(...searchConds);
      if (joined) conds.push(joined);
    }

    const baseQuery = this.db
      .select({
        receipt: receipts,
        username: users.username,
        firstName: users.firstName,
        walletBalance: users.walletBalance,
        orderType: orders.orderType,
        orderProviderKey: orders.providerKey,
        orderDays: orders.requestedDays,
        orderGb: orders.requestedGb,
        orderDesiredUsername: orders.desiredUsername,
        orderStatus: orders.status,
      })
      .from(receipts)
      .leftJoin(users, eq(receipts.userId, users.id))
      .leftJoin(orders, eq(receipts.orderId, orders.id));

    const filtered = conds.length > 0 ? baseQuery.where(and(...conds)) : baseQuery;
    return filtered
      .orderBy(desc(receipts.createdAt), desc(receipts.id))
      .limit(limit)
      .offset(offset)
      .all();
  }

  countByStatus(): { pending: number; approved: number; rejected: number; all: number } {
    const rows = this.db
      .select({
        status: receipts.status,
        total: sql<number>`count(*)`,
      })
      .from(receipts)
      .groupBy(receipts.status)
      .all();
    const out = { pending: 0, approved: 0, rejected: 0, all: 0 };
    for (const r of rows) {
      if (r.status === 'pending' || r.status === 'approved' || r.status === 'rejected') {
        out[r.status] = r.total;
      }
      out.all += r.total;
    }
    return out;
  }

  countPending(): number {
    const row = this.db
      .select({ total: count() })
      .from(receipts)
      .where(eq(receipts.status, 'pending'))
      .get();
    return row?.total ?? 0;
  }

  getLatestOpenTicket(userId: number): {
    id: number;
    purpose: 'wallet_topup' | 'order_payment';
    amountToman: number;
    status: string;
    cardNumberSnapshot: string | null;
    cardHolderSnapshot: string | null;
    createdAt: number;
  } | null {
    const row = this.db
      .select({
        id: receipts.id,
        purpose: receipts.purpose,
        amountToman: receipts.amountToman,
        status: receipts.status,
        cardNumberSnapshot: receipts.cardNumberSnapshot,
        cardHolderSnapshot: receipts.cardHolderSnapshot,
        createdAt: receipts.createdAt,
      })
      .from(receipts)
      .where(and(eq(receipts.userId, userId), eq(receipts.status, 'pending')))
      .orderBy(desc(receipts.createdAt), desc(receipts.id))
      .limit(1)
      .get();
    return row ?? null;
  }

  listByUser(userId: number, limit = 50) {
    return this.db
      .select()
      .from(receipts)
      .where(eq(receipts.userId, userId))
      .orderBy(desc(receipts.createdAt), desc(receipts.id))
      .limit(limit)
      .all();
  }

  listFailedArchives() {
    return this.db
      .select()
      .from(receipts)
      .where(eq(receipts.archiveStatus, 'failed'))
      .orderBy(desc(receipts.createdAt))
      .all();
  }

  countFailedArchives(): number {
    const row = this.db
      .select({ total: count() })
      .from(receipts)
      .where(eq(receipts.archiveStatus, 'failed'))
      .get();
    return row?.total ?? 0;
  }

  reviewReceipt(input: {
    receiptId: number;
    decision: 'approved' | 'rejected';
    adminUserId: number;
    via: 'web' | 'telegram';
    approvedAmountToman?: number;
    rejectionReason?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    if (
      input.approvedAmountToman !== undefined &&
      (!Number.isInteger(input.approvedAmountToman) || input.approvedAmountToman <= 0)
    ) {
      throw new Error('Approved amount must be a positive integer');
    }

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const preCheck = txDb
        .select()
        .from(receipts)
        .where(eq(receipts.id, input.receiptId))
        .get();

      if (!preCheck || preCheck.status !== 'pending') {
        return {
          outcome: 'already_processed' as const,
          receipt: preCheck ?? null,
          order: null,
          adminMessages: [],
        };
      }

      if (input.decision === 'approved' && preCheck.purpose === 'order_payment' && preCheck.orderId !== null) {
        const linkedOrder = txDb
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, preCheck.orderId))
          .get();
        if (!linkedOrder || linkedOrder.status !== 'awaiting_receipt') {
          throw new AppError(
            'ORDER_ALREADY_CLOSED',
            'سفارش مرتبط با این رسید قبلاً بسته یا پردازش شده است و قابل تایید نیست.',
            409,
          );
        }
      }

      const finalApprovedAmount =
        input.decision === 'approved'
          ? (input.approvedAmountToman ?? preCheck.amountToman)
          : null;

      const updated = txDb
        .update(receipts)
        .set({
          status: input.decision,
          approvedAmountToman: finalApprovedAmount,
          reviewedByAdminId: input.adminUserId,
          reviewedVia: input.via,
          rejectionReason:
            input.decision === 'rejected' ? input.rejectionReason?.trim() || null : null,
          reviewedAt: now,
        })
        .where(and(eq(receipts.id, input.receiptId), eq(receipts.status, 'pending')))
        .returning()
        .get();

      if (!updated) {
        const existing = txDb
          .select()
          .from(receipts)
          .where(eq(receipts.id, input.receiptId))
          .get();
        return {
          outcome: 'already_processed' as const,
          receipt: existing ?? null,
          order: null,
          adminMessages: [],
        };
      }

      let updatedOrder: typeof orders.$inferSelect | null = null;
      let underpaid = false;
      let referralReward: { referrerUserId: number; amountToman: number } | null = null;

      if (input.decision === 'approved' && finalApprovedAmount !== null) {
        this.walletService.applyTxMutation(txDb, {
          userId: updated.userId,
          type: 'receipt_topup',
          amountToman: finalApprovedAmount,
          idempotencyKey: `receipt_credit:${updated.id}`,
          referenceType: 'receipt',
          referenceId: updated.id,
          note:
            finalApprovedAmount !== updated.amountToman
              ? `تایید رسید #${updated.id} (مبلغ تعدیل‌شده از ${updated.amountToman} به ${finalApprovedAmount})`
              : `تایید رسید #${updated.id}`,
          createdByAdminId: input.adminUserId,
        });

        const cfg = this.settingsService?.getAll();
        const minReceiptToman = cfg?.referral_min_receipt_toman ?? 0;
        if (cfg?.referral_enabled && finalApprovedAmount >= minReceiptToman) {
          const payer = txDb
            .select({
              referredByUserId: users.referredByUserId,
            })
            .from(users)
            .where(eq(users.id, updated.userId))
            .get();
          const referrer =
            payer?.referredByUserId && payer.referredByUserId !== updated.userId
              ? txDb
                  .select({
                    id: users.id,
                    isBanned: users.isBanned,
                    customCommissionPercent: users.customCommissionPercent,
                  })
                  .from(users)
                  .where(eq(users.id, payer.referredByUserId))
                  .get()
              : undefined;
          const effectivePercent =
            referrer?.customCommissionPercent !== null &&
            referrer?.customCommissionPercent !== undefined
              ? referrer.customCommissionPercent
              : cfg.referral_commission_percent;
          const firstOnlyOk =
            cfg.referral_commission_mode !== 'first_receipt_only' ||
            txDb
              .select({ id: receipts.id })
              .from(receipts)
              .where(
                and(
                  eq(receipts.userId, updated.userId),
                  eq(receipts.status, 'approved'),
                  sql`${receipts.id} != ${updated.id}`,
                ),
              )
              .get() === undefined;

          if (
            referrer &&
            referrer.isBanned === 0 &&
            referrer.id !== updated.userId &&
            effectivePercent > 0 &&
            firstOnlyOk
          ) {
            const commission = Math.floor((finalApprovedAmount * effectivePercent) / 100);
            if (commission > 0) {
              const refTx = this.walletService.applyTxMutation(txDb, {
                userId: referrer.id,
                type: 'referral_commission',
                amountToman: commission,
                idempotencyKey: `ref_comm:receipt:${updated.id}`,
                referenceType: 'receipt',
                referenceId: updated.id,
                note: `پاداش دعوت دوستان (${effectivePercent}٪ از رسید #${updated.id})`,
              });
              if (refTx.applied) {
                referralReward = {
                  referrerUserId: referrer.id,
                  amountToman: commission,
                };
              }
            }
          }
        }

        if (updated.purpose === 'order_payment' && updated.orderId !== null) {
          const orderRow = txDb
            .select()
            .from(orders)
            .where(and(eq(orders.id, updated.orderId), eq(orders.status, 'awaiting_receipt')))
            .get();

          if (orderRow) {
            if (finalApprovedAmount >= orderRow.amountToman) {
              this.walletService.applyTxMutation(txDb, {
                userId: updated.userId,
                type: 'order_debit',
                amountToman: -orderRow.amountToman,
                idempotencyKey: `order_debit:${orderRow.id}`,
                referenceType: 'order',
                referenceId: orderRow.id,
                note: `پرداخت سفارش #${orderRow.id}`,
                createdByAdminId: input.adminUserId,
              });

              updatedOrder =
                txDb
                  .update(orders)
                  .set({
                    status: 'paid_provisioning',
                    updatedAt: now,
                  })
                  .where(
                    and(eq(orders.id, orderRow.id), eq(orders.status, 'awaiting_receipt')),
                  )
                  .returning()
                  .get() ?? null;
              this.promoService?.markRedeemedInTx(txDb, orderRow.id);
            } else {
              underpaid = true;
              updatedOrder =
                txDb
                  .update(orders)
                  .set({
                    status: 'rejected',
                    lastError: `underpaid_credited_to_wallet (${finalApprovedAmount} < ${orderRow.amountToman})`,
                    updatedAt: now,
                  })
                  .where(
                    and(eq(orders.id, orderRow.id), eq(orders.status, 'awaiting_receipt')),
                  )
                  .returning()
                  .get() ?? null;
              this.promoService?.releaseReservationInTx(
                txDb,
                orderRow.id,
                'underpaid_credited_to_wallet',
              );
            }
          }
        }
      } else if (updated.orderId !== null) {
        updatedOrder =
          txDb
            .update(orders)
            .set({
              status: 'rejected',
              updatedAt: now,
            })
            .where(
              and(eq(orders.id, updated.orderId), eq(orders.status, 'awaiting_receipt')),
            )
            .returning()
            .get() ?? null;
        this.promoService?.releaseReservationInTx(
          txDb,
          updated.orderId,
          input.rejectionReason || 'receipt_rejected',
        );
      }

      txDb
        .insert(auditLogs)
        .values({
          adminUserId: input.adminUserId,
          action: underpaid ? 'receipt.approved_underpaid' : `receipt.${input.decision}`,
          targetType: 'receipt',
          targetId: String(updated.id),
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          beforeJson: JSON.stringify({ status: 'pending', amountToman: updated.amountToman }),
          afterJson: JSON.stringify({
            status: input.decision,
            approvedAmountToman: finalApprovedAmount,
            underpaid,
          }),
          payloadJson: JSON.stringify({
            via: input.via,
            orderId: updated.orderId,
            declaredAmountToman: updated.amountToman,
            approvedAmountToman: finalApprovedAmount,
            underpaid,
            rejectionReason: updated.rejectionReason,
          }),
          createdAt: now,
        })
        .run();

      const adminMsgs = txDb
        .select()
        .from(receiptAdminMessages)
        .where(eq(receiptAdminMessages.receiptId, updated.id))
        .all();

      return {
        outcome: input.decision,
        underpaid,
        receipt: updated,
        order: updatedOrder,
        adminMessages: adminMsgs,
        referralReward,
      };
    });
  }
}
