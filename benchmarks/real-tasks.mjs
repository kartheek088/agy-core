// Fixed answer keys kept outside the two source snapshots.
const groups = {
  fast: ['edit','debug'],
  balanced: ['feature','ui','creative','game','motion'],
  deep: ['architecture','audit','review','ai','fullstack'],
  cowork: ['research','document','analysis','project']
};
export const realTasks = [
  ['cc-actions',
    'whether Dashboard.jsx or Admin.jsx shows a button for action at status AND SQL permits it for that button’s role. Assume proper ownership, permissions and valid proof. Use withdraw for withdraw_dare, respond_dare action values for receivers and moderate_dare target statuses for staff',
    'withdraw accept decline submit delivered rejected completed changes_requested',
    ['pending_approval withdraw','delivered accept','delivered decline','accepted submit','changes_requested submit',
      'pending_approval delivered','pending_approval rejected','submitted completed','submitted changes_requested'],
    'At changes_requested does SQL permit withdrawal? Does Dashboard show Withdraw there? Does Admin have a dedicated changes_requested tab? Does requesting changes notify the giver in SQL?',
    [true,false,false,true],'cc-snapshot'],
  ['core-routing',
    'whether the route adapter in tools.mjs returns the property named by action. Follow route.mjs with intent=status, knownPaths=true, files=1, depth=0, outputs=1, independent=2, no risks and default profile. The first four actions test mode equality, skill means non-null skill, reviewer means review other than as-needed, delegate means positive delegation.agents. Consider all intents except visual-audit',
    'fast balanced deep cowork skill reviewer delegate',
    Object.entries(groups).flatMap(([mode,intents])=>intents.flatMap(intent=>[
      intent+' '+mode,...(intent==='edit'?[]:[intent+' skill']),...(mode==='deep'?[intent+' reviewer']:[])
    ])),
    'Does the adapter enable orchestration? Does fast debug keep a skill? Does the adapter enable a native reviewer? With orchestration enabled instead, would direct route delegate for research under these inputs?',
    [false,true,false,true],'core-snapshot',Object.values(groups).flat()]
];
