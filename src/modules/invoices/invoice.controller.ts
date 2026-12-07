import type { Request, Response } from 'express';

import { invoiceService } from './invoice.service';
import {
  validateListRoomMeterReadingsQuery,
  validateRecordMeterReadingBody,
  validateUuidParam,
} from './invoice.validation';

export async function recordMeterReadingController(req: Request, res: Response): Promise<void> {
  const contractId = validateUuidParam(req.params.contractId, 'contractId');
  const input = validateRecordMeterReadingBody(req.body);
  const result = await invoiceService.recordMeterReading(
    res.locals.currentUser!,
    contractId,
    input,
    req.file!.buffer,
  );
  res.status(201).json(result);
}

export async function listRoomMeterReadingsController(req: Request, res: Response): Promise<void> {
  const roomId = validateUuidParam(req.params.roomId, 'roomId');
  const query = validateListRoomMeterReadingsQuery(req.query);
  const result = await invoiceService.listRoomMeterReadings(
    res.locals.currentUser!,
    roomId,
    query,
  );
  res.status(200).json(result);
}
