import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from '../lib/service.js';
import {memoryDb} from './helpers.js';

test('Checkout: 全額負担の申込者と家族が同じSessionを使い、税・通貨で表示額を増やさない',async()=>{
 const code='hitoippo-checkout001',db=memoryDb({kanpai_checkout:[{booking_code:code,due_key:'sponsor',version:1}]});
 db.rpc=async()=>({data:{version:1},error:null});
 let created=0,parameters;
 const session={id:'cs_1',url:'https://checkout.stripe.com/test',status:'open',payment_status:'unpaid',expires_at:Math.floor(Date.now()/1000)+3600};
 const stripe={checkout:{sessions:{create:async p=>{created++;parameters=p;return session},retrieve:async()=>session}}};
 const service=new Service({BOOKING_LINK_SECRET:'a'.repeat(32),STRIPE_WEBHOOK_SECRET:'test'},{db,stripe});
 const ctx={b:{invite_code:code,user_type:'guardian',payment_type:'guardian',plan_price:5000,booking_date:'2027-01-01',time_slot:'17:00',partner_agreed:true},m:{applicant_documents_ready:true,partner_documents_ready:true},p:[],role:'applicant'};
 const first=await service.checkout(ctx),second=await service.checkout({...ctx,role:'payer'});
 assert.equal(created,1);assert.equal(first.url,second.url);assert.equal(parameters.line_items[0].price_data.unit_amount,5000);
 assert.equal(parameters.line_items[0].price_data.tax_behavior,'inclusive');assert.equal(parameters.line_items[0].price_data.currency,'jpy');
 assert.equal(parameters.adaptive_pricing.enabled,false);assert(!('payment_method_types' in parameters));
 assert.match(parameters.integration_identifier,/^kanpai_booking_[a-z]{8}$/);
 assert(parameters.success_url.includes('role=payer'));assert.equal(parameters.metadata.due_key,'sponsor');
});
test('Checkout: 非同期決済が失敗する前は新たな決済を作成しない',async()=>{
 const code='hitoippo-checkout002',db=memoryDb({kanpai_checkout:[{booking_code:code,due_key:'applicant',version:1,stripe_session_id:'cs_unpaid',url:'old-url'}]});
 let created=0;const stripe={checkout:{sessions:{retrieve:async()=>({status:'complete',payment_status:'unpaid'}),create:async()=>{created++;}}}};
 const service=new Service({BOOKING_LINK_SECRET:'a'.repeat(32),STRIPE_WEBHOOK_SECRET:'test'},{db,stripe});
 const ctx={b:{invite_code:code,user_type:'applicant',payment_type:'split',plan_price:5000,partner_agreed:true},m:{applicant_documents_ready:true,partner_documents_ready:true},p:[],role:'applicant'};
 await assert.rejects(service.checkout(ctx),/決済結果を確認中/);assert.equal(created,0);
});
