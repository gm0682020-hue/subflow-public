import type { OrderStatus, ReceiptStatus } from './types.js';

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, ReadonlyArray<OrderStatus>> = {
  awaiting_receipt: ['paid_provisioning', 'rejected'],
  paid_provisioning: ['provisioning_in_progress'],
  provisioning_in_progress: ['completed', 'paid_provisioning_failed'],
  completed: [],
  paid_provisioning_failed: ['provisioning_in_progress', 'refunded'],
  rejected: [],
  refunded: [],
};

const ALLOWED_RECEIPT_TRANSITIONS: Record<ReceiptStatus, ReadonlyArray<ReceiptStatus>> = {
  pending: ['approved', 'rejected'],
  approved: [],
  rejected: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function assertOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransitionOrderStatus(from, to)) {
    throw new Error(`Illegal order state transition: ${from} -> ${to}`);
  }
}

export function canTransitionReceiptStatus(from: ReceiptStatus, to: ReceiptStatus): boolean {
  return ALLOWED_RECEIPT_TRANSITIONS[from].includes(to);
}

export function assertReceiptTransition(from: ReceiptStatus, to: ReceiptStatus): void {
  if (!canTransitionReceiptStatus(from, to)) {
    throw new Error(`Illegal receipt state transition: ${from} -> ${to}`);
  }
}
