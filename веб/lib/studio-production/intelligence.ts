import {z} from "zod";
import {readWorkspaceJson} from "@/lib/growth-center/workspace-auth";
import {WorkspaceError} from "@/lib/growth-center/workspace-store";

type Store = (op: string, params?: Record<string,unknown>) => Promise<Record<string,unknown>>;
const fields = z.record(z.string(), z.unknown());
const settings = z.object({expectedRevision:z.string().regex(/^[0-9a-f]{64}$/),settings:fields}).strict();
const launch = z.object({
  requestId: z.string().uuid(), profile_ids: z.array(z.string().regex(/^R(0[1-9]|1[0-5])$/)).min(1).max(15).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(32).optional(), overrides:fields.optional(),
}).strict();

export async function intelligenceRoute(req: Request, p: string[], store: Store) {
  if(p.length===2 && p[1]==="settings") {
    if(req.method==="GET") return store("intelligenceReadSettings");
    if(req.method==="PATCH"){
      const input=settings.safeParse(await readWorkspaceJson(req, 360000));
      if(!input.success) throw new WorkspaceError("invalid_intelligence_settings",422);
      return store("intelligenceSaveSettings",input.data);
    }
  }
  if(req.method==="GET" && p.length===3 && p[1]==="runs") return store("intelligenceReadEdition",{runId:p[2]});
  if(p.length===2 && p[1]==="runs"){
    if(req.method==="GET") return store("intelligenceReadRuns");
    if(req.method==="POST"){
      const input=launch.safeParse(await readWorkspaceJson(req));
      if(!input.success) throw new WorkspaceError("invalid_intelligence_settings",422);
      return store("intelligenceStart",input.data);
    }
  }
  throw new WorkspaceError("not_found",404);
}
