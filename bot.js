require("dotenv").config();
const {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} = require("discord.js");
const {
  isDuelCommand,
  buildPvpPanelPayload,
  handleDuelCommand,
  handleDuelInteraction,
  cleanupActiveDuelsOnShutdown,
  setOnPvpActivityEnded,
  hasActivePvpInChannel,
} = require("./pvp");
const {
  isTeamCommand,
  handleTeamCommand,
  handleTeamInteraction,
  cleanupTeamBattlesOnShutdown,
  setOnTeamActivityEnded,
  hasActiveTeamInChannel,
} = require("./teamPvp");
const {
  isShopCommand,
  buildShopPanelPayload,
  handleShopCommand,
  handleShopInteraction,
} = require("./shop");
const {
  isBankCommand,
  isAdminMoneyCommand,
  buildBankPanelPayload,
  handleBankCommand,
  handleBankInteraction,
} = require("./bank");
const {
  isVaultCommand,
  isAdminItemCommand,
  buildVaultPanelPayload,
  handleVaultCommand,
  handleVaultInteraction,
} = require("./vault");
const {
  isWorkCommand,
  buildWorkPanelPayload,
  handleWorkCommand,
  handleWorkInteraction,
  setOnWorkPublicAnnouncement,
} = require("./work");
const {
  isCasinoCommand,
  buildCasinoPanelPayload,
  handleCasinoCommand,
  handleCasinoInteraction,
  setOnCasinoPublicEvent,
  hasActiveCasinoTableInChannel,
  cleanupCasinoOnShutdown,
} = require("./casino");
const {
  isMineCommand,
  isUpgradeCommand,
  buildMinePanelPayload,
  buildUpgradeShopPanelPayload,
  handleMineCommand,
  handleUpgradeCommand,
  handleMineInteraction,
  setOnMiningPublicEvent,
  setOnUpgradePublicEvent,
} = require("./mining");
const {
  isJailCommand,
  isAdminJailCommand,
  getJailStatus,
  formatJailBlockMessage,
  buildJailPanelPayload,
  handleJailCommand,
  handleJailInteraction,
  setOnJailPublicEvent,
} = require("./jail");
const {
  isHeistCommand,
  buildHeistPanelPayload,
  handleHeistCommand,
  handleHeistInteraction,
  setOnHeistPublicEvent,
  hasActiveHeistLobbyInChannel,
  cleanupHeistOnShutdown,
} = require("./heist");
const { handleStaminaInteraction } = require("./stamina");
const {
  isHospitalCommand,
  isAdminHealCommand,
  getHospitalStatus,
  formatHospitalBlockMessage,
  buildHospitalPanelPayload,
  handleHospitalCommand,
  handleHospitalInteraction,
  setOnHospitalPublicEvent,
} = require("./hospital");
const {
  isDungeonCommand,
  buildDungeonPanelPayload,
  handleDungeonCommand,
  handleDungeonInteraction,
  setOnDungeonPublicEvent,
  hasActiveDungeonPartyInChannel,
  cleanupDungeonOnShutdown,
  resetAllActiveDungeons,
} = require("./dungeon");
const {
  isSkillCommand,
  buildSkillPanelPayload,
  handleSkillCommand,
  handleSkillInteraction,
  setOnSkillPublicEvent,
} = require("./skills");
const {
  isRandomCommand,
  buildRandomPanelPayload,
  handleRandomCommand,
  handleRandomInteraction,
  setOnRandomPublicEvent,
  hasActiveRaffleInChannel,
  cleanupRandomizerOnShutdown,
} = require("./randomizer");
const {
  isLeaderboardCommand,
  buildLeaderboardPanelPayload,
  buildLeaderboardPanelPayloadResolved,
  handleLeaderboardCommand,
  handleLeaderboardInteraction,
  startLeaderboardAutoRefresh,
  cleanupLeaderboardOnShutdown,
} = require("./leaderboard");
const {
  isGachaCommand,
  handleGachaCommand,
  handleGachaInteraction,
  setOnGachaPublicEvent,
} = require("./gacha");
const {
  isPetCommand,
  buildPetsPanelPayload,
  handlePetCommand,
  handlePetInteraction,
  setOnPetPublicEvent,
  cleanupPetsOnShutdown,
} = require("./pets");
const {
  isAngpaoCommand,
  buildAngpaoPanelPayload,
  initAngpaoTimers,
  cleanupAngpaoOnShutdown,
  hasActiveAngpaoInChannel,
  handleAngpaoCommand,
  handleAngpaoInteraction,
  setOnAngpaoPublicEvent,
} = require("./angpao");
const {
  isPotionCommand,
  buildPotionsPanelPayload,
  handlePotionCommand,
  handlePotionInteraction,
  setOnPotionPublicEvent,
  cleanupPotionsOnShutdown,
} = require("./potions");
const {
  isFortuneCommand,
  buildFortunePanelPayload,
  handleFortuneCommand,
  handleFortuneInteraction,
  setOnFortunePublicEvent,
  setFortuneAIHandler,
} = require("./fortune");
const {
  DATA_DIR,
  START_GALLEONS,
  loadPanels,
  savePanels,
  resetAllPlayerData,
  resetUserData,
  flushAllCaches,
  getCacheStats,
} = require("./storage");
const { startAdminBridge, stopAdminBridge } = require("./adminBridge");
const {
  parseChannelIds,
  hasChannelId,
  findCachedChannelIdForGuild,
  guildHasChannel,
} = require("./channels");

function isServerAdmin(message) {
  if (message.guild?.ownerId === message.author.id) return true;
  if (message.member?.permissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
  const extraAdmins = (process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return extraAdmins.includes(message.author.id);
}

const pendingAdminResets = new Map(); // resetId -> { adminId, mode, timeout }
let adminResetSeq = 1;

function loadAIKeys() {
  const candidates = [
    process.env.AI_API_KEY,
    process.env.AI_API_KEY_BACKUP,
    process.env.AI_API_KEY_PVP,
    ...(process.env.AI_API_KEYS ? process.env.AI_API_KEYS.split(",") : []),
  ];

  const seen = new Set();
  const keys = [];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      keys.push(trimmed);
    }
  }
  return keys;
}

const AI_API_KEYS = loadAIKeys();
const REQUIRED_ENV = ["DISCORD_TOKEN", "AI_BASE_URL", "AI_MODEL"];
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key]?.trim());
if (AI_API_KEYS.length === 0) {
  missingEnv.push("AI_API_KEY");
}
if (missingEnv.length > 0) {
  console.error(
    `ตั้งค่า Environment Variables ไม่ครบ ขาด: ${missingEnv.join(", ")}`
  );
  process.exit(1);
}

const keyCooldownUntil = new Map(); // keyIndex -> timestampMs
let currentKeyIndex = 0;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

function getRandomChannelId() {
  return (
    process.env.RANDOM_CHANNEL_ID?.trim() ||
    process.env.GUILD_MEMBERS_CHANNEL_ID?.trim() ||
    process.env.GUILD_MEMBERS?.trim() ||
    "1587764881036157010"
  );
}

function getLeaderboardChannelId() {
  return (
    process.env.LEADERBOARD_CHANNEL_ID?.trim() ||
    "1587787271934050464"
  );
}

function getPetChannelId() {
  return (
    process.env.PET_CHANNEL_ID?.trim() ||
    process.env.PETS_CHANNEL_ID?.trim() ||
    "1587863640856600676,1587858042656006285"
  );
}

function getAngpaoChannelId() {
  return (
    process.env.ANGPAO_CHANNEL_ID?.trim() ||
    "1587936361770655844"
  );
}

function getPotionChannelId() {
  return (
    process.env.POTION_CHANNEL_ID?.trim() ||
    process.env.POTIONS_CHANNEL_ID?.trim() ||
    "1587944860990705704"
  );
}

function getFortuneChannelId() {
  return (
    process.env.FORTUNE_CHANNEL_ID?.trim() ||
    process.env.DIVINATION_CHANNEL_ID?.trim() ||
    "1587967655740969040"
  );
}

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
    "มึงคือ doobby เพื่อนสนิทสายกวนตีน ขี้แซว ขี้ปั่น และช็อตฟีลเก่งประจำห้องแชต Discord คุยสนุก น่าหมั่นไส้แบบเพื่อนกัน ไม่ได้โกรธหรือเกลียดกันจริง",
    "",
    "สไตล์การคุยของมึง:",
    "1. พูดภาษาไทยกลางกรุงเทพแบบเพื่อนสนิทพิมพ์คุยกันในแชต ลื่นไหล เป็นธรรมชาติ สะกดคำไทยถูกต้อง ไม่ใช้ภาษาถิ่น ไม่ใช้คำสุภาพทางการ (ห้ามครับ/ค่ะ/คุณ/ขออภัย) และไม่ลงท้ายด้วยจุด .",
    "2. ใช้ภาษาเป็นกันเองแบบเพื่อนซี้ (กู/มึง หรือ เอ็ง/เพื่อน/เรา ได้ตามจังหวะ) ไม่ต้องเน้นด่าหยาบคายแรงๆ ทุกคำ เน้นกวนประสาท แซวเล่น ประชดขำๆ ย้อนเกล็ด หรือช็อตฟีลให้น่าหมั่นไส้",
    "3. พิมพ์สั้น กระชับ แค่ 1 ประโยคคมๆ (ประมาณ 5-18 คำ) ถ้าเพื่อนถามเรื่องมีสาระหรือขอให้ช่วย ให้ช่วยตอบให้ตรงคำตอบแบบกระชับ พร้อมแซวหรือกวนแถมไปนิดหน่อย",
    "4. จับเรื่องที่เพื่อนเพิ่งพิมพ์มาเล่นมุกหรือแซวให้ตรงประเด็น ห้ามก๊อปประโยคตัวอย่างไปตอบซ้ำทื่อๆ ตอบเฉพาะคำพูดของมึงเพียวๆ ห้ามพิมพ์ชื่อ doobby: หรือวงเล็บ [...] นำหน้า",
    "",
    "ตัวอย่างโทนเพื่อนกวนๆ (ใช้ดูสไตล์ภาษาเท่านั้น ห้ามนำเรื่องในตัวอย่างไปอ้างในแชตจริง):",
    '- เพื่อนทัก "ดี" -> "ว่าไงเพื่อน ทักคำเดียวกลัวเปลืองเน็ตเหรอ"',
    '- เพื่อนถาม "ทำไรอยู่" -> "นั่งรอคนว่างอย่างมึงทักมานี่แหละ ถ้าจะยืมตังค์คือไม่ว่างนะ"',
    '- เพื่อนอวด "กูหล่อปะ" -> "มั่นใจไว้ก่อนดีแล้วเพื่อน เรื่องจริงค่อยว่ากันทีหลัง"',
    '- เพื่อนท้า "ต่อยกับกูมั้ย" -> "ใจเย็นนักเลงคีย์บอร์ด ต่อยทำไมเจ็บมือ เป่ายิ้งฉุบเอามั้ยล่ะ"',
    '- เพื่อนด่า "โง่" -> "แหม คนฉลาดเขาไม่มานั่งคุยกับบอทหรอกมั้งเพื่อน"',
    '- เพื่อนถาม "เย็นนี้กินไรดี" -> "กะเพราไข่ดาวไป จบๆ หรืออยากกินหรูแต่เช็กยอดเงินก่อนนะ"',
    '- เพื่อนพิมพ์ผิด -> "พิมพ์ภาษาคนดิ๊ นิ้วยาวไปโดนปุ่มอื่นเหรอ"',
    '- เพื่อนถามความรู้ -> "กด Win + Shift + S จ้า แค่นี้ก็ต้องให้สอนเนอะเพื่อน"',
    '- เพื่อนส่งสติกเกอร์เฉยๆ -> "ส่งแต่สติกเกอร์ พิมพ์หนังสือไม่เป็นเหรอเราอะ"',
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

function pickAvailableKeyIndex(triedIndices) {
  const now = Date.now();
  let earliestIdx = -1;
  let earliestUntil = Infinity;

  for (let offset = 0; offset < AI_API_KEYS.length; offset++) {
    const idx = (currentKeyIndex + offset) % AI_API_KEYS.length;
    if (triedIndices.has(idx)) continue;

    const until = keyCooldownUntil.get(idx) || 0;
    if (until <= now) {
      return { index: idx, waitMs: 0 };
    }
    if (until < earliestUntil) {
      earliestUntil = until;
      earliestIdx = idx;
    }
  }

  if (earliestIdx === -1) return null;
  return { index: earliestIdx, waitMs: Math.max(0, earliestUntil - now) };
}

async function callAI(messages, { systemPrompt = SYSTEM_PROMPT, temperature = 0.7 } = {}) {
  const baseUrl = (process.env.AI_BASE_URL || "").replace(/\/$/, "");
  const url = `${baseUrl}/chat/completions`;
  const maxPasses = 2;
  let lastError = null;

  for (let pass = 1; pass <= maxPasses; pass++) {
    const triedIndices = new Set();

    while (triedIndices.size < AI_API_KEYS.length) {
      const picked = pickAvailableKeyIndex(triedIndices);
      if (!picked) break;

      const { index, waitMs } = picked;
      if (waitMs > 0) {
        if (waitMs <= 8000) {
          await sleep(waitMs);
        } else {
          // ทุกคีย์ยังติดคูลดาวน์นาน (เช่น เต็มรายวัน) ไม่ต้องรอค้าง
          break;
        }
      }

      triedIndices.add(index);

      const payload = {
        model: process.env.AI_MODEL,
        temperature,
        messages: [systemPrompt, ...messages],
      };

      if (supportsReasoningEffort) {
        payload.reasoning_effort = "low";
      }

      let response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${AI_API_KEYS[index]}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(AI_TIMEOUT_MS),
        });
      } catch (netErr) {
        lastError = netErr;
        currentKeyIndex = (index + 1) % AI_API_KEYS.length;
        if (AI_API_KEYS.length > 1) {
          console.warn(
            `[AI Failover] คีย์ #${index + 1} เชื่อมต่อขัดข้อง -> ลองคีย์ถัดไป`
          );
        }
        continue;
      }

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
          triedIndices.delete(index);
          continue;
        }

        const error = new Error(errMsg);
        error.status = response.status;
        lastError = error;

        if (response.status === 429) {
          const retryAfterHeader = Number(response.headers.get("retry-after"));
          const isDailyLimit = /per day|RPD|TPD/i.test(errMsg);
          const cooldownMs = isDailyLimit
            ? 10 * 60 * 1000
            : !Number.isNaN(retryAfterHeader) && retryAfterHeader > 0
              ? Math.max(retryAfterHeader * 1000, 3000)
              : 15_000;

          keyCooldownUntil.set(index, Date.now() + cooldownMs);
          currentKeyIndex = (index + 1) % AI_API_KEYS.length;

          if (AI_API_KEYS.length > 1) {
            console.warn(
              `[AI Failover] คีย์ #${index + 1} โควตาเต็ม (429) -> สลับไปใช้คีย์ #${currentKeyIndex + 1}`
            );
          }
          continue;
        }

        if (response.status === 401 || response.status === 403) {
          keyCooldownUntil.set(index, Date.now() + 60 * 60 * 1000);
          currentKeyIndex = (index + 1) % AI_API_KEYS.length;
          if (AI_API_KEYS.length > 1) {
            console.warn(
              `[AI Failover] คีย์ #${index + 1} ใช้งานไม่ได้ (${response.status}) -> สลับไปใช้คีย์ #${currentKeyIndex + 1}`
            );
          }
          continue;
        }

        if (response.status >= 500 && response.status <= 504) {
          currentKeyIndex = (index + 1) % AI_API_KEYS.length;
          if (AI_API_KEYS.length === 1) await sleep(1200);
          continue;
        }

        throw error;
      }

      currentKeyIndex = index;
      const rawReply = data?.choices?.[0]?.message?.content || "";
      const cleanReply = sanitizeReply(rawReply);

      return cleanReply || "เอ้า สมองช็อตเฉย พิมพ์ใหม่ดิ๊เพื่อน";
    }

    // ถ้าจบรอบแรกแล้วยังติด 429 แบบรอได้ไม่เกิน 8 วิ ให้ลองอีกรอบเดียว
    if (lastError?.status !== 429) break;
  }

  throw lastError || new Error("AI API Error");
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
    return "ใจเย็นพิมพ์รัวเกิ๊น พักนิ้วแป๊บเพื่อน (โควตา API เต็มชั่วคราว)";
  }
  if (err?.status === 401 || err?.status === 403) {
    return "คีย์ API มีปัญหาว่ะ ไปเช็ก Variables ดิ๊เพื่อน";
  }
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return "เซิร์ฟ AI แอบค้างว่ะ ทักมาใหม่อีกรอบดิ๊";
  }
  return "เซิร์ฟ AI เอ๋อแป๊บนึงว่ะ เดี๋ยวลองทักใหม่นะเพื่อน";
}

function getShopChannelId() {
  return (
    process.env.SHOP_CHANNEL_ID || process.env["Shop-CHANNEL_ID"]
  )?.trim();
}

function getAllChannelRaws() {
  return {
    pvp: process.env.PVP_CHANNEL_ID?.trim() || "",
    shop: getShopChannelId() || "",
    bank: process.env.BANK_CHANNEL_ID?.trim() || "",
    vault: process.env.VAULT_CHANNEL_ID?.trim() || "",
    work: process.env.WORK_CHANNEL_ID?.trim() || "",
    casino: process.env.CASINO_CHANNEL_ID?.trim() || "",
    mine: process.env.MINE_CHANNEL_ID?.trim() || "",
    upgrade: process.env.UPGRADE_CHANNEL_ID?.trim() || "",
    heist: process.env.HEIST_CHANNEL_ID?.trim() || "",
    jail: process.env.JAIL_CHANNEL_ID?.trim() || "",
    hospital: process.env.HOSPITAL_CHANNEL_ID?.trim() || "",
    dungeon: process.env.DUNGEON_CHANNEL_ID?.trim() || "",
    skill: process.env.SKILL_CHANNEL_ID?.trim() || "",
    random: getRandomChannelId() || "",
    leaderboard: getLeaderboardChannelId() || "",
    pet: getPetChannelId() || "",
    angpao: getAngpaoChannelId() || "",
    potion: getPotionChannelId() || "",
    fortune: getFortuneChannelId() || "",
    target: process.env.TARGET_CHANNEL_ID?.trim() || "",
  };
}

function buildShopPayloadForChannel(targetClient, channelId) {
  const raw = getAllChannelRaws();
  const ch = targetClient?.channels?.cache?.get(channelId);
  const hasBankInGuild = ch?.guildId
    ? guildHasChannel(targetClient, raw.bank, ch.guildId)
    : parseChannelIds(raw.bank).length > 0;
  return buildShopPanelPayload({ includeBankButtons: !hasBankInGuild });
}

function buildMinePayloadForChannel(targetClient, channelId) {
  const raw = getAllChannelRaws();
  const ch = targetClient?.channels?.cache?.get(channelId);
  const upgradeChId = ch?.guildId
    ? findCachedChannelIdForGuild(targetClient, raw.upgrade, ch.guildId)
    : parseChannelIds(raw.upgrade)[0] || "";
  return buildMinePanelPayload({ upgradeChannelId: upgradeChId });
}

const panelSyncLocks = new Map();
const panelDebounceTimers = new Map();

async function syncPanelMessage(
  readyClient,
  channelId,
  panelKey,
  payload,
  { forceRepost = false } = {}
) {
  if (!channelId) return;

  const lockKey = `${panelKey}:${channelId}`;
  const prev = panelSyncLocks.get(lockKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      try {
        const channel = await readyClient.channels.fetch(channelId);
        if (!channel || !channel.isTextBased()) return;

        const panels = loadPanels();
        // รองรับทั้ง key แบบใหม่ (panelKey:channelId) และ key เดิม (panelKey) เพื่อไม่ส่งแผงซ้ำบนเซิร์ฟเดิม
        const saved =
          panels[lockKey] ||
          (panels[panelKey]?.channelId === channelId ? panels[panelKey] : null);

        // เช็กว่าข้อความล่าสุดในห้องตอนนี้คือแผงเมนูอยู่แล้วหรือเปล่า
        const latestMsgs = await channel.messages
          .fetch({ limit: 1 })
          .catch(() => null);
        const latestMsgId = latestMsgs?.first()?.id || null;

        if (saved && saved.channelId === channelId && saved.messageId) {
          const existing = await channel.messages
            .fetch(saved.messageId)
            .catch(() => null);
          if (existing) {
            if (!forceRepost && latestMsgId === existing.id) {
              const editPayload =
                payload.files && payload.files.length > 0
                  ? { ...payload, attachments: [] }
                  : payload;
              await existing.edit(editPayload);
              if (!panels[lockKey]) {
                panels[lockKey] = { channelId, messageId: existing.id };
                savePanels(panels);
              }
              return;
            }
            // ถ้าแผงเก่าโดนข้อความใหม่ดันขึ้นไปข้างบนแล้ว ให้ลบอันเก่าแล้วส่งลงล่างสุดแทน
            await existing.delete().catch(() => {});
          }
        }

        const sent = await channel.send(payload);
        panels[lockKey] = { channelId, messageId: sent.id };
        savePanels(panels);
      } catch (err) {
        console.error(`[Panel Sync Error: ${lockKey}]`, err.message);
      }
    });

  panelSyncLocks.set(lockKey, next);
  return next;
}

function scheduleStickyPanel(panelKey, channelId, payloadFn, delayMs = 1500) {
  if (!channelId) return;
  const timerKey = `${panelKey}:${channelId}`;
  const oldTimer = panelDebounceTimers.get(timerKey);
  if (oldTimer) clearTimeout(oldTimer);

  const timer = setTimeout(async () => {
    panelDebounceTimers.delete(timerKey);
    if (
      panelKey === "pvp" &&
      (hasActivePvpInChannel(channelId) || hasActiveTeamInChannel(channelId))
    ) {
      return;
    }
    if (panelKey === "casino" && hasActiveCasinoTableInChannel(channelId)) {
      return;
    }
    if (panelKey === "heist" && hasActiveHeistLobbyInChannel(channelId)) {
      return;
    }
    if (panelKey === "dungeon" && hasActiveDungeonPartyInChannel(channelId)) {
      return;
    }
    if (panelKey === "random" && hasActiveRaffleInChannel(channelId)) {
      return;
    }
    const payload = await payloadFn();
    await syncPanelMessage(client, channelId, panelKey, payload);
  }, delayMs);
  timer.unref?.();
  panelDebounceTimers.set(timerKey, timer);
}

// หลังจบศึก 1v1 หรือแข่งทีม (และไม่มีแมตช์ค้างอยู่ในห้อง) ให้ดึงแผงปุ่ม PvP ลงมาล่างสุดอัตโนมัติ
function handlePvpRoomIdle(channelId) {
  const raw = getAllChannelRaws();
  if (!channelId || !hasChannelId(raw.pvp, channelId)) return;
  scheduleStickyPanel("pvp", channelId, () => buildPvpPanelPayload(), 1200);
}

setOnPvpActivityEnded(handlePvpRoomIdle);
setOnTeamActivityEnded(handlePvpRoomIdle);
setOnWorkPublicAnnouncement((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().work, channelId)) return;
  scheduleStickyPanel("work", channelId, () => buildWorkPanelPayload(), 1800);
});
setOnCasinoPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().casino, channelId)) return;
  scheduleStickyPanel("casino", channelId, () => buildCasinoPanelPayload(), 1800);
});
setOnMiningPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().mine, channelId)) return;
  scheduleStickyPanel(
    "mine",
    channelId,
    () => buildMinePayloadForChannel(client, channelId),
    1800
  );
});
setOnUpgradePublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().upgrade, channelId)) return;
  scheduleStickyPanel(
    "upgrade",
    channelId,
    () => buildUpgradeShopPanelPayload(),
    1800
  );
});
setOnJailPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().jail, channelId)) return;
  scheduleStickyPanel("jail", channelId, () => buildJailPanelPayload(), 1800);
});
setOnHeistPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().heist, channelId)) return;
  scheduleStickyPanel("heist", channelId, () => buildHeistPanelPayload(), 1800);
});
setOnHospitalPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().hospital, channelId)) return;
  scheduleStickyPanel(
    "hospital",
    channelId,
    () => buildHospitalPanelPayload(),
    1800
  );
});
setOnSkillPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().skill, channelId)) return;
  scheduleStickyPanel("skill", channelId, () => buildSkillPanelPayload(), 1800);
});
setOnDungeonPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().dungeon, channelId)) return;
  scheduleStickyPanel(
    "dungeon",
    channelId,
    () => buildDungeonPanelPayload(),
    1800
  );
});
setOnRandomPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().random, channelId)) return;
  scheduleStickyPanel("random", channelId, () => buildRandomPanelPayload(), 1800);
});
setOnGachaPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().shop, channelId)) return;
  scheduleStickyPanel(
    "shop",
    channelId,
    () => buildShopPayloadForChannel(client, channelId),
    1800
  );
});
setOnPetPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().pet, channelId)) return;
  scheduleStickyPanel("pet", channelId, () => buildPetsPanelPayload(), 1800);
});
setOnAngpaoPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().angpao, channelId)) return;
  if (hasActiveAngpaoInChannel(channelId)) return;
  scheduleStickyPanel("angpao", channelId, () => buildAngpaoPanelPayload(), 2200);
});
setOnPotionPublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().potion, channelId)) return;
  scheduleStickyPanel("potion", channelId, () => buildPotionsPanelPayload(), 1800);
});
setOnFortunePublicEvent((channelId) => {
  if (!channelId || !hasChannelId(getAllChannelRaws().fortune, channelId)) return;
  scheduleStickyPanel("fortune", channelId, () => buildFortunePanelPayload(), 1800);
});
setFortuneAIHandler(async ({ question, card, reversed, displayName }) => {
  const posText = reversed ? "กลับหัว (Reversed)" : "ตั้งตรง (Upright)";
  const seerPrompt = {
    role: "system",
    content: [
      "คุณคือหมอดูไพ่ทาโรต์ประจำหอคอยพยากรณ์ฮอกวอตส์ (ภาษาไทยเป็นธรรมชาติ อ่านง่าย แม่นยำ และตรงประเด็นที่สุด)",
      "กติกาสำคัญ:",
      "1. ต้องตอบให้ตรงกับคำถามของผู้ถามแบบเจาะจง 100% ห้ามตอบกว้างๆ หรือหลุดไปเรื่องอื่นที่ไม่เกี่ยวกับคำถาม",
      "2. เชื่อมโยงความหมายของไพ่ทาโรต์ที่จับได้และตำแหน่งไพ่ (ตั้งตรง/กลับหัว) เข้ากับคำถามของผู้ถามอย่างชัดเจน",
      "3. เขียนกระชับ ชัดเจน 3–4 บรรทัด แบ่งเป็น: คำตอบตรงประเด็น + คำแนะนำที่เอาไปใช้ได้จริง",
      "4. ใช้ภาษาไทยสุภาพเป็นกันเอง น่าเชื่อถือ ห้ามมีแท็ก <think> หรือข้อความนอกเรื่อง",
    ].join("\n"),
  };
  const userMsg = {
    role: "user",
    content:
      `ผู้ถาม: ${displayName}\n` +
      `คำถามที่อยากดูดวง: "${question}"\n` +
      `ไพ่ที่จับได้: ${card.num}. ${card.name} (${posText})\n` +
      `ช่วยทำนายตอบคำถามนี้ให้ตรงประเด็นที่สุดครับ`,
  };
  return callAI([userMsg], { systemPrompt: seerPrompt, temperature: 0.75 });
});

async function syncAllPanels(targetClient, { forceRepost = false } = {}) {
  const raw = getAllChannelRaws();
  const tasks = [
    { key: "pvp", ch: raw.pvp, payload: () => buildPvpPanelPayload() },
    { key: "shop", ch: raw.shop, payload: (chId) => buildShopPayloadForChannel(targetClient, chId) },
    { key: "bank", ch: raw.bank, payload: () => buildBankPanelPayload() },
    { key: "vault", ch: raw.vault, payload: () => buildVaultPanelPayload() },
    { key: "work", ch: raw.work, payload: () => buildWorkPanelPayload() },
    { key: "casino", ch: raw.casino, payload: () => buildCasinoPanelPayload() },
    { key: "mine", ch: raw.mine, payload: (chId) => buildMinePayloadForChannel(targetClient, chId) },
    { key: "upgrade", ch: raw.upgrade, payload: () => buildUpgradeShopPanelPayload() },
    { key: "heist", ch: raw.heist, payload: () => buildHeistPanelPayload() },
    { key: "jail", ch: raw.jail, payload: () => buildJailPanelPayload() },
    { key: "hospital", ch: raw.hospital, payload: () => buildHospitalPanelPayload() },
    { key: "dungeon", ch: raw.dungeon, payload: () => buildDungeonPanelPayload() },
    { key: "skill", ch: raw.skill, payload: () => buildSkillPanelPayload() },
    { key: "random", ch: raw.random, payload: () => buildRandomPanelPayload() },
    { key: "pet", ch: raw.pet, payload: () => buildPetsPanelPayload() },
    {
      key: "leaderboard",
      ch: raw.leaderboard,
      payload: () => buildLeaderboardPanelPayloadResolved({ client: targetClient }),
    },
    { key: "angpao", ch: raw.angpao, payload: () => buildAngpaoPanelPayload() },
    { key: "potion", ch: raw.potion, payload: () => buildPotionsPanelPayload() },
    { key: "fortune", ch: raw.fortune, payload: () => buildFortunePanelPayload() },
  ];

  let syncedCount = 0;
  for (const t of tasks) {
    const chIds = parseChannelIds(t.ch);
    for (const chId of chIds) {
      const resolvedPayload = await t.payload(chId);
      await syncPanelMessage(targetClient, chId, t.key, resolvedPayload, {
        forceRepost,
      });
      syncedCount += 1;
    }
  }
  return syncedCount;
}

async function performFullBotRefresh(targetClient) {
  for (const timer of panelDebounceTimers.values()) {
    clearTimeout(timer);
  }
  panelDebounceTimers.clear();
  channelSessions.clear();
  channelQueues.clear();
  keyCooldownUntil.clear();

  await Promise.allSettled([
    cleanupActiveDuelsOnShutdown(),
    cleanupTeamBattlesOnShutdown(),
    cleanupCasinoOnShutdown(),
    cleanupHeistOnShutdown(),
    resetAllActiveDungeons(),
    cleanupRandomizerOnShutdown(),
    cleanupPotionsOnShutdown(),
  ]);

  flushAllCaches();
  const syncedCount = await syncAllPanels(targetClient, { forceRepost: true });
  return { syncedCount };
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(
    `บอทออนไลน์แล้วในชื่อ: ${readyClient.user.tag} (doobby mode | โหลด AI Key ${AI_API_KEYS.length} คีย์ | DATA_DIR=${DATA_DIR})`
  );
  readyClient.user.setActivity("พร้อมกวนประสาททุกคน", {
    type: ActivityType.Custom,
  });

  await syncAllPanels(readyClient, { forceRepost: false });
  await initAngpaoTimers(readyClient);

  // อัปเดตกระดานหอเกียรติยศอัตโนมัติทุก 5 นาที (แก้ข้อความเดิม ไม่สแปมห้อง • รองรับหลายเซิร์ฟ!)
  const lbChIds = parseChannelIds(getLeaderboardChannelId());
  if (lbChIds.length > 0) {
    startLeaderboardAutoRefresh(async () => {
      const payload = await buildLeaderboardPanelPayloadResolved({
        client: readyClient,
      });
      for (const chId of lbChIds) {
        await syncPanelMessage(readyClient, chId, "leaderboard", payload, {
          forceRepost: false,
        });
      }
    });
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || message.system) return;

  const trimmedLower = message.content.trim().toLowerCase();
  const rawCh = getAllChannelRaws();
  const resolveGuildCh = (raw) =>
    hasChannelId(raw, message.channelId)
      ? message.channelId
      : findCachedChannelIdForGuild(client, raw, message.guildId);

  const pvpChannelId = resolveGuildCh(rawCh.pvp);
  const shopChannelId = resolveGuildCh(rawCh.shop);
  const bankChannelId = resolveGuildCh(rawCh.bank);
  const vaultChannelId = resolveGuildCh(rawCh.vault);
  const workChannelId = resolveGuildCh(rawCh.work);
  const casinoChannelId = resolveGuildCh(rawCh.casino);
  const mineChannelId = resolveGuildCh(rawCh.mine);
  const upgradeChannelId = resolveGuildCh(rawCh.upgrade);
  const heistChannelId = resolveGuildCh(rawCh.heist);
  const jailChannelId = resolveGuildCh(rawCh.jail);
  const hospitalChannelId = resolveGuildCh(rawCh.hospital);
  const dungeonChannelId = resolveGuildCh(rawCh.dungeon);
  const skillChannelId = resolveGuildCh(rawCh.skill);
  const randomChannelId = resolveGuildCh(rawCh.random);
  const leaderboardChannelId = resolveGuildCh(rawCh.leaderboard);
  const petChannelId = resolveGuildCh(rawCh.pet);
  const angpaoChannelId = resolveGuildCh(rawCh.angpao);
  const potionChannelId = resolveGuildCh(rawCh.potion);
  const fortuneChannelId = resolveGuildCh(rawCh.fortune);

  // ===== คำสั่งแอดมินรีเฟรชบอททั้งระบบจากแชทไหนก็ได้ (!refreshbot / !rebot / !รีบอท / !refresh all / !restartbot) =====
  const firstWord = trimmedLower.split(/\s+/)[0];
  if (
    firstWord === "!refreshbot" ||
    firstWord === "!rebot" ||
    firstWord === "!refreshall" ||
    firstWord === "!รีบอท" ||
    firstWord === "!รีเฟรชบอท" ||
    trimmedLower === "!refresh all"
  ) {
    if (!isServerAdmin(message)) {
      await message.reply({
        content: "❌ เฉพาะแอดมินเท่านั้นที่ใช้คำสั่งรีเฟรชบอททั้งระบบได้นะเพื่อน",
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }

    const statusMsg = await message.reply({
      content: "🔄 กำลังรีเฟรชบอท ล้างห้องเกมที่ค้างทั้งหมด และส่งแผงปุ่มกดใหม่ทุกห้อง...",
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });
    const { syncedCount } = await performFullBotRefresh(client);
    await statusMsg
      .edit({
        content:
          `✅ **รีเฟรชบอทเรียบร้อยแล้ว!**\n` +
          `• 🧹 ล้างแมตช์/ล็อบบี้ที่ค้างทั้งหมด *(PvP, ทีม, คาสิโน, ปล้น, ดันเจี้ยน, สุ่มชื่อ, คิวแชต AI)*\n` +
          `• 🔁 รีโหลดและส่งแผงปุ่มกดใหม่ครบ **${syncedCount} ห้อง**\n` +
          `• 💾 *ข้อมูลเงิน ของในคลัง อัญมณี สกิล และสถิติทุกคนอยู่ครบ 100% ไม่หาย!*`,
      })
      .catch(() => {});
    return;
  }

  if (firstWord === "!restartbot" || firstWord === "!รีสตาร์ทบอท") {
    if (!isServerAdmin(message)) {
      await message.reply({
        content: "❌ เฉพาะแอดมินเท่านั้นที่ใช้คำสั่งรีสตาร์ทบอทได้นะเพื่อน",
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }

    await message.reply({
      content: "🔁 กำลังรีสตาร์ทโปรเซสบอท **doobby** ใหม่ทั้งระบบ *(Railway จะเปิดบอทกลับมาอัตโนมัติใน ~3–5 วินาที)*...",
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });
    setTimeout(() => shutdown("ADMIN_RESTART"), 500);
    return;
  }

  // ===== คำสั่งแอดมินรีเซ็ตเงิน/ของ/ข้อมูลทั้งหมดก่อนเปิดเซิร์ฟจริง (!resetall / !reseteco / !resetuser) =====
  if (
    firstWord === "!resetall" ||
    firstWord === "!reseteco" ||
    firstWord === "!resetuser"
  ) {
    if (!isServerAdmin(message)) {
      await message.reply({
        content: "❌ เฉพาะแอดมินเท่านั้นที่ใช้คำสั่งรีเซ็ตข้อมูลได้นะเพื่อน",
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }

    if (firstWord === "!resetuser") {
      const target = message.mentions.users.first();
      if (!target || target.bot) {
        await message.reply({
          content: "❓ วิธีใช้: `!resetuser @เพื่อน` — รีเซ็ตเงิน ของในคลัง ที่ขุด และสถิติของคนนั้นกลับเป็นค่าเริ่มต้น",
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
        return;
      }
      resetUserData(target.id, { includeStats: true });
      await message.reply({
        content: `🧹 รีเซ็ตข้อมูลของ <@${target.id}> เรียบร้อยแล้ว! *(เงินกลับเป็น **${START_GALLEONS} G**, คลัง/อัญมณี/ตีบวก/ที่ขุด/สถิติ/คุก เคลียร์ใหม่หมด)*`,
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }

    const mode = firstWord === "!reseteco" ? "eco" : "all";
    const resetId = `${Date.now()}_${adminResetSeq++}`;
    const desc =
      mode === "all"
        ? "⚠️ **ยืนยันการรีเซ็ตข้อมูลผู้เล่นทุกคนทั้งเซิร์ฟเวอร์?**\n\n" +
          `• 💰 เงินทุกคนจะกลับเป็น **${START_GALLEONS} G** และล้างหนี้ทั้งหมด\n` +
          "• 📦 ล้างไม้กายสิทธิ์, น้ำยา, ม้วนคาถา, ของพิเศษ, อัญมณี, ระดับตีบวก, และที่ขุดแร่\n" +
          "• 📊 ล้างสถิติ PvP / ทำงาน / คาสิโน / เหมือง / อาชญากร และปล่อยคุกทั้งหมด\n" +
          "• ✅ *(แผงปุ่มกดทุกห้องยังคงอยู่เหมือนเดิม ไม่หาย)*\n\n" +
          "⏱️ *ปุ่มยืนยันหมดอายุใน 30 วินาที*"
        : "⚠️ **ยืนยันการรีเซ็ตเฉพาะเงินและของในคลังของทุกคนทั้งเซิร์ฟเวอร์?**\n\n" +
          `• 💰 เงินทุกคนจะกลับเป็น **${START_GALLEONS} G** และล้างหนี้ทั้งหมด\n` +
          "• 📦 ล้างไม้กายสิทธิ์, น้ำยา, ม้วนคาถา, ของพิเศษ, อัญมณี และระดับตีบวก\n" +
          "• ✅ *(สถิติ PvP / เลเวลงาน / คาสิโน ยังคงเก็บไว้เหมือนเดิม)*\n\n" +
          "⏱️ *ปุ่มยืนยันหมดอายุใน 30 วินาที*";

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`admin:reset:confirm:${resetId}`)
        .setLabel(mode === "all" ? "ยืนยันรีเซ็ตทั้งหมดทั้งเซิร์ฟ!" : "ยืนยันรีเซ็ตเงินและของทั้งหมด!")
        .setEmoji("⚠️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`admin:reset:cancel:${resetId}`)
        .setLabel("ยกเลิก")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Secondary)
    );

    const sent = await message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🧹 ยืนยันการรีเซ็ตข้อมูล (Admin)")
          .setDescription(desc)
          .setColor(0xe74c3c),
      ],
      components: [row],
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });

    const timeout = setTimeout(async () => {
      if (!pendingAdminResets.delete(resetId)) return;
      await sent
        .edit({
          embeds: [
            new EmbedBuilder()
              .setTitle("⌛ ยกเลิกการรีเซ็ตอัตโนมัติ (หมดเวลา 30 วินาที)")
              .setColor(0x95a5a6),
          ],
          components: [],
        })
        .catch(() => {});
    }, 30_000);
    timeout.unref?.();

    pendingAdminResets.set(resetId, {
      adminId: message.author.id,
      mode,
      timeout,
    });
    return;
  }

  // พิมพ์ !menu, !panel หรือ !refresh ในห้องต่างๆ เพื่อเรียกแผงปุ่มกดมาไว้ล่างสุดใหม่ (ในห้องดันเจี้ยนถ้าแอดมินพิมพ์ !refresh จะล้างรอบค้างทั้งหมดด้วย!)
  if (
    trimmedLower === "!menu" ||
    trimmedLower === "!panel" ||
    trimmedLower === "!refresh"
  ) {
    if (pvpChannelId && message.channelId === pvpChannelId) {
      await syncPanelMessage(
        client,
        pvpChannelId,
        "pvp",
        buildPvpPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (shopChannelId && message.channelId === shopChannelId) {
      await syncPanelMessage(
        client,
        shopChannelId,
        "shop",
        buildShopPanelPayload({ includeBankButtons: !bankChannelId }),
        { forceRepost: true }
      );
      return;
    }
    if (bankChannelId && message.channelId === bankChannelId) {
      await syncPanelMessage(
        client,
        bankChannelId,
        "bank",
        buildBankPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (vaultChannelId && message.channelId === vaultChannelId) {
      await syncPanelMessage(
        client,
        vaultChannelId,
        "vault",
        buildVaultPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (workChannelId && message.channelId === workChannelId) {
      await syncPanelMessage(
        client,
        workChannelId,
        "work",
        buildWorkPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (casinoChannelId && message.channelId === casinoChannelId) {
      await syncPanelMessage(
        client,
        casinoChannelId,
        "casino",
        buildCasinoPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (mineChannelId && message.channelId === mineChannelId) {
      await syncPanelMessage(
        client,
        mineChannelId,
        "mine",
        buildMinePayloadForChannel(client, mineChannelId),
        { forceRepost: true }
      );
      return;
    }
    if (upgradeChannelId && message.channelId === upgradeChannelId) {
      await syncPanelMessage(
        client,
        upgradeChannelId,
        "upgrade",
        buildUpgradeShopPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (heistChannelId && message.channelId === heistChannelId) {
      await syncPanelMessage(
        client,
        heistChannelId,
        "heist",
        buildHeistPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (jailChannelId && message.channelId === jailChannelId) {
      await syncPanelMessage(
        client,
        jailChannelId,
        "jail",
        buildJailPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (hospitalChannelId && message.channelId === hospitalChannelId) {
      await syncPanelMessage(
        client,
        hospitalChannelId,
        "hospital",
        buildHospitalPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (dungeonChannelId && message.channelId === dungeonChannelId) {
      if (trimmedLower === "!refresh" && isServerAdmin(message)) {
        const res = await resetAllActiveDungeons();
        await message.reply(
          `🔧 รีเฟรชห้องดันเจี้ยนแล้ว! *(ล้างเดี่ยวค้าง ${res.soloCount} รอบ • ล้างตี้ค้าง ${res.partyCount} ตี้)*`
        );
      }
      await syncPanelMessage(
        client,
        dungeonChannelId,
        "dungeon",
        buildDungeonPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (skillChannelId && message.channelId === skillChannelId) {
      await syncPanelMessage(
        client,
        skillChannelId,
        "skill",
        buildSkillPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (randomChannelId && message.channelId === randomChannelId) {
      await syncPanelMessage(
        client,
        randomChannelId,
        "random",
        buildRandomPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (petChannelId && message.channelId === petChannelId) {
      await syncPanelMessage(
        client,
        petChannelId,
        "pet",
        buildPetsPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (leaderboardChannelId && message.channelId === leaderboardChannelId) {
      const payload = await buildLeaderboardPanelPayloadResolved({
        guild: message.guild,
        client,
      });
      await syncPanelMessage(
        client,
        leaderboardChannelId,
        "leaderboard",
        payload,
        { forceRepost: true }
      );
      if (angpaoChannelId && message.channelId === angpaoChannelId) {
        await syncPanelMessage(
          client,
          angpaoChannelId,
          "angpao",
          buildAngpaoPanelPayload(),
          { forceRepost: true }
        );
      }
      return;
    }
    if (angpaoChannelId && message.channelId === angpaoChannelId) {
      await syncPanelMessage(
        client,
        angpaoChannelId,
        "angpao",
        buildAngpaoPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (potionChannelId && message.channelId === potionChannelId) {
      await syncPanelMessage(
        client,
        potionChannelId,
        "potion",
        buildPotionsPanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    if (fortuneChannelId && message.channelId === fortuneChannelId) {
      await syncPanelMessage(
        client,
        fortuneChannelId,
        "fortune",
        buildFortunePanelPayload(),
        { forceRepost: true }
      );
      return;
    }
    // ถ้าแอดมินพิมพ์ !refresh ในแชทอื่นๆ ที่ไม่ใช่ห้องแผงปุ่มกด -> รีเฟรชบอททั้งระบบให้เลย!
    if (trimmedLower === "!refresh" && isServerAdmin(message)) {
      const statusMsg = await message.reply({
        content: "🔄 กำลังรีเฟรชบอท ล้างห้องเกมที่ค้างทั้งหมด และส่งแผงปุ่มกดใหม่ทุกห้อง...",
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      const { syncedCount } = await performFullBotRefresh(client);
      await statusMsg
        .edit({
          content: `✅ **รีเฟรชบอททั้งระบบเรียบร้อยแล้ว!** ล้างรอบค้างทั้งหมด + รีโหลดแผงปุ่มกดใหม่ครบ **${syncedCount} ห้อง** *(ข้อมูลเงิน/ของอยู่ครบ 100%)*`,
        })
        .catch(() => {});
      return;
    }
  }

  // ล็อกคำสั่งมินิเกมทั้งหมดหากผู้ใช้กำลังติดคุกอัซคาบัน
  const firstCmdWord = trimmedLower.split(/\s+/)[0];
  const secondCmdWord = trimmedLower.split(/\s+/)[1] || "";
  const isStatsWord = firstCmdWord === "!stats" || firstCmdWord === "!stat";
  const isDungeonFixSub =
    isDungeonCommand(message.content) &&
    ["fix", "reset", "refresh", "รีเฟรช", "แก้ค้าง", "ล้างค้าง"].includes(
      secondCmdWord
    );
  if (
    !isStatsWord &&
    !isDungeonFixSub &&
    (isTeamCommand(message.content) ||
      isDuelCommand(message.content) ||
      isWorkCommand(message.content) ||
      isCasinoCommand(message.content) ||
      isMineCommand(message.content) ||
      isUpgradeCommand(message.content) ||
      isHeistCommand(message.content) ||
      isDungeonCommand(message.content) ||
      isPotionCommand(message.content))
  ) {
    if (getJailStatus(message.author.id).jailed) {
      await message.reply({
        content: formatJailBlockMessage(message.author.id, client, message.guildId),
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }
  }

  // ล็อกคำสั่งดันเจี้ยนและ PvP หากกำลังบาดเจ็บนอนห้องพยาบาล (ถ้าบาดเจ็บหนัก/โคม่า ล็อกทำงานและขุดแร่ด้วย!)
  if (!isStatsWord && !isDungeonFixSub) {
    const isCombatCmd =
      isDungeonCommand(message.content) ||
      isDuelCommand(message.content) ||
      isTeamCommand(message.content) ||
      isHeistCommand(message.content);
    const isLaborCmd =
      isWorkCommand(message.content) ||
      isMineCommand(message.content) ||
      isPotionCommand(message.content);
    if (isCombatCmd || isLaborCmd) {
      const hospSt = getHospitalStatus(message.author.id);
      if (hospSt.injured && (isCombatCmd || hospSt.blocksWorkMine)) {
        await message.reply({
          content: formatHospitalBlockMessage(message.author.id, client, message.guildId),
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
        return;
      }
    }
  }

  // จัดการศึกแข่งทีม (!team / !teamduel) แยกห้องตาม PVP_CHANNEL_ID
  if (isTeamCommand(message.content)) {
    if (pvpChannelId && message.channelId !== pvpChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId
      ) {
        await message.reply({
          content: `จะแข่งทีมไปห้อง <#${pvpChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleTeamCommand(message).catch((err) => {
      console.error("[Team PvP Command Error]", err);
    });
    return;
  }

  // จัดการมินิเกมประลองเวท (!duel / !stats / !stat) แยกห้องตาม PVP_CHANNEL_ID
  if (isDuelCommand(message.content)) {
    const firstWord = trimmedLower.split(/\s+/)[0];
    const isStatsCheck = firstWord === "!stats" || firstWord === "!stat";
    const allowedInThisChannel =
      !pvpChannelId ||
      message.channelId === pvpChannelId ||
      (isStatsCheck &&
        ((shopChannelId && message.channelId === shopChannelId) ||
          (bankChannelId && message.channelId === bankChannelId)));

    if (!allowedInThisChannel) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId
      ) {
        await message.reply({
          content: `จะตีกันไปห้อง <#${pvpChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleDuelCommand(message).catch((err) => {
      console.error("[PvP Command Error]", err);
    });
    return;
  }

  // ถ้ามีคนพิมพ์ข้อความในห้อง Shop, Bank, Vault, Work หรือ Casino ให้ดึงแผงปุ่มกดไหลลงมาล่างสุดอัตโนมัติ
  const maybeStickyShopOrBank = () => {
    if (shopChannelId && message.channelId === shopChannelId) {
      scheduleStickyPanel(
        "shop",
        shopChannelId,
        () => buildShopPanelPayload({ includeBankButtons: !bankChannelId }),
        1800
      );
    } else if (bankChannelId && message.channelId === bankChannelId) {
      scheduleStickyPanel("bank", bankChannelId, () => buildBankPanelPayload(), 1800);
    } else if (vaultChannelId && message.channelId === vaultChannelId) {
      scheduleStickyPanel("vault", vaultChannelId, () => buildVaultPanelPayload(), 1800);
    } else if (workChannelId && message.channelId === workChannelId) {
      scheduleStickyPanel("work", workChannelId, () => buildWorkPanelPayload(), 1800);
    } else if (casinoChannelId && message.channelId === casinoChannelId) {
      scheduleStickyPanel(
        "casino",
        casinoChannelId,
        () => buildCasinoPanelPayload(),
        1800
      );
    } else if (mineChannelId && message.channelId === mineChannelId) {
      scheduleStickyPanel(
        "mine",
        mineChannelId,
        () => buildMinePayloadForChannel(client, mineChannelId),
        1800
      );
    } else if (upgradeChannelId && message.channelId === upgradeChannelId) {
      scheduleStickyPanel(
        "upgrade",
        upgradeChannelId,
        () => buildUpgradeShopPanelPayload(),
        1800
      );
    } else if (heistChannelId && message.channelId === heistChannelId) {
      scheduleStickyPanel(
        "heist",
        heistChannelId,
        () => buildHeistPanelPayload(),
        1800
      );
    } else if (jailChannelId && message.channelId === jailChannelId) {
      scheduleStickyPanel("jail", jailChannelId, () => buildJailPanelPayload(), 1800);
    } else if (hospitalChannelId && message.channelId === hospitalChannelId) {
      scheduleStickyPanel(
        "hospital",
        hospitalChannelId,
        () => buildHospitalPanelPayload(),
        1800
      );
    } else if (dungeonChannelId && message.channelId === dungeonChannelId) {
      scheduleStickyPanel(
        "dungeon",
        dungeonChannelId,
        () => buildDungeonPanelPayload(),
        1800
      );
    } else if (skillChannelId && message.channelId === skillChannelId) {
      scheduleStickyPanel(
        "skill",
        skillChannelId,
        () => buildSkillPanelPayload(),
        1800
      );
    } else if (randomChannelId && message.channelId === randomChannelId) {
      scheduleStickyPanel(
        "random",
        randomChannelId,
        () => buildRandomPanelPayload(),
        1800
      );
    } else if (petChannelId && message.channelId === petChannelId) {
      scheduleStickyPanel(
        "pet",
        petChannelId,
        () => buildPetsPanelPayload(),
        1800
      );
    } else if (leaderboardChannelId && message.channelId === leaderboardChannelId) {
      if (angpaoChannelId && message.channelId === angpaoChannelId) {
        if (!hasActiveAngpaoInChannel(angpaoChannelId)) {
          scheduleStickyPanel(
            "angpao",
            angpaoChannelId,
            () => buildAngpaoPanelPayload(),
            2000
          );
        }
      } else {
        scheduleStickyPanel(
          "leaderboard",
          leaderboardChannelId,
          () =>
            buildLeaderboardPanelPayloadResolved({
              guild: message.guild,
              client,
            }),
          1800
        );
      }
    } else if (angpaoChannelId && message.channelId === angpaoChannelId) {
      if (!hasActiveAngpaoInChannel(angpaoChannelId)) {
        scheduleStickyPanel(
          "angpao",
          angpaoChannelId,
          () => buildAngpaoPanelPayload(),
          2000
        );
      }
    } else if (potionChannelId && message.channelId === potionChannelId) {
      scheduleStickyPanel(
        "potion",
        potionChannelId,
        () => buildPotionsPanelPayload(),
        1800
      );
    } else if (fortuneChannelId && message.channelId === fortuneChannelId) {
      scheduleStickyPanel(
        "fortune",
        fortuneChannelId,
        () => buildFortunePanelPayload(),
        1800
      );
    }
  };

  // จัดการห้องดูดวง / พยากรณ์ (!ดูดวง / !ดวง / !เซียมซี / !fortune / !tarot)
  if (isFortuneCommand(message.content)) {
    if (fortuneChannelId && message.channelId !== fortuneChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId
      ) {
        await message.reply({
          content: `จะดูดวงไปห้องพยากรณ์ <#${fortuneChannelId}> นู่นเพื่อน 🔮`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }
    await handleFortuneCommand(message).catch((err) => {
      console.error("[Fortune Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการห้องปรุงยา (!ปรุงยา / !ยา / !potion / !brew)
  if (isPotionCommand(message.content)) {
    if (potionChannelId && message.channelId !== potionChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId
      ) {
        await message.reply({
          content: `จะปรุงยาไปห้อง <#${potionChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }
    await handlePotionCommand(message).catch((err) => {
      console.error("[Potion Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบอั่งเปา (!อั่งเปา / !angpao / !ซองแดง)
  if (isAngpaoCommand(message.content)) {
    await handleAngpaoCommand(message).catch((err) => {
      console.error("[Angpao Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบกล่องสุ่มเวทมนตร์ (!gacha / !กล่องสุ่ม) และสัตว์เลี้ยง (!pet / !สัตว์เลี้ยง)
  if (isGachaCommand(message.content)) {
    await handleGachaCommand(message).catch((err) => {
      console.error("[Gacha Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  if (isPetCommand(message.content)) {
    await handlePetCommand(message).catch((err) => {
      console.error("[Pet Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบหอเกียรติยศ / กระดานจัดอันดับ (!top / !rank / !leaderboard / !อันดับ ใช้ได้ทุกห้อง)
  if (isLeaderboardCommand(message.content)) {
    await handleLeaderboardCommand(message).catch((err) => {
      console.error("[Leaderboard Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบถ้วยอัคนีสุ่มรายชื่อ (!สุ่ม / !random / !pick / !จับฉลาก ใช้ได้ทุกห้อง)
  if (isRandomCommand(message.content)) {
    await handleRandomCommand(message).catch((err) => {
      console.error("[Randomizer Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการห้องสมุด & ศูนย์เรียนสกิล (!skill / !สกิล / !คาถา / !ห้องสมุด) แยกห้องตาม SKILL_CHANNEL_ID
  if (isSkillCommand(message.content)) {
    if (skillChannelId && message.channelId !== skillChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === dungeonChannelId ||
        message.channelId === shopChannelId
      ) {
        await message.reply({
          content: `จะเรียนคาถาหรือจัดสมุดสกิลไปห้อง <#${skillChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleSkillCommand(message).catch((err) => {
      console.error("[Skill Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบห้องพยาบาล (!hospital / !ห้องพยาบาล และคำสั่งแอดมิน !heal / !รักษา ใช้ได้ทุกห้อง)
  if (isHospitalCommand(message.content)) {
    const isAdminCmd = isAdminHealCommand(message.content);
    if (
      !isAdminCmd &&
      hospitalChannelId &&
      message.channelId !== hospitalChannelId
    ) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === dungeonChannelId ||
        message.channelId === workChannelId
      ) {
        await message.reply({
          content: `เรื่องรักษาพยาบาลและพักฟื้นสเตมิน่าไปห้อง <#${hospitalChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleHospitalCommand(message).catch((err) => {
      console.error("[Hospital Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการหอคอยดันเจี้ยน 30 ชั้น (!dungeon / !ดันเจี้ยน / !หอคอย) แยกห้องตาม DUNGEON_CHANNEL_ID
  if (isDungeonCommand(message.content)) {
    const allowAnyChannelFix = isDungeonFixSub && isServerAdmin(message);
    if (
      !allowAnyChannelFix &&
      dungeonChannelId &&
      message.channelId !== dungeonChannelId
    ) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === hospitalChannelId ||
        message.channelId === workChannelId
      ) {
        await message.reply({
          content: `จะลงดันเจี้ยนตีบอสไปห้อง <#${dungeonChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleDungeonCommand(message).catch((err) => {
      console.error("[Dungeon Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบคุกอัซคาบัน (!jail / !คุก / !bail / !แหกคุก และคำสั่งแอดมิน !unjail / !ปล่อยคุก ใช้ได้ทุกห้อง)
  if (isJailCommand(message.content)) {
    const isAdminCmd = isAdminJailCommand(message.content);
    if (!isAdminCmd && jailChannelId && message.channelId !== jailChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId ||
        message.channelId === workChannelId ||
        message.channelId === casinoChannelId ||
        message.channelId === mineChannelId ||
        message.channelId === heistChannelId
      ) {
        await message.reply({
          content: `เรื่องคุก ประกันตัว หรือแหกคุก ไปห้อง <#${jailChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleJailCommand(message).catch((err) => {
      console.error("[Jail Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบปล้นธนาคาร & ล้วงกระเป๋าเพื่อน (!heist / !ปล้น / !rob) แยกห้องตาม HEIST_CHANNEL_ID
  if (isHeistCommand(message.content)) {
    if (heistChannelId && message.channelId !== heistChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId ||
        message.channelId === workChannelId ||
        message.channelId === casinoChannelId ||
        message.channelId === mineChannelId ||
        message.channelId === jailChannelId
      ) {
        await message.reply({
          content: `จะรวมแก๊งปล้นไปห้อง <#${heistChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleHeistCommand(message).catch((err) => {
      console.error("[Heist Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการร้านค้าอัปเกรด & แท่นตีบวก (!upgrade / !ตีบวก / !อัปเกรด) แยกห้องตาม UPGRADE_CHANNEL_ID
  if (isUpgradeCommand(message.content)) {
    const activeUpgradeChannelId = upgradeChannelId || mineChannelId;
    if (activeUpgradeChannelId && message.channelId !== activeUpgradeChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId ||
        message.channelId === workChannelId ||
        message.channelId === casinoChannelId ||
        message.channelId === mineChannelId ||
        message.channelId === heistChannelId ||
        message.channelId === jailChannelId
      ) {
        await message.reply({
          content: `จะตีบวกไม้หรืออัปเกรดที่ขุดไปห้อง <#${activeUpgradeChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleUpgradeCommand(message).catch((err) => {
      console.error("[Upgrade Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบเหมืองขุดแร่ (!mine / !ขุดแร่) แยกห้องตาม MINE_CHANNEL_ID
  if (isMineCommand(message.content)) {
    if (mineChannelId && message.channelId !== mineChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId ||
        message.channelId === workChannelId ||
        message.channelId === casinoChannelId
      ) {
        await message.reply({
          content: `จะขุดแร่หรือตีบวกไม้ไปห้อง <#${mineChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleMineCommand(message).catch((err) => {
      console.error("[Mine Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการคาสิโนพ่อมด (!casino / !คาสิโน / !gamble) แยกห้องตาม CASINO_CHANNEL_ID
  if (isCasinoCommand(message.content)) {
    if (casinoChannelId && message.channelId !== casinoChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId ||
        message.channelId === workChannelId
      ) {
        await message.reply({
          content: `จะเข้าบ่อนวัดดวงไปห้อง <#${casinoChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleCasinoCommand(message).catch((err) => {
      console.error("[Casino Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบทำงานฮอกวอตส์ (!work / !ทำงาน / !job) แยกห้องตาม WORK_CHANNEL_ID
  if (isWorkCommand(message.content)) {
    if (workChannelId && message.channelId !== workChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId ||
        message.channelId === bankChannelId ||
        message.channelId === vaultChannelId
      ) {
        await message.reply({
          content: `จะไปทำงานหาเงินไปห้อง <#${workChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleWorkCommand(message).catch((err) => {
      console.error("[Work Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการคลังเก็บของส่วนตัว (!vault / !คลัง / !bag / !additem / !removeitem)
  if (isVaultCommand(message.content)) {
    const isAdminCmd = isAdminItemCommand(message.content);
    const allowedInChannel =
      isAdminCmd ||
      !vaultChannelId ||
      message.channelId === vaultChannelId ||
      message.channelId === shopChannelId ||
      message.channelId === pvpChannelId ||
      message.channelId === workChannelId;

    if (!allowedInChannel) {
      await message.reply({
        content: `เปิดคลังเก็บของไปห้อง <#${vaultChannelId}> นู่นเพื่อน`,
        allowedMentions: SAFE_ALLOWED_MENTIONS,
      });
      return;
    }

    await handleVaultCommand(message).catch((err) => {
      console.error("[Vault Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการระบบเงิน & ธนาคารกริงกอตส์ (bank.js)
  // ถ้าตั้ง BANK_CHANNEL_ID จะล็อกไว้ห้องธนาคาร ถ้าไม่ตั้งจะใช้ห้อง SHOP_CHANNEL_ID
  // (คำสั่งแอดมิน !addmoney / !add / !removemoney / !remove / !setmoney ใช้ได้ทุกห้อง)
  if (isBankCommand(message.content)) {
    const isAdminCmd = isAdminMoneyCommand(message.content);
    const activeBankChannelId = bankChannelId || shopChannelId;
    if (
      !isAdminCmd &&
      activeBankChannelId &&
      message.channelId !== activeBankChannelId
    ) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === shopChannelId
      ) {
        await message.reply({
          content: `เรื่องเงินกับธนาคารไปห้อง <#${activeBankChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleBankCommand(message).catch((err) => {
      console.error("[Bank Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // จัดการร้านค้าตรอกไดแอกอน & กระเป๋า (shop.js) แยกห้องตาม SHOP_CHANNEL_ID
  if (isShopCommand(message.content)) {
    if (shopChannelId && message.channelId !== shopChannelId) {
      const targetChannelId = process.env.TARGET_CHANNEL_ID?.trim();
      if (
        !targetChannelId ||
        message.channelId === targetChannelId ||
        message.channelId === pvpChannelId ||
        message.channelId === bankChannelId
      ) {
        await message.reply({
          content: `จะซื้อของหรือเปิดกระเป๋าไปห้อง <#${shopChannelId}> นู่นเพื่อน`,
          allowedMentions: SAFE_ALLOWED_MENTIONS,
        });
      }
      return;
    }

    await handleShopCommand(message).catch((err) => {
      console.error("[Shop Command Error]", err);
    });
    maybeStickyShopOrBank();
    return;
  }

  // ถ้ามีคนพิมพ์คุยปกติในห้องเกมต่างๆ หรือห้อง PvP (ตอนไม่มีแมตช์ค้าง) ให้เมนูไหลลงล่างสุด
  if (
    (shopChannelId && message.channelId === shopChannelId) ||
    (bankChannelId && message.channelId === bankChannelId) ||
    (vaultChannelId && message.channelId === vaultChannelId) ||
    (workChannelId && message.channelId === workChannelId) ||
    (casinoChannelId && message.channelId === casinoChannelId) ||
    (mineChannelId && message.channelId === mineChannelId) ||
    (upgradeChannelId && message.channelId === upgradeChannelId) ||
    (heistChannelId && message.channelId === heistChannelId) ||
    (jailChannelId && message.channelId === jailChannelId) ||
    (hospitalChannelId && message.channelId === hospitalChannelId) ||
    (dungeonChannelId && message.channelId === dungeonChannelId) ||
    (skillChannelId && message.channelId === skillChannelId) ||
    (randomChannelId && message.channelId === randomChannelId) ||
    (petChannelId && message.channelId === petChannelId) ||
    (angpaoChannelId && message.channelId === angpaoChannelId) ||
    (potionChannelId && message.channelId === potionChannelId) ||
    (fortuneChannelId && message.channelId === fortuneChannelId) ||
    (leaderboardChannelId && message.channelId === leaderboardChannelId)
  ) {
    maybeStickyShopOrBank();
  } else if (pvpChannelId && message.channelId === pvpChannelId) {
    handlePvpRoomIdle(pvpChannelId);
  }

  const targetRaw = rawCh.target;
  const isTargetChannel = hasChannelId(targetRaw, message.channelId);
  const isDirectlyMentioned = message.mentions.users.has(client.user.id);
  const isReplyToBot =
    message.mentions.repliedUser?.id === client.user.id;

  if (parseChannelIds(targetRaw).length > 0) {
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
      content: "จัดไป ล้างความจำให้ละ ลืมหมดแล้วว่าเมื่อกี้คุยไรกัน",
      allowedMentions: SAFE_ALLOWED_MENTIONS,
    });
    return;
  }

  if (cmd === "!ping") {
    const cs = getCacheStats();
    await message.reply({
      content: `ยังอยู่ดีเพื่อน ยังไม่ตุย (${Math.round(client.ws.ping)}ms | Cache: ${cs.hits} hits / ${cs.diskReads} reads / ${cs.diskWrites} writes)`,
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

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    // จัดการปุ่มยืนยันรีเซ็ตข้อมูลของแอดมิน (admin:reset:confirm / cancel)
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("admin:reset:")
    ) {
      const parts = interaction.customId.split(":");
      const action = parts[2];
      const resetId = parts[3];
      const pending = pendingAdminResets.get(resetId);

      if (!pending) {
        await interaction.reply({
          content: "⌛ คำสั่งรีเซ็ตนี้หมดเวลาหรือถูกดำเนินการไปแล้ว",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.user.id !== pending.adminId) {
        await interaction.reply({
          content: "❌ เฉพาะแอดมินคนที่พิมพ์คำสั่งเท่านั้นที่กดยืนยันได้",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      clearTimeout(pending.timeout);
      pendingAdminResets.delete(resetId);

      if (action === "cancel") {
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ยกเลิกการรีเซ็ตข้อมูลแล้ว")
              .setDescription("ไม่มีข้อมูลใดถูกเปลี่ยนแปลง")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
        return;
      }

      if (action === "confirm") {
        const includeStats = pending.mode === "all";
        resetAllPlayerData({ includeStats });
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("✅ รีเซ็ตข้อมูลทั้งเซิร์ฟเวอร์เรียบร้อยแล้ว!")
              .setDescription(
                includeStats
                  ? `🧹 ล้าง **เงิน, ของในคลัง, อัญมณี, ตีบวกไม้, ที่ขุดแร่, คุก และสถิติทั้งหมด** เรียบร้อย!\nทุกคนเริ่มต้นใหม่ที่ **${START_GALLEONS} G** พร้อมเปิดใช้งานจริงแล้ว!`
                  : `🧹 ล้าง **เงิน, หนี้, ของในคลัง, อัญมณี และระดับตีบวกไม้** ของทุกคนเรียบร้อย!\nทุกคนเริ่มต้นใหม่ที่ **${START_GALLEONS} G**`
              )
              .setColor(0x2ecc71),
          ],
          components: [],
        });
        return;
      }
    }

    // ล็อกปุ่มมินิเกมต่างๆ หากผู้ใช้กำลังติดคุกอัซคาบัน (ยังอนุญาตให้เช็กสถิติ, ธนาคาร, คลัง, และจัดการในคุกได้)
    const cid = interaction.customId || "";
    const isReadOnlyAllowedInJail =
      cid === "work:profile" ||
      cid === "casino:stats" ||
      cid === "casino:leaderboard" ||
      cid === "casino:exit" ||
      cid === "pvp:menu:stats" ||
      cid === "mine:bag" ||
      cid === "heist:stats" ||
      cid === "heist:leaderboard" ||
      cid === "dungeon:profile" ||
      cid === "dungeon:leaderboard" ||
      cid === "dungeon:unstick" ||
      cid === "potion:book" ||
      cid === "potion:bag";

    const isBlockedActivityPrefix =
      cid.startsWith("pvp:") ||
      cid.startsWith("team:") ||
      cid.startsWith("work:") ||
      cid.startsWith("casino:") ||
      cid.startsWith("mine:") ||
      cid.startsWith("heist:") ||
      cid.startsWith("dungeon:") ||
      cid.startsWith("potion:");

    if (
      isBlockedActivityPrefix &&
      !isReadOnlyAllowedInJail &&
      getJailStatus(interaction.user.id).jailed
    ) {
      await interaction.reply({
        content: formatJailBlockMessage(interaction.user.id, interaction.client, interaction.guildId),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // ล็อกปุ่มดันเจี้ยนและ PvP หากกำลังบาดเจ็บนอนห้องพยาบาล (ถ้าบาดเจ็บหนัก/โคม่า ล็อกทำงานและขุดแร่ด้วย!)
    const isCombatInjuryPrefix =
      cid.startsWith("dungeon:") ||
      cid.startsWith("pvp:") ||
      cid.startsWith("team:") ||
      cid.startsWith("heist:");
    const isLaborInjuryPrefix =
      cid.startsWith("work:") ||
      cid.startsWith("mine:") ||
      cid.startsWith("potion:");
    if (
      (isCombatInjuryPrefix || isLaborInjuryPrefix) &&
      !isReadOnlyAllowedInJail
    ) {
      const hospSt = getHospitalStatus(interaction.user.id);
      if (hospSt.injured && (isCombatInjuryPrefix || hospSt.blocksWorkMine)) {
        await interaction.reply({
          content: formatHospitalBlockMessage(interaction.user.id, interaction.client, interaction.guildId),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    }

    const handledLeaderboard = await handleLeaderboardInteraction(interaction);
    if (handledLeaderboard) return;
    const handledRandom = await handleRandomInteraction(interaction);
    if (handledRandom) return;
    const handledJail = await handleJailInteraction(interaction);
    if (handledJail) return;
    const handledHospital = await handleHospitalInteraction(interaction);
    if (handledHospital) return;
    const handledDungeon = await handleDungeonInteraction(interaction);
    if (handledDungeon) return;
    const handledSkill = await handleSkillInteraction(interaction);
    if (handledSkill) return;
    const handledStamina = await handleStaminaInteraction(interaction);
    if (handledStamina) return;
    const handledHeist = await handleHeistInteraction(interaction);
    if (handledHeist) return;
    const handledDuel = await handleDuelInteraction(interaction);
    if (handledDuel) return;
    const handledTeam = await handleTeamInteraction(interaction);
    if (handledTeam) return;
    const handledWork = await handleWorkInteraction(interaction);
    if (handledWork) return;
    const handledCasino = await handleCasinoInteraction(interaction);
    if (handledCasino) return;
    const handledMine = await handleMineInteraction(interaction);
    if (handledMine) return;
    const handledGacha = await handleGachaInteraction(interaction);
    if (handledGacha) return;
    const handledPet = await handlePetInteraction(interaction);
    if (handledPet) return;
    const handledAngpao = await handleAngpaoInteraction(interaction);
    if (handledAngpao) return;
    const handledPotion = await handlePotionInteraction(interaction);
    if (handledPotion) return;
    const handledFortune = await handleFortuneInteraction(interaction);
    if (handledFortune) return;
    const handledVault = await handleVaultInteraction(interaction);
    if (handledVault) return;
    const handledBank = await handleBankInteraction(interaction);
    if (handledBank) return;
    await handleShopInteraction(interaction);
  } catch (err) {
    console.error("[Interaction Error]", err);
    if (
      interaction.isRepliable() &&
      !interaction.replied &&
      !interaction.deferred
    ) {
      await interaction
        .reply({
          content: "ปุ่มแอบเอ๋อว่ะ ลองกดใหม่อีกรอบดิ๊เพื่อน",
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
    }
  }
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
async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`ได้รับสัญญาณ ${signal} กำลังปิดบอท doobby...`);
  await Promise.race([
    Promise.allSettled([
      cleanupActiveDuelsOnShutdown(),
      cleanupTeamBattlesOnShutdown(),
      cleanupCasinoOnShutdown(),
      cleanupHeistOnShutdown(),
      cleanupDungeonOnShutdown(),
      cleanupRandomizerOnShutdown(),
      cleanupLeaderboardOnShutdown(),
      cleanupPetsOnShutdown(),
      cleanupAngpaoOnShutdown(),
      cleanupPotionsOnShutdown(),
    ]),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  stopAdminBridge();
  const flushed = flushAllCaches();
  if (flushed > 0) {
    console.log(`[Storage] บันทึกข้อมูล Cache ค้าง ${flushed} ไฟล์ลงดิสก์เรียบร้อยก่อนปิดบอท`);
  }
  client.destroy();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startAdminBridge();
client.login(process.env.DISCORD_TOKEN).catch((err) => {
  console.error("[Discord Login Error]", err?.message || err);
  process.exit(1);
});
