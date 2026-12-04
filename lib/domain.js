import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const ROLES = ['applicant', 'partner', 'payer'];
export const IMAGE_COLUMNS = ['id_card_url', 'face_photo_url', 'partner_id_card_url', 'partner_face_photo_url'];
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function check(condition, status, message) { if (!condition) throw new HttpError(status, message); }
export function equalSecret(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}
export function roleToken(code, role, secret) {
  check(secret && secret.length >= 32, 503, '予約リンクの設定が未完了です。');
  return createHmac('sha256', secret).update(`kanpai:v1:${code}:${role}`).digest('base64url');
}
export function hash(value) { return createHash('sha256').update(value).digest('hex'); }
export function lineSignature(raw, secret) { return createHmac('sha256', secret).update(raw).digest('base64'); }
export function dueKey(b, role) {
  if (b.payment_type === 'split') return role === 'payer' ? null : role;
  if (b.payment_type === 'full') return role === 'applicant' ? 'sponsor' : null;
  if (b.payment_type === 'guardian') return role === 'payer' || (role === 'applicant' && b.user_type === 'guardian') ? 'sponsor' : null;
  throw new HttpError(409, '支払い区分を確認できません。');
}
export function obligations(b) {
  check(Number.isSafeInteger(b.plan_price) && b.plan_price >= 500, 409, '予約料金を確認できません。');
  if (b.payment_type === 'split') return { applicant: Math.ceil(b.plan_price / 2), partner: Math.floor(b.plan_price / 2) };
  check(['full', 'guardian'].includes(b.payment_type), 409, '支払い区分を確認できません。');
  return { sponsor: b.plan_price };
}
export function paymentState(b, meta, payments, role) {
  const dues = obligations(b), key = dueKey(b, role);
  const paid = k => payments.some(p => p.due_key === k && p.amount === dues[k] && p.currency === 'jpy' && p.state === 'paid');
  const complete = Object.keys(dues).every(paid);
  return { amount: key ? dues[key] : 0, paid: key ? paid(key) : false, all_paid: complete,
    state: meta.cancelled_at ? 'cancelled' : !meta.applicant_documents_ready || !b.partner_agreed || !meta.partner_documents_ready ? 'pending_documents' : complete ? 'confirmed' : 'pending_payment' };
}
export function retentionDeadline(b) {
  const end = new Date(`${b.booking_date}T${b.time_slot}:00+09:00`).getTime() + 15 * 60_000;
  check(Number.isFinite(end), 400, '予約日時が正しくありません。');
  // 毎日実行でも「終了後60日以内」を超えないよう、59日後から削除対象にする。
  return new Date(end + 59 * 86400_000).toISOString();
}
export function validateBooking(input, now = Date.now()) {
  check(/^[a-f0-9-]{36}$/i.test(input.request_id || ''), 400, '申込み識別子が正しくありません。');
  check(['applicant', 'guardian'].includes(input.user_type), 400, '申込区分を選んでください。');
  check(['full', 'split', 'guardian'].includes(input.payment_type), 400, '支払い方法を選んでください。');
  check(/^\d{4}-\d{2}-\d{2}$/.test(input.booking_date || ''), 400, '希望日を入力してください。');
  check(/^\d{2}:\d{2}$/.test(input.time_slot || ''), 400, '希望時間を選んでください。');
  const date = new Date(`${input.booking_date}T${input.time_slot}:00+09:00`);
  check(Number.isFinite(+date) && date.toISOString().slice(0,10) === input.booking_date, 400, '日付が正しくありません。');
  check(+date > now && +date < now + 365 * 86400_000, 400, '予約日は1年以内の未来を選んでください。');
  const day = new Date(`${input.booking_date}T12:00:00+09:00`).getUTCDay();
  const slots = [0,6].includes(day) ? ['13:00','13:30','14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30','18:00','18:30'] : ['17:00','17:30','18:00','18:30'];
  check(slots.includes(input.time_slot), 400, '受付時間内の枠を選んでください。');
  for (const field of ['applicant_name','applicant_phone','applicant_email','meeting_method']) check(typeof input[field] === 'string' && input[field].trim().length > 0 && input[field].length <= 1000, 400, '必須項目を確認してください。');
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.applicant_email) && input.applicant_email.length <= 254, 400, 'メールアドレスを確認してください。');
  check(!input.notes || (typeof input.notes === 'string' && input.notes.length <= 2000), 400, '備考は2,000文字以内です。');
  return Object.fromEntries(['user_type','payment_type','booking_date','time_slot','applicant_name','applicant_phone','applicant_email','meeting_method','notes'].map(k => [k, typeof input[k] === 'string' ? input[k].trim() : '']));
}
export function publicBooking(b, meta, payments, role) {
  return { ...Object.fromEntries(['invite_code','booking_date','time_slot','applicant_name','partner_name','user_type','meeting_method','payment_type','plan_price','partner_agreed'].map(k => [k,b[k]])),
    id: b.id, applicant_documents_ready: meta.applicant_documents_ready,
    partner_documents_ready: meta.partner_documents_ready, verification_deleted: !!meta.documents_deleted_at,
    payment: paymentState(b, meta, payments, role), automated: true };
}
export function safeText(value) { return String(value || '').replace(/[\r\n]/g, ' ').slice(0, 120); }
