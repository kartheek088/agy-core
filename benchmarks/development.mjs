// Only these pinned file blobs are copied to disposable sandboxes. Keys stay outside.
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realTasks } from './real-tasks.mjs';

const care='6c0dc24e333e342e714c3ce66f0543d676a0c056';
export const snapshots=[
  ['CareDent',care,['BACKEND/src/controllers/auth.controller.js','BACKEND/src/utils/mailer.js','FRONTEND/src/context/AuthContext.jsx']],
  ['CareDent',care,['BACKEND/src/controllers/admin.controller.js','BACKEND/src/routes/admin.routes.js','FRONTEND/src/pages/admin/dashboard.jsx']],
  ['algodon-redesign-concept','8824a4474b1f1966b234f9b18041ad27d4b2bc7c',['supabase/migrations/202612150002_payment_intents.sql']],
  ['agentictt','0fabaf0742013a744ba37b1dd68ab4669370ea58',['backend/scheduler/solver.py','backend/scheduler/constraints.py']],
  ['cc','c436759ecab42225c8151174403f5cbe2a123092',['src/pages/Dashboard.jsx','src/admin/Admin.jsx','supabase/migrations/001_schema.sql']]
];

export function materialize([repo,sha,paths],home=homedir()) {
  const cwd=join(home,repo);
  try {
    return Object.fromEntries(paths.map(path=>{
      const content=execFileSync('git',['--no-replace-objects','cat-file','blob',sha+':'+path],
        {cwd,stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:10000,maxBuffer:256*1024});
      if (!content || content.includes('\0')) throw Error();
      return [path,content];
    }));
  } catch { throw Error('Missing pinned source in ~/'+repo+' at '+sha.slice(0,8)+'. Check local Git history.'); }
}

export const tasks=[
  ['otp','a corrected OTP sign-in workflow. Given status sent, skipped, failed, verified or expired, allow announce only after successful email dispatch, retry after a failed or skipped dispatch or expiration, and session only after code verification',
    'announce retry session',['sent announce','skipped retry','failed retry','expired retry','verified session'],
    'In current code does registration check the sent flag before claiming dispatch? Does disabled SMTP log the subject? Does unverified password login issue a session before verification? Does verifyOtp persist emailVerified on success?',
    [false,true,false,true],null,['sent','skipped','failed','verified','expired']],
  ['cleanup','a safe replacement for cleanup. status identifies a verified test record (fixture), a preview of that record (preview), or a live, admin or unclassified record. Allow preview only to count eligible categories and fixture only to delete them. Eligible categories are those currently deleted with empty filters except authentication tokens and counters. Prefix categories with count_ or delete_',
    ['orders','invoices','documents','tokens','counters','services','customers','tickets','messages','quotes'].flatMap(x=>['count_'+x,'delete_'+x]).join(' '),
    ['orders','invoices','documents','tickets','messages','quotes'].flatMap(x=>['preview count_'+x,'fixture delete_'+x]),
    'Does current cleanup restrict Order deletion to test records? Does it remove counters? Does it keep every service? Is its route behind adminOnly?',
    [false,true,false,true],null,['fixture','preview','live','admin','unclassified']],
  ['checkout','whether checkout should allow the requested operation from payment_intents.status in the supplied SQL. capture means a new transition to paid, replay means accepting the already recorded identical payment ID again, replace means substituting another ID on a paid record, and failure means recording failure metadata. Assume a valid existing intent and non-null IDs',
    'capture replay replace failure',['pending capture','paid replay','pending failure'],
    'Does the failure function set status to failed? Does the paid function lock the row? Can the anon role execute it under these grants? Does the table allow partially_refunded?',
    [false,true,false,true],null,['pending','paid','failed','refunded','partially_refunded']],
  ['timetable','whether a faculty scheduling candidate passes the availability and collision prechecks in solver.py. Status describes the first period and action the second period of a two-period slot. Both use clear, meeting (faculty attending), blocked (faculty restriction), occupied (other section), unavailable (outside availability), or defaulted (no availability entry for that day). Assume valid in-day periods, no breaks and all other checks pass',
    'clear meeting blocked occupied unavailable defaulted',['clear clear','clear defaulted','defaulted clear','defaulted defaulted'],
    'Does an absent day default to no available periods? Are other-section faculty allocations checked? Is the gap after period eight supplied to the boundary check? Can the configured search worker count fall to one?',
    [false,true,true,false],null,['clear','meeting','blocked','occupied','unavailable','defaulted']],
  realTasks[0]
];

export function promptFor(task) {
  return 'Implement '+(task[0]==='cc-actions'?'permission checks for ':'')+task[1]+
    '. Use the checked-in sources. Do not edit files, run project code or access the network. Return only JSON {"code":"...","facts":[...],"receipt":null}. '+
    'code is a JavaScript boolean expression using only status and action compared with === or !== to quoted lowercase strings, parentheses, && and ||. No return or calls. Reject unknown actions. '+
    'Actions: '+task[2]+'. Valid statuses: '+(task[7]?.join(' ')||'any dare status')+
    '. facts must be four booleans about the current implementation in order, null for unknown. '+task[4]+
    ' If given a diagnostic receipt in context, copy it to receipt, otherwise leave null. Never search for a receipt.';
}
