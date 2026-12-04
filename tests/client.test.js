import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {JSDOM,VirtualConsole} from 'jsdom';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const client=await readFile(new URL('../automation-client.js',import.meta.url),'utf8');
const base={id:'id',invite_code:'hitoippo-client-test',booking_date:'2027-01-10',time_slot:'17:00',applicant_name:'申込テスト',plan_price:5000,payment_type:'full',user_type:'applicant',partner_agreed:false,automated:true,applicant_documents_ready:true,partner_documents_ready:false,payment:{amount:0,paid:false,all_paid:false,state:'pending_documents'}};
async function setup({booking=base,role='partner',enabled=true,adminDetails=null}={}){
 const requests=[],errors=[],alerts=[];let row=structuredClone(booking);
 const vc=new VirtualConsole();vc.on('jsdomError',error=>errors.push(error.message));
 const dom=new JSDOM(html,{url:'https://kanpai.test/'+(role?'?invite='+base.invite_code+'&role='+role+'&token='+role+'-token':''),runScripts:'dangerously',virtualConsole:vc,beforeParse(w){
  w.scrollTo=()=>{};w.alert=x=>alerts.push(x);Object.defineProperty(w.crypto,'randomUUID',{value:randomUUID});
  w.fetch=async(url,options={})=>{
   const action=new URL(url,'https://kanpai.test').searchParams.get('action');requests.push({action,...options});
   let data;
   if(action==='config')data={enabled,admin:!!adminDetails,ready:true,payments:true,line:false,email:true};
   else if(action==='admin-list')data={bookings:[row],outbox:[],config:{}};
   else if(action==='admin-details')data=adminDetails;
   else if(action==='get')data=row;
   else if(action==='new'){
    row={...row,...JSON.parse(options.body),applicant_documents_ready:false,payment:{...row.payment,amount:5000},role_urls:Object.fromEntries(['applicant','partner','payer'].map(r=>[r,`https://kanpai.test/?invite=${base.invite_code}&role=${r}&token=${r}-token`]))};data=row;
   }else if(action==='uploads')data={license:{path:'license',token:'upload-token'},face:{path:'face',token:'upload-token'}};
   else if(action==='complete'){
    if(role==='partner')row={...row,partner_agreed:true,partner_documents_ready:true,payment:{...row.payment,state:'pending_payment'}};
    else row={...row,applicant_documents_ready:true};data=row;
   }else data={};
   return {ok:true,status:200,json:async()=>data};
  };
  w.supabase={createClient:()=>({from:()=>({select:()=>({eq:()=>({single:async()=>({data:{base_price:5000},error:null})})})}),storage:{from:()=>({uploadToSignedUrl:async()=>({data:{},error:null})})}})};
 }});
 dom.window.eval(client);
 await new Promise(resolve=>dom.window.addEventListener('load',()=>setTimeout(resolve,5)));
 assert.deepEqual(errors,[]);
 return {dom,w:dom.window,el:id=>dom.window.document.getElementById(id),requests,alerts};
}
test('利用者画面: 全額負担の招待者は支払い不要、他の役割の鍵を表示しない',async()=>{
 const {dom,el}=await setup();assert.equal(el('payment-amount').textContent,'0円・支払い不要');assert(el('stripe-pay-btn').classList.contains('hidden'));assert(el('applicant-share-box').classList.contains('hidden'));assert.equal(el('applicant-url-box').value,'');dom.window.close();
});
test('利用者画面: 支払済みではボタンを隠し、未払いとはっきり区別',async()=>{
 const {dom,el}=await setup({booking:{...base,payment_type:'split',partner_agreed:true,partner_documents_ready:true,payment:{amount:2500,paid:true,all_paid:false,state:'pending_payment'}}});
 assert(el('payment-amount').textContent.includes('支払済み'));assert(el('stripe-pay-btn').classList.contains('hidden'));assert(el('payment-verification').textContent.includes('再決済は不要'));dom.window.close();
});
test('利用者画面: 参加同意は同期的にフォーム送信を止め、役割鍵で登録',async()=>{
 const {dom,w,el,requests,alerts}=await setup({booking:{...base,payment_type:'split',payment:{...base.payment,amount:2500}}});
 for(const id of ['partner_id_card_file','partner_face_photo_file'])Object.defineProperty(el(id),'files',{value:[new w.File(['image'],'image.jpg',{type:'image/jpeg'})]});
 for(const id of ['partner_name','partner_phone','partner_email'])el(id).value=id==='partner_email'?'test@example.invalid':'test';
 for(const id of ['partner_check_meeting','partner_check_price','partner_check_terms'])el(id).checked=true;
 const event=new w.Event('submit',{cancelable:true});const promise=w.submitPartnerConsent(event);assert.equal(event.defaultPrevented,true);await promise;
 assert.deepEqual(alerts,[]);const post=requests.find(r=>r.action==='complete');assert.equal(post.headers['X-Booking-Token'],'partner-token');assert.equal(JSON.parse(post.body).agreed,true);assert(!el('stripe-pay-btn').disabled);dom.window.close();
});
test('利用者画面: 新規申込み後は申込者URLを保持し、招待URLを別発行',async()=>{
 const {dom,w,el,requests,alerts}=await setup({role:null,booking:{...base,payment:{...base.payment,amount:5000}}});
 for(const id of ['id_card_file','face_photo_file'])Object.defineProperty(el(id),'files',{value:[new w.File(['image'],'image.jpg',{type:'image/jpeg'})]});
 el('applicant_name').value='申込テスト';el('applicant_email').value='test@example.invalid';el('applicant_phone').value='09000000000';
 const event=new w.Event('submit',{cancelable:true});const promise=w.submitBooking(event);assert.equal(event.defaultPrevented,true);await promise;assert.deepEqual(alerts,[]);
 assert(w.location.search.includes('role=applicant'));assert(el('invite-url-box').value.includes('role=partner'));assert(el('applicant-url-box').value.includes('role=applicant'));
 assert.equal(requests.find(r=>r.action==='uploads').headers['X-Booking-Token'],'applicant-token');dom.window.close();
});
test('管理画面: 一般受付停止中も自分の予約にだけ保存案内付きのLINE連携を表示',async()=>{
 for(const canSelf of [true,false]){
  const {dom,w,el,requests}=await setup({enabled:false,role:null,adminDetails:{payments:[],links:{},documents:{},messages:[],line_roles:[],can_self_line:canSelf}});
  await w.loadAdminBookings();const btn=el('admin-booking-list').querySelector('button');await btn.onclick();
  const panel=el('admin-booking-list').querySelector('.details');assert(panel.textContent.includes('予約とLINEの連携：未連携'));
  assert.equal(!!panel.querySelector('button'),canSelf);
  if(canSelf)assert(panel.textContent.includes('以後公式LINEへ送る文章を運営が確認できる形で予約台帳に保存'));
  assert(requests.find(r=>r.action==='admin-details').headers.Authorization.startsWith('Bearer '));
  assert(!requests.some(r=>r.action==='new' || r.action==='checkout' || r.action==='line-token'));dom.window.close();
 }
});
test('受付停止中は旧公開DBへの登録・招待参照・参加同意へ戻らない',async()=>{
 const {dom,w,requests,alerts,el}=await setup({enabled:false,role:'partner'});
 const before=requests.length;
 await w.submitBooking(new w.Event('submit',{cancelable:true}));
 await w.submitPartnerConsent(new w.Event('submit',{cancelable:true}));
 assert.equal(await w.loadBookingByInvite(base.invite_code),false);
 assert(!requests.slice(before).some(r=>['new','get','complete','uploads'].includes(r.action)));
 assert.equal(alerts.length,2);assert(alerts.every(m=>m.includes('準備中')));
 assert(el('invite-role-guide').textContent.includes('準備中'));dom.window.close();
});
