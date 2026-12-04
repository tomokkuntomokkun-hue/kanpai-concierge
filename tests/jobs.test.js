import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from '../lib/service.js';
import {memoryDb} from './helpers.js';

test('期限削除: 保存先の削除に失敗した画像を完了扱いせず、次回再処理する',async()=>{
 const db=memoryDb({kanpai_meta:[{booking_code:'hitoippo-old000',documents_deleted_at:null,retention_at:'2020-01-01'}],bookings:[{invite_code:'hitoippo-old000',id_card_url:'old/license',face_photo_url:'old/face'}],kanpai_line_messages:[{booking_code:'hitoippo-old000',body:'会話'}]});
 let fail=true,removed=[];
 db.storage={from:()=>({remove:async paths=>{removed.push(paths);return fail?{error:{message:'network'}}:{data:[],error:null}}})};
 const s=new Service({AUTOMATION_ENABLED:'true',BOOKING_LINK_SECRET:'a'.repeat(32)},{db});s.flush=async()=>{};
 assert.equal((await s.jobs()).failed,1);assert.equal(db.tables.kanpai_meta[0].documents_deleted_at,null);assert.equal(db.tables.bookings[0].id_card_url,'old/license');
 fail=false;assert.equal((await s.jobs()).deleted,1);assert(db.tables.kanpai_meta[0].documents_deleted_at);assert.equal(db.tables.bookings[0].id_card_url,null);assert.equal(db.tables.kanpai_line_messages.length,0);assert.equal(removed.length,2);
});
test('期限前の本人確認画像を削除しない',async()=>{
 const db=memoryDb({kanpai_meta:[{booking_code:'hitoippo-future',documents_deleted_at:null,retention_at:'2099-01-01'}]});
 const s=new Service({AUTOMATION_ENABLED:'true',BOOKING_LINK_SECRET:'a'.repeat(32)},{db});s.flush=async()=>{};
 assert.equal((await s.jobs()).deleted,0);
});
