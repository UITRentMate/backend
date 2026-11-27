import type { LandlordApplicationStatus } from '../../common/constants/phase3-status';

export interface LandlordVerificationRecord {
  id: string;
  userId: string;
  status: string;
  cccdFrontUrl: string;
  cccdBackUrl: string;
  ownershipProofUrl: string;
  rejectionReason: string | null;
  submittedAt: Date;
  reviewedAt: Date | null;
}

export interface LandlordVerificationDTO {
  id: string;
  userId: string;
  status: LandlordApplicationStatus | string;
  cccdFrontUrl: string;
  cccdBackUrl: string;
  ownershipProofUrl: string;
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
}

export interface LandlordVerificationHistoryDTO {
  items: LandlordVerificationDTO[];
}

export interface UploadedVerificationFile {
  buffer: Buffer;
  mimetype: string;
  originalname?: string;
}

export interface UploadedVerificationFiles {
  cccdFront: UploadedVerificationFile;
  cccdBack: UploadedVerificationFile;
  ownershipProof: UploadedVerificationFile;
}

export interface ApplicantEligibilityRecord {
  id: string;
  role: string;
  accountStatus: string;
}

export interface CreateLandlordApplicationData {
  userId: string;
  cccdFrontUrl: string;
  cccdBackUrl: string;
  ownershipProofUrl: string;
}
