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
