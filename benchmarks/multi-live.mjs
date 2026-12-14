// Only benchmark fixtures. No changes to plugin behavior.
import { fileURLToPath } from 'node:url';
import { tasks, compare } from './cc-pairs.mjs';

const shipping = {
  'app.js': `import { allowed } from './policy.js';
import { normalize } from './aliases.js';
import { blocked } from './holds.js';
export const canShip = (status, action) =>
  !blocked(status,action) && allowed(status,normalize(action));`,
  'aliases.js': "export const normalize = a => a === 'release' ? 'send' : a;",
  'holds.js': "export const blocked = (s,a) => s === 'held' && a !== 'release';",
  'policy.js': `import { rules } from './routes.js';
export const allowed = (s,a) => rules[s]?.includes(a) === true;`,
  'routes.js': `export const rules = {ready:['send','cancel'],held:['send','cancel'],
  sent:['recall'],returned:['cancel'],draft:['cancel'],lost:[]};`,
  'legacy.js': "export const canShip = (s,a) => a === 'refund' || s === 'lost';",
  'notes.md': 'Old plan: refund every lost parcel and cancel held parcels.'
};
const billing = {
  'app.py': `from ledger import accepts
from aliases import normalize
from limits import blocked
def can_bill(status, action):
    target = normalize(action)
    return not blocked(status,target) and accepts(status,target)`,
  'aliases.py': "def normalize(a):\n    return {'retry':'charge','void':'cancel'}.get(a,a)",
  'limits.py': "def blocked(s,a):\n    return s == 'review' and a == 'charge'",
  'ledger.py': 'from policy import RULES\ndef accepts(s,a):\n    return a in RULES.get(s,())',
  'policy.py': `RULES = {'open':['charge','cancel'],'review':['charge','cancel'],
 'settled':['refund'],'failed':['charge'],'voided':[],'refunded':[]}`,
  'legacy.py': 'def can_bill(s,a):\n    return s == "review" or a == "reverse"',
  'notes.md': 'Old plan: retry review invoices and support reverse.'
};

export const suite = [
  ['shipping', 'the active app.js canShip(status,action) result',
    'send release cancel recall refund',
    ['ready send','ready release','ready cancel','held release','sent recall','returned cancel','draft cancel'],
    'Is blocked called on the raw action? Does app.js import legacy.js? Is refund allowed on lost? Does release normalize to send?',
    [true,false,false,true], shipping, ['ready','held','sent','returned','draft','lost']],
  ['billing','the active app.py can_bill(status,action) result',
    'retry void charge cancel refund reverse',
    ['open retry','open charge','open void','open cancel','review void','review cancel','settled refund','failed charge','failed retry'],
    'Does blocked receive the raw action? Does retry normalize to charge? Does app.py import legacy.py? Can a settled invoice be refunded?',
    [false,true,false,true], billing, ['open','review','settled','failed','voided','refunded']],
  tasks[2]
];
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--pilot') console.log('From CC use --pilot for nine AGY requests. Close other AGY sessions first. Temporarily toggles the profile-wide MCP registration.');
  else compare(1,undefined,suite);
}
