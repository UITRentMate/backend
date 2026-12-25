import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { conversationRepository } from '../../src/modules/conversations/conversation.repository';
import { ConversationService } from '../../src/modules/conversations/conversation.service';

const testDatabaseUrl = process.env.RENTMATE_CONVERSATIONS_TEST_DATABASE_URL;
const isIsolatedTestDb =
  Boolean(testDatabaseUrl) &&
  process.env.DATABASE_URL === testDatabaseUrl &&
  !/rentmate_dev/i.test(testDatabaseUrl ?? '');

interface CreatedIds {
  userIds: string[];
  propertyIds: string[];
  roomIds: string[];
  appointmentIds: string[];
  contractIds: string[];
  invoiceIds: string[];
  liquidationIds: string[];
  conversationIds: string[];
}

function makeCreatedIds(): CreatedIds {
  return {
    userIds: [],
    propertyIds: [],
    roomIds: [],
    appointmentIds: [],
    contractIds: [],
    invoiceIds: [],
    liquidationIds: [],
    conversationIds: [],
  };
}

async function cleanupAll(ids: CreatedIds): Promise<void> {
  if (ids.conversationIds.length > 0) {
    await prisma.conversation.deleteMany({ where: { id: { in: ids.conversationIds } } });
  }
  if (ids.liquidationIds.length > 0) {
    await prisma.liquidation.deleteMany({ where: { id: { in: ids.liquidationIds } } });
  }
  if (ids.invoiceIds.length > 0) {
    await prisma.invoice.deleteMany({ where: { id: { in: ids.invoiceIds } } });
  }
  if (ids.contractIds.length > 0) {
    await prisma.contract.deleteMany({ where: { id: { in: ids.contractIds } } });
  }
  if (ids.appointmentIds.length > 0) {
    await prisma.viewingAppointment.deleteMany({ where: { id: { in: ids.appointmentIds } } });
  }
  if (ids.roomIds.length > 0) {
    await prisma.room.deleteMany({ where: { id: { in: ids.roomIds } } });
  }
  if (ids.propertyIds.length > 0) {
    await prisma.property.deleteMany({ where: { id: { in: ids.propertyIds } } });
  }
  if (ids.userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: ids.userIds } } });
  }
}

describe('Conversations PostgreSQL Integration', { skip: !isIsolatedTestDb }, () => {
  it('enforces unique context, grouped unread counting, locking, and cascade deletion', async () => {
    const service = new ConversationService(conversationRepository);
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const ids = makeCreatedIds();

    try {
      const landlord = await prisma.user.create({
        data: {
          email: `conv-ll-${suffix}@example.com`,
          phone: `09${suffix.slice(-8)}`,
          passwordHash: 'hash',
          fullName: 'Test Landlord',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
        },
      });
      ids.userIds.push(landlord.id);

      const tenant = await prisma.user.create({
        data: {
          email: `conv-tn-${suffix}@example.com`,
          phone: `08${suffix.slice(-8)}`,
          passwordHash: 'hash',
          fullName: 'Test Tenant',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
      });
      ids.userIds.push(tenant.id);

      const property = await prisma.property.create({
        data: {
          landlordId: landlord.id,
          name: `Test Property ${suffix}`,
          address: '123 Test St, Thu Duc, HCM',
          status: 'ACTIVE',
        },
      });
      ids.propertyIds.push(property.id);

      const room = await prisma.room.create({
        data: {
          propertyId: property.id,
          roomCode: `P${suffix.slice(-4)}`,
          areaM2: 25,
          monthlyRent: 3500000,
          depositRequired: 3500000,
          electricityRate: 3500,
          waterRate: 15000,
          maxOccupants: 2,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'PUBLISHED',
        },
      });
      ids.roomIds.push(room.id);

      const appointment = await prisma.viewingAppointment.create({
        data: {
          roomId: room.id,
          tenantId: tenant.id,
          contactPhone: '0901234567',
          status: 'CONFIRMED',
        },
      });
      ids.appointmentIds.push(appointment.id);

      // Idempotent open + P2002 race handling
      const [resA, resB] = await Promise.all([
        service.openOrGetConversation(tenant.id, {
          relatedType: 'VIEWING_APPOINTMENT',
          relatedId: appointment.id,
        }),
        service.openOrGetConversation(landlord.id, {
          relatedType: 'VIEWING_APPOINTMENT',
          relatedId: appointment.id,
        }),
      ]);
      ids.conversationIds.push(resA.conversation.id);

      assert.equal(resA.conversation.id, resB.conversation.id);
      assert.equal(Number(resA.created) + Number(resB.created), 1);

      // Direct P2002 check via repository.createWithParticipants
      const dup = await conversationRepository.createWithParticipants({
        category: 'ROOM_TOUR',
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: appointment.id,
        roomId: room.id,
        roommateGroupId: null,
        title: 'Duplicate attempt',
        participantIds: [tenant.id, landlord.id],
        creatorUserId: tenant.id,
      });
      assert.equal(dup.created, false);
      assert.equal(dup.conversation.id, resA.conversation.id);

      const convId = resA.conversation.id;
      const msg1 = await service.sendMessage(tenant.id, convId, 'Hello landlord 1');
      await service.sendMessage(tenant.id, convId, 'Hello landlord 2');

      // Grouped unread count check
      const landlordList = await service.listConversations(landlord.id, { page: 1, limit: 20 });
      assert.equal(landlordList.totalUnreadCount, 2);
      assert.equal(landlordList.items[0].unreadCount, 2);

      // Message cursor filtering
      const historyPage = await service.listMessages(landlord.id, convId, { limit: 1 });
      assert.equal(historyPage.items.length, 1);
      assert.equal(historyPage.hasMore, true);
      assert.ok(historyPage.nextBefore);

      const olderPage = await service.listMessages(landlord.id, convId, {
        limit: 10,
        before: historyPage.nextBefore!,
      });
      assert.equal(olderPage.items.length, 1);
      assert.equal(olderPage.items[0].id, msg1.id);

      await service.markAsRead(landlord.id, convId);
      const afterRead = await service.listConversations(landlord.id, { page: 1, limit: 20 });
      assert.equal(afterRead.totalUnreadCount, 0);

      // Lock via CANCELLED
      await prisma.viewingAppointment.update({
        where: { id: appointment.id },
        data: { status: 'CANCELLED' },
      });

      await assert.rejects(
        () => service.sendMessage(tenant.id, convId, 'Should fail'),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.statusCode, 409);
          assert.equal(error.code, 'CONVERSATION_LOCKED');
          return true;
        },
      );

      const tenantDeleted = await service.deleteConversation(tenant.id, convId);
      assert.equal(tenantDeleted.deleted, true);

      // First DELETE is 1-sided soft-delete: row & message remain for landlord (read-only)
      const convAfterFirstDelete = await prisma.conversation.findUnique({
        where: { id: convId },
        include: { participants: true, messages: true },
      });
      assert.ok(convAfterFirstDelete);
      assert.equal(convAfterFirstDelete.messages.length, 2);
      const tenantPart = convAfterFirstDelete.participants.find((p) => p.userId === tenant.id);
      const landlordPart = convAfterFirstDelete.participants.find((p) => p.userId === landlord.id);
      assert.ok(tenantPart?.deletedAt);
      assert.equal(landlordPart?.deletedAt, null);

      await assert.rejects(
        () => service.getConversationDetail(tenant.id, convId, { limit: 20 }),
        (error: unknown) => error instanceof ApiError && error.statusCode === 404,
      );
      await assert.rejects(
        () =>
          service.openOrGetConversation(tenant.id, {
            relatedType: 'VIEWING_APPOINTMENT',
            relatedId: appointment.id,
          }),
        (error: unknown) => error instanceof ApiError && error.statusCode === 404,
      );
      const landlordView = await service.getConversationDetail(landlord.id, convId, { limit: 20 });
      assert.equal(landlordView.messages.length, 2);
      assert.equal(landlordView.isLocked, true);
      assert.equal(landlordView.canDelete, true);

      // Second DELETE (last active participant) hard-deletes conversation & messages
      const landlordDeleted = await service.deleteConversation(landlord.id, convId);
      assert.equal(landlordDeleted.deleted, true);
      const convAfterSecondDelete = await prisma.conversation.findUnique({
        where: { id: convId },
      });
      assert.equal(convAfterSecondDelete, null);
      const remainingMessages = await prisma.message.count({ where: { conversationId: convId } });
      assert.equal(remainingMessages, 0);
    } finally {
      await cleanupAll(ids);
    }
  });

  it('keeps EXPIRED contract unlocked during open liquidation and locks once closed', async () => {
    const service = new ConversationService(conversationRepository);
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}b`;
    const ids = makeCreatedIds();

    try {
      const landlord = await prisma.user.create({
        data: {
          email: `conv-exp-ll-${suffix}@example.com`,
          phone: `07${suffix.slice(-8).replace(/\D/g, '1')}`,
          passwordHash: 'hash',
          fullName: 'Expiry Landlord',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
        },
      });
      ids.userIds.push(landlord.id);

      const tenant = await prisma.user.create({
        data: {
          email: `conv-exp-tn-${suffix}@example.com`,
          phone: `06${suffix.slice(-8).replace(/\D/g, '2')}`,
          passwordHash: 'hash',
          fullName: 'Expiry Tenant',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
        },
      });
      ids.userIds.push(tenant.id);

      const property = await prisma.property.create({
        data: {
          landlordId: landlord.id,
          name: `Expiry Property ${suffix}`,
          address: '456 Expiry Ave, HCM',
          status: 'ACTIVE',
        },
      });
      ids.propertyIds.push(property.id);

      const room = await prisma.room.create({
        data: {
          propertyId: property.id,
          roomCode: `E${suffix.slice(-5, -1)}`,
          areaM2: 30,
          monthlyRent: 4000000,
          depositRequired: 4000000,
          electricityRate: 3500,
          waterRate: 15000,
          maxOccupants: 2,
          occupancyStatus: 'OCCUPIED',
          visibilityStatus: 'HIDDEN',
        },
      });
      ids.roomIds.push(room.id);

      const contract = await prisma.contract.create({
        data: {
          roomId: room.id,
          tenantId: tenant.id,
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-12-01'),
          status: 'ACTIVE',
          rentSnapshot: 4000000,
          depositSnapshot: 4000000,
          electricityRate: 3500,
          waterRate: 15000,
        },
      });
      ids.contractIds.push(contract.id);

      const opened = await service.openOrGetConversation(tenant.id, {
        relatedType: 'CONTRACT',
        relatedId: contract.id,
      });
      ids.conversationIds.push(opened.conversation.id);
      const convId = opened.conversation.id;

      const invoice = await prisma.invoice.create({
        data: {
          contractId: contract.id,
          invoiceType: 'FINAL_SETTLEMENT',
          status: 'ISSUED',
          baseAmount: 0,
          totalAmount: 0,
        },
      });
      ids.invoiceIds.push(invoice.id);

      const liquidation = await prisma.liquidation.create({
        data: {
          contractId: contract.id,
          invoiceId: invoice.id,
          depositCredit: 4000000,
          finalBalance: 0,
          status: 'DISPUTED',
        },
      });
      ids.liquidationIds.push(liquidation.id);

      // Move contract to EXPIRED while liquidation is DISPUTED (open) -> MUST stay unlocked!
      await prisma.contract.update({
        where: { id: contract.id },
        data: { status: 'EXPIRED' },
      });

      const unlockedMsg = await service.sendMessage(
        tenant.id,
        convId,
        'Đang tranh chấp tiền cọc ạ',
      );
      assert.equal(unlockedMsg.content, 'Đang tranh chấp tiền cọc ạ');

      await assert.rejects(
        () => service.deleteConversation(tenant.id, convId),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.statusCode, 409);
          assert.equal(error.code, 'CONVERSATION_STILL_ACTIVE');
          return true;
        },
      );

      // Finalize liquidation to CONFIRMED -> MUST now be locked!
      await prisma.liquidation.update({
        where: { id: liquidation.id },
        data: { status: 'CONFIRMED', finalizedAt: new Date() },
      });

      await assert.rejects(
        () => service.sendMessage(tenant.id, convId, 'Sau khi thanh lý xong'),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.statusCode, 409);
          assert.equal(error.code, 'CONVERSATION_LOCKED');
          return true;
        },
      );

      const tenantDeleted = await service.deleteConversation(tenant.id, convId);
      assert.equal(tenantDeleted.deleted, true);

      // First DELETE is 1-sided soft-delete: row & message remain for landlord (read-only)
      const convAfterFirstDelete = await prisma.conversation.findUnique({
        where: { id: convId },
        include: { participants: true, messages: true },
      });
      assert.ok(convAfterFirstDelete);
      assert.equal(convAfterFirstDelete.messages.length, 1);
      const tenantPart = convAfterFirstDelete.participants.find((p) => p.userId === tenant.id);
      const landlordPart = convAfterFirstDelete.participants.find((p) => p.userId === landlord.id);
      assert.ok(tenantPart?.deletedAt);
      assert.equal(landlordPart?.deletedAt, null);

      await assert.rejects(
        () => service.getConversationDetail(tenant.id, convId, { limit: 20 }),
        (error: unknown) => error instanceof ApiError && error.statusCode === 404,
      );
      await assert.rejects(
        () =>
          service.openOrGetConversation(tenant.id, {
            relatedType: 'CONTRACT',
            relatedId: contract.id,
          }),
        (error: unknown) => error instanceof ApiError && error.statusCode === 404,
      );
      const landlordView = await service.getConversationDetail(landlord.id, convId, { limit: 20 });
      assert.equal(landlordView.messages.length, 1);
      assert.equal(landlordView.isLocked, true);
      assert.equal(landlordView.canDelete, true);

      // Second DELETE (last active participant) hard-deletes conversation & messages
      const landlordDeleted = await service.deleteConversation(landlord.id, convId);
      assert.equal(landlordDeleted.deleted, true);
      const convAfterSecondDelete = await prisma.conversation.findUnique({
        where: { id: convId },
      });
      assert.equal(convAfterSecondDelete, null);
      const remainingMessages = await prisma.message.count({ where: { conversationId: convId } });
      assert.equal(remainingMessages, 0);
    } finally {
      await cleanupAll(ids);
    }
  });
});
