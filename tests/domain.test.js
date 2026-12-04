import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentState, obligations, roleToken, equalSecret, retentionDeadline, validateBooking, publicBooking, lineSignature } from '../lib/domain.js';
const base={id:'id',invite_code:'hitoippo-test01',plan_price:5000,payment_type:'full',user_type:'applicant',partner_agreed:true,booking_date:'2026-12-20',time_slot:'17:00'};
const docs={applicant_documents_ready:true,partner_documents_ready:true};
for(const type of ['full','split','guardian'])for(const role of ['applicant','partner','payer'])test(`${type}: ${role}の負担と入金確認`,()=>{
 const b={...base,payment_type:type};
 const expected=type==='split'?(role==='payer'?0:2500):type==='full'?(role==='applicant'?5000:0):role==='payer'?5000:0;
 assert.equal(paymentState(b,docs,[],role).amount,expected);
 const payments=Object.entries(obligations(b)).map(([due_key,amount])=>({due_key,amount,currency:'jpy',state:'paid'}));
 const state=paymentState(b,docs,payments,role);assert.equal(state.state,'confirmed');assert.equal(state.paid,expected>0);
});
test('折半は片側の支払いだけで確定しない。奇数価格でも合計一致',()=>{
 const b={...base,payment_type:'split',plan_price:5001};assert.deepEqual(obligations(b),{applicant:2501,partner:2500});
 assert.equal(paymentState(b,docs,[{due_key:'applicant',amount:2501,currency:'jpy',state:'paid'}],'applicant').state,'pending_payment');
});
test('支払額・通貨・書類・キャンセルを検証',()=>{
 for(const row of [{amount:4999,currency:'jpy',state:'paid'},{amount:5000,currency:'usd',state:'paid'},{amount:5000,currency:'jpy',state:'review'}])assert.equal(paymentState(base,docs,[{due_key:'sponsor',...row}],'applicant').all_paid,false);
 const paid=[{due_key:'sponsor',amount:5000,currency:'jpy',state:'paid'}];
 assert.equal(paymentState(base,{...docs,partner_documents_ready:false},paid,'applicant').state,'pending_documents');
 assert.equal(paymentState(base,{...docs,cancelled_at:'now'},paid,'applicant').state,'cancelled');
});
test('役割用URLの鍵は役割・予約ごとに異なり、文字数不足の秘密キーを拒否',()=>{
 const secret='a'.repeat(32),token=roleToken('code','applicant',secret);
 assert(!equalSecret(token,roleToken('code','partner',secret)));assert(!equalSecret(token,roleToken('other','applicant',secret)));
 assert(equalSecret(token,roleToken('code','applicant',secret)));assert(!equalSecret('', ''));assert.throws(()=>roleToken('code','applicant','short'));
});
test('画像の削除対象はサービス終了59日後（日本時間）',()=>{
 assert.equal(retentionDeadline(base),'2027-02-17T08:15:00.000Z');
});
test('料金・ステータス・本人確認パスは申込者が送信しても採用しない',()=>{
 const input={...base,request_id:'00000000-0000-4000-8000-000000000000',meeting_method:'店の前',applicant_name:'申込者',applicant_phone:'09000000000',applicant_email:'example@example.invalid',status:'paid',id_card_url:'other/file'};
 const clean=validateBooking(input,Date.parse('2026-12-01'));assert(!('status'in clean));assert(!('plan_price'in clean));assert(!('id_card_url'in clean));
 assert.throws(()=>validateBooking({...input,time_slot:'02:00'},Date.parse('2026-12-01')));
 assert.throws(()=>validateBooking({...input,booking_date:'2026-02-30'},Date.parse('2026-01-01')));
});
test('参加者への応答に相手の電話・メール・書類パスを含めない',()=>{
 const b={...base,applicant_email:'private@example.invalid',applicant_phone:'private-phone',id_card_url:'secret/path'};
 const view=publicBooking(b,docs,[],'partner');
 const json=JSON.stringify(view);assert(!json.includes('private'));assert(!json.includes('secret/path'));
});
test('LINEの署名は改ざんを検知',()=>{
 assert.notEqual(lineSignature(Buffer.from('{"events":[]}'),'secret'),lineSignature(Buffer.from('{"events":[1]}'),'secret'));
});
