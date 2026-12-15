import test from 'node:test';
import assert from 'node:assert/strict';
import { prefetch, comparePair } from '../benchmarks/prefetch-pair.mjs';
import { suite } from '../benchmarks/multi-live.mjs';
import { question } from '../benchmarks/cc-pairs.mjs';
import { select } from '../scripts/pre-invocation.mjs';

for (const task of suite.slice(0,2)) test('prefetch covers all '+task[0]+' sources without answers',async()=>{
  const sample=await prefetch(task);
  assert.deepEqual(JSON.parse(sample.context),task[6]);
  assert.ok(sample.bytes<=4096);
  const pair=comparePair(task,sample,(mode,prompt,grade,files)=>{
    assert.equal(select(prompt),select(question(task)));
    assert.equal(files,task[6]);
    assert.equal(prompt.includes(sample.context),mode==='prefetched');
    return {mode,tokens:mode==='natural'?100:80,...grade('{}')};
  });
  assert.equal(pair.tokenDelta,-20);
  assert.equal(pair.bothCorrect,false);
  assert.equal(pair.rows.reduce((n,r)=>n+r.localBatchCalls,0),1);
  assert.ok(!JSON.stringify(pair).includes('legacy.'));
});
test('no arbitrary repository input',async()=>assert.rejects(prefetch(suite[2])));
