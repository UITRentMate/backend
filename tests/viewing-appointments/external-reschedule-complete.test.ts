import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';

import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { app } from '../../src/app';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { ViewingAppointmentRepository } from '../../src/modules/viewing-appointments/viewing-appointment.repository';
import { ViewingAppointmentService } from '../../src/modules/viewing-appointments/viewing-appointment.service';
import {
  validateCreateExternalViewingAppointment,
  validateRescheduleViewingAppointment,
  validateViewingAppointmentListQuery,
} from '../../src/modules/viewing-appointments/viewing-appointment.validation';

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440301';
const OTHER_LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440302';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440303';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440310';
const APPT_ID = '550e8400-e29b-41d4-a716-446655440320';
const SLOT_ID = '550e8400-e29b-41d4-a716-446655440330';

const futureIso = (hoursAhead = 48) => new Date(Date.now() + hoursAhead * 3600_000).toISOString();

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function stubJwtSecret() {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-for-viewing-actions-123456789';
  undo.push(() => {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  });
}

async function withServer(run: (baseUrl: string) => Promise<void>) {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Viewing appointments validation (external, reschedule, COMPLETED filter)', () => {
  it('validates external appointment and reschedule payloads strictly', () => {
    const slot = futureIso(24);
    const external = validateCreateExternalViewingAppointment({
      roomId: ROOM_ID,
      guestName: '  Nguyễn Khách  ',
      contactPhone: '0912345678',
      slotStartAt: slot,
      note: '  Gọi trước 15 phút ',
    });
    assert.equal(external.guestName, 'Nguyễn Khách');
    assert.equal(external.contactPhone, '0912345678');
    assert.equal(external.note, 'Gọi trước 15 phút');

    for (const bad of [
      { roomId: 'bad', guestName: 'Ab', contactPhone: '0912345678', slotStartAt: slot },
      { roomId: ROOM_ID, guestName: 'A', contactPhone: '0912345678', slotStartAt: slot },
      { roomId: ROOM_ID, guestName: 'Ab', contactPhone: '12345', slotStartAt: slot },
      { roomId: ROOM_ID, guestName: 'Ab', contactPhone: '0912345678', slotStartAt: new Date(Date.now() - 60_000).toISOString() },
    ]) {
      assert.throws(
        () => validateCreateExternalViewingAppointment(bad),
        (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }

    const rescheduled = validateRescheduleViewingAppointment({ slotStartAt: slot, note: 'Đổi giờ' });
    assert.equal(rescheduled.note, 'Đổi giờ');
    assert.throws(
      () => validateRescheduleViewingAppointment({ slotStartAt: new Date(Date.now() - 10_000).toISOString() }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );

    assert.equal(validateViewingAppointmentListQuery({ status: 'completed' }).status, 'COMPLETED');
  });
});

describe('External appointments, reschedule, complete & nullable tenantId guards', () => {
  it('external appointment skips tenant notifications and blocks tenant access (404)', async () => {
    const notifCalls: unknown[] = [];
    stub(prisma.notification, 'create', (async (args: unknown) => {
      notifCalls.push(args);
      return {};
    }) as unknown as typeof prisma.notification.create);

    stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
      id: APPT_ID,
      roomId: ROOM_ID,
      tenantId: null,
      source: 'EXTERNAL',
      guestName: 'Khách vãng lai',
      contactPhone: '0912345678',
      status: 'CONFIRMED',
      note: null,
      rejectionReason: null,
      cancellationReason: null,
      createdAt: new Date(),
      room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
      tenant: null,
      timeOptions: [{ id: SLOT_ID, startAt: new Date(futureIso(48)), isSelected: true }],
      selectedSlot: { id: SLOT_ID, startAt: new Date(futureIso(48)) },
    }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);

    await assert.rejects(
      () => ViewingAppointmentService.getAppointmentDetail({ id: TENANT_ID, role: 'TENANT' }, APPT_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'APPOINTMENT_NOT_FOUND',
    );

    const detail = await ViewingAppointmentService.getAppointmentDetail({ id: LANDLORD_ID, role: 'LANDLORD' }, APPT_ID);
    assert.equal(detail.source, 'EXTERNAL');
    assert.equal(detail.guestName, 'Khách vãng lai');
    assert.equal(detail.tenantId, null);

    stub(prisma, '$transaction', (async (fn: (tx: unknown) => Promise<unknown>) => fn({
      viewingAppointment: {
        updateMany: async () => ({ count: 1 }),
      },
      notification: prisma.notification,
    })) as unknown as typeof prisma.$transaction);
    stub(ViewingAppointmentRepository, 'cancelAppointment', async () => ({ count: 1 }));

    await ViewingAppointmentService.cancelAppointment(
      { id: LANDLORD_ID, role: 'LANDLORD' },
      APPT_ID,
      { reason: 'Khách bận đột xuất' },
    );
    assert.equal(notifCalls.length, 0);
  });

  it('enforces SLOT_CONFLICT window and self-exclusion on external and reschedule', async () => {
    const slotStart = futureIso(48);
    let capturedExcludeId: string | null | undefined = 'unset';
    stub(prisma, '$transaction', (async (fn: (tx: unknown) => Promise<unknown>) => fn({
      room: {
        findFirst: async () => ({ id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', status: 'ACTIVE', landlordId: LANDLORD_ID } }),
      },
    })) as unknown as typeof prisma.$transaction);
    stub(ViewingAppointmentRepository, 'findRoomOwnedByLandlord', async () => ({
      id: ROOM_ID,
      roomCode: 'P.101',
      adminLocked: false,
      isArchived: false,
      occupancyStatus: 'VACANT',
      property: { id: 'p1', name: 'Khu A', status: 'ACTIVE', landlordId: LANDLORD_ID },
    }));
    stub(ViewingAppointmentRepository, 'findConflictingConfirmedAppointment', async (excludeId) => {
      capturedExcludeId = excludeId;
      return { id: 'other-appt' } as Awaited<ReturnType<typeof ViewingAppointmentRepository.findConflictingConfirmedAppointment>>;
    });

    await assert.rejects(
      () => ViewingAppointmentService.createExternalAppointment(LANDLORD_ID, {
        roomId: ROOM_ID,
        guestName: 'Khách A',
        contactPhone: '0912345678',
        slotStartAt: slotStart,
      }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'SLOT_CONFLICT',
    );
    assert.equal(capturedExcludeId, null);

    stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
      id: APPT_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      source: 'INTERNAL',
      guestName: null,
      contactPhone: '0912345678',
      status: 'CONFIRMED',
      note: null,
      rejectionReason: null,
      cancellationReason: null,
      createdAt: new Date(),
      room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
      tenant: { id: TENANT_ID, fullName: 'Tenant A' },
      timeOptions: [{ id: SLOT_ID, startAt: new Date(slotStart), isSelected: true }],
      selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
    }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);

    await assert.rejects(
      () => ViewingAppointmentService.rescheduleAppointment(LANDLORD_ID, APPT_ID, {
        slotStartAt: slotStart,
      }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'SLOT_CONFLICT',
    );
    assert.equal(capturedExcludeId, APPT_ID);
  });

  it('rejects reschedule on terminal statuses and complete on non-CONFIRMED or concurrent race', async () => {
    for (const status of ['REJECTED', 'CANCELLED', 'COMPLETED']) {
      stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
        id: APPT_ID,
        roomId: ROOM_ID,
        tenantId: TENANT_ID,
        source: 'INTERNAL',
        guestName: null,
        status,
        createdAt: new Date(),
        room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
        timeOptions: [],
        selectedSlot: null,
      }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);

      await assert.rejects(
        () => ViewingAppointmentService.rescheduleAppointment(LANDLORD_ID, APPT_ID, { slotStartAt: futureIso(24) }),
        (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'CONFLICT',
      );

      await assert.rejects(
        () => ViewingAppointmentService.completeAppointment(LANDLORD_ID, APPT_ID),
        (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'CONFLICT',
      );
    }

    stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
      id: APPT_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      source: 'INTERNAL',
      guestName: null,
      status: 'CONFIRMED',
      createdAt: new Date(),
      room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
      timeOptions: [],
      selectedSlot: { id: SLOT_ID, startAt: new Date(futureIso(24)) },
    }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);
    stub(prisma, '$transaction', (async (fn: (tx: unknown) => Promise<unknown>) => fn({})) as unknown as typeof prisma.$transaction);
    stub(ViewingAppointmentRepository, 'completeAppointment', async () => ({ count: 0 }));

    await assert.rejects(
      () => ViewingAppointmentService.completeAppointment(LANDLORD_ID, APPT_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'CONFLICT',
    );
  });

  it('serves HTTP external (201), reschedule (200), complete (200), 401/403/404 and enriched list', async () => {
    stubJwtSecret();
    let role: 'TENANT' | 'LANDLORD' = 'TENANT';
    stub(prisma.user, 'findUnique', (async () => ({
      id: role === 'LANDLORD' ? LANDLORD_ID : TENANT_ID,
      role,
      accountStatus: 'ACTIVE',
    })) as unknown as typeof prisma.user.findUnique);

    const token = signAccessToken(LANDLORD_ID);
    const slotStart = futureIso(48);

    await withServer(async (baseUrl) => {
      const unauth = await fetch(`${baseUrl}/api/v1/landlord/viewing-appointments/external`, { method: 'POST' });
      assert.equal(unauth.status, 401);

      const forbidden = await fetch(`${baseUrl}/api/v1/landlord/viewing-appointments/external`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: ROOM_ID, guestName: 'Khách', contactPhone: '0912345678', slotStartAt: slotStart }),
      });
      assert.equal(forbidden.status, 403);

      role = 'LANDLORD';

      stub(prisma, '$transaction', (async (fn: (tx: unknown) => Promise<unknown>) => fn({
        notification: { create: async () => ({ id: 'n1' }) },
      })) as unknown as typeof prisma.$transaction);
      stub(ViewingAppointmentRepository, 'findRoomOwnedByLandlord', async () => null);
      const notFoundExt = await fetch(`${baseUrl}/api/v1/landlord/viewing-appointments/external`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: ROOM_ID, guestName: 'Khách', contactPhone: '0912345678', slotStartAt: slotStart }),
      });
      assert.equal(notFoundExt.status, 404);

      stub(ViewingAppointmentRepository, 'findRoomOwnedByLandlord', async () => ({
        id: ROOM_ID,
        roomCode: 'P.101',
        adminLocked: false,
        isArchived: false,
        occupancyStatus: 'VACANT',
        property: { id: 'p1', name: 'Khu A', status: 'ACTIVE', landlordId: LANDLORD_ID },
      }));
      stub(ViewingAppointmentRepository, 'findConflictingConfirmedAppointment', async () => null);
      stub(ViewingAppointmentRepository, 'createExternalAppointmentWithSlot', async () => ({
        id: APPT_ID,
        status: 'CONFIRMED',
        source: 'EXTERNAL',
        guestName: 'Khách B',
        contactPhone: '0912345678',
        selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
      }));

      const createdRes = await fetch(`${baseUrl}/api/v1/landlord/viewing-appointments/external`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: ROOM_ID, guestName: 'Khách B', contactPhone: '0912345678', slotStartAt: slotStart }),
      });
      assert.equal(createdRes.status, 201);
      const createdBody = (await createdRes.json()) as { source: string; status: string };
      assert.equal(createdBody.source, 'EXTERNAL');
      assert.equal(createdBody.status, 'CONFIRMED');

      stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
        id: APPT_ID,
        roomId: ROOM_ID,
        tenantId: null,
        source: 'EXTERNAL',
        guestName: 'Khách B',
        contactPhone: '0912345678',
        status: 'CONFIRMED',
        note: null,
        createdAt: new Date(),
        room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
        tenant: null,
        timeOptions: [],
        selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
      }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);
      stub(ViewingAppointmentRepository, 'rescheduleAppointmentSlot', async () => ({
        id: APPT_ID,
        status: 'CONFIRMED',
        note: 'Đổi giờ sang chiều',
        selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
      }));

      const reschedRes = await fetch(`${baseUrl}/api/v1/viewing-appointments/${APPT_ID}/reschedule`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotStartAt: slotStart, note: 'Đổi giờ sang chiều' }),
      });
      assert.equal(reschedRes.status, 200);

      stub(ViewingAppointmentRepository, 'completeAppointment', async () => ({ count: 1 }));
      const compRes = await fetch(`${baseUrl}/api/v1/viewing-appointments/${APPT_ID}/complete`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(compRes.status, 200);
      assert.equal(((await compRes.json()) as { status: string }).status, 'COMPLETED');

      stub(ViewingAppointmentRepository, 'findAppointmentsList', async () => ({
        total: 1,
        items: [{
          id: APPT_ID,
          roomId: ROOM_ID,
          tenantId: null,
          source: 'EXTERNAL',
          guestName: 'Khách B',
          contactPhone: '0912345678',
          status: 'COMPLETED',
          note: null,
          rejectionReason: null,
          cancellationReason: null,
          createdAt: new Date(),
          timeOptions: [],
          selectedSlot: { id: SLOT_ID, startAt: new Date(slotStart) },
          room: { id: ROOM_ID, roomCode: 'P.101', property: { id: 'p1', name: 'Khu A' } },
          tenant: null,
        }],
      }) as unknown as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentsList>>);

      const listRes = await fetch(`${baseUrl}/api/v1/viewing-appointments?status=COMPLETED`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as { items: Array<{ source: string; guestName: string; room: { roomCode: string } }> };
      assert.equal(listBody.items[0].source, 'EXTERNAL');
      assert.equal(listBody.items[0].guestName, 'Khách B');
      assert.equal(listBody.items[0].room.roomCode, 'P.101');
    });

    // Anti-enumeration check for other landlord
    stub(ViewingAppointmentRepository, 'findAppointmentById', async () => ({
      id: APPT_ID,
      roomId: ROOM_ID,
      tenantId: null,
      source: 'EXTERNAL',
      guestName: 'Khách B',
      status: 'CONFIRMED',
      room: { id: ROOM_ID, roomCode: 'P.101', adminLocked: false, isArchived: false, occupancyStatus: 'VACANT', property: { id: 'p1', name: 'Khu A', address: '1 A', status: 'ACTIVE', landlordId: OTHER_LANDLORD_ID, landlord: { accountStatus: 'ACTIVE' } } },
      timeOptions: [],
    }) as Awaited<ReturnType<typeof ViewingAppointmentRepository.findAppointmentById>>);
    await assert.rejects(
      () => ViewingAppointmentService.completeAppointment(LANDLORD_ID, APPT_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'APPOINTMENT_NOT_FOUND',
    );

    // Conversation module blocks opening solo chat for EXTERNAL (tenantId: null) appointments
    const { conversationRepository } = await import('../../src/modules/conversations/conversation.repository');
    stub(prisma.viewingAppointment, 'findUnique', (async () => ({
      id: APPT_ID,
      roomId: ROOM_ID,
      tenantId: null,
      status: 'CONFIRMED',
      room: { roomCode: 'P.101', property: { name: 'Khu A', landlordId: LANDLORD_ID } },
    })) as unknown as typeof prisma.viewingAppointment.findUnique);
    const context = await conversationRepository.resolveContext('VIEWING_APPOINTMENT', APPT_ID);
    assert.equal(context.eligibleToOpen, false);
    assert.equal(context.isLocked, true);
    assert.deepEqual(context.participantIds, []);
  });
});
