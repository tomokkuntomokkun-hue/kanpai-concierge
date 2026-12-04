import test from 'node:test';
import assert from 'node:assert/strict';
import {createLineWebhook} from '../lib/line-webhook.js';
import {lineSignature} from '../lib/domain.js';
import {Service} from '../lib/service.js';

const env={WEBHOOKS_ENABLED:'true',AUTOMATION_ENABLED:'false',LINE_CHANNEL_SECRET:'test-secret',LINE_CHANNEL_ACCESS_TOKEN:'test-token',LINE_OFFICIAL_ID:'@test'};
function request(body,signature=lineSignature(Buffer.from(body),env.LINE_CHANNEL_SECRET)) {
  return new Request('https://example.invalid/api/line-webhook',{method:'POST',headers:{'content-type':'application/json','x-line-signature':signature},body});
}
test('LINEの正式な空イベントはバックエンドを一切読み込まず署名確認だけで返す',async()=>{
  let calls=0;
  const handler=createLineWebhook({env,processEvents:async()=>{calls++;throw new Error('Database unavailable');}});
  const body=' { "destination" : "bot", "events" : [] }\n';
  const response=await handler(request(body));
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{received:true});assert.equal(calls,0);
  assert.equal(response.headers.get('cache-control'),'no-store');
});
test('JSONを作り直さず元バイトで署名を確認し、改ざん・無署名を拒否',async()=>{
  let calls=0;const handler=createLineWebhook({env,processEvents:async()=>{calls++;}});
  const body='{"events":[]}';
  assert.equal((await handler(request(body+' ',lineSignature(Buffer.from(body),env.LINE_CHANNEL_SECRET)))).status,400);
  assert.equal((await handler(request(body,''))).status,400);assert.equal(calls,0);
});
test('停止中・GET・不正JSON・イベント識別子なし・大容量は処理しない',async()=>{
  let calls=0;const deps={env,processEvents:async()=>{calls++;}};
  const handler=createLineWebhook(deps);
  assert.equal((await createLineWebhook({...deps,env:{...env,WEBHOOKS_ENABLED:'false'}})(request('{"events":[]}'))).status,503);
  assert.equal((await handler(new Request('https://example.invalid/api/line-webhook'))).status,405);
  for(const body of ['{','null','{}','{"events":[null]}','{"events":[{}]}']) assert.equal((await handler(request(body))).status,400);
  assert.equal((await handler(request('x'.repeat(256*1024+1)))).status,413);assert.equal(calls,0);
});
test('実イベントを保存前に成功扱いせず、失敗を再送できる応答にする',async()=>{
  let finish,entered;const started=new Promise(resolve=>{entered=resolve;});
  const pending=new Promise(resolve=>{finish=resolve;});let acknowledged=false;
  const handler=createLineWebhook({env,processEvents:async events=>{assert.equal(events[0].webhookEventId,'event-1');entered();await pending;}});
  const body='{"events":[{"webhookEventId":"event-1"}]}';
  const result=handler(request(body)).then(r=>{acknowledged=true;return r;});
  await started;assert.equal(acknowledged,false);finish();assert.equal((await result).status,200);
  const failed=createLineWebhook({env,processEvents:async()=>{throw new Error('secret upstream response');}});
  const response=await failed(request(body));assert.equal(response.status,500);assert(!(await response.text()).includes('secret upstream'));
});
test('LINE公式の検証APIは設定済み宛先だけを検査し、秘密や詳細本文を返さない',async()=>{
  const calls=[];let endpoint='https://kanpai-concierge.vercel.app/api/line-webhook';
  const s=new Service(env,{fetch:async(url,init)=>{calls.push({url,init});return {ok:true,status:200,json:async()=>url.endsWith('/endpoint')?{endpoint,active:true}:{success:true,statusCode:200,reason:'OK',detail:'private upstream'}};}});
  let result=await s.testLineWebhook();assert.deepEqual(result,{ok:true,active:true,endpoint_matches:true,self_test:true,secret_format_valid:false,secret_has_outer_whitespace:false,status_code:200,reason:'OK'});
  assert.equal(calls.length,3);assert.equal(calls[2].init.body,'{}');assert(!JSON.stringify(result).includes('test-token'));
  calls.length=0;endpoint='https://different.invalid/';result=await s.testLineWebhook();assert.equal(result.ok,false);assert.equal(result.endpoint_matches,false);assert.equal(calls.length,1);
});
