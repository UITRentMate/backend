import type { Request, Response } from 'express';

import { invoiceService } from './invoice.service';
import {
  validateCancelInvoiceBody,
  validateCreateInvoiceBody,
  validateIssueInvoiceBody,
  validateListInvoicesQuery,
  validateListRoomMeterReadingsQuery,
  validateRecordMeterReadingBody,
  validateUpdateDraftInvoiceBody,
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

export async function createInvoiceController(req: Request, res: Response): Promise<void> {
  const contractId = validateUuidParam(req.params.contractId, 'contractId');
  const input = validateCreateInvoiceBody(req.body);
  const result = await invoiceService.createInvoice(res.locals.currentUser!, contractId, input);
  res.status(201).json(result);
}

export async function updateDraftInvoiceController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateUuidParam(req.params.invoiceId, 'invoiceId');
  const input = validateUpdateDraftInvoiceBody(req.body);
  const result = await invoiceService.updateDraftInvoice(
    res.locals.currentUser!,
    invoiceId,
    input,
  );
  res.status(200).json(result);
}

export async function issueInvoiceController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateUuidParam(req.params.invoiceId, 'invoiceId');
  const input = validateIssueInvoiceBody(req.body);
  const result = await invoiceService.issueInvoice(res.locals.currentUser!, invoiceId, input);
  res.status(200).json(result);
}

export async function cancelInvoiceController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateUuidParam(req.params.invoiceId, 'invoiceId');
  const input = validateCancelInvoiceBody(req.body);
  const result = await invoiceService.cancelInvoice(res.locals.currentUser!, invoiceId, input);
  res.status(200).json(result);
}

export async function listInvoicesController(req: Request, res: Response): Promise<void> {
  const query = validateListInvoicesQuery(req.query);
  const result = await invoiceService.listInvoices(res.locals.currentUser!, query);
  res.status(200).json(result);
}

export async function getInvoiceDetailController(req: Request, res: Response): Promise<void> {
  const invoiceId = validateUuidParam(req.params.invoiceId, 'invoiceId');
  const result = await invoiceService.getInvoiceDetail(res.locals.currentUser!, invoiceId);
  res.status(200).json(result);
}
