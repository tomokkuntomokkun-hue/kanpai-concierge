import { check, HttpError, equalSecret, lineSignature } from './domain.js';

async function dispatch(events) {
  const { receiveLineEvents } = await import('../api/automation.js');
  await receiveLineEvents(events);
}

export function createLineWebhook({ env=process.env, processEvents=dispatch }={}) {
  return async request => {
    const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Type':'application/json; charset=utf-8'};
    const respond=(status,value)=>new Response(JSON.stringify(value),{status,headers});
    try {
      check(request.method==='POST',405,'POSTが必要です。');
      check((env.AUTOMATION_ENABLED==='true' || env.WEBHOOKS_ENABLED==='true') && env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN && env.LINE_OFFICIAL_ID,503,'LINE連携の設定中です。');
      const chunks=[];let size=0;
      if(request.body) for await(const chunk of request.body) {
        size+=chunk.byteLength;
        check(size<=256*1024,413,'送信内容が大きすぎます。');
        chunks.push(Buffer.from(chunk));
      }
      const raw=Buffer.concat(chunks);
      check(equalSecret(request.headers.get('x-line-signature'),lineSignature(raw,env.LINE_CHANNEL_SECRET)),400,'署名を確認できません。');
      let payload;try {payload=JSON.parse(raw.toString('utf8'));}catch {throw new HttpError(400,'形式が正しくありません。');}
      check(payload && Array.isArray(payload.events),400,'イベントが正しくありません。');
      // Official verification has events: []. It needs no reservation access,
      // Vault bootstrap, message persistence, or reply.
      if(payload.events.length) {
        check(payload.events.every(event=>event && typeof event.webhookEventId==='string' && event.webhookEventId.length>0),400,'イベント識別子がありません。');
        // Acknowledge real events only after processing. Errors stay non-2xx so
        // LINE redelivery can retry the idempotent operation without losing it.
        await processEvents(payload.events);
      }
      return respond(200,{received:true});
    } catch(error) {
      return respond(error instanceof HttpError?error.status:500,{error:error instanceof HttpError?error.message:'処理を完了できませんでした。再度お試しください。'});
    }
  };
}
