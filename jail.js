const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require("discord.js");
const {
  loadCrimeStats,
  saveCrimeStats,
  getCrimeUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");
const {
  resolveChannelForGuild,
  formatChannelRefForGuild,
} = require("./channels");

const ESCAPE_COOLDOWN_MS = 2 * 60 * 1000; // คูลดาวน์แหกคุก 2 นาที
const ESCAPE_SUCCESS_CHANCE = 0.3; // โอกาสแหกคุกสำเร็จ 30%
const ESCAPE_FAIL_EXTRA_MIN = 15; // แหกคุกพลาดเพิ่มโทษ +15 นาที
const ESCAPE_FAIL_EXTRA_BAIL = 150; // แหกคุกพลาดเพิ่มค่าประกัน +150 G

const ADMIN_JAIL_COMMANDS = new Set(["!unjail", "!ปล่อยคุก", "!free"]);

const ASSETS_DIR = path.join(__dirname, "assets");
const JAIL_BANNER_FILE = path.join(ASSETS_DIR, "jail-banner.png");
const JAIL_BANNER_NAME = "jail-banner.png";

let onJailPublicEvent = null;

function setOnJailPublicEvent(cb) {
  onJailPublicEvent = typeof cb === "function" ? cb : null;
}

function getJailChannelId() {
  return process.env.JAIL_CHANNEL_ID?.trim() || "";
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function formatDuration(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours} ชม. ${mins} นาที` : `${hours} ชม.`;
  }
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

function formatMinutesLabel(minutes) {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs > 0 && mins > 0) return `${hrs} ชั่วโมง ${mins} นาที`;
  if (hrs > 0) return `${hrs} ชั่วโมง`;
  return `${mins} นาที`;
}

function buildJailBannerAttachment() {
  if (!fs.existsSync(JAIL_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(JAIL_BANNER_FILE, {
      name: JAIL_BANNER_NAME,
    }),
    url: `attachment://${JAIL_BANNER_NAME}`,
  };
}

function isJailCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!jail" ||
    cmd === "!คุก" ||
    cmd === "!bail" ||
    cmd === "!ประกันตัว" ||
    cmd === "!escape" ||
    cmd === "!แหกคุก" ||
    ADMIN_JAIL_COMMANDS.has(cmd)
  );
}

function isAdminJailCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return ADMIN_JAIL_COMMANDS.has(cmd);
}

function isJailAdmin(message) {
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

// ===== ตรวจสถานะติดคุก =====
function getJailStatus(userId) {
  const stats = loadCrimeStats();
  const u = stats[userId];
  if (!u || typeof u.jailUntil !== "number" || u.jailUntil <= Date.now()) {
    return {
      jailed: false,
      remainingMs: 0,
      reason: "",
      bailCost: 0,
      jailUntil: 0,
    };
  }
  return {
    jailed: true,
    remainingMs: u.jailUntil - Date.now(),
    reason: u.jailReason || "ก่ออาชญากรรมในโลกเวทมนตร์",
    bailCost: Math.max(100, Number(u.bailCost) || 300),
    jailUntil: u.jailUntil,
  };
}

function getAllActivePrisoners() {
  const stats = loadCrimeStats();
  const now = Date.now();
  const list = [];
  for (const [uid, u] of Object.entries(stats)) {
    if (u && typeof u.jailUntil === "number" && u.jailUntil > now) {
      list.push({
        userId: uid,
        remainingMs: u.jailUntil - now,
        reason: u.jailReason || "ก่ออาชญากรรม",
        bailCost: Math.max(100, Number(u.bailCost) || 300),
      });
    }
  }
  list.sort((a, b) => b.remainingMs - a.remainingMs);
  return list;
}

function formatJailBlockMessage(userId, client = null, guildId = null) {
  const st = getJailStatus(userId);
  if (!st.jailed) return "";
  const jailRaw = getJailChannelId();
  const where = guildId && client
    ? formatChannelRefForGuild(client, jailRaw, guildId, "ด้วยคำสั่ง !jail / !bail")
    : jailRaw
      ? `ที่ห้อง <#${jailRaw.split(/[,\s]+/)[0]}>`
      : "ที่ห้องคุกอัซคาบัน";
  return (
    `⛓️ **มึงยังติดคุกอัซคาบันอยู่เพื่อน!** *(ข้อหา: ${st.reason})*\n` +
    `⏳ เหลือโทษอีก **${formatDuration(st.remainingMs)}** • 💵 ค่าประกันตัว: **${fmt(st.bailCost)} G**\n` +
    `👉 ระหว่างติดคุกห้ามทำงาน / เล่นคาสิโน / ขุดแร่ / ประลอง PvP — ไปจ่ายเงินประกันตัวหรือลองแหกคุกได้${where}!`
  );
}

// ===== ส่งผู้เล่นเข้าคุกอัซคาบัน (เดี่ยว • ส่งประกาศเฉพาะเซิร์ฟที่เกิดเหตุ!) =====
async function sendToJail(
  client,
  userId,
  {
    minutes = 5,
    bailCost = 300,
    reason = "ปล้นไม่สำเร็จ",
    announce = true,
    guildId = null,
  } = {}
) {
  const stats = loadCrimeStats();
  const u = getCrimeUser(stats, userId);
  const now = Date.now();
  const addMs = minutes * 60 * 1000;
  u.jailUntil = Math.max(now, u.jailUntil) + addMs;
  u.jailReason = reason;
  u.bailCost = Math.max(u.bailCost || 0, bailCost);
  u.timesJailed += 1;
  saveCrimeStats(stats);

  if (announce) {
    await postJailWarrant(client, [userId], {
      minutes,
      bailCost: u.bailCost,
      reason,
      guildId,
    });
  }
  return getJailStatus(userId);
}

// ===== ส่งเข้าคุกอัซคาบันยกแก๊ง =====
async function sendGroupToJail(
  client,
  userIds,
  {
    minutes = 12,
    bailCost = 800,
    reason = "ปล้นห้องนิรภัยมังกรไม่สำเร็จ",
    guildId = null,
  } = {}
) {
  const stats = loadCrimeStats();
  const now = Date.now();
  const addMs = minutes * 60 * 1000;

  for (const uid of userIds) {
    const u = getCrimeUser(stats, uid);
    u.jailUntil = Math.max(now, u.jailUntil) + addMs;
    u.jailReason = reason;
    u.bailCost = Math.max(u.bailCost || 0, bailCost);
    u.timesJailed += 1;
  }
  saveCrimeStats(stats);

  await postJailWarrant(client, userIds, { minutes, bailCost, reason, guildId });
}

async function postJailWarrant(
  client,
  userIds,
  { minutes, bailCost, reason, guildId = null }
) {
  const jailRaw = getJailChannelId();
  if (!jailRaw || !client) return;

  try {
    const channel = await resolveChannelForGuild(client, jailRaw, guildId);
    if (!channel || !channel.isTextBased()) return;

    const mentions = userIds.map((id) => `<@${id}>`).join(", ");
    const isGroup = userIds.length > 1;
    const embed = new EmbedBuilder()
      .setTitle(
        isGroup
          ? `⛓️ มือปราบมารรวบยกแก๊ง ${userIds.length} คนเข้าอัซคาบัน!`
          : "⛓️ มือปราบมารส่งตัวนักโทษเข้าคุกอัซคาบัน!"
      )
      .setDescription(
        `👤 **นักโทษ:** ${mentions}\n` +
          `📜 **ข้อหา:** ${reason}\n` +
          `⏳ **จำคุก:** **${formatMinutesLabel(minutes)}** | 💵 **ค่าประกันตัว:** **${fmt(bailCost)} G**/คน\n\n` +
          "🔒 *ห้ามทำงาน / คาสิโน / ขุดแร่ / PvP จนกว่าจะพ้นโทษ, จ่ายประกันตัว, หรือแหกคุกสำเร็จ!*"
      )
      .setColor(0x2c3e50);

    const components = [];
    if (userIds.length === 1) {
      components.push(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`jail:bail_user:${userIds[0]}`)
            .setLabel(`ประกันตัวให้ (${fmt(bailCost)} G)`)
            .setEmoji("💵")
            .setStyle(ButtonStyle.Success)
        )
      );
    }

    await channel.send({ embeds: [embed], components });
    if (onJailPublicEvent) onJailPublicEvent(channel.id);
  } catch (err) {
    console.error("[Jail Warrant Error]", err.message);
  }
}

// ===== แผงหลักห้อง #คุกอัซคาบัน =====
function buildJailPanelPayload() {
  const banner = buildJailBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("⛓️ คุกอัซคาบัน | Azkaban Prison")
    .setDescription(
      "สถานกักกันพ่อมดแม่มดผู้ก่อคดีปล้นธนาคารกริงกอตส์หรือขโมยของเพื่อน!\n\n" +
        "• 🔒 **นักโทษที่กำลังติดคุก** จะถูกห้าม **ทำงาน / คาสิโน / ขุดแร่ / ลานประลอง PvP**\n" +
        "• 💵 **ประกันตัว (Bail):** ตัวเองหรือเพื่อนสามารถกดจ่ายเงินประกันตัวออกได้ทันที\n" +
        "• 🔓 **แหกคุกอัซคาบัน:** วัดดวง **30%** หนีออกฟรีทันที! *(พลาดโดนผู้คุมวิญญาณจับ **เพิ่มโทษ +15 นาที** และค่าประกัน `+150 G` • คูลดาวน์ 2 นาที)*"
    )
    .setColor(0x34495e);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("jail:inmates")
      .setLabel("รายชื่อนักโทษ")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("jail:bail_menu")
      .setLabel("ประกันตัว (ตัวเอง/เพื่อน)")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("jail:escape")
      .setLabel("แหกคุกอัซคาบัน!")
      .setEmoji("🔓")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("jail:status")
      .setLabel("เช็กสถานะฉัน")
      .setEmoji("🔍")
      .setStyle(ButtonStyle.Primary)
  );

  return {
    embeds: [embed],
    components: [row],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== มุมมองรายชื่อนักโทษ =====
function buildInmatesView() {
  const prisoners = getAllActivePrisoners();
  if (prisoners.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setTitle("📋 รายชื่อนักโทษในคุกอัซคาบัน")
          .setDescription("✅ ตอนนี้คุกอัซคาบันว่างเปล่า! ยังไม่มีใครโดนจับเลยเพื่อน")
          .setColor(0x2ecc71),
      ],
      components: [],
    };
  }

  const lines = prisoners.slice(0, 15).map((p, idx) => {
    return `${idx + 1}. <@${p.userId}> — เหลือ **${formatDuration(p.remainingMs)}** • ประกัน **${fmt(p.bailCost)} G** *(${p.reason})*`;
  });

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(`📋 รายชื่อนักโทษในคุกอัซคาบัน (${prisoners.length} คน)`)
        .setDescription(lines.join("\n"))
        .setColor(0x34495e),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("jail:bail_menu")
          .setLabel("จ่ายเงินประกันตัว")
          .setEmoji("💵")
          .setStyle(ButtonStyle.Success)
      ),
    ],
  };
}

// ===== มุมมองจ่ายประกันตัว (ตัวเอง & เพื่อน) =====
function buildBailView(payerId, notice = "") {
  const eco = loadEconomy();
  const payerEco = getEconomyUser(eco, payerId);
  const prisoners = getAllActivePrisoners();
  const selfStatus = getJailStatus(payerId);

  const header = notice ? `${notice}\n\n` : "";

  if (prisoners.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setTitle("💵 เคาน์เตอร์ประกันตัว — อัซคาบัน")
          .setDescription(
            `${header}✅ ตอนนี้ไม่มีนักโทษค้างอยู่ในคุกเลยเพื่อน!\n💰 เงินในกระเป๋าของคุณ: **${fmt(payerEco.galleons)} G**`
          )
          .setColor(0x2ecc71),
      ],
      components: [],
    };
  }

  const lines = prisoners.slice(0, 10).map((p) => {
    const tag = p.userId === payerId ? " *(ตัวคุณเอง)*" : "";
    return `• <@${p.userId}>${tag} — ประกัน **${fmt(p.bailCost)} G** *(เหลือ ${formatDuration(p.remainingMs)})*`;
  });

  const embed = new EmbedBuilder()
    .setTitle("💵 เคาน์เตอร์ประกันตัว — อัซคาบัน")
    .setDescription(
      `${header}💰 เงินในกระเป๋าของคุณ: **${fmt(payerEco.galleons)} G**\n\n` +
        `เลือกนักโทษด้านล่างเพื่อจ่ายเงินประกันตัวออกคุกทันที:\n${lines.join("\n")}`
    )
    .setColor(0xf1c40f);

  const components = [];

  if (selfStatus.jailed) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`jail:bail_user:${payerId}`)
          .setLabel(`ประกันตัวฉันเอง (${fmt(selfStatus.bailCost)} G)`)
          .setEmoji("💵")
          .setStyle(ButtonStyle.Success)
          .setDisabled(payerEco.galleons < selfStatus.bailCost)
      )
    );
  }

  const options = prisoners.slice(0, 25).map((p) => ({
    label:
      p.userId === payerId
        ? `ประกันตัวเอง (${fmt(p.bailCost)} G)`
        : `ประกันตัวนักโทษ ID ${p.userId.slice(-4)} (${fmt(p.bailCost)} G)`,
    description: `เหลือโทษ ${formatDuration(p.remainingMs)} • ${p.reason.slice(0, 50)}`,
    value: p.userId,
    emoji: "⛓️",
  }));

  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("jail:bail_select")
          .setPlaceholder("เลือกนักโทษที่จะจ่ายเงินประกันตัวให้...")
          .addOptions(options)
      )
    );
  }

  return { embeds: [embed], components };
}

async function processBailPayment(interaction, payerId, targetId) {
  const st = getJailStatus(targetId);
  if (!st.jailed) {
    return {
      ok: false,
      message:
        targetId === payerId
          ? "✅ มึงไม่ได้ติดคุกอยู่แล้วเพื่อน!"
          : `✅ <@${targetId}> พ้นโทษออกคุกไปแล้วเพื่อน!`,
    };
  }

  const eco = loadEconomy();
  const payerEco = getEconomyUser(eco, payerId);
  if (payerEco.galleons < st.bailCost) {
    return {
      ok: false,
      message: `❌ เงินไม่พอประกันตัวเพื่อน! ต้องการ **${fmt(st.bailCost)} G** (ตอนนี้มี **${fmt(payerEco.galleons)} G**)`,
    };
  }

  payerEco.galleons -= st.bailCost;
  saveEconomy(eco);

  const stats = loadCrimeStats();
  const targetCrime = getCrimeUser(stats, targetId);
  targetCrime.jailUntil = 0;
  targetCrime.bailCost = 0;
  targetCrime.jailReason = "";
  saveCrimeStats(stats);

  const releaseText =
    payerId === targetId
      ? `🕊️ <@${targetId}> จ่ายค่าประกันตัวเอง **${fmt(st.bailCost)} G** พ้นโทษออกจากคุกอัซคาบันแล้ว!`
      : `🕊️ <@${payerId}> ใจป๋าควัก **${fmt(st.bailCost)} G** ประกันตัว <@${targetId}> ออกจากคุกอัซคาบันแล้ว!`;

  const jailChId = getJailChannelId();
  const targetChannel =
    jailChId && interaction.client
      ? await interaction.client.channels.fetch(jailChId).catch(() => null)
      : interaction.channel;
  await targetChannel?.send(releaseText).catch(() => {});
  if (onJailPublicEvent && targetChannel) {
    onJailPublicEvent(targetChannel.id);
  }

  return {
    ok: true,
    message: `✅ จ่ายค่าประกันตัว **${fmt(st.bailCost)} G** สำเร็จ! *(คงเหลือ **${fmt(payerEco.galleons)} G**)*`,
  };
}

// ===== คำสั่งพิมพ์ !jail / !คุก / !unjail / !ปล่อยคุก (แอดมิน) =====
async function handleJailCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (ADMIN_JAIL_COMMANDS.has(cmd)) {
    if (!isJailAdmin(message)) {
      return message.reply(
        "❌ เฉพาะแอดมินเท่านั้นที่ใช้คำสั่งปล่อยตัวนักโทษได้นะเพื่อน"
      );
    }

    const arg1 = args[1]?.toLowerCase();
    if (arg1 === "all" || arg1 === "ทั้งหมด") {
      const prisoners = getAllActivePrisoners();
      if (prisoners.length === 0) {
        return message.reply("✅ ตอนนี้ไม่มีนักโทษค้างอยู่ในคุกเลยเพื่อน");
      }
      const stats = loadCrimeStats();
      for (const p of prisoners) {
        const u = getCrimeUser(stats, p.userId);
        u.jailUntil = 0;
        u.bailCost = 0;
        u.jailReason = "";
      }
      saveCrimeStats(stats);

      const jailChId = getJailChannelId();
      if (jailChId && message.channelId !== jailChId) {
        const jCh = await message.client.channels.fetch(jailChId).catch(() => null);
        await jCh
          ?.send(
            `⚖️ แอดมิน <@${message.author.id}> ประกาศนิรโทษกรรมปล่อยนักโทษทั้งหมด **${prisoners.length} คน** ออกจากคุกอัซคาบันแล้ว!`
          )
          .catch(() => {});
        if (onJailPublicEvent && jCh) onJailPublicEvent(jCh.id);
      }
      return message.reply(
        `⚖️ ปล่อยตัวนักโทษทั้งหมด **${prisoners.length} คน** ออกจากคุกอัซคาบันเรียบร้อยแล้ว!`
      );
    }

    const target = message.mentions.users.first();
    if (!target) {
      return message.reply(
        "❓ วิธีใช้สำหรับแอดมิน:\n• `!unjail @เพื่อน` หรือ `!ปล่อยคุก @เพื่อน` — ปล่อยตัวนักโทษทันที\n• `!unjail all` — ปล่อยนักโทษทุกคนในคุก"
      );
    }

    const st = getJailStatus(target.id);
    if (!st.jailed) {
      return message.reply(`✅ <@${target.id}> ไม่ได้ติดคุกอยู่แล้วเพื่อน`);
    }

    const stats = loadCrimeStats();
    const u = getCrimeUser(stats, target.id);
    u.jailUntil = 0;
    u.bailCost = 0;
    u.jailReason = "";
    saveCrimeStats(stats);

    const jailChId = getJailChannelId();
    if (jailChId && message.channelId !== jailChId) {
      const jCh = await message.client.channels.fetch(jailChId).catch(() => null);
      await jCh
        ?.send(
          `⚖️ แอดมิน <@${message.author.id}> สั่งอภัยโทษปล่อยตัว <@${target.id}> ออกจากคุกอัซคาบันแล้ว!`
        )
        .catch(() => {});
      if (onJailPublicEvent && jCh) onJailPublicEvent(jCh.id);
    }
    return message.reply(
      `⚖️ ปลดล็อกปล่อยตัว <@${target.id}> ออกจากคุกอัซคาบันเรียบร้อยแล้ว!`
    );
  }

  return message.reply(buildJailPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูของระบบคุกอัซคาบัน =====
async function handleJailInteraction(interaction) {
  if (!interaction.customId?.startsWith("jail:")) return false;

  const userId = interaction.user.id;
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  // Dropdown เลือกประกันตัวนักโทษ
  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === "jail:bail_select") {
      const targetId = interaction.values[0];
      const res = await processBailPayment(interaction, userId, targetId);
      await interaction.update(buildBailView(userId, res.message));
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  if (action === "inmates") {
    const view = buildInmatesView();
    if (isFromEphemeral) await interaction.update(view);
    else await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
    return true;
  }

  if (action === "bail_menu") {
    const view = buildBailView(userId);
    if (isFromEphemeral) await interaction.update(view);
    else await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
    return true;
  }

  if (action === "bail_user") {
    const targetId = parts[2];
    const res = await processBailPayment(interaction, userId, targetId);
    if (isFromEphemeral) {
      await interaction.update(buildBailView(userId, res.message));
    } else {
      await interaction.reply({
        content: res.message,
        flags: MessageFlags.Ephemeral,
      });
      if (res.ok) {
        await interaction.message?.edit({ components: [] }).catch(() => {});
      }
    }
    return true;
  }

  if (action === "status") {
    const st = getJailStatus(userId);
    const stats = loadCrimeStats();
    const u = getCrimeUser(stats, userId);

    if (st.jailed) {
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle("⛓️ สถานะนักโทษของคุณ")
            .setDescription(
              `🔴 **กำลังติดคุกอัซคาบัน!**\n` +
                `📜 ข้อหา: **${st.reason}**\n` +
                `⏳ เหลือโทษอีก: **${formatDuration(st.remainingMs)}**\n` +
                `💵 ค่าประกันตัว: **${fmt(st.bailCost)} G**\n` +
                `📊 เคยติดคุกมาแล้ว: **${u.timesJailed}** ครั้ง • แหกคุกสำเร็จ: **${u.escapesWon}** ครั้ง`
            )
            .setColor(0xe74c3c),
        ],
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`jail:bail_user:${userId}`)
              .setLabel(`จ่ายประกันตัวเอง (${fmt(st.bailCost)} G)`)
              .setEmoji("💵")
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId("jail:escape")
              .setLabel("ลองแหกคุก!")
              .setEmoji("🔓")
              .setStyle(ButtonStyle.Danger)
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await interaction.reply({
        content: `✅ มึงเป็นอิสระอยู่เพื่อน ไม่ได้ติดคุก! *(ประวัติเคยเข้าซังเต **${u.timesJailed}** ครั้ง • แหกคุกสำเร็จ **${u.escapesWon}** ครั้ง)*`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return true;
  }

  // แหกคุกอัซคาบัน!
  if (action === "escape") {
    const st = getJailStatus(userId);
    if (!st.jailed) {
      await interaction.reply({
        content: "❓ มึงไม่ได้ติดคุก จะแหกคุกทำไมวะเพื่อน 555",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const stats = loadCrimeStats();
    const u = getCrimeUser(stats, userId);
    const now = Date.now();
    const cdLeft = ESCAPE_COOLDOWN_MS - (now - u.lastEscapeAttempt);
    if (cdLeft > 0) {
      await interaction.reply({
        content: `⏳ ผู้คุมวิญญาณเพิ่งเดินผ่านหน้ากรง! รอจังหวะอีก **${formatDuration(cdLeft)}** ค่อยแหกใหม่`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    u.lastEscapeAttempt = now;
    const escapeTargetPct = Math.round(ESCAPE_SUCCESS_CHANCE * 100);
    const escapeRollPct = Math.floor(Math.random() * 100) + 1;
    const escaped = escapeRollPct <= escapeTargetPct;

    if (escaped) {
      u.jailUntil = 0;
      u.bailCost = 0;
      u.jailReason = "";
      u.escapesWon += 1;
      saveCrimeStats(stats);

      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle("🔓 แหกคุกอัซคาบันสำเร็จ!!")
            .setDescription(
              `🎲 **ผลสุ่ม:** ทอยได้ **${escapeRollPct}%** *(ต้อง ≤ ${escapeTargetPct}% — ผ่าน!)*\n` +
                "คุณแปลงร่างเป็นแอนิเมจัสลอดลูกกรงหนีผู้คุมวิญญาณออกมาได้แบบเนียนกริบ! เป็นอิสระทันทีไม่ต้องจ่ายค่าประกันสักแดงเดียว!"
            )
            .setColor(0x2ecc71),
        ],
        flags: MessageFlags.Ephemeral,
      });

      const jailChId = getJailChannelId();
      const targetChannel =
        jailChId && interaction.client
          ? await interaction.client.channels.fetch(jailChId).catch(() => null)
          : interaction.channel;
      await targetChannel
        ?.send(
          `🚨🔓 **ข่าวด่วนอัซคาบัน!!** <@${userId}> แหกคุกหนีผู้คุมวิญญาณออกไปได้สำเร็จ *(สุ่มได้ ${escapeRollPct}%/${escapeTargetPct}%)*!!`
        )
        .catch(() => {});
      if (onJailPublicEvent && targetChannel) {
        onJailPublicEvent(targetChannel.id);
      }
    } else {
      u.jailUntil += ESCAPE_FAIL_EXTRA_MIN * 60 * 1000;
      u.bailCost = Math.max(100, u.bailCost) + ESCAPE_FAIL_EXTRA_BAIL;
      saveCrimeStats(stats);

      const newRem = u.jailUntil - Date.now();
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle("👻 แหกคุกพลาด! โดนผู้คุมวิญญาณจับได้คาหนังคาเขา!")
            .setDescription(
              `🎲 **ผลสุ่ม:** ทอยได้ **${escapeRollPct}%** *(ต้อง ≤ ${escapeTargetPct}% — ไม่ผ่าน!)*\n` +
                `ซวยจัด! โดนลากกลับเข้ากรงเดิมพร้อม **เพิ่มโทษ +${ESCAPE_FAIL_EXTRA_MIN} นาที** และ **เพิ่มค่าประกัน +${fmt(ESCAPE_FAIL_EXTRA_BAIL)} G**!\n\n` +
                `⏳ โทษคงเหลือตอนนี้: **${formatDuration(newRem)}**\n` +
                `💵 ค่าประกันตัวใหม่: **${fmt(u.bailCost)} G**`
            )
            .setColor(0xe74c3c),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
    return true;
  }

  return false;
}

module.exports = {
  getJailChannelId,
  isJailCommand,
  isAdminJailCommand,
  formatMinutesLabel,
  getJailStatus,
  getAllActivePrisoners,
  formatJailBlockMessage,
  sendToJail,
  sendGroupToJail,
  buildJailPanelPayload,
  handleJailCommand,
  handleJailInteraction,
  setOnJailPublicEvent,
};
