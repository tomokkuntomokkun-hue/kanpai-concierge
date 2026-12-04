import { check, hash, paymentState } from './domain.js';

const DISCLOSURE='乾杯コンシェルジュです。このグループの会話を予約台帳に保存するには、お二人それぞれがサイトの「LINEと連携」を済ませ、このグループで「会話保存に同意」と送ってください。双方の同意前の通常会話は保存しません。保存開始後は運営が会話を確認できます。「会話保存を停止」で以後の保存を止められます。画像・音声・通話は保存しません。';

export class LineService {
  constructor(service) { this.s=service; }
  async reply(event,text) {
    if(!event.replyToken || !this.s.env.LINE_CHANNEL_ACCESS_TOKEN) return;
    // 予約状態の処理は再送に耐える。返信トークン切れでWebhook全体を再実行しない。
    try { await this.s.fetch('https://api.line.me/v2/bot/message/reply',{method:'POST',headers:{Authorization:`Bearer ${this.s.env.LINE_CHANNEL_ACCESS_TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({replyToken:event.replyToken,messages:[{type:'text',text:text.slice(0,4900)}]})}); } catch {}
  }
  async process(event) {
    const s=this.s,source=event.source || {};
    if(event.type==='join') { await this.reply(event,DISCLOSURE);return; }
    if(event.type==='leave') {
      if(source.groupId) await s.result(s.db.from('kanpai_line_groups').update({stopped_at:new Date().toISOString()}).eq('group_id',source.groupId));
      return;
    }
    if(event.type==='unfollow' && source.userId) {
      await s.result(s.db.from('kanpai_line_links').update({revoked_at:new Date().toISOString()}).eq('user_id',source.userId));return;
    }
    if(event.type==='unsend') {
      // 送信取消は本文を消す。URL・画像等の内容は保存しない。
      const message=await s.result(s.db.from('kanpai_line_messages').select('message_id').eq('message_id',event.unsend.messageId).maybeSingle());
      if(message)await s.result(s.db.from('kanpai_line_messages').update({body:null,unsent_at:new Date().toISOString()}).eq('message_id',event.unsend.messageId));
      else await s.result(s.db.from('kanpai_line_messages').upsert({message_id:event.unsend.messageId,user_id:'',booking_code:'',role:'',body:null,unsent_at:new Date().toISOString()},{onConflict:'message_id',ignoreDuplicates:true}));return;
    }
    if(event.type!=='message' || event.message?.type!=='text' || !source.userId) return;
    const text=event.message.text.trim(), group=source.groupId;
    if(!group && source.type==='user' && text==='接続確認') {
      await this.reply(event,'乾杯コンシェルジュです。LINEの接続テストに成功しました。現在、予約機能の最終確認を進めています。このテストメッセージは会話台帳に保存しません。');return;
    }
    if(text.startsWith('連携 ')) {
      if(group || source.type!=='user') { await this.reply(event,'連携コードはグループに送らず、公式LINEとの個別トークで送ってください。');return; }
      const nonce=text.slice(3).trim();
      const link=await s.result(s.db.rpc('kanpai_consume_line_nonce',{p_hash:hash(nonce),p_user:source.userId}));
      await this.reply(event,link?'予約との連携が完了しました。以後、この公式LINEへ送る文章は運営が確認できる形で予約台帳に保存されます。「予約状況」で確認できます。グループの会話保存にはお二人それぞれの同意が必要です。':'連携コードが無効または期限切れです。ご自身の予約ページから「LINEと連携」をやり直してください。');
      if(link) await s.flush(link.booking_code);
      return;
    }
    const links=await s.result(s.db.from('kanpai_line_links').select('*').eq('user_id',source.userId).is('revoked_at',null));
    if(group && text.startsWith('予約連携 ')) {
      const code=text.slice(5).trim(), link=links.find(l=>l.booking_code===code && ['applicant','partner'].includes(l.role));
      if(!link) { await this.reply(event,'まずご自身の予約ページから公式LINEとの個別連携を済ませてください。');return; }
      const {m}=await s.get(code);
      check(!m.deletion_started_at && !m.documents_deleted_at,409,'この予約の会話保存期間は終了しています。');
      const existing=await s.result(s.db.from('kanpai_line_groups').select('*').eq('group_id',group).maybeSingle());
      if(existing && existing.booking_code!==code) { await this.reply(event,'このグループは別の予約に連携されています。新しい予約用グループを作成してください。');return; }
      await s.result(s.db.from('kanpai_line_groups').upsert({group_id:group,booking_code:code},{onConflict:'group_id',ignoreDuplicates:true}));
      await this.reply(event,DISCLOSURE);return;
    }
    if(group) {
      const record=await s.result(s.db.from('kanpai_line_groups').select('*').eq('group_id',group).maybeSingle());
      if(!record) return;
      const link=links.find(l=>l.booking_code===record.booking_code && ['applicant','partner'].includes(l.role));
      if(!link) return; // 予約に関係のないメンバーの発言は保存しない。
      if(text==='会話保存を停止') {
        await s.result(s.db.from('kanpai_line_groups').update({stopped_at:new Date().toISOString(),applicant_consented:false,partner_consented:false}).eq('group_id',group));
        await this.reply(event,'以後のグループ会話の保存を停止しました。再開する場合は、お二人それぞれが改めて「会話保存に同意」と送ってください。');return;
      }
      const {m}=await s.get(record.booking_code);
      if(m.deletion_started_at || m.documents_deleted_at || Date.now()>=new Date(m.retention_at).getTime()) return;
      if(text==='会話保存に同意') {
        const next=await s.result(s.db.from('kanpai_line_groups').update({[link.role+'_consented']:true,stopped_at:null}).eq('group_id',group).select().single());
        await this.reply(event,next.applicant_consented && next.partner_consented?'お二人の同意がそろいました。ここから後のお二人の文章を予約台帳に保存します。運営が確認できます。「会話保存を停止」で停止できます。':'あなたの同意を受け付けました。お相手の同意をお待ちください。まだ通常会話の保存は始まりません。');return;
      }
      if(!record.applicant_consented || !record.partner_consented || record.stopped_at) return;
      const participants=await s.result(s.db.from('kanpai_line_links').select('role').eq('booking_code',record.booking_code).is('revoked_at',null));
      if(!['applicant','partner'].every(role=>participants.some(l=>l.role===role))) return;
      await this.save(event,link,group);
      // グループに個人用の支払URLや負担額を投稿しない。
      if(['予約状況','支払い'].includes(text)) await this.reply(event,'ご自身の負担額・決済状況は、専用サイトまたは公式LINEの個別トークに「予約状況」と送って確認してください。');
      return;
    }
    if(source.type!=='user') return;
    if(text==='会話保存を停止') {
      await s.result(s.db.from('kanpai_line_links').update({revoked_at:new Date().toISOString()}).eq('user_id',source.userId));
      await this.reply(event,'公式LINEとの連携と、以後の会話保存を停止しました。');return;
    }
    if(links.length!==1) { await this.reply(event,'確認したい予約ページの「LINEと連携」から連携してください。複数の予約がある場合は、各予約の専用サイトで状況を確認できます。');return; }
    const link=links[0],ctx=await s.get(link.booking_code);
    if(ctx.m.deletion_started_at || ctx.m.documents_deleted_at || Date.now()>=new Date(ctx.m.retention_at).getTime()) return;
    await this.save(event,link,null);
    if(['予約状況','支払い'].includes(text)) {
      const state=paymentState(ctx.b,ctx.m,ctx.p,link.role);
      const status=state.state==='confirmed'?'双方の参加手続き・お支払い確認済み':state.state==='pending_documents'?'双方の書類提出・参加同意待ち':state.state==='cancelled'?'キャンセル済み':'必要なお支払い待ち';
      await this.reply(event,`${ctx.b.booking_date} ${ctx.b.time_slot}〜\n${status}\nあなたのサービス料金：${state.amount.toLocaleString()}円${state.amount===0?'（支払い不要）':state.paid?'（支払済み・再決済不要）':'（未払い）'}\n確認・決済はあなた専用のページから：\n${s.links(ctx.b)[link.role]}`);
    }
  }
  async save(event,link,group) {
    // 送信取消が先に届いた場合は、通常イベントが後から来ても復元しない。
    await this.s.result(this.s.db.from('kanpai_line_messages').upsert({message_id:event.message.id,booking_code:link.booking_code,group_id:group,user_id:event.source.userId,role:link.role,body:event.message.text.slice(0,10000)},{onConflict:'message_id',ignoreDuplicates:true}));
  }
}
