import type {CardDesign} from "./card-design";
export type ProductionRole = "reference" | "footage" | "voice" | "music" | "background";
export type ProductionLink = { url: string; comment: string };
export type ProductionMetadata = {
  duration?: number; width?: number; height?: number; fps?: number; videoCodec?: string; audioCodec?: string;
};
export type DriveVideo = {
  storage: "google-drive"; driveId: string; driveUrl: string; downloadVerified: true; sha256: string; bytes: number;
};
export type ProductionAsset = {
  insertMaterial?: {provider: "Wikimedia Commons" | "Студия"; sourceUrl?: string; license: string};
  id: string; name: string; size: number; mime: string; role: ProductionRole; comment: string;
  rights?: string; sha256: string; metadata: ProductionMetadata; url?: string; driveVideo?: DriveVideo; coverUrl?: string; driveStatus?: string; driveMessage?: string; driveRetryAfter?: number;
};
export type ProductionUpload = {
  id: string; name: string; size: number; mime: string; role: ProductionRole; comment: string;
  sourceDriveId?: string; driveStatus?: string; driveMessage?: string; driveRetryAfter?: number; offset: number; chunkSize: number; complete: boolean; asset?: ProductionAsset;
};
export type ProductionJob = {
  id: string; type: string; status: string; notes: string; createdAt: string;
  approved: boolean; playbackConfirmed?: boolean; progress?: number; stage?: string; message?: string; result?: Record<string, unknown>;
  artifacts?: { name: string; mimeType: string; url?: string; downloadUrl?: string; driveVideo?: DriveVideo; coverUrl?: string }[];
  playbackUrl?: string; downloadUrl?: string; driveVideo?: DriveVideo; coverUrl?: string;
};
export type ProductionCard = {
  archiveUrl?: string;
  design?: CardDesign;
  driveFolders?: {id: string; url?: string; role?: ProductionRole; status: string; message?: string; count?: number; ready?: number; retryAfter?: number}[];
  tags?: string[];
  prototype?: {id: string; title: string; url: string} | null;
  id: string; format: string; title: string; brief: string; links: ProductionLink[];
  assets: ProductionAsset[]; uploads: ProductionUpload[]; jobs: ProductionJob[];
  approvedScriptJobId: string | null; approvedFinalJobId: string | null;
};
