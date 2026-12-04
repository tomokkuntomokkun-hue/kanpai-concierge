import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from '../lib/service.js';
import {memoryDb} from './helpers.js';

test('通知: 失敗を送信済みにせず、同じ冪等キーで再送。成功後の重複送信なし',async()=>{
 const code='hitoippo-emailtest',id='00000000-0000-4000-8000-000000000001';
 const db=memoryDb({kanpai_outbox:[{id,booking_code:code,kind:'booking_created',recipient_role:'applicant',channel:'email',attempts:0,sent_at:null,created_at:new Date().toISOString()}],bookings:[{invite_code:code,applicant_name:'テスト',applicant_email:'test@example.invalid',booking_date:'2027-01-01',time_slot:'17:00'}],kanpai_meta:[{booking_code:code}]});
 db.rpc=async()=>({data:true,error:null});let fail=true;const requests=[];
 const s=new Service({BOOKING_LINK_SECRET:'a'.repeat(32),RESEND_API_KEY:'test',MAIL_FROM:'info@example.invalid'},{db,fetch:async(url,options)=>{requests.push({url,...options});return {ok:!fail}}});
 await s.flush(code);assert.equal(db.tables.kanpai_outbox[0].sent_at,null);assert.equal(db.tables.kanpai_outbox[0].last_error,'delivery_failed');
 fail=false;await s.flush(code);assert(db.tables.kanpai_outbox[0].sent_at);await s.flush(code);assert.equal(requests.length,2);
 assert.equal(requests[0].headers['Idempotency-Key'],id);assert.equal(requests[1].headers['Idempotency-Key'],id);
 const message=JSON.parse(requests[1].body);assert.deepEqual(message.to,['test@example.invalid']);assert(message.text.includes('role=partner'));assert(message.text.includes('token='));assert.equal(message.from,'info@example.invalid');
});
test('LINEのみ: 未接続メールと不要な支払担当者への通知は作成しない',async()=>{
 const code='hitoippo-linemode',db=memoryDb({bookings:[{invite_code:code,payment_type:'full',user_type:'applicant'}]});
 const service=new Service({LINE_CHANNEL_SECRET:'test',LINE_CHANNEL_ACCESS_TOKEN:'test',LINE_OFFICIAL_ID:'@test'},{db});
 await service.queue(code,'booking_confirmed',['applicant','partner','payer']);
 assert.deepEqual(db.tables.kanpai_outbox.map(r=>[r.channel,r.recipient_role]),[['line','applicant'],['line','partner']]);
 db.tables.bookings[0].payment_type='guardian';db.tables.bookings[0].user_type='guardian';
 await service.queue(code,'payment_sponsor',['payer']);
 assert.equal(db.tables.kanpai_outbox.find(r=>r.kind==='payment_sponsor').recipient_role,'applicant');
});
test('LINE通知: 後からの連携待ちで再試行回数を消費せず、連携後は同じキーで送信',async()=>{
 const code='hitoippo-linewait',id='00000000-0000-4000-8000-000000000002';
 const db=memoryDb({kanpai_outbox:[{id,booking_code:code,kind:'booking_created',recipient_role:'applicant',channel:'line',attempts:0,sent_at:null,created_at:new Date().toISOString()}],bookings:[{invite_code:code,applicant_name:'テスト',payment_type:'full',booking_date:'2027-01-01',time_slot:'17:00'}],kanpai_meta:[{booking_code:code}]});
 let claims=0;db.rpc=async()=>{claims++;return {data:true,error:null};};const requests=[];
 const s=new Service({BOOKING_LINK_SECRET:'b'.repeat(32),LINE_CHANNEL_SECRET:'test',LINE_CHANNEL_ACCESS_TOKEN:'test',LINE_OFFICIAL_ID:'@test'},{db,fetch:async(url,options)=>{requests.push({url,...options});return {ok:true};}});
 for(let i=0;i<12;i++)await s.flush(code);
 assert.equal(claims,0);assert.equal(requests.length,0);assert.equal(db.tables.kanpai_outbox[0].last_error,'line_not_linked');
 await s.flush();assert.equal(claims,0);
 db.tables.kanpai_line_links.push({booking_code:code,role:'applicant',user_id:'test-user',revoked_at:null});
 await s.flush(code);await s.flush(code);assert.equal(requests.length,1);assert.equal(requests[0].headers['X-Line-Retry-Key'],id);
 const body=JSON.parse(requests[0].body);assert.equal(body.to,'test-user');assert(body.messages[0].text.includes('このメッセージ・専用URL'));assert(db.tables.kanpai_outbox[0].sent_at);
});
