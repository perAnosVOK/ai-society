const test=require("node:test"),assert=require("node:assert/strict");
const api=()=>import("../src/legalflow-telegram.js");
test("only fixed commands enter service; normal text or arbitrary legal questions are rejected",async()=>{
  const {parseLegalFlowCommand:p,isLegalFlowPrefix:f}=await api();
  assert.equal(p("/legalflow@ok_ai_society_bot"),"/legalflow");
  assert.equal(p("/lf_ai complaint"),"/lf_ai complaint");
  assert.equal(p("/society"),"/society");
  assert.equal(p("/lf_ai client sensitive message"),null);
  assert.equal(p("client sensitive message"),null);
  assert.equal(f("/lf_unknown"),true);
});
test("binding receives only identity, update and exact command",async()=>{
  const {getLegalFlowResponse}=await api();
  let request;
  const env={LEGALFLOW:{command:async x=>{request=x;return {kind:"message",text:"OK"};}}};
  await getLegalFlowResponse(env,"42","123","/legalflow");
  assert.deepEqual(request,{chatId:"42",updateId:"123",command:"/legalflow"});
});
test("status route requires administrator token",async()=>{
  const {integrationsStatus}=await api();
  assert.equal((await integrationsStatus(new Request("https://example.com"),{ADMIN_TOKEN:"dummy"})).status,401);
});
