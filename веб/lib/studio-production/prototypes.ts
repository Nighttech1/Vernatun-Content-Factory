import { z } from "zod";
import { readWorkspaceJson } from "@/lib/growth-center/workspace-auth";
import { WorkspaceError } from "@/lib/growth-center/workspace-store";
import { getPrototypeScoutStatus, getScoutedPrototypes } from "./prototype-scout";

type Store = (op: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
const tags = z.array(z.string().trim().min(1).max(40)).max(16);
const create = z.object({ url: z.string().trim().max(2048), title: z.string().trim().max(240).optional(), tags: tags.optional() }).strict();
const update = z.object({ title: z.string().trim().min(1).max(240).optional(), tags: tags.optional(), pinned: z.boolean().optional(), decision:z.enum(["active","deferred","rejected"]).optional() }).strict();
const retention = z.object({ retentionDays: z.union([z.literal(30), z.literal(60), z.literal(90)]) }).strict();

async function read<T>(request: Request, schema: z.ZodType<T>) {
  const result = schema.safeParse(await readWorkspaceJson(request));
  if (!result.success) throw new WorkspaceError("invalid_parameters", 422);
  return result.data;
}

export async function maintainPrototypes(store: Store) {
  await store("prototypeMaintain", { suggestions: await getScoutedPrototypes() });
}

// Owner authentication and CSRF checks are applied in handleStudio before dispatch.
export async function prototypeRoute(req: Request, parts: string[], store: Store) {
  if (parts.length === 1) {
    if (req.method === "GET") {
      const [suggestions, scout] = await Promise.all([getScoutedPrototypes(), getPrototypeScoutStatus()]);
      return { ...await store("prototypeList", { suggestions }), scout };
    }
    if (req.method === "POST") return store("prototypeCreate", await read(req, create));
    if (req.method === "PATCH") return store("prototypeRetention", await read(req, retention));
  }
  if (parts.length === 2 && parts[1] === "tags") {
    const name = z.string().trim().min(1).max(40);
    if (req.method === "GET") return store("prototypeTags");
    if (req.method === "POST") return store("prototypeCreateTag", await read(req, z.object({name}).strict()));
    if (req.method === "PATCH") return store("prototypeRenameTag", await read(req, z.object({name, newName:name}).strict()));
    if (req.method === "DELETE") return store("prototypeDeleteTag", await read(req, z.object({name}).strict()));
  }
  if (parts.length === 3 && parts[1] === "tags" && parts[2] === "resolve" && req.method === "POST") {
    return store("prototypeResolveTags", await read(req, z.object({names:z.array(z.string().min(1).max(40)).max(256)}).strict()));
  }
  if (parts.length === 2 && parts[1] === "settings" && req.method === "GET") return store("prototypeSettings");
  const id = parts[1];
  if (parts.length === 3 && parts[2] === "review" && req.method === "POST" && z.string().uuid().safeParse(id).success) {
    await read(req, z.object({}).strict());
    return store("prototypeDetail", {id,review:true});
  }
  if (parts.length === 3 && parts[2] === "draft" && req.method === "POST" && z.string().uuid().safeParse(id).success) {
    const {analysis} = await read(req, z.object({analysis:z.boolean().optional()}).strict());
    return store("prototypeOpenDraft", { id,analysis });
  }
  if (parts.length === 3 && parts[2] === "brief" && req.method === "POST" && z.string().uuid().safeParse(id).success) {
    const { reply } = await read(req, z.object({reply: z.string().trim().min(1).max(12000)}).strict());
    return store("prototypeAppendBrief", { id, reply });
  }
  if (parts.length === 2 && z.string().uuid().safeParse(id).success) {
    if (req.method === "GET") return store("prototypeDetail", {id});
    if (req.method === "PATCH") return store("prototypeUpdate", { id, ...await read(req, update) });
    if (req.method === "DELETE") return store("prototypeDelete", { id });
  }
  throw new WorkspaceError("not_found", 404);
}
