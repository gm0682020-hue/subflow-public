import { and, asc, desc, eq, gte, inArray, lte, or, like, sql, type SQL } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { AppError } from '../core/domain/errors.js';
import type { WalletTxType } from '../core/domain/types.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, users, walletTransactions } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';

export type WalletTxCategory = 'all' | 'deposits' | 'in_app';

const DEPOSIT_TX_TYPES: WalletTxType[] = ['receipt_topup', 'admin_credit', 'referral_commission'];
const IN_APP_TX_TYPES: WalletTxType[] = ['order_debit', 'order_refund', 'admin_debit', 'fraud_clawback'];

export type { WalletTxType };

export class InsufficientBalanceError extends Error {
  constructor(balance: number, required: number) {
    super(`Insufficient wallet balance (${balance} < ${required})`);
    this.name = 'InsufficientBalanceError';
  }
}

export class WalletService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
  ) {}

  getBalance(userId: number): number {
    const row = this.db
      .select({ walletBalance: users.walletBalance })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    return row?.walletBalance ?? 0;
  }

  listTransactions(userId: number, limit = 20, offset = 0) {
    return this.db
      .select()
      .from(walletTransactions)
      .where(eq(walletTransactions.userId, userId))
      .orderBy(desc(walletTransactions.createdAt), desc(walletTransactions.id))
      .limit(limit)
      .offset(offset)
      .all();
  }

  listAdminTransactions(
    params: {
      q?: string;
      category?: WalletTxCategory;
      type?: WalletTxType | '';
      userId?: number;
      minAmount?: number;
      maxAmount?: number;
      dateFromMs?: number;
      dateToMs?: number;
      sortBy?: 'newest' | 'amount_desc' | 'amount_asc';
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 80));
    const offset = Math.max(0, params.offset ?? 0);
    const conds: SQL[] = [];

    if (params.category === 'deposits') {
      conds.push(inArray(walletTransactions.type, DEPOSIT_TX_TYPES));
    } else if (params.category === 'in_app') {
      conds.push(inArray(walletTransactions.type, IN_APP_TX_TYPES));
    }
    if (params.type) {
      conds.push(eq(walletTransactions.type, params.type));
    }
    if (params.userId && Number.isInteger(params.userId) && params.userId > 0) {
      conds.push(eq(walletTransactions.userId, params.userId));
    }
    if (typeof params.minAmount === 'number' && Number.isFinite(params.minAmount) && params.minAmount > 0) {
      conds.push(sql`ABS(${walletTransactions.amountToman}) >= ${Math.trunc(params.minAmount)}`);
    }
    if (typeof params.maxAmount === 'number' && Number.isFinite(params.maxAmount) && params.maxAmount > 0) {
      conds.push(sql`ABS(${walletTransactions.amountToman}) <= ${Math.trunc(params.maxAmount)}`);
    }
    if (typeof params.dateFromMs === 'number' && params.dateFromMs > 0) {
      conds.push(gte(walletTransactions.createdAt, params.dateFromMs));
    }
    if (typeof params.dateToMs === 'number' && params.dateToMs > 0) {
      conds.push(lte(walletTransactions.createdAt, params.dateToMs));
    }
    const cleanQ = params.q?.trim().replace(/^@+/, '');
    if (cleanQ) {
      const idNum = Number(cleanQ);
      const parts: SQL[] = [
        like(users.username, `%${cleanQ}%`),
        like(users.firstName, `%${cleanQ}%`),
        like(walletTransactions.note, `%${cleanQ}%`),
      ];
      if (Number.isInteger(idNum) && idNum > 0) {
        parts.push(
          eq(walletTransactions.id, idNum),
          eq(walletTransactions.userId, idNum),
          eq(walletTransactions.referenceId, idNum),
        );
      }
      const joined = or(...parts);
      if (joined) conds.push(joined);
    }

    const whereExpr = conds.length > 0 ? and(...conds) : undefined;
    const orderByExprs =
      params.sortBy === 'amount_desc'
        ? [sql`ABS(${walletTransactions.amountToman}) DESC`, desc(walletTransactions.id)]
        : params.sortBy === 'amount_asc'
          ? [sql`ABS(${walletTransactions.amountToman}) ASC`, desc(walletTransactions.id)]
          : [desc(walletTransactions.createdAt), desc(walletTransactions.id)];

    const rows = this.db
      .select({
        tx: walletTransactions,
        username: users.username,
        firstName: users.firstName,
      })
      .from(walletTransactions)
      .leftJoin(users, eq(walletTransactions.userId, users.id))
      .where(whereExpr)
      .orderBy(...orderByExprs)
      .limit(limit)
      .offset(offset)
      .all();

    const byTypeRows = this.db
      .select({
        type: walletTransactions.type,
        txCount: sql<number>`COUNT(*)`,
        sumAmountToman: sql<number>`COALESCE(SUM(${walletTransactions.amountToman}), 0)`,
        absAmountToman: sql<number>`COALESCE(SUM(ABS(${walletTransactions.amountToman})), 0)`,
      })
      .from(walletTransactions)
      .leftJoin(users, eq(walletTransactions.userId, users.id))
      .where(whereExpr)
      .groupBy(walletTransactions.type)
      .all();

    const agg = this.db
      .select({
        totalCount: sql<number>`COUNT(*)`,
        totalCreditsToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.amountToman} > 0 THEN ${walletTransactions.amountToman} ELSE 0 END), 0)`,
        totalDebitsToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.amountToman} < 0 THEN ABS(${walletTransactions.amountToman}) ELSE 0 END), 0)`,
        totalTopupsToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.type} = 'receipt_topup' THEN ${walletTransactions.amountToman} ELSE 0 END), 0)`,
        totalCommissionsToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.type} = 'referral_commission' THEN ${walletTransactions.amountToman} ELSE 0 END), 0)`,
        totalRefundsToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.type} = 'order_refund' THEN ${walletTransactions.amountToman} ELSE 0 END), 0)`,
        totalClawbacksToman: sql<number>`COALESCE(SUM(CASE WHEN ${walletTransactions.type} = 'fraud_clawback' THEN ABS(${walletTransactions.amountToman}) ELSE 0 END), 0)`,
      })
      .from(walletTransactions)
      .leftJoin(users, eq(walletTransactions.userId, users.id))
      .where(whereExpr)
      .get();

    return {
      transactions: rows.map((r) => ({
        ...r.tx,
        username: r.username,
        firstName: r.firstName,
      })),
      summary: {
        totalCount: Number(agg?.totalCount ?? 0),
        totalCreditsToman: Number(agg?.totalCreditsToman ?? 0),
        totalDebitsToman: Number(agg?.totalDebitsToman ?? 0),
        totalTopupsToman: Number(agg?.totalTopupsToman ?? 0),
        totalCommissionsToman: Number(agg?.totalCommissionsToman ?? 0),
        totalRefundsToman: Number(agg?.totalRefundsToman ?? 0),
        totalClawbacksToman: Number(agg?.totalClawbacksToman ?? 0),
        netFlowToman: Number(agg?.totalCreditsToman ?? 0) - Number(agg?.totalDebitsToman ?? 0),
        byType: byTypeRows.map((b) => ({
          type: b.type,
          txCount: Number(b.txCount ?? 0),
          sumAmountToman: Number(b.sumAmountToman ?? 0),
          absAmountToman: Number(b.absAmountToman ?? 0),
        })),
      },
    };
  }

  applyTxMutation(
    txDb: AppDatabase,
    params: {
      userId: number;
      type: WalletTxType;
      amountToman: number;
      idempotencyKey: string;
      referenceType?: string;
      referenceId?: number;
      note?: string;
      createdByAdminId?: number | null;
    },
  ): { applied: boolean; balanceAfter: number } {
    const existing = txDb
      .select()
      .from(walletTransactions)
      .where(eq(walletTransactions.idempotencyKey, params.idempotencyKey))
      .get();

    if (existing) {
      return { applied: false, balanceAfter: existing.balanceAfter };
    }

    const user = txDb.select().from(users).where(eq(users.id, params.userId)).get();
    if (!user) {
      throw new Error(`User ${params.userId} not found`);
    }

    const nextBalance = user.walletBalance + params.amountToman;
    if (nextBalance < 0) {
      throw new InsufficientBalanceError(user.walletBalance, Math.abs(params.amountToman));
    }

    const now = Date.now();
    txDb
      .update(users)
      .set({
        walletBalance: sql`${users.walletBalance} + ${params.amountToman}`,
        updatedAt: now,
      })
      .where(eq(users.id, params.userId))
      .run();

    txDb
      .insert(walletTransactions)
      .values({
        userId: params.userId,
        type: params.type,
        amountToman: params.amountToman,
        balanceAfter: nextBalance,
        idempotencyKey: params.idempotencyKey,
        referenceType: params.referenceType ?? null,
        referenceId: params.referenceId ?? null,
        note: params.note ?? null,
        createdByAdminId: params.createdByAdminId ?? null,
        createdAt: now,
      })
      .run();

    return { applied: true, balanceAfter: nextBalance };
  }

  adminAdjustBalance(params: {
    userId: number;
    deltaToman: number;
    reason: string;
    adminUserId: number;
    idempotencyKey: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    if (!Number.isInteger(params.deltaToman) || params.deltaToman === 0) {
      throw new Error('Adjustment amount must be a non-zero integer');
    }
    const cleanReason = params.reason.trim();
    if (!cleanReason) {
      throw new Error('Adjustment reason is required');
    }

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const beforeUser = txDb.select().from(users).where(eq(users.id, params.userId)).get();
      const type: WalletTxType = params.deltaToman > 0 ? 'admin_credit' : 'admin_debit';
      const result = this.applyTxMutation(txDb, {
        userId: params.userId,
        type,
        amountToman: params.deltaToman,
        idempotencyKey: params.idempotencyKey,
        referenceType: 'admin_audit',
        note: cleanReason,
        createdByAdminId: params.adminUserId,
      });

      if (result.applied) {
        txDb
          .insert(auditLogs)
          .values({
            adminUserId: params.adminUserId,
            action: 'wallet.admin_adjust',
            targetType: 'user',
            targetId: String(params.userId),
            ipAddress: params.ipAddress ?? null,
            userAgent: params.userAgent ?? null,
            beforeJson: beforeUser ? JSON.stringify({ walletBalance: beforeUser.walletBalance }) : null,
            afterJson: JSON.stringify({ walletBalance: result.balanceAfter }),
            payloadJson: JSON.stringify({
              deltaToman: params.deltaToman,
              balanceAfter: result.balanceAfter,
              reason: cleanReason,
            }),
            createdAt: Date.now(),
          })
          .run();
      }

      return result;
    });
  }

  deleteTransaction(
    txId: number,
    adminUserId: number,
    opts: {
      adjustBalance?: boolean;
      ipAddress?: string;
      userAgent?: string;
    } = {},
  ):
    | { outcome: 'not_found' }
    | { outcome: 'deleted'; deletedTx: typeof walletTransactions.$inferSelect; balanceAfter: number | null } {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const existing = txDb
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.id, txId))
        .get();
      if (!existing) {
        return { outcome: 'not_found' as const };
      }

      const now = Date.now();
      let balanceAfter: number | null = null;
      const beforeUser = txDb.select().from(users).where(eq(users.id, existing.userId)).get();

      if (opts.adjustBalance && beforeUser) {
        const nextBalance = beforeUser.walletBalance - existing.amountToman;
        if (nextBalance < 0) {
          throw new AppError(
            'INSUFFICIENT_BALANCE',
            'بازگرداندن اثر این تراکنش باعث منفی شدن موجودی کاربر می‌شود. ابتدا فقط رکورد را حذف یا موجودی کاربر را دستی اصلاح کنید.',
            409,
          );
        }
        txDb
          .update(users)
          .set({ walletBalance: nextBalance, updatedAt: now })
          .where(eq(users.id, existing.userId))
          .run();
        balanceAfter = nextBalance;
      }

      txDb.delete(walletTransactions).where(eq(walletTransactions.id, txId)).run();

      txDb
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'wallet.tx_delete',
          targetType: 'wallet_transaction',
          targetId: String(txId),
          ipAddress: opts.ipAddress ?? null,
          userAgent: opts.userAgent ?? null,
          beforeJson: JSON.stringify({
            tx: existing,
            walletBalance: beforeUser?.walletBalance ?? null,
          }),
          afterJson: JSON.stringify({
            deleted: true,
            walletBalance: balanceAfter ?? beforeUser?.walletBalance ?? null,
          }),
          payloadJson: JSON.stringify({
            txId,
            userId: existing.userId,
            type: existing.type,
            amountToman: existing.amountToman,
            adjustBalance: Boolean(opts.adjustBalance),
          }),
          createdAt: now,
        })
        .run();

      return {
        outcome: 'deleted' as const,
        deletedTx: existing,
        balanceAfter,
      };
    });
  }
}
