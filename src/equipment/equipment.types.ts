export type EquipmentCategory = "camera" | "lens" | "audio" | "lighting";
export type EquipmentStatus = "DRAFT" | "ACTIVE" | "MAINTENANCE" | "RETIRED";

export interface EquipmentImageRecord {
  id: string;
  storageKey: string;
  altText: string;
  sortOrder: number;
  isCover: boolean;
  url: string;
}

export interface EquipmentRecord {
  id: string;
  slug: string;
  name: string;
  brand: string;
  model: string;
  category: EquipmentCategory;
  description: string;
  dailyRateMinor: number;
  depositMinor: number;
  currency: "PHP";
  inventoryCode: string;
  serialNumber?: string;
  condition: string;
  status: EquipmentStatus;
  imageUrl: string;
  specifications: Record<string, string>;
  includedItems: string[];
  isFeatured: boolean;
  publishedAt?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface EstimateLineItem {
  equipmentId: string;
  name: string;
  dailyRateMinor: number;
  chargeableDays: number;
  lineTotalMinor: number;
}

export type PublicEquipmentRecord = Omit<EquipmentRecord, "serialNumber" | "inventoryCode" | "version" | "createdAt" | "updatedAt"> & {
  images: EquipmentImageRecord[];
};

export interface EquipmentWriteInput {
  slug: string;
  name: string;
  brand: string;
  model: string;
  category: EquipmentCategory;
  description: string;
  dailyRateMinor: number;
  depositMinor?: number;
  inventoryCode: string;
  serialNumber?: string;
  condition?: string;
  specifications?: Record<string, string>;
  includedItems?: string[];
  isFeatured?: boolean;
}
