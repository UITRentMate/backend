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

registerRepairTicketAutoCloseJob();
registerContractHoldExpiryJob();
registerContractLifecycleExpiryJob();
registerOverdueInvoiceSyncJob();
registerLiquidationRefundAutoConfirmJob();
const server = app.listen(PORT, () => {
  startPhase3Timers();
  console.log(`RentMate Backend server running on http://localhost:${PORT}`);
});

server.on('close', () => {
  stopPhase3Timers();
});

const shutdown = () => {
  stopPhase3Timers();
  server.close();
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

export default server;
