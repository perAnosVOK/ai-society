import { collectIntegrationStatus } from "./legalflow-telegram.js";
import { flushTelegramOutbox } from "./telegram.js";
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const labels={gemini:"Gemini",groq:"Groq",openai:"GPT (OpenAI)"};
const statusLabels={available:"доступний",not_configured:"не налаштовано",http_401:"неправильна авторизація (401)",http_403:"доступ відхилено (403)",http_429:"ліміт запитів (429)",model_not_listed:"модель недоступна",unavailable:"тимчасово недоступний",ok:"працює",database_unavailable:"база недоступна",binding_unavailable:"зв’язок недоступний"};
export function selectInitialRecipient(configured, rows) {
  const valid=(rows||[]).filter(r=>/^\d{1,20}$/.test(r.chat_id)&&r.chat_id===r.telegram_user_id);
  if(configured) return valid.find(r=>r.chat_id===configured)?.chat_id||null;
  return valid.length===1?valid[0].chat_id:null;
}
export async function getNotificationRecipient(env) {
  const db=env.DB;
  let saved=await one(db,"SELECT chat_id FROM legalflow_notification_recipient WHERE singleton=1");
  if(!saved) {
    const configured=String(env.LEGALFLOW_OWNER_CHAT_ID||"").trim();
    const rows=configured
      ? await db.prepare("SELECT chat_id,telegram_user_id FROM telegram_authorized_chats WHERE enabled=1 AND chat_id=? AND chat_id=telegram_user_id").bind(configured).all()
      : await db.prepare("SELECT chat_id,telegram_user_id FROM telegram_authorized_chats WHERE enabled=1 AND chat_id=telegram_user_id LIMIT 2").bind().all();
    const choice=selectInitialRecipient(configured,rows.results);
    if(!choice)return {status:"recipient_requires_selection"};
    await db.prepare("INSERT OR IGNORE INTO legalflow_notification_recipient(singleton,chat_id) VALUES(1,?)").bind(choice).run();
    saved=await one(db,"SELECT chat_id FROM legalflow_notification_recipient WHERE singleton=1");
  }
  if(!saved)return {status:"recipient_requires_selection"};
  const authorized=await one(db,"SELECT chat_id FROM telegram_authorized_chats WHERE chat_id=? AND telegram_user_id=? AND enabled=1",saved.chat_id,saved.chat_id);
  return authorized?{status:"ok",chatId:saved.chat_id}:{status:"recipient_not_authorized"};
}
export function snapshot(env,status) {
  return {
    society_version:env.CF_VERSION_METADATA?.id||null,
    legalflow_version:status.legalflow?.deployment_id||status.legalflow?.version||null,
    legalflow_status:status.legalflow?.status||"unavailable",
    providers:(status.providers||[]).map(p=>({provider:p.provider,status:p.status,model:p.model||null})).sort((a,b)=>a.provider.localeCompare(b.provider)),
    gpt_generation_enabled:status.gpt_generation_enabled===true
  };
}
export function formatNotification(current,first) {
  const label=s=>statusLabels[s]||s;
  const lines=[first?"LegalFlow — автоматичні сповіщення активовано.":"LegalFlow — виявлено зміни.",
    "LegalFlow: "+label(current.legalflow_status),
    "Версія LegalFlow: "+(current.legalflow_version||"невідома").slice(0,8),
    "Версія AI Society: "+(current.society_version||"невідома").slice(0,8)];
  for(const p of current.providers)lines.push((labels[p.provider]||p.provider)+": "+label(p.status)+(p.model?" ("+p.model+")":""));
  lines.push("Генерація GPT: "+(current.gpt_generation_enabled?"дозволена":"вимкнена"));
  if(first)lines.push("Надалі сам повідомлятиму про розгортання та зміни доступності моделей. Відкрийте /legalflow для меню.");
  return lines.join("\n");
}
export async function sendLegalFlowNotification(env,options={}) {
  if(!env.DB)return {status:"database_unavailable"};
  const target=await getNotificationRecipient(env);
  if(target.status!=="ok")return target;
  const status=await (options.collect||collectIntegrationStatus)(env);
  if(status.telegram?.status!=="connected"||status.telegram?.expected_bot!==true)return {status:"telegram_not_verified"};
  const current=snapshot(env,status),fingerprint=JSON.stringify(current),db=env.DB;
  const previous=await one(db,"SELECT revision,fingerprint,last_outbox_id FROM legalflow_notification_state WHERE singleton=1");
  if(!previous)return {status:"state_missing"};
  let id=previous.last_outbox_id;
  let changed=false;
  if(previous.fingerprint!==fingerprint) {
    const candidate="lf-notice:"+crypto.randomUUID();
    const message=formatNotification(current,previous.revision===0);
    // Atomic compare-and-set plus durable outbox: concurrent cron/deploy cannot duplicate a change.
    const batch=await db.batch([
      db.prepare("INSERT INTO telegram_outbox (id,chat_id,message_text) SELECT ?,?,? FROM legalflow_notification_state WHERE singleton=1 AND revision=? AND fingerprint<>?").bind(candidate,target.chatId,message,previous.revision,fingerprint),
      db.prepare("UPDATE legalflow_notification_state SET revision=revision+1,fingerprint=?,last_outbox_id=?,updated_at=CURRENT_TIMESTAMP WHERE singleton=1 AND revision=? AND fingerprint<>?").bind(fingerprint,candidate,previous.revision,fingerprint)
    ]);
    changed=!!batch[0]?.meta?.changes;
    if(changed)id=candidate;
    else id=(await one(db,"SELECT last_outbox_id FROM legalflow_notification_state WHERE singleton=1"))?.last_outbox_id;
  }
  if(!id)return {status:"unchanged"};
  await (options.flush||flushTelegramOutbox)(env,1,id);
  const delivery=await one(db,"SELECT delivery_status,telegram_message_id FROM telegram_outbox WHERE id=?",id);
  return {status:changed?"queued":"unchanged",delivery:delivery?.delivery_status||"unknown",telegram_accepted:delivery?.delivery_status==="sent"&&!!delivery.telegram_message_id};
}
export async function notifyLegalFlowAdmin(request,env) {
  if(!env.ADMIN_TOKEN||request.headers.get("Authorization")!=="Bearer "+env.ADMIN_TOKEN)return Response.json({error:"Unauthorized"},{status:401});
  try{return Response.json(await sendLegalFlowNotification(env));}
  catch{return Response.json({status:"notification_check_failed"},{status:503});}
}
