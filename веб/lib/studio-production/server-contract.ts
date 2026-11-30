export type ProductionRole = "reference" | "footage" | "voice" | "music" | "background";
export type ProductionLink = { url: string; comment: string };
export type ProductionMetadata = {
  duration?: number; width?: number; height?: number; fps?: number; videoCodec?: string; audioCodec?: string;
};
export type ProductionAsset = {
  id: string; name: string; size: number; mime: string; role: ProductionRole; comment: string;
  rights?: string; sha256: string; metadata: ProductionMetadata; url: string;
};
export type ProductionUpload = {
  id: string; name: string; size: number; mime: string; role: ProductionRole; comment: string;
  offset: number; chunkSize: number; complete: boolean; asset?: ProductionAsset;
};
export type ProductionJob = {
  id: string; type: string; status: string; notes: string; createdAt: string;
  approved: boolean; playbackConfirmed?: boolean; progress?: number; stage?: string; message?: string; result?: Record<string, unknown>;
  artifacts?: { name: string; mimeType: string; url: string; downloadUrl?: string }[];
  playbackUrl?: string; downloadUrl?: string;
};
export type ProductionCard = {
  id: string; format: string; title: string; brief: string; links: ProductionLink[];
  assets: ProductionAsset[]; uploads: ProductionUpload[]; jobs: ProductionJob[];
  approvedScriptJobId: string | null; approvedFinalJobId: string | null;
};
