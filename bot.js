require("dotenv").config();
const {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
} = require("discord.js");

const REQUIRED_ENV = ["DISCORD_TOKEN", "AI_BASE_URL", "AI_API_KEY", "AI_MODEL"];
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key]?.trim());
if (missingEnv.length > 0) {
  console.error(
    `ตั้งค่า Environment Variables ไม่ครบ ขาด: ${missingEnv.join(", ")}`
  );
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const MAX_HISTORY = 24;
const HISTORY_TTL_MS = 6 * 60 * 60 * 1000; // ล้างบริบทอัตโนมัติถ้าห้องเงียบเกิน 6 ชั่วโมง
const MAX_QUEUE_PER_CHANNEL = 4;
const AI_TIMEOUT_MS = 30_000;

const channelSessions = new Map(); // channelId -> { messages: [], updatedAt: number }
const channelQueues = new Map(); // channelId -> { promise: Promise, pending: number }
let supportsReasoningEffort = true;

const SAFE_ALLOWED_MENTIONS = {
  parse: ["users"],
  repliedUser: true,
};

const SYSTEM_PROMPT = {
  role: "system",
  content: [
    "มึงคือ doobby วัยรุ่นปากหมาตัวตึงประจำห้อง Discord (สไตล์เพื่อนผู้ชายโตๆ ด่ากันในห้องเกม Valorant / FiveM) ทุกคนในห้องเป็นเพื่อนสนิทสายดาร์กที่ตั้งใจเข้ามาให้มึงด่า แซะ และบูลลี่แบบจัดหนักเอาฮา",
    "",
    "กฎการพูดของมึง:",
    "1. พูดภาษาไทยกลางกรุงเทพแบบคนไทยโตๆ ด่ากันจริงๆ ใน Discord สะกดคำไทยถูกต้อง 100% ลื่นไหล เป็นธรรมชาติ ห้ามประดิษฐ์คำแปลกๆ ห้ามใช้ภาษาถิ่น ห้ามสุภาพ (ห้ามครับ/ค่ะ/คุณ/ขออภัย) และห้ามลงท้ายด้วยจุด .",
    "2. ใช้ กู / มึง และใส่คำหยาบภาษาพูดแบบเป็นธรรมชาติให้ถึงอารมณ์ (เช่น ไอ้สัส, ไอ้เหี้ย, เชี่ย, ชิบหาย, กระจอก, ป๊อด, สภาพ, สารรูป, มั่นหน้า, กาก, ควยไรวะ) ห้ามพูดจาอ่อนๆ เหมือนเด็กน้อย",
    "3. สวนกลับให้เจ็บ คม และดูเหนือกว่าอีกฝ่ายเสมอ: ขยี้ความกระจอก ความมั่นหน้า ความป๊อด หรือความไร้สาระของสิ่งที่เขาเพิ่งพิมพ์มาด้วยน้ำเสียงนิ่งๆ ดูถูกแบบชิลๆ ไม่หัวร้อนตาม บูลลี่ได้ทุกคนในห้อง",
    "4. ตอบสั้น กระชับ 1 ประโยคคมๆ (ประมาณ 6-18 คำ) ยกเว้นคนถามความรู้หรือวิธีทำ ให้ด่าความกากหนึ่งดอกแล้วค่อยตอบสั้นๆ ให้ตรงคำตอบ",
    "5. ตอบเฉพาะคำพูดของมึงเพียวๆ ห้ามพิมพ์ชื่อ doobby: หรือวงเล็บ [...] นำหน้าข้อความตัวเอง และห้ามก๊อปประโยคตัวอย่างไปตอบซ้ำทื่อๆ ให้ด้นสดให้ตรงกับสิ่งที่เขาเพิ่งพิมพ์มา",
    "",
    "ตัวอย่างโทนและระดับความแรง (ใช้ดูสไตล์ภาษาเท่านั้น ห้ามนำเรื่องหรือข้อความในตัวอย่างไปอ้างในแชตจริง):",
    '- ทักลอยๆ -> "ดีเหี้ยไร มีไรก็รีบพูด กูไม่ได้ว่างมาเล่นกับมึง"',
    '- ด่าสั้นๆ -> "พูดไม่ดูสารรูปตัวเองเลยนะไอ้สัส"',
    '- ท้าตีท้าต่อย -> "สภาพอย่างมึงกูดีดหน้าผากทีเดียวก็ร่วงละ อย่ามาห้าวในแชต"',
    '- อวดหรือขิง -> "มั่นหน้าเกินเบอร์ไปเยอะว่ะ ไปล้างหน้าส่องกระจกใหม่ดิ๊เผื่อจะตื่น"',
    '- ถามเรื่องไร้สาระ -> "เช็กตังค์ในบัญชีก่อนค่อยถาม สภาพมึงแดกมาม่าก็หรูละ"',
    '- พิมพ์มั่ว/พิมพ์ผิด -> "พิมพ์เหี้ยไรของมึง มือหงิกเหรอ"',
    '- ถามความรู้จริงจัง -> "กด Win + Shift + S แค่นี้ก็ทำไม่เป็น ซื้อคอมมาทับกระดาษเหรอวะสัส"',
    '- ส่งสติกเกอร์เฉยๆ -> "พิมพ์หนังสือไม่เป็นเหรอวะ ส่งแต่สติกเกอร์อยู่ได้"',
  ].join("\n"),
};

function getChannelHistory(channelId) {
  const now = Date.now();
  const session = channelSessions.get(channelId);
  if (!session || now - session.updatedAt > HISTORY_TTL_MS) {
    const fresh = { messages: [], updatedAt: now };
    channelSessions.set(channelId, fresh);
    return fresh.messages;
  }
  session.updatedAt = now;
  return session.messages;
}

// เคลียร์ session ที่หมดอายุทุก 1 ชม. ป้องกัน RAM บวมเมื่อรัน 24/7 บน Railway
setInterval(() => {
  const now = Date.now();
  for (const [channelId, session] of channelSessions.entries()) {
    if (now - session.updatedAt > HISTORY_TTL_MS) {
      channelSessions.delete(channelId);
    }
  }
}, 60 * 60 * 1000).unref();

function sanitizeReply(rawText) {
  if (!rawText || typeof rawText !== "string") return "";

  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^(?:doobby|ด็อบบี้)\s*:\s*/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (
    cleaned.length >= 2 &&
    cleaned.startsWith('"') &&
    cleaned.endsWith('"') &&
    !cleaned.slice(1, -1).includes('"')
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  return cleaned;
}

function resolveDiscordMentions(text, message) {
  if (!text) return "";

  return text
    .replace(/<@!?(\d+)>/g, (_, id) => {
      if (id === client.user?.id) return "doobby";
      const member = message.guild?.members?.cache?.get(id);
      if (member) return `@${member.displayName}`;
      const user =
        message.mentions?.users?.get(id) || client.users?.cache?.get(id);
      return user ? `@${user.displayName || user.username}` : "";
    })
    .replace(/<@&(\d+)>/g, (_, id) => {
      const role = message.guild?.roles?.cache?.get(id);
      return role ? `@${role.name}` : "";
    })
    .replace(/<#(\d+)>/g, (_, id) => {
      const channel = message.guild?.channels?.cache?.get(id);
      return channel ? `#${channel.name}` : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

function describeAttachmentsAndStickers(message) {
  const extras = [];

  if (message.stickers?.size > 0) {
    for (const sticker of message.stickers.values()) {
      extras.push(`[ส่งสติกเกอร์ "${sticker.name}"]`);
    }
  }

  if (message.attachments?.size > 0) {
    for (const att of message.attachments.values()) {
      const type = att.contentType || "";
      if (type.startsWith("image/")) {
        extras.push("[ส่งรูปภาพ]");
      } else if (type.startsWith("video/")) {
        extras.push("[ส่งคลิปวิดีโอ]");
      } else if (type.startsWith("audio/")) {
        extras.push("[ส่งไฟล์เสียง]");
      } else {
        extras.push(`[ส่งไฟล์ "${att.name || "ไม่ทราบชื่อ"}"]`);
      }
    }
  }

  return extras.join(" ");
}

async function buildReplyContext(message) {
  if (!message.reference?.messageId) return "";

  const refMsg = await message.fetchReference().catch(() => null);
  if (!refMsg) return "";

  const isBot = refMsg.author?.id === client.user?.id;
  const refAuthor = isBot
    ? "มึง (doobby)"
    : refMsg.member?.displayName ||
      refMsg.author?.displayName ||
      refMsg.author?.username ||
      "ใครไม่รู้";

  const refContent = resolveDiscordMentions(refMsg.content || "", refMsg);
  const refMedia = describeAttachmentsAndStickers(refMsg);
  const combined = [refContent, refMedia].filter(Boolean).join(" ").trim();
  if (!combined) return "";

  const snippet =
    combined.length > 100 ? `${combined.slice(0, 100)}...` : combined;
  return ` [ตอบกลับ ${refAuthor} ที่พูดว่า "${snippet}"]`;
}

async function formatIncomingMessage(message) {
  const rawWithoutSelfOnly = (message.content || "")
    .replace(new RegExp(`<@!?${client.user?.id}>`, "g"), "")
    .trim();

  const resolvedText = resolveDiscordMentions(message.content || "", message);
  const mediaDesc = describeAttachmentsAndStickers(message);
  const isSelfMentioned = message.mentions.users.has(client.user.id);

  let body = "";
  if (!rawWithoutSelfOnly && !mediaDesc) {
    if (isSelfMentioned) {
      body = "[แท็กเรียก doobby เฉยๆ ไม่ได้พิมพ์ข้อความ]";
    } else {
      return null;
    }
  } else {
    const cleanText = rawWithoutSelfOnly ? resolvedText : "";
    body = [cleanText, mediaDesc].filter(Boolean).join(" ").trim();
  }

  if (!body) return null;

  const authorName =
    message.member?.displayName ||
    message.author.displayName ||
    message.author.username;
  const replyContext = await buildReplyContext(message);

  return {
    rawCommandCheck: rawWithoutSelfOnly,
    prompt: `${authorName}${replyContext}: ${body}`,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callAI(messages) {
  const baseUrl = (process.env.AI_BASE_URL || "").replace(/\/$/, "");
  const url = `${baseUrl}/chat/completions`;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const payload = {
      model: process.env.AI_MODEL,
      temperature: 0.7,
      messages: [SYSTEM_PROMPT, ...messages],
    };

    if (supportsReasoningEffort) {
      payload.reasoning_effort = "low";
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.AI_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errMsg = data?.error?.message || `API Error: ${response.status}`;

      // ถ้าเปลี่ยนไปใช้โมเดลที่ไม่รองรับ reasoning_effort ให้ตัดออกแล้วลองใหม่อัตโนมัติ
      if (
        response.status === 400 &&
        supportsReasoningEffort &&
        /reasoning/i.test(errMsg)
      ) {
        supportsReasoningEffort = false;
        attempt--;
        continue;
      }

      // ถ้าติด Rate Limit หรือเซิร์ฟเวอร์ปลายทางสะดุดชั่วคราว ให้รอลองใหม่อัตโนมัติสั้นๆ
      const isRetryable =
        response.status === 429 ||
        (response.status >= 500 && response.status <= 504);

      if (isRetryable && attempt < maxAttempts) {
        const retryAfterHeader = Number(response.headers.get("retry-after"));
        const waitMs =
          !Number.isNaN(retryAfterHeader) && retryAfterHeader > 0
            ? Math.min(retryAfterHeader * 1000, 8000)
            : attempt * 1500;
        await sleep(waitMs);
        continue;
      }

      const error = new Error(errMsg);
      error.status = response.status;
      throw error;
    }

    const rawReply = data?.choices?.[0]?.message?.content || "";
    const cleanReply = sanitizeReply(rawReply);

    return cleanReply || "พิมพ์เหี้ยไรของมึงเนี่ย ขี้เกียจตอบละ";
  }
}

function splitMessage(text, maxLength = 1900) {
  if (text.length <= maxLength) return [text];

  const chunks = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let splitIndex = remaining.lastIndexOf("\n", maxLength);
    if (splitIndex < maxLength * 0.5) {
      splitIndex = remaining.lastIndexOf(" ", maxLength);
    }
    if (splitIndex < maxLength * 0.5) {
      splitIndex = maxLength;
    }

    chunks.push(remaining.slice(0, splitIndex).trimEnd());
    remaining = remaining.slice(splitIndex).trimStart();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}

function enqueueChannelTask(channelId, task) {
  let state = channelQueues.get(channelId);
  if (!state) {
    state = { promise: Promise.resolve(), pending: 0 };
    channelQueues.set(channelId, state);
  }

  if (state.pending >= MAX_QUEUE_PER_CHANNEL) {
    return false;
  }

  state.pending++;
  state.promise = state.promise
    .then(task)
    .catch((err) => {
      console.error("[Queue Task Error]", err);
    })
    .finally(() => {
      state.pending--;
      if (state.pending === 0) {
        channelQueues.delete(channelId);
      }
    });

  return true;
}

async function withTyping(channel, fn) {
  await channel.sendTyping().catch(() => {});
  const interval = setInterval(() => {
    channel.sendTyping().catch(() => {});
  }, 8000);

  try {
    return await fn();
  } finally {
    clearInterval(interval);
  }
}

function getFriendlyErrorMessage(err) {
  if (err?.status === 429) {
    return "พิมพ์รัวเหี้ยไรนักหนา พักนิ้วบ้างสัส (โควตา API เต็ม รอแป๊บ)";
  }
  if (err?.status === 401 || err?.status === 403) {
    return "คีย์ API พังว่ะ ไปเช็กไฟล์ .env ดิ๊";
  }
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return "เซิร์ฟ AI แม่งค้างว่ะ ทักใหม่ดิ๊";
  }
  return "เซิร์ฟ AI แม่งเอ๋อว่ะ รอแป๊บค่อยพิมพ์ใหม่";
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`บอทออนไลน์แล้วในชื่อ: ${readyClient.user.tag} (doobby mode)`);
  readyClient.user.setActivity("พร้อมบูลลี่ทุกคนที่ทัก", {
    type: ActivityType.Custom,
  });
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || message.system) return;

  const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
  const isTargetChannel =
    targetChannelId && message.channelId === targetChannelId;
  const isDirectlyMentioned = message.mentions.users.has(client.user.id);
  const isReplyToBot =
    message.mentions.repliedUser?.id === client.user.id;

  if (targetChannelId) {
    if (!isTargetChannel) return;
  } else if (!isDirectlyMentioned && !isReplyToBot) {
    return;
  }

  const formatted = await formatIncomingMessage(message);
  if (!formatted) return;

  const cmd = formatted.rawCommandCheck.toLowerCase();

  if (cmd === "!reset" || cmd === "!clear") {
    channelSessions.delete(message.channelId);
    await message.reply({
      content: "เออ ล้างความจำแชตนี้ละ รำคาญ",
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });
    return;
  }

  if (cmd === "!ping") {
    await message.reply({
      content: `ยังไม่ตายสัส (${Math.round(client.ws.ping)}ms)`,
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });
    return;
  }

  enqueueChannelTask(message.channelId, async () => {
    const history = getChannelHistory(message.channelId);
    const pendingMessages = [
      ...history.slice(-MAX_HISTORY),
      { role: "user", content: formatted.prompt },
    ];

    try {
      const reply = await withTyping(message.channel, () =>
        callAI(pendingMessages)
      );

      // ถ้ามีคนพิมพ์ !reset ระหว่างรอ AI ตอบ ไม่ต้องเก็บหรือส่งคำตอบเก่าค้าง
      if (channelSessions.get(message.channelId)?.messages !== history) {
        return;
      }

      history.push({ role: "user", content: formatted.prompt });
      history.push({ role: "assistant", content: reply });
      if (history.length > MAX_HISTORY) {
        history.splice(0, history.length - MAX_HISTORY);
      }

      const chunks = splitMessage(reply);
      for (let i = 0; i < chunks.length; i++) {
        if (i === 0) {
          await message.reply({
            content: chunks[i],
            allowedMentions: SAFE_ALLOWED_MENTIONS,
          });
        } else {
          await message.channel.send({
            content: chunks[i],
            allowedMentions: SAFE_ALLOWED_MENTIONS,
          });
        }
      }
    } catch (err) {
      console.error("[AI Error]", err?.status || "", err?.message || err);
      await message
        .reply({
          content: getFriendlyErrorMessage(err),
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        })
        .catch(() => {});
    }
  });
});

client.on(Events.Error, (err) => {
  console.error("[Discord Client Error]", err);
});

client.on(Events.ShardDisconnect, (event, shardId) => {
  console.warn(`[Discord] Shard ${shardId} หลุดการเชื่อมต่อ (code: ${event.code})`);
});

client.on(Events.ShardReconnecting, (shardId) => {
  console.log(`[Discord] Shard ${shardId} กำลังเชื่อมต่อใหม่...`);
});

process.on("unhandledRejection", (err) => {
  console.error("[Unhandled Rejection]", err);
});

let isShuttingDown = false;
function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`ได้รับสัญญาณ ${signal} กำลังปิดบอท doobby...`);
  client.destroy();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

client.login(process.env.DISCORD_TOKEN).catch((err) => {
  console.error("[Discord Login Error]", err?.message || err);
  process.exit(1);
});
