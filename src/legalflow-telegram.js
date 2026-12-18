import { checkProviders, draftWorkflow } from "./legalflow-ai.js";
const topics=["application","complaint","consultation","other"];
const commands=new Set(["/legalflow","/lf_help","/lf_status","/lf_ai_status",...topics.map(t=>"/lf_"+t)]);
export function parseLegalFlowCommand(body) {
  if(typeof body!=="string")return null;
  const normalized=body.trim().replace(/^([a-z_/]+)@ok_ai_society_bot(?=\s|$)/i,"$1").toLowerCase();
  if(commands.has(normalized))return normalized;
  if(normalized==="/society")return normalized;
  if(topics.some(t=>normalized==="/lf_ai "+t))return normalized;
  return null;
}
export function isLegalFlowPrefix(body) {
  return /^\/(?:legalflow\b|lf_|society\b)/i.test(body||"");
}
export async function getLegalFlowResponse(env, chatId, updateId, command) {
  if(!env.LEGALFLOW) return {kind:"message",text:"LegalFlow поки недоступний. Спробуйте пізніше."};
  try { return await env.LEGALFLOW.command({chatId,updateId,command}); }
  catch { return {kind:"message",text:"LegalFlow тимчасово недоступний. Спробуйте пізніше."}; }
}
const labels={gemini:"Gemini",groq:"Groq",openai:"GPT (OpenAI)"};
export async function getLegalFlowAIText(env,job) {
  if(job.kind==="ai_status"){
    const statuses=await checkProviders(env);
    return "LegalFlow — перевірка доступності моделей (без генерації):\n"+statuses.map(s=>
      (labels[s.provider]||s.provider)+": "+s.status+(s.model?" ("+s.model+")":"")).join("\n")+
      "\nГенерація GPT: "+(env.LEGALFLOW_ALLOW_PAID_AI==="true"?"дозволено":"вимкнено");
  }
  if(job.kind!=="ai_draft"||!topics.includes(job.topic)) return "Невідомий запит.";
  const drafts=await draftWorkflow(env,job.topic);
  return "LegalFlow — внутрішні чернетки, лише для перевірки юристом. Не є консультацією.\n\n"+drafts.map(s=>
    (labels[s.provider]||s.provider)+": "+(s.text||s.status)).join("\n\n");
}
export async function collectIntegrationStatus(env) {
  let legalflow={status:"binding_unavailable"};
  try{if(env.LEGALFLOW)legalflow=await env.LEGALFLOW.health();}catch{}
  let telegram={status:"not_configured"};
  if(env.TELEGRAM_BOT_TOKEN){
    try{
      const base="https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/";
      const me=await fetch(base+"getMe",{signal:AbortSignal.timeout(8000)});
      const m=await me.json();
      if(!me.ok||!m.ok)telegram={status:"getme_failed"};
      else{
        const matches=String(m.result?.username||"").toLowerCase()==="ok_ai_society_bot";
        const r=await fetch(base+"getWebhookInfo",{signal:AbortSignal.timeout(8000)});
        const info=await r.json();
        telegram={status:!matches?"bot_mismatch":r.ok&&info.ok&&info.result?.url==="https://ai-society.vitaliy-sopruk.workers.dev/api/telegram/webhook"?"connected":"webhook_not_verified",expected_bot:matches};
      }
    }catch{telegram={status:"unavailable"};}
  }
  return {legalflow,telegram,providers:await checkProviders(env),gpt_generation_enabled:env.LEGALFLOW_ALLOW_PAID_AI==="true"};
}
export async function integrationsStatus(request,env) {
  if(!env.ADMIN_TOKEN||request.headers.get("Authorization")!=="Bearer "+env.ADMIN_TOKEN)return Response.json({error:"Unauthorized"},{status:401});
  return Response.json(await collectIntegrationStatus(env));
}
