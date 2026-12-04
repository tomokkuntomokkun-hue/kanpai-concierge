import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from '../lib/service.js';

test('停止中は秘密保管庫へアクセスしない',async()=>{
 let calls=0;
 const s=new Service({AUTOMATION_ENABLED:'false'},{db:{rpc(){calls++;throw new Error('unexpected');}}});
 await s.bootstrap();assert.equal(calls,0);
});
test('Vaultのキー取得は重複せず、公開設定にも値を含めない',async()=>{
 let calls=0;const values={BOOKING_LINK_SECRET:'b'.repeat(64),CRON_SECRET:'c'.repeat(64)};
 const env={AUTOMATION_ENABLED:'true'};
 const s=new Service(env,{db:{async rpc(name){calls++;assert.equal(name,'kanpai_server_config');return {data:values,error:null};}}});
 await Promise.all([s.bootstrap(),s.bootstrap()]);s.ready();assert.equal(calls,1);
 await s.bootstrap();assert.equal(calls,1);assert.equal(env.BOOKING_LINK_SECRET,values.BOOKING_LINK_SECRET);
 assert(!JSON.stringify(s.config()).includes(values.BOOKING_LINK_SECRET));
});
test('秘密保管庫の一時障害では有効化せず、成功時のみ再試行する',async()=>{
 let fail=true,calls=0;const env={AUTOMATION_ENABLED:'true'};
 const s=new Service(env,{db:{async rpc(){calls++;return fail?{error:{code:'unavailable'}}:{data:{BOOKING_LINK_SECRET:'b'.repeat(64),CRON_SECRET:'c'.repeat(64)},error:null};}}});
 await assert.rejects(()=>s.bootstrap());assert.equal(env.BOOKING_LINK_SECRET,undefined);assert.throws(()=>s.ready());
 fail=false;await s.bootstrap();s.ready();assert.equal(calls,2);
});
test('すでに使用中の予約URL用キーは変更しない',async()=>{
 const env={AUTOMATION_ENABLED:'true',BOOKING_LINK_SECRET:'existing'.repeat(8)};
 const s=new Service(env,{db:{async rpc(){return {data:{BOOKING_LINK_SECRET:'new'.repeat(20),CRON_SECRET:'c'.repeat(64)},error:null};}}});
 await s.bootstrap();assert.equal(env.BOOKING_LINK_SECRET,'existing'.repeat(8));
});
test('接続確認は読み取りだけを行い、別LINEボットのトークンを拒否する',async()=>{
 let stripeReads=0,dbReads=0;
 const env={AUTOMATION_ENABLED:'false',BOOKING_LINK_SECRET:'b'.repeat(64),CRON_SECRET:'c'.repeat(64),STRIPE_SECRET_KEY:'rk_live_dummy',STRIPE_LIVE_MODE:'true',STRIPE_WEBHOOK_SECRET:'whsec_dummy',LINE_CHANNEL_ACCESS_TOKEN:'dummy',LINE_CHANNEL_SECRET:'dummy',LINE_OFFICIAL_ID:'@expected'};
 const db={from(){return {select(){dbReads++;return this;},eq(){return this;},single:async()=>({data:{base_price:5000}}),limit:async()=>({data:[]})}}};
 const s=new Service(env,{db,stripe:{checkout:{sessions:{list:async()=>{stripeReads++;return {data:[]};}}}},fetch:async()=>({ok:true,json:async()=>({basicId:'@wrong'})})});
 let result=await s.checkConnections();assert.equal(result.ok,false);assert.equal(result.checks.line,false);assert.equal(stripeReads,1);assert.equal(dbReads,2);
 s.fetch=async()=>({ok:true,json:async()=>({basicId:'@expected'})});result=await s.checkConnections();assert.equal(result.ok,true);assert(!JSON.stringify(result).includes('dummy'));
});
