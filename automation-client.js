// 自動化はサーバーの接続確認後にだけ有効化する。秘密キーはブラウザへ渡さない。
let automationConfig={enabled:false}, automationInit;
let adminSession=null;
function initAutomation() {
  if(!automationInit) automationInit=fetch('/api/automation?action=config',{cache:'no-store'}).then(async r=>{
    if(r.status===404)return;
    if(!r.ok)throw new Error('接続設定を読み込めません。ページを開き直してください。');
    automationConfig=await r.json();
  });
  return automationInit;
}
async function automationRequest(action,payload={},method='POST',admin=false) {
  const params=new URLSearchParams({action});
  const headers={'Content-Type':'application/json'};
  if(admin) headers.Authorization=`Bearer ${adminSession?.access_token || ''}`;
  else if(action!=='new') {
    payload={code:currentBooking?.invite_code || new URLSearchParams(location.search).get('invite'),role:viewerRole,...payload};
    headers['X-Booking-Token']=new URLSearchParams(location.search).get('token') || '';
  }
  if(method==='GET')for(const [k,v] of Object.entries(payload))params.set(k,v);
  const response=await fetch('/api/automation?'+params,{method,headers,cache:'no-store',...(method==='POST'?{body:JSON.stringify(payload)}:{})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error || '処理を完了できませんでした。');
  return data;
}
const originalSubmitBooking=submitBooking,originalSubmitPartner=submitPartnerConsent;
const originalLoadBooking=loadBookingByInvite,originalBookingUrl=bookingUrl;
const originalRenderPayment=renderPaymentPanel,originalOpenStripe=openStripePayment;
const originalOpenAdmin=openAdminModal,originalLoadAdmin=loadAdminBookings,originalPriceUpdate=updateBasePrice;
const originalRenderInvite=renderInviteView,originalPaymentDuty=paymentDuty;

bookingUrl=function(b,role) {
  if(!b.automated)return originalBookingUrl(b,role);
  if(b.role_urls?.[role])return b.role_urls[role];
  return role===viewerRole?location.origin+location.pathname+location.search:'';
};
paymentDuty=function(b,role) {return b.automated && role===viewerRole?b.payment.amount:originalPaymentDuty(b,role);};

submitBooking=async function(event) {
  event.preventDefault();
  await initAutomation();
  if(!automationConfig.enabled)return originalSubmitBooking(event);
  event.preventDefault();
  const btn=document.getElementById('submit-btn');btn.disabled=true;btn.textContent='予約と書類を登録中…';
  try {
    const requestKey='kanpai-pending-request';
    let requestId=sessionStorage.getItem(requestKey);
    if(!requestId){requestId=crypto.randomUUID();sessionStorage.setItem(requestKey,requestId);}
    const payload={request_id:requestId};
    for(const field of ['booking_date','time_slot','applicant_name','applicant_phone','applicant_email','notes'])payload[field]=document.getElementById(field).value;
    for(const field of ['user_type','payment_type','meeting_method'])payload[field]=document.querySelector(`input[name="${field}"]:checked`).value;
    const id=document.getElementById('id_card_file').files[0],face=document.getElementById('face_photo_file').files[0];
    if(!id || !face)throw new Error('運転免許証と顔写真の両方を選択してください。');
    const b=await automationRequest('new',payload);
    currentBooking=b;viewerRole='applicant';
    history.replaceState(null,'',b.role_urls.applicant);
    renderInviteView(b);switchView('invite');
    if(!b.applicant_documents_ready)await uploadAutomationDocuments(id,face);
    currentBooking=await automationRequest('complete',{});
    sessionStorage.removeItem(requestKey);renderInviteView(currentBooking);
  } catch(error){alert(error.message);if(currentBooking?.automated)renderInviteView(currentBooking);}
  finally {btn.disabled=false;btn.textContent='書類を提出して予約を仮登録し、招待リンクを発行する';}
};

async function prepareVerificationImage(file) {
  if(['image/jpeg','image/png','image/webp'].includes(file.type) && file.size<=6*1024*1024)return file;
  if(!file.type.startsWith('image/'))throw new Error('本人確認画像を選択してください。');
  const url=URL.createObjectURL(file);
  try {
    const image=new Image();image.src=url;await image.decode();
    const scale=Math.min(1,1800/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.85));
    if(!blob || blob.size>6*1024*1024)throw new Error('画像サイズを小さくしてください。');
    return new File([blob],'verification.jpg',{type:'image/jpeg'});
  }catch(error){throw new Error('この画像を読み込めませんでした。JPEG・PNG形式の写真を選んでください。');}
  finally{URL.revokeObjectURL(url);}
}
async function uploadAutomationDocuments(id,face) {
  const signed=await automationRequest('uploads');
  for(const [label,file]of [['license',id],['face',face]]) {
    const image=await prepareVerificationImage(file),target=signed[label];
    const {error}=await db.storage.from(STORAGE_BUCKET).uploadToSignedUrl(target.path,target.token,image,{contentType:image.type,upsert:true});
    if(error)throw new Error('画像を送信できませんでした。再度お試しください。');
  }
}
submitPartnerConsent=async function(event) {
  event.preventDefault();
  await initAutomation();
  if(!automationConfig.enabled)return originalSubmitPartner(event);
  event.preventDefault();
  if(viewerRole!=='partner')return;
  const btn=document.getElementById('partner-submit-btn');btn.disabled=true;
  try {
    const id=document.getElementById('partner_id_card_file').files[0],face=document.getElementById('partner_face_photo_file').files[0];
    if(!id || !face)throw new Error('運転免許証と顔写真の両方を選択してください。');
    if(!['partner_check_meeting','partner_check_price','partner_check_terms'].every(id=>document.getElementById(id).checked))throw new Error('料金・待ち合わせ方法・規約への同意を確認してください。');
    await uploadAutomationDocuments(id,face);
    currentBooking=await automationRequest('complete',{partner_name:document.getElementById('partner_name').value,partner_phone:document.getElementById('partner_phone').value,partner_email:document.getElementById('partner_email').value,agreed:true});
    renderInviteView(currentBooking);
  }catch(error){alert(error.message);}finally{btn.disabled=false;}
};
loadBookingByInvite=async function(code) {
  await initAutomation();
  if(!automationConfig.enabled)return originalLoadBooking(code);
  try {
    currentBooking=await automationRequest('get',{code,role:viewerRole},'GET');renderInviteView(currentBooking);switchView('invite');return true;
  }catch(error){
    if(!currentBooking){
      document.getElementById('invite-role-title').textContent='予約URLを確認してください';
      document.getElementById('invite-role-badge').textContent='予約を表示できません';
      document.getElementById('invite-role-guide').textContent=error.message;
      document.getElementById('payment-panel').classList.add('hidden');
    }
    return false;
  }
};
renderInviteView=function(b) {
  originalRenderInvite(b);
  if(!b.automated)return;
  const state=b.payment.state;
  const summaryStatus=document.querySelector('#invite-summary p:last-child');
  if(summaryStatus)summaryStatus.textContent='予約状況：'+(state==='confirmed'?'双方の参加手続き・必要なお支払いの確認が完了':state==='cancelled'?'キャンセル済み':state==='pending_documents'?'双方の書類提出・参加同意待ち':'必要なお支払い待ち');
  const box=document.getElementById('invite-role-guide');
  const status=document.createElement('p');status.className='text-sm font-bold text-emerald-300';
  status.textContent=state==='confirmed'?'双方の参加手続き・必要なお支払いの確認が完了しました。':state==='cancelled'?'この予約はキャンセル済みです。':state==='pending_documents'?'双方の書類提出・参加同意をお待ちください。':'参加手続き受付済み。必要なお支払いをお待ちください。';box.append(status);
  if(viewerRole==='applicant' && !b.applicant_documents_ready) {
    const form=document.createElement('form');form.className='space-y-3 rounded-xl border border-white/20 p-3';
    form.innerHTML='<p class="text-sm font-bold">あなたの書類提出を再開</p><label class="block text-xs">運転免許証<input type="file" name="license" accept="image/*" required class="block w-full mt-2"></label><label class="block text-xs">顔写真<input type="file" name="face" accept="image/*" required class="block w-full mt-2"></label><button class="gold-btn rounded-xl p-3 text-sm" type="submit">書類を提出して仮申込みを完了する</button>';
    form.onsubmit=async event=>{event.preventDefault();const btn=form.querySelector('button');btn.disabled=true;try{await uploadAutomationDocuments(form.elements.license.files[0],form.elements.face.files[0]);currentBooking=await automationRequest('complete');renderInviteView(currentBooking);}catch(error){alert(error.message);}finally{btn.disabled=false;}};
    box.append(form);
  }
  if(automationConfig.line){
    const line=document.createElement('div');line.className='space-y-2 border-t border-white/10 pt-3';
    const p=document.createElement('p');p.className='text-xs';p.textContent='公式LINEと連携すると、この予約の通知を受け取れます。公式LINEへの個別メッセージは運営が確認できる形で保存します。グループ会話はお二人それぞれの同意後に保存します。';
    const button=document.createElement('button');button.type='button';button.className='gold-btn rounded-xl p-3 text-sm font-bold';button.textContent='案内を確認してLINEと連携';
    button.onclick=async()=>{button.disabled=true;try{const data=await automationRequest('line-token');location.assign(data.url);}catch(error){alert(error.message);}finally{button.disabled=false;}};
    line.append(p,button);
    if(viewerRole!=='payer'){const guide=document.createElement('p');guide.className='text-xs';guide.textContent=`お二人の会話も連携する場合：予約用グループへ公式LINEを招待し「予約連携 ${b.invite_code}」と送信。お二人それぞれが「会話保存に同意」と送ると記録を開始します。「会話保存を停止」で停止できます。`;line.append(guide);}
    box.append(line);
  }
};
renderPaymentPanel=function() {
  if(!currentBooking?.automated)return originalRenderPayment();
  const b=currentBooking,p=b.payment,btn=document.getElementById('stripe-pay-btn');
  document.getElementById('payment-amount').textContent=p.amount===0?'0円・支払い不要':yen(p.amount)+(p.paid?'（支払済み）':'（未払い）');
  document.getElementById('payment-verification').textContent=p.all_paid?'必要なお支払いをすべて確認しました。':p.paid?'あなたの負担分の支払いを確認しました。再決済は不要です。':'支払い結果は自動で確認・反映します。';
  document.getElementById('stripe-guide-text').textContent=p.state==='cancelled'?'この予約はキャンセル済みです。':p.amount===0?'あなたのサービス料金の決済は不要です。':p.paid?'この負担分の再決済は不要です。':p.state==='pending_documents'?'双方の書類提出・参加同意の完了後にお支払いできます。':automationConfig.payments?`あなたの負担分${yen(p.amount)}をカードでお支払いください。`:'カード決済の接続設定中です。運営にお問い合わせください。';
  btn.classList.toggle('hidden',p.amount===0 || p.paid || p.state==='cancelled');btn.disabled=p.state==='cancelled' || p.state==='pending_documents' || p.paid || !automationConfig.payments;
  btn.textContent=p.state==='pending_documents'?'双方の参加手続き完了待ち':`私の負担分 ${yen(p.amount)}をカードで支払う`;
  document.getElementById('stripe-retry-btn').classList.add('hidden');
};
openStripePayment=async function() {
  if(!currentBooking?.automated)return originalOpenStripe();
  const btn=document.getElementById('stripe-pay-btn');if(btn.disabled)return;btn.disabled=true;
  try{const result=await automationRequest('checkout');location.assign(result.url);}catch(error){alert(error.message);await refreshCurrentBooking();}finally{btn.disabled=false;}
};

openAdminModal=async function() {
  await initAutomation();if(!automationConfig.enabled && !automationConfig.admin)return originalOpenAdmin();
  const {data}=await db.auth.getSession();adminSession=data.session;
  if(!adminSession){
    const email=prompt('管理者のメールアドレスを入力してください。ログイン用リンクを送ります。');if(!email)return;
    const {error}=await db.auth.signInWithOtp({email,options:{shouldCreateUser:false,emailRedirectTo:location.origin+'/?admin=1'}});
    alert(error?'ログインメールを送れませんでした。管理者の登録を確認してください。':'メールに届くログインリンクを開いてから、管理者ボタンを押してください。');return;
  }
  try{await automationRequest('admin-list',{},'GET',true);document.getElementById('admin-modal').classList.remove('hidden');await loadAdminBookings();}catch(error){alert(error.message);}
};
loadAdminBookings=async function() {
  if(!automationConfig.enabled && !automationConfig.admin)return originalLoadAdmin();
  const list=document.getElementById('admin-booking-list');list.textContent='読み込み中…';
  try {
    const data=await automationRequest('admin-list',{},'GET',true);list.replaceChildren();
    const info=document.createElement('p');info.textContent=`決済自動確認：${!data.config.enabled?'準備中':data.config.payments?'設定済み':'未接続'} ／ メール通知：${data.config.email?'接続済み':'未接続'} ／ LINE：${data.config.line?'接続済み':'未接続'} ／ 未送信通知：${data.outbox.length}件`;list.append(info);
    for(const b of data.bookings){
      const card=document.createElement('div');card.className='bg-[#121215] border border-white/10 rounded-xl p-4 space-y-3';
      const title=document.createElement('p');title.textContent=`${b.booking_date} ${b.time_slot} ／ ${b.applicant_name} 様 ／ ${b.invite_code}`;
      const btn=document.createElement('button');btn.textContent='支払い・書類・LINE会話・専用URLを確認';btn.className='text-[#D4AF37] underline';
      btn.onclick=async()=>{btn.disabled=true;try{const detail=await automationRequest('admin-details',{code:b.invite_code},'GET',true);let panel=card.querySelector('.details');if(panel)panel.remove();panel=document.createElement('div');panel.className='details space-y-2';
        const status=document.createElement('p');status.textContent='支払い記録：'+(detail.payments.map(p=>p.due_key+' '+yen(p.amount)+' '+(p.state==='paid'?'確認済み':'要確認')).join(' ／ ') || 'まだありません');panel.append(status);
        const roles=detail.line_roles || [],roleNames={applicant:'申込者',partner:'参加者',payer:'支払担当者'};
        const lineState=document.createElement('p');lineState.textContent='予約とLINEの連携：'+(roles.map(role=>roleNames[role] || role).join('・') || '未連携');panel.append(lineState);
        if(detail.can_self_line && !roles.includes('applicant')) {
          const disclosure=document.createElement('p');disclosure.className='text-sm';disclosure.textContent='ご自身の予約を公式LINEにつなぎます。LINEで連携メッセージを送信すると、以後公式LINEへ送る文章を運営が確認できる形で予約台帳に保存します。グループ会話には双方の同意が必要です。';panel.append(disclosure);
          const connect=document.createElement('button');connect.type='button';connect.className='gold-btn rounded-xl p-3 text-sm font-bold';connect.textContent='案内を確認して自分の予約をLINEと連携';
          connect.onclick=async()=>{connect.disabled=true;try{const result=await automationRequest('admin-line-token',{code:b.invite_code},'POST',true);location.assign(result.url);}catch(error){alert(error.message);}finally{connect.disabled=false;}};panel.append(connect);
        }
        for(const [role,url]of Object.entries(detail.links)){const input=document.createElement('input');input.readOnly=true;input.value=url;input.className='w-full bg-black rounded p-2 text-xs';const label=document.createElement('label');label.textContent=role==='applicant'?'申込者用URL':role==='partner'?'参加者用URL':'支払担当者用URL';label.append(input);panel.append(label);}
        for(const [name,url]of Object.entries(detail.documents)){const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.className='block underline text-[#D4AF37]';link.textContent=name.includes('partner')?'参加者の'+(name.includes('card')?'免許証':'顔写真'):'申込者の'+(name.includes('card')?'免許証':'顔写真');panel.append(link);}
        const heading=document.createElement('p');heading.textContent='同意後に受信したLINE会話（最大300件）';panel.append(heading);
        for(const message of detail.messages){const p=document.createElement('p');p.textContent=`${message.received_at} ${message.role==='applicant'?'申込者':message.role==='partner'?'参加者':'支払担当者'}：${message.unsent_at?'送信取消':message.body}`;panel.append(p);}card.append(panel);
      }catch(error){alert(error.message);}finally{btn.disabled=false;}};
      card.append(title,btn);list.append(card);
    }
  }catch(error){list.textContent=error.message;}
};
updateBasePrice=async function() {
  if(!automationConfig.enabled && !automationConfig.admin)return originalPriceUpdate();
  const price=Number(document.getElementById('admin-price-input').value);
  try{await automationRequest('admin-price',{price},'POST',true);applyPriceUI(price);alert('新規予約の料金を更新しました。決済金額にも自動で反映します。既存予約の料金は予約時の金額です。');}catch(error){alert(error.message);}
};
// 決済から戻った画面や再表示時に、支払い記録をサーバーから読み直す。
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible' && automationConfig.enabled && currentBooking?.automated)refreshCurrentBooking();});
setInterval(()=>{
  if(document.visibilityState==='visible' && automationConfig.enabled && currentBooking?.automated && currentBooking.payment.state==='pending_payment')refreshCurrentBooking();
},10000);
