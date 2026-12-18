const test=require("node:test"),assert=require("node:assert/strict");
const api=()=>import("../src/legalflow-notifications.js");
test("only a single authorized private recipient or explicitly configured authorized recipient",async()=>{
  const {selectInitialRecipient:s}=await api();
  const rows=[{chat_id:"42",telegram_user_id:"42"},{chat_id:"43",telegram_user_id:"43"}];
  assert.equal(s("",rows),null);
  assert.equal(s("",rows.slice(0,1)),"42");
  assert.equal(s("43",rows),"43");
  assert.equal(s("44",rows),null);
  assert.equal(s("",[{chat_id:"42",telegram_user_id:"43"}]),null);
});
test("snapshot ignores incidental response order and includes both live versions and status",async()=>{
  const {snapshot,formatNotification}=await api();
  const s={legalflow:{status:"ok",deployment_id:"abc12345"},providers:[{provider:"groq",status:"http_401"},{provider:"gemini",status:"available",model:"gemini-2.5-flash"}]};
  const a=snapshot({CF_VERSION_METADATA:{id:"def56789"}},s);
  assert.deepEqual(a,snapshot({CF_VERSION_METADATA:{id:"def56789"}},{...s,providers:s.providers.slice().reverse()}));
  assert.match(formatNotification(a,true),/сповіщення активовано/);
  assert.match(formatNotification(a,false),/авторизація \(401\)/);
  assert.notEqual(JSON.stringify(a),JSON.stringify(snapshot({CF_VERSION_METADATA:{id:"other"}},s)));
});
test("notification endpoint is admin only",async()=>{
  const {notifyLegalFlowAdmin}=await api();
  const r=await notifyLegalFlowAdmin(new Request("https://example.test",{method:"POST"}),{ADMIN_TOKEN:"test"});
  assert.equal(r.status,401);
});

test("durable notification is delivered once for initial state and each change, not unchanged status",async()=>{
  const {DatabaseSync}=require("node:sqlite"),{readFileSync}=require("node:fs"),{join}=require("node:path");
  const sqlite=new DatabaseSync(":memory:");
  for(const m of ["0007_collective_ai_telegram.sql","0009_legalflow_notifications.sql"])sqlite.exec(readFileSync(join(__dirname,"../migrations",m),"utf8"));
  sqlite.exec("INSERT INTO telegram_authorized_chats(chat_id,telegram_user_id) VALUES('42','42')");
  const db={prepare(sql){
    const q=sqlite.prepare(sql);
    function bind(...args){return {run:async()=>({meta:{changes:Number(q.run(...args).changes)}}),first:async()=>q.get(...args)||null,all:async()=>({results:q.all(...args)})};}
    return {bind};
  },batch:async statements=>{sqlite.exec("BEGIN");try{const r=[];for(const s of statements)r.push(await s.run());sqlite.exec("COMMIT");return r;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
  let state={telegram:{status:"connected",expected_bot:true},legalflow:{status:"ok",deployment_id:"v1"},providers:[{provider:"groq",status:"http_401"}]};
  const options={collect:async()=>state,flush:async(env,limit,id)=>sqlite.prepare("UPDATE telegram_outbox SET delivery_status='sent',telegram_message_id='1' WHERE id=? AND delivery_status='pending'").run(id)};
  const {sendLegalFlowNotification}=await api();
  const env={DB:db,CF_VERSION_METADATA:{id:"s1"}};
  assert.equal((await sendLegalFlowNotification(env,options)).telegram_accepted,true);
  assert.equal((await sendLegalFlowNotification(env,options)).status,"unchanged");
  assert.equal(sqlite.prepare("SELECT count(*) n FROM telegram_outbox").get().n,1);
  state={...state,providers:[{provider:"groq",status:"available"}]};
  assert.equal((await sendLegalFlowNotification(env,options)).telegram_accepted,true);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM telegram_outbox").get().n,2);
  sqlite.exec("UPDATE telegram_authorized_chats SET enabled=0 WHERE chat_id='42'");
  assert.equal((await sendLegalFlowNotification(env,options)).status,"recipient_not_authorized");
  sqlite.close();
});
