import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const marker='agy-core:trusted-prefetch-v1\n';
export function setting(home, action) {
  const path=join(home,'.agy-core-prefetch');
  const st=lstatSync(path,{throwIfNoEntry:false});
  if (st && (!st.isFile() || st.uid!==process.getuid() || st.nlink!==1 || st.mode & 0o077 ||
      st.size!==marker.length || readFileSync(path,'utf8')!==marker)) {
    if (action) throw Error('Refusing to change an unmanaged prefetch marker.');
    return false;
  }
  if (action==='on' && !st) writeFileSync(path,marker,{flag:'wx',mode:0o600});
  if (action==='off' && st) unlinkSync(path);
  return action ? action==='on' : Boolean(st);
}
