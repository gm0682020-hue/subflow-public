import { eq } from 'drizzle-orm';
import { InputFile, type Bot } from 'grammy';
import { logger, scrubSecretString } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { adminUsers, auditLogs, orders, receipts, users } from '../db/schema.js';
import type { NotifierService } from './notifier.service.js';
import { formatToman } from './notifier.service.js';
import type { ReceiptService } from './receipt.service.js';
import type { SettingsService } from './settings.service.js';

export type ArchiveOutcome =
  | { outcome: 'disabled' }
  | { outcome: 'already_archived'; messageId: number | null }
  | { outcome: 'archived'; channelId: string; messageId: number }
  | { outcome: 'failed'; error: string };

function formatJalali(ms: number): string {
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(ms));
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class ReceiptArchiveService {
  constructor(
    private readonly db: AppDatabase,
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
    private readonly receiptService: ReceiptService,
    private readonly notifierService: NotifierService,
  ) {}

  async archiveReceipt(receiptId: number): Promise<ArchiveOutcome> {
    const receipt = this.receiptService.getById(receiptId);
    if (!receipt) {
      return { outcome: 'failed', error: 'رسید یافت نشد.' };
    }

    const archiveCfg = this.settingsService.getChannelConfig('archive');
    const targetChatId = archiveCfg.chatId.trim();

    if (!archiveCfg.enabled || !targetChatId) {
      this.db
        .update(receipts)
        .set({ archiveStatus: 'disabled', archiveError: null })
        .where(eq(receipts.id, receiptId))
        .run();
      return { outcome: 'disabled' };
    }

    if (receipt.archiveStatus === 'archived' && receipt.archiveChannelId === targetChatId) {
      return { outcome: 'already_archived', messageId: receipt.archiveMessageId };
    }

    this.db
      .update(receipts)
      .set({
        archiveStatus: 'pending',
        archiveAttempts: receipt.archiveAttempts + 1,
        archiveChannelId: targetChatId,
      })
      .where(eq(receipts.id, receiptId))
      .run();

    const user = this.db.select().from(users).where(eq(users.id, receipt.userId)).get();
    const order = receipt.orderId
      ? this.db.select().from(orders).where(eq(orders.id, receipt.orderId)).get()
      : null;
    const reviewer = receipt.reviewedByAdminId
      ? this.db
          .select({ username: adminUsers.username })
          .from(adminUsers)
          .where(eq(adminUsers.id, receipt.reviewedByAdminId))
          .get()
      : null;

    const purposeLabel =
      receipt.purpose === 'wallet_topup'
        ? 'شارژ کیف پول'
        : order?.orderType === 'renew'
          ? 'تمدید اشتراک'
          : 'خرید اشتراک';
    const decisionLabel =
      receipt.status === 'approved'
        ? '✅ تایید شد'
        : receipt.status === 'rejected'
          ? '❌ رد شد'
          : '⏳ در انتظار بررسی';
    const userDisplay = user?.username
      ? `@${escapeHtml(user.username)} (<code>${receipt.userId}</code>)`
      : `<code>${receipt.userId}</code>`;

    const captionLines = [
      `🗂 <b>بایگانی رسید #${receipt.id}</b>`,
      `<b>وضعیت:</b> ${decisionLabel}`,
      `<b>نوع:</b> ${purposeLabel}`,
      `<b>مبلغ:</b> ${formatToman(receipt.amountToman)} تومان`,
      ...(receipt.approvedAmountToman != null
        ? [`<b>مبلغ تعدیل/شارژشده:</b> ${formatToman(receipt.approvedAmountToman)} تومان`]
        : []),
      ...(receipt.cardNumberSnapshot
        ? [`<b>کارت مقصد:</b> <code>${escapeHtml(receipt.cardNumberSnapshot)}</code>`]
        : []),
      `<b>کاربر:</b> ${userDisplay}`,
      ...(order ? [`<b>سفارش:</b> #${order.id} (<code>${escapeHtml(order.providerKey)}</code>)`] : []),
      ...(receipt.referenceCode
        ? [`<b>کد پیگیری:</b> <code>${escapeHtml(receipt.referenceCode)}</code>`]
        : []),
      ...(reviewer ? [`<b>بررسی توسط:</b> <code>${escapeHtml(reviewer.username)}</code>`] : []),
      ...(receipt.rejectionReason
        ? [`<b>دلیل رد:</b> ${escapeHtml(receipt.rejectionReason)}`]
        : []),
      `<b>تاریخ ثبت:</b> ${formatJalali(receipt.createdAt)}`,
    ];
    const caption = captionLines.join('\n');

    try {
      const localPath = this.receiptService.getReceiptImagePath(receipt.id);
      let messageId: number;

      if (localPath) {
        try {
          const sent = await this.bot.api.sendPhoto(targetChatId, new InputFile(localPath), {
            caption,
            parse_mode: 'HTML',
          });
          messageId = sent.message_id;
        } catch {
          const sentDoc = await this.bot.api.sendDocument(targetChatId, new InputFile(localPath), {
            caption,
            parse_mode: 'HTML',
          });
          messageId = sentDoc.message_id;
        }
      } else if (receipt.telegramFileId) {
        const sent = await this.bot.api.sendPhoto(targetChatId, receipt.telegramFileId, {
          caption,
          parse_mode: 'HTML',
        });
        messageId = sent.message_id;
      } else {
        const sent = await this.bot.api.sendMessage(targetChatId, caption, {
          parse_mode: 'HTML',
        });
        messageId = sent.message_id;
      }

      this.db
        .update(receipts)
        .set({
          archiveStatus: 'archived',
          archiveChannelId: targetChatId,
          archiveMessageId: messageId,
          archiveError: null,
          archivedAt: Date.now(),
        })
        .where(eq(receipts.id, receiptId))
        .run();

      return { outcome: 'archived', channelId: targetChatId, messageId };
    } catch (err) {
      const safeErr = scrubSecretString(err instanceof Error ? err.message : 'Archive send failed').slice(0, 400);
      logger.error('receipt.archive', 'Telegram archive delivery failed (safe degradation)', {
        receiptId,
        targetChatId,
        error: safeErr,
      });

      this.db
        .update(receipts)
        .set({
          archiveStatus: 'failed',
          archiveChannelId: targetChatId,
          archiveError: safeErr,
        })
        .where(eq(receipts.id, receiptId))
        .run();

      const alertsCfg = this.settingsService.getChannelConfig('alerts');
      if (alertsCfg.chatId.trim() !== targetChatId) {
        await this.notifierService.sendSystemAlert(
          `⚠️ <b>خطا در ارسال رسید #${receipt.id} به کانال بایگانی</b>\nفایل رسید روی دیسک سرور محفوظ است. بعد از رفع تنظیمات کانال، همگام‌سازی مجدد را اجرا کنید.\n<code>${escapeHtml(safeErr)}</code>`,
        );
      }

      return { outcome: 'failed', error: safeErr };
    }
  }

  async retryFailed(opts: {
    receiptId?: number;
    adminUserId: number;
    meta?: { ipAddress?: string; userAgent?: string };
  }): Promise<{ attempted: number; archived: number; failed: number }> {
    const targets = opts.receiptId
      ? [opts.receiptId]
      : this.receiptService.listFailedArchives().map((r) => r.id);

    let archived = 0;
    let failed = 0;

    for (const id of targets) {
      const res = await this.archiveReceipt(id);
      if (res.outcome === 'archived' || res.outcome === 'already_archived') {
        archived += 1;
      } else if (res.outcome === 'failed') {
        failed += 1;
      }
    }

    this.db
      .insert(auditLogs)
      .values({
        adminUserId: opts.adminUserId,
        action: 'receipt.archive_retry',
        targetType: 'receipt',
        targetId: opts.receiptId ? String(opts.receiptId) : 'batch',
        ipAddress: opts.meta?.ipAddress ?? null,
        userAgent: opts.meta?.userAgent ?? null,
        payloadJson: JSON.stringify({ attempted: targets.length, archived, failed }),
        createdAt: Date.now(),
      })
      .run();

    return { attempted: targets.length, archived, failed };
  }
}
