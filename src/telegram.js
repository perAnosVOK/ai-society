import { parseZeroCommand, isZeroOwner, zeroCommandText } from "./zero-status.js";
import { parseLegalFlowCommand, isLegalFlowPrefix, getLegalFlowResponse, getLegalFlowAIText } from "./legalflow-telegram.js";
import { answerWithGeminiGroq } from "./free-participants.js";
// Telegram transport for the AI council. No provider calls are made here.
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8" }
});
const uid = () => crypto.randomUUID();
const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();
const one = (db, sql, ...args) => db.prepare(sql).bind(...args).first();

async function sendTelegram(env, chatId, text) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Telegram HTTP ${response.status}`);
  const data = await response.json();
  if (!data.ok) throw new Error("Telegram sendMessage rejected");
  return data.result?.message_id;
}

export async function flushTelegramOutbox(env, limit = 10, onlyId = null) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const rows = onlyId
    ? await env.DB.prepare("SELECT id, chat_id, message_text FROM telegram_outbox WHERE delivery_status='pending' AND id=?").bind(onlyId).all()
    : await env.DB.prepare("SELECT id, chat_id, message_text FROM telegram_outbox WHERE delivery_status='pending' ORDER BY created_at,id LIMIT ?").bind(limit).all();
  for (const item of rows.results || []) {
    if(item.id.startsWith("lf-notice:")||item.id.startsWith("zero-notice:")) {
      const authorized=await one(env.DB,"SELECT a.chat_id FROM telegram_authorized_chats a JOIN legalflow_notification_recipient n ON a.chat_id=n.chat_id WHERE n.singleton=1 AND a.chat_id=? AND a.telegram_user_id=a.chat_id AND a.enabled=1",item.chat_id);
      if(!authorized) {
        await run(env.DB,"UPDATE telegram_outbox SET delivery_status='failed',last_error='recipient not authorized' WHERE id=? AND delivery_status='pending'",item.id);
        continue;
      }
    }
    // Claim first to avoid duplicate sends from concurrent webhook requests.
    const claim = await run(env.DB,
      "UPDATE telegram_outbox SET delivery_status = 'failed', attempts = attempts + 1 WHERE id = ? AND delivery_status = 'pending'",
      item.id);
    if (!claim.meta?.changes) continue;
    try {
      const telegramMessageId = await sendTelegram(env, item.chat_id, item.message_text);
      await run(env.DB,
        "UPDATE telegram_outbox SET delivery_status = 'sent', telegram_message_id = ?, sent_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?",
        String(telegramMessageId || ""), item.id);
    } catch (error) {
      await run(env.DB,
        "UPDATE telegram_outbox SET delivery_status = 'pending', last_error = ? WHERE id = ? AND attempts < 5",
        String(error?.message || "delivery failed").slice(0, 200), item.id);
    }
  }
}

async function queueMessage(db, chatId, text, conversationId = null) {
  await run(db,
    "INSERT INTO telegram_outbox (id, conversation_id, chat_id, message_text) VALUES (?, ?, ?, ?)",
    uid(), conversationId, chatId, text);
}

function validWebhookSecret(request, env) {
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  return typeof secret === "string" && secret.length >= 16 &&
    request.headers.get("X-Telegram-Bot-Api-Secret-Token") === secret;
}

export async function handleTelegramWebhook(request, env, ctx) {
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  if (!validWebhookSecret(request, env)) return reply({ error: "Unauthorized" }, 401);
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return reply({ error: "Telegram not configured" }, 503);
  if (Number(request.headers.get("content-length") || 0) > 65536) return reply({ error: "Payload too large" }, 413);

  let update;
  try { update = await request.json(); } catch { return reply({ error: "Invalid JSON" }, 400); }
  if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return reply({ error: "Invalid update" }, 400);
  const message = update.message;
  const chatId = message?.chat?.id == null ? null : String(message.chat.id);
  const userId = message?.from?.id == null ? null : String(message.from.id);
  const body = typeof message?.text === "string" ? message.text.trim() : "";
  const db = env.DB;
  let newConversationId = null;
  let legalflowJob = null;
  let zeroJob = null;
  const updateId = String(update.update_id);

  const receipt = await run(db,
    "INSERT OR IGNORE INTO telegram_update_receipts (update_id, chat_id) VALUES (?, ?)",
    updateId, chatId);
  if (!receipt.meta?.changes) return reply({ ok: true, duplicate: true });

  try {
    if (chatId && userId && message?.chat?.type === "private") {
      if (body === "/start" || body.startsWith("/start@")) {
        await queueMessage(db, chatId,
          "AI Society: ваш Telegram chat ID: " + chatId +
          "\nПередайте администратору только этот ID (не токен). После подтверждения доступа можно отправлять вопросы.\nLegalFlow: /legalflow");
      } else {
        const allowed = await one(db,
          "SELECT chat_id FROM telegram_authorized_chats WHERE chat_id = ? AND telegram_user_id = ? AND enabled = 1",
          chatId, userId);
        if (!allowed) {
          await queueMessage(db, chatId, "AI Society: доступ пока не разрешён. Отправьте /start для получения chat ID.");
        } else if (parseZeroCommand(body)) {
          if(!await isZeroOwner(db,chatId,userId))await queueMessage(db,chatId,"AI ZERO: доступ лише для власника.");
          else {
            zeroJob=parseZeroCommand(body);
            await queueMessage(db,chatId,"AI ZERO: отримую інформацію.");
          }
        } else if (parseLegalFlowCommand(body)==="/society") {
          await run(db,"DELETE FROM telegram_legalflow_mode WHERE chat_id=?",chatId);
          await queueMessage(db,chatId,"AI Society: звичайні питання знову передаються моделям.");
        } else if (parseLegalFlowCommand(body)||isLegalFlowPrefix(body)||
          await one(db,"SELECT chat_id FROM telegram_legalflow_mode WHERE chat_id=?",chatId)) {
          await run(db,"INSERT OR IGNORE INTO telegram_legalflow_mode (chat_id) VALUES (?)",chatId);
          const command=parseLegalFlowCommand(body);
          // LegalFlow mode never passes ordinary text, photos or files to an AI provider.
          if(!command) {
            await queueMessage(db,chatId,"LegalFlow: не надсилайте документи або персональні дані. Скористайтесь /legalflow або /society.");
          } else {
            const response=await getLegalFlowResponse(env,chatId,updateId,command);
            if(response.kind==="ai_status"||response.kind==="ai_draft") {
              legalflowJob=response;
              await queueMessage(db,chatId,"LegalFlow: перевіряю моделі. Зачекайте.");
            } else await queueMessage(db,chatId,response.text||"LegalFlow: запит завершено.");
          }
        } else if (body === "/status") {
          const recent = await one(db,
            "SELECT id, status FROM ai_conversations WHERE telegram_chat_id = ? ORDER BY created_at DESC LIMIT 1",
            chatId);
          await queueMessage(db, chatId, recent
            ? `Последний вопрос: ${recent.id}\nСтатус: ${recent.status}`
            : "Вопросов пока нет.");
        } else if (body.startsWith("/") || !body) {
          await queueMessage(db, chatId, "Отправьте вопрос обычным сообщением или используйте /status.");
        } else if (body.length > 4000) {
          await queueMessage(db, chatId, "Вопрос слишком длинный (максимум 4000 символов).");
        } else {
          const conversationId = uid();
          await run(db,
            "INSERT INTO ai_conversations (id, telegram_chat_id, telegram_user_id, question) VALUES (?, ?, ?, ?)",
            conversationId, chatId, userId, body);
          await queueMessage(db, chatId,
            "Вопрос сохранён: " + conversationId + "\nЗапрашиваю независимые ответы Gemini и Groq.",
            conversationId);
          newConversationId = conversationId;
        }
      }
    }
    await run(db, "UPDATE telegram_update_receipts SET processed_at = CURRENT_TIMESTAMP WHERE update_id = ?", updateId);
  } catch (error) {
    // A retry should be able to reprocess an update after a database error.
    await run(db, "DELETE FROM telegram_update_receipts WHERE update_id = ?", updateId);
    console.error("Telegram webhook processing failed", String(error?.message || error));
    return reply({ error: "Processing failed" }, 503);
  }
  ctx?.waitUntil?.(flushTelegramOutbox(env));
  if(zeroJob)ctx?.waitUntil?.((async()=>{
    try{
      const text=await zeroCommandText(env,zeroJob);
      for(const chunk of text.match(/[\s\S]{1,3500}/g)||[])await queueMessage(db,chatId,chunk);
      await flushTelegramOutbox(env);
    }catch{
      await queueMessage(db,chatId,"AI ZERO: інформація тимчасово недоступна.");
      await flushTelegramOutbox(env);
    }
  })());
  if (legalflowJob) ctx?.waitUntil?.((async()=>{
    try {
      const text=await getLegalFlowAIText(env,legalflowJob);
      for(const chunk of text.match(/[\s\S]{1,3500}/g)||[])await queueMessage(db,chatId,chunk);
      await flushTelegramOutbox(env);
    } catch {
      await queueMessage(db,chatId,"LegalFlow: перевірка моделей тимчасово не вдалася.");
      await flushTelegramOutbox(env);
    }
  })());
  if (newConversationId) ctx?.waitUntil?.(answerWithGeminiGroq(env, newConversationId).then(() => flushTelegramOutbox(env)));
  return reply({ ok: true });
}

export async function authorizeTelegramChat(request, env) {
  if (!env.ADMIN_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`) {
    return reply({ error: "Unauthorized" }, 401);
  }
  let data;
  try { data = await request.json(); } catch { return reply({ error: "Invalid JSON" }, 400); }
  const chatId = String(data?.chat_id || "");
  const userId = String(data?.telegram_user_id || "");
  if (!/^-?\d{1,20}$/.test(chatId) || !/^\d{1,20}$/.test(userId) || chatId !== userId) {
    return reply({ error: "For private chats, chat_id must equal telegram_user_id" }, 400);
  }
  await run(env.DB,
    "INSERT INTO telegram_authorized_chats (chat_id, telegram_user_id, enabled) VALUES (?, ?, 1) ON CONFLICT(chat_id) DO UPDATE SET telegram_user_id = excluded.telegram_user_id, enabled = 1",
    chatId, userId);
  return reply({ ok: true, chat_id: chatId });
}

export async function registerTelegramWebhook(request, env) {
  if (!env.ADMIN_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`) {
    return reply({ error: "Unauthorized" }, 401);
  }
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET || env.TELEGRAM_WEBHOOK_SECRET.length < 16) {
    return reply({ error: "Telegram secrets are not configured" }, 503);
  }
  const webhookUrl = "https://ai-society.vitaliy-sopruk.workers.dev/api/telegram/webhook";
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ["message"],
        drop_pending_updates: false
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      return reply({ ok: false, error: "Telegram rejected webhook registration", telegram_error_code: data.error_code || response.status }, 502);
    }
    return reply({ ok: true, webhook_url: webhookUrl });
  } catch (error) {
    console.error("Telegram webhook registration failed", error?.name || "Error");
    return reply({ ok: false, error: "Telegram webhook registration request failed" }, 502);
  }
}
