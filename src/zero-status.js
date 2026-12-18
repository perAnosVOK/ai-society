import {checkProviders} from "./legalflow-ai.js";
const labels={testing:"публічний тест",commerce_ready:"поріг інтересу виконано — потрібна платіжна готовність",archived:"архів",ok:"працює",database_unavailable:"база недоступна",binding_unavailable:"зв'язок недоступний",completed:"виконано",partial:"частково виконано",failed:"помилка",running:"виконується",waiting:"очікує першого циклу",paused:"призупинено",paused_during_cycle:"призупинено під час циклу",stale:"немає нового циклу понад 2 години",stalled:"цикл не завершився вчасно",throttled:"обмежено частоту",proposal_saved:"ідею збережено",provider_backoff:"тимчасово зупинено через помилку провайдера",daily_limit:"добовий ліміт",invalid_output:"некоректна відповідь",waiting_for_evidence:"очікує даних",disabled:"вимкнено",not_attempted:"не викликався",not_recorded:"ще не зафіксовано",IDEA:"ідея, не перевірена",RESEARCH:"дослідження",BUILD:"розробка",TESTING:"тестування",ACTIVE:"активний",SCALING:"масштабування",OPTIMIZATION:"оптимізація",FOR_SALE:"на продаж",SUSPENDED:"призупинено",CLOSED:"закрито",ARCHIVED:"архів",SOLD:"продано"};
const label=x=>labels[x]||x||"невідомо";
const money=x=>new Intl.NumberFormat("uk-UA",{style:"currency",currency:"USD"}).format((Number(x)||0)/100);
const dt=x=>x?new Intl.DateTimeFormat("uk-UA",{timeZone:"Europe/Kyiv",dateStyle:"short",timeStyle:"short"}).format(new Date(x)):"ще немає";
export const zeroCommands=new Set(["/zero","/zero_status","/zero_projects","/zero_ai_status"]);
export function parseZeroCommand(body){
  const command=String(body||"").trim().toLowerCase().replace(/@ok_ai_society_bot$/,"");
  return zeroCommands.has(command)?command:null;
}
export async function isZeroOwner(db,chatId,userId){
  if(chatId!==userId)return false;
  const row=await db.prepare("SELECT a.chat_id FROM telegram_authorized_chats a JOIN legalflow_notification_recipient n ON n.chat_id=a.chat_id WHERE n.singleton=1 AND a.chat_id=? AND a.telegram_user_id=? AND a.enabled=1").bind(chatId,userId).first();
  return !!row;
}
export async function readZero(env){
  if(!env.AI_ZERO)return {status:"binding_unavailable"};
  try{return await env.AI_ZERO.snapshot();}catch{return {status:"binding_unavailable"};}
}
export function formatZero(snapshot,{heading="AI ZERO — стан системи",projectsOnly=false}={}){
  const lines=[heading];
  if(snapshot.status!=="ok")return lines.concat("Стан: "+label(snapshot.status)).join("\n");
  if(!projectsOnly){
    lines.push("Версія: "+snapshot.version+(snapshot.deployment_id?" ("+snapshot.deployment_id.slice(0,8)+")":""),"Стан: "+(snapshot.paused?"призупинено":"увімкнено"),"Останній плановий цикл: "+label(snapshot.scheduler.state)+" • "+dt(snapshot.scheduler.last_started_at)+" (Київ)");
    if(snapshot.scheduler.error_count)lines.push("Помилок у циклі: "+snapshot.scheduler.error_count);
    lines.push("Модель: "+(snapshot.model.name||"не налаштовано")+" • "+label(snapshot.model.state),"Виклики моделі сьогодні (UTC): "+snapshot.model.daily_reserved+"/"+snapshot.model.daily_limit,"Збережених сигналів: "+snapshot.counts.observations+"; завершених циклів: "+snapshot.counts.finished_cycles);
  }
  lines.push("Проєктів: "+snapshot.counts.projects+"; ідей-пропозицій: "+snapshot.counts.proposals);
  for(const p of snapshot.project_states||[])lines.push("• "+label(p.status)+": "+p.n);
  if(snapshot.recent_projects?.length){
    lines.push("Останні проєкти:");
    for(const p of snapshot.recent_projects)lines.push("• "+p.name+" — "+label(p.status));
  }
  if(snapshot.pilots?.length){
    lines.push("Комерційні експерименти:");
    for(const p of snapshot.pilots)lines.push("• "+p.slug+" — "+label(p.state)+"; анонімні використання: "+p.anonymous_uses+"; інтерес до ціни: "+p.price_interests);
    lines.push("Каталог: https://ai-zero.vitaliy-sopruk.workers.dev/products");
  }
  if(snapshot.payments&&!projectsOnly)lines.push("Підтверджені криптотранзакції: тестові "+snapshot.payments.confirmed_test+", реальні "+snapshot.payments.confirmed_real+". Тестові не є доходом; реальні надходження потребують облікової звірки.");
  if(!projectsOnly)lines.push("Облік: дохід "+money(snapshot.ledger.revenue_cents)+", витрати/податки "+money(snapshot.ledger.cost_cents)+", чистий результат "+money(snapshot.ledger.net_cents)+" ("+snapshot.ledger.booked_entries+" записів). Це дані обліку, не підтвердження виплати.");
  return lines.join("\n");
}
export async function zeroCommandText(env,command){
  if(command==="/zero")return "AI ZERO — ваш приватний центр сповіщень.\n/zero_status — стан, проєкти, облік\n/zero_projects — останні проєкти\n/zero_ai_status — поточний ШІ та доступність спільних моделей AI Society\nАвтоматичні звіти надходять у цей чат.";
  const data=await readZero(env);
  if(command==="/zero_ai_status"){
    const p=await checkProviders(env);
    return "AI ZERO — ШІ\n"+(data.status==="ok"?"Поточна модель: "+(data.model.name||"не налаштовано")+"; "+label(data.model.state)+"; "+data.model.daily_reserved+"/"+data.model.daily_limit:"AI ZERO: "+label(data.status))+"\nСпільні інтеграції AI Society (перевірка списку моделей, не генерація AI ZERO):\n"+p.map(x=>x.provider+": "+x.status+(x.model?" ("+x.model+")":"")).join("\n")+"\nПлатна генерація та автоматичний перехід до цих API для AI ZERO не увімкнені.";
  }
  return formatZero(data,{projectsOnly:command==="/zero_projects",heading:command==="/zero_projects"?"AI ZERO — портфель":"AI ZERO — стан системи"});
}
