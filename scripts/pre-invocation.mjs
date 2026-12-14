import { readFileSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only select from fixed messages. Never interpolate input into an instruction.
export function select(input) {
  if (typeof input !== 'string' || input.length > 16384) return null;
  const text = input.toLowerCase();
  if (/\bmcp\b|agy[_-]|\b(?:no tools|without tools|do not use tools|only read|single file)\b/.test(text)) return null;
  if (/\b(?:callers?|call graph|call chain|who calls|blast radius|affected consumers)\b/.test(text)) return 'trace';
  if (/\b(?:cross[- ](?:module|file|service)|across (?:the |multiple )?(?:files|modules|services|layers|repo(?:sitory)?|codebase)|end[- ]to[- ]end|repo[- ]wide|dependency chain)\b/.test(text)) return 'investigate';
  const layers = [/\b(?:ui|frontend|client)\b/, /\b(?:api|backend|server)\b/, /\b(?:sql|database|schema|migration)\b/];
  return layers.filter(re=>re.test(text)).length>=2 && /\b(?:trace|debug|implement|fix|integrate|refactor|audit)\b/.test(text) ? 'investigate' : null;
}

function enabled(home, cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return false;
  const config = join(home,'.gemini/config/mcp_config.json');
  const stat = lstatSync(config);
  if (!stat.isFile() || stat.size > 262144) return false;
  const entry = JSON.parse(readFileSync(config,'utf8')).mcpServers?.['agy-core'];
  if (!entry || entry.disabled || entry.args?.[1] !== '--auto') return false;
  for (let dir=cwd; dir!==home && dirname(dir)!==dir; dir=dirname(dir)) {
    const marker=join(dir,'.git');
    const meta=lstatSync(marker,{throwIfNoEntry:false});
    if (meta) return meta.isDirectory() && lstatSync(join(marker,'index')).isFile();
  }
  return false;
}

export function guidance(event, home=homedir()) {
  try {
    if (event?.hookEventName!=='PreInvocation' || event.invocationNum!==0 ||
        event.workspacePaths?.length>1 ||
        (event.rootConversationId && event.rootConversationId!==event.conversationId)) return {};
    const kind=select(event.lastUserInput);
    if (!kind || !enabled(home,event.workspacePaths?.[0] ?? event.cwd)) return {};
    const operation=kind==='trace'?'agy_trace with the exact symbol':'agy_investigate with specific identifiers';
    const systemMessage='For this request only, if permitted and multiple searches are needed, use agy-core '+operation+' once before broad reads. Reuse evidence. Read only gaps. Fall back to native reads if unavailable.';
    return {injectSteps:[{systemMessage:{systemMessage}}]};
  } catch { return {}; }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let result={};
  try {
    const chunks=[];
    let bytes=0;
    for await (const chunk of process.stdin) {
      bytes+=chunk.length;
      if (bytes<=65536) chunks.push(chunk);
    }
    if (bytes<=65536) result=guidance(JSON.parse(Buffer.concat(chunks).toString()));
  } catch {}
  console.log(JSON.stringify(result));
}
