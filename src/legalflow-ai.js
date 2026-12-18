// Narrow, private LegalFlow AI adapter. No free-form prompts or customer data enter it.
const PROVIDERS = [
  { id: "gemini", secret: "GEMINI_API_KEY", model: "gemini-2.5-flash" },
  { id: "groq", secret: "GROQ_API_KEY", model: "openai/gpt-oss-20b" },
  { id: "openai", secret: "OPENAI_API_KEY", model: "gpt-4.1-mini" }
];
const TOPICS = {
  application: "підготовка заяви",
  complaint: "підготовка скарги",
  consultation: "консультація юриста",
  other: "первинне опрацювання іншого звернення"
};
function headers(env,p) {
  return p.id === "gemini" ? {"x-goog-api-key":env[p.secret],"Content-Type":"application/json"} :
    {Authorization:"Bearer "+env[p.secret],"Content-Type":"application/json"};
}
async function loadJson(env,p,url,body,fetcher) {
  let r;
  try {
    r=await fetcher(url,{headers:headers(env,p),method:body?"POST":"GET",
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});
    if(!r.ok) return {status:"http_"+r.status};
    return {status:"ok",data:await r.json()};
  } catch { return {status:"unavailable"}; }
}
async function model(env,p,fetcher) {
  if(!env[p.secret]) return {provider:p.id,status:"not_configured"};
  const endpoints={
    gemini:"https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
    groq:"https://api.groq.com/openai/v1/models",
    openai:"https://api.openai.com/v1/models"
  };
  const r=await loadJson(env,p,endpoints[p.id],null,fetcher);
  if(r.status!=="ok") return {provider:p.id,status:r.status};
  let ids=p.id==="gemini"?(r.data.models||[]).filter(m=>m.supportedGenerationMethods?.includes("generateContent")&&
    /^models\/gemini-[\w.-]*flash(?:-lite)?$/.test(m.name)).map(m=>m.name.slice(7)):
    (r.data.data||[]).map(m=>m.id);
  const chosen=ids.includes(p.model)?p.model:p.id==="gemini"?ids.sort().at(-1):null;
  return {provider:p.id,status:chosen?"available":"model_not_listed",...(chosen?{model:chosen}:{})};
}
export async function checkProviders(env,fetcher=fetch) {
  return Promise.all(PROVIDERS.map(p=>model(env,p,fetcher)));
}
export async function draftWorkflow(env,topic,fetcher=fetch) {
  if(typeof topic!=="string"||!Object.hasOwn(TOPICS,topic)) return [];
  const prompt="Українською склади короткий внутрішній контрольний список для працівника LegalFlow: "+TOPICS[topic]+
    ". Лише загальні етапи прийому звернення, перевірки комплектності та передачі юристу; максимум 5 пунктів. Не вигадуй факти, не давай правової консультації, не проси персональних даних, не стверджуй, що оферта затверджена. Передбач перевірку юристом.";
  return Promise.all(PROVIDERS.map(async p=>{
    if(p.id==="openai"&&env.LEGALFLOW_ALLOW_PAID_AI!=="true") return {provider:p.id,status:"paid_disabled"};
    const m=await model(env,p,fetcher);
    if(m.status!=="available") return m;
    const url=p.id==="gemini"?"https://generativelanguage.googleapis.com/v1beta/models/"+m.model+":generateContent":
      p.id==="groq"?"https://api.groq.com/openai/v1/chat/completions":"https://api.openai.com/v1/responses";
    const body=p.id==="gemini"?{contents:[{parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:512}}:
      p.id==="groq"?{model:m.model,messages:[{role:"user",content:prompt}],max_completion_tokens:512}:
      {model:m.model,input:prompt,max_output_tokens:512,store:false};
    const r=await loadJson(env,p,url,body,fetcher);
    if(r.status!=="ok") return {...m,status:r.status};
    const d=r.data;
    const raw=p.id==="gemini"?(d.candidates?.[0]?.content?.parts||[]).filter(x=>!x.thought).map(x=>x.text||"").join("\n"):
      p.id==="groq"?d.choices?.[0]?.message?.content:
      (d.output||[]).flatMap(x=>x.type==="message"?x.content||[]:[]).filter(x=>x.type==="output_text").map(x=>x.text||"").join("\n");
    const text=typeof raw==="string"?raw.trim().slice(0,1800):"";
    return {...m,status:text?"ok":"no_text",...(text?{text}:{})};
  }));
}
