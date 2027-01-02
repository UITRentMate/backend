import { createServer } from 'node:http';

import { app } from './app';
import { assertPiiKeysConfigured } from './common/utils/pii-crypto.util';
import { PORT } from './config/env';
import { assertJwtConfigured } from './modules/auth/auth.security';
import {
  registerContractHoldExpiryJob,
  registerContractLifecycleExpiryJob,
  registerDataRetentionJob,
  registerLiquidationRefundAutoConfirmJob,
  registerOverdueInvoiceSyncJob,
  registerRepairTicketAutoCloseJob,
  startPhase3Timers,
  stopPhase3Timers,
} from './infrastructure/scheduler/phase3-timers';
import { wireConversationRealtimeHooks } from './infrastructure/socket/socket.bootstrap';
import {
  closeSocketServer,
  getSocketServer,
  initSocketServer,
} from './infrastructure/socket/socket.server';

if (process.env.NODE_ENV === 'production') {
  assertPiiKeysConfigured();
}

registerRepairTicketAutoCloseJob();
registerContractHoldExpiryJob();
registerContractLifecycleExpiryJob();
registerOverdueInvoiceSyncJob();
registerLiquidationRefundAutoConfirmJob();
registerDataRetentionJob();

assertJwtConfigured();
const server = createServer(app);
initSocketServer(server);
wireConversationRealtimeHooks();

server.listen(PORT, () => {
  startPhase3Timers();
  console.log(`RentMate Backend server running on http://localhost:${PORT}`);
});

let isShuttingDown = false;

server.on('close', () => {
  stopPhase3Timers();
});

const shutdown = () => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  stopPhase3Timers();
  if (getSocketServer() !== null) {
    // Socket.IO v4 `io.close()` đã tự đóng http.Server đi kèm
    void closeSocketServer();
    return;
  }
  server.close();
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

export default server;
