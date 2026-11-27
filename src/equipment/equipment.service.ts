import { ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { normalizeDateRange } from "../core/date";
import {
  EquipmentCategory,
  EquipmentImageRecord,
  EquipmentRecord,
  EquipmentStatus,
  EquipmentWriteInput,
  PublicEquipmentRecord
} from "./equipment.types";
import { LocalObjectStorage } from "../storage/storage.service";
import { OBJECT_STORAGE, ObjectStorage } from "../storage/storage.types";

const INITIAL_EQUIPMENT: EquipmentWriteInput[] = [
  {
    slug: "sony-a7-iv",
    name: "Sony A7 IV",
    brand: "Sony",
    model: "ILCE-7M4",
    category: "camera",
    description: "A full-frame hybrid camera for client work, interviews, and small productions.",
    dailyRateMinor: 450000,
    depositMinor: 1000000,
    inventoryCode: "CAM-SONY-A7IV-01",
    serialNumber: "DEMO-A7IV-01",
    condition: "Excellent",
    specifications: { sensor: "33MP full-frame", mount: "Sony E", video: "4K 60p" },
    includedItems: ["Battery", "Charger", "USB-C cable"],
    isFeatured: true
  },
  {
    slug: "fujifilm-x-h2s",
    name: "Fujifilm X-H2S",
    brand: "Fujifilm",
    model: "X-H2S",
    category: "camera",
    description: "A fast APS-C body for documentary, event, and handheld video work.",
    dailyRateMinor: 380000,
    depositMinor: 800000,
    inventoryCode: "CAM-FUJI-XH2S-01",
    serialNumber: "DEMO-XH2S-01",
    condition: "Excellent",
    specifications: { sensor: "26MP APS-C", mount: "Fujifilm X", video: "6.2K 30p" },
    includedItems: ["Battery", "Charger", "Body cap"],
    isFeatured: true
  },
  {
    slug: "sigma-24-70-art",
    name: "Sigma 24–70mm Art",
    brand: "Sigma",
    model: "24-70mm F2.8 DG DN II",
    category: "lens",
    description: "A practical standard zoom for full-frame Sony E-mount kits.",
    dailyRateMinor: 240000,
    depositMinor: 500000,
    inventoryCode: "LENS-SIG-2470-01",
    serialNumber: "DEMO-SIG2470-01",
    condition: "Excellent",
    specifications: { mount: "Sony E", aperture: "f/2.8", filter: "82mm" },
    includedItems: ["Front cap", "Rear cap", "Hood", "Pouch"],
    isFeatured: false
  }
];

const INITIAL_IDS: Record<string, string> = {
  "sony-a7-iv": "equipment_sony_a7iv",
  "fujifilm-x-h2s": "equipment_fujifilm_xh2s",
  "sigma-24-70-art": "equipment_sigma_2470"
};

const STORAGE_KEY_PATTERN = /^equipment\/([a-zA-Z0-9_-]+)\/([0-9a-f-]+)(?:\.(jpg|png|webp))?$/;

function safeStorageSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120) || "equipment";
}

@Injectable()
export class EquipmentService {
  private readonly equipment = new Map<string, EquipmentRecord>();
  private readonly images = new Map<string, EquipmentImageRecord[]>();

  private readonly storage: ObjectStorage;

  constructor(@Optional() @Inject(OBJECT_STORAGE) storage?: ObjectStorage) {
    this.storage = storage ?? new LocalObjectStorage();
    for (const input of INITIAL_EQUIPMENT) this.seed(input);
  }

  list(filters: { category?: string; search?: string; featured?: boolean } = {}): PublicEquipmentRecord[] {
    const search = filters.search?.trim().toLowerCase();
    return [...this.equipment.values()]
      .filter((item) => item.status === "ACTIVE")
      .filter((item) => !filters.category || item.category === filters.category)
      .filter((item) => filters.featured === undefined || item.isFeatured === filters.featured)
      .filter((item) => !search || [item.name, item.brand, item.model].some((value) => value.toLowerCase().includes(search)))
      .map((item) => this.toPublic(item));
  }

  estimate(equipmentIds: string[], startDate: string, endDate: string) {
    const range = normalizeDateRange(startDate, endDate);
    const lineItems = equipmentIds.map((equipmentId) => {
      const item = this.findPublicById(equipmentId);
      return {
        equipmentId: item.id,
        name: item.name,
        dailyRateMinor: item.dailyRateMinor,
        chargeableDays: range.chargeableDays,
        lineTotalMinor: item.dailyRateMinor * range.chargeableDays
      };
    });
    return {
      startDate,
      endDate,
      chargeableDays: range.chargeableDays,
      lineItems,
      subtotalMinor: lineItems.reduce((total, item) => total + item.lineTotalMinor, 0),
      currency: "PHP" as const
    };
  }

  findBySlug(slug: string): PublicEquipmentRecord {
    const item = [...this.equipment.values()].find((candidate) => candidate.slug === slug && candidate.status === "ACTIVE");
    if (!item) throw new NotFoundException({ code: "EQUIPMENT_NOT_FOUND", message: "Equipment was not found." });
    return this.toPublic(item);
  }

  findById(id: string): EquipmentRecord {
    const item = this.equipment.get(id);
    if (!item) throw new NotFoundException({ code: "EQUIPMENT_NOT_FOUND", message: "Equipment was not found." });
    return item;
  }

  findPublicById(id: string): PublicEquipmentRecord {
    const item = this.findById(id);
    if (item.status !== "ACTIVE") throw new NotFoundException({ code: "EQUIPMENT_NOT_FOUND", message: "Equipment was not found." });
    return this.toPublic(item);
  }

  adminList(filters: { status?: EquipmentStatus; search?: string } = {}): EquipmentRecord[] {
    const search = filters.search?.trim().toLowerCase();
    return [...this.equipment.values()]
      .filter((item) => !filters.status || item.status === filters.status)
      .filter((item) => !search || [item.name, item.brand, item.model, item.inventoryCode].some((value) => value.toLowerCase().includes(search)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  create(input: EquipmentWriteInput): EquipmentRecord {
    if ([...this.equipment.values()].some((item) => item.slug === input.slug)) {
      throw new ConflictException({ code: "EQUIPMENT_SLUG_EXISTS", message: "An equipment item with this slug already exists." });
    }
    if ([...this.equipment.values()].some((item) => item.inventoryCode === input.inventoryCode)) {
      throw new ConflictException({ code: "INVENTORY_CODE_EXISTS", message: "An equipment item with this inventory code already exists." });
    }
    const item = this.buildRecord(input, "DRAFT");
    this.equipment.set(item.id, item);
    this.images.set(item.id, []);
    return item;
  }

  update(id: string, input: Partial<EquipmentWriteInput>, expectedVersion?: number): EquipmentRecord {
    const existing = this.findById(id);
    this.assertVersion(existing, expectedVersion);
    if (input.slug && [...this.equipment.values()].some((item) => item.id !== id && item.slug === input.slug)) {
      throw new ConflictException({ code: "EQUIPMENT_SLUG_EXISTS", message: "An equipment item with this slug already exists." });
    }
    if (input.inventoryCode && [...this.equipment.values()].some((item) => item.id !== id && item.inventoryCode === input.inventoryCode)) {
      throw new ConflictException({ code: "INVENTORY_CODE_EXISTS", message: "An equipment item with this inventory code already exists." });
    }
    const updated: EquipmentRecord = {
      ...existing,
      ...input,
      specifications: input.specifications ?? existing.specifications,
      includedItems: input.includedItems ?? existing.includedItems,
      depositMinor: input.depositMinor ?? existing.depositMinor,
      condition: input.condition ?? existing.condition,
      isFeatured: input.isFeatured ?? existing.isFeatured,
      version: existing.version + 1,
      updatedAt: new Date().toISOString()
    };
    this.equipment.set(id, updated);
    return updated;
  }

  publish(id: string, expectedVersion?: number): EquipmentRecord {
    const item = this.findById(id);
    this.assertVersion(item, expectedVersion);
    if (!item.name || !item.slug || !item.dailyRateMinor || !item.inventoryCode) {
      throw new ConflictException({ code: "EQUIPMENT_INCOMPLETE", message: "Name, slug, rate, and inventory code are required before publishing." });
    }
    item.status = "ACTIVE";
    item.publishedAt = new Date().toISOString();
    item.version += 1;
    item.updatedAt = new Date().toISOString();
    return item;
  }

  unpublish(id: string, expectedVersion?: number): EquipmentRecord {
    const item = this.findById(id);
    this.assertVersion(item, expectedVersion);
    item.status = "DRAFT";
    item.version += 1;
    item.updatedAt = new Date().toISOString();
    return item;
  }

  archive(id: string, expectedVersion?: number): EquipmentRecord {
    const item = this.findById(id);
    this.assertVersion(item, expectedVersion);
    item.status = "RETIRED";
    item.version += 1;
    item.updatedAt = new Date().toISOString();
    return item;
  }

  async presignImage(id: string, contentType: string) {
    this.findById(id);
    return this.storage.presignUpload({ equipmentId: id, contentType });
  }

  addImage(id: string, input: { storageKey: string; altText: string; sortOrder?: number; isCover?: boolean }, expectedVersion?: number): EquipmentImageRecord {
    const item = this.findById(id);
    this.assertVersion(item, expectedVersion);
    const storageKeyMatch = STORAGE_KEY_PATTERN.exec(input.storageKey);
    if (!storageKeyMatch || storageKeyMatch[1] !== safeStorageSegment(id)) {
      throw new ConflictException({ code: "STORAGE_KEY_INVALID", message: "Images must use a key returned by the presign endpoint." });
    }
    const images = this.images.get(id) ?? [];
    if (input.isCover) images.forEach((image) => { image.isCover = false; });
    const image: EquipmentImageRecord = {
      id: randomUUID(),
      storageKey: input.storageKey,
      altText: input.altText,
      sortOrder: input.sortOrder ?? images.length,
      isCover: input.isCover ?? images.length === 0,
      url: this.storage.publicUrl(input.storageKey)
    };
    images.push(image);
    this.images.set(id, images);
    item.version += 1;
    item.updatedAt = new Date().toISOString();
    return image;
  }

  async removeImage(id: string, imageId: string, expectedVersion?: number): Promise<void> {
    const item = this.findById(id);
    this.assertVersion(item, expectedVersion);
    const images = this.images.get(id) ?? [];
    const next = images.filter((image) => image.id !== imageId);
    if (next.length === images.length) throw new NotFoundException({ code: "IMAGE_NOT_FOUND", message: "Image was not found." });
    const removed = images.find((image) => image.id === imageId);
    if (removed) await this.storage.remove(removed.storageKey);
    if (images.find((image) => image.id === imageId)?.isCover && next[0]) next[0].isCover = true;
    this.images.set(id, next);
    item.version += 1;
    item.updatedAt = new Date().toISOString();
  }

  imagesFor(id: string): EquipmentImageRecord[] {
    this.findById(id);
    return [...(this.images.get(id) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  snapshotForPersistence(): { equipment: EquipmentRecord[]; images: Array<{ equipmentId: string; images: EquipmentImageRecord[] }> } {
    return {
      equipment: [...this.equipment.values()].map((item) => ({ ...item, specifications: { ...item.specifications }, includedItems: [...item.includedItems] })),
      images: [...this.images.entries()].map(([equipmentId, images]) => ({ equipmentId, images: images.map((image) => ({ ...image })) }))
    };
  }

  restoreFromPersistence(records: EquipmentRecord[], imageGroups: Array<{ equipmentId: string; images: EquipmentImageRecord[] }>): void {
    if (!records.length) return;
    this.equipment.clear();
    this.images.clear();
    for (const record of records) this.equipment.set(record.id, { ...record, specifications: { ...record.specifications }, includedItems: [...record.includedItems] });
    for (const group of imageGroups) this.images.set(group.equipmentId, group.images.map((image) => ({ ...image })));
    for (const record of records) if (!this.images.has(record.id)) this.images.set(record.id, []);
  }

  toPublic(item: EquipmentRecord): PublicEquipmentRecord {
    const { serialNumber: _serialNumber, inventoryCode: _inventoryCode, version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...publicFields } = item;
    return { ...publicFields, images: this.imagesFor(item.id) };
  }

  private seed(input: EquipmentWriteInput): void {
    const item = this.buildRecord(input, "ACTIVE");
    item.id = INITIAL_IDS[input.slug] ?? item.id;
    item.publishedAt = item.createdAt;
    this.equipment.set(item.id, item);
    this.images.set(item.id, []);
  }

  private buildRecord(input: EquipmentWriteInput, status: EquipmentStatus): EquipmentRecord {
    const now = new Date().toISOString();
    return {
      id: `equipment_${randomUUID()}`,
      slug: input.slug,
      name: input.name,
      brand: input.brand,
      model: input.model,
      category: input.category,
      description: input.description,
      dailyRateMinor: input.dailyRateMinor,
      depositMinor: input.depositMinor ?? 0,
      currency: "PHP",
      inventoryCode: input.inventoryCode,
      serialNumber: input.serialNumber,
      condition: input.condition ?? "Good",
      status,
      imageUrl: `/equipment/${input.slug}.jpg`,
      specifications: input.specifications ?? {},
      includedItems: input.includedItems ?? [],
      isFeatured: input.isFeatured ?? false,
      version: 1,
      createdAt: now,
      updatedAt: now
    };
  }

  private assertVersion(item: EquipmentRecord, expectedVersion?: number): void {
    if (expectedVersion !== undefined && expectedVersion !== item.version) {
      throw new ConflictException({ code: "VERSION_CONFLICT", message: "This equipment item changed; refresh before saving." });
    }
  }
}
