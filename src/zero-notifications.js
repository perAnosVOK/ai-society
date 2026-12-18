import {getNotificationRecipient} from "./legalflow-notifications.js";
import {flushTelegramOutbox} from "./telegram.js";
import {readZero,formatZero} from "./zero-status.js";
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
export function zeroFingerprint(s){
  if(s.status!=="ok")return JSON.stringify({status:s.status,version:s.version||null,deployment_id:s.deployment_id||null});
  const scheduler=["failed","partial","stale","stalled","waiting","paused"].includes(s.scheduler.state)?s.scheduler.state:"operating";
  const model=["provider_backoff","daily_limit","invalid_output","disabled"].includes(s.model.state)?s.model.state:s.model.configured?"ready":"not_configured";
  return JSON.stringify({status:s.status,version:s.version,deployment_id:s.deployment_id,paused:s.paused,research_enabled:s.research_enabled,
    scheduler,model,model_name:s.model.name,projects:s.counts.projects,proposals:s.counts.proposals,states:s.project_states,
    recent:s.recent_projects,ledger:s.ledger,pilots:(s.pilots||[]).map(p=>({slug:p.slug,state:p.state,public_url:p.public_url,checkout_url:p.checkout_url,sale_mode:p.sale_mode,
    public_check:p.public_check?.state,public_http:p.public_check?.http_status,internal_route_http:p.internal_route_http,checkout_check:p.checkout_check?.state,checkout_http:p.checkout_check?.http_status})),payments:s.payments||null,demand_policy:s.demand_policy||null,promotion:s.promotion?{indexnow:s.promotion.indexnow?.last_result,http:s.promotion.indexnow?.last_http}:null});
}
export function newDemandReady(previous,s){
  if(s.status!=="ok")return [];
  let old=[];try{old=JSON.parse(previous||"{}").pilots||[];}catch{}
  return (s.pilots||[]).filter(p=>p.state==="commerce_ready"&&!old.some(x=>x.slug===p.slug&&x.state==="commerce_ready")).map(p=>p.slug);
}
export function digestDay(now){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Kyiv",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const value=k=>parts.find(x=>x.type===k)?.value;
  return Number(value("hour"))>=9?value("year")+"-"+value("month")+"-"+value("day"):null;
}
async function expectedBot(env){
  if(!env.TELEGRAM_BOT_TOKEN)return false;
  try{
    const res=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/getMe",{signal:AbortSignal.timeout(8000)});
    const r=await res.json();
    return res.ok&&r.ok&&String(r.result?.username||"").toLowerCase()==="ok_ai_society_bot";
  }catch{return false;}
}
export async function sendZeroNotification(env,options={}){
  if(!env.DB)return {status:"database_unavailable"};
  // Reuse the exact pinned, previously verified authorized private recipient of LegalFlow.
  const target=await getNotificationRecipient(env);
  if(target.status!=="ok")return target;
  if(!await (options.expectedBot||expectedBot)(env))return {status:"telegram_not_verified"};
  const s=await (options.read||readZero)(env);
  const db=env.DB,fingerprint=zeroFingerprint(s),day=digestDay(options.now||new Date());
  const prev=await one(db,"SELECT revision,fingerprint,last_digest_day,last_outbox_id FROM zero_notification_state WHERE singleton=1");
  if(!prev)return {status:"state_missing"};
  const changed=prev.fingerprint!==fingerprint;
  const due=!!day&&prev.last_digest_day!==day;
  let id=prev.last_outbox_id,queued=false;
  if(changed||due){
    const candidate="zero-notice:"+crypto.randomUUID();
    const ready=newDemandReady(prev.fingerprint,s);
    const heading=ready.length?"AI ZERO — ПОПИТ ВИЯВЛЕНО. Потрібне рішення щодо комерціалізації.":prev.revision===0?"AI ZERO — автоматичні сповіщення активовано.":changed?"AI ZERO — виявлено зміни.":"AI ZERO — щоденний звіт.";
    const text=formatZero(s,{heading})+(prev.revision===0?"\nВідтепер надсилатиму значущі зміни та щоденний звіт. /zero — меню.":"");
    // Insert outbox and advance state atomically, only if the observed revision is still current.
    const batch=await db.batch([
      db.prepare("INSERT INTO telegram_outbox(id,chat_id,message_text) SELECT ?,?,? FROM zero_notification_state WHERE singleton=1 AND revision=?").bind(candidate,target.chatId,text,prev.revision),
      db.prepare("UPDATE zero_notification_state SET revision=revision+1,fingerprint=?,last_digest_day=COALESCE(?,last_digest_day),last_outbox_id=?,updated_at=CURRENT_TIMESTAMP WHERE singleton=1 AND revision=?").bind(fingerprint,day,candidate,prev.revision)
    ]);
    queued=!!batch[0]?.meta?.changes;
    id=queued?candidate:(await one(db,"SELECT last_outbox_id FROM zero_notification_state WHERE singleton=1"))?.last_outbox_id;
  }
  if(!id)return {status:"unchanged",monitor:s.status};
  await (options.flush||flushTelegramOutbox)(env,1,id);
  const delivery=await one(db,"SELECT delivery_status,telegram_message_id FROM telegram_outbox WHERE id=?",id);
  return {status:queued?"queued":"unchanged",monitor:s.status,delivery:delivery?.delivery_status||"unknown",telegram_accepted:delivery?.delivery_status==="sent"&&!!delivery.telegram_message_id,
    promotion:s.promotion?{indexnow:s.promotion.indexnow?.last_result,http:s.promotion.indexnow?.last_http}:null,public_checks:(s.pilots||[]).map(p=>({slug:p.slug,sale_mode:p.sale_mode,public_check:p.public_check?.state,public_http:p.public_check?.http_status,checkout_check:p.checkout_check?.state,checkout_http:p.checkout_check?.http_status}))};
}
export async function notifyZeroAdmin(request,env){
  if(!env.ADMIN_TOKEN||request.headers.get("Authorization")!=="Bearer "+env.ADMIN_TOKEN)return Response.json({error:"Unauthorized"},{status:401});
  try{return Response.json(await sendZeroNotification(env));}catch{return Response.json({status:"notification_check_failed"},{status:503});}
}
