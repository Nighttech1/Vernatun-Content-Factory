export interface TeamMember {
  id: string
  managerId: string | null
  name: string
  kind: 'role' | 'service'
  mission: string
  input: string
  output: string
  rule: string
  tools: string[]
  plugins: string[]
  mcp: string[]
  connectionStatus: 'unverified'
  documents: { title: string; url: string | null }[]
  schedule: string | null
}
export interface TeamEvent {
  id: string
  taskId: string
  version: number
  at: string
  from: string
  to: string
  title: string
  status: 'assigned' | 'started' | 'submitted' | 'accepted' | 'blocked'
  result: string
  criterion: string
  due: string
  next: string
  evidence: string | null
}
export interface TeamView {
  version: string
  updated: string
  stale: boolean
  privateView: boolean
  scheduler: boolean
  agents: boolean
  lastRun: string | null
  warning: string | null
  members: TeamMember[]
  events: TeamEvent[]
}
