const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadAngpaos,
  saveAngpaos,
  flushAllCaches,
} = require("./storage");
const { SHOP_ITEMS } = require("./shop");
const { GEMS, GEM_ORDER } = require("./mining");

const ASSETS_DIR = path.join(__dirname, "assets");
const ANGPAO_BANNER_FILE = path.join(ASSETS_DIR, "angpao-banner.png");
const ANGPAO_BANNER_NAME = "angpao-banner.png";

const MAX_CLAIMS_LIMIT = 50;
const MIN_DURATION_MIN = 1;
const MAX_DURATION_MIN = 1440; // สูงสุด 24 ชั่วโมง

const expiryTimers = new Map(); // angpaoId -> Timeout
const claimLocks = new Set(); // angpaoId -> ป้องกันกดพร้อมกันในเสี้ยววินาที
let onAngpaoPublicEvent = null;
let cachedClient = null;

function setOnAngpaoPublicEvent(cb) {
  onAngpaoPublicEvent = typeof cb === "function" ? cb : null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildAngpaoBannerAttachment() {
  if (!fs.existsSync(ANGPAO_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(ANGPAO_BANNER_FILE, {
      name: ANGPAO_BANNER_NAME,
    }),
    url: `attachment://${ANGPAO_BANNER_NAME}`,
  };
}

function isAngpaoCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!angpao" ||
    cmd === "!อั่งเปา" ||
    cmd === "!อังเปา" ||
    cmd === "!ซองแดง"
  );
}

function ensureAngpaoStore() {
  const store = loadAngpaos();
  if (!store.envelopes || typeof store.envelopes !== "object") {
    store.envelopes = {};
  }
  if (!store.stats || typeof store.stats !== "object") {
    store.stats = {};
  }
  return store;
}

function getAngpaoUserStat(store, userId) {
  if (!store.stats[userId] || typeof store.stats[userId] !== "object") {
    store.stats[userId] = {
      sentCount: 0,
      sentGold: 0,
      sentItems: 0,
      claimedCount: 0,
      claimedGold: 0,
      claimedItems: 0,
    };
  }
  return store.stats[userId];
}

function makeAngpaoId() {
  return `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function formatDurationLabel(minutes) {
  const m = Math.max(1, Math.floor(Number(minutes) || 1));
  if (m < 60) return `${m} นาที`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h} ชม. ${rem} นาที` : `${h} ชั่วโมง`;
}

// ===== แผงหลักสร้างอั่งเปา (วางในห้อง 1587787271934050464 คู่กับตารางคะแนนผู้นำ) =====
function buildAngpaoPanelPayload() {
  const banner = buildAngpaoBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🧧 ศูนย์แจกอั่งเปาฮอกวอตส์ | Hogwarts Red Envelope")
    .setDescription(
      "อยากเปย์เพื่อนหรือแจกของรางวัลในเซิร์ฟ? กดสร้างซองอั่งเปาด้านล่างได้เลย!\n\n" +
        "• 💰 **ซองอั่งเปาเงิน:** แจกเกลเลียนให้เพื่อน เลือกได้ทั้ง **🎲 สุ่มเงินลุ้นดวง** หรือ **⚖️ แบ่งเท่ากันทุกคน**\n" +
        "• 🎁 **ซองอั่งเปาสิ่งของ:** แจกของอะไรก็ได้จากคลังของคุณ *(น้ำยา • ม้วนคาถา • ไม้กายสิทธิ์ • เกราะ • ไอเทมกล่องสุ่ม • ไข่สัตว์ • อัญมณี • ของสะสม!)*\n" +
        "• 👥 **กำหนดจำนวนคนรับได้ (`1–50 คน`)** & **⏳ ตั้งเวลาปิดซองได้ (`1 นาที – 24 ชม.`)**\n" +
        "• ⚡ **ใครกดไม่ทัน = อด!** *(หากหมดเวลาแล้วยังมีเงินหรือของเหลือ ระบบโอนคืนเจ้าของซองให้อัตโนมัติ)*"
    )
    .setColor(0xd92626);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("angpao:create_money")
      .setLabel("สร้างอั่งเปาเงิน")
      .setEmoji("🧧")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("angpao:create_item")
      .setLabel("สร้างอั่งเปาสิ่งของ")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("angpao:my_history")
      .setLabel("ประวัติอั่งเปาของฉัน")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== รวมรายการสิ่งของทั้งหมดในกระเป๋าที่สามารถใส่ซองอั่งเปาได้ =====
function getGiveableItemEntries(user) {
  const entries = [];

  for (const [key, qty] of Object.entries(user.inventory || {})) {
    if (qty <= 0) continue;
    const item = SHOP_ITEMS[key];
    if (!item) continue;
    entries.push({
      kind: "inv",
      key,
      name: item.name,
      qty,
      desc: item.desc || "ไอเทมจากคลังเก็บของ",
    });
  }

  for (const gKey of GEM_ORDER) {
    const qty = user.gems?.[gKey] || 0;
    if (qty <= 0) continue;
    const g = GEMS[gKey];
    if (!g) continue;
    entries.push({
      kind: "gem",
      key: gKey,
      name: `${g.emoji} ${g.name}`,
      qty,
      desc: "อัญมณีจากเหมืองแร่",
    });
  }

  for (const [customName, qty] of Object.entries(user.customItems || {})) {
    if (qty <= 0) continue;
    entries.push({
      kind: "custom",
      key: customName,
      name: `🏆 ${customName}`,
      qty,
      desc: "ของสะสมพิเศษในคลัง",
    });
  }

  return entries;
}

function buildItemPickerView(userId, notice = "", page = 0) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const items = getGiveableItemEntries(user);
  const header = notice ? `${notice}\n\n` : "";

  if (items.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setTitle("🎁 สร้างอั่งเปาสิ่งของ")
          .setDescription(
            `${header}❌ ตอนนี้ยังไม่มีสิ่งของหรืออัญมณีในคลังให้ใส่ซองอั่งเปาเลยเพื่อน\n*(ลองไปซื้อของใน **#ตรอกไดแอกอน** หรือขุดแร่ใน **#เหมืองแร่** ก่อนนะ!)*`
          )
          .setColor(0xe74c3c),
      ],
      components: [],
    };
  }

  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(Number(page) || 0, totalPages - 1));
  const start = safePage * PAGE_SIZE;
  const shown = items.slice(start, start + PAGE_SIZE);
  const listText = shown
    .map((it) => `• **${it.name}** — มี **×${fmt(it.qty)}**`)
    .join("\n");

  const menu = new StringSelectMenuBuilder()
    .setCustomId("angpao:pick_item")
    .setPlaceholder(
      `เลือกสิ่งของที่ต้องการใส่ซองอั่งเปา${totalPages > 1 ? ` (หน้า ${safePage + 1}/${totalPages})` : ""}...`
    )
    .addOptions(
      shown.map((it, localIdx) => ({
        label: `${it.name} (มี ×${it.qty})`.slice(0, 100),
        description: it.desc.slice(0, 100),
        // ใช้ global index แทน customName ตรงๆ กันอักขระพิเศษหรือยาวเกิน 100 ตัวอักษร
        value: `${it.kind}:${start + localIdx}`,
      }))
    );

  const pageTitle =
    totalPages > 1
      ? ` (หน้า ${safePage + 1}/${totalPages} • ทั้งหมด ${items.length} รายการ)`
      : "";

  const embed = new EmbedBuilder()
    .setTitle(`🎁 เลือกสิ่งของที่จะใส่ซองอั่งเปา${pageTitle}`)
    .setDescription(
      `${header}เลือกไอเทมจากคลังของคุณด้านล่าง จากนั้นจะเด้งหน้าต่างให้ตั้ง **จำนวนคนรับ**, **จำนวนชิ้นต่อคน**, และ **เวลาหมดอายุ** ครับ!\n\n${listText}`
    )
    .setColor(0x2ecc71);

  const components = [new ActionRowBuilder().addComponents(menu)];
  if (totalPages > 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`angpao:item_page:${safePage - 1}`)
          .setLabel("หน้าก่อน")
          .setEmoji("◀️")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage <= 0),
        new ButtonBuilder()
          .setCustomId(`angpao:item_page_info:${safePage}`)
          .setLabel(`หน้า ${safePage + 1}/${totalPages}`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(`angpao:item_page:${safePage + 1}`)
          .setLabel("หน้าถัดไป")
          .setEmoji("▶️")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage >= totalPages - 1)
      )
    );
  }

  return {
    embeds: [embed],
    components,
  };
}

// ===== การ์ดซองอั่งเปาที่โพสต์ในห้องสาธารณะ =====
function buildEnvelopeMessagePayload(env) {
  const isClosed = env.status !== "active";
  const claimedCount = env.claims.length;
  const remainingSlots = Math.max(0, env.maxClaims - claimedCount);
  const expireUnix = Math.floor(env.expiresAt / 1000);

  let rewardSummary = "";
  if (env.kind === "money") {
    const modeTag =
      env.splitMode === "equal"
        ? "⚖️ แบ่งเท่ากันทุกคน"
        : "🎲 สุ่มลุ้นดวงต่อคน";
    rewardSummary =
      `💰 **เงินรางวัลรวม:** **${fmt(env.totalAmount)} G** *(${modeTag})*\n` +
      `💵 **ยอดคงเหลือในซอง:** **${fmt(env.remainingAmount)} G**`;
  } else {
    rewardSummary =
      `🎁 **ของรางวัล:** **${env.itemName}** *(แจกคนละ **×${fmt(env.perClaim)}** • รวมทั้งหมด ×${fmt(env.totalQty)})*\n` +
      `📦 **คงเหลือในซอง:** **×${fmt(env.remainingQty)}**`;
  }

  let statusLine = "";
  if (env.status === "active") {
    statusLine = `⏳ **ปิดรับอั่งเปา:** <t:${expireUnix}:R> *(<t:${expireUnix}:T>)* — **ใครกดไม่ทันอด!**`;
  } else if (env.status === "completed") {
    statusLine = "✅ **ซองอั่งเปาถูกกดรับครบทุกคนแล้ว!!**";
  } else {
    const refundNote =
      env.refundedAmount > 0
        ? ` *(คืนเงินที่เหลือ **${fmt(env.refundedAmount)} G** ให้เจ้าของซองแล้ว)*`
        : env.refundedQty > 0
          ? ` *(คืน **${env.itemName} ×${fmt(env.refundedQty)}** ที่เหลือให้เจ้าของซองแล้ว)*`
          : "";
    statusLine = `⌛ **หมดเวลารับอั่งเปาแล้ว!**${refundNote}`;
  }

  // หาคนดวงเฮงสุด (กรณีซองเงินแบบสุ่มและปิดซองแล้ว)
  let luckyWinnerId = null;
  if (env.kind === "money" && env.splitMode === "random" && isClosed && env.claims.length >= 2) {
    let bestAmt = -1;
    for (const c of env.claims) {
      if (c.amount > bestAmt) {
        bestAmt = c.amount;
        luckyWinnerId = c.userId;
      }
    }
  }

  let claimListText = "*ยังไม่มีใครกดรับ — รีบกดปุ่มด้านล่างเลย!*";
  if (env.claims.length > 0) {
    const displayClaims = env.claims.slice(0, 20);
    const lines = displayClaims.map((c, idx) => {
      if (env.kind === "money") {
        const crown = luckyWinnerId && c.userId === luckyWinnerId ? " 👑 **ดวงเฮงสุด!**" : "";
        return `${idx + 1}. <@${c.userId}> ได้รับ **+${fmt(c.amount)} G**${crown}`;
      }
      return `${idx + 1}. <@${c.userId}> ได้รับ **${env.itemName} ×${fmt(c.qty)}**`;
    });
    if (env.claims.length > displayClaims.length) {
      lines.push(`*...และอีก ${env.claims.length - displayClaims.length} คน*`);
    }
    claimListText = lines.join("\n");
  }

  const greetingBlock = env.note ? `💬 *"${env.note}"*\n\n` : "";
  const titlePrefix = env.kind === "money" ? "🧧 อั่งเปาเงินเกลเลียน" : "🎁 อั่งเปาสิ่งของวิเศษ";

  const embed = new EmbedBuilder()
    .setTitle(
      isClosed
        ? `${titlePrefix} — [ปิดซองแล้ว]`
        : `${titlePrefix} — แจก ${env.maxClaims} คน!!`
    )
    .setDescription(
      `${greetingBlock}` +
        `👤 **ผู้แจก:** <@${env.creatorId}>\n` +
        `${rewardSummary}\n` +
        `👥 **สิทธิ์รับซอง:** **${claimedCount}/${env.maxClaims} คน** *(เหลือ **${remainingSlots}** ซอง)*\n` +
        `${statusLine}\n\n` +
        `📋 **รายชื่อผู้โชคดี:**\n${claimListText}`
    )
    .setColor(isClosed ? 0x7f8c8d : env.kind === "money" ? 0xe74c3c : 0x2ecc71)
    .setFooter({
      text: isClosed
        ? `รหัสซอง ${env.id} • ปิดซองเรียบร้อย`
        : `รหัสซอง ${env.id} • กดรับได้คนละ 1 ครั้ง (เจ้าของซองกดรับเองไม่ได้)`,
    });

  const btnLabel =
    env.status === "completed"
      ? `อั่งเปาหมดแล้ว! (${claimedCount}/${env.maxClaims})`
      : env.status === "expired"
        ? `หมดเวลาแล้ว! (${claimedCount}/${env.maxClaims})`
        : `🧧 กดรับอั่งเปา! (เหลือ ${remainingSlots}/${env.maxClaims})`;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`angpao:claim:${env.id}`)
      .setLabel(btnLabel)
      .setStyle(isClosed ? ButtonStyle.Secondary : ButtonStyle.Danger)
      .setDisabled(isClosed)
  );

  return {
    content: isClosed
      ? ""
      : `🧧 **<@${env.creatorId}> แจกอั่งเปา!!** รีบกดรับก่อนหมดเวลา <t:${expireUnix}:R>!`,
    embeds: [embed],
    components: [row],
  };
}

// ===== คืนเงิน/ของที่เหลือเมื่อซองหมดเวลา =====
function refundLeftoversToCreator(env) {
  const eco = loadEconomy();
  const creator = getEconomyUser(eco, env.creatorId);
  let refundedAmount = 0;
  let refundedQty = 0;

  if (env.kind === "money") {
    if (env.remainingAmount > 0) {
      refundedAmount = env.remainingAmount;
      creator.galleons += refundedAmount;
      env.remainingAmount = 0;
      saveEconomy(eco);
    }
  } else if (env.remainingQty > 0) {
    refundedQty = env.remainingQty;
    if (env.itemKind === "inv") {
      creator.inventory[env.itemKey] = (creator.inventory[env.itemKey] || 0) + refundedQty;
    } else if (env.itemKind === "gem") {
      creator.gems[env.itemKey] = (creator.gems[env.itemKey] || 0) + refundedQty;
    } else if (env.itemKind === "custom") {
      creator.customItems[env.itemKey] = (creator.customItems[env.itemKey] || 0) + refundedQty;
    }
    env.remainingQty = 0;
    saveEconomy(eco);
  }

  env.refundedAmount = refundedAmount;
  env.refundedQty = refundedQty;
}

async function expireEnvelopeNow(angpaoId, client = cachedClient) {
  if (expiryTimers.has(angpaoId)) {
    clearTimeout(expiryTimers.get(angpaoId));
    expiryTimers.delete(angpaoId);
  }

  const store = ensureAngpaoStore();
  const env = store.envelopes[angpaoId];
  if (!env || env.status !== "active") return false;

  env.status = env.claims.length >= env.maxClaims ? "completed" : "expired";
  env.closedAt = Date.now();
  if (env.status === "expired") {
    refundLeftoversToCreator(env);
  }
  saveAngpaos(store);
  flushAllCaches();

  if (client && env.channelId && env.messageId) {
    try {
      const ch = await client.channels.fetch(env.channelId).catch(() => null);
      if (ch && ch.isTextBased()) {
        const msg = await ch.messages.fetch(env.messageId).catch(() => null);
        if (msg) {
          await msg.edit(buildEnvelopeMessagePayload(env)).catch(() => {});
        }
      }
    } catch {
      // ignore if message deleted
    }
  }
  return true;
}

function scheduleEnvelopeExpiry(env, client = cachedClient) {
  if (!env || env.status !== "active") return;
  if (expiryTimers.has(env.id)) {
    clearTimeout(expiryTimers.get(env.id));
    expiryTimers.delete(env.id);
  }
  const delayMs = Math.max(0, env.expiresAt - Date.now());
  if (delayMs === 0) {
    expireEnvelopeNow(env.id, client).catch(() => {});
    return;
  }
  const timer = setTimeout(() => {
    expireEnvelopeNow(env.id, client).catch((err) => {
      console.error("[Angpao Expiry Error]", err);
    });
  }, Math.min(delayMs, 2_147_483_647));
  timer.unref?.();
  expiryTimers.set(env.id, timer);
}

// เรียกตอนบอทพร้อม (clientReady) เพื่อกู้ Timer ซองที่ยังไม่หมดเวลาและปิดซองที่หมดเวลาไประหว่างบอทรีสตาร์ท
async function initAngpaoTimers(client) {
  cachedClient = client;
  const store = ensureAngpaoStore();
  const now = Date.now();
  let expiredCount = 0;
  let resumedCount = 0;

  for (const env of Object.values(store.envelopes)) {
    if (!env || env.status !== "active") continue;
    if (now >= env.expiresAt || env.claims.length >= env.maxClaims) {
      await expireEnvelopeNow(env.id, client);
      expiredCount += 1;
    } else {
      scheduleEnvelopeExpiry(env, client);
      resumedCount += 1;
    }
  }

  if (expiredCount > 0 || resumedCount > 0) {
    console.log(
      `[Angpao] กู้คืนซองอั่งเปา: กำลังเปิด ${resumedCount} ซอง • ปิด/คืนของหมดเวลา ${expiredCount} ซอง`
    );
  }
}

function cleanupAngpaoOnShutdown() {
  for (const t of expiryTimers.values()) {
    clearTimeout(t);
  }
  expiryTimers.clear();
}

function hasActiveAngpaoInChannel(channelId) {
  if (!channelId) return false;
  const store = ensureAngpaoStore();
  const now = Date.now();
  return Object.values(store.envelopes).some(
    (env) => env && env.status === "active" && env.channelId === channelId && now < env.expiresAt
  );
}

// ===== Core สร้างอั่งเปาเงิน (Escrow หักเงินทันที!) =====
function createMoneyEnvelope({
  creatorId,
  totalAmount,
  maxClaims,
  durationMin,
  splitMode = "random",
  note = "",
  channelId = "",
}) {
  const amt = Math.floor(Number(totalAmount));
  const slots = Math.floor(Number(maxClaims));
  const mins = Math.floor(Number(durationMin));

  if (!Number.isFinite(amt) || amt < 10) {
    return { ok: false, error: "❌ จำนวนเงินรวมต้องอย่างน้อย **10 G** นะเพื่อน!" };
  }
  if (!Number.isFinite(slots) || slots < 1 || slots > MAX_CLAIMS_LIMIT) {
    return {
      ok: false,
      error: `❌ จำนวนคนรับต้องอยู่ระหว่าง **1–${MAX_CLAIMS_LIMIT} คน** นะเพื่อน!`,
    };
  }
  if (amt < slots) {
    return {
      ok: false,
      error: `❌ จำนวนเงินรวม (**${fmt(amt)} G**) ต้องไม่น้อยกว่าจำนวนคนรับ (**${slots} คน**) เพื่อให้ทุกคนได้อย่างน้อย 1 G!`,
    };
  }
  if (!Number.isFinite(mins) || mins < MIN_DURATION_MIN || mins > MAX_DURATION_MIN) {
    return {
      ok: false,
      error: `❌ เวลาหมดอายุต้องอยู่ระหว่าง **${MIN_DURATION_MIN}–${MAX_DURATION_MIN} นาที** (สูงสุด 24 ชม.)!`,
    };
  }

  const eco = loadEconomy();
  const user = getEconomyUser(eco, creatorId);
  if (user.galleons < amt) {
    return {
      ok: false,
      error: `❌ เงินสดติดตัวไม่พอสร้างอั่งเปา! *(ต้องการ **${fmt(amt)} G** • มี **${fmt(user.galleons)} G** — ถ้าฝากธนาคารไว้ไปถอนออกมาก่อนนะ)*`,
    };
  }

  // หักเงินเข้ากองกลางซองอั่งเปาทันที!
  user.galleons -= amt;
  saveEconomy(eco);

  const now = Date.now();
  const env = {
    id: makeAngpaoId(),
    kind: "money",
    creatorId,
    channelId,
    messageId: null,
    totalAmount: amt,
    remainingAmount: amt,
    splitMode: splitMode === "equal" ? "equal" : "random",
    maxClaims: slots,
    durationMin: mins,
    note: String(note || "").replace(/[@`]/g, "").trim().slice(0, 120),
    createdAt: now,
    expiresAt: now + mins * 60 * 1000,
    closedAt: null,
    status: "active",
    claims: [],
    refundedAmount: 0,
    refundedQty: 0,
  };

  const store = ensureAngpaoStore();
  store.envelopes[env.id] = env;
  const st = getAngpaoUserStat(store, creatorId);
  st.sentCount += 1;
  st.sentGold += amt;
  saveAngpaos(store);
  flushAllCaches();

  return { ok: true, env, galleonsLeft: user.galleons };
}

// ===== Core สร้างอั่งเปาสิ่งของ (Escrow หักของทันที!) =====
function createItemEnvelope({
  creatorId,
  itemKind,
  itemKey,
  itemName,
  maxClaims,
  perClaim = 1,
  durationMin,
  note = "",
  channelId = "",
}) {
  const slots = Math.floor(Number(maxClaims));
  const each = Math.floor(Number(perClaim));
  const mins = Math.floor(Number(durationMin));

  if (!Number.isFinite(slots) || slots < 1 || slots > MAX_CLAIMS_LIMIT) {
    return {
      ok: false,
      error: `❌ จำนวนคนรับต้องอยู่ระหว่าง **1–${MAX_CLAIMS_LIMIT} คน** นะเพื่อน!`,
    };
  }
  if (!Number.isFinite(each) || each < 1 || each > 999) {
    return { ok: false, error: "❌ จำนวนชิ้นต่อคนต้องอย่างน้อย **1 ชิ้น**!" };
  }
  if (!Number.isFinite(mins) || mins < MIN_DURATION_MIN || mins > MAX_DURATION_MIN) {
    return {
      ok: false,
      error: `❌ เวลาหมดอายุต้องอยู่ระหว่าง **${MIN_DURATION_MIN}–${MAX_DURATION_MIN} นาที** (สูงสุด 24 ชม.)!`,
    };
  }

  const totalNeeded = slots * each;
  const eco = loadEconomy();
  const user = getEconomyUser(eco, creatorId);

  let owned = 0;
  if (itemKind === "inv") owned = user.inventory?.[itemKey] || 0;
  else if (itemKind === "gem") owned = user.gems?.[itemKey] || 0;
  else if (itemKind === "custom") owned = user.customItems?.[itemKey] || 0;

  if (owned < totalNeeded) {
    return {
      ok: false,
      error: `❌ **${itemName}** ในคลังไม่พอ! *(ต้องใช้ทั้งหมด **×${fmt(totalNeeded)}** สำหรับ ${slots} คน × ${each} ชิ้น แต่มีแค่ **×${fmt(owned)}**)*`,
    };
  }

  // หักของออกจากคลังผู้สร้างทันที!
  if (itemKind === "inv") {
    user.inventory[itemKey] -= totalNeeded;
    if (user.inventory[itemKey] <= 0) {
      delete user.inventory[itemKey];
      if (user.equippedWand === itemKey) user.equippedWand = null;
      if (user.equippedArmor === itemKey) user.equippedArmor = null;
    }
  } else if (itemKind === "gem") {
    user.gems[itemKey] -= totalNeeded;
    if (user.gems[itemKey] <= 0) delete user.gems[itemKey];
  } else if (itemKind === "custom") {
    user.customItems[itemKey] -= totalNeeded;
    if (user.customItems[itemKey] <= 0) delete user.customItems[itemKey];
  }
  saveEconomy(eco);

  const now = Date.now();
  const env = {
    id: makeAngpaoId(),
    kind: "item",
    creatorId,
    channelId,
    messageId: null,
    itemKind,
    itemKey,
    itemName,
    perClaim: each,
    totalQty: totalNeeded,
    remainingQty: totalNeeded,
    maxClaims: slots,
    durationMin: mins,
    note: String(note || "").replace(/[@`]/g, "").trim().slice(0, 120),
    createdAt: now,
    expiresAt: now + mins * 60 * 1000,
    closedAt: null,
    status: "active",
    claims: [],
    refundedAmount: 0,
    refundedQty: 0,
  };

  const store = ensureAngpaoStore();
  store.envelopes[env.id] = env;
  const st = getAngpaoUserStat(store, creatorId);
  st.sentCount += 1;
  st.sentItems += totalNeeded;
  saveAngpaos(store);
  flushAllCaches();

  return { ok: true, env };
}

// ===== Core กดรับอั่งเปา (Atomic + กันรับซ้ำ + กันหมดเวลา) =====
function claimEnvelope(angpaoId, claimerId) {
  if (claimLocks.has(angpaoId)) {
    return { ok: false, error: "⏳ มีคนกำลังแย่งกดรับอยู่พอดี กดซ้ำอีกทีเร็ว!" };
  }
  claimLocks.add(angpaoId);

  try {
    const store = ensureAngpaoStore();
    const env = store.envelopes[angpaoId];
    if (!env) {
      return { ok: false, error: "❌ ไม่พบซองอั่งเปานี้แล้ว" };
    }

    if (env.creatorId === claimerId) {
      return { ok: false, error: "❌ เจ้าของซองกดรับอั่งเปาตัวเองไม่ได้นะเพื่อน! ให้เพื่อนคนอื่นมารับสิ" };
    }

    if (env.claims.some((c) => c.userId === claimerId)) {
      return { ok: false, error: "⚠️ คุณกดรับอั่งเปาซองนี้ไปแล้วนะเพื่อน (รับได้คนละ 1 ครั้ง)" };
    }

    const now = Date.now();
    if (env.status !== "active" || now >= env.expiresAt) {
      let expiredNow = false;
      if (env.status === "active") {
        env.status = "expired";
        env.closedAt = now;
        refundLeftoversToCreator(env);
        saveAngpaos(store);
        flushAllCaches();
        expiredNow = true;
      }
      return {
        ok: false,
        expiredNow,
        env,
        error: "⌛ ช้าไปนิดเดียว! ซองอั่งเปานี้หมดเวลาแล้ว อดเลยเพื่อน!",
      };
    }

    const remainingSlots = env.maxClaims - env.claims.length;
    if (remainingSlots <= 0) {
      env.status = "completed";
      env.closedAt = now;
      saveAngpaos(store);
      return {
        ok: false,
        expiredNow: true,
        env,
        error: "💨 ช้าไปนิดเดียว! ซองอั่งเปานี้ถูกกดรับหมดแล้ว อดเลยเพื่อน!",
      };
    }

    const eco = loadEconomy();
    const receiver = getEconomyUser(eco, claimerId);
    const stat = getAngpaoUserStat(store, claimerId);

    let rewardText = "";
    if (env.kind === "money") {
      let won = 0;
      if (remainingSlots === 1) {
        won = env.remainingAmount;
      } else if (env.splitMode === "equal") {
        const base = Math.floor(env.totalAmount / env.maxClaims);
        const rem = env.totalAmount % env.maxClaims;
        const idx = env.claims.length;
        won = Math.min(env.remainingAmount, base + (idx < rem ? 1 : 0));
      } else {
        // สุ่มสไตล์อั่งเปาจริง: เหลืออย่างน้อย 1 G ให้ทุกคนที่เหลือ และสุ่มได้สูงสุด 2× ค่าเฉลี่ย!
        const maxPossible = env.remainingAmount - (remainingSlots - 1);
        const avgCap = Math.max(1, Math.floor((env.remainingAmount / remainingSlots) * 2));
        const hi = Math.max(1, Math.min(maxPossible, avgCap));
        won = randInt(1, hi);
      }

      env.remainingAmount = Math.max(0, env.remainingAmount - won);
      receiver.galleons += won;
      saveEconomy(eco);

      env.claims.push({ userId: claimerId, amount: won, at: now });
      stat.claimedCount += 1;
      stat.claimedGold += won;
      rewardText = `💰 **+${fmt(won)} G** *(เงินติดตัวตอนนี้: **${fmt(receiver.galleons)} G**)*`;
    } else {
      const qty = Math.min(env.remainingQty, env.perClaim);
      env.remainingQty = Math.max(0, env.remainingQty - qty);

      if (env.itemKind === "inv") {
        receiver.inventory[env.itemKey] = (receiver.inventory[env.itemKey] || 0) + qty;
      } else if (env.itemKind === "gem") {
        receiver.gems[env.itemKey] = (receiver.gems[env.itemKey] || 0) + qty;
      } else if (env.itemKind === "custom") {
        receiver.customItems[env.itemKey] = (receiver.customItems[env.itemKey] || 0) + qty;
      }
      saveEconomy(eco);

      env.claims.push({ userId: claimerId, qty, at: now });
      stat.claimedCount += 1;
      stat.claimedItems += qty;
      rewardText = `🎁 **${env.itemName} ×${fmt(qty)}** *(เก็บเข้าคลังของคุณแล้ว!)*`;
    }

    const finished = env.claims.length >= env.maxClaims;
    if (finished) {
      env.status = "completed";
      env.closedAt = now;
      if (expiryTimers.has(env.id)) {
        clearTimeout(expiryTimers.get(env.id));
        expiryTimers.delete(env.id);
      }
    }

    saveAngpaos(store);
    flushAllCaches();

    return { ok: true, env, finished, rewardText };
  } finally {
    claimLocks.delete(angpaoId);
  }
}

// ===== มุมมองประวัติอั่งเปาของฉัน =====
function buildMyHistoryView(userId, displayName) {
  const store = ensureAngpaoStore();
  const st = getAngpaoUserStat(store, userId);
  const myActive = Object.values(store.envelopes).filter(
    (e) => e && e.creatorId === userId && e.status === "active"
  );

  const activeLines = myActive.length
    ? myActive
        .slice(0, 8)
        .map((e) => {
          const what =
            e.kind === "money"
              ? `💰 ${fmt(e.totalAmount)} G`
              : `🎁 ${e.itemName} ×${e.totalQty}`;
          return `• ${what} — รับแล้ว **${e.claims.length}/${e.maxClaims}** • ปิด <t:${Math.floor(e.expiresAt / 1000)}:R>`;
        })
        .join("\n")
    : "*ยังไม่มีซองอั่งเปาที่เปิดอยู่*";

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(`📜 สถิติอั่งเปาของ ${displayName}`)
        .setDescription(
          `🧧 **แจกอั่งเปาไปแล้ว:** **${fmt(st.sentCount)} ซอง** *(เงินรวม **${fmt(st.sentGold)} G** • ไอเทมรวม **${fmt(st.sentItems)} ชิ้น**)*\n` +
            `🎉 **กดรับอั่งเปาแล้ว:** **${fmt(st.claimedCount)} ครั้ง** *(ได้เงินรวม **${fmt(st.claimedGold)} G** • ได้ไอเทม **${fmt(st.claimedItems)} ชิ้น**)*\n\n` +
            `🔥 **ซองของคุณที่กำลังเปิดรับอยู่:**\n${activeLines}`
        )
        .setColor(0xd92626),
    ],
    components: [],
  };
}

// ===== คำสั่งแชท (!อั่งเปา / !angpao) =====
async function handleAngpaoCommand(message) {
  await message.reply(buildAngpaoPanelPayload());
}

// ===== จัดการปุ่ม / SelectMenu / Modal ของระบบอั่งเปา =====
async function handleAngpaoInteraction(interaction) {
  // ===== 1. Modal Submit: สร้างอั่งเปาเงิน =====
  if (
    interaction.isModalSubmit() &&
    interaction.customId === "angpao:money_modal"
  ) {
    const rawAmt = (interaction.fields.getTextInputValue("ap_amount") || "").replace(/,/g, "").trim();
    const rawSlots = (interaction.fields.getTextInputValue("ap_slots") || "").trim();
    const rawMins = (interaction.fields.getTextInputValue("ap_mins") || "").trim();
    const rawMode = (interaction.fields.getTextInputValue("ap_mode") || "สุ่ม").trim().toLowerCase();
    const rawNote = (interaction.fields.getTextInputValue("ap_note") || "").trim();

    const splitMode =
      rawMode.includes("เท่า") || rawMode.includes("equal") ? "equal" : "random";

    const res = createMoneyEnvelope({
      creatorId: interaction.user.id,
      totalAmount: rawAmt,
      maxClaims: rawSlots,
      durationMin: rawMins,
      splitMode,
      note: rawNote,
      channelId: interaction.channelId,
    });

    if (!res.ok) {
      await interaction.reply({ content: res.error, flags: MessageFlags.Ephemeral });
      return true;
    }

    const posted = await interaction.channel
      ?.send(buildEnvelopeMessagePayload(res.env))
      .catch(() => null);

    if (posted) {
      const store = ensureAngpaoStore();
      if (store.envelopes[res.env.id]) {
        store.envelopes[res.env.id].messageId = posted.id;
        saveAngpaos(store);
        flushAllCaches();
      }
      scheduleEnvelopeExpiry(res.env, interaction.client);
    }

    await interaction.reply({
      content: `✅ สร้าง **🧧 อั่งเปาเงิน ${fmt(res.env.totalAmount)} G** (สำหรับ **${res.env.maxClaims} คน** • เวลา **${formatDurationLabel(res.env.durationMin)}**) เรียบร้อยแล้ว!\n💰 เงินสดคงเหลือ: **${fmt(res.galleonsLeft)} G**`,
      flags: MessageFlags.Ephemeral,
    });

    if (onAngpaoPublicEvent) onAngpaoPublicEvent(interaction.channelId);
    return true;
  }

  // ===== 2. Modal Submit: สร้างอั่งเปาสิ่งของ =====
  if (
    interaction.isModalSubmit() &&
    interaction.customId.startsWith("angpao:item_modal:")
  ) {
    const parts = interaction.customId.split(":");
    const itemKind = parts[2];
    const itemIdx = parseInt(parts[3], 10);

    const eco = loadEconomy();
    const user = getEconomyUser(eco, interaction.user.id);
    const items = getGiveableItemEntries(user);
    const chosen = items[itemIdx];

    if (!chosen || chosen.kind !== itemKind) {
      await interaction.reply({
        content: "❌ รายการไอเทมในคลังเปลี่ยนแปลงแล้ว กรุณากด **🎁 สร้างอั่งเปาสิ่งของ** ใหม่อีกครั้งนะเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const rawSlots = (interaction.fields.getTextInputValue("ap_slots") || "").trim();
    const rawEach = (interaction.fields.getTextInputValue("ap_each") || "1").trim();
    const rawMins = (interaction.fields.getTextInputValue("ap_mins") || "").trim();
    const rawNote = (interaction.fields.getTextInputValue("ap_note") || "").trim();

    const res = createItemEnvelope({
      creatorId: interaction.user.id,
      itemKind: chosen.kind,
      itemKey: chosen.key,
      itemName: chosen.name,
      maxClaims: rawSlots,
      perClaim: rawEach,
      durationMin: rawMins,
      note: rawNote,
      channelId: interaction.channelId,
    });

    if (!res.ok) {
      await interaction.reply({ content: res.error, flags: MessageFlags.Ephemeral });
      return true;
    }

    const posted = await interaction.channel
      ?.send(buildEnvelopeMessagePayload(res.env))
      .catch(() => null);

    if (posted) {
      const store = ensureAngpaoStore();
      if (store.envelopes[res.env.id]) {
        store.envelopes[res.env.id].messageId = posted.id;
        saveAngpaos(store);
        flushAllCaches();
      }
      scheduleEnvelopeExpiry(res.env, interaction.client);
    }

    const replyPayload = {
      content: `✅ สร้าง **🎁 อั่งเปา ${res.env.itemName} ×${fmt(res.env.totalQty)}** *(แจก **${res.env.maxClaims} คน** คนละ ×${fmt(res.env.perClaim)} • เวลา **${formatDurationLabel(res.env.durationMin)}**)* เรียบร้อยแล้ว!`,
      embeds: [],
      components: [],
    };
    if (interaction.isFromMessage()) {
      await interaction.update(replyPayload);
    } else {
      await interaction.reply({ ...replyPayload, flags: MessageFlags.Ephemeral });
    }

    if (onAngpaoPublicEvent) onAngpaoPublicEvent(interaction.channelId);
    return true;
  }

  // ===== 3. SelectMenu: เลือกไอเทมที่จะใส่ซอง =====
  if (
    interaction.isStringSelectMenu() &&
    interaction.customId === "angpao:pick_item"
  ) {
    const val = interaction.values[0] || "";
    const [itemKind, idxStr] = val.split(":");
    const itemIdx = parseInt(idxStr, 10);

    const eco = loadEconomy();
    const user = getEconomyUser(eco, interaction.user.id);
    const items = getGiveableItemEntries(user);
    const chosen = items[itemIdx];

    if (!chosen || chosen.kind !== itemKind) {
      await interaction.update(
        buildItemPickerView(interaction.user.id, "❌ ไม่พบไอเทมนี้แล้ว ลองเลือกใหม่อีกครั้งนะ")
      );
      return true;
    }

    const maxSlotsHint = Math.min(MAX_CLAIMS_LIMIT, chosen.qty);
    const modal = new ModalBuilder()
      .setCustomId(`angpao:item_modal:${chosen.kind}:${itemIdx}`)
      .setTitle(`อั่งเปา: ${chosen.name}`.slice(0, 45));

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_slots")
          .setLabel(`จำนวนคนรับ (มี ×${chosen.qty} • สูงสุด ${maxSlotsHint} คน)`.slice(0, 45))
          .setPlaceholder(`เช่น 1 หรือ ${maxSlotsHint}`)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(2)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_each")
          .setLabel("แจกคนละกี่ชิ้น (พิมพ์ 1 ถ้าแจกคนละ 1 ชิ้น)")
          .setValue("1")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(3)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_mins")
          .setLabel("ตั้งเวลาปิดรับ (นาที • 1–1440 นาที)")
          .setPlaceholder("เช่น 1, 5, 10, 30, 60")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(4)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_note")
          .setLabel("ข้อความอวยพร (ไม่บังคับ)")
          .setPlaceholder("เช่น แจกของฟรี กดให้ทันนะทุกคน!")
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(120)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  // ===== 4. Buttons =====
  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("angpao:")) return false;

  if (interaction.customId.startsWith("angpao:item_page:")) {
    const page = parseInt(interaction.customId.split(":")[2], 10) || 0;
    await interaction.update(buildItemPickerView(interaction.user.id, "", page));
    return true;
  }

  if (interaction.customId === "angpao:create_money") {
    const eco = loadEconomy();
    const user = getEconomyUser(eco, interaction.user.id);

    const modal = new ModalBuilder()
      .setCustomId("angpao:money_modal")
      .setTitle("🧧 สร้างซองอั่งเปาเงินเกลเลียน");

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_amount")
          .setLabel(`จำนวนเงินรวม (มี ${fmt(user.galleons)} G)`.slice(0, 45))
          .setPlaceholder("เช่น 1000, 5000, 50000")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_slots")
          .setLabel(`แจกกี่คน (1–${MAX_CLAIMS_LIMIT} คน)`)
          .setPlaceholder("เช่น 3, 5, 10")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(2)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_mins")
          .setLabel("ตั้งเวลาหมดอายุ (นาที • 1–1440 นาที)")
          .setPlaceholder("เช่น 1, 5, 15, 60 (หมดเวลากดไม่ทันอด!)")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(4)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_mode")
          .setLabel("วิธีแบ่งเงิน (พิมพ์ สุ่ม หรือ เท่า)")
          .setValue("สุ่ม")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ap_note")
          .setLabel("ข้อความอวยพร (ไม่บังคับ)")
          .setPlaceholder("เช่น เฮงๆ รวยๆ รับอั่งเปาไปเลย!")
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(120)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  if (interaction.customId === "angpao:create_item") {
    await interaction.reply({
      ...buildItemPickerView(interaction.user.id),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.customId === "angpao:my_history") {
    const displayName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    await interaction.reply({
      ...buildMyHistoryView(interaction.user.id, displayName),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.customId.startsWith("angpao:claim:")) {
    const angpaoId = interaction.customId.slice("angpao:claim:".length);
    const res = claimEnvelope(angpaoId, interaction.user.id);

    if (!res.ok) {
      if (res.expiredNow && res.env) {
        await interaction.message
          ?.edit(buildEnvelopeMessagePayload(res.env))
          .catch(() => {});
      }
      await interaction.reply({ content: res.error, flags: MessageFlags.Ephemeral });
      return true;
    }

    // อัปเดตการ์ดซองอั่งเปาในห้องทันที!
    await interaction.message
      ?.edit(buildEnvelopeMessagePayload(res.env))
      .catch(() => {});

    await interaction.reply({
      content: `🎉 **ยินดีด้วย!!** คุณกดรับอั่งเปาจาก <@${res.env.creatorId}> ทันเวลา!\nได้รับ: ${res.rewardText}`,
      flags: MessageFlags.Ephemeral,
    });

    if (res.finished && onAngpaoPublicEvent) {
      onAngpaoPublicEvent(interaction.channelId);
    }
    return true;
  }

  return false;
}

module.exports = {
  MAX_CLAIMS_LIMIT,
  MIN_DURATION_MIN,
  MAX_DURATION_MIN,
  isAngpaoCommand,
  buildAngpaoPanelPayload,
  buildEnvelopeMessagePayload,
  createMoneyEnvelope,
  createItemEnvelope,
  claimEnvelope,
  expireEnvelopeNow,
  initAngpaoTimers,
  cleanupAngpaoOnShutdown,
  hasActiveAngpaoInChannel,
  handleAngpaoCommand,
  handleAngpaoInteraction,
  setOnAngpaoPublicEvent,
};
