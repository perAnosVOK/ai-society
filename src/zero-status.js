import {checkProviders} from "./legalflow-ai.js";
const labels={testing:"безплатний продукт, збір попиту",commerce_ready:"поріг попиту виконано — потрібне рішення власника",archived:"архів",ok:"працює",database_unavailable:"база недоступна",binding_unavailable:"зв'язок недоступний",completed:"виконано",partial:"частково виконано",failed:"помилка",running:"виконується",waiting:"очікує першого циклу",paused:"призупинено",paused_during_cycle:"призупинено під час циклу",stale:"немає нового циклу понад 2 години",stalled:"цикл не завершився вчасно",throttled:"обмежено частоту",proposal_saved:"ідею збережено",provider_backoff:"тимчасово зупинено через помилку провайдера",daily_limit:"добовий ліміт",invalid_output:"некоректна відповідь",waiting_for_evidence:"очікує даних",disabled:"вимкнено",not_attempted:"не викликався",not_recorded:"ще не зафіксовано",IDEA:"ідея, не перевірена",RESEARCH:"дослідження",BUILD:"розробка",TESTING:"тестування",ACTIVE:"активний",SCALING:"масштабування",OPTIMIZATION:"оптимізація",FOR_SALE:"на продаж",SUSPENDED:"призупинено",CLOSED:"закрито",ARCHIVED:"архів",SOLD:"продано"};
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
const origin="https://ai-zero.vitaliy-sopruk.workers.dev";
function canonicalUrl(p,kind){
  if(!/^[a-z0-9-]{1,50}$/.test(p.slug||""))return null;
  const expected=origin+"/products/"+p.slug+(kind==="checkout"?"/checkout":"");
  return (kind==="checkout"?p.checkout_url:p.public_url)===expected?expected:null;
}
async function probe(url,marker,fetcher){
  if(!url)return {state:"not_published"};
  try{
    const res=await fetcher(url,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(8000)});
    if(res.status!==200)return {state:"http_error",http_status:res.status};
    const page=await res.text();
    return {state:page.includes(marker)?"reachable":"unexpected_content",http_status:res.status};
  }catch{return {state:"not_verified"};}
}
export async function readZero(env,fetcher=fetch){
  if(!env.AI_ZERO)return {status:"binding_unavailable"};
  try{
    const s=await env.AI_ZERO.snapshot();
    if(s.status!=="ok")return s;
    const pilots=await Promise.all((s.pilots||[]).slice(0,10).map(async p=>{
      const public_url=canonicalUrl(p,"public"),checkout_url=canonicalUrl(p,"checkout");
      const [public_check,checkout_check]=await Promise.all([
        probe(public_url,"const slug="+JSON.stringify(p.slug),fetcher),
        probe(checkout_url,p.sale_mode==="testnet"?"TESTNET — no real payment":"One-time purchase. Merchant:",fetcher)
      ]);
      return {...p,public_url,checkout_url,public_check,checkout_check};
    }));
    return {...s,pilots};
  }catch{return {status:"binding_unavailable"};}
}
function checkLabel(check){
  if(check?.state==="reachable")return "відкривається (HTTP 200)";
  if(check?.state==="http_error")return "бот не підтвердив доступність (HTTP "+check.http_status+")";
  if(check?.state==="unexpected_content")return "бот не підтвердив потрібний вміст (HTTP 200)";
  return "доступність не підтверджено";
}
function saleLabel(p){
  switch(p.sale_mode){
    case "testnet":return "НЕ активовано, тестова каса (Base Sepolia)";
    case "mainnet":return p.checkout_check?.state==="reachable"?"реальна каса доступна; оплачена покупка не перевірялась":"реальна каса налаштована, доступність не підтверджено";
    case "payment_blocked":return "реальна оплата не активована — український продавець, лише криптовалюта без конвертації";
    case "free_only":return "безплатний продукт; оплата вимкнена";
    case "archived":return "архів, не продається";
    case "paused":return "призупинено, не продається";
    default:return "публічний продаж не підтверджено";
  }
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
    for(const p of snapshot.recent_projects){
      const pilot=(snapshot.pilots||[]).find(x=>p.id==="pilot-"+x.slug);
      lines.push("• "+p.name+" — "+label(p.status)+(pilot?.public_url?" (посилання нижче)":"; публічне посилання ще не підтверджено"));
    }
  }
  if(snapshot.pilots?.length){
    lines.push("Безплатний каталог та сигнали попиту:");
    for(const p of snapshot.pilots){
      lines.push("• "+(p.name||p.slug)+" — "+label(p.state)+"; анонімні використання: "+p.anonymous_uses+"; інтерес до ціни: "+p.price_interests);
      if(canonicalUrl(p,"public"))lines.push("Публічна сторінка: "+p.public_url,"Перевірка: "+checkLabel(p.public_check)+(p.public_check?.state!=="reachable"&&p.internal_route_http===200?"; внутрішній маршрут HTTP 200":""));
      else lines.push("Публічне посилання: ще не опубліковано");
      lines.push("Продаж: "+saleLabel(p));
      if(snapshot.pilots.length<=5&&p.guide_url===origin+"/guides/"+p.slug&&/^[a-z0-9-]{1,50}$/.test(p.slug))lines.push("Інструкція: "+p.guide_url);
      if(canonicalUrl(p,"checkout"))lines.push((p.sale_mode==="testnet"?"Тестова каса":"Каса")+": "+p.checkout_url,"Перевірка каси: "+checkLabel(p.checkout_check));
    }
    lines.push("Каталог: https://ai-zero.vitaliy-sopruk.workers.dev/products");
    if(snapshot.pilots.some(p=>p.state==="commerce_ready"))lines.push("ПОПИТ: потрібно ваше рішення щодо комерціалізації та офіційні платіжні канали. Продукт лишається безплатним.");
  }
  if(snapshot.demand_policy?.owner_approval_required){
    const t=snapshot.demand_policy.threshold;
    lines.push("Оплата заблокована до вашого підтвердження. Поріг: "+t.minDays+" днів, "+t.minUses+" сеансів використання, "+t.minInterest+" сигналів інтересу (≥"+Math.round(t.minRatio*100)+"%); використання "+t.minActiveDays+" дні, інтерес "+t.minInterestDays+" дні. Це не підтверджені продажі.");
  }
  if(snapshot.promotion){
    const m=snapshot.promotion,idx=m.indexnow;
    const result={received:"URL отримано пошуковими системами, індексацію не підтверджено",pending_verification:"URL надіслано, перевірка ключа очікується",http_error:"запит не підтверджено",network_error:"мережевий запит не підтверджено",not_submitted:"очікує першого надсилання",attempting:"надсилання виконується"};
    lines.push("Просування: IndexNow — "+(result[idx?.last_result]||"невідомо")+(idx?.last_http?" (HTTP "+idx.last_http+")":""));
    if(m.sitemap===origin+"/sitemap.xml")lines.push("Карта сайту: "+m.sitemap);
    if(m.feed===origin+"/feed.xml")lines.push("Стрічка оновлень: "+m.feed);
    const sources={search:"пошук",guide:"інструкції","ai-society":"AI Society",shared:"поширення",direct:"прямі"};
    for(const p of (m.sources||[]).slice(0,5))if(sources[p.source]&&/^[a-z0-9-]{1,50}$/.test(p.slug))lines.push("• "+p.slug+" / "+sources[p.source]+": сесій "+p.sessions+", використань "+p.uses+", інтерес "+p.interests);
    if(m.sources?.length>5)lines.push("Інші канали також враховано в загальних лічильниках.");
    if(!m.sources?.length)lines.push("Підтверджених добровільних сигналів залучення ще немає.");
    lines.push("Лічильники — анонімні сигнали, не унікальні покупці.");
  }
  if(snapshot.payments&&!projectsOnly&&!snapshot.demand_policy?.owner_approval_required)lines.push("Підтверджені криптотранзакції: тестові "+snapshot.payments.confirmed_test+", реальні "+snapshot.payments.confirmed_real+". Тестові не є доходом; реальні надходження потребують облікової звірки.");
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
