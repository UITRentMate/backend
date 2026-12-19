import { createServer } from 'node:http';

import { app } from './app';
import { PORT } from './config/env';
import {
  registerContractHoldExpiryJob,
  registerContractLifecycleExpiryJob,
  registerLiquidationRefundAutoConfirmJob,
  registerOverdueInvoiceSyncJob,
  registerRepairTicketAutoCloseJob,
  startPhase3Timers,
  stopPhase3Timers,
} from './infrastructure/scheduler/phase3-timers';
import {
  closeSocketServer,
  initSocketServer,
} from './infrastructure/socket/socket.server';

registerRepairTicketAutoCloseJob();
registerContractHoldExpiryJob();
registerContractLifecycleExpiryJob();
registerOverdueInvoiceSyncJob();
registerLiquidationRefundAutoConfirmJob();

const server = createServer(app);
initSocketServer(server);

server.listen(PORT, () => {
  startPhase3Timers();
  console.log(`RentMate Backend server running on http://localhost:${PORT}`);
});

let isShuttingDown = false;

server.on('close', () => {
  stopPhase3Timers();
  void closeSocketServer();
});

const shutdown = () => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  stopPhase3Timers();
  void closeSocketServer().finally(() => {
    server.close();
  });
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

export default server;
