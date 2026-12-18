const test=require("node:test"),assert=require("node:assert/strict");
const env={GEMINI_API_KEY:"fake",GROQ_API_KEY:"fake",OPENAI_API_KEY:"fake"};
const api=()=>import("../src/legalflow-ai.js");
const calls=[];
async function mock(url,opts){
  calls.push({url,body:opts.body});
  if(opts.method==="GET")return Response.json(url.includes("googleapis")?
    {models:[{name:"models/gemini-2.5-flash",supportedGenerationMethods:["generateContent"]}]}:
    {data:[{id:url.includes("groq.com")?"openai/gpt-oss-20b":"gpt-4.1-mini"}]});
  if(url.includes("googleapis"))return Response.json({candidates:[{content:{parts:[{text:"Checklist"}]}}]});
  if(url.includes("groq.com"))return Response.json({choices:[{message:{content:"Checklist"}}]});
  return Response.json({output:[{type:"message",content:[{type:"output_text",text:"Checklist"}]}]});
}
test("all three providers checked without generation; missing keys reported",async()=>{
  const {checkProviders}=await api();calls.length=0;
  assert.deepEqual((await checkProviders(env,mock)).map(x=>x.status),["available","available","available"]);
  assert.ok(calls.every(x=>!x.body));
  assert.deepEqual((await checkProviders({},mock)).map(x=>x.status),["not_configured","not_configured","not_configured"]);
});
test("fixed topic only; GPT generation disabled by default",async()=>{
  const {draftWorkflow}=await api();calls.length=0;
  assert.deepEqual(await draftWorkflow(env,"private client message",mock),[]);
  assert.equal(calls.length,0);
  assert.deepEqual((await draftWorkflow(env,"application",mock)).map(x=>x.status),["ok","ok","paid_disabled"]);
  assert.ok(!calls.some(x=>x.url.includes("api.openai.com")));
});
test("paid GPT explicitly enabled and provider failures isolated",async()=>{
  const {draftWorkflow}=await api();
  const r=await draftWorkflow({...env,LEGALFLOW_ALLOW_PAID_AI:"true"},"complaint",async(u,o)=>u.includes("groq.com")?new Response("",{status:429}):mock(u,o));
  assert.deepEqual(r.map(x=>x.status),["ok","http_429","ok"]);
});
