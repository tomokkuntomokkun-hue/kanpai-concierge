import test from 'node:test';
import assert from 'node:assert/strict';
import {LineService} from '../lib/line.js';
import {memoryDb} from './helpers.js';

test('LINE: 双方の同意前は保存せず、同意後だけ保存。停止・送信取消にも対応',async()=>{
 const db=memoryDb({kanpai_line_links:[{booking_code:'hitoippo-test',role:'applicant',user_id:'u1'},{booking_code:'hitoippo-test',role:'partner',user_id:'u2'}],kanpai_line_groups:[{group_id:'g',booking_code:'hitoippo-test',applicant_consented:false,partner_consented:false}]});
 const replies=[];
 const s={db,env:{LINE_CHANNEL_ACCESS_TOKEN:'test'},result:async p=>(await p).data,get:async()=>({b:{},m:{retention_at:'2099-01-01'}}),fetch:async(u,o)=>{replies.push(JSON.parse(o.body));return {ok:true}}};
 const line=new LineService(s);
 let id=0;const send=(userId,text,groupId='g')=>line.process({type:'message',source:{type:groupId?'group':'user',groupId,userId},message:{id:String(++id),type:'text',text},replyToken:'reply'});
 await send('u1','まだ同意していない会話');assert.equal(db.tables.kanpai_line_messages?.length || 0,0);
 await send('u1','会話保存に同意');await send('u1','一方だけ同意した会話');assert.equal(db.tables.kanpai_line_messages?.length || 0,0);
 await send('u2','会話保存に同意');await send('u1','保存する会話');
 assert.equal(db.tables.kanpai_line_messages.length,1);assert.equal(db.tables.kanpai_line_messages[0].body,'保存する会話');
 await send('stranger','関係ない人の会話');assert.equal(db.tables.kanpai_line_messages.length,1);
 await send('u1','支払い');const last=replies.at(-1).messages[0].text;assert(!last.includes('token='));assert(last.includes('個別トーク'));
 const messageId=db.tables.kanpai_line_messages[0].message_id;
 await line.process({type:'unsend',source:{type:'group',groupId:'g',userId:'u1'},unsend:{messageId}});
 assert.equal(db.tables.kanpai_line_messages[0].body,null);assert.equal(db.tables.kanpai_line_messages[0].booking_code,'hitoippo-test');
 await send('u1','会話保存を停止');const n=db.tables.kanpai_line_messages.length;await send('u2','停止後');assert.equal(db.tables.kanpai_line_messages.length,n);
 await send('u1','会話保存に同意');await send('u1','再同意が一方だけ');assert.equal(db.tables.kanpai_line_messages.length,n);
 await send('u2','会話保存に同意');await send('u2','双方が再同意後');assert.equal(db.tables.kanpai_line_messages.length,n+1);
});
test('LINE: 連携前の個別会話・画像・音声は保存しない',async()=>{
 const db=memoryDb();const s={db,env:{},result:async p=>(await p).data};const line=new LineService(s);
 for(const type of ['image','audio','text'])await line.process({type:'message',source:{type:'user',userId:'unknown'},message:{type,text:'private',id:type}});
 assert.equal(db.tables.kanpai_line_messages?.length || 0,0);
});
test('LINE: 個別の接続確認には返信し、会話本文は保存しない',async()=>{
 const db=memoryDb(),sent=[];
 const line=new LineService({db,env:{LINE_CHANNEL_ACCESS_TOKEN:'dummy'},fetch:async(url,options)=>{sent.push(JSON.parse(options.body));return {ok:true};}});
 await line.process({type:'message',source:{type:'user',userId:'tester'},message:{id:'check',type:'text',text:'接続確認'},replyToken:'test-reply'});
 assert.equal(sent.length,1);assert(sent[0].messages[0].text.includes('接続テストに成功'));
 assert.equal(db.tables.kanpai_line_messages?.length || 0,0);
});
test('LINE: 取消通知が先に届いた本文は後から復元しない',async()=>{
 const db=memoryDb(),line=new LineService({db,env:{},result:async p=>(await p).data});
 await line.process({type:'unsend',source:{userId:'u1'},unsend:{messageId:'late'}});
 await line.save({source:{userId:'u1'},message:{id:'late',text:'取り消した内容'}},{booking_code:'code',role:'applicant'},null);
 assert.equal(db.tables.kanpai_line_messages.length,1);assert.equal(db.tables.kanpai_line_messages[0].body,null);assert.equal(db.tables.kanpai_line_messages[0].user_id,'');
});
