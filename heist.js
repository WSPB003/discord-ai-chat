const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  UserSelectMenuBuilder,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadCrimeStats,
  saveCrimeStats,
  getCrimeUser,
} = require("./storage");
const { removeMoney } = require("./bank");
const {
  formatMinutesLabel,
  getJailStatus,
  sendToJail,
  sendGroupToJail,
} = require("./jail");

const HEIST_COOLDOWN_MS = 10 * 60 * 1000; // คูลดาวน์ปล้นธนาคาร 10 นาที
const ROB_COOLDOWN_MS = 15 * 60 * 1000; // คูลดาวน์ล้วงกระเป๋าเพื่อน 15 นาที
const ROB_SHIELD_MS = 30 * 60 * 1000; // โล่กันโดนเพื่อนปล้นซ้ำ 30 นาที
const ROB_MIN_TARGET_GOLD = 500; // เหยื่อต้องมีเงินอย่างน้อย 500 G ถึงจะโดนปล้นได้
const GANG_MAX_MEMBERS = 4;
const GANG_LOBBY_TTL_MS = 2 * 60 * 1000;

const ASSETS_DIR = path.join(__dirname, "assets");
const HEIST_BANNER_FILE = path.join(ASSETS_DIR, "heist-banner.png");
const HEIST_BANNER_NAME = "heist-banner.png";

const gangLobbies = new Map(); // lobbyId -> { id, hostId, members: [{id, name}], channelId, message, timeout }
let gangSeq = 1;
let onHeistPublicEvent = null;

function setOnHeistPublicEvent(cb) {
  onHeistPublicEvent = typeof cb === "function" ? cb : null;
}

function hasActiveHeistLobbyInChannel(channelId) {
  if (!channelId) return false;
  for (const lobby of gangLobbies.values()) {
    if (lobby.channelId === channelId) return true;
  }
  return false;
}

function isUserInAnyGangLobby(userId) {
  for (const lobby of gangLobbies.values()) {
    if (lobby.members.some((m) => m.id === userId)) return lobby;
  }
  return null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function formatDuration(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

function buildHeistBannerAttachment() {
  if (!fs.existsSync(HEIST_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(HEIST_BANNER_FILE, {
      name: HEIST_BANNER_NAME,
    }),
    url: `attachment://${HEIST_BANNER_NAME}`,
  };
}

function isHeistCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!heist" ||
    cmd === "!ปล้น" ||
    cmd === "!rob" ||
    cmd === "!ปล้นธนาคาร"
  );
}

// ===== ข้อมูลแผนปล้นธนาคารกริงกอตส์ =====
const SOLO_HEISTS = {
  shallow: {
    key: "shallow",
    title: "🔦 ปล้นตู้นิรภัยชั้นตื้น",
    successChance: 0.65,
    minLoot: 300,
    maxLoot: 600,
    fine: 200,
    jailMinutes: 60, // จำคุก 1 ชั่วโมง
    bailCost: 300,
    reason: "แอบบุกตู้นิรภัยชั้นตื้นของธนาคารกริงกอตส์",
    plans: [
      { id: "cloak", label: "🧥 คลุมผ้าคลุมล่องหนย่องผ่านก็อบลิน" },
      { id: "alohomora", label: "🔑 ร่ายคาถาสะเดาะกลอน Alohomora" },
      { id: "distract", label: "🎇 ปาพลุวิเศษเบี่ยงความสนใจยาม" },
    ],
  },
  goblin: {
    key: "goblin",
    title: "💣 เจาะตู้เซฟก็อบลินชั้นลึก",
    successChance: 0.45,
    minLoot: 800,
    maxLoot: 1500,
    fine: 400,
    jailMinutes: 90, // จำคุก 1 ชั่วโมง 30 นาที
    bailCost: 600,
    reason: "เจาะตู้เซฟก็อบลินชั้นลึกของธนาคารกริงกอตส์",
    plans: [
      { id: "polyjuice", label: "🧪 ซดน้ำยาสรรพรสปลอมตัวเป็นหัวหน้าก็อบลิน" },
      { id: "bombarda", label: "💥 ร่ายระเบิดกัมปนาทพังประตูเซฟ" },
      { id: "cart", label: "🛤️ ซิ่งรถรางฝ่าด่านน้ำตกชะล้าง" },
    ],
  },
};

const DRAGON_HEIST = {
  title: "🐉 ปล้นห้องนิรภัยมังกร (แก๊ง 2–4 คน)",
  minLootPerPerson: 1200,
  maxLootPerPerson: 2500,
  finePerPerson: 500,
  jailMinutes: 120, // จำคุก 2 ชั่วโมง
  bailCost: 800,
  reason: "ร่วมแก๊งบุกปล้นห้องนิรภัยมังกรกริงกอตส์",
  chanceBySize: { 2: 0.45, 3: 0.55, 4: 0.65 },
};

// ===== แผงหลักห้อง #ปล้น =====
function buildHeistPanelPayload() {
  const banner = buildHeistBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🏦 แหล่งซ่องสุมแก๊งปล้นกริงกอตส์ | Gringotts Heist")
    .setDescription(
      "อยากรวยทางลัดก็เลือกแผนปล้นด้านล่างได้เลย! *(แต่ถ้าพลาดโดนมือปราบมารรวบส่งเข้า **⛓️ คุกอัซคาบัน** ทันที!)*\n\n" +
        "• 🔦 **ตู้นิรภัยชั้นตื้น (เดี่ยว)** — โอกาส **65%** • ได้ `300–600 G` *(พลาดปรับ `200 G` + คุก `1 ชม.`)*\n" +
        "• 💣 **เจาะเซฟก็อบลิน (เดี่ยว)** — โอกาส **45%** • ได้ `800–1,500 G` *(พลาดปรับ `400 G` + คุก `1 ชม. 30 นาที`)*\n" +
        "• 🐉 **นิรภัยมังกร (แก๊ง 2–4 คน)** — โอกาส **45–65%** • รับคนละ `1,200–2,500 G` *(พลาดปรับ `500 G` + คุกยกแก๊ง `2 ชม.`!)*\n" +
        `• 🥷 **ล้วงกระเป๋าเพื่อน** — โอกาส **50%** • ฉก \`10–20%\` สูงสุด \`600 G\` *(พลาดจ่ายเหยื่อ \`250 G\` + คุก \`1 ชม.\`)*\n\n` +
        "⏱️ *คูลดาวน์ปล้นธนาคาร **10 นาที** • คูลดาวน์ล้วงกระเป๋าเพื่อน **15 นาที** (มีโล่กันโดนปล้นซ้ำ 30 นาที)*"
    )
    .setColor(0xc0392b);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:solo:shallow")
      .setLabel("ตู้นิรภัยตื้น (65%)")
      .setEmoji("🔦")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("heist:solo:goblin")
      .setLabel("เซฟก็อบลิน (45%)")
      .setEmoji("💣")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:gang:create")
      .setLabel("นิรภัยมังกร (แก๊ง 2–4)")
      .setEmoji("🐉")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:rob:menu")
      .setLabel("ล้วงกระเป๋าเพื่อน")
      .setEmoji("🥷")
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:stats")
      .setLabel("ประวัติอาชญากร")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("heist:leaderboard")
      .setLabel("อันดับโจรตัวพ่อ")
      .setEmoji("🏆")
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

// ===== มุมมอง Lobby แก๊งปล้นห้องนิรภัยมังกร =====
function buildGangLobbyPayload(lobby) {
  const count = lobby.members.length;
  const chancePct = Math.round(
    (DRAGON_HEIST.chanceBySize[Math.max(2, count)] || 0.45) * 100
  );
  const memberLines = lobby.members.map(
    (m, i) => `${i + 1}. <@${m.id}>${m.id === lobby.hostId ? " *(หัวหน้าแก๊ง)*" : ""}`
  );

  const embed = new EmbedBuilder()
    .setTitle(`🐉 รวมพลแก๊งปล้นห้องนิรภัยมังกร (${count}/${GANG_MAX_MEMBERS} คน)`)
    .setDescription(
      `💰 **เป้าหมาย:** กวาดทองคนละ **${fmt(DRAGON_HEIST.minLootPerPerson)}–${fmt(DRAGON_HEIST.maxLootPerPerson)} G**\n` +
        `🎯 **โอกาสสำเร็จตอนนี้:** **${count >= 2 ? `${chancePct}%` : "รอสมาชิกอย่างน้อย 2 คน"}** *(2 คน = 45% • 3 คน = 55% • 4 คน = 65%)*\n` +
        `⛓️ **ถ้าพลาด:** เสียค่าปรับคนละ **${fmt(DRAGON_HEIST.finePerPerson)} G** + เข้าคุกอัซคาบันยกแก๊ง **${formatMinutesLabel(DRAGON_HEIST.jailMinutes)}**!\n\n` +
        `🎭 **สมาชิกในแก๊ง:**\n${memberLines.join("\n")}\n\n` +
        "⏱️ *Lobby หมดอายุใน 2 นาที*"
    )
    .setColor(0xc0392b);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`heist:gang:join:${lobby.id}`)
      .setLabel("เข้าร่วมแก๊ง")
      .setEmoji("🎭")
      .setStyle(ButtonStyle.Success)
      .setDisabled(count >= GANG_MAX_MEMBERS),
    new ButtonBuilder()
      .setCustomId(`heist:gang:start:${lobby.id}`)
      .setLabel("ลุยปล้นเลย!")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(count < 2),
    new ButtonBuilder()
      .setCustomId(`heist:gang:leave:${lobby.id}`)
      .setLabel("ถอนตัว")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`heist:gang:cancel:${lobby.id}`)
      .setLabel("ยกเลิกแผน")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  return { content: "", embeds: [embed], components: [row] };
}

function buildCrimeProfileEmbed(userId, displayName) {
  const stats = loadCrimeStats();
  const u = getCrimeUser(stats, userId);
  const now = Date.now();
  const heistCd = Math.max(0, HEIST_COOLDOWN_MS - (now - u.lastHeist));
  const robCd = Math.max(0, ROB_COOLDOWN_MS - (now - u.lastRob));

  return new EmbedBuilder()
    .setTitle(`📜 แฟ้มอาชญากรของ ${displayName}`)
    .setDescription(
      `💰 **เงินที่ปล้นมาได้ทั้งหมด:** **${fmt(u.totalStolen)} G**\n` +
        `🏦 ปล้นธนาคาร: **${u.heistsTotal}** ครั้ง (สำเร็จ **${u.heistsWon}** ครั้ง)\n` +
        `🥷 ล้วงกระเป๋าเพื่อน: **${u.robsTotal}** ครั้ง (สำเร็จ **${u.robsWon}** ครั้ง)\n` +
        `⛓️ เคยติดคุกอัซคาบัน: **${u.timesJailed}** ครั้ง • 🔓 แหกคุกสำเร็จ: **${u.escapesWon}** ครั้ง\n\n` +
        `⏱️ คูลดาวน์ปล้นธนาคาร: ${heistCd > 0 ? `⏳ เหลือ **${formatDuration(heistCd)}**` : "✅ **พร้อมลุย**"}\n` +
        `⏱️ คูลดาวน์ล้วงกระเป๋าเพื่อน: ${robCd > 0 ? `⏳ เหลือ **${formatDuration(robCd)}**` : "✅ **พร้อมลุย**"}`
    )
    .setColor(0xc0392b);
}

function buildCrimeLeaderboardEmbed() {
  const stats = loadCrimeStats();
  const entries = Object.entries(stats)
    .filter(([, u]) => u && (u.totalStolen || 0) > 0)
    .sort((a, b) => (b[1].totalStolen || 0) - (a[1].totalStolen || 0));

  if (entries.length === 0) {
    return new EmbedBuilder()
      .setTitle("🏆 อันดับโจรตัวพ่อแห่งโลกเวทมนตร์")
      .setDescription("ยังไม่มีใครปล้นสำเร็จเลยเพื่อน ลองประเดิมสักตู้ดิ๊!")
      .setColor(0xc0392b);
  }

  const medals = ["🥇", "🥈", "🥉"];
  const lines = entries.slice(0, 10).map(([uid, u], idx) => {
    const icon = medals[idx] || `**${idx + 1}.**`;
    return `${icon} <@${uid}> — ปล้นรวม **${fmt(u.totalStolen)} G** *(ติดคุก ${u.timesJailed} • แหกคุก ${u.escapesWon})*`;
  });

  return new EmbedBuilder()
    .setTitle("🏆 อันดับโจรตัวพ่อแห่งโลกเวทมนตร์ (Top 10)")
    .setDescription(lines.join("\n"))
    .setColor(0xf1c40f);
}

// ===== คำสั่งพิมพ์ !heist / !ปล้น / !rob =====
async function handleHeistCommand(message) {
  return message.reply(buildHeistPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของระบบปล้น =====
async function handleHeistInteraction(interaction) {
  if (!interaction.customId?.startsWith("heist:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ===== User Select Menu: เลือกเหยื่อล้วงกระเป๋า =====
  if (interaction.isUserSelectMenu()) {
    if (interaction.customId !== "heist:rob:select") return false;
    const targetUser = interaction.users.first();
    if (!targetUser || targetUser.bot) {
      await interaction.update({
        content: "❌ ล้วงกระเป๋าบอทไม่ได้นะเพื่อน บอทไม่มีกระเป๋า!",
        embeds: [],
        components: [],
      });
      return true;
    }
    if (targetUser.id === userId) {
      await interaction.update({
        content: "❌ ล้วงกระเป๋าตัวเองทำไมวะเพื่อน 555",
        embeds: [],
        components: [],
      });
      return true;
    }

    const crimeStats = loadCrimeStats();
    const thief = getCrimeUser(crimeStats, userId);
    const victimCrime = getCrimeUser(crimeStats, targetUser.id);
    const now = Date.now();

    const robCd = ROB_COOLDOWN_MS - (now - thief.lastRob);
    if (robCd > 0) {
      await interaction.update({
        content: `⏳ มึงเพิ่งไปล้วงกระเป๋าเพื่อนมาหยกๆ รออีก **${formatDuration(robCd)}**`,
        embeds: [],
        components: [],
      });
      return true;
    }

    if (getJailStatus(targetUser.id).jailed) {
      await interaction.update({
        content: `⛓️ <@${targetUser.id}> อยู่ในคุกอัซคาบันตอนนี้ เข้าไปล้วงกระเป๋าไม่ได้นะเพื่อน!`,
        embeds: [],
        components: [],
      });
      return true;
    }

    if (victimCrime.robShieldUntil > now) {
      await interaction.update({
        content: `🛡️ <@${targetUser.id}> เพิ่งโดนปล้นไปและมีโล่คุ้มครองอยู่ (เหลืออีก **${formatDuration(victimCrime.robShieldUntil - now)}**) เปลี่ยนเป้าหมายเถอะเพื่อน`,
        embeds: [],
        components: [],
      });
      return true;
    }

    const eco = loadEconomy();
    const victimEco = getEconomyUser(eco, targetUser.id);
    if (victimEco.galleons < ROB_MIN_TARGET_GOLD) {
      await interaction.update({
        content: `💸 <@${targetUser.id}> มีเงินแค่ **${fmt(victimEco.galleons)} G** (ต่ำกว่า ${fmt(ROB_MIN_TARGET_GOLD)} G) สงสารเพื่อนเถอะอย่าไปปล้นคนจนเลย!`,
        embeds: [],
        components: [],
      });
      return true;
    }

    thief.lastRob = now;
    thief.robsTotal += 1;
    const success = Math.random() < 0.5;

    if (success) {
      const pct = randInt(10, 20) / 100;
      const stolen = Math.max(
        80,
        Math.min(600, Math.floor(victimEco.galleons * pct))
      );
      const actualStolen = Math.min(victimEco.galleons, stolen);

      const thiefEco = getEconomyUser(eco, userId);
      victimEco.galleons -= actualStolen;
      thiefEco.galleons += actualStolen;
      saveEconomy(eco);

      thief.robsWon += 1;
      thief.totalStolen += actualStolen;
      victimCrime.robShieldUntil = now + ROB_SHIELD_MS;
      saveCrimeStats(crimeStats);

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🥷 ล้วงกระเป๋าสำเร็จแบบเนียนกริบ!")
            .setDescription(
              `คุณแอบย่องเข้าไปฉกเงินจาก <@${targetUser.id}> มาได้ **+${fmt(actualStolen)} G**!\n` +
                `💰 เงินคงเหลือของคุณ: **${fmt(thiefEco.galleons)} G**\n` +
                `⏱️ คูลดาวน์ล้วงกระเป๋าเพื่อน: **15 นาที**`
            )
            .setColor(0x2ecc71),
        ],
        components: [],
      });

      await interaction.channel
        ?.send(
          `🥷💸 **จับขโมยเร็ว!!** <@${userId}> แอบล้วงกระเป๋า <@${targetUser.id}> ฉกเงินไป **${fmt(actualStolen)} G** แล้ววิ่งหนีหายไป!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    } else {
      const compPay = 250;
      const thiefEco = getEconomyUser(eco, userId);
      const paid = Math.min(thiefEco.galleons, compPay);
      thiefEco.galleons -= paid;
      victimEco.galleons += paid;
      saveEconomy(eco);
      saveCrimeStats(crimeStats);

      await sendToJail(interaction.client, userId, {
        minutes: 60,
        bailCost: 350,
        reason: `พยายามล้วงกระเป๋าเพื่อนแล้วโดนจับได้คาหนังคาเขา`,
      });

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🚨 ล้วงกระเป๋าพลาด! โดนจับคาหนังคาเขา!")
            .setDescription(
              `<@${targetUser.id}> รู้ตัวทันและร่ายคาถาจับมัดส่งมือปราบมาร!\n` +
                `💸 โดนยึดค่าทำขวัญให้เหยื่อ: **-${fmt(paid)} G** *(คงเหลือ **${fmt(thiefEco.galleons)} G**)*\n` +
                `⛓️ ถูกส่งเข้า **คุกอัซคาบัน 1 ชั่วโมง** *(ค่าประกันตัว **350 G**)*`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await interaction.channel
        ?.send(
          `🚨⛓️ <@${userId}> แอบล้วงกระเป๋า <@${targetUser.id}> แต่พลาดโดนจับได้! โดนปรับจ่ายค่าทำขวัญ **${fmt(paid)} G** และโดนส่งเข้าคุกอัซคาบัน **1 ชั่วโมง**!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    }
    return true;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  // ===== สถิติ & อันดับ =====
  if (action === "stats") {
    await interaction.reply({
      embeds: [buildCrimeProfileEmbed(userId, displayName)],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "leaderboard") {
    await interaction.reply({
      embeds: [buildCrimeLeaderboardEmbed()],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ===== เปิดเมนูเลือกเหยื่อล้วงกระเป๋า =====
  if (action === "rob" && parts[2] === "menu") {
    const crimeStats = loadCrimeStats();
    const thief = getCrimeUser(crimeStats, userId);
    const cd = ROB_COOLDOWN_MS - (Date.now() - thief.lastRob);
    if (cd > 0) {
      await interaction.reply({
        content: `⏳ เพิ่งล้วงกระเป๋าเพื่อนไปหยกๆ รออีก **${formatDuration(cd)}**`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🥷 ล้วงกระเป๋าเพื่อน — เลือกเป้าหมาย")
          .setDescription(
            "เลือกเพื่อนที่ต้องการแอบล้วงกระเป๋าด้านล่าง:\n" +
              `• โอกาสสำเร็จ **50%**: ฉกเงิน **10–20%** *(สูงสุด **600 G**)*\n` +
              `• พลาด **50%**: เสียค่าทำขวัญให้เหยื่อ **250 G** + เข้าคุกอัซคาบัน **1 ชั่วโมง**\n` +
              `• 🛡️ เป้าหมายต้องมีเงินอย่างน้อย **${fmt(ROB_MIN_TARGET_GOLD)} G** และไม่ได้ติดโล่คุ้มครอง`
          )
          .setColor(0xe67e22),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder()
            .setCustomId("heist:rob:select")
            .setPlaceholder("เลือกเพื่อนที่จะล้วงกระเป๋า...")
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ===== ปล้นธนาคารเดี่ยว: ขั้นตอนที่ 1 เลือกแผน =====
  if (action === "solo") {
    const modeKey = parts[2];
    const heist = SOLO_HEISTS[modeKey];
    if (!heist) return false;

    const crimeStats = loadCrimeStats();
    const u = getCrimeUser(crimeStats, userId);
    const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
    if (cd > 0) {
      await interaction.reply({
        content: `⏳ มือปราบมารยังเฝ้าธนาคารเข้มอยู่! รออีก **${formatDuration(cd)}** ค่อยกลับไปปล้นใหม่`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const embed = new EmbedBuilder()
      .setTitle(`${heist.title} — เลือกวิธีบุก!`)
      .setDescription(
        `🎯 โอกาสสำเร็จ: **${Math.round(heist.successChance * 100)}%** | 💰 รางวัล: **${fmt(heist.minLoot)}–${fmt(heist.maxLoot)} G**\n` +
          `⛓️ ถ้าพลาด: ปรับ **${fmt(heist.fine)} G** + เข้าคุกอัซคาบัน **${formatMinutesLabel(heist.jailMinutes)}** *(ประกันตัว **${fmt(heist.bailCost)} G**)*\n\n` +
          "เลือกวิธีบุกเข้าไปในตู้นิรภัยด้านล่าง:"
      )
      .setColor(0xc0392b);

    const rows = heist.plans.map((p) =>
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`heist:exec:${modeKey}:${p.id}`)
          .setLabel(p.label)
          .setStyle(ButtonStyle.Danger)
      )
    );
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("heist:cancel_ephemeral")
          .setLabel("เปลี่ยนใจ เลิกปล้น")
          .setEmoji("❌")
          .setStyle(ButtonStyle.Secondary)
      )
    );

    await interaction.reply({
      embeds: [embed],
      components: rows,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "cancel_ephemeral") {
    await interaction.update({
      content: "❌ ยกเลิกแผนปล้นแล้ว (ไม่เสียคูลดาวน์ เป็นเด็กดีไว้ก่อนนะเพื่อน)",
      embeds: [],
      components: [],
    });
    return true;
  }

  // ===== ปล้นธนาคารเดี่ยว: ขั้นตอนที่ 2 ตัดสินผล =====
  if (action === "exec") {
    const modeKey = parts[2];
    const planId = parts[3];
    const heist = SOLO_HEISTS[modeKey];
    if (!heist) return false;
    const plan = heist.plans.find((p) => p.id === planId) || heist.plans[0];

    const crimeStats = loadCrimeStats();
    const u = getCrimeUser(crimeStats, userId);
    const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
    if (cd > 0) {
      await interaction.update({
        content: `⏳ ยังติดคูลดาวน์ปล้นธนาคารอีก **${formatDuration(cd)}**`,
        embeds: [],
        components: [],
      });
      return true;
    }

    u.lastHeist = Date.now();
    u.heistsTotal += 1;
    const success = Math.random() < heist.successChance;

    if (success) {
      const loot = randInt(heist.minLoot, heist.maxLoot);
      const eco = loadEconomy();
      const userEco = getEconomyUser(eco, userId);
      userEco.galleons += loot;
      saveEconomy(eco);

      u.heistsWon += 1;
      u.totalStolen += loot;
      saveCrimeStats(crimeStats);

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(`💰 ปล้นสำเร็จ!! ${heist.title}`)
            .setDescription(
              `คุณใช้แผน **${plan.label}** ทะลวงตู้เซฟกริงกอตส์สำเร็จและหนีออกมาได้แบบชิลๆ!\n\n` +
                `💰 กวาดเหรียญมาได้: **+${fmt(loot)} G** *(ยอดรวม **${fmt(userEco.galleons)} G**)*\n` +
                `⏱️ คูลดาวน์ปล้นธนาคาร: **10 นาที**`
            )
            .setColor(0x2ecc71),
        ],
        components: [],
      });

      await interaction.channel
        ?.send(
          `🚨💰 **ข่าวด่วนกริงกอตส์!** <@${userId}> บุก **${heist.title}** สำเร็จ กวาดทองหนีไป **+${fmt(loot)} G**!!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    } else {
      saveCrimeStats(crimeStats);
      const fineRes = removeMoney(userId, heist.fine);
      await sendToJail(interaction.client, userId, {
        minutes: heist.jailMinutes,
        bailCost: heist.bailCost,
        reason: heist.reason,
      });

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(`⛓️ ปล้นพลาด! โดนมือปราบมารรวบเข้าอัซคาบัน!`)
            .setDescription(
              `สัญญาณเตือนภัยดังลั่นตอนคุณใช้แผน **${plan.label}**! ก็อบลินล้อมจับส่งกระทรวงเวทมนตร์ทันที!\n\n` +
                `💸 โดนปรับ: **-${fmt(fineRes.removed)} G** *(คงเหลือ **${fmt(fineRes.galleons)} G**)*\n` +
                `⛓️ โทษจำคุก: **${formatMinutesLabel(heist.jailMinutes)}** *(ค่าประกันตัว **${fmt(heist.bailCost)} G**)*`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await interaction.channel
        ?.send(
          `🚨⛓️ <@${userId}> บุก **${heist.title}** ไม่สำเร็จ! โดนปรับ **${fmt(fineRes.removed)} G** และโดนส่งเข้าคุกอัซคาบัน **${formatMinutesLabel(heist.jailMinutes)}**!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    }
    return true;
  }

  // ===== แก๊งปล้นห้องนิรภัยมังกร (Lobby 2-4 คน) =====
  if (action === "gang") {
    const sub = parts[2];

    if (sub === "create") {
      if (isUserInAnyGangLobby(userId)) {
        await interaction.reply({
          content: "⚠️ มึงอยู่ในแก๊งปล้นอื่นอยู่แล้วเพื่อน ลุยหรือกดถอนตัวก่อนนะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const crimeStats = loadCrimeStats();
      const u = getCrimeUser(crimeStats, userId);
      const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
      if (cd > 0) {
        await interaction.reply({
          content: `⏳ ยังติดคูลดาวน์ปล้นธนาคารอยู่อีก **${formatDuration(cd)}**`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      const lobbyId = `${Date.now()}_${gangSeq++}`;
      const lobby = {
        id: lobbyId,
        hostId: userId,
        members: [{ id: userId, name: displayName }],
        channelId: interaction.channelId,
        message: null,
        timeout: null,
      };

      await interaction.reply({
        content: "✅ เปิดโต๊ะรวมพลแก๊งปล้นห้องนิรภัยมังกรในห้องแล้ว!",
        flags: MessageFlags.Ephemeral,
      });

      const sent = await interaction.channel?.send(buildGangLobbyPayload(lobby));
      if (!sent) return true;
      lobby.message = sent;
      lobby.channelId = sent.channelId;

      lobby.timeout = setTimeout(async () => {
        const live = gangLobbies.get(lobbyId);
        if (!live) return;
        gangLobbies.delete(lobbyId);
        await sent
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("⌛ ยกเลิกแผนปล้นนิรภัยมังกร (หมดเวลา)")
                .setDescription(`ไม่มีใครเริ่มบุกภายใน 2 นาที แก๊งของ <@${live.hostId}> แยกย้ายแล้ว`)
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {});
        if (onHeistPublicEvent) onHeistPublicEvent(sent.channelId);
      }, GANG_LOBBY_TTL_MS);
      lobby.timeout.unref?.();

      gangLobbies.set(lobbyId, lobby);
      return true;
    }

    const lobbyId = parts[3];
    const lobby = gangLobbies.get(lobbyId);
    if (!lobby) {
      await interaction.reply({
        content: "⌛ แก๊งปล้นนี้ลุยไปแล้วหรือยกเลิกไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (sub === "join") {
      if (lobby.members.some((m) => m.id === userId)) {
        await interaction.reply({
          content: "🎭 มึงอยู่ในแก๊งนี้อยู่แล้วเพื่อน รอหัวหน้าแก๊งกดลุยได้เลย",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (isUserInAnyGangLobby(userId)) {
        await interaction.reply({
          content: "⚠️ มึงอยู่ในแก๊งปล้นอื่นอยู่แล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (lobby.members.length >= GANG_MAX_MEMBERS) {
        await interaction.reply({
          content: `❌ แก๊งเต็มแล้ว (${GANG_MAX_MEMBERS}/${GANG_MAX_MEMBERS} คน)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      const crimeStats = loadCrimeStats();
      const u = getCrimeUser(crimeStats, userId);
      const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
      if (cd > 0) {
        await interaction.reply({
          content: `⏳ มึงยังติดคูลดาวน์ปล้นธนาคารอีก **${formatDuration(cd)}** เข้าแก๊งรอบนี้ไม่ได้นะ`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      lobby.members.push({ id: userId, name: displayName });
      await interaction.update(buildGangLobbyPayload(lobby));
      return true;
    }

    if (sub === "leave") {
      const idx = lobby.members.findIndex((m) => m.id === userId);
      if (idx === -1) {
        await interaction.reply({
          content: "❓ มึงไม่ได้อยู่ในแก๊งนี้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      lobby.members.splice(idx, 1);
      if (lobby.members.length === 0) {
        clearTimeout(lobby.timeout);
        gangLobbies.delete(lobbyId);
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ยุบแก๊งปล้นแล้ว")
              .setDescription("สมาชิกถอนตัวออกหมดแล้ว")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
        if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
        return true;
      }
      if (lobby.hostId === userId) {
        lobby.hostId = lobby.members[0].id;
      }
      await interaction.update(buildGangLobbyPayload(lobby));
      return true;
    }

    if (sub === "cancel") {
      if (lobby.hostId !== userId) {
        await interaction.reply({
          content: "❌ เฉพาะหัวหน้าแก๊งเท่านั้นที่กดยกเลิกแผนได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearTimeout(lobby.timeout);
      gangLobbies.delete(lobbyId);
      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกแผนปล้นนิรภัยมังกรแล้ว")
            .setDescription(`ยกเลิกโดยหัวหน้าแก๊ง <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
      return true;
    }

    if (sub === "start") {
      if (lobby.hostId !== userId) {
        await interaction.reply({
          content: "❌ ให้หัวหน้าแก๊งเป็นคนกด **🚀 ลุยปล้นเลย!** นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (lobby.members.length < 2) {
        await interaction.reply({
          content: "⚠️ แก๊งปล้นห้องนิรภัยมังกรต้องมีสมาชิกอย่างน้อย **2 คน** ขึ้นไป!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // ตรวจทุกคนว่าไม่มีใครติดคุกหรือติดคูลดาวน์
      const crimeStats = loadCrimeStats();
      const now = Date.now();
      const invalidIds = [];
      for (const m of lobby.members) {
        const u = getCrimeUser(crimeStats, m.id);
        if (
          getJailStatus(m.id).jailed ||
          HEIST_COOLDOWN_MS - (now - u.lastHeist) > 0
        ) {
          invalidIds.push(m.id);
        }
      }
      if (invalidIds.length > 0) {
        lobby.members = lobby.members.filter((m) => !invalidIds.includes(m.id));
        if (lobby.members.length > 0 && !lobby.members.some((m) => m.id === lobby.hostId)) {
          lobby.hostId = lobby.members[0].id;
        }
        await interaction.reply({
          content: `⚠️ มีสมาชิกติดคุกหรือติดคูลดาวน์ (${invalidIds.map((id) => `<@${id}>`).join(", ")}) ระบบคัดชื่อออกจากแก๊งให้แล้ว`,
          flags: MessageFlags.Ephemeral,
        });
        if (lobby.members.length === 0) {
          clearTimeout(lobby.timeout);
          gangLobbies.delete(lobbyId);
          await lobby.message?.edit({ components: [] }).catch(() => {});
          if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
        } else {
          await lobby.message?.edit(buildGangLobbyPayload(lobby)).catch(() => {});
        }
        return true;
      }

      // ปิด Lobby ทันที (กันกดซ้ำ)
      clearTimeout(lobby.timeout);
      gangLobbies.delete(lobbyId);

      const memberIds = lobby.members.map((m) => m.id);
      const chance = DRAGON_HEIST.chanceBySize[memberIds.length] || 0.45;
      const success = Math.random() < chance;

      for (const uid of memberIds) {
        const u = getCrimeUser(crimeStats, uid);
        u.lastHeist = now;
        u.heistsTotal += 1;
      }

      if (success) {
        const eco = loadEconomy();
        const lootLines = [];
        for (const uid of memberIds) {
          const loot = randInt(
            DRAGON_HEIST.minLootPerPerson,
            DRAGON_HEIST.maxLootPerPerson
          );
          const uEco = getEconomyUser(eco, uid);
          uEco.galleons += loot;
          const uCrime = getCrimeUser(crimeStats, uid);
          uCrime.heistsWon += 1;
          uCrime.totalStolen += loot;
          lootLines.push(
            `• <@${uid}> รับส่วนแบ่ง **+${fmt(loot)} G** *(รวม ${fmt(uEco.galleons)} G)*`
          );
        }
        saveEconomy(eco);
        saveCrimeStats(crimeStats);

        await interaction.update({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setTitle("🐉💰 ปล้นห้องนิรภัยมังกรสำเร็จระดับตำนาน!!")
              .setDescription(
                `แก๊ง ${memberIds.length} คนขี่มังกรขาวแหกหลังคาธนาคารกริงกอตส์หนีออกมาได้พร้อมทองเต็มกระเป๋า!!\n\n` +
                  `${lootLines.join("\n")}\n\n` +
                  "⏱️ *คูลดาวน์ปล้นธนาคาร: **10 นาที***"
              )
              .setColor(0x2ecc71),
          ],
          components: [],
        });
      } else {
        saveCrimeStats(crimeStats);
        const eco = loadEconomy();
        const fineLines = [];
        for (const uid of memberIds) {
          const uEco = getEconomyUser(eco, uid);
          const removed = Math.min(uEco.galleons, DRAGON_HEIST.finePerPerson);
          uEco.galleons -= removed;
          fineLines.push(
            `• <@${uid}> โดนปรับ **-${fmt(removed)} G** *(คงเหลือ ${fmt(uEco.galleons)} G)*`
          );
        }
        saveEconomy(eco);

        await sendGroupToJail(interaction.client, memberIds, {
          minutes: DRAGON_HEIST.jailMinutes,
          bailCost: DRAGON_HEIST.bailCost,
          reason: DRAGON_HEIST.reason,
        });

        await interaction.update({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setTitle("🐉⛓️ ปล้นนิรภัยมังกรล้มเหลว! โดนรวบเข้าอัซคาบันยกแก๊ง!!")
              .setDescription(
                `มังกรพ่นไฟดักทางหนีจนมือปราบมารบุกจับได้ครบทั้ง ${memberIds.length} คน!\n\n` +
                  `${fineLines.join("\n")}\n\n` +
                  `⛓️ **ทุกคนถูกส่งเข้าคุกอัซคาบัน ${formatMinutesLabel(DRAGON_HEIST.jailMinutes)}** *(ค่าประกันตัวคนละ **${fmt(DRAGON_HEIST.bailCost)} G**)*`
              )
              .setColor(0xe74c3c),
          ],
          components: [],
        });
      }

      if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
      return true;
    }
  }

  return false;
}

async function cleanupHeistOnShutdown() {
  for (const lobby of gangLobbies.values()) {
    clearTimeout(lobby.timeout);
    await lobby.message
      ?.edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("🔄 ปิดโต๊ะรวมพลแก๊งปล้นชั่วคราว")
            .setDescription("บอทกำลังรีสตาร์ทอัปเดตระบบ เปิดแผนปล้นใหม่ได้เลยหลังบอทออนไลน์!")
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  gangLobbies.clear();
}

module.exports = {
  isHeistCommand,
  buildHeistPanelPayload,
  handleHeistCommand,
  handleHeistInteraction,
  setOnHeistPublicEvent,
  hasActiveHeistLobbyInChannel,
  cleanupHeistOnShutdown,
};
