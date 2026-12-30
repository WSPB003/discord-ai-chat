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
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");
const {
  MAX_ENERGY,
  PEPPERUP_RESTORE,
  getEnergyState,
  restoreEnergy,
  formatWait,
} = require("./stamina");
const {
  resolveChannelForGuild,
  formatChannelRefForGuild,
} = require("./channels");

const VIP_REST_COST = 80; // พักฟื้น VIP ฟื้นสเตมิน่าเต็ม 100 ทันที
const FREE_NAP_COOLDOWN_MS = 30 * 60 * 1000; // งีบพักฟรีทุก 30 นาที
const FREE_NAP_RESTORE = 40; // งีบพักฟรีฟื้น +40 ⚡
const HP_BUFF_COST = 100; // ยาบำรุงก่อนลงดันเจี้ยน +30 Max HP
const HP_BUFF_AMOUNT = 30;
const VISIT_REDUCE_MS = 2 * 60 * 1000; // เพื่อนเยี่ยมไข้ลดเวลาพักฟื้นฟรี -2 นาที

// ===== ระดับอาการบาดเจ็บ 3 ระดับ (เบา / กลาง / หนัก-โคม่า) =====
const INJURY_TIERS = {
  light: {
    key: "light",
    emoji: "🩹",
    label: "บาดเจ็บเบา",
    minutes: 5,
    healCost: 150,
    potionCost: 1,
    blocksWorkMine: false,
    color: 0xf1c40f,
  },
  medium: {
    key: "medium",
    emoji: "🤕",
    label: "บาดเจ็บกลาง",
    minutes: 15,
    healCost: 400,
    potionCost: 2,
    blocksWorkMine: false,
    color: 0xe67e22,
  },
  heavy: {
    key: "heavy",
    emoji: "🚑",
    label: "บาดเจ็บหนัก (โคม่า)",
    minutes: 30,
    healCost: 900,
    potionCost: 0, // น้ำยาธรรมดาเอาไม่อยู่! ต้องจ่ายเงินรักษาหรือรอครบเวลา
    blocksWorkMine: true,
    color: 0xe74c3c,
  },
};

function getInjuryTier(severity = "light") {
  return INJURY_TIERS[severity] || INJURY_TIERS.light;
}

function formatPotionRule(tier) {
  if (tier.potionCost <= 0) {
    return "❌ น้ำยาธรรมดาเอาไม่อยู่! ต้องจ่ายเงินรักษา (หรือรอครบเวลา/ให้เพื่อนช่วยจ่าย)";
  }
  return `หรือใช้ 🧪 น้ำยาฟื้นฟู **${tier.potionCost} ขวด** ฟรี!`;
}

const ADMIN_HEAL_COMMANDS = new Set(["!heal", "!รักษา", "!cure"]);

const ASSETS_DIR = path.join(__dirname, "assets");
const HOSPITAL_BANNER_FILE = path.join(ASSETS_DIR, "hospital-banner.png");
const HOSPITAL_BANNER_NAME = "hospital-banner.png";

let onHospitalPublicEvent = null;

function setOnHospitalPublicEvent(cb) {
  onHospitalPublicEvent = typeof cb === "function" ? cb : null;
}

function getHospitalChannelId() {
  return process.env.HOSPITAL_CHANNEL_ID?.trim() || "";
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function formatDuration(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

function buildHospitalBannerAttachment() {
  if (!fs.existsSync(HOSPITAL_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(HOSPITAL_BANNER_FILE, {
      name: HOSPITAL_BANNER_NAME,
    }),
    url: `attachment://${HOSPITAL_BANNER_NAME}`,
  };
}

function isHospitalCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!hospital" ||
    cmd === "!ห้องพยาบาล" ||
    cmd === "!พยาบาล" ||
    ADMIN_HEAL_COMMANDS.has(cmd)
  );
}

function isAdminHealCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return ADMIN_HEAL_COMMANDS.has(cmd);
}

function isHospitalAdmin(message) {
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

// ===== ตรวจสถานะบาดเจ็บ =====
function getHospitalStatus(userId) {
  const stats = loadRpgStats();
  const u = stats[userId];
  const now = Date.now();
  if (!u || typeof u.injuredUntil !== "number" || u.injuredUntil <= now) {
    return {
      injured: false,
      remainingMs: 0,
      severity: null,
      tier: null,
      blocksWorkMine: false,
      reason: "",
      healCost: 0,
      hpBuff: u?.hpBuff || 0,
    };
  }
  const tier = getInjuryTier(u.injurySeverity || "light");
  return {
    injured: true,
    remainingMs: u.injuredUntil - now,
    severity: tier.key,
    tier,
    blocksWorkMine: Boolean(tier.blocksWorkMine),
    reason: u.injuryReason || "บาดเจ็บจากการลงดันเจี้ยน",
    healCost: Math.max(50, Number(u.healCost) || tier.healCost),
    hpBuff: u.hpBuff || 0,
  };
}

function getAllActivePatients() {
  const stats = loadRpgStats();
  const now = Date.now();
  const list = [];
  for (const [uid, u] of Object.entries(stats)) {
    if (u && typeof u.injuredUntil === "number" && u.injuredUntil > now) {
      const tier = getInjuryTier(u.injurySeverity || "light");
      list.push({
        userId: uid,
        remainingMs: u.injuredUntil - now,
        severity: tier.key,
        tier,
        reason: u.injuryReason || "สลบคาดันเจี้ยน",
        healCost: Math.max(50, Number(u.healCost) || tier.healCost),
      });
    }
  }
  list.sort((a, b) => b.remainingMs - a.remainingMs);
  return list;
}

function formatHospitalBlockMessage(userId, client = null, guildId = null) {
  const st = getHospitalStatus(userId);
  if (!st.injured) return "";
  const chRaw = getHospitalChannelId();
  const where = guildId && client
    ? formatChannelRefForGuild(client, chRaw, guildId, "ที่ห้องพยาบาล")
    : chRaw
      ? `ที่ห้อง <#${chRaw.split(/[,\s]+/)[0]}>`
      : "ที่ห้องพยาบาล";
  const lockDesc = st.blocksWorkMine
    ? "ห้ามลงดันเจี้ยน, ห้าม PvP, ห้ามปล้น, ห้ามทำงาน, ห้ามขุดแร่ และห้ามปรุงยา"
    : "ห้ามลงดันเจี้ยน, ห้ามประลอง PvP และห้ามปล้น";
  return (
    `🏥 **มึงกำลัง ${st.tier.emoji} ${st.tier.label} นอนพักฟื้นอยู่ห้องพยาบาลเพื่อน!** *(${st.reason})*\n` +
    `⏳ เหลือเวลาพักฟื้นอีก **${formatDuration(st.remainingMs)}** • 💊 ค่ารักษาด่วน: **${fmt(st.healCost)} G** *(${formatPotionRule(st.tier)})*\n` +
    `👉 ระหว่างนี้${lockDesc} — ไปรักษาด่วนหรือให้เพื่อนมาเยี่ยมไข้ได้${where}!`
  );
}

// ===== ส่งผู้เล่นเข้าห้องพยาบาล (เดี่ยวหรือยกตี้ • ส่งเข้าห้องพยาบาลของเซิร์ฟที่เกิดเหตุ!) =====
async function sendToHospital(
  client,
  userIds,
  {
    severity = "light",
    minutes,
    healCost,
    reason = "แพ้บอสในดันเจี้ยน",
    guildId = null,
  } = {}
) {
  const tier = getInjuryTier(severity);
  const finalMinutes = Number(minutes) > 0 ? Number(minutes) : tier.minutes;
  const finalHealCost = Number(healCost) > 0 ? Number(healCost) : tier.healCost;
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  const stats = loadRpgStats();
  const now = Date.now();
  const addMs = finalMinutes * 60 * 1000;

  for (const uid of ids) {
    const u = getRpgUser(stats, uid);
    u.injuredUntil = now + addMs;
    u.injurySeverity = tier.key;
    u.injuryReason = reason;
    u.healCost = finalHealCost;
    u.hospitalVisits = (u.hospitalVisits || 0) + 1;
    u.visitedBy = {};
  }
  saveRpgStats(stats);

  const chRaw = getHospitalChannelId();
  if (!chRaw || !client) {
    return { tier, minutes: finalMinutes, healCost: finalHealCost };
  }

  try {
    const channel = await resolveChannelForGuild(client, chRaw, guildId);
    if (!channel || !channel.isTextBased()) {
      return { tier, minutes: finalMinutes, healCost: finalHealCost };
    }

    const mentions = ids.map((id) => `<@${id}>`).join(", ");
    const lockLine = tier.blocksWorkMine
      ? "\n🚫 **ผลกระทบ:** ล็อก **PvP, ดันเจี้ยน, ปล้น, ทำงาน, ขุดแร่ และปรุงยา** จนกว่าจะหาย!"
      : "\n🚫 **ผลกระทบ:** ล็อก **PvP, ดันเจี้ยน และปล้น** จนกว่าจะหาย!";
    const embed = new EmbedBuilder()
      .setTitle(
        ids.length > 1
          ? `${tier.emoji} หามผู้ป่วย [${tier.label}] ยกตี้ ${ids.length} คนส่งห้องพยาบาล!`
          : `${tier.emoji} หามผู้ป่วย [${tier.label}] ส่งห้องพยาบาลมาดามพอมฟรีย์!`
      )
      .setDescription(
        `🤕 **คนไข้:** ${mentions}\n` +
          `🩺 **ระดับอาการ:** ${tier.emoji} **${tier.label}**\n` +
          `📜 **สาเหตุ:** ${reason}\n` +
          `⏳ **พักฟื้น:** **${finalMinutes} นาที** | 💊 **ค่ารักษาด่วน:** **${fmt(finalHealCost)} G**/คน\n` +
          `🧪 **การใช้น้ำยา:** ${formatPotionRule(tier)}${lockLine}`
      )
      .setColor(tier.color);

    const components =
      ids.length === 1
        ? [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`hosp:heal_user:${ids[0]}`)
                .setLabel(`ช่วยจ่ายค่ารักษา (${fmt(finalHealCost)} G)`)
                .setEmoji("💊")
                .setStyle(ButtonStyle.Success),
              new ButtonBuilder()
                .setCustomId(`hosp:visit_user:${ids[0]}`)
                .setLabel("เยี่ยมไข้ (-2 นาที ฟรี)")
                .setEmoji("💐")
                .setStyle(ButtonStyle.Primary)
            ),
          ]
        : [];

    await channel.send({ embeds: [embed], components });
    if (onHospitalPublicEvent) onHospitalPublicEvent(channel.id);
  } catch (err) {
    console.error("[Hospital Post Error]", err.message);
  }

  return { tier, minutes: finalMinutes, healCost: finalHealCost };
}

// ===== แผงหลักห้อง #ห้องพยาบาล =====
function buildHospitalPanelPayload() {
  const banner = buildHospitalBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🏥 ห้องพยาบาลฮอกวอตส์ | Madame Pomfrey's Hospital Wing")
    .setDescription(
      "ศูนย์รักษาอาการบาดเจ็บ 3 ระดับและฟื้นฟูสเตมิน่าพ่อมดแม่มด!\n\n" +
        "**🩺 ระดับอาการบาดเจ็บ & ค่ารักษาด่วน:**\n" +
        `• 🩹 **บาดเจ็บเบา:** พัก \`5 นาที\` • ค่ารักษา **150 G** • น้ำยาฟื้นฟู \`1 ขวด\` *(ล็อก PvP/ดัน)*\n` +
        `• 🤕 **บาดเจ็บกลาง:** พัก \`15 นาที\` • ค่ารักษา **400 G** • น้ำยาฟื้นฟู \`2 ขวด\` *(ล็อก PvP/ดัน)*\n` +
        `• 🚑 **บาดเจ็บหนัก (โคม่า):** พัก \`30 นาที\` • ค่ารักษา **900 G** • ❌ *น้ำยาเอาไม่อยู่!* *(ล็อก PvP/ดัน/ทำงาน/ขุดแร่)*\n\n` +
        `• 🛏️ **ฟื้นฟูสเตมิน่า:** งีบพักฟรี **+${FREE_NAP_RESTORE} ⚡** *(ทุก 30 นาที)* หรือ VIP **${VIP_REST_COST} G** เต็ม **100 ⚡** ทันที!\n` +
        `• ✨ **ยาบำรุงก่อนลงดัน (${HP_BUFF_COST} G):** บัฟ **+${HP_BUFF_AMOUNT} Max HP** | 💐 **เยี่ยมไข้เพื่อน:** ลดเวลาฟรี **-2 นาที**`
    )
    .setColor(0x1abc9c);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("hosp:heal_menu")
      .setLabel("รักษาด่วน / ช่วยเพื่อน")
      .setEmoji("💊")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("hosp:rest_menu")
      .setLabel("พักฟื้นสเตมิน่า")
      .setEmoji("🛏️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("hosp:buy_buff")
      .setLabel(`ยาบำรุง +${HP_BUFF_AMOUNT} HP (${HP_BUFF_COST} G)`)
      .setEmoji("✨")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("hosp:patients")
      .setLabel("รายชื่อคนไข้")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("hosp:visit_menu")
      .setLabel("เยี่ยมไข้เพื่อน (-2 นาที)")
      .setEmoji("💐")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("hosp:status")
      .setLabel("สถานะสุขภาพฉัน")
      .setEmoji("🔍")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bank:menu:bal")
      .setLabel("เช็กบัญชีธนาคาร")
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== มุมมองพักฟื้นสเตมิน่า =====
function buildRestMenuView(userId, notice = "") {
  const energy = getEnergyState(userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);

  const napCd = Math.max(0, FREE_NAP_COOLDOWN_MS - (Date.now() - rUser.lastFreeNap));
  const fullNote =
    energy.msUntilFull > 0
      ? ` *(ฟื้นเต็มอัตโนมัติใน ${formatWait(energy.msUntilFull)})*`
      : " *(เต็ม 100% แล้ว!)*";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🛏️ เตียงพักฟื้นสเตมิน่า — ห้องพยาบาลฮอกวอตส์")
    .setDescription(
      `${header}⚡ สเตมิน่าตอนนี้: **${energy.stamina}/${energy.maxStamina}** ${energy.bar}${fullNote}\n` +
        `💰 เงินในกระเป๋า: **${fmt(ecoUser.galleons)} G** • 🧪 น้ำยาชูกำลังในคลัง: **${energy.pepperupQty} ขวด**\n\n` +
        `• 😴 **งีบพักฟรี (+${FREE_NAP_RESTORE} ⚡):** ${napCd > 0 ? `⏳ เหลือคูลดาวน์ **${formatDuration(napCd)}**` : "✅ **พร้อมงีบพักแล้ว!**"}\n` +
        `• 🛏️ **พักฟื้น VIP (${VIP_REST_COST} G):** ฟื้นสเตมิน่าเต็ม **100/100 ⚡** ทันที\n` +
        `• 🧪 **ดื่มน้ำยาชูกำลัง (+${PEPPERUP_RESTORE} ⚡):** ใช้จากคลัง 1 ขวด`
    )
    .setColor(0x3498db);

  const isFull = energy.stamina >= energy.maxStamina;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("hosp:free_nap")
      .setLabel(`งีบพักฟรี (+${FREE_NAP_RESTORE} ⚡)`)
      .setEmoji("😴")
      .setStyle(ButtonStyle.Success)
      .setDisabled(isFull || napCd > 0),
    new ButtonBuilder()
      .setCustomId("hosp:vip_rest")
      .setLabel(`พักฟื้น VIP เต็ม 100 (${VIP_REST_COST} G)`)
      .setEmoji("🛏️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(isFull || ecoUser.galleons < VIP_REST_COST),
    new ButtonBuilder()
      .setCustomId("stamina:drink_pepperup")
      .setLabel(`ดื่มน้ำยาชูกำลัง (+${PEPPERUP_RESTORE} ⚡)`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isFull || energy.pepperupQty <= 0)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองเคาน์เตอร์รักษาด่วน =====
function buildHealMenuView(userId, notice = "") {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const patients = getAllActivePatients();
  const selfSt = getHospitalStatus(userId);
  const potionQty = ecoUser.inventory?.episkey_kit || 0;

  const header = notice ? `${notice}\n\n` : "";
  if (patients.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setTitle("💊 เคาน์เตอร์รักษาด่วน — มาดามพอมฟรีย์")
          .setDescription(
            `${header}✅ ตอนนี้ห้องพยาบาลว่างเปล่า ไม่มีใครบาดเจ็บเลยเพื่อน!\n💰 เงินในกระเป๋า: **${fmt(ecoUser.galleons)} G**`
          )
          .setColor(0x2ecc71),
      ],
      components: [],
    };
  }

  const lines = patients.slice(0, 10).map((p) => {
    const tag = p.userId === userId ? " *(ตัวคุณเอง)*" : "";
    return `• ${p.tier.emoji} <@${p.userId}>${tag} **[${p.tier.label}]** — ค่ารักษา **${fmt(p.healCost)} G** *(เหลือ ${formatDuration(p.remainingMs)})*`;
  });

  const embed = new EmbedBuilder()
    .setTitle("💊 เคาน์เตอร์รักษาด่วน — มาดามพอมฟรีย์")
    .setDescription(
      `${header}💰 เงินในกระเป๋า: **${fmt(ecoUser.galleons)} G** • 🧪 น้ำยาฟื้นฟูในคลัง: **${potionQty} ขวด**\n\n` +
        `${lines.join("\n")}`
    )
    .setColor(0x1abc9c);

  const components = [];
  if (selfSt.injured) {
    const needPot = selfSt.tier.potionCost;
    const potAllowed = needPot > 0;
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`hosp:heal_user:${userId}`)
          .setLabel(`จ่ายรักษาตัวเอง (${fmt(selfSt.healCost)} G)`)
          .setEmoji("💊")
          .setStyle(ButtonStyle.Success)
          .setDisabled(ecoUser.galleons < selfSt.healCost),
        new ButtonBuilder()
          .setCustomId("hosp:heal_potion")
          .setLabel(
            potAllowed
              ? `ใช้น้ำยาฟื้นฟู ${needPot} ขวด [มี ${potionQty}]`
              : "น้ำยาเอาไม่อยู่ (บาดเจ็บหนัก!)"
          )
          .setEmoji("🧪")
          .setStyle(potAllowed ? ButtonStyle.Primary : ButtonStyle.Secondary)
          .setDisabled(!potAllowed || potionQty < needPot)
      )
    );
  }

  const options = patients.slice(0, 25).map((p) => ({
    label:
      p.userId === userId
        ? `รักษาตัวเอง (${fmt(p.healCost)} G)`
        : `จ่ายค่ารักษาให้คนไข้ ID ${p.userId.slice(-4)} (${fmt(p.healCost)} G)`,
    description: `เหลือ ${formatDuration(p.remainingMs)} • ${p.reason.slice(0, 50)}`,
    value: p.userId,
    emoji: "💊",
  }));

  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("hosp:heal_select")
          .setPlaceholder("เลือกคนไข้ที่จะช่วยจ่ายค่ารักษาให้...")
          .addOptions(options)
      )
    );
  }

  return { embeds: [embed], components };
}

function buildVisitMenuView(visitorId, notice = "") {
  const patients = getAllActivePatients().filter((p) => p.userId !== visitorId);
  const header = notice ? `${notice}\n\n` : "";

  if (patients.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setTitle("💐 เยี่ยมไข้เพื่อน — ห้องพยาบาล")
          .setDescription(
            `${header}✅ ตอนนี้ไม่มีเพื่อนคนไหนนอนพักฟื้นอยู่เลย!`
          )
          .setColor(0x2ecc71),
      ],
      components: [],
    };
  }

  const lines = patients.slice(0, 10).map((p) => {
    return `• <@${p.userId}> — เหลือพักฟื้น **${formatDuration(p.remainingMs)}** *(${p.reason})*`;
  });

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle("💐 เยี่ยมไข้เพื่อน — ช่วยลดเวลาพักฟื้นฟรี -2 นาที")
        .setDescription(`${header}${lines.join("\n")}`)
        .setColor(0x3498db),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("hosp:visit_select")
          .setPlaceholder("เลือกเพื่อนที่จะเยี่ยมไข้ลดเวลาพักฟื้น...")
          .addOptions(
            patients.slice(0, 25).map((p) => ({
              label: `เยี่ยมไข้คนไข้ ID ${p.userId.slice(-4)} (ลด -2 นาที ฟรี!)`,
              description: `${p.tier.label} • เหลือ ${formatDuration(p.remainingMs)}`,
              value: p.userId,
              emoji: "💐",
            }))
          )
      ),
    ],
  };
}

async function processHealPayment(interaction, payerId, targetId) {
  const st = getHospitalStatus(targetId);
  if (!st.injured) {
    return {
      ok: false,
      message:
        targetId === payerId
          ? "✅ มึงหายดีแล้วเพื่อน ไม่ได้บาดเจ็บ!"
          : `✅ <@${targetId}> หายดีออกจากห้องพยาบาลไปแล้วเพื่อน!`,
    };
  }

  const eco = loadEconomy();
  const payerEco = getEconomyUser(eco, payerId);
  if (payerEco.galleons < st.healCost) {
    return {
      ok: false,
      message: `❌ เงินไม่พอจ่ายค่ารักษาเพื่อน! ต้องการ **${fmt(st.healCost)} G** (มี **${fmt(payerEco.galleons)} G**)`,
    };
  }

  payerEco.galleons -= st.healCost;
  saveEconomy(eco);

  const stats = loadRpgStats();
  const targetRpg = getRpgUser(stats, targetId);
  targetRpg.injuredUntil = 0;
  targetRpg.injurySeverity = null;
  targetRpg.healCost = 0;
  targetRpg.hospitalPaid = (targetRpg.hospitalPaid || 0) + st.healCost;
  targetRpg.injuryReason = "";
  targetRpg.visitedBy = {};
  saveRpgStats(stats);

  const msg =
    payerId === targetId
      ? `💚 <@${targetId}> จ่ายค่ารักษา **${fmt(st.healCost)} G** หายดีออกจากห้องพยาบาลพร้อมลุยต่อแล้ว!`
      : `💚 <@${payerId}> ใจดีช่วยจ่ายค่ารักษา **${fmt(st.healCost)} G** ให้ <@${targetId}> หายดีออกจากห้องพยาบาลแล้ว!`;

  const chId = getHospitalChannelId();
  const targetCh =
    chId && interaction.client
      ? await interaction.client.channels.fetch(chId).catch(() => null)
      : interaction.channel;
  await targetCh?.send(msg).catch(() => {});
  if (onHospitalPublicEvent && targetCh) onHospitalPublicEvent(targetCh.id);

  return {
    ok: true,
    message: `✅ รักษาหายเรียบร้อย! *(จ่าย ${fmt(st.healCost)} G • คงเหลือ **${fmt(payerEco.galleons)} G**)*`,
  };
}

async function processVisitPatient(interaction, visitorId, targetId) {
  if (visitorId === targetId) {
    return { ok: false, message: "❌ เยี่ยมไข้ตัวเองไม่ได้นะเพื่อน รอเพื่อนมาเยี่ยมดิ๊!" };
  }
  const st = getHospitalStatus(targetId);
  if (!st.injured) {
    return { ok: false, message: `✅ <@${targetId}> หายดีออกจากห้องพยาบาลไปแล้ว!` };
  }

  const stats = loadRpgStats();
  const tUser = getRpgUser(stats, targetId);
  if (tUser.visitedBy[visitorId]) {
    return {
      ok: false,
      message: `💐 มึงเยี่ยมไข้ <@${targetId}> รอบนี้ไปแล้วเพื่อน (ช่วยลดได้คนละ 1 ครั้งต่อรอบเจ็บ)`,
    };
  }

  tUser.visitedBy[visitorId] = Date.now();
  tUser.injuredUntil = Math.max(Date.now(), tUser.injuredUntil - VISIT_REDUCE_MS);
  const fullyHealed = tUser.injuredUntil <= Date.now();
  if (fullyHealed) {
    tUser.injuredUntil = 0;
    tUser.injurySeverity = null;
    tUser.healCost = 0;
    tUser.injuryReason = "";
    tUser.visitedBy = {};
  }
  saveRpgStats(stats);

  const chId = getHospitalChannelId();
  const targetCh =
    chId && interaction.client
      ? await interaction.client.channels.fetch(chId).catch(() => null)
      : interaction.channel;
  await targetCh
    ?.send(
      fullyHealed
        ? `💐💚 <@${visitorId}> มาเยี่ยมไข้จน <@${targetId}> หายดีออกจากห้องพยาบาลแล้ว!`
        : `💐 <@${visitorId}> เอาช็อกโกแลตกบมาเยี่ยม <@${targetId}> ช่วยลดเวลาพักฟื้นลง **-2 นาที**!`
    )
    .catch(() => {});
  if (onHospitalPublicEvent && targetCh) onHospitalPublicEvent(targetCh.id);

  return {
    ok: true,
    message: fullyHealed
      ? `💐 เยี่ยมไข้ <@${targetId}> สำเร็จ! เพื่อนหายดีออกจากห้องพยาบาลเลย!`
      : `💐 เยี่ยมไข้ <@${targetId}> สำเร็จ! ลดเวลาพักฟื้นให้ฟรี **-2 นาที**`,
  };
}

// ===== คำสั่งพิมพ์ !hospital / !ห้องพยาบาล / !heal (แอดมิน) =====
async function handleHospitalCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (ADMIN_HEAL_COMMANDS.has(cmd)) {
    if (!isHospitalAdmin(message)) {
      return message.reply("❌ เฉพาะแอดมินเท่านั้นที่ใช้คำสั่งรักษาด่วนได้นะเพื่อน");
    }

    const arg1 = args[1]?.toLowerCase();
    if (arg1 === "all" || arg1 === "ทั้งหมด") {
      const patients = getAllActivePatients();
      const stats = loadRpgStats();
      for (const p of patients) {
        const u = getRpgUser(stats, p.userId);
        u.injuredUntil = 0;
        u.injurySeverity = null;
        u.healCost = 0;
        u.injuryReason = "";
        u.visitedBy = {};
        restoreEnergy(p.userId, MAX_ENERGY);
      }
      saveRpgStats(stats);
      return message.reply(
        `💚 แอดมินรักษาคนไข้ทั้งหมด **${patients.length} คน** หายขาดพร้อมฟื้นสเตมิน่าเต็ม 100% แล้ว!`
      );
    }

    const target = message.mentions.users.first() || message.author;
    if (target.bot) {
      return message.reply("❌ รักษาบอทไม่ได้เพื่อน");
    }
    const stats = loadRpgStats();
    const u = getRpgUser(stats, target.id);
    u.injuredUntil = 0;
    u.injurySeverity = null;
    u.healCost = 0;
    u.injuryReason = "";
    u.visitedBy = {};
    saveRpgStats(stats);
    restoreEnergy(target.id, MAX_ENERGY);

    return message.reply(
      `💚 แอดมินรักษา <@${target.id}> หายดีจากอาการบาดเจ็บ + ฟื้นสเตมิน่าเต็ม **100/100 ⚡** เรียบร้อย!`
    );
  }

  return message.reply(buildHospitalPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของห้องพยาบาล =====
async function handleHospitalInteraction(interaction) {
  if (!interaction.customId?.startsWith("hosp:")) return false;

  const userId = interaction.user.id;
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  const respond = async (payload) => {
    if (isFromEphemeral) await interaction.update(payload);
    else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  };

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === "hosp:heal_select") {
      const targetId = interaction.values[0];
      const res = await processHealPayment(interaction, userId, targetId);
      await interaction.update(buildHealMenuView(userId, res.message));
      return true;
    }
    if (interaction.customId === "hosp:visit_select") {
      const targetId = interaction.values[0];
      const res = await processVisitPatient(interaction, userId, targetId);
      await interaction.update(buildVisitMenuView(userId, res.message));
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  if (action === "heal_menu") {
    await respond(buildHealMenuView(userId));
    return true;
  }

  if (action === "rest_menu") {
    await respond(buildRestMenuView(userId));
    return true;
  }

  if (action === "visit_menu") {
    await respond(buildVisitMenuView(userId));
    return true;
  }

  if (action === "patients") {
    const patients = getAllActivePatients();
    if (patients.length === 0) {
      await respond({
        embeds: [
          new EmbedBuilder()
            .setTitle("📋 รายชื่อคนไข้ในห้องพยาบาล")
            .setDescription("✅ ตอนนี้ไม่มีใครบาดเจ็บเลย สุขภาพแข็งแรงกันทุกคน!")
            .setColor(0x2ecc71),
        ],
        components: [],
      });
      return true;
    }
    const lines = patients.slice(0, 15).map((p, i) => {
      return `${i + 1}. ${p.tier.emoji} <@${p.userId}> **[${p.tier.label}]** — เหลือ **${formatDuration(p.remainingMs)}** • ค่ารักษา **${fmt(p.healCost)} G** *(${p.reason})*`;
    });
    await respond({
      embeds: [
        new EmbedBuilder()
          .setTitle(`📋 รายชื่อคนไข้ในห้องพยาบาล (${patients.length} คน)`)
          .setDescription(lines.join("\n"))
          .setColor(0x1abc9c),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("hosp:heal_menu")
            .setLabel("ช่วยจ่ายค่ารักษา")
            .setEmoji("💊")
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId("hosp:visit_menu")
            .setLabel("เยี่ยมไข้ลดเวลา (-2 นาที)")
            .setEmoji("💐")
            .setStyle(ButtonStyle.Primary)
        ),
      ],
    });
    return true;
  }

  if (action === "status") {
    const st = getHospitalStatus(userId);
    const energy = getEnergyState(userId);
    const fullNote =
      energy.msUntilFull > 0
        ? ` *(เต็มใน ${formatWait(energy.msUntilFull)})*`
        : " *(เต็มแล้ว!)*";
    const buffLine =
      st.hpBuff > 0
        ? `✨ ยาบำรุง: **+${st.hpBuff} Max HP** *(พร้อมใช้ในดันเจี้ยนรอบถัดไป)*`
        : "✨ ยาบำรุง: *ยังไม่ได้ซื้อ*";

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🔍 ใบตรวจสุขภาพของคุณ")
          .setDescription(
            (st.injured
              ? `${st.tier.emoji} **สถานะ: ${st.tier.label}** *(${st.reason})*\n⏳ เหลือเวลา: **${formatDuration(st.remainingMs)}** • ค่ารักษา: **${fmt(st.healCost)} G** *(${formatPotionRule(st.tier)})*\n\n`
              : "🟢 **สถานะ: แข็งแรงดี พร้อมลงดันเจี้ยน!**\n\n") +
              `⚡ สเตมิน่า: **${energy.stamina}/${energy.maxStamina}** ${energy.bar}${fullNote}\n` +
              `${buffLine}`
          )
          .setColor(st.injured ? 0xe74c3c : 0x2ecc71),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("hosp:rest_menu")
            .setLabel("พักฟื้นสเตมิน่า")
            .setEmoji("🛏️")
            .setStyle(ButtonStyle.Primary),
          ...(st.injured
            ? [
                new ButtonBuilder()
                  .setCustomId("hosp:heal_menu")
                  .setLabel("รักษาด่วน")
                  .setEmoji("💊")
                  .setStyle(ButtonStyle.Success),
              ]
            : [])
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "heal_user") {
    const targetId = parts[2];
    const res = await processHealPayment(interaction, userId, targetId);
    if (isFromEphemeral) {
      await interaction.update(buildHealMenuView(userId, res.message));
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

  if (action === "visit_user") {
    const targetId = parts[2];
    const res = await processVisitPatient(interaction, userId, targetId);
    await interaction.reply({
      content: res.message,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ใช้น้ำยาฟื้นฟู (episkey_kit) จากคลังรักษาตัวเอง (เบา 1 ขวด / กลาง 2 ขวด / หนักใช้ไม่ได้!)
  if (action === "heal_potion") {
    const st = getHospitalStatus(userId);
    if (!st.injured) {
      await interaction.update(
        buildHealMenuView(userId, "✅ มึงไม่ได้บาดเจ็บอยู่แล้วเพื่อน!")
      );
      return true;
    }
    const needPot = st.tier.potionCost;
    if (needPot <= 0) {
      await interaction.update(
        buildHealMenuView(
          userId,
          `❌ อาการ **${st.tier.emoji} ${st.tier.label}** น้ำยาธรรมดาเอาไม่อยู่เพื่อน! ต้องจ่ายค่ารักษา **${fmt(st.healCost)} G** หรือรอครบเวลา`
        )
      );
      return true;
    }
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    const havePot = ecoUser.inventory?.episkey_kit || 0;
    if (havePot < needPot) {
      await interaction.update(
        buildHealMenuView(
          userId,
          `❌ น้ำยาไม่พอเพื่อน! อาการ **${st.tier.label}** ต้องใช้ **🧪 น้ำยาฟื้นฟู ${needPot} ขวด** *(ตอนนี้มี ${havePot} ขวด)*`
        )
      );
      return true;
    }

    ecoUser.inventory.episkey_kit -= needPot;
    if (ecoUser.inventory.episkey_kit <= 0) delete ecoUser.inventory.episkey_kit;
    saveEconomy(eco);

    const stats = loadRpgStats();
    const rUser = getRpgUser(stats, userId);
    rUser.injuredUntil = 0;
    rUser.injurySeverity = null;
    rUser.healCost = 0;
    rUser.injuryReason = "";
    rUser.visitedBy = {};
    saveRpgStats(stats);

    await interaction.update(
      buildHealMenuView(
        userId,
        `🧪 ซด **น้ำยาฟื้นฟู ${needPot} ขวด** รักษาอาการ **${st.tier.label}** หายปลิดทิ้ง! พร้อมลุยต่อแล้ว!`
      )
    );
    return true;
  }

  // งีบพักฟรี (+40 ⚡ ทุก 30 นาที)
  if (action === "free_nap") {
    const energy = getEnergyState(userId);
    if (energy.stamina >= energy.maxStamina) {
      await interaction.update(
        buildRestMenuView(userId, "⚡ สเตมิน่าเต็ม 100/100 อยู่แล้วเพื่อน!")
      );
      return true;
    }
    const stats = loadRpgStats();
    const rUser = getRpgUser(stats, userId);
    const cd = FREE_NAP_COOLDOWN_MS - (Date.now() - rUser.lastFreeNap);
    if (cd > 0) {
      await interaction.update(
        buildRestMenuView(
          userId,
          `⏳ เพิ่งงีบพักฟรีไปหยกๆ รออีก **${formatDuration(cd)}**`
        )
      );
      return true;
    }

    rUser.lastFreeNap = Date.now();
    saveRpgStats(stats);
    const res = restoreEnergy(userId, FREE_NAP_RESTORE);
    await interaction.update(
      buildRestMenuView(
        userId,
        `😴 งีบพักสบายๆ ฟื้นสเตมิน่า **+${res.restored} ⚡** *(ตอนนี้ **${res.stamina}/${res.maxStamina}**)*`
      )
    );
    return true;
  }

  // พักฟื้น VIP (80 G ฟื้นเต็ม 100/100 ทันที)
  if (action === "vip_rest") {
    const energy = getEnergyState(userId);
    if (energy.stamina >= energy.maxStamina) {
      await interaction.update(
        buildRestMenuView(userId, "⚡ สเตมิน่าเต็ม 100/100 อยู่แล้วเพื่อน!")
      );
      return true;
    }
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    if (ecoUser.galleons < VIP_REST_COST) {
      await interaction.update(
        buildRestMenuView(
          userId,
          `❌ เงินไม่พอพักฟื้น VIP *(ต้องการ ${VIP_REST_COST} G มี ${fmt(ecoUser.galleons)} G)*`
        )
      );
      return true;
    }
    ecoUser.galleons -= VIP_REST_COST;
    saveEconomy(eco);
    const res = restoreEnergy(userId, MAX_ENERGY);
    await interaction.update(
      buildRestMenuView(
        userId,
        `🛏️ พักฟื้น VIP เรียบร้อย! สเตมิน่ากลับมาเต็ม **${res.stamina}/${res.maxStamina} ⚡** *(จ่าย ${VIP_REST_COST} G)*`
      )
    );
    return true;
  }

  // ซื้อยาบำรุงก่อนลงดัน (+30 Max HP ในดันเจี้ยนรอบถัดไป)
  if (action === "buy_buff") {
    const stats = loadRpgStats();
    const rUser = getRpgUser(stats, userId);
    if (rUser.hpBuff >= HP_BUFF_AMOUNT) {
      await interaction.reply({
        content: `✨ มึงมียาบำรุง **+${rUser.hpBuff} Max HP** ติดตัวไว้สำหรับดันเจี้ยนรอบถัดไปอยู่แล้วเพื่อน!`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    if (ecoUser.galleons < HP_BUFF_COST) {
      await interaction.reply({
        content: `❌ เงินไม่พอซื้อยาบำรุงเพื่อน *(ต้องการ **${HP_BUFF_COST} G** มี **${fmt(ecoUser.galleons)} G**)*`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    ecoUser.galleons -= HP_BUFF_COST;
    saveEconomy(eco);
    rUser.hpBuff = HP_BUFF_AMOUNT;
    saveRpgStats(stats);

    await interaction.reply({
      content: `✨ ซื้อยาบำรุงจากมาดามพอมฟรีย์สำเร็จ! **+${HP_BUFF_AMOUNT} Max HP** จะทำงานอัตโนมัติในดันเจี้ยนรอบถัดไป *(จ่าย ${HP_BUFF_COST} G • คงเหลือ **${fmt(ecoUser.galleons)} G**)*`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  return false;
}

module.exports = {
  INJURY_TIERS,
  getInjuryTier,
  getHospitalChannelId,
  isHospitalCommand,
  isAdminHealCommand,
  getHospitalStatus,
  getAllActivePatients,
  formatHospitalBlockMessage,
  sendToHospital,
  buildHospitalPanelPayload,
  handleHospitalCommand,
  handleHospitalInteraction,
  setOnHospitalPublicEvent,
};
