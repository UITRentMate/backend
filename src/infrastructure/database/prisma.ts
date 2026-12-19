import { PrismaClient, type Prisma } from '@prisma/client';

import {
  discardTransactionOutbox,
  flushTransactionOutbox,
  registerTransactionOutbox,
} from '../../common/utils/realtime-emitter.util';

const basePrisma = new PrismaClient();

const originalTransaction = basePrisma.$transaction.bind(basePrisma);

/**
 * Bọc `prisma.$transaction` cho callback transaction để đăng ký outbox theo `tx`.
 * Sự kiện realtime (vd: `notification:new`) chỉ được phát best-effort sau khi
 * transaction commit thành công và bị hủy hoàn toàn nếu transaction rollback.
 */
basePrisma.$transaction = ((arg: unknown, options?: unknown) => {
  if (typeof arg === 'function') {
    const callback = arg as (tx: Prisma.TransactionClient) => Promise<unknown>;
    let capturedTx: object | null = null;

    return originalTransaction(
      async (tx: Prisma.TransactionClient) => {
        capturedTx = tx;
        registerTransactionOutbox(tx);
        return callback(tx);
      },
      options as Parameters<typeof originalTransaction>[1],
    ).then(
      (result) => {
        if (capturedTx) {
          flushTransactionOutbox(capturedTx);
        }
        return result;
      },
      (error: unknown) => {
        if (capturedTx) {
          discardTransactionOutbox(capturedTx);
        }
        throw error;
      },
    );
  }

  return originalTransaction(
    arg as Parameters<typeof originalTransaction>[0],
    options as Parameters<typeof originalTransaction>[1],
  );
}) as typeof basePrisma.$transaction;

export const prisma = basePrisma;
