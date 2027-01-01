import { getWorkspaceAuth } from '@/lib/growth-center/workspace-auth'
import { teamView } from '@/lib/growth-center/team-runner'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
const headers = { 'Cache-Control':'private, no-store', Vary:'Cookie' }
export async function GET(request:Request) {
  try {
    const auth=await getWorkspaceAuth(request)
    if (!auth.authenticated && process.env.VERNATUN_PUBLIC_DEVELOPMENT!=='1') {
      return Response.json({error:'private'},{headers,status:401})
    }
    return Response.json(await teamView(auth.authenticated && !auth.developmentSession),{headers})
  } catch {
    return Response.json({error:'unavailable'},{headers,status:503})
  }
}
