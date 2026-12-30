const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
} = require("./storage");

const ASSETS_DIR = path.join(__dirname, "assets");
const SKILL_BANNER_FILE = path.join(ASSETS_DIR, "skill-banner.png");
const SKILL_BANNER_NAME = "skill-banner.png";

const MAX_DUNGEON_SLOTS = 4;

// ===== แค็ตตาล็อก 14 สกิลประจำตัว (4 สาย: ทำลายล้าง / คุมเกม / ซัพพอร์ต / ศาสตร์มืด) =====
const SKILLS = {
  // --- สกิลเริ่มต้นฟรี (4 สกิล) ---
  slash: {
    key: "slash",
    emoji: "🗡️",
    name: "เฉือนคมมีด",
    shortLabel: "เฉือนคม",
    category: "คุมเกม",
    reqLevel: 1,
    price: 0,
    mpCost: 15,
    cooldown: 0,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.25 + ติด 🩸 เลือดออก 2 เทิร์น",
    pvpCost: 20,
    pvpDesc: "18–24 ดาเมจ เจาะเกราะ + เลือดออก 2 เทิร์น",
  },
  heavy: {
    key: "heavy",
    emoji: "🔥",
    name: "เพลิงผลาญ",
    shortLabel: "เพลิงผลาญ",
    category: "ทำลายล้าง",
    reqLevel: 1,
    price: 0,
    mpCost: 20,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.45 + ติด 🔥 ไฟไหม้ 2 เทิร์น",
    pvpCost: 25,
    pvpDesc: "16–22 ดาเมจ + ไฟไหม้ -8/เทิร์น (2 เทิร์น)",
  },
  shield: {
    key: "shield",
    emoji: "🛡️",
    name: "เกราะเวท",
    shortLabel: "เกราะเวท",
    category: "ซัพพอร์ต",
    reqLevel: 1,
    price: 0,
    mpCost: -35,
    cooldown: 0,
    style: ButtonStyle.Success,
    desc: "ลดดาเมจ 55% รอบหน้า + ฟื้น MP +35",
    pvpCost: -30,
    pvpDesc: "กางเกราะลดดาเมจ 50% + ฟื้นแรง +30",
  },
  heal: {
    key: "heal",
    emoji: "💚",
    name: "ฟื้นฟูบาดแผล",
    shortLabel: "ฟื้นฟู",
    category: "ซัพพอร์ต",
    reqLevel: 1,
    price: 0,
    mpCost: 15,
    cooldown: 0,
    style: ButtonStyle.Success,
    desc: "ฮีลเลือดตัวเอง +35% Max HP",
    pvpCost: 20,
    pvpDesc: "ฮีลเลือดตัวเอง +25 HP",
  },

  // --- สกิลที่ซื้อเรียนเพิ่มได้ถาวร (10 สกิล) ---
  freeze: {
    key: "freeze",
    emoji: "🧊",
    name: "แช่แข็งตัว",
    shortLabel: "แช่แข็ง",
    category: "คุมเกม",
    reqLevel: 1,
    price: 350,
    mpCost: 25,
    cooldown: 0,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.15 + โอกาส 45% แช่แข็งบอสข้ามเทิร์น!",
    pvpCost: 35,
    pvpDesc: "12–18 ดาเมจ + โอกาส 55% แช่แข็งข้ามเทิร์น",
  },
  patronum: {
    key: "patronum",
    emoji: "🦌",
    name: "คาถาผู้พิทักษ์",
    shortLabel: "ผู้พิทักษ์",
    category: "ซัพพอร์ต",
    reqLevel: 2,
    price: 500,
    mpCost: -25,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "ฮีล +20% HP + ฟื้น MP +25 + เสริมพลังตีรอบหน้า +35% (CD 3)",
    pvpCost: -20,
    pvpDesc: "ล้างดีบัฟ + ฮีล 15 HP + ฟื้นแรง +20",
  },
  confundo: {
    key: "confundo",
    emoji: "🌀",
    name: "คาถางงงวย",
    shortLabel: "งงงวย",
    category: "คุมเกม",
    reqLevel: 2,
    price: 550,
    mpCost: 20,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.1 + ทำให้บอสสับสน 2 เทิร์น (50% ตีพลาด/ตีตัวเอง!)",
    pvpCost: 25,
    pvpDesc: "10–15 ดาเมจ + อีกฝ่ายสับสน 50% ร่ายโดนตัวเอง",
  },
  lightning: {
    key: "lightning",
    emoji: "⚡",
    name: "พายุสายฟ้า",
    shortLabel: "พายุสายฟ้า",
    category: "ทำลายล้าง",
    reqLevel: 3,
    price: 750,
    mpCost: 25,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.6 + โอกาสคริติคอลพุ่งเพิ่ม +35%!",
    pvpCost: 30,
    pvpDesc: "22–30 ดาเมจ + โอกาสคริติคอล +35%",
  },
  party_heal: {
    key: "party_heal",
    emoji: "✨",
    name: "แสงฟื้นฟูหมู่",
    shortLabel: "ฮีลหมู่",
    category: "ซัพพอร์ต",
    reqLevel: 3,
    price: 800,
    mpCost: 30,
    cooldown: 2,
    style: ButtonStyle.Success,
    desc: "ฮีลเพื่อนทั้งตี้ทุกคน +28% HP! (ลงเดี่ยวฮีลตัวเอง +45% • CD 2)",
    pvpCost: 25,
    pvpDesc: "ฮีลเลือด +32 HP + ล้างไฟไหม้/เลือดออก",
  },
  bombarda: {
    key: "bombarda",
    emoji: "💣",
    name: "ระเบิดกัมปนาท",
    shortLabel: "ระเบิดใหญ่",
    category: "ทำลายล้าง",
    reqLevel: 4,
    price: 1000,
    mpCost: 35,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "อัลติเมตดาเมจมหาศาล ×2.15 ซัดบอสหน้าหงาย!",
    pvpCost: 40,
    pvpDesc: "34–44 ดาเมจระเบิดรุนแรง",
  },
  basilisk_venom: {
    key: "basilisk_venom",
    emoji: "🐍",
    name: "พิษบาซิลิสก์",
    shortLabel: "พิษงูยักษ์",
    category: "คุมเกม",
    reqLevel: 5,
    price: 1200,
    mpCost: 25,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.3 + ติดพิษ 3 เทิร์น + บอสโดนตีแรงขึ้น +20%!",
    pvpCost: 30,
    pvpDesc: "16–22 ดาเมจ + ติดพิษ/เลือดออก -10/เทิร์น (2 เทิร์น)",
  },
  party_shield: {
    key: "party_shield",
    emoji: "🏰",
    name: "ม่านพลังฮอกวอตส์",
    shortLabel: "เกราะหมู่",
    category: "ซัพพอร์ต",
    reqLevel: 5,
    price: 1300,
    mpCost: 25,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "กางเกราะ -55% ให้เพื่อนทั้งตี้ทุกคนพร้อมกัน! (CD 3)",
    pvpCost: 20,
    pvpDesc: "กางเกราะ -50% + ฮีล 15 HP + ฟื้นแรง +15",
  },
  life_drain: {
    key: "life_drain",
    emoji: "🩸",
    name: "ดูดพลังชีวิต",
    shortLabel: "ดูดเลือด",
    category: "ศาสตร์มืด",
    reqLevel: 6,
    price: 1800,
    mpCost: 30,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.75 + ดูดเลือดคืน 50% ของดาเมจเข้าตัวเอง! (CD 2)",
    pvpCost: 35,
    pvpDesc: "24–32 ดาเมจ + ดูดเลือดคืน 50% เข้าตัวเอง!",
  },
  fiendfyre: {
    key: "fiendfyre",
    emoji: "☄️",
    name: "เพลิงปีศาจ (Fiendfyre)",
    shortLabel: "เพลิงปีศาจ",
    category: "ศาสตร์มืด",
    reqLevel: 8,
    price: 2800,
    mpCost: 45,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "สุดยอดคาถาต้องห้าม ดาเมจ ×2.75 + เผารุนแรง 3 เทิร์น! (CD 2)",
    pvpCost: 45,
    pvpDesc: "36–46 ดาเมจทะลุเกราะ + เผา -9/เทิร์น (2 เทิร์น)",
  },
};

const SKILL_ORDER = Object.keys(SKILLS);
const BUYABLE_SKILLS = SKILL_ORDER.filter((k) => SKILLS[k].price > 0);

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function buildSkillBannerAttachment() {
  if (!fs.existsSync(SKILL_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(SKILL_BANNER_FILE, {
      name: SKILL_BANNER_NAME,
    }),
    url: `attachment://${SKILL_BANNER_NAME}`,
  };
}

function isSkillCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!skill" ||
    cmd === "!skills" ||
    cmd === "!สกิล" ||
    cmd === "!คาถา" ||
    cmd === "!ห้องสมุด" ||
    cmd === "!library"
  );
}

function getUserSkillSetup(userId) {
  const stats = loadRpgStats();
  const u = getRpgUser(stats, userId);

  const learned = u.learnedSkills.filter((k) => Boolean(SKILLS[k]));
  const dungeonLoadout = u.dungeonLoadout
    .filter((k) => learned.includes(k))
    .slice(0, MAX_DUNGEON_SLOTS);
  const pvpSignature = learned.includes(u.pvpSignature)
    ? u.pvpSignature
    : learned[0] || "slash";

  return {
    level: u.level,
    learned,
    dungeonLoadout:
      dungeonLoadout.length > 0
        ? dungeonLoadout
        : ["slash", "heavy", "shield", "heal"],
    pvpSignature,
  };
}

// ===== แผงหลักห้อง #ห้องสมุด (SKILL_CHANNEL_ID) =====
function buildSkillPanelPayload() {
  const banner = buildSkillBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("📚 ห้องสมุดฮอกวอตส์ & ศูนย์เรียนคาถา | Hogwarts Spellbook")
    .setDescription(
      "เรียนรู้คาถาถาวรใหม่ๆ เพื่อสร้าง **Build ประจำตัวที่ไม่ซ้ำใคร** นำไปลุยได้ทั้ง **🏰 ดันเจี้ยน 30 ชั้น** และ **⚡ ลานประลอง PvP**!\n\n" +
        "• 🔥 **สายทำลายล้าง:** เพลิงผลาญ • พายุสายฟ้า • ระเบิดกัมปนาท • เพลิงปีศาจ\n" +
        "• ❄️ **สายคุมเกม:** เฉือนคม • แช่แข็งข้ามเทิร์น • คาถางงงวย • พิษบาซิลิสก์\n" +
        "• 💚 **สายซัพพอร์ตปาร์ตี้:** ผู้พิทักษ์ • ✨ แสงฟื้นฟูหมู่ทั้งตี้ • 🏰 กางเกราะหมู่ทั้งตี้\n" +
        "• 💀 **สายศาสตร์มืด:** 🩸 ดูดพลังชีวิต • ☄️ เพลิงปีศาจ *(ซื้อเรียนถาวร ใช้ได้ตลอด!)*\n\n" +
        "⚔️ **ดันเจี้ยน:** จัดชุดสกิลเองได้ **4 ช่อง** *(+ ปลดอาวุธตีฟื้นมานาฟรี)*\n" +
        "⚡ **ลานประลอง PvP:** พก **1 สกิลประจำตัว (Signature Skill)** ใช้เป็นท่าไม้ตายได้ 1 ครั้ง/แมตช์!"
    )
    .setColor(0x3498db);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("เรียนรู้ / ซื้อตำราคาถา")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("skill:equip_dungeon")
      .setLabel("จัดสกิลดันเจี้ยน (4 ช่อง)")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("skill:equip_pvp")
      .setLabel("ตั้งสกิลประจำตัว PvP")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:mybook")
      .setLabel("สมุดคาถาของฉัน")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dungeon:profile")
      .setLabel("โปรไฟล์ & เลเวล")
      .setEmoji("🧙")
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

// ===== มุมมองสมุดคาถาของฉัน =====
function buildMySpellbookView(userId, displayName, notice = "") {
  const setup = getUserSkillSetup(userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);

  const dungeonLines = setup.dungeonLoadout.map((k, idx) => {
    const s = SKILLS[k];
    const mpLabel = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
    return `${idx + 1}. ${s.emoji} **${s.name}** *(${mpLabel})* — ${s.desc}`;
  });

  const sig = SKILLS[setup.pvpSignature];
  const learnedNames = setup.learned
    .map((k) => `${SKILLS[k].emoji} ${SKILLS[k].name}`)
    .join(" • ");

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`📖 สมุดคาถาประจำตัวของ ${displayName}`)
    .setDescription(
      `${header}⭐ **เลเวล:** Lv.${setup.level} | 💰 เงิน: **${fmt(ecoUser.galleons)} G** | 📚 เรียนแล้ว: **${setup.learned.length}/${SKILL_ORDER.length}** สกิล\n\n` +
        `⚔️ **ชุดสกิลลงดันเจี้ยน (${setup.dungeonLoadout.length}/${MAX_DUNGEON_SLOTS} ช่อง + ⚡ ปลดอาวุธ):**\n${dungeonLines.join("\n")}\n\n` +
        `⚡ **สกิลประจำตัว PvP (Signature 1 ครั้ง/แมตช์):**\n` +
        `⭐ ${sig.emoji} **${sig.name}** — *${sig.pvpDesc}*\n\n` +
        `📜 **คาถาทั้งหมดที่เรียนแล้ว:**\n${learnedNames}`
    )
    .setColor(0x3498db);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("ซื้อตำราคาถาเพิ่ม")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("skill:equip_dungeon")
      .setLabel("จัดสกิลดันเจี้ยน")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("skill:equip_pvp")
      .setLabel("เปลี่ยนสกิล PvP")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองร้านค้าตำราคาถา =====
function buildSkillShopView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);

  const lines = BUYABLE_SKILLS.map((k) => {
    const s = SKILLS[k];
    const owned = setup.learned.includes(k);
    const lvOk = setup.level >= s.reqLevel;
    const status = owned
      ? "✅ **[เรียนแล้ว]**"
      : !lvOk
        ? `🔒 *(ต้อง Lv.${s.reqLevel})*`
        : `💰 \`${fmt(s.price)} G\``;
    return `${s.emoji} **${s.name}** *[${s.category}]* — ${status}\n└ ${s.desc}`;
  });

  const buyOptions = BUYABLE_SKILLS.filter((k) => !setup.learned.includes(k)).map(
    (k) => {
      const s = SKILLS[k];
      const lvOk = setup.level >= s.reqLevel;
      const goldOk = ecoUser.galleons >= s.price;
      const tag = !lvOk
        ? `🔒 ต้อง Lv.${s.reqLevel}`
        : !goldOk
          ? `เงินไม่พอ (${fmt(s.price)} G)`
          : `เรียนทันที (${fmt(s.price)} G)`;
      return {
        label: `${s.name} — ${tag}`,
        description: `[${s.category}] ${s.desc.slice(0, 80)}`,
        value: k,
        emoji: s.emoji,
      };
    }
  );

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🛒 ร้านตำราคาถาฮอกวอตส์ (เรียนครั้งเดียวติดตัวถาวร!)")
    .setDescription(
      `${header}⭐ เลเวลของคุณ: **Lv.${setup.level}** | 💰 เงิน: **${fmt(ecoUser.galleons)} G**\n\n` +
        `${lines.join("\n")}`
    )
    .setColor(0x9b59b6);

  const components = [];
  if (buyOptions.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("skill:buy_select")
          .setPlaceholder("เลือกตำราคาถาที่ต้องการซื้อเรียนถาวร...")
          .addOptions(buyOptions.slice(0, 25))
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("ไปจัดสกิลดันเจี้ยน")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:equip_pvp")
        .setLabel("ตั้งสกิล PvP")
        .setEmoji("⚡")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถาของฉัน")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

// ===== มุมมองจัดสกิลดันเจี้ยน 4 ช่อง (Multi-select ทีเดียวจบ!) =====
function buildEquipDungeonView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const header = notice ? `${notice}\n\n` : "";
  const curLines = setup.dungeonLoadout
    .map((k, i) => `${i + 1}. ${SKILLS[k].emoji} **${SKILLS[k].name}** — ${SKILLS[k].desc}`)
    .join("\n");

  const options = setup.learned.map((k) => {
    const s = SKILLS[k];
    return {
      label: `${s.name} [${s.category}]`,
      description: s.desc.slice(0, 95),
      value: k,
      emoji: s.emoji,
      default: setup.dungeonLoadout.includes(k),
    };
  });

  const embed = new EmbedBuilder()
    .setTitle("⚔️ จัดชุดสกิลลงดันเจี้ยน (เลือกได้สูงสุด 4 สกิล)")
    .setDescription(
      `${header}**ชุดสกิลที่ใส่อยู่ตอนนี้:** *(+ ⚡ ปลดอาวุธ ตีฟื้นมานาฟรีติดตัวเสมอ)*\n${curLines}\n\n` +
        "👇 ติ๊กเลือก 1–4 สกิลจากเมนูด้านล่างแล้วกดปิดเมนูเพื่อบันทึกทันที!"
    )
    .setColor(0xe74c3c);

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("skill:set_dungeon")
          .setPlaceholder("ติ๊กเลือกสกิลที่ต้องการพกลงดันเจี้ยน (สูงสุด 4 สกิล)...")
          .setMinValues(1)
          .setMaxValues(Math.min(MAX_DUNGEON_SLOTS, options.length))
          .addOptions(options.slice(0, 25))
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("skill:mybook")
          .setLabel("กลับสมุดคาถา")
          .setEmoji("📖")
          .setStyle(ButtonStyle.Secondary)
      ),
    ],
  };
}

// ===== มุมมองตั้งสกิลประจำตัว PvP (1 ช่อง) =====
function buildEquipPvpView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const cur = SKILLS[setup.pvpSignature];
  const header = notice ? `${notice}\n\n` : "";

  const options = setup.learned.map((k) => {
    const s = SKILLS[k];
    return {
      label: `${s.name} [${s.category}]`,
      description: `PvP: ${s.pvpDesc.slice(0, 90)}`,
      value: k,
      emoji: s.emoji,
      default: k === setup.pvpSignature,
    };
  });

  const embed = new EmbedBuilder()
    .setTitle("⚡ ตั้งสกิลประจำตัว PvP (Signature Skill — 1 ครั้ง/แมตช์)")
    .setDescription(
      `${header}⭐ **สกิลประจำตัว PvP ตอนนี้:** ${cur.emoji} **${cur.name}**\n` +
        `└ *${cur.pvpDesc}*\n\n` +
        "สกิลนี้จะไปโผล่เป็นปุ่มไม้ตายประจำตัวใน **ลานประลอง PvP (1v1 / 3v3 / 5v5)** ของคุณโดยเฉพาะ!"
    )
    .setColor(0x2ecc71);

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("skill:set_pvp")
          .setPlaceholder("เลือกสกิลประจำตัวที่จะพกเข้าลานประลอง PvP...")
          .addOptions(options.slice(0, 25))
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("skill:mybook")
          .setLabel("กลับสมุดคาถา")
          .setEmoji("📖")
          .setStyle(ButtonStyle.Secondary)
      ),
    ],
  };
}

// ===== คำสั่งพิมพ์ !skill / !สกิล / !ห้องสมุด =====
async function handleSkillCommand(message) {
  return message.reply(buildSkillPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของระบบสกิล =====
async function handleSkillInteraction(interaction) {
  if (!interaction.customId?.startsWith("skill:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  const respond = async (payload) => {
    if (isFromEphemeral) await interaction.update(payload);
    else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  };

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === "skill:buy_select") {
      const skillKey = interaction.values[0];
      const skill = SKILLS[skillKey];
      if (!skill) return false;

      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      if (u.learnedSkills.includes(skillKey)) {
        await interaction.update(
          buildSkillShopView(userId, `✅ มึงเรียน **${skill.name}** ไปแล้วเพื่อน!`)
        );
        return true;
      }
      if (u.level < skill.reqLevel) {
        await interaction.update(
          buildSkillShopView(
            userId,
            `🔒 ยังเรียน **${skill.name}** ไม่ได้เพื่อน! ต้องเลเวล **Lv.${skill.reqLevel}** ก่อน *(ตอนนี้ Lv.${u.level} — ไปเก็บเวลที่ห้องดันเจี้ยน!)*`
          )
        );
        return true;
      }

      const eco = loadEconomy();
      const ecoUser = getEconomyUser(eco, userId);
      if (ecoUser.galleons < skill.price) {
        await interaction.update(
          buildSkillShopView(
            userId,
            `❌ เงินไม่พอซื้อตำรา **${skill.name}** *(ต้องการ **${fmt(skill.price)} G** มี **${fmt(ecoUser.galleons)} G**)*`
          )
        );
        return true;
      }

      ecoUser.galleons -= skill.price;
      saveEconomy(eco);
      u.learnedSkills.push(skillKey);
      saveRpgStats(stats);

      await interaction.update(
        buildSkillShopView(
          userId,
          `🎉 **เรียนรู้คาถาใหม่สำเร็จ!!** ได้รับ ${skill.emoji} **${skill.name}** ติดตัวถาวร! *(หัก ${fmt(skill.price)} G • กดปุ่ม **⚔️ ไปจัดสกิลดันเจี้ยน** หรือ **⚡ ตั้งสกิล PvP** เพื่อสวมใส่ได้เลย!)*`
        )
      );
      return true;
    }

    if (interaction.customId === "skill:set_dungeon") {
      const chosen = interaction.values
        .filter((k) => Boolean(SKILLS[k]))
        .slice(0, MAX_DUNGEON_SLOTS);
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      const valid = chosen.filter((k) => u.learnedSkills.includes(k));
      if (valid.length === 0) {
        await interaction.update(
          buildEquipDungeonView(userId, "❌ กรุณาเลือกสกิลที่เรียนแล้วอย่างน้อย 1 สกิล")
        );
        return true;
      }
      u.dungeonLoadout = valid;
      saveRpgStats(stats);

      await interaction.update(
        buildEquipDungeonView(
          userId,
          `✅ บันทึกชุดสกิลลงดันเจี้ยนใหม่เรียบร้อย! (${valid.map((k) => `${SKILLS[k].emoji} ${SKILLS[k].shortLabel}`).join(" • ")})`
        )
      );
      return true;
    }

    if (interaction.customId === "skill:set_pvp") {
      const chosen = interaction.values[0];
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      if (!SKILLS[chosen] || !u.learnedSkills.includes(chosen)) {
        await interaction.update(
          buildEquipPvpView(userId, "❌ ยังไม่ได้เรียนสกิลนี้เพื่อน")
        );
        return true;
      }
      u.pvpSignature = chosen;
      saveRpgStats(stats);

      const s = SKILLS[chosen];
      await interaction.update(
        buildEquipPvpView(
          userId,
          `✅ ตั้งสกิลประจำตัว PvP เป็น ${s.emoji} **${s.name}** เรียบร้อย! *(พร้อมใช้ในลานประลอง 1v1 / 3v3 / 5v5!)*`
        )
      );
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const action = interaction.customId.split(":")[1];
  if (action === "mybook") {
    await respond(buildMySpellbookView(userId, displayName));
    return true;
  }
  if (action === "shop") {
    await respond(buildSkillShopView(userId));
    return true;
  }
  if (action === "equip_dungeon") {
    await respond(buildEquipDungeonView(userId));
    return true;
  }
  if (action === "equip_pvp") {
    await respond(buildEquipPvpView(userId));
    return true;
  }

  return false;
}

module.exports = {
  SKILLS,
  SKILL_ORDER,
  MAX_DUNGEON_SLOTS,
  isSkillCommand,
  getUserSkillSetup,
  buildSkillPanelPayload,
  buildMySpellbookView,
  handleSkillCommand,
  handleSkillInteraction,
};
