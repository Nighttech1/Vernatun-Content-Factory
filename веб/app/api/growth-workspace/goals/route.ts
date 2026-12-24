import { getWorkspaceAuth, requireWorkspaceMutation, readWorkspaceJson } from '@/lib/growth-center/workspace-auth'
import { WorkspaceError } from '@/lib/growth-center/workspace-store'
import { syncClub, PlanError } from '@/lib/growth-center/club-sync'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
const headers = { 'Cache-Control':'private, no-store', Vary:'Cookie' }
async function respond(request: Request, write:boolean) {
  try {
    const auth = write ? await requireWorkspaceMutation(request) : await getWorkspaceAuth(request)
    if (!auth.authenticated || auth.developmentSession) throw new PlanError(401,'private')
    const input = write ? await readWorkspaceJson(request,24576) : undefined
    return Response.json(await syncClub(input),{headers})
  } catch (e) {
    const error = e instanceof PlanError || e instanceof WorkspaceError ? e : new PlanError(503,'unavailable')
    return Response.json({error:error.code},{status:error.status,headers})
  }
}
export function GET(request:Request) { return respond(request,false) }
export function POST(request:Request) { return respond(request,true) }
