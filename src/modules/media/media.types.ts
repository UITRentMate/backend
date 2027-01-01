export type MediaPreset = 'default' | 'sensitive' | 'kyc';

export type MediaDeliveryType = 'upload' | 'authenticated';

export interface UploadTransformationOptions {
  width?: number;
  height?: number;
  crop?: string;
  gravity?: string;
  flags?: string;
  [key: string]: any;
}

export interface UploadStreamOptions {
  publicId: string;
  folder?: string;
  transformation?: UploadTransformationOptions;
  deliveryType?: MediaDeliveryType;
  preset?: MediaPreset;
}

export interface UploadResult {
  secureUrl: string;
  publicId: string;
  format: string;
  deliveryType: MediaDeliveryType;
  assetRef: string;
}

export interface BatchUploadItem {
  index: number;
  originalName: string;
  size: number;
}

export interface BatchUploadSuccessItem extends BatchUploadItem {
  id: string;
  url: string;
  publicId: string;
  sortOrder: number;
}

export interface BatchUploadFailureItem extends BatchUploadItem {
  code: string;
  message: string;
}

export interface BatchUploadResponse {
  success: boolean;
  summary: {
    totalRequested: number;
    succeeded: number;
    failed: number;
    remainingSlots: number;
  };
  uploaded: BatchUploadSuccessItem[];
  failed: BatchUploadFailureItem[];
}
