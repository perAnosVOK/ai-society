const test=require("node:test"),assert=require("node:assert/strict");
const fixture=()=>({status:"ok",version:"0.3.1",deployment_id:"deploy001",paused:false,research_enabled:true,
  model:{configured:true,provider:"workers-ai",name:"test-model",state:"proposal_saved",daily_reserved:1,daily_limit:6},
  scheduler:{state:"completed",last_started_at:"2026-12-18T12:00:00Z",last_finished_at:"2026-12-18T12:00:10Z",error_count:0},
  counts:{observations:3,projects:1,proposals:1,finished_cycles:1},project_states:[{status:"IDEA",n:1}],recent_projects:[{id:"p1",name:"Example",status:"IDEA"}],
  ledger:{booked_entries:0,revenue_cents:0,cost_cents:0,net_cents:0}});
test("snapshot fingerprint ignores routine cycles but includes material status, project, deployment and ledger updates",async()=>{
  const {zeroFingerprint:f,digestDay}=await import("../src/zero-notifications.js");
  const a=fixture(),b=fixture();b.counts.observations=4;b.counts.finished_cycles=2;b.model.daily_reserved=2;
  assert.equal(f(a),f(b));
  b.model.state="provider_backoff";assert.notEqual(f(a),f(b));
  b.model.state="proposal_saved";b.counts.projects=2;assert.notEqual(f(a),f(b));
  assert.equal(digestDay(new Date("2026-12-18T06:59:00Z")),null);
  assert.equal(digestDay(new Date("2026-12-18T07:10:00Z")),"2026-12-18");
});
test("commands and status formatting do not claim a validated business",async()=>{
  const {parseZeroCommand:p,formatZero}=await import("../src/zero-status.js");
  assert.equal(p("/zero_status@ok_ai_society_bot"),"/zero_status");
  assert.equal(p("arbitrary request"),null);
  assert.match(formatZero(fixture()),/не перевірена/);
  assert.match(formatZero(fixture()),/не підтвердження виплати/);
});
test("authenticated notify endpoint, single pinned owner, dedup and next report",async()=>{
  const {DatabaseSync}=require("node:sqlite"),{readFileSync}=require("node:fs"),{join}=require("node:path");
  const sql=new DatabaseSync(":memory:");
  for(const m of ["0007_collective_ai_telegram.sql","0009_legalflow_notifications.sql","0010_zero_notifications.sql"])sql.exec(readFileSync(join(__dirname,"../migrations",m),"utf8"));
  sql.exec("INSERT INTO telegram_authorized_chats(chat_id,telegram_user_id) VALUES('42','42'),('43','43');INSERT INTO legalflow_notification_recipient(singleton,chat_id) VALUES(1,'42')");
  const db={prepare(stmt){const q=sql.prepare(stmt);return {bind(...a){return {run:async()=>({meta:{changes:Number(q.run(...a).changes)}}),first:async()=>q.get(...a)||null,all:async()=>({results:q.all(...a)})}}}},batch:async ss=>{sql.exec("BEGIN");try{const result=[];for(const s of ss)result.push(await s.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
  const {sendZeroNotification,notifyZeroAdmin}=await import("../src/zero-notifications.js");
  const {isZeroOwner}=await import("../src/zero-status.js");
  assert.equal(await isZeroOwner(db,"42","42"),true);assert.equal(await isZeroOwner(db,"43","43"),false);
  assert.equal((await notifyZeroAdmin(new Request("https://example.test",{method:"POST"}),{ADMIN_TOKEN:"test"})).status,401);
  let s=fixture();
  const opts={read:async()=>s,expectedBot:async()=>true,now:new Date("2026-12-18T09:00:00Z"),flush:async(env,limit,id)=>sql.prepare("UPDATE telegram_outbox SET delivery_status='sent',telegram_message_id='1' WHERE id=? AND delivery_status='pending'").run(id)};
  assert.equal((await sendZeroNotification({DB:db},opts)).telegram_accepted,true);
  assert.equal((await sendZeroNotification({DB:db},opts)).status,"unchanged");
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM telegram_outbox").get().n,1);
  s=fixture();s.counts.projects=2;
  assert.equal((await sendZeroNotification({DB:db},opts)).telegram_accepted,true);
  opts.now=new Date("2026-12-19T07:10:00Z");
  assert.equal((await sendZeroNotification({DB:db},opts)).telegram_accepted,true);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM telegram_outbox").get().n,3);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM telegram_outbox WHERE chat_id<>'42'").get().n,0);
  sql.exec("UPDATE telegram_authorized_chats SET enabled=0 WHERE chat_id='42'");
  assert.equal((await sendZeroNotification({DB:db},opts)).status,"recipient_not_authorized");
  sql.close();
});

test("pilot stage and crypto receipt changes trigger alerts; anonymous counts alone do not",async()=>{
 const {zeroFingerprint}=await import("../src/zero-notifications.js");
 const {formatZero}=await import("../src/zero-status.js");
 const a=fixture();a.pilots=[{slug:"csv-inspector",state:"testing",anonymous_uses:1,price_interests:0}];a.payments={confirmed_test:0,confirmed_real:0};
 const b=structuredClone(a);b.pilots[0].anonymous_uses=2;
 assert.equal(zeroFingerprint(a),zeroFingerprint(b));
 b.pilots[0].state="commerce_ready";assert.notEqual(zeroFingerprint(a),zeroFingerprint(b));
 b.pilots[0].state="testing";b.payments.confirmed_test=1;assert.notEqual(zeroFingerprint(a),zeroFingerprint(b));
 assert.match(formatZero(b),/тестові 1, реальні 0/);
});

test("live product/checkout link checks, public URLs in Telegram, and explicit sale state",async()=>{
 const {readZero,formatZero}=await import("../src/zero-status.js");
 const {zeroFingerprint}=await import("../src/zero-notifications.js");
 const s=fixture(),origin="https://ai-zero.vitaliy-sopruk.workers.dev";
 const link=origin+"/products/csv-inspector", checkout=link+"/checkout";
 s.pilots=[{slug:"csv-inspector",name:"CSV Row Inspector",state:"testing",anonymous_uses:1,price_interests:0,public_url:link,checkout_url:checkout,sale_mode:"testnet"},
 {slug:"fake",state:"testing",public_url:"https://other.example/products/fake",checkout_url:"https://other.example/pay",sale_mode:"unpublished"}];
 const calls=[];
 const checked=await readZero({AI_ZERO:{snapshot:async()=>s}},async(url,opts)=>{
  calls.push([url,opts.method,opts.redirect]);
  return new Response(url===link?'const slug="csv-inspector",example=[];':"TESTNET — no real payment");
 });
 assert.deepEqual(calls,[[link,"GET","manual"],[checkout,"GET","manual"]]);
 assert.equal(checked.pilots[0].public_check.state,"reachable");
 assert.equal(checked.pilots[1].public_url,null);
 const msg=formatZero(checked);
 assert.ok(msg.includes(link));assert.ok(msg.includes(checkout));
 assert.match(msg,/НЕ активовано, тестова каса/);assert.match(msg,/HTTP 200/);
 assert.doesNotMatch(msg,/other\.example/);
 const changed=structuredClone(checked);changed.pilots[0].sale_mode="mainnet";
 assert.notEqual(zeroFingerprint(checked),zeroFingerprint(changed));
 changed.pilots[0].sale_mode="testnet";changed.pilots[0].public_check.state="http_error";
 assert.notEqual(zeroFingerprint(checked),zeroFingerprint(changed));
 const errors=await readZero({AI_ZERO:{snapshot:async()=>s}},async()=>new Response("not found",{status:404}));
 assert.match(formatZero(errors),/бот не підтвердив доступність \(HTTP 404\)/);
 const wrong=await readZero({AI_ZERO:{snapshot:async()=>s}},async()=>new Response("wrong page"));
 assert.equal(wrong.pilots[0].checkout_check.state,"unexpected_content");
});

test("promotion pages and legal payment block in owner report",async()=>{const {formatZero}=await import("../src/zero-status.js");const s=fixture();s.pilots=[{slug:"csv-inspector",state:"testing",sale_mode:"payment_blocked",public_url:"https://ai-zero.vitaliy-sopruk.workers.dev/products/csv-inspector",guide_url:"https://ai-zero.vitaliy-sopruk.workers.dev/guides/csv-inspector",anonymous_uses:0,price_interests:0}];s.promotion={sitemap:"https://ai-zero.vitaliy-sopruk.workers.dev/sitemap.xml",indexnow:{last_result:"pending_verification",last_http:202},sources:[{slug:"csv-inspector",source:"ai-society",sessions:1,uses:0,interests:0}]};const msg=formatZero(s);assert.match(msg,/реальна оплата не активована/);assert.match(msg,/IndexNow/);assert.match(msg,/HTTP 202/);assert.match(msg,/AI Society: сесій 1/);assert.match(msg,/guides\/csv-inspector/);});

test("new demand state triggers a distinct one-time owner alert; free product remains accessible",async()=>{
 const {zeroFingerprint,newDemandReady}=await import("../src/zero-notifications.js");
 const {formatZero}=await import("../src/zero-status.js");const s=fixture();
 s.pilots=[{slug:"calendar-difference",name:"Calendar Date Difference",state:"testing",sale_mode:"free_only",public_url:"https://ai-zero.vitaliy-sopruk.workers.dev/products/calendar-difference",internal_route_http:200,public_check:{state:"http_error",http_status:404},anonymous_uses:20,price_interests:3}];
 s.demand_policy={owner_approval_required:true,threshold:{minDays:7,minUses:20,minInterest:3,minRatio:0.1,minActiveDays:3,minInterestDays:2}};
 const prev=zeroFingerprint(s);s.pilots[0].state="commerce_ready";assert.deepEqual(newDemandReady(prev,s),["calendar-difference"]);
 assert.deepEqual(newDemandReady(zeroFingerprint(s),s),[]);
 const out=formatZero(s);assert.match(out,/офіційні платіжні канали/);assert.match(out,/Продукт лишається безплатним/);assert.match(out,/внутрішній маршрут HTTP 200/);assert.match(out,/Оплата заблокована/);
});
