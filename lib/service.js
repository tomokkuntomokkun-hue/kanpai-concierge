import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { randomBytes, randomUUID } from 'node:crypto';
import {assertPreviewIsolation} from './preview.js';
import { ROLES, IMAGE_COLUMNS, HttpError, check, equalSecret, roleToken, obligations, dueKey,
  paymentState, publicBooking, retentionDeadline, validateBooking, safeText, hash, lineSignature } from './domain.js';

export class Service {
  constructor(env = process.env, deps = {}) {
    assertPreviewIsolation(env);
    this.env=env; this.fetch=deps.fetch || fetch;
    this.db=deps.db || (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY ? createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}) : null);
    this.stripe=deps.stripe || (env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY,{maxNetworkRetries:2}) : null);
    this.site=(env.SITE_URL || 'https://kanpai-concierge.vercel.app').replace(/\/$/,'');
  }
  async result(promise) {
    const {data,error}=await promise;
    if(error) {
      if(error.code==='23505') throw new HttpError(409,'予約枠または登録済みデータと重複しています。');
      if(error.code==='55P03') throw new HttpError(409,'処理中です。少し待ってから再確認してください。');
      throw new HttpError(503,'保存先と通信できませんでした。再度お試しください。');
    }
    return data;
  }
  async bootstrap({force=false}={}) {
    if((!force && this.env.AUTOMATION_ENABLED!=='true') || !this.db) return;
    if((this.env.BOOKING_LINK_SECRET || '').length>=32 && (this.env.CRON_SECRET || '').length>=32) return;
    // 値はサーバー権限限定RPCから取得し、公開設定・応答・ログへ渡さない。
    if(!this.bootstrapPromise) this.bootstrapPromise=(async()=>{
      const values=await this.result(this.db.rpc('kanpai_server_config'));
      check(values && ['BOOKING_LINK_SECRET','CRON_SECRET'].every(k=>typeof values[k]==='string' && values[k].length>=32),503,'自動化の秘密設定が未完了です。');
      for(const key of ['BOOKING_LINK_SECRET','CRON_SECRET']) if(!this.env[key]) this.env[key]=values[key];
    })().catch(error=>{this.bootstrapPromise=null;throw error;});
    await this.bootstrapPromise;
  }
  ready({setup=false}={}) { check((setup || this.env.AUTOMATION_ENABLED==='true') && this.db && (this.env.BOOKING_LINK_SECRET || '').length>=32,503,'自動化の接続設定が未完了です。'); }
  config() { return {enabled:this.env.AUTOMATION_ENABLED==='true',admin:!!this.env.ADMIN_EMAIL,ready:!!(this.db && (this.env.BOOKING_LINK_SECRET || '').length>=32),payments:!!(this.stripe && this.env.STRIPE_WEBHOOK_SECRET),email:!!(this.env.RESEND_API_KEY && this.env.MAIL_FROM),line:!!(this.env.LINE_CHANNEL_SECRET && this.env.LINE_CHANNEL_ACCESS_TOKEN && this.env.LINE_OFFICIAL_ID)}; }
  async checkConnections() {
    const checks={database:false,vault:(this.env.BOOKING_LINK_SECRET || '').length>=32 && (this.env.CRON_SECRET || '').length>=32,stripe:false,line:false};
    await Promise.all([
      (async()=>{try {await this.result(this.db.from('service_settings').select('base_price').eq('id',1).single());await this.result(this.db.from('kanpai_meta').select('booking_code').limit(1));checks.database=true;}catch {}})(),
      (async()=>{try {check(this.stripe && this.env.STRIPE_WEBHOOK_SECRET,503,'未設定');const live=this.env.STRIPE_LIVE_MODE==='true';check(live?/^(rk|sk)_live_/.test(this.env.STRIPE_SECRET_KEY || ''):/^(rk|sk)_test_/.test(this.env.STRIPE_SECRET_KEY || ''),503,'モード');await this.stripe.checkout.sessions.list({limit:1});checks.stripe=true;}catch {}})(),
      (async()=>{try {check(this.config().line,503,'未設定');const r=await this.fetch('https://api.line.me/v2/bot/info',{headers:{Authorization:`Bearer ${this.env.LINE_CHANNEL_ACCESS_TOKEN}`}});check(r.ok,503,'未接続');const info=await r.json();checks.line=info.basicId===this.env.LINE_OFFICIAL_ID;}catch {}})()
    ]);
    return {ok:Object.values(checks).every(Boolean),checks};
  }
  async testLineWebhook() {
    check(this.config().line,503,'LINE連携の設定中です。');
    const headers={Authorization:`Bearer ${this.env.LINE_CHANNEL_ACCESS_TOKEN}`,'Content-Type':'application/json'};
    const configured=await this.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint',{headers,signal:AbortSignal.timeout(10000)});
    check(configured.ok,503,'LINEの設定を確認できません。');
    const info=await configured.json();
    const endpointMatches=info.endpoint===this.site+'/api/line-webhook';
    if(!endpointMatches) return {ok:false,active:info.active===true,endpoint_matches:false};
    const probe=' { "events" : [] }\n';
    const local=await this.fetch(this.site+'/api/line-webhook',{method:'POST',headers:{'Content-Type':'application/json','x-line-signature':lineSignature(Buffer.from(probe),this.env.LINE_CHANNEL_SECRET)},body:probe,signal:AbortSignal.timeout(10000)});
    const selfTest=local.status===200;
    // Test the configured endpoint, never a caller-supplied URL. This sends no
    // chat message, creates no charge, and changes no LINE setting.
    const response=await this.fetch('https://api.line.me/v2/bot/channel/webhook/test',{method:'POST',headers,body:'{}',signal:AbortSignal.timeout(15000)});
    check(response.ok,503,'LINEの接続テストを実行できません。');
    const result=await response.json();
    const reason=['OK','COULD_NOT_CONNECT','REQUEST_TIMEOUT','ERROR_STATUS_CODE','UNCLASSIFIED'].includes(result.reason)?result.reason:'UNCLASSIFIED';
    return {ok:result.success===true && result.statusCode===200,active:info.active===true,endpoint_matches:true,self_test:selfTest,secret_format_valid:/^[a-f0-9]{32}$/i.test(this.env.LINE_CHANNEL_SECRET),secret_has_outer_whitespace:this.env.LINE_CHANNEL_SECRET!==this.env.LINE_CHANNEL_SECRET.trim(),status_code:Number.isInteger(result.statusCode)?result.statusCode:0,reason};
  }
  links(b) { return Object.fromEntries(ROLES.map(role=>[role,`${this.site}/?invite=${encodeURIComponent(b.invite_code)}&role=${role}&token=${roleToken(b.invite_code,role,this.env.BOOKING_LINK_SECRET)}`])); }
  async get(code) {
    check(typeof code==='string' && /^hitoippo-[a-zA-Z0-9-]{6,80}$/.test(code),400,'予約URLを確認してください。');
    const [b,m,p]=await Promise.all([
      this.result(this.db.from('bookings').select('*').eq('invite_code',code).maybeSingle()),
      this.result(this.db.from('kanpai_meta').select('*').eq('booking_code',code).maybeSingle()),
      this.result(this.db.from('kanpai_payments').select('*').eq('booking_code',code))]);
    check(b && m,404,'このURLの予約を表示できません。旧形式のURLは運営へ再発行をご依頼ください。');
    return {b,m,p};
  }
  async authorize(input) {
    this.ready();
    check(ROLES.includes(input.role),403,'予約URLを開き直してください。');
    check(equalSecret(input.token,roleToken(input.code,input.role,this.env.BOOKING_LINK_SECRET)),403,'予約URLの確認が必要です。届いたURLを省略せずに開いてください。');
    return {...await this.get(input.code),role:input.role};
  }
  view(ctx) {
    const result=publicBooking(ctx.b,ctx.m,ctx.p,ctx.role);
    // 招待先URLを発行できるのは申込者だけ。参加者には他の役割の鍵を渡さない。
    if(ctx.role==='applicant') result.role_urls=this.links(ctx.b);
    return result;
  }
  async create(input) {
    this.ready();
    const values=validateBooking(input);
    const b=await this.result(this.db.rpc('kanpai_create_booking',{p_request_id:input.request_id,
      p_booking:{...values,invite_code:'hitoippo-'+randomUUID()},p_retention_at:retentionDeadline(values)}));
    return this.view({...await this.get(b.invite_code),role:'applicant'});
  }
  async uploadUrls(ctx) {
    check(ctx.role!=='payer',403,'支払担当者は本人確認書類の提出不要です。');
    check(Date.now()<new Date(`${ctx.b.booking_date}T${ctx.b.time_slot}:00+09:00`).getTime()+15*60_000,409,'実施日時を過ぎた予約には書類を提出できません。');
    check(!ctx.m.deletion_started_at && !ctx.m.documents_deleted_at && !ctx.m.cancelled_at && Date.now()<new Date(ctx.m.retention_at).getTime(),409,'この予約への書類提出は終了しています。');
    check(ctx.role!=='partner' || !ctx.b.partner_agreed,409,'参加手続きは受付済みです。');
    check(ctx.role!=='applicant' || !ctx.m.applicant_documents_ready,409,'書類は提出済みです。');
    const prefix=ctx.role==='partner'?'partner':'applicant';
    // パスを先に台帳へ登録し、未完了アップロードも期限後の削除対象にする。
    const paths={license:`${ctx.b.invite_code}/${prefix}_license`,face:`${ctx.b.invite_code}/${prefix}_face`};
    const cols=prefix==='partner'?['partner_id_card_url','partner_face_photo_url']:['id_card_url','face_photo_url'];
    await this.result(this.db.from('bookings').update({[cols[0]]:paths.license,[cols[1]]:paths.face}).eq('invite_code',ctx.b.invite_code));
    const signed={};
    for(const [label,path] of Object.entries(paths)) {
      signed[label]=await this.result(this.db.storage.from('id-verifications').createSignedUploadUrl(path,{upsert:true}));
    }
    return signed;
  }
  async verifyDocuments(ctx) {
    check(Date.now()<new Date(`${ctx.b.booking_date}T${ctx.b.time_slot}:00+09:00`).getTime()+15*60_000,409,'実施日時を過ぎた予約です。');
    check(!ctx.m.deletion_started_at && !ctx.m.documents_deleted_at && !ctx.m.cancelled_at,409,'この予約への書類提出は終了しています。');
    const prefix=ctx.role==='partner'?'partner':'applicant';
    for(const label of ['license','face']) {
      const path=`${ctx.b.invite_code}/${prefix}_${label}`;
      const info=await this.result(this.db.storage.from('id-verifications').info(path));
      check(['image/jpeg','image/png','image/webp'].includes(info.contentType) && info.size>0 && info.size<=6*1024*1024,400,'画像はJPEG・PNG・WebP形式の6MB以内で提出してください。');
    }
  }
  async complete(ctx,input) {
    check(ctx.role!=='payer',403,'支払担当者は参加手続き不要です。');
    if(ctx.role==='applicant' && ctx.m.applicant_documents_ready) return this.view(ctx);
    if(ctx.role==='partner' && ctx.b.partner_agreed && ctx.m.partner_documents_ready) return this.view(ctx);
    await this.verifyDocuments(ctx);
    if(ctx.role==='partner') {
      for(const field of ['partner_name','partner_phone','partner_email']) check(typeof input[field]==='string' && input[field].trim().length>0 && input[field].length<=254,400,'お名前・電話番号・メールアドレスを確認してください。');
      check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.partner_email),400,'メールアドレスを確認してください。');
      check(input.agreed===true,400,'料金・待ち合わせ方法・規約への同意が必要です。');
      const patch={partner_name:input.partner_name.trim(),partner_phone:input.partner_phone.trim(),partner_email:input.partner_email.trim(),partner_agreed:true,status:'pending_payment'};
      await this.result(this.db.from('bookings').update(patch).eq('invite_code',ctx.b.invite_code));
    }
    await this.result(this.db.from('kanpai_meta').update({[ctx.role==='partner'?'partner_documents_ready':'applicant_documents_ready']:true}).eq('booking_code',ctx.b.invite_code).is('deletion_started_at',null));
    await this.queue(ctx.b.invite_code,ctx.role==='partner'?'partner_completed':'booking_created',ctx.role==='partner'?['applicant','partner']:['applicant']);
    const next={...await this.get(ctx.b.invite_code),role:ctx.role};
    await this.confirm(next);
    await this.flush(ctx.b.invite_code);
    return this.view({...await this.get(ctx.b.invite_code),role:ctx.role});
  }
  async confirm(ctx) {
    if(paymentState(ctx.b,ctx.m,ctx.p,'applicant').state!=='confirmed') return;
    await this.result(this.db.from('kanpai_meta').update({confirmed_at:ctx.m.confirmed_at || new Date().toISOString()}).eq('booking_code',ctx.b.invite_code).is('cancelled_at',null));
    await this.queue(ctx.b.invite_code,'booking_confirmed',['applicant','partner','payer']);
  }
  async checkout(ctx) {
    check(this.config().payments,503,'カード決済の接続設定中です。');
    const state=paymentState(ctx.b,ctx.m,ctx.p,ctx.role), key=dueKey(ctx.b,ctx.role);
    check(key,409,'あなたのサービス料金は0円です。決済は不要です。');
    check(state.state!=='cancelled',409,'キャンセル済みの予約です。');
    check(ctx.m.applicant_documents_ready && ctx.m.partner_documents_ready && ctx.b.partner_agreed,409,'双方の書類提出・参加同意をお待ちください。');
    check(!state.paid,409,'あなたの負担分は支払い済みです。再決済は不要です。');
    check(!ctx.p.some(p=>p.due_key===key && p.state!=='paid'),409,'返金または支払い内容の確認が必要です。再決済せず運営へお問い合わせください。');
    const current=await this.result(this.db.from('kanpai_checkout').select('*').eq('booking_code',ctx.b.invite_code).eq('due_key',key).maybeSingle());
    if(current?.stripe_session_id) {
      const session=await this.stripe.checkout.sessions.retrieve(current.stripe_session_id);
      if(session.payment_status==='paid') { await this.recordSession(session); throw new HttpError(409,'支払い完了を確認しました。画面を更新してください。'); }
      check(session.status!=='complete' || current.url===null,409,'決済結果を確認中です。再決済しないでください。');
      if(session.status==='open') return {url:session.url};
      await this.result(this.db.from('kanpai_checkout').update({expires_at:new Date(0).toISOString()}).eq('booking_code',ctx.b.invite_code).eq('due_key',key));
    }
    const claim=await this.result(this.db.rpc('kanpai_claim_checkout',{p_code:ctx.b.invite_code,p_key:key}));
    if(claim.stripe_session_id && claim.url) return {url:claim.url};
    // 全額負担の申込者／家族は同じsponsorキーを使い、同じ決済ページを共有する。
    const canonicalRole=key==='sponsor'?(ctx.b.payment_type==='full'?'applicant':'payer'):key;
    const returnUrl=this.links(ctx.b)[canonicalRole];
    const session=await this.stripe.checkout.sessions.create({
      mode:'payment',client_reference_id:ctx.b.invite_code,adaptive_pricing:{enabled:false},
      integration_identifier:'kanpai_booking_'+hash(ctx.b.invite_code+':'+key+':'+claim.version).slice(0,8).split('').map(c=>String.fromCharCode(97+parseInt(c,16))).join(''),
      metadata:{booking_code:ctx.b.invite_code,due_key:key},
      line_items:[{quantity:1,price_data:{currency:'jpy',tax_behavior:'inclusive',unit_amount:obligations(ctx.b)[key],product_data:{name:'乾杯コンシェルジュ はじめの一歩',description:`${ctx.b.booking_date} ${ctx.b.time_slot}／${key==='sponsor'?'全額':'半額'}`}}}],
      success_url:returnUrl+'&payment=returned',cancel_url:returnUrl+'&payment=cancelled'
    },{idempotencyKey:`kanpai:${ctx.b.invite_code}:${key}:${claim.version}`});
    await this.result(this.db.from('kanpai_checkout').update({stripe_session_id:session.id,url:session.url,expires_at:new Date(session.expires_at*1000).toISOString(),lease_until:null}).eq('booking_code',ctx.b.invite_code).eq('due_key',key).eq('version',claim.version));
    return {url:session.url};
  }
  async recordSession(session) {
    check(session.livemode===(this.env.STRIPE_LIVE_MODE==='true'),400,'決済モードが一致しません。');
    check(session.mode==='payment' && session.payment_status==='paid',409,'支払い完了を確認できません。');
    const code=session.metadata?.booking_code,key=session.metadata?.due_key;
    check(code && key && session.client_reference_id===code,400,'予約と決済の対応が一致しません。');
    const ctx=await this.get(code);
    check(session.currency==='jpy' && session.amount_total===obligations(ctx.b)[key],400,'決済金額が一致しません。');
    await this.result(this.db.rpc('kanpai_record_payment',{p_session:session.id,p_code:code,p_key:key,p_amount:session.amount_total,p_currency:session.currency,p_intent:typeof session.payment_intent==='string'?session.payment_intent:session.payment_intent?.id || null}));
    if(key==='sponsor' && ctx.b.payment_type==='guardian' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(session.customer_details?.email || '')) {
      await this.result(this.db.from('kanpai_meta').update({payer_email:session.customer_details.email}).eq('booking_code',code));
    }
    await this.queue(code,`payment_${key}`,[key==='sponsor'?(ctx.b.payment_type==='full'?'applicant':'payer'):key]);
    await this.confirm(await this.get(code));
    await this.flush(code);
  }
  async queue(code,kind,roles) {
    const configured=this.config(),channels=['email','line'].filter(channel=>configured[channel]);
    if(!channels.length)return;
    const b=await this.result(this.db.from('bookings').select('payment_type,user_type').eq('invite_code',code).single());
    const recipients=[...new Set(roles.map(role=>role==='payer' && b.payment_type==='guardian' && b.user_type==='guardian'?'applicant':role).filter(role=>role!=='payer' || b.payment_type==='guardian'))];
    const rows=recipients.flatMap(recipient_role=>channels.map(channel=>({booking_code:code,kind,recipient_role,channel})));
    if(!rows.length)return;
    await this.result(this.db.from('kanpai_outbox').upsert(rows,{onConflict:'booking_code,kind,recipient_role,channel',ignoreDuplicates:true}));
  }
  message(row,b) {
    const name=row.recipient_role==='payer'?'支払担当者':row.recipient_role==='partner'?b.partner_name:b.applicant_name;
    const title=row.kind==='booking_confirmed'?'予約受付・お支払い確認が完了しました':row.kind==='payment_failed'?'お支払いは完了していません。専用ページでお手続きください':row.kind==='payment_issue'?'お支払い内容を確認しています。再決済せず運営へお問い合わせください':row.kind.startsWith('payment_')?'お支払いを確認しました':row.kind==='partner_completed'?'お相手の参加手続きを受け付けました':'仮申込みを受け付けました';
    const extra=row.kind==='booking_created'?`\nお相手への参加者用URL：\n${this.links(b).partner}\n${b.payment_type==='guardian'?'支払担当者用URL：\n'+this.links(b).payer:''}`:'';
    return {subject:`【乾杯コンシェルジュ】${title}`,text:`${safeText(name)} 様\n${title}。\n予約コード：${b.invite_code}\n日時：${b.booking_date} ${b.time_slot}〜（15分）\n会場：どんがめ六甲道店\nあなた専用の確認ページ：\n${this.links(b)[row.recipient_role]}${extra}\n\n追加飲食代は当日各自精算です。運営連絡先：080-9168-6358\nこのメッセージ・専用URLは手続きをするご本人以外に公開しないでください。`};
  }
  async flush(code=null) {
    let query=this.db.from('kanpai_outbox').select('*').is('sent_at',null).lt('attempts',10).order('created_at').limit(30);
    if(code) query=query.eq('booking_code',code);
    else query=query.or('last_error.is.null,last_error.neq.line_not_linked');
    const rows=await this.result(query);
    for(const row of rows) {
      if(row.channel==='email' && !this.config().email) continue;
      if(row.channel==='line' && !this.config().line) continue;
      let lineLink=null;
      if(row.channel==='line') {
        lineLink=await this.result(this.db.from('kanpai_line_links').select('user_id').eq('booking_code',row.booking_code).eq('role',row.recipient_role).is('revoked_at',null).maybeSingle());
        // Waiting for a user's consent is not a delivery failure. Do not spend
        // retries or let unlinked recipients block the global delivery queue.
        if(!lineLink){await this.result(this.db.from('kanpai_outbox').update({last_error:'line_not_linked'}).eq('id',row.id));continue;}
      }
      // Resendの冪等期間を過ぎた不確実な再送は人の確認に回す。
      if(row.channel==='email' && row.attempts>0 && Date.now()-new Date(row.created_at).getTime()>23*3600_000) continue;
      if(!await this.result(this.db.rpc('kanpai_claim_outbox',{p_id:row.id}))) continue;
      try {
        const {b,m}=await this.get(row.booking_code);
        const message=this.message(row,b);
        if(row.channel==='email') {
          const to=row.recipient_role==='partner'?b.partner_email:row.recipient_role==='applicant'?b.applicant_email:m.payer_email || (b.user_type==='guardian'?b.applicant_email:null);
          if(!to) { await this.result(this.db.from('kanpai_outbox').update({lease_until:null,last_error:'recipient_not_registered'}).eq('id',row.id)); continue; }
          const result=await this.fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${this.env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':row.id},body:JSON.stringify({from:this.env.MAIL_FROM,to:[to],...message})});
          check(result.ok,502,'メールを送信できませんでした。');
        } else {
          const result=await this.fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:`Bearer ${this.env.LINE_CHANNEL_ACCESS_TOKEN}`,'Content-Type':'application/json','X-Line-Retry-Key':row.id},body:JSON.stringify({to:lineLink.user_id,messages:[{type:'text',text:message.text}]})});
          check(result.ok || result.status===409,502,'LINE通知を送信できませんでした。');
        }
        await this.result(this.db.from('kanpai_outbox').update({sent_at:new Date().toISOString(),lease_until:null,last_error:null}).eq('id',row.id));
      } catch { await this.result(this.db.from('kanpai_outbox').update({lease_until:null,last_error:'delivery_failed'}).eq('id',row.id)); }
    }
  }
  async lineNonce(ctx) {
    check(this.config().line,503,'LINE公式アカウントの接続設定中です。');
    const nonce=randomBytes(24).toString('base64url');
    await this.result(this.db.from('kanpai_line_nonces').insert({nonce_hash:hash(nonce),booking_code:ctx.b.invite_code,role:ctx.role,expires_at:new Date(Date.now()+15*60_000).toISOString()}));
    const id=this.env.LINE_OFFICIAL_ID;
    check(/^@[\w.-]+$/.test(id),503,'LINE公式IDの設定を確認してください。');
    return {url:`https://line.me/R/oaMessage/${encodeURIComponent(id)}/?${encodeURIComponent('連携 '+nonce)}`,message:'このメッセージを公式LINEへ送ると、この予約とLINEを連携し、以後公式LINEへ送る文章を運営が確認できる形で保存します。グループは双方が同意した後に記録を始めます。'};
  }
  async admin(jwt) {
    this.ready({setup:true});
    const {data,error}=await this.db.auth.getUser(jwt);
    const allowed=(this.env.ADMIN_EMAIL || '').split(',').map(x=>x.trim().toLowerCase());
    check(!error && data?.user?.email_confirmed_at && allowed.includes(data.user.email?.toLowerCase()),403,'管理者のログインが必要です。');
    return data.user;
  }
  async jobs() {
    this.ready();
    const rows=await this.result(this.db.from('kanpai_meta').select('*').is('documents_deleted_at',null).lte('retention_at',new Date().toISOString()).order('retention_at').limit(50));
    let deleted=0,failed=0;
    for(const meta of rows) {
      try {
        // 先に提出を停止。削除失敗時も、次の実行で未削除レコードを再処理する。
        await this.result(this.db.from('kanpai_meta').update({deletion_started_at:new Date().toISOString()}).eq('booking_code',meta.booking_code));
        const {b}=await this.get(meta.booking_code);
        const paths=[...new Set(IMAGE_COLUMNS.map(k=>b[k]).filter(Boolean))];
        if(paths.length) await this.result(this.db.storage.from('id-verifications').remove(paths));
        await this.result(this.db.from('bookings').update(Object.fromEntries(IMAGE_COLUMNS.map(k=>[k,null]))).eq('invite_code',meta.booking_code));
        await this.result(this.db.from('kanpai_line_messages').delete().eq('booking_code',meta.booking_code));
        await this.result(this.db.from('kanpai_meta').update({documents_deleted_at:new Date().toISOString()}).eq('booking_code',meta.booking_code));
        deleted++;
      } catch { failed++; }
    }
    await this.flush();
    return {deleted,failed,more:rows.length===50};
  }
}
