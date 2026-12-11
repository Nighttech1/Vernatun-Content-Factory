import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";

type Packet = {audio:string; final:boolean; offset:number};
const sessions = new Map<string, ReturnType<typeof openSession>>();

function openSession(key:string) {
  const child = spawn("python3", ["-I", path.join(process.cwd(),"scripts/live-speech.py")], {
    env:{NODE_ENV:process.env.NODE_ENV,PATH:process.env.PATH,LANG:"C.UTF-8"}, stdio:["pipe","pipe","ignore"], timeout:110_000,
  });
  let offset = 0;
  let closed = false;
  let pending: {resolve:(text:string)=>void; reject:(error:Error)=>void} | undefined;
  let idle = setTimeout(close, 12_000);
  function close() {
    if (closed) return;
    closed = true;
    sessions.delete(key);
    clearTimeout(idle);
    pending?.reject(new Error("Speech session ended"));
    pending = undefined;
    child.kill();
  }
  child.once("error",close);
  child.once("exit",close);
  child.stdin.on("error",close);
  createInterface({input:child.stdout}).on("line",line=>{
    if (!pending) return;
    try {
      const result = JSON.parse(line);
      if (typeof result.text !== "string") return close();
      pending.resolve(result.text);
      pending = undefined;
    } catch { close(); }
  });
  return async (packet:Packet, bytes:number) => {
    if (pending || closed || offset !== packet.offset || offset+bytes > 92*32000)
      throw new Error("Invalid speech offset");
    offset += bytes;
    clearTimeout(idle);
    idle = setTimeout(close, 12_000);
    try {
      return await new Promise<string>((resolve,reject) => {
        pending = {resolve,reject};
        child.stdin.write(JSON.stringify(packet)+"\n");
      });
    } finally {
      if (packet.final) close();
    }
  };
}

// No original audio is persisted. Requests within a session are strictly ordered.
export async function liveSpeech(key:string, packet:Packet) {
  const bytes = Buffer.byteLength(packet.audio,"base64");
  if (bytes % 2 || (!packet.final && bytes < 3200)) throw new Error("Invalid PCM");
  let feed = sessions.get(key);
  if (!feed) {
    if (packet.offset !== 0 || sessions.size >= 2) throw new Error("Speech session unavailable");
    feed = openSession(key);
    sessions.set(key,feed);
  }
  return {text:await feed(packet,bytes)};
}
