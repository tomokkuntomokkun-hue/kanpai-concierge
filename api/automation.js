import { Service } from '../lib/service.js';
import { LineService } from '../lib/line.js';
import { check, HttpError, equalSecret, lineSignature, IMAGE_COLUMNS } from '../lib/domain.js';

export const config={api:{bodyParser:false}};
export async function readBody(req) {
  const chunks=[];let size=0;
  for await(const chunk of req) { size+=chunk.length;check(size<=256*1024,413,'送信内容が大きすぎます。');chunks.push(chunk); }
  return Buffer.concat(chunks);
}
export function createHandler(service=null,forcedAction=null) {
  return async function handler(req,res) {
    res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Type','application/json; charset=utf-8');
    const respond=(status,value)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    try {
      const s=service || new Service();
      const url=new URL(req.url,'https://local.invalid'),action=forcedAction || url.searchParams.get('action') || 'config';
      check(['GET','POST'].includes(req.method),405,'この操作は利用できません。');
      if(typeof s.bootstrap==='function') await s.bootstrap();
      if(action==='config' && req.method==='GET') {respond(200,s.config());return;}
      if(action==='jobs' && ['verify','verify-line'].includes(url.searchParams.get('mode'))) {
        // 準備中にも呼べるが、Vaultの定期処理キーで保護。予約更新・決済作成・送信・削除はしない。
        await s.bootstrap({force:true});
        check(s.env.CRON_SECRET && equalSecret(req.headers.authorization,`Bearer ${s.env.CRON_SECRET}`),401,'認証が必要です。');
        const lineTest=url.searchParams.get('mode')==='verify-line';
        if(lineTest) check(req.method==='POST',405,'POSTが必要です。');
        const result=lineTest?await s.testLineWebhook():await s.checkConnections();respond(result.ok?200:503,result);return;
      }
      const setup=action.startsWith('admin-') || (['stripe-webhook','line-webhook'].includes(action) && s.env.WEBHOOKS_ENABLED==='true');
      if(setup && typeof s.bootstrap==='function') await s.bootstrap({force:true});
      s.ready({setup});
      if(action==='jobs') {
        check(s.env.CRON_SECRET && equalSecret(req.headers.authorization,`Bearer ${s.env.CRON_SECRET}`),401,'認証が必要です。');
        const result=await s.jobs();respond(result.failed?503:200,result);return;
      }
      if(action==='stripe-webhook' || action==='line-webhook') {
        check(req.method==='POST',405,'POSTが必要です。');
        const raw=await readBody(req);
        if(action==='stripe-webhook') {
          check(s.stripe && s.env.STRIPE_WEBHOOK_SECRET,503,'決済連携の設定中です。');
          let event;
          try {event=s.stripe.webhooks.constructEvent(raw,req.headers['stripe-signature'],s.env.STRIPE_WEBHOOK_SECRET);}
          catch {throw new HttpError(400,'署名を確認できません。');}
          check(event.livemode===(s.env.STRIPE_LIVE_MODE==='true'),400,'決済モードが一致しません。');
          await processEvent(s,event.id,'stripe',async()=>{
            if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)) {
              const session=event.data.object;
              // 完了イベントでもpayment_statusがpaidになるまでは入金済みにしない。
              if(session.payment_status==='paid' && session.metadata?.booking_code) await s.recordSession(await s.stripe.checkout.sessions.retrieve(session.id));
            }
            if(event.type==='checkout.session.async_payment_failed') {
              const session=await s.stripe.checkout.sessions.retrieve(event.data.object.id);
              if(session.payment_status==='paid') {if(session.metadata?.booking_code)await s.recordSession(session);}
              else if(session.metadata?.booking_code && session.metadata?.due_key) {
                const code=session.metadata.booking_code,key=session.metadata.due_key;
                await s.result(s.db.from('kanpai_checkout').update({url:null,expires_at:new Date(0).toISOString(),lease_until:null}).eq('booking_code',code).eq('due_key',key).eq('stripe_session_id',session.id));
                await s.queue(code,'payment_failed',[key==='sponsor'?'applicant':key]);await s.flush(code);
              }
            }
            if(['charge.refunded','charge.dispute.created'].includes(event.type)) {
              const obj=event.data.object, intent=obj.payment_intent;
              if(intent) {
                const rows=await s.result(s.db.from('kanpai_payments').update({state:'review'}).eq('payment_intent_id',intent).select('booking_code'));
                for(const code of new Set((rows || []).map(r=>r.booking_code))) {
                  await s.result(s.db.from('kanpai_meta').update({confirmed_at:null}).eq('booking_code',code));
                  await s.queue(code,'payment_issue',['applicant','partner','payer']);await s.flush(code);
                }
              }
            }
          });
        } else {
          check(s.config().line,503,'LINE連携の設定中です。');
          check(equalSecret(req.headers['x-line-signature'],lineSignature(raw,s.env.LINE_CHANNEL_SECRET)),400,'署名を確認できません。');
          let payload;try {payload=JSON.parse(raw.toString('utf8'));}catch {throw new HttpError(400,'形式が正しくありません。');}
          check(Array.isArray(payload.events),400,'イベントが正しくありません。');
          await processLineEvents(s,payload.events);
        }
        respond(200,{received:true});return;
      }
      let input={};
      if(req.method==='POST') {
        if(req.headers.origin) check(req.headers.origin===s.site,403,'送信元を確認できません。');
        check(String(req.headers['content-type'] || '').startsWith('application/json'),415,'JSON形式で送信してください。');
        try {input=JSON.parse((await readBody(req)).toString('utf8') || '{}');}catch(error) {if(error instanceof HttpError)throw error;throw new HttpError(400,'入力形式を確認してください。');}
      }
      if(action.startsWith('admin-')) {
        const adminUser=await s.admin(String(req.headers.authorization || '').replace(/^Bearer /,''));
        if(action==='admin-line-token' && req.method==='POST') {
          const ctx=await s.get(input.code);
          check(adminUser?.email && ctx.b.applicant_email?.trim().toLowerCase()===adminUser.email.trim().toLowerCase(),403,'ご自身のメールで登録した予約だけを連携できます。');
          check(!ctx.m.cancelled_at && !ctx.m.deletion_started_at && !ctx.m.documents_deleted_at && Date.now()<new Date(ctx.m.retention_at).getTime(),409,'この予約のLINE連携受付は終了しています。');
          respond(200,await s.lineNonce({...ctx,role:'applicant'}));return;
        }
        if(action==='admin-list' && req.method==='GET') {
          const bookings=await s.result(s.db.from('bookings').select('*').order('created_at',{ascending:false}).limit(100));
          const outbox=await s.result(s.db.from('kanpai_outbox').select('id,booking_code,kind,channel,attempts,last_error').is('sent_at',null).limit(100));
          respond(200,{bookings,outbox,config:s.config()});return;
        }
        if(action==='admin-details' && req.method==='GET') {
          const ctx=await s.get(url.searchParams.get('code'));
          const messages=await s.result(s.db.from('kanpai_line_messages').select('role,body,received_at,unsent_at,group_id').eq('booking_code',ctx.b.invite_code).order('received_at').limit(300));
          const documents={};
          if(!ctx.m.deletion_started_at && !ctx.m.documents_deleted_at) for(const col of IMAGE_COLUMNS) if(ctx.b[col]) documents[col]=(await s.result(s.db.storage.from('id-verifications').createSignedUrl(ctx.b[col],600))).signedUrl;
          const lineLinks=await s.result(s.db.from('kanpai_line_links').select('role').eq('booking_code',ctx.b.invite_code).is('revoked_at',null));
          const canSelfLine=!!(adminUser?.email && ctx.b.applicant_email?.trim().toLowerCase()===adminUser.email.trim().toLowerCase() && !ctx.m.cancelled_at && !ctx.m.deletion_started_at && !ctx.m.documents_deleted_at && Date.now()<new Date(ctx.m.retention_at).getTime());
          respond(200,{booking:ctx.b,meta:ctx.m,payments:ctx.p,links:s.links(ctx.b),documents,messages,line_roles:[...new Set(lineLinks.map(l=>l.role))],can_self_line:canSelfLine});return;
        }
        if(action==='admin-price' && req.method==='POST') {
          check(Number.isSafeInteger(input.price) && input.price>=500 && input.price<=100000,400,'料金は500〜100,000円です。');
          await s.result(s.db.from('service_settings').update({base_price:input.price}).eq('id',1));respond(200,{ok:true});return;
        }
        throw new HttpError(404,'操作が見つかりません。');
      }
      if(action==='new' && req.method==='POST') {respond(201,await s.create(input));return;}
      const ctx=await s.authorize({code:input.code || url.searchParams.get('code'),role:input.role || url.searchParams.get('role'),token:req.headers['x-booking-token']});
      if(action==='get' && req.method==='GET') {respond(200,s.view(ctx));return;}
      check(req.method==='POST',405,'POSTが必要です。');
      if(action==='uploads') respond(200,await s.uploadUrls(ctx));
      else if(action==='complete') respond(200,await s.complete(ctx,input));
      else if(action==='checkout') respond(200,await s.checkout(ctx));
      else if(action==='line-token') respond(200,await s.lineNonce(ctx));
      else throw new HttpError(404,'操作が見つかりません。');
    } catch(error) {
      // 外部サービスのレスポンス、秘密キー、個人情報を利用者やログへ出さない。
      respond(error.status || 500,{error:error instanceof HttpError?error.message:'処理を完了できませんでした。再度お試しください。'});
    }
  };
}
export async function receiveLineEvents(events) {
  const s=new Service();
  await s.bootstrap({force:true});
  s.ready({setup:s.env.WEBHOOKS_ENABLED==='true'});
  await processLineEvents(s,events);
}
async function processLineEvents(s,events) {
  const line=new LineService(s);
  for(const event of events) {
    check(event.webhookEventId,400,'イベント識別子がありません。');
    await processEvent(s,event.webhookEventId,'line',()=>line.process(event));
  }
}
async function processEvent(s,id,provider,operation) {
  const key=provider+':'+id;
  if(!await s.result(s.db.rpc('kanpai_claim_event',{p_id:key,p_provider:provider}))) return;
  try {
    await operation();
    await s.result(s.db.from('kanpai_webhook_events').update({completed_at:new Date().toISOString(),lease_until:null}).eq('event_id',key));
  } catch(error) {
    await s.result(s.db.from('kanpai_webhook_events').update({lease_until:null}).eq('event_id',key));throw error;
  }
}
export default createHandler();
