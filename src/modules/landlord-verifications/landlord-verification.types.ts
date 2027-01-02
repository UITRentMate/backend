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
  documentsDeletedAt?: Date | null;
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
  documentsDeletedAt: string | null;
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
  kycConsentAt?: Date | null;
  kycConsentVersion?: string | null;
}

export interface AdminLandlordVerificationListQuery {
  status?: LandlordApplicationStatus;
  applicantId?: string;
  page: number;
  limit: number;
}

export interface LandlordVerificationApplicantDTO {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: string;
  accountStatus: string;
}

export interface LandlordVerificationReviewerDTO {
  id: string;
  fullName: string;
}

export interface AdminLandlordVerificationRecord extends LandlordVerificationRecord {
  user: LandlordVerificationApplicantDTO;
  reviewer: LandlordVerificationReviewerDTO | null;
}

export interface AdminLandlordVerificationDTO extends LandlordVerificationDTO {
  applicant: LandlordVerificationApplicantDTO;
  reviewer: LandlordVerificationReviewerDTO | null;
}

export interface AdminLandlordVerificationListItemDTO
  extends Omit<
    AdminLandlordVerificationDTO,
    'cccdFrontUrl' | 'cccdBackUrl' | 'ownershipProofUrl'
  > {
  documentCount: number;
  hasDocuments: boolean;
}

export interface AdminLandlordVerificationListDTO {
  items: AdminLandlordVerificationListItemDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface LockedLandlordApplicationRecord {
  id: string;
  userId: string;
  status: string;
}

export interface RejectLandlordApplicationInput {
  rejectionReason: string;
}
