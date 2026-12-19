/**
 * Registry nhẹ ở tầng common để phát sự kiện realtime & quản lý outbox theo transaction
 * mà không tạo phụ thuộc chéo ngược từ common -> infrastructure -> modules.
 */

export interface RealtimeUserEmitter {
  emitToUser(userId: string, event: string, payload: unknown): boolean;
}

export interface PendingUserEvent {
  userId: string;
  event: string;
  payload: unknown;
}

let activeUserEmitter: RealtimeUserEmitter | null = null;

const transactionOutboxes = new WeakMap<object, PendingUserEvent[]>();

export function registerRealtimeUserEmitter(emitter: RealtimeUserEmitter | null): void {
  activeUserEmitter = emitter;
}

export function emitRealtimeToUser(userId: string, event: string, payload: unknown): boolean {
  if (!activeUserEmitter || !userId) {
    return false;
  }

  try {
    return activeUserEmitter.emitToUser(userId, event, payload);
  } catch (error) {
    console.warn(`[realtime-emitter] emitRealtimeToUser(${event}) failed:`, error);
    return false;
  }
}

export function registerTransactionOutbox(tx: object): PendingUserEvent[] {
  const queue: PendingUserEvent[] = [];
  transactionOutboxes.set(tx, queue);
  return queue;
}

export function hasTransactionOutbox(tx: object): boolean {
  return transactionOutboxes.has(tx);
}

/**
 * Đưa sự kiện vào hàng đợi outbox của transaction nếu `tx` đã được đăng ký.
 * Trả về `true` nếu đã queue, `false` nếu `tx` không thuộc transaction có outbox.
 */
export function queueTransactionEvent(tx: object, event: PendingUserEvent): boolean {
  const queue = transactionOutboxes.get(tx);
  if (!queue) {
    return false;
  }
  queue.push(event);
  return true;
}

/**
 * Phát toàn bộ sự kiện đã queue sau khi `$transaction` commit thành công (best-effort).
 */
export function flushTransactionOutbox(tx: object): number {
  const queue = transactionOutboxes.get(tx);
  transactionOutboxes.delete(tx);

  if (!queue || queue.length === 0) {
    return 0;
  }

  let emitted = 0;
  for (const item of queue) {
    if (emitRealtimeToUser(item.userId, item.event, item.payload)) {
      emitted += 1;
    }
  }
  return emitted;
}

/**
 * Hủy bỏ toàn bộ sự kiện đã queue khi `$transaction` thất bại/rollback.
 */
export function discardTransactionOutbox(tx: object): void {
  transactionOutboxes.delete(tx);
}
