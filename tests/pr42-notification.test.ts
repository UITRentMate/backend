import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prisma } from '../src/infrastructure/database/prisma';
import { RentalRequestRepository } from '../src/modules/rental-requests/rental-request.repository';
import { RentalRequestService } from '../src/modules/rental-requests/rental-request.service';

test('creating a rental request notifies the landlord in the transaction', async (t) => {
  const originalTransaction = prisma.$transaction;
  const originalFindCandidates = prisma.contract.findMany;
  const originalRoom = RentalRequestRepository.findEligiblePublicRoom;
  const originalPending = RentalRequestRepository.findPendingByTenantAndRoom;
  const originalCreate = RentalRequestRepository.createRentalRequest;
  let notification: any;
  const tx = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ accountStatus: 'ACTIVE', hasBadDebt: false }) },
    notification: {
      create: async (args: any) => {
        notification = args.data;
        return { id: 'notif-1', ...args.data, isRead: false, createdAt: new Date() };
      },
    },
  };
  prisma.$transaction = (async (fn: any) => fn(tx)) as any;
  prisma.contract.findMany = (async () => []) as any;
  RentalRequestRepository.findEligiblePublicRoom = (async () => ({ id: 'room', roomCode: 'A', property: { name: 'House', landlordId: 'owner' } })) as any;
  RentalRequestRepository.findPendingByTenantAndRoom = (async () => null) as any;
  RentalRequestRepository.createRentalRequest = (async () => ({ id: 'request', roomId: 'room', tenantId: 'tenant', status: 'PENDING', desiredStartDate: new Date('2027-01-01'), durationMonths: null, message: null, createdAt: new Date() })) as any;
  t.after(() => { prisma.$transaction = originalTransaction; prisma.contract.findMany = originalFindCandidates; RentalRequestRepository.findEligiblePublicRoom = originalRoom; RentalRequestRepository.findPendingByTenantAndRoom = originalPending; RentalRequestRepository.createRentalRequest = originalCreate; });
  await RentalRequestService.createRentalRequest('tenant', { roomId: 'room', desiredMoveInDate: '2027-01-01' });
  assert.equal(notification?.recipientId, 'owner');
  assert.equal(notification?.eventType, 'RENTAL_REQUEST_CREATED');
  assert.equal(notification?.payload?.content, 'Có yêu cầu thuê phòng A tại House.');
  assert.equal(notification?.payload?.actionUrl, '/rental-requests/request');
  assert.equal(notification?.payload?.relatedEntityType, 'RENTAL_REQUEST');
  assert.equal(notification?.payload?.relatedEntityId, 'request');
});
