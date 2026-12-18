import { relative, resolve, dirname } from 'node:path';
import { parse } from './parsers/babel-parser.cjs';
import { withApprovedDirectory, safePath, read, MAX_FILE, textSource, canonicalRoot } from './repository.mjs';

// Narrow review signals on parsed calls. These are never treated as proof of a defect.
function review(ast) {
  const todo=[ast.program], warnings=new Set();
  while (todo.length && warnings.size<3) {
    const node=todo.pop();
    if (!node?.type) continue;
    const arg=node.arguments?.[0];
    const fn=node.callee;
    const method=fn?.property?.name;
    if (node.type==='CallExpression' && method==='deleteMany' && arg?.type==='ObjectExpression' && !arg.properties.length)
      warnings.add('Unfiltered deleteMany at line '+node.loc.start.line+'. Verify scope against isolated fixtures.');
    if (node.type==='ExpressionStatement' && node.expression?.type==='AwaitExpression' &&
        node.expression.argument?.callee?.name==='sendMail')
      warnings.add('Mail result discarded at line '+node.loc.start.line+'. Check skipped and failed delivery before claiming success.');
    if (node.type==='CallExpression' && fn?.object?.name==='console' &&
        node.arguments.some(a=>[a,...(a.expressions??[])].some(x=>/^(subject|code|otp|token|password)$/i.test(x.name))))
      warnings.add('Potential sensitive log at line '+node.loc.start.line+'. Verify that codes and tokens are redacted.');
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) { for (const entry of child) if (entry?.type) todo.push(entry); }
      else if (child?.type) todo.push(child);
    }
  }
  return [...warnings].join(' ');
}

// Only examine the reported edit in a trusted workspace. Never load project code.
export function checkEdit(event, root) {
  const args=event.toolCall?.args;
  const name=args?.TargetFile ?? args?.Path ?? args?.path ?? args?.file_path;
  if (event.error || typeof event.result!=='string' || typeof name!=='string' ||
      !root || canonicalRoot(root)!==root || root.split('/').length<3) return {};
  const path=relative(root,resolve(event.cwd||root,name));
  if (!safePath(path) || !/\.(?:[cm]?[jt]s|[jt]sx|json)$/i.test(path)) return {};
  return withApprovedDirectory(root,repo=>{
    const bytes=read(repo.root,path,MAX_FILE,repo.device);
    const body=bytes && textSource(bytes);
    if (body==null) return {};
    const warn=message=>({overwriteResult:event.result+'\nAGY-Core static check: '+message+
      ' Verify before reporting success. No project tests were run by this check.'});
    try {
      if (path.endsWith('.json')) { JSON.parse(body); return {}; }
      const plugins=[];
      if (!/\.[cm]?ts$/i.test(path)) plugins.push('jsx');
      if (/\.(?:[cm]?ts|tsx)$/i.test(path)) plugins.push('typescript');
      const ast=parse(body,{sourceType:'unambiguous',plugins});
      const caution=review(ast);
      if (caution) return warn(caution);
      for (const node of ast.program.body) {
        const spec=node.source?.value;
        if (typeof spec!=='string'||!/^\.{1,2}\//.test(spec)||!/[.](?:[cm]?js|jsx|tsx?|json)$/.test(spec)) continue;
        const target=relative(root,resolve(root,dirname(path),spec));
        if (!safePath(target)) continue;
        if (!read(repo.root,target,MAX_FILE,repo.device))
          return warn('Could not confirm the relative import at line '+node.loc.start.line+
            ' as a readable source file. Check generated files and build aliases.');
      }
    } catch (err) {
      if (err instanceof SyntaxError) return warn('Parser rejected the edited file'+
        (Number.isInteger(err.loc?.line)?' at line '+err.loc.line:'')+'. Check project syntax settings.');
    }
    return {};
  });
}
