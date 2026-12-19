import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prisma } from '../../src/infrastructure/database/prisma';
import { conversationRepository } from '../../src/modules/conversations/conversation.repository';
import { ConversationService } from '../../src/modules/conversations/conversation.service';

const testDatabaseUrl = process.env.RENTMATE_CONVERSATIONS_TEST_DATABASE_URL;
const isIsolatedTestDb =
  Boolean(testDatabaseUrl) &&
  process.env.DATABASE_URL === testDatabaseUrl &&
  !/rentmate_dev/i.test(testDatabaseUrl ?? '');

describe('Conversations PostgreSQL Integration', { skip: !isIsolatedTestDb }, () => {
  it('enforces unique context, unread counting, locking, and cascade deletion', async () => {
    const service = new ConversationService(conversationRepository);
    const suffix = Date.now();

    const landlord = await prisma.user.create({
      data: {
        email: `conv-ll-${suffix}@example.com`,
        phone: `09${String(suffix).slice(-8)}`,
        passwordHash: 'hash',
        fullName: 'Test Landlord',
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
      },
    });
    const tenant = await prisma.user.create({
      data: {
        email: `conv-tn-${suffix}@example.com`,
        phone: `08${String(suffix).slice(-8)}`,
        passwordHash: 'hash',
        fullName: 'Test Tenant',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const property = await prisma.property.create({
      data: {
        landlordId: landlord.id,
        name: `Test Property ${suffix}`,
        addressText: '123 Test St',
        city: 'HCM',
        district: 'Thu Duc',
        status: 'ACTIVE',
      },
    });
    const room = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `P${String(suffix).slice(-4)}`,
        areaSqm: 25,
        monthlyRent: 3500000,
        depositAmount: 3500000,
        electricityRate: 3500,
        waterRate: 15000,
        maxOccupants: 2,
        status: 'AVAILABLE',
      },
    });
    const appointment = await prisma.viewingAppointment.create({
      data: {
        roomId: room.id,
        tenantId: tenant.id,
        contactPhone: '0901234567',
        status: 'CONFIRMED',
      },
    });

    try {
      const open1 = await service.openOrGetConversation(tenant.id, {
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: appointment.id,
      });
      assert.equal(open1.created, true);

      const open2 = await service.openOrGetConversation(landlord.id, {
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: appointment.id,
      });
      assert.equal(open2.created, false);
      assert.equal(open2.conversation.id, open1.conversation.id);

      await service.sendMessage(tenant.id, open1.conversation.id, 'Hello landlord');

      const landlordList = await service.listConversations(landlord.id, { page: 1, limit: 20 });
      assert.equal(landlordList.totalUnreadCount, 1);

      await service.markAsRead(landlord.id, open1.conversation.id);
      const afterRead = await service.listConversations(landlord.id, { page: 1, limit: 20 });
      assert.equal(afterRead.totalUnreadCount, 0);

      // Lock via CANCELLED
      await prisma.viewingAppointment.update({
        where: { id: appointment.id },
        data: { status: 'CANCELLED' },
      });

      await assert.rejects(() =>
        service.sendMessage(tenant.id, open1.conversation.id, 'Should fail'),
      );

      const deleted = await service.deleteConversation(tenant.id, open1.conversation.id);
      assert.equal(deleted.deleted, true);

      const remaining = await prisma.conversation.findUnique({
        where: { id: open1.conversation.id },
      });
      assert.equal(remaining, null);
    } finally {
      await prisma.viewingAppointment.deleteMany({ where: { id: appointment.id } });
      await prisma.room.deleteMany({ where: { id: room.id } });
      await prisma.property.deleteMany({ where: { id: property.id } });
      await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id] } } });
    }
  });
});
