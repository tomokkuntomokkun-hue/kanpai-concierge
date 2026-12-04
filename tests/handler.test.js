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
test('Webhookだけ有効な準備状態でも一般予約は開放せず、LINEの署名は必須',async()=>{
 const service=new Service({AUTOMATION_ENABLED:'false',WEBHOOKS_ENABLED:'true',BOOKING_LINK_SECRET:'b'.repeat(64),CRON_SECRET:'c'.repeat(64),LINE_CHANNEL_SECRET:'secret',LINE_CHANNEL_ACCESS_TOKEN:'dummy',LINE_OFFICIAL_ID:'@dummy'},{db:{}});
 const body='{"events":[]}';
 assert.equal((await call(service,'line-webhook',body,{'x-line-signature':lineSignature(Buffer.from(body),'secret')})).status,200);
 assert.equal((await call(service,'line-webhook',body,{'x-line-signature':'wrong'})).status,400);
 assert.equal((await call(service,'new','{}',{'content-type':'application/json'})).status,503);
});
test('準備中の管理画面も、確認済み管理者以外へは公開しない',async()=>{
 const service=new Service({AUTOMATION_ENABLED:'false',BOOKING_LINK_SECRET:'b'.repeat(64),CRON_SECRET:'c'.repeat(64),ADMIN_EMAIL:'owner@example.invalid'},{db:{auth:{getUser:async()=>({data:{user:null},error:{message:'invalid'}})}}});
 assert.equal((await call(service,'admin-list','',{},'GET')).status,403);
});
test('準備中でも確認済みの指定管理者だけを許可する',async()=>{
 let user={email:'owner@example.invalid',email_confirmed_at:'2026-12-04'};
 const service=new Service({AUTOMATION_ENABLED:'false',BOOKING_LINK_SECRET:'b'.repeat(64),ADMIN_EMAIL:'owner@example.invalid'},{db:{auth:{getUser:async()=>({data:{user},error:null})}}});
 await service.admin('verified-by-provider');
 user={email:'other@example.invalid',email_confirmed_at:'2026-12-04'};await assert.rejects(()=>service.admin('other'));
 user={email:'owner@example.invalid',email_confirmed_at:null};await assert.rejects(()=>service.admin('unconfirmed'));
});
test('LINEの公式検証APIを呼べるのは定期処理の認証済みPOSTだけ',async()=>{
 let calls=0;
 const service={env:{CRON_SECRET:'c'.repeat(64)},bootstrap:async()=>{},testLineWebhook:async()=>{calls++;return {ok:true};}};
 assert.equal((await call(service,'jobs&mode=verify-line','',{},'POST')).status,401);
 assert.equal((await call(service,'jobs&mode=verify-line','',{authorization:'Bearer '+service.env.CRON_SECRET},'GET')).status,405);
 assert.equal(calls,0);
 assert.equal((await call(service,'jobs&mode=verify-line','',{authorization:'Bearer '+service.env.CRON_SECRET},'POST')).status,200);assert.equal(calls,1);
});
test('準備中の予約LINE連携は確認済み管理者の自分の予約だけで、受付・決済を開放しない',async()=>{
 let issued=0,email='owner@example.invalid',cancelled=false;
 const service={env:{WEBHOOKS_ENABLED:'true',AUTOMATION_ENABLED:'false'},ready(){},bootstrap:async()=>{},
   admin:async token=>{if(token!=='valid')throw Object.assign(new Error('denied'),{status:403});return {email:'owner@example.invalid'};},
   get:async()=>({b:{invite_code:'hitoippo-owner1',applicant_email:email},m:{cancelled_at:cancelled?'now':null,retention_at:'2099-01-01'},p:[]}),
   lineNonce:async ctx=>{assert.equal(ctx.role,'applicant');issued++;return {url:'https://line.me/test'};}};
 const body=JSON.stringify({code:'hitoippo-owner1',role:'payer'}),headers={'content-type':'application/json',authorization:'Bearer valid'};
 assert.equal((await call(service,'admin-line-token',body,{'content-type':'application/json'})).status,403);assert.equal(issued,0);
 assert.equal((await call(service,'admin-line-token',body,headers)).status,200);assert.equal(issued,1);
 email='other@example.invalid';assert.equal((await call(service,'admin-line-token',body,headers)).status,403);assert.equal(issued,1);
 email='owner@example.invalid';cancelled=true;assert.equal((await call(service,'admin-line-token',body,headers)).status,409);assert.equal(issued,1);
 assert.equal(service.env.AUTOMATION_ENABLED,'false');
});
