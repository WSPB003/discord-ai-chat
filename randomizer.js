const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
} = require("discord.js");

const ASSETS_DIR = path.join(__dirname, "assets");
const RANDOM_BANNER_FILE = path.join(ASSETS_DIR, "random-banner.png");
const RANDOM_BANNER_NAME = "random-banner.png";

const COUNT_CHOICES = [1, 2, 3, 5, 10];
const MEMBER_CACHE_TTL_MS = 30_000;
const SESSION_TTL_MS = 10 * 60 * 1000;
const REROLL_TTL_MS = 30 * 60 * 1000;
const RAFFLE_TIMEOUT_MS = 30 * 60 * 1000;

const memberFetchCache = new Map(); // guildId -> { fetchedAt: number }
const pickerSessions = new Map(); // `${userId}:${mode}` -> { ...state, updatedAt }
const rerollHistory = new Map(); // rerollId -> { guildId, channelId, mode, count, excludeUserId, roleIds, voiceChannelId, userIds, title, createdAt }
const activeRaffles = new Map(); // raffleId -> { id, channelId, messageId, hostId, winnersCount, participants: Map<userId, displayName>, timeout }

let seq = 1;
let onRandomPublicEvent = null;

function setOnRandomPublicEvent(cb) {
  onRandomPublicEvent = typeof cb === "function" ? cb : null;
}

function notifyPublicEvent(channelId) {
  if (onRandomPublicEvent && channelId) {
    try {
      onRandomPublicEvent(channelId);
    } catch (_) {}
  }
}

function hasActiveRaffleInChannel(channelId) {
  if (!channelId) return false;
  for (const r of activeRaffles.values()) {
    if (r.channelId === channelId) return true;
  }
  return false;
}

function cleanupRandomizerOnShutdown() {
  for (const r of activeRaffles.values()) {
    if (r.timeout) clearTimeout(r.timeout);
  }
  activeRaffles.clear();
  pickerSessions.clear();
  rerollHistory.clear();
}

function pruneMaps() {
  const now = Date.now();
  for (const [k, s] of pickerSessions.entries()) {
    if (now - s.updatedAt > SESSION_TTL_MS) pickerSessions.delete(k);
  }
  for (const [k, r] of rerollHistory.entries()) {
    if (now - r.createdAt > REROLL_TTL_MS) rerollHistory.delete(k);
  }
  if (rerollHistory.size > 200) {
    const oldest = [...rerollHistory.entries()]
      .sort((a, b) => a[1].createdAt - b[1].createdAt)
      .slice(0, rerollHistory.size - 150);
    for (const [k] of oldest) rerollHistory.delete(k);
  }
}

function isInteractionAdmin(interaction) {
  if (interaction.guild?.ownerId === interaction.user.id) return true;
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
  const extraAdmins = (process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return extraAdmins.includes(interaction.user.id);
}

function pickRandomUnique(items, count) {
  const arr = [...items];
  const n = Math.min(Math.max(1, count), arr.length);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr.slice(0, n);
}

async function fetchGuildHumanMembers(guild) {
  if (!guild) return { members: [], partial: true };
  const cached = memberFetchCache.get(guild.id);
  const now = Date.now();
  let partial = false;

  if (!cached || now - cached.fetchedAt > MEMBER_CACHE_TTL_MS) {
    try {
      await guild.members.fetch({ time: 8000 });
      memberFetchCache.set(guild.id, { fetchedAt: Date.now() });
    } catch (err) {
      console.warn("[Randomizer] guild.members.fetch fallback to cache:", err?.message || err);
      partial = true;
    }
  }

  const humans = [...guild.members.cache.values()].filter(
    (m) => m && m.user && !m.user.bot
  );
  return { members: humans, partial };
}

function getActiveVoiceChannels(guild) {
  if (!guild) return [];
  const channels = [];
  for (const ch of guild.channels.cache.values()) {
    if (
      ch.type !== ChannelType.GuildVoice &&
      ch.type !== ChannelType.GuildStageVoice
    ) {
      continue;
    }
    const humans = [...ch.members.values()].filter((m) => m.user && !m.user.bot);
    if (humans.length > 0) {
      channels.push({ channel: ch, humans });
    }
  }
  channels.sort((a, b) => b.humans.length - a.humans.length);
  return channels;
}

function buildRandomBannerAttachment() {
  if (!fs.existsSync(RANDOM_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(RANDOM_BANNER_FILE, {
      name: RANDOM_BANNER_NAME,
    }),
    url: `attachment://${RANDOM_BANNER_NAME}`,
  };
}

function buildRandomPanelPayload() {
  const banner = buildRandomBannerAttachment();
  const embed = new EmbedBuilder()
    .setTitle("🔥 ถ้วยอัคนีสุ่มรายชื่อ | Hogwarts Goblet Randomizer")
    .setDescription(
      "เลือกวิธีสุ่มรายชื่อสมาชิกในดิสคอร์ดได้ทันทีจากปุ่มด้านล่าง — ยุติธรรม 100% ตัดบอทออกให้อัตโนมัติ!\n\n" +
        "• **👥 สุ่มทั้งเซิร์ฟเวอร์** — สุ่มจากสมาชิกทุกคนในเซิร์ฟ เลือกจำนวนได้ `1–10 คน`\n" +
        "• **🏷️ สุ่มตามยศ / บ้าน** — เลือกยศ (เช่น กริฟฟินดอร์, สลิธีริน ฯลฯ) แล้วสุ่มเฉพาะคนในยศนั้น\n" +
        "• **🔊 สุ่มจากห้องเสียง** — สุ่มจากสมาชิกที่กำลังนั่งอยู่ในห้องเสียง (Voice Channel)\n" +
        "• **🔥 เปิดวงลงชื่อจับฉลาก** — ให้เพื่อนมากดปุ่มใส่ชื่อลงถ้วยอัคนี แล้วหัวห้องกดจับฉลาก\n" +
        "• **🎯 เลือกคนเองมาสุ่ม** — จิ้มเลือกเพื่อนที่ต้องการ 2–25 คน แล้วสุ่มหาผู้โชคดี\n\n" +
        "💬 *คำสั่งด่วนพิมพ์ได้ทุกห้อง:* `!สุ่ม [จำนวน]` • `!สุ่ม @A @B @C` • `!สุ่ม @ยศ` • `!สุ่ม vc`"
    )
    .setColor(0x38bdf8)
    .setFooter({
      text: "🔥 ถ้วยอัคนีฮอกวอตส์ • สุ่มด้วยระบบสุ่มเชิงรหัสลับ (Crypto RNG) • พิมพ์ !menu เพื่อเรียกแผงใหม่",
    });

  const files = [];
  if (banner) {
    embed.setImage(banner.url);
    files.push(banner.attachment);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("rand:server")
      .setLabel("สุ่มทั้งเซิร์ฟเวอร์")
      .setEmoji("👥")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("rand:role")
      .setLabel("สุ่มตามยศ / บ้าน")
      .setEmoji("🏷️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("rand:voice")
      .setLabel("สุ่มจากห้องเสียง")
      .setEmoji("🔊")
      .setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("rand:raffle:open")
      .setLabel("เปิดวงลงชื่อจับฉลาก")
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("rand:pick")
      .setLabel("เลือกคนเองมาสุ่ม")
      .setEmoji("🎯")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2], files };
}

function buildResultEmbed({
  title,
  sourceLabel,
  winners,
  poolSize,
  requestedById,
  partialNote = false,
}) {
  const medals = ["🥇", "🥈", "🥉"];
  const lines = winners.map((w, idx) => {
    const icon = winners.length === 1 ? "🔥" : medals[idx] || `\`#${idx + 1}\``;
    const tag = w.displayName ? ` (${w.displayName})` : "";
    return `${icon} <@${w.id}>${tag}`;
  });

  const footerBits = [
    `สุ่มจากผู้มีสิทธิ์ ${poolSize} คน (ไม่รวมบอท)`,
    "Crypto RNG",
  ];
  if (partialNote) footerBits.push("ดึงข้อมูลจากแคชบางส่วน");

  return new EmbedBuilder()
    .setTitle(`🔥 ${title}`)
    .setDescription(
      `📌 **แหล่งรายชื่อ:** ${sourceLabel}\n` +
        `👤 **กดสุ่มโดย:** <@${requestedById}>\n\n` +
        `🎉 **รายชื่อผู้ที่ถ้วยอัคนีเลือก (${winners.length} คน):**\n` +
        lines.join("\n")
    )
    .setColor(0xf59e0b)
    .setTimestamp()
    .setFooter({ text: footerBits.join(" • ") });
}

function registerReroll(config) {
  pruneMaps();
  const id = `${Date.now().toString(36)}_${seq++}`;
  rerollHistory.set(id, { ...config, createdAt: Date.now() });
  return id;
}

function buildRerollRow(rerollId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`rand:reroll:${rerollId}`)
      .setLabel("สุ่มอีกรอบ (ตั้งค่าเดิม)")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );
}

function buildCountSelect(customId, selectedCount) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(`จำนวนคนที่จะสุ่ม (ปัจจุบัน: ${selectedCount} คน)`)
      .addOptions(
        COUNT_CHOICES.map((n) => ({
          label: `สุ่ม ${n} คน`,
          value: String(n),
          emoji: n === 1 ? "🎯" : "🎲",
          default: n === selectedCount,
        }))
      )
  );
}

// ===== Ephemeral Config Views =====

function buildServerConfigView(count = 1, excludeSelf = false) {
  const embed = new EmbedBuilder()
    .setTitle("👥 สุ่มรายชื่อจากทั้งเซิร์ฟเวอร์")
    .setDescription(
      "เลือกจำนวนคนที่ต้องการสุ่ม (ตัดบอทออกให้อัตโนมัติ)\n\n" +
        `• 🎲 จำนวนที่สุ่ม: **${count} คน**\n` +
        `• 🙋 รวมตัวเองในการสุ่ม: **${excludeSelf ? "ไม่รวมตัวเอง" : "รวมตัวเองด้วย"}**`
    )
    .setColor(0x38bdf8);

  const countRow = buildCountSelect(`rand:cfg:server:${excludeSelf ? 1 : 0}`, count);
  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`rand:exec:server:${count}:${excludeSelf ? 1 : 0}`)
      .setLabel(`กดสุ่มเลย (${count} คน)!`)
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`rand:toggle:server:${count}:${excludeSelf ? 0 : 1}`)
      .setLabel(excludeSelf ? "เปลี่ยนเป็น: รวมตัวเองด้วย" : "เปลี่ยนเป็น: ไม่รวมตัวเอง")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [countRow, btnRow] };
}

function buildRoleConfigView(session, eligibleCount = null) {
  const roleMentions =
    session.roleIds.length > 0
      ? session.roleIds.map((id) => `<@&${id}>`).join(", ")
      : "*ยังไม่ได้เลือกยศ*";

  const countInfo =
    eligibleCount === null
      ? ""
      : `\n• 👥 สมาชิกที่มียศนี้ (ไม่รวมบอท): **${eligibleCount} คน**`;

  const embed = new EmbedBuilder()
    .setTitle("🏷️ สุ่มรายชื่อตามยศ / บ้าน")
    .setDescription(
      "เลือกยศที่ต้องการสุ่ม (เลือกได้สูงสุด 3 ยศ หากเลือกหลายยศจะรวมคนจากทุกยศที่เลือก)\n\n" +
        `• 🏷️ ยศที่เลือก: ${roleMentions}\n` +
        `• 🎲 จำนวนที่สุ่ม: **${session.count} คน**${countInfo}`
    )
    .setColor(0x8b5cf6);

  const roleMenu = new RoleSelectMenuBuilder()
    .setCustomId("rand:select:role")
    .setPlaceholder("เลือกยศ / บ้านที่ต้องการสุ่ม (1–3 ยศ)")
    .setMinValues(1)
    .setMaxValues(3);
  if (session.roleIds.length > 0) {
    roleMenu.setDefaultRoles(session.roleIds);
  }

  const rowRole = new ActionRowBuilder().addComponents(roleMenu);
  const rowCount = buildCountSelect("rand:setcount:role", session.count);
  const rowBtn = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("rand:exec:role")
      .setLabel(
        session.roleIds.length > 0
          ? `กดสุ่มจากยศที่เลือก (${session.count} คน)!`
          : "กรุณาเลือกยศก่อน"
      )
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Success)
      .setDisabled(session.roleIds.length === 0 || eligibleCount === 0)
  );

  return { embeds: [embed], components: [rowRole, rowCount, rowBtn] };
}

function buildVoiceConfigView(activeVcs, session) {
  const selected = activeVcs.find((v) => v.channel.id === session.voiceChannelId) || activeVcs[0];
  if (selected) {
    session.voiceChannelId = selected.channel.id;
  }

  const embed = new EmbedBuilder()
    .setTitle("🔊 สุ่มรายชื่อจากห้องเสียง (Voice Channel)")
    .setDescription(
      selected
        ? `เลือกห้องเสียงที่มีคนกำลังนั่งอยู่ (ตัดบอทออกให้อัตโนมัติ)\n\n` +
            `• 🔊 ห้องที่เลือก: **<#${selected.channel.id}>** (${selected.humans.length} คน)\n` +
            `• 🎲 จำนวนที่สุ่ม: **${session.count} คน**`
        : "ตอนนี้ยังไม่มีสมาชิกนั่งอยู่ในห้องเสียงไหนเลยครับ 🔇"
    )
    .setColor(0x22c55e);

  if (!selected) {
    return { embeds: [embed], components: [] };
  }

  const vcMenu = new StringSelectMenuBuilder()
    .setCustomId("rand:select:voice")
    .setPlaceholder("เลือกห้องเสียงที่ต้องการสุ่ม")
    .addOptions(
      activeVcs.slice(0, 25).map((v) => ({
        label: `${v.channel.name.slice(0, 75)} (${v.humans.length} คน)`,
        value: v.channel.id,
        emoji: "🔊",
        default: v.channel.id === selected.channel.id,
      }))
    );

  const rowVc = new ActionRowBuilder().addComponents(vcMenu);
  const rowCount = buildCountSelect("rand:setcount:voice", session.count);
  const rowBtn = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("rand:exec:voice")
      .setLabel(`สุ่มจากห้องเสียงนี้ (${session.count} คน)!`)
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [rowVc, rowCount, rowBtn] };
}

function buildManualPickConfigView(session) {
  const pickedText =
    session.userIds.length > 0
      ? session.userIds.map((id) => `<@${id}>`).join(", ")
      : "*ยังไม่ได้เลือกคน*";

  const embed = new EmbedBuilder()
    .setTitle("🎯 เลือกคนเองมาสุ่ม")
    .setDescription(
      "จิ้มเลือกสมาชิกที่ต้องการนำมาสุ่ม (2–25 คน ตัดบอทออกอัตโนมัติ)\n\n" +
        `• 👥 รายชื่อที่เลือก (${session.userIds.length} คน): ${pickedText.slice(0, 900)}\n` +
        `• 🎲 จำนวนที่จะสุ่มออก: **${session.count} คน**`
    )
    .setColor(0xeab308);

  const userMenu = new UserSelectMenuBuilder()
    .setCustomId("rand:select:users")
    .setPlaceholder("จิ้มเลือกสมาชิกที่ต้องการสุ่ม (2–25 คน)")
    .setMinValues(2)
    .setMaxValues(25);
  if (session.userIds.length > 0) {
    userMenu.setDefaultUsers(session.userIds);
  }

  const rowUsers = new ActionRowBuilder().addComponents(userMenu);
  const rowCount = buildCountSelect("rand:setcount:pick", session.count);
  const rowBtn = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("rand:exec:pick")
      .setLabel(
        session.userIds.length >= 2
          ? `กดสุ่มจาก ${session.userIds.length} คนนี้!`
          : "กรุณาเลือกอย่างน้อย 2 คน"
      )
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Success)
      .setDisabled(session.userIds.length < 2)
  );

  return { embeds: [embed], components: [rowUsers, rowCount, rowBtn] };
}

// ===== Raffle Lobby View =====

function buildRaffleLobbyPayload(raffle, closedReason = null) {
  const entries = [...raffle.participants.entries()];
  const preview =
    entries.length === 0
      ? "*ยังไม่มีใครใส่ชื่อลงถ้วย — กดปุ่ม `🔥 ใส่ชื่อลงถ้วย` ด้านล่างได้เลย!*"
      : entries
          .slice(0, 35)
          .map(([id], i) => `${i + 1}. <@${id}>`)
          .join("\n") +
        (entries.length > 35
          ? `\n*...และอีก ${entries.length - 35} คน*`
          : "");

  const embed = new EmbedBuilder()
    .setTitle(
      closedReason
        ? `🔥 ถ้วยอัคนีจับฉลาก — ${closedReason}`
        : "🔥 เปิดวงถ้วยอัคนีลงชื่อจับฉลาก!"
    )
    .setDescription(
      `👑 **หัวห้อง:** <@${raffle.hostId}>\n` +
        `🎁 **จำนวนผู้โชคดีที่จะจับ:** **${raffle.winnersCount} คน**\n` +
        `👥 **ผู้ลงชื่อแล้ว (${entries.length} คน):**\n${preview}`
    )
    .setColor(closedReason ? 0x64748b : 0xf97316)
    .setFooter({
      text: closedReason
        ? "วงจับฉลากนี้ปิดแล้ว"
        : "กดใส่ชื่อได้ทุกคน • หัวห้องหรือแอดมินกดจับฉลากได้ทันที • วงหมดอายุใน 30 นาที",
    });

  if (closedReason) {
    return { embeds: [embed], components: [] };
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`rand:raffle:join:${raffle.id}`)
      .setLabel(`ใส่ชื่อลงถ้วย (${entries.length})`)
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`rand:raffle:leave:${raffle.id}`)
      .setLabel("ถอนชื่อ")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`rand:raffle:draw:${raffle.id}`)
      .setLabel(`จับฉลากเลย! (${raffle.winnersCount} คน)`)
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(entries.length === 0),
    new ButtonBuilder()
      .setCustomId(`rand:raffle:cancel:${raffle.id}`)
      .setLabel("ยกเลิกวง")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = buildCountSelect(`rand:raffle:count:${raffle.id}`, raffle.winnersCount);
  return { embeds: [embed], components: [row1, row2] };
}

// ===== Core Roll Execution =====

async function executeRoll({ guild, channel, requestedById, config }) {
  const count = Math.max(1, Math.min(20, Number(config.count) || 1));
  let candidates = [];
  let sourceLabel = "";
  let partialNote = false;

  if (config.mode === "server") {
    const res = await fetchGuildHumanMembers(guild);
    partialNote = res.partial;
    candidates = res.members
      .filter((m) => !config.excludeUserId || m.id !== config.excludeUserId)
      .map((m) => ({ id: m.id, displayName: m.displayName }));
    sourceLabel = config.excludeUserId
      ? "สมาชิกทั้งเซิร์ฟเวอร์ (ไม่รวมผู้กดสุ่ม)"
      : "สมาชิกทั้งเซิร์ฟเวอร์";
  } else if (config.mode === "role") {
    const roleIds = config.roleIds || [];
    const res = await fetchGuildHumanMembers(guild);
    partialNote = res.partial;
    candidates = res.members
      .filter((m) => roleIds.some((rid) => m.roles.cache.has(rid)))
      .map((m) => ({ id: m.id, displayName: m.displayName }));
    sourceLabel = `ยศ ${roleIds.map((id) => `<@&${id}>`).join(", ")}`;
  } else if (config.mode === "voice") {
    const vc = guild.channels.cache.get(config.voiceChannelId);
    if (!vc || !vc.members) {
      return { error: "❌ ไม่พบห้องเสียงดังกล่าวแล้ว" };
    }
    candidates = [...vc.members.values()]
      .filter((m) => m.user && !m.user.bot)
      .map((m) => ({ id: m.id, displayName: m.displayName }));
    sourceLabel = `ห้องเสียง <#${vc.id}>`;
  } else if (config.mode === "pick") {
    const seen = new Set();
    for (const uid of config.userIds || []) {
      if (seen.has(uid)) continue;
      seen.add(uid);
      const member = guild.members.cache.get(uid);
      if (member?.user?.bot) continue;
      candidates.push({
        id: uid,
        displayName: member?.displayName || "",
      });
    }
    sourceLabel = `รายชื่อที่เลือกเอง (${candidates.length} คน)`;
  }

  if (candidates.length === 0) {
    return { error: "❌ ไม่พบสมาชิกที่ตรงเงื่อนไขสำหรับสุ่มเลยครับ" };
  }

  const winners = pickRandomUnique(candidates, count);
  const rerollId = registerReroll(config);
  const embed = buildResultEmbed({
    title: "ถ้วยอัคนีคัดเลือกแล้ว!",
    sourceLabel,
    winners,
    poolSize: candidates.length,
    requestedById,
    partialNote,
  });

  await channel.send({
    embeds: [embed],
    components: [buildRerollRow(rerollId)],
    allowedMentions: { users: winners.map((w) => w.id) },
  });
  notifyPublicEvent(channel.id);

  return { ok: true, winners, poolSize: candidates.length };
}

// ===== Chat Commands =====

function isRandomCommand(content) {
  const first = (content || "").trim().toLowerCase().split(/\s+/)[0];
  return (
    first === "!สุ่ม" ||
    first === "!random" ||
    first === "!rand" ||
    first === "!pick" ||
    first === "!goblet" ||
    first === "!จับฉลาก"
  );
}

async function handleRandomCommand(message) {
  if (!message.guild) return;
  const parts = message.content.trim().split(/\s+/).slice(1);
  const lowerArgs = parts.map((p) => p.toLowerCase());

  // หาจำนวนคนที่ต้องการสุ่ม (เลขเดี่ยวๆ เช่น !สุ่ม 3 หรือ !สุ่ม 2 @ยศ)
  let count = 1;
  for (const arg of parts) {
    if (/^\d+$/.test(arg)) {
      count = Math.max(1, Math.min(20, parseInt(arg, 10)));
      break;
    }
  }

  // 1) ถ้าแท็กคนตั้งแต่ 2 คนขึ้นไป -> สุ่มจากคนที่แท็ก
  const mentionedUsers = [...message.mentions.users.values()].filter((u) => !u.bot);
  if (mentionedUsers.length >= 2) {
    const res = await executeRoll({
      guild: message.guild,
      channel: message.channel,
      requestedById: message.author.id,
      config: {
        mode: "pick",
        count,
        userIds: mentionedUsers.map((u) => u.id),
      },
    });
    if (res.error) await message.reply(res.error);
    return;
  }

  // 2) ถ้าแท็กยศ -> สุ่มจากยศที่แท็ก
  const mentionedRoles = [...message.mentions.roles.values()];
  if (mentionedRoles.length >= 1) {
    const res = await executeRoll({
      guild: message.guild,
      channel: message.channel,
      requestedById: message.author.id,
      config: {
        mode: "role",
        count,
        roleIds: mentionedRoles.map((r) => r.id),
      },
    });
    if (res.error) await message.reply(res.error);
    return;
  }

  // 3) ถ้าพิมพ์ voice / vc / ห้องเสียง -> สุ่มจากห้องเสียงที่ผู้พิมพ์กำลังนั่งอยู่
  if (
    lowerArgs.includes("voice") ||
    lowerArgs.includes("vc") ||
    lowerArgs.includes("ห้องเสียง")
  ) {
    const vc = message.member?.voice?.channel;
    if (!vc) {
      await message.reply("🔇 คุณยังไม่ได้เข้าห้องเสียงไหนเลยเพื่อน เข้าห้องเสียงก่อนแล้วค่อยพิมพ์ `!สุ่ม vc` นะ");
      return;
    }
    const res = await executeRoll({
      guild: message.guild,
      channel: message.channel,
      requestedById: message.author.id,
      config: {
        mode: "voice",
        count,
        voiceChannelId: vc.id,
      },
    });
    if (res.error) await message.reply(res.error);
    return;
  }

  // 4) ถ้าพิมพ์ตัวเลขอย่างเดียว เช่น !สุ่ม 3 หรือ !สุ่ม all -> สุ่มจากทั้งเซิร์ฟเวอร์เลย
  if (
    parts.length > 0 &&
    (lowerArgs.includes("all") ||
      lowerArgs.includes("server") ||
      lowerArgs.includes("ทุกคน") ||
      parts.some((p) => /^\d+$/.test(p)))
  ) {
    const res = await executeRoll({
      guild: message.guild,
      channel: message.channel,
      requestedById: message.author.id,
      config: {
        mode: "server",
        count,
        excludeUserId: null,
      },
    });
    if (res.error) await message.reply(res.error);
    return;
  }

  // 5) ถ้าพิมพ์ !สุ่ม เฉยๆ -> แสดงแผงปุ่มกดสุ่ม
  await message.reply(buildRandomPanelPayload());
}

// ===== Interaction Handler =====

async function handleRandomInteraction(interaction) {
  const cid = interaction.customId || "";
  if (!cid.startsWith("rand:")) return false;

  if (!interaction.guild) {
    await interaction.reply({
      content: "❌ ระบบสุ่มรายชื่อใช้งานได้เฉพาะในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  pruneMaps();
  const parts = cid.split(":");
  const action = parts[1];

  // 1) เปิดหน้าตั้งค่าสุ่มทั้งเซิร์ฟเวอร์
  if (interaction.isButton() && action === "server") {
    await interaction.reply({
      ...buildServerConfigView(1, false),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.isStringSelectMenu() && action === "cfg" && parts[2] === "server") {
    const excludeSelf = parts[3] === "1";
    const count = parseInt(interaction.values[0], 10) || 1;
    await interaction.update(buildServerConfigView(count, excludeSelf));
    return true;
  }

  if (interaction.isButton() && action === "toggle" && parts[2] === "server") {
    const count = parseInt(parts[3], 10) || 1;
    const excludeSelf = parts[4] === "1";
    await interaction.update(buildServerConfigView(count, excludeSelf));
    return true;
  }

  if (interaction.isButton() && action === "exec" && parts[2] === "server") {
    const count = parseInt(parts[3], 10) || 1;
    const excludeSelf = parts[4] === "1";
    await interaction.deferUpdate();
    const res = await executeRoll({
      guild: interaction.guild,
      channel: interaction.channel,
      requestedById: interaction.user.id,
      config: {
        mode: "server",
        count,
        excludeUserId: excludeSelf ? interaction.user.id : null,
      },
    });
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(res.error ? "⚠️ สุ่มไม่สำเร็จ" : "✅ ประกาศผลสุ่มในห้องเรียบร้อย!")
          .setDescription(
            res.error ||
              `สุ่มได้ **${res.winners.length} คน** จากสมาชิกทั้งหมด **${res.poolSize} คน** เรียบร้อยแล้ว!`
          )
          .setColor(res.error ? 0xef4444 : 0x22c55e),
      ],
      components: [],
    });
    return true;
  }

  // 2) สุ่มตามยศ / บ้าน
  if (interaction.isButton() && action === "role") {
    const key = `${interaction.user.id}:role`;
    const session = { roleIds: [], count: 1, updatedAt: Date.now() };
    pickerSessions.set(key, session);
    await interaction.reply({
      ...buildRoleConfigView(session, null),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.isRoleSelectMenu() && action === "select" && parts[2] === "role") {
    await interaction.deferUpdate();
    const key = `${interaction.user.id}:role`;
    const session = pickerSessions.get(key) || { roleIds: [], count: 1 };
    session.roleIds = [...interaction.values];
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);

    const { members } = await fetchGuildHumanMembers(interaction.guild);
    const eligible = members.filter((m) =>
      session.roleIds.some((rid) => m.roles.cache.has(rid))
    ).length;

    await interaction.editReply(buildRoleConfigView(session, eligible));
    return true;
  }

  if (interaction.isStringSelectMenu() && action === "setcount" && parts[2] === "role") {
    await interaction.deferUpdate();
    const key = `${interaction.user.id}:role`;
    const session = pickerSessions.get(key) || { roleIds: [], count: 1 };
    session.count = parseInt(interaction.values[0], 10) || 1;
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);

    let eligible = null;
    if (session.roleIds.length > 0) {
      const { members } = await fetchGuildHumanMembers(interaction.guild);
      eligible = members.filter((m) =>
        session.roleIds.some((rid) => m.roles.cache.has(rid))
      ).length;
    }

    await interaction.editReply(buildRoleConfigView(session, eligible));
    return true;
  }

  if (interaction.isButton() && action === "exec" && parts[2] === "role") {
    const key = `${interaction.user.id}:role`;
    const session = pickerSessions.get(key);
    if (!session || session.roleIds.length === 0) {
      await interaction.reply({
        content: "⌛ เซสชันหมดอายุแล้ว กดปุ่ม `🏷️ สุ่มตามยศ / บ้าน` ใหม่อีกรอบนะ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    await interaction.deferUpdate();
    const res = await executeRoll({
      guild: interaction.guild,
      channel: interaction.channel,
      requestedById: interaction.user.id,
      config: {
        mode: "role",
        count: session.count,
        roleIds: [...session.roleIds],
      },
    });
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(res.error ? "⚠️ สุ่มไม่สำเร็จ" : "✅ ประกาศผลสุ่มตามยศเรียบร้อย!")
          .setDescription(
            res.error ||
              `สุ่มได้ **${res.winners.length} คน** จากผู้มียศที่เลือก **${res.poolSize} คน**!`
          )
          .setColor(res.error ? 0xef4444 : 0x22c55e),
      ],
      components: [],
    });
    return true;
  }

  // 3) สุ่มจากห้องเสียง (Voice Channel)
  if (interaction.isButton() && action === "voice") {
    const activeVcs = getActiveVoiceChannels(interaction.guild);
    const userVcId = interaction.member?.voice?.channelId || null;
    const defaultVcId =
      activeVcs.find((v) => v.channel.id === userVcId)?.channel.id ||
      activeVcs[0]?.channel.id ||
      null;
    const key = `${interaction.user.id}:voice`;
    const session = {
      voiceChannelId: defaultVcId,
      count: 1,
      updatedAt: Date.now(),
    };
    pickerSessions.set(key, session);
    await interaction.reply({
      ...buildVoiceConfigView(activeVcs, session),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.isStringSelectMenu() && action === "select" && parts[2] === "voice") {
    const key = `${interaction.user.id}:voice`;
    const session = pickerSessions.get(key) || { voiceChannelId: null, count: 1 };
    session.voiceChannelId = interaction.values[0];
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);
    const activeVcs = getActiveVoiceChannels(interaction.guild);
    await interaction.update(buildVoiceConfigView(activeVcs, session));
    return true;
  }

  if (interaction.isStringSelectMenu() && action === "setcount" && parts[2] === "voice") {
    const key = `${interaction.user.id}:voice`;
    const session = pickerSessions.get(key) || { voiceChannelId: null, count: 1 };
    session.count = parseInt(interaction.values[0], 10) || 1;
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);
    const activeVcs = getActiveVoiceChannels(interaction.guild);
    await interaction.update(buildVoiceConfigView(activeVcs, session));
    return true;
  }

  if (interaction.isButton() && action === "exec" && parts[2] === "voice") {
    const key = `${interaction.user.id}:voice`;
    const session = pickerSessions.get(key);
    if (!session || !session.voiceChannelId) {
      await interaction.reply({
        content: "⌛ เซสชันหมดอายุแล้ว กดปุ่ม `🔊 สุ่มจากห้องเสียง` ใหม่อีกรอบนะ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    await interaction.deferUpdate();
    const res = await executeRoll({
      guild: interaction.guild,
      channel: interaction.channel,
      requestedById: interaction.user.id,
      config: {
        mode: "voice",
        count: session.count,
        voiceChannelId: session.voiceChannelId,
      },
    });
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(res.error ? "⚠️ สุ่มไม่สำเร็จ" : "✅ ประกาศผลสุ่มห้องเสียงเรียบร้อย!")
          .setDescription(
            res.error ||
              `สุ่มได้ **${res.winners.length} คน** จากในห้องเสียง **${res.poolSize} คน**!`
          )
          .setColor(res.error ? 0xef4444 : 0x22c55e),
      ],
      components: [],
    });
    return true;
  }

  // 4) เลือกคนเองมาสุ่ม
  if (interaction.isButton() && action === "pick") {
    const key = `${interaction.user.id}:pick`;
    const session = { userIds: [], count: 1, updatedAt: Date.now() };
    pickerSessions.set(key, session);
    await interaction.reply({
      ...buildManualPickConfigView(session),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.isUserSelectMenu() && action === "select" && parts[2] === "users") {
    const key = `${interaction.user.id}:pick`;
    const session = pickerSessions.get(key) || { userIds: [], count: 1 };
    session.userIds = [...interaction.users.values()]
      .filter((u) => !u.bot)
      .map((u) => u.id);
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);
    await interaction.update(buildManualPickConfigView(session));
    return true;
  }

  if (interaction.isStringSelectMenu() && action === "setcount" && parts[2] === "pick") {
    const key = `${interaction.user.id}:pick`;
    const session = pickerSessions.get(key) || { userIds: [], count: 1 };
    session.count = parseInt(interaction.values[0], 10) || 1;
    session.updatedAt = Date.now();
    pickerSessions.set(key, session);
    await interaction.update(buildManualPickConfigView(session));
    return true;
  }

  if (interaction.isButton() && action === "exec" && parts[2] === "pick") {
    const key = `${interaction.user.id}:pick`;
    const session = pickerSessions.get(key);
    if (!session || session.userIds.length < 2) {
      await interaction.reply({
        content: "⌛ กรุณากด `🎯 เลือกคนเองมาสุ่ม` แล้วเลือกสมาชิกอย่างน้อย 2 คนนะ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    await interaction.deferUpdate();
    const res = await executeRoll({
      guild: interaction.guild,
      channel: interaction.channel,
      requestedById: interaction.user.id,
      config: {
        mode: "pick",
        count: session.count,
        userIds: [...session.userIds],
      },
    });
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(res.error ? "⚠️ สุ่มไม่สำเร็จ" : "✅ ประกาศผลสุ่มเรียบร้อย!")
          .setDescription(
            res.error ||
              `สุ่มได้ **${res.winners.length} คน** จากรายชื่อที่เลือก **${res.poolSize} คน**!`
          )
          .setColor(res.error ? 0xef4444 : 0x22c55e),
      ],
      components: [],
    });
    return true;
  }

  // 5) ปุ่มสุ่มอีกรอบ (Re-roll ตั้งค่าเดิม)
  if (interaction.isButton() && action === "reroll") {
    const rerollId = parts[2];
    const saved = rerollHistory.get(rerollId);
    if (!saved) {
      await interaction.reply({
        content: "⌛ ปุ่มสุ่มอีกรอบนี้หมดอายุแล้ว (เกิน 30 นาที) กดเลือกสุ่มใหม่จากแผงด้านล่างได้เลยครับ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await executeRoll({
      guild: interaction.guild,
      channel: interaction.channel,
      requestedById: interaction.user.id,
      config: saved,
    });
    await interaction.editReply(
      res.error || `🔄 สุ่มอีกรอบเรียบร้อย! ประกาศผลในห้องแล้วครับ`
    );
    return true;
  }

  // 6) วงลงชื่อจับฉลากถ้วยอัคนี (Raffle Lobby)
  if (action === "raffle") {
    const sub = parts[2];

    if (interaction.isButton() && sub === "open") {
      if (hasActiveRaffleInChannel(interaction.channelId)) {
        await interaction.reply({
          content: "🔥 ห้องนี้มีวงลงชื่อจับฉลากเปิดอยู่แล้วครับ กดใส่ชื่อในวงด้านบนได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      const raffleId = `${Date.now().toString(36)}_${seq++}`;
      const raffle = {
        id: raffleId,
        channelId: interaction.channelId,
        messageId: null,
        hostId: interaction.user.id,
        winnersCount: 1,
        participants: new Map(),
        timeout: null,
      };

      const sent = await interaction.channel.send(buildRaffleLobbyPayload(raffle));
      raffle.messageId = sent.id;

      raffle.timeout = setTimeout(async () => {
        if (!activeRaffles.delete(raffleId)) return;
        await sent
          .edit(buildRaffleLobbyPayload(raffle, "หมดเวลา (30 นาที)"))
          .catch(() => {});
        notifyPublicEvent(raffle.channelId);
      }, RAFFLE_TIMEOUT_MS);
      raffle.timeout.unref?.();

      activeRaffles.set(raffleId, raffle);

      await interaction.reply({
        content: "🔥 เปิดวงลงชื่อถ้วยอัคนีในห้องเรียบร้อย! รอเพื่อนมากดลงชื่อแล้วกด `🎲 จับฉลากเลย!` ได้เลยครับ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const raffleId = parts[3];
    const raffle = activeRaffles.get(raffleId);
    if (!raffle) {
      await interaction.reply({
        content: "⌛ วงจับฉลากนี้ปิดหรือหมดเวลาไปแล้วครับ",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (interaction.isButton() && sub === "join") {
      if (raffle.participants.has(interaction.user.id)) {
        await interaction.reply({
          content: "✅ คุณใส่ชื่อลงถ้วยอัคนีไปแล้วครับ รอลุ้นได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      raffle.participants.set(
        interaction.user.id,
        interaction.member?.displayName || interaction.user.username
      );
      await interaction.update(buildRaffleLobbyPayload(raffle));
      return true;
    }

    if (interaction.isButton() && sub === "leave") {
      if (!raffle.participants.has(interaction.user.id)) {
        await interaction.reply({
          content: "ℹ️ คุณยังไม่ได้ใส่ชื่อในวงนี้ครับ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      raffle.participants.delete(interaction.user.id);
      await interaction.update(buildRaffleLobbyPayload(raffle));
      return true;
    }

    if (interaction.isStringSelectMenu() && sub === "count") {
      if (interaction.user.id !== raffle.hostId && !isInteractionAdmin(interaction)) {
        await interaction.reply({
          content: "❌ เฉพาะหัวห้องหรือแอดมินเท่านั้นที่ปรับจำนวนผู้โชคดีได้ครับ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      raffle.winnersCount = parseInt(interaction.values[0], 10) || 1;
      await interaction.update(buildRaffleLobbyPayload(raffle));
      return true;
    }

    if (interaction.isButton() && sub === "cancel") {
      if (interaction.user.id !== raffle.hostId && !isInteractionAdmin(interaction)) {
        await interaction.reply({
          content: "❌ เฉพาะหัวห้องหรือแอดมินเท่านั้นที่ยกเลิกวงได้ครับ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearTimeout(raffle.timeout);
      activeRaffles.delete(raffleId);
      await interaction.update(buildRaffleLobbyPayload(raffle, "ยกเลิกโดยหัวห้อง"));
      notifyPublicEvent(raffle.channelId);
      return true;
    }

    if (interaction.isButton() && sub === "draw") {
      if (interaction.user.id !== raffle.hostId && !isInteractionAdmin(interaction)) {
        await interaction.reply({
          content: "❌ เฉพาะหัวห้องหรือแอดมินเท่านั้นที่กดจับฉลากได้ครับ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const candidates = [...raffle.participants.entries()].map(
        ([id, displayName]) => ({ id, displayName })
      );
      if (candidates.length === 0) {
        await interaction.reply({
          content: "⚠️ ยังไม่มีใครลงชื่อเลยครับ รอคนกด `🔥 ใส่ชื่อลงถ้วย` ก่อนนะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      clearTimeout(raffle.timeout);
      activeRaffles.delete(raffleId);

      const winners = pickRandomUnique(candidates, raffle.winnersCount);
      const rerollId = registerReroll({
        mode: "pick",
        count: raffle.winnersCount,
        userIds: candidates.map((c) => c.id),
      });

      await interaction.update(
        buildRaffleLobbyPayload(raffle, `จับฉลากเสร็จสิ้น (${winners.length} คน)`)
      );

      const resultEmbed = buildResultEmbed({
        title: "ถ้วยอัคนีพ่นชื่อผู้โชคดีออกมาแล้ว!",
        sourceLabel: `วงลงชื่อจับฉลากของ <@${raffle.hostId}>`,
        winners,
        poolSize: candidates.length,
        requestedById: interaction.user.id,
      });

      await interaction.channel.send({
        embeds: [resultEmbed],
        components: [buildRerollRow(rerollId)],
        allowedMentions: { users: winners.map((w) => w.id) },
      });
      notifyPublicEvent(raffle.channelId);
      return true;
    }
  }

  return false;
}

module.exports = {
  isRandomCommand,
  buildRandomPanelPayload,
  handleRandomCommand,
  handleRandomInteraction,
  setOnRandomPublicEvent,
  hasActiveRaffleInChannel,
  cleanupRandomizerOnShutdown,
};
