import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import Stripe from 'stripe';
import {createHandler} from '../api/automation.js';
import {lineSignature} from '../lib/domain.js';
import {Service} from '../lib/service.js';

async function call(service,action,body='',headers={},method='POST'){
 const req=Readable.from([Buffer.from(body)]);Object.assign(req,{url:'/api/automation?action='+action,method,headers});
 let result;const res={setHeader(){},end(value){result={status:this.statusCode,data:JSON.parse(value)}}};
 await createHandler(service)(req,res);return result;
}
test('Webhook: Stripeの正しい署名だけを受け付け、未入金・別モードを拒否',async()=>{
 const stripe=new Stripe('sk_test_not_real'),secret='whsec_test_secret';let processed=0,dbWrites=0;
 const service={env:{STRIPE_WEBHOOK_SECRET:secret,STRIPE_LIVE_MODE:'false'},stripe,ready(){},result:async p=>p,rpc:()=>true,db:{rpc:async()=>true,from:()=>({update:()=>({eq:async()=>{dbWrites++;}})})},recordSession:async()=>{processed++;}};
 const event={id:'evt_1',type:'checkout.session.completed',livemode:false,data:{object:{id:'cs_1',payment_status:'unpaid',metadata:{booking_code:'code'}}}};
 let body=JSON.stringify(event);
 let signature=stripe.webhooks.generateTestHeaderString({payload:body,secret});
 assert.equal((await call(service,'stripe-webhook',body,{'stripe-signature':signature})).status,200);assert.equal(processed,0);
 assert.equal((await call(service,'stripe-webhook',body+' ',{'stripe-signature':signature})).status,400);
 event.livemode=true;body=JSON.stringify(event);signature=stripe.webhooks.generateTestHeaderString({payload:body,secret});
 assert.equal((await call(service,'stripe-webhook',body,{'stripe-signature':signature})).status,400);assert.equal(processed,0);
});
test('Webhook: LINEの改ざん・未署名を拒否、空イベントの検証は成功',async()=>{
 const service={ready(){},env:{LINE_CHANNEL_SECRET:'secret'},config:()=>({line:true})};const body='{"events":[]}';
 assert.equal((await call(service,'line-webhook',body,{'x-line-signature':lineSignature(Buffer.from(body),'secret')})).status,200);
 assert.equal((await call(service,'line-webhook',body,{'x-line-signature':'forged'})).status,400);
});
test('定期処理は共有秘密で保護、無認証では削除を実行しない',async()=>{
 let calls=0;const service={ready(){},env:{CRON_SECRET:'cron-secret'},jobs:async()=>{calls++;return {failed:0}}};
 assert.equal((await call(service,'jobs','',{},'GET')).status,401);assert.equal(calls,0);
 assert.equal((await call(service,'jobs','',{authorization:'Bearer cron-secret'},'GET')).status,200);assert.equal(calls,1);
});
test('公開設定に秘密値を含めず、未接続では自動化を有効にしない',async()=>{
 const service=new Service({AUTOMATION_ENABLED:'false',BOOKING_LINK_SECRET:'super-secret'.repeat(4)});
 const response=await call(service,'config','',{},'GET');assert.equal(response.data.enabled,false);assert(!JSON.stringify(response).includes('super-secret'));
});
test('停止中の接続確認も秘密キーが必須で、予約処理へ進まない',async()=>{
 let reads=0;
 const service={env:{AUTOMATION_ENABLED:'false',CRON_SECRET:'a'.repeat(64)},bootstrap:async()=>{},ready(){throw new Error('must not run');},checkConnections:async()=>{reads++;return {ok:true,checks:{database:true,vault:true,stripe:true,line:true}};}};
 assert.equal((await call(service,'jobs&mode=verify','',{},'GET')).status,401);assert.equal(reads,0);
 const result=await call(service,'jobs&mode=verify','',{authorization:'Bearer '+service.env.CRON_SECRET},'GET');
 assert.equal(result.status,200);assert.equal(result.data.ok,true);assert.equal(reads,1);assert.equal(service.env.AUTOMATION_ENABLED,'false');
});
