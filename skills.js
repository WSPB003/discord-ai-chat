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
  flushAllCaches,
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
} = require("./storage");
const { consumeEnergy, buildLowEnergyReply } = require("./stamina");
const { sendToHospital } = require("./hospital");
const { resolveChannelForGuild } = require("./channels");

const ASSETS_DIR = path.join(__dirname, "assets");
const SKILL_BANNER_FILE = path.join(ASSETS_DIR, "skill-banner.png");
const SKILL_BANNER_NAME = "skill-banner.png";

const MAX_DUNGEON_SLOTS = 4;
const EXAM_SESSION_TTL_MS = 3 * 60 * 1000;
const SCROLL_MISCAST_CHANCE = 0.22; // ม้วนคาถาใช้ครั้งเดียวจากร้านมีโอกาสร่ายพลาด 22%

// ===== 4 ระดับชั้นคาถาฮอกวอตส์ (กำหนดจำนวนด่านสอบ • ค่าสเตมิน่า • โอกาสร่ายพลาดหลังเรียนผ่าน) =====
const SPELL_TIERS = {
  basic: {
    key: "basic",
    emoji: "📘",
    label: "ระดับพื้นฐาน",
    stages: 1,
    staminaCost: 5,
    miscastChance: 0.03,
  },
  mid: {
    key: "mid",
    emoji: "📙",
    label: "ระดับกลาง (ว.พ.ร.ส.)",
    stages: 2,
    staminaCost: 10,
    miscastChance: 0.05,
  },
  high: {
    key: "high",
    emoji: "📕",
    label: "ระดับสูง (ส.พ.บ.ส.)",
    stages: 3,
    staminaCost: 15,
    miscastChance: 0.07,
  },
  master: {
    key: "master",
    emoji: "👑",
    label: "ระดับปรมาจารย์ / ต้องห้าม",
    stages: 3,
    staminaCost: 20,
    miscastChance: 0.1,
  },
};

const activeExamSessions = new Map(); // userId -> { skillKey, stageIdx, totalStages, questions, currentChoices, createdAt }
let onSkillPublicEvent = null;

function setOnSkillPublicEvent(cb) {
  onSkillPublicEvent = typeof cb === "function" ? cb : null;
}

function notifySkillPublicEvent(channelId) {
  if (typeof onSkillPublicEvent === "function") {
    Promise.resolve(onSkillPublicEvent(channelId)).catch(() => {});
  }
}

function getSkillChannelId() {
  return process.env.SKILL_CHANNEL_ID?.trim() || "1587759617629225041";
}

// ส่งประกาศผลสอบไปยังห้อง #ศูนย์เรียนคาถา ของเซิร์ฟนั้นเสมอ (ไม่เด้งไปโผล่ในห้อง #ดันเจี้ยน หรือข้ามเซิร์ฟ!)
async function sendSkillPublicAnnouncement(interaction, text) {
  const skillRaw = getSkillChannelId();
  let targetChannel = await resolveChannelForGuild(
    interaction.client,
    skillRaw,
    interaction.guildId || null
  );
  if (!targetChannel && !interaction.guildId) {
    targetChannel = interaction.channel || null;
  }

  if (targetChannel && (targetChannel.isTextBased?.() || typeof targetChannel.send === "function")) {
    await targetChannel.send(text).catch(() => {});
    notifySkillPublicEvent(targetChannel.id);
  }
}

// ===== แค็ตตาล็อก 30 สกิลประจำตัว (4 สาย — เรียนเรียงตามสาย ไม่ติดล็อกเลเวล!) =====
const SKILLS = {
  // ===== 🔥 สายทำลายล้าง (6 ขั้น) =====
  heavy: {
    key: "heavy",
    emoji: "🔥",
    name: "เพลิงผลาญ",
    shortLabel: "เพลิงผลาญ",
    category: "ทำลายล้าง",
    tier: "basic",
    prereq: null,
    price: 0,
    mpCost: 20,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.45 + ติด 🔥 ไฟไหม้ 2 เทิร์น",
    pvpCost: 25,
    pvpDesc: "16–22 ดาเมจ + ไฟไหม้ -8/เทิร์น (2 เทิร์น)",
  },
  reducto: {
    key: "reducto",
    emoji: "💥",
    name: "คาถาทำลายล้าง",
    shortLabel: "ทำลายล้าง",
    category: "ทำลายล้าง",
    tier: "basic",
    prereq: "heavy",
    price: 300,
    mpCost: 18,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.45 + ทะลุเกราะทำลายการป้องกัน!",
    pvpCost: 22,
    pvpDesc: "20–28 ดาเมจ เจาะเกราะ 100%",
  },
  lightning: {
    key: "lightning",
    emoji: "⚡",
    name: "พายุสายฟ้า",
    shortLabel: "พายุสายฟ้า",
    category: "ทำลายล้าง",
    tier: "mid",
    prereq: "reducto",
    price: 750,
    mpCost: 25,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.6 + โอกาสคริติคอลพุ่งเพิ่ม +35%!",
    pvpCost: 30,
    pvpDesc: "22–30 ดาเมจ + โอกาสคริติคอล +35%",
  },
  bombarda: {
    key: "bombarda",
    emoji: "💣",
    name: "ระเบิดกัมปนาท",
    shortLabel: "ระเบิดใหญ่",
    category: "ทำลายล้าง",
    tier: "mid",
    prereq: "lightning",
    price: 1000,
    mpCost: 35,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "อัลติเมตดาเมจมหาศาล ×2.15 ซัดบอสหน้าหงาย!",
    pvpCost: 40,
    pvpDesc: "34–44 ดาเมจระเบิดรุนแรง",
  },
  confringo: {
    key: "confringo",
    emoji: "🌋",
    name: "เพลิงระเบิด (Confringo)",
    shortLabel: "เพลิงระเบิด",
    category: "ทำลายล้าง",
    tier: "high",
    prereq: "bombarda",
    price: 1900,
    mpCost: 35,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×2.3 + เผา 3 เทิร์น + บอสเปราะรับดาเมจ +20%! (CD 2)",
    pvpCost: 40,
    pvpDesc: "30–40 ดาเมจ + เผา 2 เทิร์น + อ่อนแรง 1 เทิร์น",
  },
  meteor_hex: {
    key: "meteor_hex",
    emoji: "🌠",
    name: "อุกกาบาตเวท",
    shortLabel: "อุกกาบาต",
    category: "ทำลายล้าง",
    tier: "master",
    prereq: "confringo",
    price: 30000,
    mpCost: 45,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "เรียกอุกกาบาตถล่มบอส ดาเมจมหึมา ×3.1! (CD 3)",
    pvpCost: 48,
    pvpDesc: "40–50 ดาเมจระเบิดอุกกาบาต!",
  },
  celestial_bolt: {
    key: "celestial_bolt",
    emoji: "⚡",
    name: "อัสนีบาตทลายสวรรค์",
    shortLabel: "ทลายสวรรค์",
    category: "ทำลายล้าง",
    tier: "master",
    prereq: "meteor_hex",
    dungeonOnly: true,
    price: 30000,
    mpCost: 100,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "มหาเวทสายฟ้า! ดาเมจ ×4.2 + เจาะเกราะบอส 100% + คริ +25%! (100 MP • CD 2 • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },
  dragon_heavens: {
    key: "dragon_heavens",
    emoji: "🐉",
    name: "มังกรทลายสวรรค์",
    shortLabel: "มังกรทลายสวรรค์",
    category: "ทำลายล้าง",
    tier: "master",
    prereq: "celestial_bolt",
    dungeonOnly: true,
    price: 30000,
    mpCost: 140,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "สุดยอดมหาคาถาพิฆาตบอส! ดาเมจมหึมา ×6.5 + ทำลายเกราะ 100% + คริ +30% + สยบบอสห้ามโจมตีในตาบอส 100%! (140 MP • CD 3 • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },

  // ===== ❄️ สายคุมเกม / ดีบัฟ (6 ขั้น) =====
  slash: {
    key: "slash",
    emoji: "🗡️",
    name: "เฉือนคมมีด",
    shortLabel: "เฉือนคม",
    category: "คุมเกม",
    tier: "basic",
    prereq: null,
    price: 0,
    mpCost: 15,
    cooldown: 0,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.25 + ติด 🩸 เลือดออก 2 เทิร์น",
    pvpCost: 20,
    pvpDesc: "18–24 ดาเมจ เจาะเกราะ + เลือดออก 2 เทิร์น",
  },
  freeze: {
    key: "freeze",
    emoji: "🧊",
    name: "แช่แข็งตัว",
    shortLabel: "แช่แข็ง",
    category: "คุมเกม",
    tier: "basic",
    prereq: "slash",
    price: 350,
    mpCost: 25,
    cooldown: 0,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.15 + โอกาส 45% แช่แข็งบอสข้ามเทิร์น!",
    pvpCost: 35,
    pvpDesc: "12–18 ดาเมจ + โอกาส 55% แช่แข็งข้ามเทิร์น",
  },
  confundo: {
    key: "confundo",
    emoji: "🌀",
    name: "คาถางงงวย",
    shortLabel: "งงงวย",
    category: "คุมเกม",
    tier: "mid",
    prereq: "freeze",
    price: 550,
    mpCost: 20,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.1 + ทำให้บอสสับสน 2 เทิร์น (50% ตีพลาด/ตีตัวเอง!)",
    pvpCost: 25,
    pvpDesc: "10–15 ดาเมจ + อีกฝ่ายสับสน 50% ร่ายโดนตัวเอง",
  },
  incarcerous: {
    key: "incarcerous",
    emoji: "⛓️",
    name: "โซ่ตรวนเวท",
    shortLabel: "โซ่ตรวน",
    category: "คุมเกม",
    tier: "mid",
    prereq: "confundo",
    price: 700,
    mpCost: 20,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.2 + บอสอ่อนแรง -30% 2 เทิร์น + เลือดออก! (CD 2)",
    pvpCost: 28,
    pvpDesc: "16–22 ดาเมจ + อ่อนแรง 2 เทิร์น + เลือดออก",
  },
  basilisk_venom: {
    key: "basilisk_venom",
    emoji: "🐍",
    name: "พิษบาซิลิสก์",
    shortLabel: "พิษงูยักษ์",
    category: "คุมเกม",
    tier: "high",
    prereq: "incarcerous",
    price: 1200,
    mpCost: 25,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.3 + ติดพิษ 3 เทิร์น + บอสโดนตีแรงขึ้น +20%! (CD 2)",
    pvpCost: 30,
    pvpDesc: "16–22 ดาเมจ + ติดพิษ/เลือดออก -10/เทิร์น (2 เทิร์น)",
  },
  time_freeze: {
    key: "time_freeze",
    emoji: "⏳",
    name: "หยุดเวลา (Time-Turner)",
    shortLabel: "หยุดเวลา",
    category: "คุมเกม",
    tier: "master",
    prereq: "basilisk_venom",
    price: 30000,
    mpCost: 35,
    cooldown: 3,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×1.5 + โอกาส 75% หยุดเวลาบอสข้ามเทิร์น! (CD 3)",
    pvpCost: 40,
    pvpDesc: "18–24 ดาเมจ + โอกาส 75% แช่แข็งอีกฝ่ายข้ามเทิร์น!",
  },
  silencio_maxima: {
    key: "silencio_maxima",
    emoji: "🔇",
    name: "ปิดผนึกอาคมสูงสุด",
    shortLabel: "ปิดผนึกสกิล",
    category: "คุมเกม",
    tier: "master",
    prereq: "time_freeze",
    dungeonOnly: true,
    price: 30000,
    mpCost: 90,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×2.2 + ปิดผนึกสกิลบอส 100% ในตาบอส (ห้ามใช้สกิลใดๆ เลย! • CD 2 • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },
  chrono_lock: {
    key: "chrono_lock",
    emoji: "⛓️",
    name: "ตรึงกาลอเวจี (Chrono Seal)",
    shortLabel: "ตรึงกาลบอส",
    category: "คุมเกม",
    tier: "master",
    prereq: "silencio_maxima",
    dungeonOnly: true,
    price: 30000,
    mpCost: 110,
    cooldown: 3,
    style: ButtonStyle.Primary,
    desc: "ดาเมจ ×2.6 + หยุดบอสสมบูรณ์ 100% ข้ามตาบอสทันที! (กันสแปมซ้ำ 1 ตา • 110 MP • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },

  // ===== 💚 สายซัพพอร์ต / ฮีล / บัฟ (6 ขั้น) =====
  shield: {
    key: "shield",
    emoji: "🛡️",
    name: "เกราะเวท",
    shortLabel: "เกราะเวท",
    category: "ซัพพอร์ต",
    tier: "basic",
    prereq: null,
    noMiscast: true,
    price: 0,
    mpCost: -35,
    cooldown: 0,
    style: ButtonStyle.Success,
    desc: "ลดดาเมจ 55% รอบหน้า + ฟื้น MP +35",
    pvpCost: -30,
    pvpDesc: "กางเกราะลดดาเมจ 50% + ฟื้นแรง +30",
  },
  mana_surge: {
    key: "mana_surge",
    emoji: "💠",
    name: "ธารามานา (Mana Surge)",
    shortLabel: "ธารามานา",
    category: "ซัพพอร์ต",
    tier: "mid",
    prereq: "shield",
    noMiscast: true,
    price: 900,
    mpCost: -100,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "ฟื้นมานาตัวเองเต็มพิกัด +100 MP ทันที! (ไม่ร่ายพลาด • CD 3)",
    pvpCost: -100,
    pvpDesc: "ฟื้นแรงเวท/มานาเต็มหลอด +100 แรง! (ไม่ร่ายพลาด)",
  },
  heal: {
    key: "heal",
    emoji: "💚",
    name: "ฟื้นฟูบาดแผล",
    shortLabel: "ฟื้นฟู",
    category: "ซัพพอร์ต",
    tier: "basic",
    prereq: null,
    noMiscast: true,
    price: 0,
    mpCost: 15,
    cooldown: 0,
    style: ButtonStyle.Success,
    desc: "ฮีลเลือดตัวเอง +35% Max HP",
    pvpCost: 20,
    pvpDesc: "ฮีลเลือดตัวเอง +25 HP",
  },
  patronum: {
    key: "patronum",
    emoji: "🦌",
    name: "คาถาผู้พิทักษ์",
    shortLabel: "ผู้พิทักษ์",
    category: "ซัพพอร์ต",
    tier: "mid",
    prereq: "heal",
    price: 500,
    mpCost: -25,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "ฮีล +20% HP + ฟื้น MP +25 + เสริมพลังตีรอบหน้า +35% (CD 3)",
    pvpCost: -20,
    pvpDesc: "ล้างดีบัฟ + ฮีล 15 HP + ฟื้นแรง +20",
  },
  party_heal: {
    key: "party_heal",
    emoji: "✨",
    name: "แสงฟื้นฟูหมู่",
    shortLabel: "ฮีลหมู่",
    category: "ซัพพอร์ต",
    tier: "mid",
    prereq: "patronum",
    price: 800,
    mpCost: 30,
    cooldown: 2,
    style: ButtonStyle.Success,
    desc: "ฮีลเพื่อนทั้งตี้ทุกคน +28% HP! (ลงเดี่ยวฮีลตัวเอง +45% • CD 2)",
    pvpCost: 25,
    pvpDesc: "ฮีลเลือด +32 HP + ล้างไฟไหม้/เลือดออก",
  },
  party_shield: {
    key: "party_shield",
    emoji: "🏰",
    name: "ม่านพลังฮอกวอตส์",
    shortLabel: "เกราะหมู่",
    category: "ซัพพอร์ต",
    tier: "high",
    prereq: "party_heal",
    price: 1300,
    mpCost: 25,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "กางเกราะ -55% ให้เพื่อนทั้งตี้ทุกคนพร้อมกัน! (CD 3)",
    pvpCost: 20,
    pvpDesc: "กางเกราะ -50% + ฮีล 15 HP + ฟื้นแรง +15",
  },
  phoenix_song: {
    key: "phoenix_song",
    emoji: "🐦",
    name: "บทเพลงฟีนิกซ์",
    shortLabel: "เพลงฟีนิกซ์",
    category: "ซัพพอร์ต",
    tier: "master",
    prereq: "party_shield",
    price: 30000,
    mpCost: 35,
    cooldown: 4,
    style: ButtonStyle.Success,
    desc: "ฮีลทั้งตี้ +35% HP + กางเกราะ + เสริมพลังตี +35% ทุกคน! (CD 4)",
    pvpCost: 25,
    pvpDesc: "ล้างดีบัฟ + ฮีล +35 HP + กางเกราะ + คริ 100% รอบหน้า!",
  },
  phoenix_nova: {
    key: "phoenix_nova",
    emoji: "🌞",
    name: "สุริยันพิพากษาฟีนิกซ์",
    shortLabel: "สุริยันฟีนิกซ์",
    category: "ซัพพอร์ต",
    tier: "master",
    prereq: "phoenix_song",
    dungeonOnly: true,
    price: 30000,
    mpCost: 95,
    cooldown: 2,
    style: ButtonStyle.Success,
    desc: "ระเบิดเพลิง ×3.4 + เผา 3 ตา + ฮีลทั้งตี้ +30% HP + กางเกราะหมู่! (95 MP • CD 2 • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },

  // ===== 💀 สายศาสตร์มืด (6 ขั้น) =====
  dark_bolt: {
    key: "dark_bolt",
    emoji: "🌑",
    name: "ศรความมืด",
    shortLabel: "ศรความมืด",
    category: "ศาสตร์มืด",
    tier: "basic",
    prereq: null,
    price: 450,
    mpCost: 8,
    cooldown: 0,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.45 แต่ใช้มานาน้อยมาก (สุทธิเพียง -8 MP!)",
    pvpCost: 15,
    pvpDesc: "18–25 ดาเมจ (ใช้แรงน้อยมากแค่ 15!)",
  },
  curse_weak: {
    key: "curse_weak",
    emoji: "🕸️",
    name: "คำสาปกัดกร่อน",
    shortLabel: "กัดกร่อน",
    category: "ศาสตร์มืด",
    tier: "mid",
    prereq: "dark_bolt",
    price: 950,
    mpCost: 22,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×1.35 + พิษ 2 เทิร์น + อ่อนแรง -30% + เปราะ +20%! (CD 2)",
    pvpCost: 30,
    pvpDesc: "16–22 ดาเมจ + อ่อนแรง 2 เทิร์น + ไฟไหม้/เลือดออก",
  },
  life_drain: {
    key: "life_drain",
    emoji: "🩸",
    name: "ดูดพลังชีวิต",
    shortLabel: "ดูดเลือด",
    category: "ศาสตร์มืด",
    tier: "mid",
    prereq: "curse_weak",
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
    tier: "high",
    prereq: "life_drain",
    darkBacklash: true,
    price: 2800,
    mpCost: 45,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "สุดยอดคาถาต้องห้าม ดาเมจ ×2.75 + เผารุนแรง 3 เทิร์น! (CD 2)",
    pvpCost: 45,
    pvpDesc: "36–46 ดาเมจทะลุเกราะ + เผา -9/เทิร์น (2 เทิร์น)",
  },
  crucio_mastery: {
    key: "crucio_mastery",
    emoji: "💀",
    name: "กรีดแทงขั้นสุด",
    shortLabel: "กรีดแทงสุด",
    category: "ศาสตร์มืด",
    tier: "master",
    prereq: "fiendfyre",
    darkBacklash: true,
    price: 30000,
    mpCost: 40,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "ดาเมจ ×2.9 + เลือดออก 3 เทิร์น + โอกาส 40% ชะงักข้ามเทิร์น! (CD 3)",
    pvpCost: 48,
    pvpDesc: "38–48 ดาเมจทะลุเกราะ + เลือดออก 2 เทิร์น!",
  },
  avada_mastery: {
    key: "avada_mastery",
    emoji: "☠️",
    name: "คำสาปพิฆาตต้องห้าม",
    shortLabel: "พิฆาตต้องห้าม",
    category: "ศาสตร์มืด",
    tier: "master",
    prereq: "crucio_mastery",
    darkBacklash: true,
    price: 30000,
    mpCost: 55,
    cooldown: 4,
    style: ButtonStyle.Danger,
    desc: "สกิลระดับต้องห้ามสูงสุด ดาเมจทำลายล้าง ×3.8 + คริ +25%! (CD 4)",
    pvpCost: 55,
    pvpDesc: "46–56 ดาเมจทะลุเกราะ 100%!",
  },
  abyss_rend: {
    key: "abyss_rend",
    emoji: "🩸",
    name: "คำสาปสูบวิญญาณอเวจี",
    shortLabel: "สูบวิญญาณ",
    category: "ศาสตร์มืด",
    tier: "master",
    prereq: "avada_mastery",
    dungeonOnly: true,
    darkBacklash: true,
    price: 30000,
    mpCost: 120,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "มหาคำสาป! ดาเมจ ×4.8 เจาะเกราะ 100% + ตัดดูดเลือดบอส -80% + ดูดเลือด 35%! (120 MP • CD 2 • เฉพาะดันเจี้ยน)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น (ห้ามใช้ใน PvP)",
  },

  // ===== 🌟 4 มหาคาถาขั้นกว่า (เฉพาะสายเฉพาะทางเท่านั้น — 1 คนเลือกได้ 1 สาย!) =====
  spec_supernova: {
    key: "spec_supernova",
    emoji: "🌋",
    name: "มหาสุริยันทลายโลก (Supernova)",
    shortLabel: "สุริยันทลายโลก",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    dungeonOnly: true,
    price: 0,
    mpCost: 160,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🌟 [เฉพาะสายทำลายล้าง] ระเบิดสุริยัน ×7.2 ทะลุ & ทำลายเกราะบอส + คริ +35% + เผา 3 ตา! (160 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_time_shatter: {
    key: "spec_time_shatter",
    emoji: "⏳",
    name: "ล้างกาลสลายอาคม (Temporal Shatter)",
    shortLabel: "ล้างกาลอาคม",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    dungeonOnly: true,
    price: 0,
    mpCost: 110,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "🌟 [เฉพาะสายคุมเกม] ×3.6 ดาเมจ + **สลายเกราะเวท & กระจกสะท้อนสกิล 100% ของบอสทันที!** + ปิดผนึกสกิล & อ่อนแรงบอส! (110 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_merlin_sanctuary: {
    key: "spec_merlin_sanctuary",
    emoji: "🌟",
    name: "พรอมตะแห่งเมอร์ลิน (Merlin Sanctuary)",
    shortLabel: "พรเมอร์ลิน",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    dungeonOnly: true,
    noMiscast: true,
    price: 0,
    mpCost: 120,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "🌟 [เฉพาะสายซัพพอร์ต] ฮีลทั้งตี้ +50% HP + เกราะหมู่ + **ชุบเพื่อนหมดสติสูงสุด 2 คนฟรี!** + ล้างผนึกสกิล & เติม +25 MP ทุกคน! (120 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_soul_eclipse: {
    key: "spec_soul_eclipse",
    emoji: "☠️",
    name: "คำสาปกลืนวิญญาณต้องห้าม (Soul Eclipse)",
    shortLabel: "กลืนวิญญาณ",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    dungeonOnly: true,
    price: 0,
    mpCost: 150,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🌟 [เฉพาะสายศาสตร์มืด] ดาเมจ ×5.2 (ยิ่งบอสเลือดน้อยยิ่งแรงสูงสุด +60%!) ทะลุเกราะ + ตัดฮีลบอส -100% (3 ตา) + ดูดเลือด 40%! (150 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },

  // ===== 🌿 16 คาถาสายย่อยเฉพาะทาง (4 สายหลัก × 2 สายย่อย × 2 ท่า = 16 ท่าใหม่ • รวม 20 ท่าเฉพาะทาง!) =====
  // --- 🔥 สายทำลายล้าง • สายย่อย 1A: เพลิงผลาญ (Inferno) ---
  spec_dest_inferno_wave: {
    key: "spec_dest_inferno_wave",
    emoji: "🔥",
    name: "คลื่นอัคคีนรก (Inferno Wave)",
    shortLabel: "อัคคีนรก",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_inferno",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 65,
    cooldown: 1,
    style: ButtonStyle.Danger,
    desc: "🔥 [ย่อย: เพลิงผลาญ] ×3.2 ดาเมจ + เผา 4 ตา *(ถ้าบอสติดไฟอยู่แล้ว จุดระเบิดแรงเพิ่ม +40%!)* (65 MP • CD 1)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_solar_flare: {
    key: "spec_dest_solar_flare",
    emoji: "☀️",
    name: "แสงสุริยันเผาเกราะ (Solar Flare)",
    shortLabel: "สุริยันเผาเกราะ",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_inferno",
    prereq: "spec_dest_inferno_wave",
    dungeonOnly: true,
    price: 250000,
    mpCost: 110,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "☀️ [ย่อย: เพลิงผลาญ] ×5.0 ดาเมจ + **ทำลายเกราะเวทบอส 100%** + เปราะ +20% (3 ตา) + เผา 3 ตา! (110 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_magma_eruption: {
    key: "spec_dest_magma_eruption",
    emoji: "🌋",
    name: "ภูเขาไฟระเบิดปฐพี (Magma Eruption)",
    shortLabel: "ภูเขาไฟระเบิด",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_inferno",
    prereq: "spec_dest_solar_flare",
    dungeonOnly: true,
    price: 380000,
    mpCost: 125,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "🌋 [ย่อย: เพลิงผลาญ] ×5.8 ดาเมจ + เผา 5 ตา + เปราะ 4 ตา *(บอสติดไฟอยู่แล้วแรงเพิ่ม +30%!)* (125 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_phoenix_cataclysm: {
    key: "spec_dest_phoenix_cataclysm",
    emoji: "🔥",
    name: "เพลิงจักรพรรดิเผาฟ้า (Phoenix Cataclysm)",
    shortLabel: "เพลิงเผาฟ้า",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_inferno",
    prereq: "spec_dest_magma_eruption",
    dungeonOnly: true,
    price: 550000,
    mpCost: 170,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🔥👑 [ย่อย: เพลิงผลาญ] ×8.0 ดาเมจ + ทำลายเกราะเวท 100% + เผา 5 ตา + ฮีลตัวเอง +25% HP & กางเกราะ! (170 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  // --- 🔥 สายทำลายล้าง • สายย่อย 1B: อัสนีคริติคอล (Storm Crit) ---
  spec_dest_thunder_spear: {
    key: "spec_dest_thunder_spear",
    emoji: "⚡",
    name: "หอกสายฟ้าทะลวง (Thunder Spear)",
    shortLabel: "หอกสายฟ้า",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_storm",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 70,
    cooldown: 1,
    style: ButtonStyle.Danger,
    desc: "⚡ [ย่อย: อัสนีคริ] ×3.4 ดาเมจ + **เจาะเกราะ 100%** + คริติคอล +45%! (70 MP • CD 1)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_starfall: {
    key: "spec_dest_starfall",
    emoji: "🌠",
    name: "ดาราพิพากษา (Starfall Judgment)",
    shortLabel: "ดาราพิพากษา",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_storm",
    prereq: "spec_dest_thunder_spear",
    dungeonOnly: true,
    price: 250000,
    mpCost: 130,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🌠 [ย่อย: อัสนีคริ] ×5.8 ดาเมจ + **การันตีคริติคอล 100%** + เสริมพลังตาหน้า +35%! (130 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_railgun_bolt: {
    key: "spec_dest_railgun_bolt",
    emoji: "⚡",
    name: "อัสนีทลายมิติ (Dimension Railgun)",
    shortLabel: "อัสนีทลายมิติ",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_storm",
    prereq: "spec_dest_starfall",
    dungeonOnly: true,
    price: 380000,
    mpCost: 120,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "⚡💥 [ย่อย: อัสนีคริ] ×5.4 ดาเมจ เจาะเกราะ 100% + คริ +60% + **ฟื้น +40 MP!** (120 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dest_zeus_wrath: {
    key: "spec_dest_zeus_wrath",
    emoji: "🌩️",
    name: "ทัณฑ์เทพอัสนีพิพากษา (Zeus Wrath)",
    shortLabel: "ทัณฑ์เทพอัสนี",
    category: "ทำลายล้าง",
    tier: "master",
    specialtyOnly: "destruction",
    subBranch: "dest_storm",
    prereq: "spec_dest_railgun_bolt",
    dungeonOnly: true,
    price: 550000,
    mpCost: 175,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🌩️👑 [ย่อย: อัสนีคริ] ×8.4 ดาเมจ เจาะเกราะ 100% + **การันตีคริ 100% + ตาหน้าคริ 100% อีกครั้ง!!** (175 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },

  // --- 🧊 สายคุมเกม • สายย่อย 2A: เหมันต์แช่แข็ง (Frost Lock) ---
  spec_ctrl_glacial_prison: {
    key: "spec_ctrl_glacial_prison",
    emoji: "❄️",
    name: "คุกน้ำแข็งนิรันดร์ (Glacial Prison)",
    shortLabel: "คุกน้ำแข็ง",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_frost",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 65,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "❄️ [ย่อย: เหมันต์] ×2.6 ดาเมจ + **แช่แข็งบอสโอกาส 95%** + อ่อนแรง 2 ตา! (65 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_blizzard_seal: {
    key: "spec_ctrl_blizzard_seal",
    emoji: "🌨️",
    name: "พายุหิมะสะกดบอส (Blizzard Seal)",
    shortLabel: "พายุสะกดบอส",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_frost",
    prereq: "spec_ctrl_glacial_prison",
    dungeonOnly: true,
    price: 250000,
    mpCost: 100,
    cooldown: 3,
    style: ButtonStyle.Primary,
    desc: "🌨️ [ย่อย: เหมันต์] ×3.8 ดาเมจ + สับสน 3 ตา + อ่อนแรง 3 ตา + เปราะ +20% (3 ตา)! (100 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_absolute_zero: {
    key: "spec_ctrl_absolute_zero",
    emoji: "🧊",
    name: "ศูนย์องศาสัมบูรณ์ (Absolute Zero)",
    shortLabel: "ศูนย์องศา",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_frost",
    prereq: "spec_ctrl_blizzard_seal",
    dungeonOnly: true,
    price: 380000,
    mpCost: 115,
    cooldown: 3,
    style: ButtonStyle.Primary,
    desc: "🧊❄️ [ย่อย: เหมันต์] ×4.6 ดาเมจ + **แช่แข็งบอส 100%** + เปราะ 4 ตา + อ่อนแรง 3 ตา! (115 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_ice_age: {
    key: "spec_ctrl_ice_age",
    emoji: "🏔️",
    name: "ยุคน้ำแข็งนิรันดร์ (Eternal Ice Age)",
    shortLabel: "ยุคน้ำแข็ง",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_frost",
    prereq: "spec_ctrl_absolute_zero",
    dungeonOnly: true,
    price: 550000,
    mpCost: 150,
    cooldown: 4,
    style: ButtonStyle.Primary,
    desc: "🏔️👑 [ย่อย: เหมันต์] ×6.2 ดาเมจ + **หยุดบอสข้ามเทิร์น 100%** + สับสน 3 ตา + อ่อนแรง 4 ตา + เกราะหมู่! (150 MP • CD 4)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  // --- 🧊 สายคุมเกม • สายย่อย 2B: มิติกาลลบล้าง (Chrono Nullify) ---
  spec_ctrl_mirror_break: {
    key: "spec_ctrl_mirror_break",
    emoji: "🪞",
    name: "ค้อนสลายกระจกเวท (Mirror Breaker)",
    shortLabel: "สลายกระจกเวท",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_chrono",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 55,
    cooldown: 1,
    style: ButtonStyle.Primary,
    desc: "🪞 [ย่อย: มิติกาล] **ทะลุ & ทุบกระจกสะท้อนสกิล 100% + เกราะบอสแตกทันที!** + ×2.4 ดาเมจ + ฟื้น +25 MP! (55 MP • CD 1)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_chrono_rewind: {
    key: "spec_ctrl_chrono_rewind",
    emoji: "🕰️",
    name: "ย้อนเวลาคืนสติ (Chrono Rewind)",
    shortLabel: "ย้อนเวลาคืนสติ",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_chrono",
    prereq: "spec_ctrl_mirror_break",
    dungeonOnly: true,
    noMiscast: true,
    price: 250000,
    mpCost: 90,
    cooldown: 3,
    style: ButtonStyle.Primary,
    desc: "🕰️ [ย่อย: มิติกาล] **ล้างขัดเทิร์น & ผนึกสกิลทั้งทีม + ลดคูลดาวน์สกิลทุกคน -1 ตา + ปิดผนึกสกิลบอส 1 ตา!** (90 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_void_dispel: {
    key: "spec_ctrl_void_dispel",
    emoji: "🌀",
    name: "ลบล้างอาคมบอสสมบูรณ์ (Void Dispel)",
    shortLabel: "ลบล้างอาคมบอส",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_chrono",
    prereq: "spec_ctrl_chrono_rewind",
    dungeonOnly: true,
    price: 380000,
    mpCost: 105,
    cooldown: 2,
    style: ButtonStyle.Primary,
    desc: "🌀💥 [ย่อย: มิติกาล] **ทะลุ & สลายกระจกสะท้อน 100% + เกราะบอส** + ปิดผนึกสกิลบอส 2 ตา + ×4.2 ดาเมจ! (105 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_ctrl_time_dominion: {
    key: "spec_ctrl_time_dominion",
    emoji: "⏳",
    name: "อาณาจักรกาลเวลา (Time Dominion)",
    shortLabel: "อาณาจักรกาล",
    category: "คุมเกม",
    tier: "master",
    specialtyOnly: "control",
    subBranch: "ctrl_chrono",
    prereq: "spec_ctrl_void_dispel",
    dungeonOnly: true,
    noMiscast: true,
    price: 550000,
    mpCost: 140,
    cooldown: 4,
    style: ButtonStyle.Primary,
    desc: "⏳👑 [ย่อย: มิติกาล] **ล้างขัดเทิร์น/ผนึกทั้งทีม + ลด CD ทุกคน -2 ตา + เติม +40 MP ทั้งทีม + ปิดผนึกบอส 2 ตา!** (140 MP • CD 4)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },

  // --- 🛡️ สายซัพพอร์ต • สายย่อย 3A: นักบุญฟื้นคืนชีพ (Holy Healer) ---
  spec_sup_divine_mend: {
    key: "spec_sup_divine_mend",
    emoji: "💚",
    name: "แสงเทพฟื้นชีวิต (Divine Mend)",
    shortLabel: "แสงเทพฟื้นชีวิต",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_holy",
    prereq: null,
    dungeonOnly: true,
    noMiscast: true,
    price: 120000,
    mpCost: 55,
    cooldown: 1,
    style: ButtonStyle.Success,
    desc: "💚 [ย่อย: นักบุญ] ฮีลฝั่งผู้เล่นทุกคน **+40% HP** (×1.35 พาสซีฟ!) + ล้างขัดเทิร์น & ผนึกสกิลทุกคน! (55 MP • CD 1)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_phoenix_rebirth: {
    key: "spec_sup_phoenix_rebirth",
    emoji: "🪶",
    name: "อัญเชิญฟีนิกซ์คืนชีพหมู่ (Phoenix Rebirth)",
    shortLabel: "ฟีนิกซ์คืนชีพ",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_holy",
    prereq: "spec_sup_divine_mend",
    dungeonOnly: true,
    noMiscast: true,
    price: 250000,
    mpCost: 110,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "🪶 [ย่อย: นักบุญ] **ชุบเพื่อนที่หมดสติทั้งหมดในตี้ (ทุกคน!)** กลับมาเลือด 55% HP + กางเกราะให้ทั้งทีม! (110 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_holy_grace: {
    key: "spec_sup_holy_grace",
    emoji: "✨",
    name: "พรแห่งแสงบริสุทธิ์ (Holy Grace)",
    shortLabel: "พรแสงบริสุทธิ์",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_holy",
    prereq: "spec_sup_phoenix_rebirth",
    dungeonOnly: true,
    noMiscast: true,
    price: 380000,
    mpCost: 95,
    cooldown: 2,
    style: ButtonStyle.Success,
    desc: "✨💚 [ย่อย: นักบุญ] ฮีลฝั่งผู้เล่น **+65% HP** (×1.35 พาสซีฟ!) + กางเกราะหมู่ + ล้างขัดเทิร์น/ผนึก + เติม +35 MP! (95 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_immortal_vow: {
    key: "spec_sup_immortal_vow",
    emoji: "🕊️",
    name: "คำปฏิญาณอมตะ (Immortal Vow)",
    shortLabel: "ปฏิญาณอมตะ",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_holy",
    prereq: "spec_sup_holy_grace",
    dungeonOnly: true,
    noMiscast: true,
    price: 550000,
    mpCost: 145,
    cooldown: 4,
    style: ButtonStyle.Success,
    desc: "🕊️👑 [ย่อย: นักบุญ] **ชุบคนตายทั้งหมดเต็ม 100% HP + ฮีลฝั่งผู้เล่นทุกคนเต็ม 100% HP + เกราะหมู่ + ล้างทุกดีบัฟ!** (145 MP • CD 4)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  // --- 🛡️ สายซัพพอร์ต • สายย่อย 3B: ปราการบัฟทีม (Aegis Enchanter) ---
  spec_sup_mana_fountain: {
    key: "spec_sup_mana_fountain",
    emoji: "💧",
    name: "น้ำพุเวทมนตร์หมู่ (Mana Fountain)",
    shortLabel: "น้ำพุเวทหมู่",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_aegis",
    prereq: null,
    dungeonOnly: true,
    noMiscast: true,
    price: 120000,
    mpCost: 0,
    cooldown: 2,
    style: ButtonStyle.Success,
    desc: "💧 [ย่อย: ปราการ] **เติมมานา +80 MP ให้ฝั่งผู้เล่นทุกคน** + กางเกราะหมู่ -55%! (0 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_mind_aegis: {
    key: "spec_sup_mind_aegis",
    emoji: "🕯️",
    name: "ม่านคุ้มครองจิตใจ (Mind Aegis)",
    shortLabel: "ม่านคุ้มครองจิต",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_aegis",
    prereq: "spec_sup_mana_fountain",
    dungeonOnly: true,
    noMiscast: true,
    price: 250000,
    mpCost: 95,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "🕯️ [ย่อย: ปราการ] กางเกราะหมู่ + บัฟตีแรง +35% + **กันโดนดึงเข้าฝั่งบอส & กันขัดเทิร์น 2 ตา ให้ทั้งทีม!!** (95 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_war_banner: {
    key: "spec_sup_war_banner",
    emoji: "🚩",
    name: "ธงศึกมหาจอมเวท (Grand War Banner)",
    shortLabel: "ธงศึกจอมเวท",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_aegis",
    prereq: "spec_sup_mind_aegis",
    dungeonOnly: true,
    noMiscast: true,
    price: 380000,
    mpCost: 90,
    cooldown: 3,
    style: ButtonStyle.Success,
    desc: "🚩🔥 [ย่อย: ปราการ] **บัฟตีแรง +35% + การันตีคริ 100% ตาหน้า + เกราะหมู่ ให้ฝั่งผู้เล่นทุกคน!!** (90 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_sup_citadel_blessing: {
    key: "spec_sup_citadel_blessing",
    emoji: "🏰",
    name: "ป้อมปราการเทพพิทักษ์ (Citadel Blessing)",
    shortLabel: "ป้อมเทพพิทักษ์",
    category: "ซัพพอร์ต",
    tier: "master",
    specialtyOnly: "support",
    subBranch: "sup_aegis",
    prereq: "spec_sup_war_banner",
    dungeonOnly: true,
    noMiscast: true,
    price: 550000,
    mpCost: 135,
    cooldown: 4,
    style: ButtonStyle.Success,
    desc: "🏰👑 [ย่อย: ปราการ] **เติม +100 MP ทั้งทีม + เกราะ + ตีแรง +35% + กันครอบงำจิต & กันขัดเทิร์น 3 ตาทุกคน!!** (135 MP • CD 4)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },

  // --- 🌑 สายศาสตร์มืด • สายย่อย 4A: แวมไพร์สูบโลหิต (Blood Reaper) ---
  spec_dark_crimson_pact: {
    key: "spec_dark_crimson_pact",
    emoji: "🩸",
    name: "พันธสัญญาโลหิต (Crimson Pact)",
    shortLabel: "สัญญาโลหิต",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_blood",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 65,
    cooldown: 1,
    style: ButtonStyle.Danger,
    desc: "🩸 [ย่อย: สูบโลหิต] ×3.3 ดาเมจ เจาะเกราะ 100% + เลือดออก 4 ตา + **ดูดเลือด 55%!** (65 MP • CD 1)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_blood_feast: {
    key: "spec_dark_blood_feast",
    emoji: "🧛",
    name: "งานเลี้ยงโลหิตอเวจี (Blood Feast)",
    shortLabel: "งานเลี้ยงโลหิต",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_blood",
    prereq: "spec_dark_crimson_pact",
    dungeonOnly: true,
    price: 250000,
    mpCost: 115,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🧛 [ย่อย: สูบโลหิต] ×4.8 ดาเมจ + **ดูดเลือดฮีลฝั่งผู้เล่นทุกคน +25% HP** + ตัดฮีลบอส -90% (3 ตา)! (115 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_vampiric_nova: {
    key: "spec_dark_vampiric_nova",
    emoji: "🩸",
    name: "โนวาโลหิตกลืนกิน (Vampiric Nova)",
    shortLabel: "โนวาโลหิต",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_blood",
    prereq: "spec_dark_blood_feast",
    dungeonOnly: true,
    price: 380000,
    mpCost: 120,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "🩸🌋 [ย่อย: สูบโลหิต] ×5.5 ดาเมจ เจาะเกราะ 100% + เลือดออก 5 ตา + **ดูดเลือด 65% & ฮีลทีม +20% HP!** (120 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_immortal_drain: {
    key: "spec_dark_immortal_drain",
    emoji: "🦇",
    name: "ราชันย์แวมไพร์อมตะ (Immortal Drain)",
    shortLabel: "แวมไพร์อมตะ",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_blood",
    prereq: "spec_dark_vampiric_nova",
    dungeonOnly: true,
    price: 550000,
    mpCost: 160,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🦇👑 [ย่อย: สูบโลหิต] ×7.4 ดาเมจ เจาะเกราะ 100% + **ฟื้นเลือดตัวเองเต็ม 100% + ฮีลทีม +35% + ตัดฮีล 100% (4 ตา)!** (160 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  // --- 🌑 สายศาสตร์มืด • สายย่อย 4B: คำสาปพิฆาตต้องห้าม (Forbidden Hex) ---
  spec_dark_plague_hex: {
    key: "spec_dark_plague_hex",
    emoji: "☠️",
    name: "คำสาปกาฬโรคต้องห้าม (Plague Hex)",
    shortLabel: "คำสาปกาฬโรค",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_curse",
    prereq: null,
    dungeonOnly: true,
    price: 120000,
    mpCost: 65,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "☠️ [ย่อย: คำสาปพิฆาต] ×3.0 ดาเมจ + **ยัด 4 ดีบัฟรวด (เผา + เลือดออก + พิษ + เปราะ 3 ตา)!!** (65 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_oblivion: {
    key: "spec_dark_oblivion",
    emoji: "🕳️",
    name: "ห้วงอเวจีดับสูญ (Abyssal Oblivion)",
    shortLabel: "ห้วงอเวจีดับสูญ",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_curse",
    prereq: "spec_dark_plague_hex",
    dungeonOnly: true,
    price: 250000,
    mpCost: 140,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🕳️ [ย่อย: คำสาปพิฆาต] ×6.0 ดาเมจ เจาะเกราะ 100% + **แรงเพิ่ม +15% ต่อทุกดีบัฟบนบอส (สูงสุด +90%!)** + ตัดฮีล 100%! (140 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_soul_shackle: {
    key: "spec_dark_soul_shackle",
    emoji: "⛓️",
    name: "โซ่ตรวนกลืนวิญญาณ (Soul Shackle)",
    shortLabel: "โซ่กลืนวิญญาณ",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_curse",
    prereq: "spec_dark_oblivion",
    dungeonOnly: true,
    price: 380000,
    mpCost: 120,
    cooldown: 2,
    style: ButtonStyle.Danger,
    desc: "⛓️☠️ [ย่อย: คำสาปพิฆาต] ×5.2 ดาเมจ เจาะเกราะ + **ยัด 5 ดีบัฟ (เผา/เลือดออก/พิษ/เปราะ/อ่อนแรง 4 ตา) + ตัดฮีล 100%!** (120 MP • CD 2)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
  spec_dark_doomsday: {
    key: "spec_dark_doomsday",
    emoji: "🌑",
    name: "วันพิพากษาต้องห้าม (Forbidden Doomsday)",
    shortLabel: "วันพิพากษา",
    category: "ศาสตร์มืด",
    tier: "master",
    specialtyOnly: "dark",
    subBranch: "dark_curse",
    prereq: "spec_dark_soul_shackle",
    dungeonOnly: true,
    price: 550000,
    mpCost: 175,
    cooldown: 3,
    style: ButtonStyle.Danger,
    desc: "🌑👑 [ย่อย: คำสาปพิฆาต] ×7.8 ดาเมจ ทำลายเกราะ 100% + **ประหารเลือดบอส +50% & แรงตามดีบัฟ +72% + ตัดฮีล 100% (4 ตา)!** (175 MP • CD 3)",
    pvpCost: 0,
    pvpDesc: "⛔ เฉพาะลงดันเจี้ยนเท่านั้น",
  },
};

const SPEC_MIN_LEVEL = 25;
const SPEC_MIN_FLOOR = 20;
const SPEC_MIN_CAT_SKILLS = 5;
const SPEC_MIN_CAT_MASTER = 1;
const SPEC_ENTRY_COST = 500000;
const SPEC_SWITCH_COST = 500000; // เปลี่ยนสายเสีย 500,000 G + ลด -10 Lv. + ลบคาถาขั้นกว่าสายเดิมถาวร!
const SPEC_SWITCH_LEVEL_PENALTY = 10;

// ===== ⬆️ ระบบอัปเกรดคาถาเฉพาะทางเป็นขั้นกว่า (+1 ถึง +5 MAX!) =====
const SKILL_UPGRADE_MAX = 5;
const SKILL_UPGRADE_TIERS = [
  { level: 0, label: "พื้นฐาน", cost: 0, powerMult: 1.0, mpDiscount: 0, critBonus: 0, cdReduce: 0 },
  { level: 1, label: "ขั้นกว่า I (+1)", cost: 150000, powerMult: 1.15, mpDiscount: 5, critBonus: 0, cdReduce: 0 },
  { level: 2, label: "ขั้นกว่า II (+2)", cost: 250000, powerMult: 1.3, mpDiscount: 10, critBonus: 0.05, cdReduce: 0 },
  { level: 3, label: "ขั้นกว่า III (+3)", cost: 400000, powerMult: 1.5, mpDiscount: 15, critBonus: 0.1, cdReduce: 0 },
  { level: 4, label: "ขั้นกว่า IV (+4)", cost: 650000, powerMult: 1.75, mpDiscount: 20, critBonus: 0.15, cdReduce: 0 },
  { level: 5, label: "👑 ขั้นเทพสูงสุด (+5)", cost: 1000000, powerMult: 2.1, mpDiscount: 25, critBonus: 0.2, cdReduce: 1 },
];

function getSkillUpgradeInfo(level = 0) {
  const lv = Math.max(0, Math.min(SKILL_UPGRADE_MAX, Math.floor(Number(level) || 0)));
  return SKILL_UPGRADE_TIERS[lv] || SKILL_UPGRADE_TIERS[0];
}

function getEffectiveSkillMpCost(skill, upgradeLevel = 0) {
  if (!skill) return 0;
  if (skill.mpCost <= 0) return skill.mpCost;
  const upg = getSkillUpgradeInfo(upgradeLevel);
  return Math.max(10, skill.mpCost - upg.mpDiscount);
}

const SPECIALTY_PATHS = {
  destruction: {
    key: "destruction",
    emoji: "🔥",
    title: "ปรมาจารย์อัคคีทลายฟ้า",
    shortLabel: "สายทำลายล้าง",
    category: "ทำลายล้าง",
    ultimateKey: "spec_supernova",
    color: 0xe74c3c,
    passiveDesc: "คาถาสายทำลายล้างทุกท่า **ตีแรงขึ้น +25%** และ **คริติคอล +10%** (ในดันเจี้ยน)",
    subBranches: [
      {
        key: "dest_inferno",
        emoji: "🔥",
        name: "สายย่อยเพลิงผลาญ (Inferno Burn)",
        desc: "เน้นไฟไหม้แรง จุดระเบิดซ้ำ และทำลายเกราะเวทบอส 100%",
        skills: [
          "spec_dest_inferno_wave",
          "spec_dest_solar_flare",
          "spec_dest_magma_eruption",
          "spec_dest_phoenix_cataclysm",
        ],
      },
      {
        key: "dest_storm",
        emoji: "⚡",
        name: "สายย่อยอัสนีคริติคอล (Storm Crit)",
        desc: "เน้นเจาะเกราะ 100% คริพุ่งสูง และการันตีคริ 100%",
        skills: [
          "spec_dest_thunder_spear",
          "spec_dest_starfall",
          "spec_dest_railgun_bolt",
          "spec_dest_zeus_wrath",
        ],
      },
    ],
  },
  control: {
    key: "control",
    emoji: "🧊",
    title: "ปรมาจารย์กาลเวลา",
    shortLabel: "สายคุมเกม",
    category: "คุมเกม",
    ultimateKey: "spec_time_shatter",
    color: 0x3498db,
    passiveDesc: "สกิลคุมเกม **ติดสถานะง่ายขึ้น +25%** และ **ลดคูลดาวน์สายคุมเกม -1 เทิร์น** (ต่ำสุด 1)",
    subBranches: [
      {
        key: "ctrl_frost",
        emoji: "❄️",
        name: "สายย่อยเหมันต์แช่แข็ง (Frost Lock)",
        desc: "เน้นแช่แข็งบอสโอกาส 95%–100% + หยุดเทิร์นบอสต่อเนื่อง",
        skills: [
          "spec_ctrl_glacial_prison",
          "spec_ctrl_blizzard_seal",
          "spec_ctrl_absolute_zero",
          "spec_ctrl_ice_age",
        ],
      },
      {
        key: "ctrl_chrono",
        emoji: "🕰️",
        name: "สายย่อยมิติกาลลบล้าง (Chrono Nullify)",
        desc: "เน้นทุบกระจกสะท้อนสกิล 100% + ล้างขัดเทิร์น & ลด CD ทั้งทีม",
        skills: [
          "spec_ctrl_mirror_break",
          "spec_ctrl_chrono_rewind",
          "spec_ctrl_void_dispel",
          "spec_ctrl_time_dominion",
        ],
      },
    ],
  },
  support: {
    key: "support",
    emoji: "🛡️",
    title: "มหาผู้พิทักษ์ฮอกวอตส์",
    shortLabel: "สายซัพพอร์ต",
    category: "ซัพพอร์ต",
    ultimateKey: "spec_merlin_sanctuary",
    color: 0x2ecc71,
    passiveDesc: "สกิลฮีลทุกท่า **แรงขึ้น +35%** และ **เติม +15 MP ให้เพื่อนทั้งตี้** เมื่อใช้สกิลซัพพอร์ต",
    subBranches: [
      {
        key: "sup_holy",
        emoji: "💚",
        name: "สายย่อยนักบุญคืนชีพ (Holy Healer)",
        desc: "เน้นฮีลแรง ล้างดีบัฟ และชุบชีวิตเพื่อนที่ตายหมดทั้งตี้ 100%!",
        skills: [
          "spec_sup_divine_mend",
          "spec_sup_phoenix_rebirth",
          "spec_sup_holy_grace",
          "spec_sup_immortal_vow",
        ],
      },
      {
        key: "sup_aegis",
        emoji: "🕯️",
        name: "สายย่อยปราการคุ้มครองจิต (Aegis Enchanter)",
        desc: "เน้นแจกมานา +100 บัฟคริ 100% + กันบอสดึงเข้าฝั่งบอส & กันขัดเทิร์น!",
        skills: [
          "spec_sup_mana_fountain",
          "spec_sup_mind_aegis",
          "spec_sup_war_banner",
          "spec_sup_citadel_blessing",
        ],
      },
    ],
  },
  dark: {
    key: "dark",
    emoji: "🌑",
    title: "จอมอาคมต้องห้าม",
    shortLabel: "สายศาสตร์มืด",
    category: "ศาสตร์มืด",
    ultimateKey: "spec_soul_eclipse",
    color: 0x9b59b6,
    passiveDesc: "คาถาศาสตร์มืดทุกท่า **ดูดเลือด +20% อัตโนมัติ** และ **ตัดฮีลบอส -50% ติดตัว**",
    subBranches: [
      {
        key: "dark_blood",
        emoji: "🩸",
        name: "สายย่อยแวมไพร์สูบโลหิต (Blood Reaper)",
        desc: "เน้นดูดเลือดมหาศาล ฟื้นเลือดเต็ม และฮีลเลือดให้ทั้งทีมจากการตีบอส",
        skills: [
          "spec_dark_crimson_pact",
          "spec_dark_blood_feast",
          "spec_dark_vampiric_nova",
          "spec_dark_immortal_drain",
        ],
      },
      {
        key: "dark_curse",
        emoji: "☠️",
        name: "สายย่อยคำสาปพิฆาตต้องห้าม (Forbidden Hex)",
        desc: "เน้นยัด 5 ดีบัฟรวดแล้วระเบิดดาเมจประหารตามดีบัฟ & เลือดบอส!",
        skills: [
          "spec_dark_plague_hex",
          "spec_dark_oblivion",
          "spec_dark_soul_shackle",
          "spec_dark_doomsday",
        ],
      },
    ],
  },
};

function getAllSpecialtySkillKeys(pathKey) {
  const p = SPECIALTY_PATHS[pathKey];
  if (!p) return [];
  const subKeys = (p.subBranches || []).flatMap((sb) => sb.skills || []);
  return [p.ultimateKey, ...subKeys].filter(Boolean);
}

const SPECIALTY_ORDER = ["destruction", "control", "support", "dark"];

const SKILL_ORDER = Object.keys(SKILLS);
const LEARNABLE_SKILLS = SKILL_ORDER.filter(
  (k) => SKILLS[k].price > 0 && !SKILLS[k].specialtyOnly
);

// ===== คลังข้อสอบฝึกปฏิบัติคาถา (4 สาย • สายละ 5 โจทย์ = 20 ข้อสอบ!) =====
const EXAM_BANKS = {
  ทำลายล้าง: [
    {
      prompt: "ศาสตราจารย์ฟลิตวิกถาม: ท่าสะบัดไม้กายสิทธิ์ที่ถูกต้องก่อนปลดปล่อยคาถาทำลายล้างคือแบบไหน?",
      choices: [
        { label: "🪄 ตวัดเป็นรูปตัว Z คมชัดแล้วชี้ปลายไม้ตรงเป้าหมาย", correct: true },
        { label: "🌀 ควงไม้เป็นวงกลมเร็วๆ แล้วหลับตาปล่อยพลัง", correct: false },
        { label: "🔨 ฟาดไม้ลงพื้นแล้วตะโกนดังที่สุด", correct: false },
      ],
    },
    {
      prompt: "ระหว่างร่ายคาถาธาตุไฟ/ระเบิด พลังเวทที่ปลายไม้เริ่มสั่นไม่เสถียร ต้องคุมยังไงไม่ให้ระเบิดคามือ?",
      choices: [
        { label: "🧘 คุมลมหายใจคงที่และเพ่งสมาธิไปยังจุดตกกระทบ", correct: true },
        { label: "🔥 อัดมานาเพิ่มเข้าไปอีกสองเท่าทันที", correct: false },
        { label: "🏃 ขว้างไม้กายสิทธิ์ออกไปพร้อมคาถา", correct: false },
      ],
    },
    {
      prompt: "หุ่นฝึกซ้อมในห้องสอบกางเกราะเวทมนตร์ขึ้นมากันดาเมจ! จังหวะไหนควรยิงคาถาเจาะทำลาย?",
      choices: [
        { label: "🎯 เล็งจุดศูนย์กลางม่านพลังที่แสงกระเพื่อมอ่อนที่สุด", correct: true },
        { label: "👀 ยิงสุ่มขึ้นเพดานให้สะท้อนลงมาเอง", correct: false },
        { label: "💤 หยุดร่ายแล้วเดินเข้าไปผลักหุ่นด้วยมือเปล่า", correct: false },
      ],
    },
    {
      prompt: "ก่อนออกเสียงคำร่ายคาถาทำลายล้างขั้นสูง หลักสำคัญที่สุดในตำราคาถาคืออะไร?",
      choices: [
        { label: "📖 ออกเสียงพยางค์เน้นหนักให้ชัดพร้อมกำหนดเจตจำนงแม่นยำ", correct: true },
        { label: "🗣️ พูดให้เร็วที่สุดจนฟังไม่รู้เรื่อง", correct: false },
        { label: "🤐 ไม่ต้องขยับไม้และคิดเรื่องอาหารกลางวันแทน", correct: false },
      ],
    },
    {
      prompt: "ในสนามทดสอบมีลูกไฟกำลังจะพุ่งสวนกลับมา คุณต้องผสานจังหวะปล่อยคาถายังไง?",
      choices: [
        { label: "⚡ เบี่ยงตัวหลบครึ่งก้าวแล้วสวนคาถาทำลายล้างตรงจังหวะช่องว่าง", correct: true },
        { label: "🧍 ยืนนิ่งรับลูกไฟเต็มๆ เพื่อให้พลังโกรธเพิ่มขึ้น", correct: false },
        { label: "🙈 ปิดตาทั้งสองข้างแล้วยิงไปข้างหลัง", correct: false },
      ],
    },
  ],
  คุมเกม: [
    {
      prompt: "ในการร่ายคาถาแช่แข็งหรือหยุดการเคลื่อนไหว เป้าหมายกำลังวิ่งหนีเร็วมาก ต้องร่ายยังไงให้โดน?",
      choices: [
        { label: "🎯 คำนวณทิศทางดักหน้าแล้วตวัดไม้ตัดเส้นทางการเคลื่อนที่", correct: true },
        { label: "🏃 วิ่งตามหลังไปเรื่อยๆ จนกว่ามันจะเหนื่อยเอง", correct: false },
        { label: "💨 ยิงลงพื้นข้างเท้าตัวเอง", correct: false },
      ],
    },
    {
      prompt: "ศาสตราจารย์ถาม: ทำไมคาถาสับสน (Confundo) จึงต้องควบคุมระดับพลังเวทให้พอดี?",
      choices: [
        { label: "🌀 เพื่อแทรกคลื่นความคิดเป้าหมายโดยไม่ให้พลังสะท้อนกลับใส่ตัวเอง", correct: true },
        { label: "💥 เพื่อทำให้เป้าหมายระเบิดเป็นเสี่ยงๆ", correct: false },
        { label: "🎨 เพื่อเปลี่ยนสีผมของศัตรูให้เป็นสีรุ้ง", correct: false },
      ],
    },
    {
      prompt: "เมื่อเสกโซ่ตรวนเวทหรือพิษบาซิลิสก์ สิ่งใดจะทำให้สถานะดีบัฟติดทนนานขึ้น?",
      choices: [
        { label: "🪄 รักษาการหมุนข้อมือให้ต่อเนื่องจนอักขระเวทพันรอบเป้าสนิท", correct: true },
        { label: "✋ ปล่อยมือจากไม้กายสิทธิ์ทันทีที่แสงออก", correct: false },
        { label: "📣 ตะโกนบอกเป้าหมายล่วงหน้าว่าจะเสกอะไร", correct: false },
      ],
    },
    {
      prompt: "หากต้องใช้เวทหยุดเวลา (Time-Turner) กลางสนามรบ ข้อห้ามสำคัญที่สุดคืออะไร?",
      choices: [
        { label: "⏳ ห้ามหมุนกระแสเวลาเกินจังหวะที่ตั้งไว้ มิฉะนั้นเวทจะสลายทันที", correct: true },
        { label: "⏰ ต้องหมุนนาฬิกาให้เร็วที่สุดแบบไม่นับรอบ", correct: false },
        { label: "🪨 โยนนาฬิกาย้อนเวลาลงพื้นให้แตก", correct: false },
      ],
    },
    {
      prompt: "ศัตรูพยายามจะถอนคาถาควบคุมของคุณ ต้องทำยังไงให้คุมเกมอยู่หมัด?",
      choices: [
        { label: "❄️ ย้ำจังหวะล็อกปลายไม้และผสานดีบัฟอ่อนแรงซ้ำทันที", correct: true },
        { label: "🙇 โค้งคำนับขอโทษศัตรูแล้วถอยออกมา", correct: false },
        { label: "🪵 เคาะไม้กายสิทธิ์กับโต๊ะเพื่อเรียกโชค", correct: false },
      ],
    },
  ],
  ซัพพอร์ต: [
    {
      prompt: "ในการเสกคาถาผู้พิทักษ์ (Expecto Patronum) แหล่งพลังที่แท้จริงของคาถานี้คืออะไร?",
      choices: [
        { label: "🦌 นึกถึงความทรงจำที่มีความสุขและอบอุ่นที่สุดในชีวิต", correct: true },
        { label: "😡 นึกถึงความโกรธแค้นให้เลือดเดือดที่สุด", correct: false },
        { label: "😴 ทำใจให้ว่างเปล่าจนเผลอหลับ", correct: false },
      ],
    },
    {
      prompt: "เพื่อนร่วมตี้หลายคนกำลังบาดเจ็บพร้อมกัน การกางม่านพลัง/ฮีลหมู่ต้องวางตำแหน่งไม้ยังไง?",
      choices: [
        { label: "✨ ชูไม้ขึ้นเหนือศีรษะแล้ววาดวงโค้งกว้างครอบคลุมเพื่อนทั้งทีม", correct: true },
        { label: "👇 จิ้มปลายไม้ลงดินแล้วหันหลังให้เพื่อน", correct: false },
        { label: "🎯 ชี้ปลายไม้ไปที่หน้าบอสแทน", correct: false },
      ],
    },
    {
      prompt: "มาดามพอมฟรีย์ถาม: เมื่อร่ายคาถาฟื้นฟูบาดแผล ต้องคุมกระแสพลังเวทยังไงไม่ให้คนเจ็บทรมาน?",
      choices: [
        { label: "💚 ถ่ายเทพลังเวทอย่างนุ่มนวลและสม่ำเสมอตามจังหวะชีพจร", correct: true },
        { label: "⚡ อัดพลังเวทกระแทกทีเดียวแรงสุดชีวิต", correct: false },
        { label: "🔥 ใช้ไฟเผาแผลแทนการฮีล", correct: false },
      ],
    },
    {
      prompt: "ก่อนกางเกราะเวทรับท่าไม้ตายบอส จังหวะไหนที่เกราะจะดูดซับดาเมจได้ดีที่สุด?",
      choices: [
        { label: "🛡️ ตั้งหลักมั่นคงและปลดปล่อยม่านพลังก่อนการโจมตีกระทบเสี้ยววินาที", correct: true },
        { label: "🏃 วิ่งหนีไปไกลๆ แล้วค่อยกางเกราะหลังโดนตีแล้ว", correct: false },
        { label: "🤸 กระโดดตีลังกากลางอากาศแล้วกางเกราะ", correct: false },
      ],
    },
    {
      prompt: "เคล็ดลับของการขับขาน 'บทเพลงฟีนิกซ์' เพื่อปลุกใจและฟื้นฟูทั้งปาร์ตี้คืออะไร?",
      choices: [
        { label: "🐦 ผสานเจตนาปกป้องพวกพ้องเข้ากับกระแสเวทบริสุทธิ์อย่างแน่วแน่", correct: true },
        { label: "📢 ตะโกนแข่งกับเสียงคำรามของบอส", correct: false },
        { label: "💸 โยนเหรียญเกลเลียนขึ้นฟ้าให้เพื่อนแย่งกัน", correct: false },
      ],
    },
  ],
  ศาสตร์มืด: [
    {
      prompt: "คำเตือนจากเขตหวงห้าม: เมื่อร่ายคาถาศาสตร์มืดชั้นสูง ต้องรับมือกับ 'แรงสะท้อนคำสาป' ยังไง?",
      choices: [
        { label: "🌑 ตั้งจิตใจให้นิ่งเฉียบขาดและระบายพลังผ่านปลายไม้โดยไม่ลังเล", correct: true },
        { label: "😨 ลังเลครึ่งๆ กลางๆ แล้วดึงพลังกลับเข้าตัวเอง", correct: false },
        { label: "🤪 หัวเราะเสียงดังโดยไม่จับไม้กายสิทธิ์ให้แน่น", correct: false },
      ],
    },
    {
      prompt: "เปลวเพลิงปีศาจ (Fiendfyre) กำลังก่อตัวเป็นรูปอสูรไฟและเริ่มขยายออกนอกวงเวท! ต้องทำยังไง?",
      choices: [
        { label: "☄️ ใช้จิตสั่งการขีดวงจำกัดและตวัดไม้บังคับทิศทางทันที", correct: true },
        { label: "💧 เอาน้ำถังเดียวไปสาดดับเพลิงปีศาจ", correct: false },
        { label: "🙈 ปิดตาแล้วปล่อยให้มันลามไปทั่วห้องสอบ", correct: false },
      ],
    },
    {
      prompt: "ในการใช้คาถา 'ดูดพลังชีวิต' ต้องกำหนดกระแสเวทยังไงให้ดึงเลือดคืนมาเข้าตัวได้สมบูรณ์?",
      choices: [
        { label: "🩸 สร้างเส้นเชื่อมพลังจากเป้าหมายแล้วดึงปลายไม้เข้าหาอกเป็นจังหวะ", correct: true },
        { label: "💨 ผลักปลายไม้ออกห่างตัวให้ไกลที่สุด", correct: false },
        { label: "🔄 โยนไม้กายสิทธิ์สลับมือไปมา", correct: false },
      ],
    },
    {
      prompt: "คำสาปกัดกร่อนและกรีดแทงขั้นสุดต้องการความแม่นยำสูง จุดใดที่จะทำให้คำสาปทะลุเกราะศัตรูได้?",
      choices: [
        { label: "💀 บีบอัดคลื่นคำสาปให้แหลมคมเป็นเส้นตรงพุ่งเจาะจุดเดียว", correct: true },
        { label: "☁️ กระจายพลังให้ฟุ้งเป็นหมอกจางๆ ทั่วห้อง", correct: false },
        { label: "🪨 ร่ายใส่ก้อนหินข้างทางแทน", correct: false },
      ],
    },
    {
      prompt: "บททดสอบสุดท้ายของคำสาปต้องห้าม: อะไรคือเงื่อนไขเด็ดขาดที่ทำให้คาถาไม่ย้อนกลับมาทำร้ายผู้ร่าย?",
      choices: [
        { label: "☠️ ควบคุมสมาธิและเจตจำนงเต็มร้อยตั้งแต่เริ่มจนจบคำร่าย", correct: true },
        { label: "🎲 สวดขอพรแล้วเดาคำร่ายมั่วๆ", correct: false },
        { label: "💤 ร่ายตอนง่วงนอนใกล้หลับ", correct: false },
      ],
    },
  ],
};

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function getSkillTier(skillKey) {
  const s = SKILLS[skillKey];
  return SPELL_TIERS[s?.tier] || SPELL_TIERS.basic;
}

function getSkillMiscastChance(skillKey, level = 1) {
  const s = SKILLS[skillKey];
  if (!s || s.noMiscast) return 0;
  const base = getSkillTier(skillKey).miscastChance;
  const lvl = Math.max(1, Number(level) || 1);
  // เวลนักผจญภัยสูงขึ้นลดโอกาสร่ายพลาด -0.2% ต่อเลเวล (สูงสุด -6% ที่ Lv.31+ • เหลือต่ำสุด 1%)
  const reduction = Math.min(0.06, (lvl - 1) * 0.002);
  return Math.max(0.01, Number((base - reduction).toFixed(4)));
}

function getScrollMiscastChance(level = 1) {
  const lvl = Math.max(1, Number(level) || 1);
  // ม้วนคาถาเริ่มพลาด 22% ลดลงตามเลเวล -0.5% ต่อเลเวล (สูงสุด -12% ที่ Lv.25+ • เหลือต่ำสุด 10%)
  const reduction = Math.min(0.12, (lvl - 1) * 0.005);
  return Math.max(0.1, Number((SCROLL_MISCAST_CHANCE - reduction).toFixed(4)));
}

function formatMiscastPct(chance) {
  const pct = Number(((Number(chance) || 0) * 100).toFixed(1));
  return `${pct}%`;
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
  const pvpAllowedLearned = learned.filter((k) => !SKILLS[k]?.dungeonOnly);
  const pvpSignature =
    learned.includes(u.pvpSignature) && !SKILLS[u.pvpSignature]?.dungeonOnly
      ? u.pvpSignature
      : pvpAllowedLearned[0] || "slash";

  return {
    level: u.level,
    learned,
    specialty: u.specialty && SPECIALTY_PATHS[u.specialty] ? u.specialty : null,
    specialtyInfo:
      u.specialty && SPECIALTY_PATHS[u.specialty]
        ? SPECIALTY_PATHS[u.specialty]
        : null,
    dungeonLoadout:
      dungeonLoadout.length > 0
        ? dungeonLoadout
        : ["slash", "heavy", "shield", "heal"],
    pvpSignature,
    skillUpgrades: { ...(u.skillUpgrades || {}) },
  };
}

function checkSpecialtyEligibility(userId, pathKey) {
  const path = SPECIALTY_PATHS[pathKey];
  if (!path) return { ok: false, error: "❌ ไม่พบสายเฉพาะทางนี้" };

  const stats = loadRpgStats();
  const u = getRpgUser(stats, userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);

  const curSpec = u.specialty && SPECIALTY_PATHS[u.specialty] ? u.specialty : null;
  const isSame = curSpec === pathKey;
  const isSwitch = Boolean(curSpec && !isSame);
  const cost = isSwitch ? SPEC_SWITCH_COST : SPEC_ENTRY_COST;

  const catLearned = u.learnedSkills.filter((k) => {
    const s = SKILLS[k];
    return s && s.category === path.category && !s.specialtyOnly;
  });
  const catMasterLearned = catLearned.filter((k) => SKILLS[k]?.tier === "master");

  const levelOk = (u.level || 1) >= SPEC_MIN_LEVEL;
  const floorOk =
    (u.highestCleared || 0) >= SPEC_MIN_FLOOR || (u.maxFloor || 1) > SPEC_MIN_FLOOR;
  const catCountOk = catLearned.length >= SPEC_MIN_CAT_SKILLS;
  const masterOk = catMasterLearned.length >= SPEC_MIN_CAT_MASTER;
  const goldOk = (ecoUser.galleons || 0) >= cost;

  const allMet = !isSame && levelOk && floorOk && catCountOk && masterOk && goldOk;
  return {
    ok: allMet,
    path,
    curSpec,
    curSpecInfo: curSpec ? SPECIALTY_PATHS[curSpec] : null,
    isSame,
    isSwitch,
    cost,
    galleons: ecoUser.galleons || 0,
    level: u.level || 1,
    highestCleared: u.highestCleared || 0,
    catLearnedCount: catLearned.length,
    catMasterCount: catMasterLearned.length,
    checks: { levelOk, floorOk, catCountOk, masterOk, goldOk },
  };
}

function hasPrereqMet(learned, skillKey) {
  const s = SKILLS[skillKey];
  if (!s) return false;
  if (!s.prereq) return true;
  return learned.includes(s.prereq);
}

// ===== แผงหลักห้อง #ศูนย์เรียนคาถา (SKILL_CHANNEL_ID) =====
function buildSkillPanelPayload() {
  const banner = buildSkillBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("📚 ห้องสมุดฮอกวอตส์ & ศูนย์เรียนคาถา | Hogwarts Spell Academy")
    .setDescription(
      "ลงทะเบียนเข้าเรียน & สอบภาคปฏิบัติกับศาสตราจารย์เพื่อบรรลุ **คาถาถาวร 30 บท (4 สาย • 4 ระดับชั้น)** — **ไม่ติดล็อกเลเวล แต่ต้องเรียนเรียงตามลำดับสาย!**\n\n" +
        "• 📘 **ระดับพื้นฐาน:** สอบ `1 ด่าน` (`⚡5`) • ร่ายพลาดเริ่ม `3%`\n" +
        "• 📙 **ระดับกลาง (ว.พ.ร.ส.):** สอบ `2 ด่าน` (`⚡10`) • ร่ายพลาดเริ่ม `5%`\n" +
        "• 📕 **ระดับสูง (ส.พ.บ.ส.):** สอบ `3 ด่าน` (`⚡15`) • ร่ายพลาดเริ่ม `7%`\n" +
        "• 👑 **ระดับปรมาจารย์ / ต้องห้าม:** สอบ `3 ด่าน` (`⚡20`) • ร่ายพลาดเริ่ม `10%` *(ไม่มีขายในร้าน ต้องเรียนเองเท่านั้น!)*\n" +
        "• 🌟 **สายเฉพาะทาง (1 คน 1 สาย — ขั้นกว่า!):** เลือกได้ 1 สาย (`🔥 ทำลายล้าง` / `🧊 คุมเกม` / `🛡️ ซัพพอร์ต` / `🌑 ศาสตร์มืด`) รับ **Passive ประจำสาย + มหาคาถาขั้นกว่าเฉพาะสาย!**\n" +
        "⭐ **ยิ่งเลเวลนักผจญภัยสูง ยิ่งร่ายแม่น!** *(ลดโอกาสพลาดคาถา -0.2%/เวล ต่ำสุด 1% • ม้วนคาถา -0.5%/เวล จาก 22% ต่ำสุด 10%)*\n\n" +
        "⚠️ *สอบตกคืนค่าเรียน **50%** (เสียค่าสอบซ่อม 50% • สายศาสตร์มืดระดับสูงสอบตกโดนสะท้อนติด 🩹 บาดเจ็บเบา!)*\n" +
        "⚔️ *ใช้ได้ทั้งจัด 4 ช่องลงดันเจี้ยน & ตั้งเป็นสกิลไม้ตาย PvP!*"
    )
    .setColor(0x3498db);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("เรียนรู้คาถา")
      .setEmoji("🎓")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("skill:spec_menu")
      .setLabel("สายเฉพาะทาง (1 คน 1 สาย)")
      .setEmoji("🌟")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("skill:equip_dungeon")
      .setLabel("จัดสกิลดันเจี้ยน (4 ช่อง)")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Secondary),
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
    const t = getSkillTier(k);
    const mpLabel = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
    const missText = formatMiscastPct(getSkillMiscastChance(k, setup.level));
    return `${idx + 1}. ${t.emoji}${s.emoji} **${s.name}** *(${mpLabel} • พลาด ${missText})* — ${s.desc}`;
  });

  const sig = SKILLS[setup.pvpSignature];
  const learnedNames = setup.learned
    .map((k) => `${SKILLS[k].emoji} ${SKILLS[k].name}`)
    .join(" • ");

  const header = notice ? `${notice}\n\n` : "";
  const specLine = setup.specialtyInfo
    ? `🌟 **สายเฉพาะทาง:** ${setup.specialtyInfo.emoji} **${setup.specialtyInfo.title}** *(${setup.specialtyInfo.passiveDesc})*\n`
    : `🌟 **สายเฉพาะทาง:** *ยังไม่ได้เลือกสาย (กดปุ่ม 🌟 สายเฉพาะทาง เพื่อเลือก 1 สาย!)*\n`;

  const embed = new EmbedBuilder()
    .setTitle(`📖 สมุดคาถาประจำตัวของ ${displayName}`)
    .setDescription(
      `${header}⭐ เลเวลนักผจญภัย: **Lv.${setup.level}** | 💰 เงิน: **${fmt(ecoUser.galleons)} G** | 📚 บรรลุแล้ว: **${setup.learned.length}/${SKILL_ORDER.length}** คาถา\n` +
        `${specLine}\n` +
        `⚔️ **ชุดสกิลลงดันเจี้ยน (${setup.dungeonLoadout.length}/${MAX_DUNGEON_SLOTS} ช่อง + ⚡ ปลดอาวุธ):**\n${dungeonLines.join("\n")}\n\n` +
        `⚡ **สกิลประจำตัว PvP (Signature 1 ครั้ง/แมตช์):**\n` +
        `⭐ ${sig.emoji} **${sig.name}** *(พลาด ${formatMiscastPct(getSkillMiscastChance(sig.key, setup.level))})* — *${sig.pvpDesc}*\n\n` +
        `📜 **คาถาทั้งหมดที่เรียนผ่านแล้ว:**\n${learnedNames}`
    )
    .setColor(0x3498db);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("เรียนรู้คาถาเพิ่ม")
      .setEmoji("🎓")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("skill:spec_menu")
      .setLabel("สายเฉพาะทาง")
      .setEmoji("🌟")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("skill:equip_dungeon")
      .setLabel("จัดสกิลดันเจี้ยน")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("skill:equip_pvp")
      .setLabel("เปลี่ยนสกิล PvP")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [row] };
}

const SKILL_CATEGORIES = [
  { id: "dest", key: "ทำลายล้าง", emoji: "🔥", label: "ทำลายล้าง", color: 0xe74c3c },
  { id: "ctrl", key: "คุมเกม", emoji: "🧊", label: "คุมเกม", color: 0x3498db },
  { id: "supp", key: "ซัพพอร์ต", emoji: "🛡️", label: "ซัพพอร์ต", color: 0x2ecc71 },
  { id: "dark", key: "ศาสตร์มืด", emoji: "🌑", label: "ศาสตร์มืด", color: 0x8e44ad },
];

function resolveSkillCategory(catIdOrKey) {
  return (
    SKILL_CATEGORIES.find(
      (c) => c.id === catIdOrKey || c.key === catIdOrKey
    ) || SKILL_CATEGORIES[0]
  );
}

function buildCategoryTabRow(prefix, activeCatId) {
  return new ActionRowBuilder().addComponents(
    SKILL_CATEGORIES.map((c) =>
      new ButtonBuilder()
        .setCustomId(`${prefix}:${c.id}`)
        .setLabel(c.label)
        .setEmoji(c.emoji)
        .setStyle(
          c.id === activeCatId ? ButtonStyle.Primary : ButtonStyle.Secondary
        )
    )
  );
}

// ===== 🌟 มุมมองสายเฉพาะทาง (1 คนเลือกได้ 1 สาย • ขั้นกว่าของคาถา!) =====
function buildSpecialtyMenuView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const ecoUser = getEconomyUser(loadEconomy(), userId);
  const curSpec = setup.specialtyInfo;
  const header = notice ? `> ${notice}\n\n` : "";

  const statusLine = curSpec
    ? `✅ **สายปัจจุบันของคุณ:** ${curSpec.emoji} **${curSpec.title}** *(${curSpec.shortLabel})*\n⚠️ *หากเปลี่ยนสาย: เสียเงิน **${fmt(SPEC_SWITCH_COST)} G** + ลด **-${SPEC_SWITCH_LEVEL_PENALTY} Lv.** + **ลบคาถาขั้นกว่าของสายเดิมทิ้งถาวร!***`
    : `🔓 **ยังไม่ได้เลือกสายเฉพาะทาง** *(ค่าเข้าสายครั้งแรก **${fmt(SPEC_ENTRY_COST)} G** • เลือกได้เพียง **1 สาย** เท่านั้น!)*`;

  const pathBlocks = SPECIALTY_ORDER.map((key) => {
    const p = SPECIALTY_PATHS[key];
    const ult = SKILLS[p.ultimateKey];
    const el = checkSpecialtyEligibility(userId, key);
    const activeTag = setup.specialty === key ? " ✅ **[สายปัจจุบัน]**" : "";
    const subNames = (p.subBranches || [])
      .map((sb) => `${sb.emoji} ${sb.name.split(" (")[0]}`)
      .join(" | ");
    const reqStatus =
      setup.specialty === key
        ? "✅ ปลดล็อกแล้ว (กดปุ่ม 🌿 เรียนคาถาสายย่อย ด้านล่าง!)"
        : `${el.checks.levelOk ? "✅" : "❌"} Lv.${SPEC_MIN_LEVEL}+ • ${el.checks.floorOk ? "✅" : "❌"} ชั้น ${SPEC_MIN_FLOOR}+ • ${el.checks.catCountOk ? "✅" : "❌"} เรียน ${el.catLearnedCount}/${SPEC_MIN_CAT_SKILLS} ท่า • ${el.checks.masterOk ? "✅" : "❌"} Master ${el.catMasterCount}/${SPEC_MIN_CAT_MASTER} • ${el.checks.goldOk ? "✅" : "❌"} ${fmt(el.cost)} G`;
    return (
      `${p.emoji} **${p.title}** (${p.shortLabel})${activeTag}\n` +
      `• *Passive:* ${p.passiveDesc}\n` +
      `• *มหาคาถาหลัก:* ${ult.emoji} **${ult.name}**\n` +
      `• *2 สายย่อย (+8 ท่าพิเศษ):* ${subNames}\n` +
      `• *เงื่อนไข:* ${reqStatus}`
    );
  });

  const embed = new EmbedBuilder()
    .setTitle("🌟 ศูนย์ปลุกพลังสายเฉพาะทาง & สายย่อย (1 คน เลือกได้ 1 สาย!)")
    .setDescription(
      `${header}💰 เงินสด: **${fmt(ecoUser.galleons)} G** | ⭐ เลเวล: **Lv.${setup.level}**\n` +
        `${statusLine}\n\n` +
        `${pathBlocks.join("\n\n")}`
    )
    .setColor(curSpec ? curSpec.color : 0xf1c40f);

  const row1 = new ActionRowBuilder().addComponents(
    SPECIALTY_ORDER.map((key) => {
      const p = SPECIALTY_PATHS[key];
      const isMine = setup.specialty === key;
      return new ButtonBuilder()
        .setCustomId(`skill:spec_pick:${key}`)
        .setLabel(isMine ? `${p.shortLabel} (ใช้อยู่)` : p.shortLabel)
        .setEmoji(p.emoji)
        .setStyle(isMine ? ButtonStyle.Success : ButtonStyle.Primary)
        .setDisabled(isMine);
    })
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("skill:spec_spells")
      .setLabel("เรียนคาถาสายย่อย (8 ท่า)")
      .setEmoji("🌿")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!curSpec),
    new ButtonBuilder()
      .setCustomId("skill:spec_upgrade_menu")
      .setLabel("อัปเกรดขั้นกว่า (+1–+5)")
      .setEmoji("⬆️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!curSpec),
    new ButtonBuilder()
      .setCustomId("skill:equip_dungeon")
      .setLabel("จัดสกิลดันเจี้ยน")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("เรียนคาถาพื้นฐาน")
      .setEmoji("🎓")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("skill:mybook")
      .setLabel("สมุดคาถา")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

// ===== 🌿 หน้าเรียนคาถาสายย่อยเฉพาะทาง (2 สายย่อย × 2 ท่า + มหาคาถาหลัก = 5 ท่าเฉพาะสาย!) =====
function buildSpecialtySpellsView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const p = setup.specialtyInfo;
  if (!p) {
    return buildSpecialtyMenuView(
      userId,
      "🔒 คุณยังไม่ได้ปลุกพลังสายเฉพาะทาง! เลือกสายหลักก่อนเพื่อปลดล็อกคาถาสายย่อยนะครับ"
    );
  }
  const ecoUser = getEconomyUser(loadEconomy(), userId);
  const ult = SKILLS[p.ultimateKey];
  const header = notice ? `> ${notice}\n\n` : "";

  const branchBlocks = (p.subBranches || []).map((sb, idx) => {
    const skillLines = sb.skills.map((sKey) => {
      const s = SKILLS[sKey];
      const owned = setup.learned.includes(sKey);
      const preOk = hasPrereqMet(setup.learned, sKey);
      const status = owned
        ? "✅ **เรียนแล้ว**"
        : !preOk
          ? `🔒 *ต้องเรียน ${SKILLS[s.prereq]?.shortLabel} ก่อน*`
          : `💰 **${fmt(s.price)} G**`;
      return `• ${s.emoji} **${s.name}** (${status})\n  ${s.desc}`;
    });
    return (
      `### ${sb.emoji} สายย่อย ${idx + 1}: ${sb.name}\n` +
      `*${sb.desc}*\n` +
      `${skillLines.join("\n")}`
    );
  });

  const allSubKeys = (p.subBranches || []).flatMap((sb) => sb.skills || []);
  const learnableOptions = allSubKeys
    .filter((k) => !setup.learned.includes(k))
    .map((k) => {
      const s = SKILLS[k];
      const preOk = hasPrereqMet(setup.learned, k);
      const canAfford = (ecoUser.galleons || 0) >= s.price;
      const tag = !preOk
        ? `🔒 ต้องเรียน ${SKILLS[s.prereq]?.shortLabel} ก่อน`
        : canAfford
          ? `✅ เรียนได้ทันที! (${fmt(s.price)} G)`
          : `❌ เงินไม่พอ (${fmt(s.price)} G)`;
      return {
        label: `${s.name} — ${fmt(s.price)} G`.slice(0, 100),
        description: tag.slice(0, 100),
        value: k,
        emoji: s.emoji,
      };
    });

  const totalCount = getAllSpecialtySkillKeys(p.key).length;
  const learnedCount = getAllSpecialtySkillKeys(p.key).filter((k) =>
    setup.learned.includes(k)
  ).length;

  const embed = new EmbedBuilder()
    .setTitle(`🌿 คาถาสายย่อยเฉพาะทาง: ${p.emoji} ${p.title}`)
    .setDescription(
      `${header}💰 เงินสด: **${fmt(ecoUser.galleons)} G** | 📚 เรียนครบแล้ว: **${learnedCount}/${totalCount} ท่าเฉพาะทาง**\n` +
        `✨ **มหาคาถาหลัก (ฟรี):** ${ult.emoji} **${ult.name}** *(✅ ปลดล็อกแล้ว)*\n\n` +
        `${branchBlocks.join("\n\n")}\n\n` +
        `💡 *สามารถเรียนผสมได้ทั้ง 2 สายย่อยภายในสายหลักของคุณ แล้วไปเลือกใส่ 4 ช่องใน **⚔️ จัดสกิลดันเจี้ยน** ได้เลย!*`
    )
    .setColor(p.color);

  const components = [];
  if (learnableOptions.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("skill:spec_learn")
          .setPlaceholder("🌿 เลือกคาถาสายย่อยที่ต้องการเรียน...")
          .addOptions(learnableOptions)
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:spec_upgrade_menu")
        .setLabel("อัปเกรดสกิลขั้นกว่า (+1–+5)")
        .setEmoji("⬆️")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("จัดสกิลดันเจี้ยน (4 ช่อง)")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:spec_menu")
        .setLabel("กลับหน้าสายเฉพาะทาง")
        .setEmoji("⬅️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถา")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

// ===== ⬆️ หน้าอัปเกรดคาถาเฉพาะทางเป็นขั้นกว่า (+1 ถึง +5 MAX!) =====
function buildSpecialtyUpgradeView(userId, notice = "") {
  const setup = getUserSkillSetup(userId);
  const p = setup.specialtyInfo;
  if (!p) {
    return buildSpecialtyMenuView(
      userId,
      "🔒 คุณยังไม่ได้ปลุกพลังสายเฉพาะทาง! เลือกสายหลักก่อนนะครับ"
    );
  }
  const ecoUser = getEconomyUser(loadEconomy(), userId);
  const header = notice ? `> ${notice}\n\n` : "";

  const ownedSpecKeys = getAllSpecialtySkillKeys(p.key).filter((k) =>
    setup.learned.includes(k)
  );

  const lines = ownedSpecKeys.map((k) => {
    const s = SKILLS[k];
    const curLv = Math.max(0, Math.min(SKILL_UPGRADE_MAX, Number(setup.skillUpgrades?.[k]) || 0));
    const curInfo = getSkillUpgradeInfo(curLv);
    const nextInfo = curLv < SKILL_UPGRADE_MAX ? getSkillUpgradeInfo(curLv + 1) : null;
    const bonusStr =
      curLv > 0
        ? ` *(พลัง +${Math.round((curInfo.powerMult - 1) * 100)}% • มานา -${curInfo.mpDiscount}${curInfo.critBonus > 0 ? ` • คริ +${Math.round(curInfo.critBonus * 100)}%` : ""}${curInfo.cdReduce > 0 ? " • CD -1" : ""})*`
        : "";
    const nextStr = nextInfo
      ? `→ อัป **+${nextInfo.level}** (${fmt(nextInfo.cost)} G: พลัง +${Math.round((nextInfo.powerMult - 1) * 100)}%, มานา -${nextInfo.mpDiscount}${nextInfo.cdReduce > 0 ? ", CD -1!" : ""})`
      : "👑 **MAX ขั้นเทพสูงสุดแล้ว!**";
    return `• ${s.emoji} **${s.shortLabel}** ${curLv > 0 ? `**[+${curLv}]**` : "`+0`"}${bonusStr}\n  ${nextStr}`;
  });

  const upgradeOptions = ownedSpecKeys
    .filter((k) => (Number(setup.skillUpgrades?.[k]) || 0) < SKILL_UPGRADE_MAX)
    .map((k) => {
      const s = SKILLS[k];
      const curLv = Number(setup.skillUpgrades?.[k]) || 0;
      const nextInfo = getSkillUpgradeInfo(curLv + 1);
      const canAfford = (ecoUser.galleons || 0) >= nextInfo.cost;
      return {
        label: `${s.shortLabel} (+${curLv} → +${nextInfo.level}) — ${fmt(nextInfo.cost)} G`.slice(0, 100),
        description: `${canAfford ? "✅ อัปเกรดได้!" : "❌ เงินไม่พอ"} พลัง +${Math.round((nextInfo.powerMult - 1) * 100)}% • มานา -${nextInfo.mpDiscount}${nextInfo.cdReduce > 0 ? " • CD -1!" : ""}`.slice(0, 100),
        value: k,
        emoji: s.emoji,
      };
    });

  const embed = new EmbedBuilder()
    .setTitle(`⬆️ อัปเกรดคาถาเฉพาะทางขั้นกว่า (+1 ถึง +5 MAX!)`)
    .setDescription(
      `${header}💰 เงินสด: **${fmt(ecoUser.galleons)} G** | 🌟 สาย: ${p.emoji} **${p.title}**\n` +
        `✨ **โบนัสอัปเกรดขั้นกว่า:** \`+1\` (+15%) • \`+2\` (+30%, คริ+5%) • \`+3\` (+50%, คริ+10%) • \`+4\` (+75%, คริ+15%) • **\`+5 MAX\` (+110%, มานา -25, คริ+20%, CD -1!)**\n\n` +
        `${lines.join("\n")}\n\n` +
        `💡 *เลือกคาถาจากเมนูด้านล่างเพื่ออัปเกรดเป็นขั้นกว่าทันที (ติด 100% ไม่แตก!)*`
    )
    .setColor(0xf1c40f);

  const components = [];
  if (upgradeOptions.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("skill:spec_upgrade_do")
          .setPlaceholder("⬆️ เลือกคาถาเฉพาะทางที่จะอัปเกรดขั้นกว่า...")
          .addOptions(upgradeOptions.slice(0, 25))
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:spec_spells")
        .setLabel("เรียนคาถาสายย่อย")
        .setEmoji("🌿")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("จัดสกิลดันเจี้ยน")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:spec_menu")
        .setLabel("กลับหน้าสายเฉพาะทาง")
        .setEmoji("⬅️")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

function buildSpecialtyConfirmView(userId, pathKey) {
  const el = checkSpecialtyEligibility(userId, pathKey);
  if (!el.path) return buildSpecialtyMenuView(userId, "❌ ไม่พบสายเฉพาะทางนี้");
  if (el.isSame) {
    return buildSpecialtyMenuView(
      userId,
      `✅ คุณอยู่ในสาย ${el.path.emoji} **${el.path.title}** อยู่แล้วครับ!`
    );
  }

  const p = el.path;
  const ult = SKILLS[p.ultimateKey];
  const reqLines = [
    `${el.checks.levelOk ? "✅" : "❌"} เลเวลนักผจญภัย **Lv.${SPEC_MIN_LEVEL}+** *(ของคุณ: Lv.${el.level})*`,
    `${el.checks.floorOk ? "✅" : "❌"} ผ่านหอคอยฮอกวอตส์ **ชั้น ${SPEC_MIN_FLOOR}+** *(ของคุณ: ชั้น ${el.highestCleared})*`,
    `${el.checks.catCountOk ? "✅" : "❌"} เรียนคาถาสาย${p.category}ครบ **${SPEC_MIN_CAT_SKILLS} ท่า** *(ของคุณ: ${el.catLearnedCount}/${SPEC_MIN_CAT_SKILLS})*`,
    `${el.checks.masterOk ? "✅" : "❌"} เรียนคาถาระดับปรมาจารย์สาย${p.category}อย่างน้อย **${SPEC_MIN_CAT_MASTER} ท่า** *(ของคุณ: ${el.catMasterCount}/${SPEC_MIN_CAT_MASTER})*`,
    `${el.checks.goldOk ? "✅" : "❌"} เงินค่าพิธี **${fmt(el.cost)} G** *(ของคุณ: ${fmt(el.galleons)} G)*`,
  ];

  const switchWarn = el.isSwitch
    ? `\n⚠️ **คำเตือนการเปลี่ยนสายเฉพาะทาง (โหดมาก!):**\n` +
      `• 💸 เสียเงินค่าพิธีเปลี่ยนสาย: **-${fmt(SPEC_SWITCH_COST)} G**\n` +
      `• 📉 ลดเลเวลนักผจญภัย: **-${SPEC_SWITCH_LEVEL_PENALTY} Lv.** *(Lv.${el.level} → Lv.${Math.max(1, el.level - SPEC_SWITCH_LEVEL_PENALTY)})*\n` +
      `• 🔥 **ลบมหาคาถาหลัก & คาถาสายย่อยทั้งหมดของสายเก่า (${el.curSpecInfo.title}) ทิ้งถาวร!**\n`
    : "";

  const embed = new EmbedBuilder()
    .setTitle(
      el.isSwitch
        ? `⚠️ ยืนยันเปลี่ยนสายเฉพาะทาง → ${p.emoji} ${p.title}`
        : `🌟 ยืนยันปลุกพลังสายเฉพาะทาง → ${p.emoji} ${p.title}`
    )
    .setDescription(
      `✨ **Passive ประจำสาย:** ${p.passiveDesc}\n` +
        `💥 **ปลดล็อกมหาคาถาขั้นกว่า:** ${ult.emoji} **${ult.name}**\n` +
        `> ${ult.desc}\n` +
        `${switchWarn}\n` +
        `📋 **เช็กเงื่อนไข:**\n${reqLines.join("\n")}`
    )
    .setColor(el.ok ? (el.isSwitch ? 0xe74c3c : 0x2ecc71) : 0x95a5a6);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`skill:spec_confirm:${pathKey}`)
      .setLabel(
        el.isSwitch
          ? `ยืนยันเปลี่ยนสาย (-${fmt(el.cost)} G • -${SPEC_SWITCH_LEVEL_PENALTY} Lv.)`
          : `ยืนยันเข้าสาย (-${fmt(el.cost)} G)`
      )
      .setEmoji(el.isSwitch ? "⚠️" : "🌟")
      .setStyle(el.isSwitch ? ButtonStyle.Danger : ButtonStyle.Success)
      .setDisabled(!el.ok),
    new ButtonBuilder()
      .setCustomId("skill:spec_menu")
      .setLabel("ยกเลิก / กลับ")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองหลักสูตรเรียนคาถา 4 สาย (แยกแท็บหมวดหมู่ อ่านง่ายบนมือถือ!) =====
function buildSkillShopView(userId, notice = "", catId = "dest") {
  const setup = getUserSkillSetup(userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const activeCat = resolveSkillCategory(catId);

  const catSkills = LEARNABLE_SKILLS.map((k) => SKILLS[k]).filter(
    (s) => s.category === activeCat.key
  );

  const listLines = catSkills.map((s) => {
    const tier = getSkillTier(s.key);
    const owned = setup.learned.includes(s.key);
    const prereqOk = hasPrereqMet(setup.learned, s.key);
    const badge = owned
      ? "✅ เรียนแล้ว"
      : !prereqOk
        ? `🔒 ผ่าน **${SKILLS[s.prereq].shortLabel}** ก่อน`
        : `🟢 \`${fmt(s.price)} G\` • ⚡${tier.staminaCost}`;
    const mpTag = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
    const cdTag = s.cooldown > 0 ? ` • CD ${s.cooldown}` : "";
    const dgTag = s.dungeonOnly ? " • ⛔เฉพาะดัน" : "";
    return `${tier.emoji}${s.emoji} **${s.name}** (${badge})\n> *${mpTag}${cdTag}${dgTag}* — ${s.desc}`;
  });

  const learnOptions = catSkills
    .filter((s) => !setup.learned.includes(s.key))
    .map((s) => {
      const tier = getSkillTier(s.key);
      const prereqOk = hasPrereqMet(setup.learned, s.key);
      const goldOk = ecoUser.galleons >= s.price;
      const tag = !prereqOk
        ? `🔒 ต้องผ่าน ${SKILLS[s.prereq].shortLabel}`
        : !goldOk
          ? `เงินไม่พอ (${fmt(s.price)} G)`
          : `${fmt(s.price)} G • ⚡${tier.staminaCost}`;
      return {
        label: `${s.name} — ${tag}`.slice(0, 100),
        description: `${tier.emoji} ${tier.label} | ${s.desc}`.slice(0, 100),
        value: s.key,
        emoji: s.emoji,
      };
    });

  const header = notice ? `> ${notice}\n\n` : "";
  const ownedInCat = catSkills.filter((s) => setup.learned.includes(s.key)).length;
  const embed = new EmbedBuilder()
    .setTitle(`🎓 เรียนคาถา — หมวด ${activeCat.emoji} ${activeCat.label} (${ownedInCat}/${catSkills.length})`)
    .setDescription(
      `${header}💰 เงิน: **${fmt(ecoUser.galleons)} G** • 📚 เรียนแล้วรวม **${setup.learned.length}/${SKILL_ORDER.length}** คาถา\n` +
        `*(กดปุ่มแท็บด้านล่างเพื่อสลับดูอีก 3 หมวดได้ทันที!)*\n\n` +
        `${listLines.join("\n")}`
    )
    .setColor(activeCat.color);

  const components = [buildCategoryTabRow("skill:shop_c", activeCat.id)];
  if (learnOptions.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`skill:buy_select:${activeCat.id}`)
          .setPlaceholder(`🎓 เลือกเรียนคาถาหมวด${activeCat.label}...`)
          .addOptions(learnOptions.slice(0, 25))
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("จัดสกิลดันเจี้ยน")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:equip_pvp")
        .setLabel("ตั้งสกิล PvP")
        .setEmoji("⚡")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถา")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

// ===== ใบลงทะเบียนเรียน & ยืนยันก่อนเข้าห้องสอบ =====
function buildEnrollConfirmView(userId, skillKey) {
  const skill = SKILLS[skillKey];
  const tier = getSkillTier(skillKey);
  const setup = getUserSkillSetup(userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const missText = formatMiscastPct(getSkillMiscastChance(skillKey, setup.level));
  const hasCoupon = Boolean(ecoUser.buffs?.skillCoupon50);
  const effectivePrice = hasCoupon ? Math.floor(skill.price * 0.5) : skill.price;
  const refundOnFail = Math.floor(effectivePrice * 0.5);

  const backlashLine = skill.darkBacklash
    ? "\n⚠️ **คำเตือนศาสตร์มืด:** หากสอบตก คาถาจะสะท้อนใส่ตัวจนติด **🩹 บาดเจ็บเบา** เข้าห้องพยาบาล!"
    : "";
  const couponLine = hasCoupon ? " *(🎟️ ใช้คูปองลด 50% จาก " + fmt(skill.price) + " G!)*" : "";

  const embed = new EmbedBuilder()
    .setTitle(`🎓 ใบลงทะเบียนเข้าเรียน — ${skill.emoji} ${skill.name}`)
    .setDescription(
      `• 🏷️ **สายวิชา:** ${skill.category} | **ระดับชั้น:** ${tier.emoji} **${tier.label}**\n` +
        `• ✨ **ผลคาถาในดันเจี้ยน:** ${skill.desc}\n` +
        `• ⚡ **ผลคาถาใน PvP:** ${skill.pvpDesc}\n` +
        `• 🎯 **โอกาสร่ายพลาดหลังเรียนผ่าน:** **${missText}** *(ที่ Lv.${setup.level} — ยิ่งเลเวลนักผจญภัยเยอะยิ่งแม่น!)*\n\n` +
        `💰 **ค่าเล่าเรียน:** **${fmt(effectivePrice)} G**${couponLine} *(มี ${fmt(ecoUser.galleons)} G)*\n` +
        `⚡ **ใช้สเตมิน่าเข้าเรียน:** **${tier.staminaCost} ⚡**\n` +
        `📝 **รูปแบบการสอบ:** มินิเกมภาคปฏิบัติ **${tier.stages} ด่าน** *(ต้องตอบถูกครบทุกด่านถึงจะผ่าน!)*\n` +
        `💸 **หากสอบตก:** คืนค่าเล่าเรียนให้ 50% (**+${fmt(refundOnFail)} G** — เสียค่าสอบซ่อม ${fmt(effectivePrice - refundOnFail)} G)${backlashLine}`
    )
    .setColor(0x8e44ad);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`skill:exam_start:${skillKey}`)
      .setLabel(`จ่าย ${fmt(effectivePrice)} G & เข้าห้องสอบ!`)
      .setEmoji("🎓")
      .setStyle(ButtonStyle.Success)
      .setDisabled(ecoUser.galleons < effectivePrice),
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("กลับไปเลือกวิชาอื่น")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองห้องสอบมินิเกมคาถา =====
function buildExamStageView(session) {
  const skill = SKILLS[session.skillKey];
  const tier = getSkillTier(session.skillKey);
  const q = session.questions[session.stageIdx];

  const embed = new EmbedBuilder()
    .setTitle(
      `📝 ห้องสอบคาถา — ${skill.emoji} ${skill.name} (ด่านที่ ${session.stageIdx + 1}/${session.totalStages})`
    )
    .setDescription(
      `${tier.emoji} **${tier.label}** • สาย${skill.category}\n\n` +
        `🧙 **คำถามจากศาสตราจารย์:**\n${q.prompt}\n\n` +
        `*(เลือกคำตอบที่ถูกต้องด้านล่างเพื่อผ่านด่านนี้! ตอบผิด = สอบตกคืนค่าเรียน 50%)*`
    )
    .setColor(0xe67e22);

  const rows = session.currentChoices.map((ch, idx) =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`skill:exam_pick:${session.stageIdx}:${idx}`)
        .setLabel(ch.label)
        .setStyle(ButtonStyle.Primary)
    )
  );

  return { embeds: [embed], components: rows };
}

// ===== หน้าสรุปผลสอบคาถา (ผ่าน / ไม่ผ่าน ชัดเจน!) =====
function buildExamResultView({
  passed,
  skill,
  tier,
  stageIdx,
  totalStages,
  advLevel,
  pickedLabel = "",
  correctLabel = "",
  lost = 0,
  refund = 0,
  galleonsLeft = 0,
}) {
  if (passed) {
    const missText = formatMiscastPct(getSkillMiscastChance(skill.key, advLevel));
    const embed = new EmbedBuilder()
      .setTitle(`🎉 ผลสอบ: ผ่านแล้ว! — บรรลุ ${skill.emoji} ${skill.name}`)
      .setDescription(
        `✅ **สถานะการสอบ:** **ผ่านครบทุกด่าน (${totalStages}/${totalStages} ด่าน)!**\n` +
          `🏷️ **สายวิชา:** ${skill.category} | **ระดับชั้น:** ${tier.emoji} **${tier.label}**\n\n` +
          `✨ **ผลคาถาในดันเจี้ยน:** ${skill.desc}\n` +
          `⚡ **ผลคาถาใน PvP:** ${skill.pvpDesc}\n` +
          `🎯 **โอกาสร่ายพลาดของคุณ:** **${missText}** *(ที่ Lv.${advLevel})*\n\n` +
          `📌 *คาถานี้ถูกบันทึกเข้าสมุดคาถาถาวรแล้ว! กดปุ่มด้านล่างเพื่อจัดเข้าช่องดันเจี้ยนหรือตั้งเป็นไม้ตาย PvP ได้เลย*`
      )
      .setColor(0x2ecc71);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("จัดสกิลดันเจี้ยน")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:equip_pvp")
        .setLabel("ตั้งสกิล PvP")
        .setEmoji("⚡")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("skill:shop")
        .setLabel("เรียนคาถาอื่นต่อ")
        .setEmoji("🎓")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถาของฉัน")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
    );

    return { embeds: [embed], components: [row] };
  }

  const backlashLine = skill.darkBacklash
    ? "\n🩹 **พลังศาสตร์มืดสะท้อนใส่ตัว!** คุณได้รับ **บาดเจ็บเบา** ถูกหามส่งห้องพยาบาล **5 นาที** *(ค่ารักษา 150 G)*!"
    : "";

  const embed = new EmbedBuilder()
    .setTitle(`💥 ผลสอบ: ไม่ผ่าน! — ${skill.emoji} ${skill.name}`)
    .setDescription(
      `❌ **สถานะการสอบ:** **สอบไม่ผ่าน** *(ตอบผิดในด่านที่ ${stageIdx + 1}/${totalStages})*\n` +
        `🏷️ **สายวิชา:** ${skill.category} | **ระดับชั้น:** ${tier.emoji} **${tier.label}**\n\n` +
        `📝 **คำตอบที่คุณเลือก:** ${pickedLabel}\n` +
        `💡 **คำตอบที่ถูกต้อง:** ${correctLabel}\n\n` +
        `💸 **ค่าสอบซ่อม:** เสีย **-${fmt(lost)} G** *(คืนค่าเล่าเรียน 50% = **+${fmt(refund)} G** • เงินคงเหลือ **${fmt(galleonsLeft)} G**)*${backlashLine}`
    )
    .setColor(0xe74c3c);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`skill:confirm:${skill.key}`)
      .setLabel("ลงสอบซ่อมใหม่")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("skill:shop")
      .setLabel("เลือกเรียนวิชาอื่น")
      .setEmoji("🎓")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("skill:mybook")
      .setLabel("สมุดคาถาของฉัน")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองจัดสกิลดันเจี้ยน 4 ช่อง (แยกแท็บ 4 หมวดหมู่ • กดเพิ่ม/ถอดทีละสกิลได้ข้ามหมวด!) =====
function sortSkillsHighFirst(keys) {
  const rank = { master: 0, high: 1, mid: 2, basic: 3 };
  return [...keys].sort((a, b) => (rank[SKILLS[a]?.tier] ?? 9) - (rank[SKILLS[b]?.tier] ?? 9));
}

function buildEquipDungeonView(userId, notice = "", catId = "dest") {
  const setup = getUserSkillSetup(userId);
  const activeCat = resolveSkillCategory(catId);
  const header = notice ? `> ${notice}\n\n` : "";

  const curLines = setup.dungeonLoadout
    .map((k, i) => {
      const s = SKILLS[k];
      const mpTag = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
      const cdTag = s.cooldown > 0 ? ` • CD ${s.cooldown}` : "";
      return `\`${i + 1}.\` ${s.emoji} **${s.name}** *(${mpTag}${cdTag})*`;
    })
    .join("\n");

  const catAllKeys = SKILL_ORDER.filter((k) => SKILLS[k].category === activeCat.key);
  const catLearnedKeys = sortSkillsHighFirst(
    setup.learned.filter((k) => SKILLS[k]?.category === activeCat.key)
  );

  const catListText =
    catLearnedKeys.length > 0
      ? catLearnedKeys
          .map((k) => {
            const s = SKILLS[k];
            const equipped = setup.dungeonLoadout.includes(k);
            const mpTag = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
            const cdTag = s.cooldown > 0 ? ` • CD ${s.cooldown}` : "";
            return `${equipped ? "✅" : "⬜"} ${s.emoji} **${s.name}** *(${mpTag}${cdTag})*\n> ${s.desc}`;
          })
          .join("\n")
      : `*ยังไม่ได้เรียนสกิลในหมวด **${activeCat.label}** เลย (กด **🎓 เรียนคาถาเพิ่ม** ได้เลย!)*`;

  const options = catLearnedKeys.map((k) => {
    const s = SKILLS[k];
    const equipped = setup.dungeonLoadout.includes(k);
    const mpTag = s.mpCost > 0 ? `-${s.mpCost} MP` : `+${Math.abs(s.mpCost)} MP`;
    const tag = equipped ? " [ใส่อยู่ • กดถอด]" : ` [${mpTag}]`;
    return {
      label: `${s.name}${tag}`.slice(0, 100),
      description: s.desc.slice(0, 95),
      value: k,
      emoji: s.emoji,
    };
  });

  const embed = new EmbedBuilder()
    .setTitle(
      `⚔️ จัดสกิลลงดันเจี้ยน — หมวด ${activeCat.emoji} ${activeCat.label} (${catLearnedKeys.length}/${catAllKeys.length})`
    )
    .setDescription(
      `${header}**🎯 ชุดสกิลปัจจุบัน (${setup.dungeonLoadout.length}/${MAX_DUNGEON_SLOTS} ช่อง):**\n` +
        `${curLines}\n\n` +
        `**${activeCat.emoji} สกิลหมวด${activeCat.label}ที่คุณมี:**\n` +
        `${catListText}`
    )
    .setColor(activeCat.color)
    .setFooter({
      text: "สลับหมวดจากปุ่มด้านล่าง • กดเลือกสกิลเพื่อใส่เพิ่ม หรือกดซ้ำเพื่อถอดออก (ผสมข้ามหมวดได้เลย!)",
    });

  const components = [buildCategoryTabRow("skill:equip_dungeon_c", activeCat.id)];

  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`skill:toggle_dungeon:${activeCat.id}`)
          .setPlaceholder(`${activeCat.emoji} กดใส่ / ถอดสกิลหมวด${activeCat.label}...`)
          .addOptions(options.slice(0, 25))
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถา")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`skill:shop_c:${activeCat.id}`)
        .setLabel("เรียนคาถาเพิ่ม")
        .setEmoji("🎓")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("skill:equip_pvp")
        .setLabel("ตั้งสกิล PvP")
        .setEmoji("⚡")
        .setStyle(ButtonStyle.Success)
    )
  );

  return { embeds: [embed], components };
}

// ===== มุมมองเลือกสกิลประจำตัว PvP (แยกแท็บ 4 หมวดหมู่!) =====
function buildEquipPvpView(userId, notice = "", catId = "dest") {
  const setup = getUserSkillSetup(userId);
  const activeCat = resolveSkillCategory(catId);
  const cur = SKILLS[setup.pvpSignature];
  const header = notice ? `> ${notice}\n\n` : "";

  const catPvpKeys = sortSkillsHighFirst(
    setup.learned.filter(
      (k) => !SKILLS[k]?.dungeonOnly && SKILLS[k]?.category === activeCat.key
    )
  );

  const listText =
    catPvpKeys.length > 0
      ? catPvpKeys
          .map((k) => {
            const s = SKILLS[k];
            const isCur = k === setup.pvpSignature;
            const costTag = s.pvpCost > 0 ? `-${s.pvpCost}` : `+${Math.abs(s.pvpCost)}`;
            return `${isCur ? "⭐" : "⬜"} ${s.emoji} **${s.name}** *(${costTag} แรง)* — ${s.pvpDesc}`;
          })
          .join("\n")
      : `*ยังไม่มีสกิลที่ใช้ใน PvP ได้ในหมวด **${activeCat.label}** (มหาคาถาดันเจี้ยนห้ามใช้ใน PvP)*`;

  const options = catPvpKeys.map((k) => {
    const s = SKILLS[k];
    return {
      label: `${s.name} (${s.pvpCost > 0 ? `-${s.pvpCost}` : `+${Math.abs(s.pvpCost)}`} แรง)`.slice(0, 100),
      description: s.pvpDesc.slice(0, 95),
      value: k,
      emoji: s.emoji,
      default: k === setup.pvpSignature,
    };
  });

  const embed = new EmbedBuilder()
    .setTitle(`⚡ ตั้งสกิล PvP — หมวด ${activeCat.emoji} ${activeCat.label}`)
    .setDescription(
      `${header}⭐ **กำลังตั้งอยู่:** ${cur.emoji} **${cur.name}** *(พลาด ${Math.round(getSkillMiscastChance(cur.key, setup.level) * 100)}%)*\n` +
        `└ ${cur.pvpDesc}\n\n` +
        `**${activeCat.emoji} สกิลหมวด${activeCat.label}ที่ใช้ใน PvP ได้:**\n` +
        `${listText}`
    )
    .setColor(activeCat.color);

  const components = [buildCategoryTabRow("skill:equip_pvp_c", activeCat.id)];
  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`skill:set_pvp:${activeCat.id}`)
          .setPlaceholder(`⚡ เลือกสกิล PvP หมวด${activeCat.label}...`)
          .addOptions(options.slice(0, 25))
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("skill:equip_dungeon")
        .setLabel("จัดสกิลดันเจี้ยน")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("skill:mybook")
        .setLabel("สมุดคาถา")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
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
    if (
      interaction.customId === "skill:buy_select" ||
      interaction.customId.startsWith("skill:buy_select:")
    ) {
      const catId = interaction.customId.split(":")[2] || "dest";
      const skillKey = interaction.values[0];
      const skill = SKILLS[skillKey];
      if (!skill) return false;

      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      if (u.learnedSkills.includes(skillKey)) {
        await interaction.update(
          buildSkillShopView(userId, `✅ มึงเรียนผ่าน **${skill.name}** ไปแล้วเพื่อน!`, catId)
        );
        return true;
      }
      if (!hasPrereqMet(u.learnedSkills, skillKey)) {
        const pre = SKILLS[skill.prereq];
        await interaction.update(
          buildSkillShopView(
            userId,
            `🔒 ยังลงเรียน **${skill.name}** ไม่ได้เพื่อน! ต้องเรียนและสอบผ่าน ${pre.emoji} **${pre.name}** ในสาย${skill.category}ก่อนนะ!`,
            catId
          )
        );
        return true;
      }

      // แสดงใบลงทะเบียนเรียน & ยืนยันค่าเรียน/สเตมิน่าก่อนเริ่มสอบ!
      await interaction.update(buildEnrollConfirmView(userId, skillKey));
      return true;
    }

    // ใส่ / ถอดสกิลดันเจี้ยนทีละสกิลแบบแยกหมวดหมู่!
    if (interaction.customId.startsWith("skill:toggle_dungeon:")) {
      const catId = interaction.customId.split(":")[2] || "dest";
      const chosenKey = interaction.values[0];
      const skill = SKILLS[chosenKey];
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      const setup = getUserSkillSetup(userId);

      if (!skill || !setup.learned.includes(chosenKey)) {
        await interaction.update(
          buildEquipDungeonView(userId, "❌ ยังไม่ได้เรียนสกิลนี้เพื่อน", catId)
        );
        return true;
      }

      const cur = [...setup.dungeonLoadout];
      let notice = "";
      if (cur.includes(chosenKey)) {
        if (cur.length <= 1) {
          notice = "⚠️ ต้องเหลือสกิลลงดันเจี้ยนไว้อย่างน้อย 1 สกิลนะเพื่อน!";
        } else {
          u.dungeonLoadout = cur.filter((k) => k !== chosenKey);
          saveRpgStats(stats);
          notice = `🗑️ ถอด ${skill.emoji} **${skill.name}** ออกจากชุดแล้ว *(เหลือ ${u.dungeonLoadout.length}/${MAX_DUNGEON_SLOTS} ช่อง)*`;
        }
      } else if (cur.length < MAX_DUNGEON_SLOTS) {
        u.dungeonLoadout = [...cur, chosenKey];
        saveRpgStats(stats);
        notice = `✅ ใส่ ${skill.emoji} **${skill.name}** เข้าชุดเรียบร้อย! *(${u.dungeonLoadout.length}/${MAX_DUNGEON_SLOTS} ช่อง)*`;
      } else {
        const replaced = SKILLS[cur[0]];
        u.dungeonLoadout = [...cur.slice(1), chosenKey];
        saveRpgStats(stats);
        notice = `🔄 ช่องเต็ม (4/4) — สลับถอด ${replaced.emoji} **${replaced.shortLabel}** แล้วใส่ ${skill.emoji} **${skill.name}** แทนเรียบร้อย!`;
      }

      await interaction.update(buildEquipDungeonView(userId, notice, catId));
      return true;
    }

    // รองรับเมนูเลือกแบบเก่าถ้ามีข้อความเปิดค้างไว้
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

    // ⬆️ อัปเกรดคาถาเฉพาะทางเป็นขั้นกว่า (+1 ถึง +5 MAX!)
    if (interaction.customId === "skill:spec_upgrade_do") {
      const skillKey = interaction.values[0];
      const s = SKILLS[skillKey];
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);

      if (
        !s ||
        !s.specialtyOnly ||
        u.specialty !== s.specialtyOnly ||
        !u.learnedSkills.includes(skillKey)
      ) {
        await interaction.update(
          buildSpecialtyUpgradeView(
            userId,
            "❌ คุณยังไม่ได้เรียนคาถาเฉพาะทางท่านี้ครับ!"
          )
        );
        return true;
      }

      const curLv = Math.max(0, Math.min(SKILL_UPGRADE_MAX, Number(u.skillUpgrades?.[skillKey]) || 0));
      if (curLv >= SKILL_UPGRADE_MAX) {
        await interaction.update(
          buildSpecialtyUpgradeView(
            userId,
            `👑 ${s.emoji} **${s.name}** อยู่ที่ขั้นเทพสูงสุด **+${SKILL_UPGRADE_MAX} MAX** แล้วครับ!`
          )
        );
        return true;
      }

      const nextInfo = getSkillUpgradeInfo(curLv + 1);
      const eco = loadEconomy();
      const ecoUser = getEconomyUser(eco, userId);
      if ((ecoUser.galleons || 0) < nextInfo.cost) {
        await interaction.update(
          buildSpecialtyUpgradeView(
            userId,
            `❌ เงินไม่พออัปเกรด ${s.emoji} **${s.shortLabel} → +${nextInfo.level}** *(ต้องใช้ **${fmt(nextInfo.cost)} G** • มี **${fmt(ecoUser.galleons)} G**)*`
          )
        );
        return true;
      }

      ecoUser.galleons -= nextInfo.cost;
      if (!u.skillUpgrades || typeof u.skillUpgrades !== "object") u.skillUpgrades = {};
      u.skillUpgrades[skillKey] = nextInfo.level;
      saveEconomy(eco);
      saveRpgStats(stats);
      flushAllCaches();

      await interaction.update(
        buildSpecialtyUpgradeView(
          userId,
          `🎉⬆️ อัปเกรด ${s.emoji} **${s.name}** ขึ้นเป็น **${nextInfo.label}** สำเร็จ!! *(จ่าย -${fmt(nextInfo.cost)} G • พลัง +${Math.round((nextInfo.powerMult - 1) * 100)}% • มานา -${nextInfo.mpDiscount}${nextInfo.cdReduce > 0 ? " • คูลดาวน์ -1 ตา!" : ""})*`
        )
      );

      if (nextInfo.level >= SKILL_UPGRADE_MAX) {
        await sendSkillPublicAnnouncement(
          interaction,
          `👑🔥 **บรรลุคาถาขั้นเทพสูงสุด (+5 MAX)!!** <@${userId}> อัปเกรด ${s.emoji} **${s.name}** ถึงระดับ **+5 MAX** *(พลัง +110% • มานา -25 • คริ +20% • CD -1 ตา!)*!!`
        );
      }
      return true;
    }

    // 🌿 เรียนคาถาสายย่อยเฉพาะทาง (เฉพาะผู้ที่ปลุกพลังสายหลักนั้นแล้ว!)
    if (interaction.customId === "skill:spec_learn") {
      const skillKey = interaction.values[0];
      const s = SKILLS[skillKey];
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      if (!s || !s.specialtyOnly || u.specialty !== s.specialtyOnly) {
        await interaction.update(
          buildSpecialtySpellsView(
            userId,
            "❌ คาถานี้ไม่ได้อยู่ในสายเฉพาะทางปัจจุบันของคุณครับ!"
          )
        );
        return true;
      }
      if (u.learnedSkills.includes(skillKey)) {
        await interaction.update(
          buildSpecialtySpellsView(userId, `✅ คุณเรียน **${s.name}** ไปแล้ว!`)
        );
        return true;
      }
      if (!hasPrereqMet(u.learnedSkills, skillKey)) {
        const pre = SKILLS[s.prereq];
        await interaction.update(
          buildSpecialtySpellsView(
            userId,
            `🔒 ต้องเรียน ${pre?.emoji || ""} **${pre?.name || s.prereq}** ในสายย่อยนี้ก่อนนะครับ!`
          )
        );
        return true;
      }

      const eco = loadEconomy();
      const ecoUser = getEconomyUser(eco, userId);
      if ((ecoUser.galleons || 0) < s.price) {
        await interaction.update(
          buildSpecialtySpellsView(
            userId,
            `❌ เงินไม่พอเรียน ${s.emoji} **${s.name}** *(ต้องใช้ **${fmt(s.price)} G** • มี **${fmt(ecoUser.galleons)} G**)*`
          )
        );
        return true;
      }

      ecoUser.galleons -= s.price;
      u.learnedSkills.push(skillKey);
      saveEconomy(eco);
      saveRpgStats(stats);
      flushAllCaches();

      await interaction.update(
        buildSpecialtySpellsView(
          userId,
          `🎉🌿 เรียนคาถาสายย่อย ${s.emoji} **${s.name}** สำเร็จ!! *(จ่าย -${fmt(s.price)} G — กด **⚔️ จัดสกิลดันเจี้ยน** เพื่อติดตั้งได้เลย!)*`
        )
      );
      return true;
    }

    if (
      interaction.customId === "skill:set_pvp" ||
      interaction.customId.startsWith("skill:set_pvp:")
    ) {
      const catId = interaction.customId.split(":")[2] || "dest";
      const chosen = interaction.values[0];
      const stats = loadRpgStats();
      const u = getRpgUser(stats, userId);
      if (!SKILLS[chosen] || !u.learnedSkills.includes(chosen)) {
        await interaction.update(
          buildEquipPvpView(userId, "❌ ยังไม่ได้เรียนสกิลนี้เพื่อน", catId)
        );
        return true;
      }
      if (SKILLS[chosen].dungeonOnly) {
        await interaction.update(
          buildEquipPvpView(
            userId,
            `⛔ มหาคาถา **${SKILLS[chosen].name}** ใช้ได้เฉพาะลง **#ดันเจี้ยน** เท่านั้น (ห้ามใช้ใน PvP เพื่อความสมดุล!)`,
            catId
          )
        );
        return true;
      }
      u.pvpSignature = chosen;
      saveRpgStats(stats);

      const s = SKILLS[chosen];
      await interaction.update(
        buildEquipPvpView(
          userId,
          `✅ ตั้งสกิลประจำตัว PvP เป็น ${s.emoji} **${s.name}** เรียบร้อย! *(พร้อมใช้ในลานประลอง 1v1 / 3v3 / 5v5!)*`,
          catId
        )
      );
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  if (action === "spec_menu") {
    await respond(buildSpecialtyMenuView(userId));
    return true;
  }

  if (action === "spec_spells") {
    await respond(buildSpecialtySpellsView(userId));
    return true;
  }

  if (action === "spec_upgrade_menu") {
    await respond(buildSpecialtyUpgradeView(userId));
    return true;
  }

  if (action === "spec_pick") {
    const pathKey = parts[2];
    await respond(buildSpecialtyConfirmView(userId, pathKey));
    return true;
  }

  if (action === "spec_confirm") {
    const pathKey = parts[2];
    const el = checkSpecialtyEligibility(userId, pathKey);
    if (!el.ok) {
      await respond(
        buildSpecialtyMenuView(
          userId,
          "❌ เงื่อนไขยังไม่ครบ (เช็กเลเวล, ชั้นดันเจี้ยน, จำนวนสกิลสายนั้น, และเงินสดให้ครบก่อนนะครับ!)"
        )
      );
      return true;
    }

    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    const stats = loadRpgStats();
    const u = getRpgUser(stats, userId);

    ecoUser.galleons -= el.cost;
    let switchLog = "";
    if (el.isSwitch && el.curSpecInfo) {
      const oldKeys = new Set(getAllSpecialtySkillKeys(el.curSpecInfo.key));
      const prevLv = u.level;
      u.level = Math.max(1, u.level - SPEC_SWITCH_LEVEL_PENALTY);
      u.xp = 0;
      u.learnedSkills = u.learnedSkills.filter((k) => !oldKeys.has(k));
      u.dungeonLoadout = u.dungeonLoadout.filter((k) => !oldKeys.has(k));
      if (u.skillUpgrades && typeof u.skillUpgrades === "object") {
        for (const k of oldKeys) delete u.skillUpgrades[k];
      }
      if (u.dungeonLoadout.length === 0) {
        u.dungeonLoadout = ["slash", "heavy", "shield", "heal"];
      }
      switchLog = ` *(เปลี่ยนจาก ${el.curSpecInfo.emoji} ${el.curSpecInfo.title}: หัก -${fmt(el.cost)} G • Lv.${prevLv}→Lv.${u.level} • ลบคาถาเฉพาะทางสายเก่าทั้งหมดถาวร!)*`;
    }

    u.specialty = pathKey;
    const newUlt = el.path.ultimateKey;
    if (!u.learnedSkills.includes(newUlt)) {
      u.learnedSkills.push(newUlt);
    }

    saveEconomy(eco);
    saveRpgStats(stats);
    flushAllCaches();

    const ultSkill = SKILLS[newUlt];
    await respond(
      buildSpecialtyMenuView(
        userId,
        `🎉🌟 ปลุกพลังสายเฉพาะทาง ${el.path.emoji} **${el.path.title}** สำเร็จ!! ได้รับมหาคาถาขั้นกว่า ${ultSkill.emoji} **${ultSkill.name}** เข้าสมุดคาถาแล้ว! *(ไปกด **⚔️ จัดสกิลดันเจี้ยน** เพื่อติดตั้งได้เลย)*${switchLog}`
      )
    );

    await sendSkillPublicAnnouncement(
      interaction,
      `🌟🔥 **ปลุกพลังสายเฉพาะทาง!!** <@${userId}> บรรลุสาย ${el.path.emoji} **${el.path.title}** และได้รับมหาคาถาขั้นกว่า ${ultSkill.emoji} **${ultSkill.name}**!!`
    );
    return true;
  }

  if (action === "mybook") {
    await respond(buildMySpellbookView(userId, displayName));
    return true;
  }
  if (action === "shop") {
    await respond(buildSkillShopView(userId));
    return true;
  }
  if (action === "shop_c") {
    await respond(buildSkillShopView(userId, "", parts[2] || "dest"));
    return true;
  }
  if (action === "equip_dungeon") {
    await respond(buildEquipDungeonView(userId));
    return true;
  }
  if (action === "equip_dungeon_c") {
    await respond(buildEquipDungeonView(userId, "", parts[2] || "dest"));
    return true;
  }
  if (action === "equip_dungeon_p") {
    await respond(buildEquipDungeonView(userId, "", "dest"));
    return true;
  }
  if (action === "equip_pvp") {
    await respond(buildEquipPvpView(userId));
    return true;
  }
  if (action === "equip_pvp_c") {
    await respond(buildEquipPvpView(userId, "", parts[2] || "dest"));
    return true;
  }
  if (action === "equip_pvp_p") {
    await respond(buildEquipPvpView(userId, "", "dest"));
    return true;
  }
  if (action === "confirm") {
    const skillKey = parts[2];
    const skill = SKILLS[skillKey];
    if (!skill) return false;
    const stats = loadRpgStats();
    const u = getRpgUser(stats, userId);
    if (u.learnedSkills.includes(skillKey)) {
      await respond(buildSkillShopView(userId, `✅ มึงบรรลุ **${skill.name}** ไปแล้วเพื่อน!`));
      return true;
    }
    if (!hasPrereqMet(u.learnedSkills, skillKey)) {
      const pre = SKILLS[skill.prereq];
      await respond(
        buildSkillShopView(
          userId,
          `🔒 ต้องผ่านวิชา ${pre.emoji} **${pre.name}** ก่อนนะเพื่อน!`
        )
      );
      return true;
    }
    await respond(buildEnrollConfirmView(userId, skillKey));
    return true;
  }

  // ===== เริ่มเข้าห้องสอบคาถา (หักค่าเรียน + สเตมิน่า) =====
  if (action === "exam_start") {
    const skillKey = parts[2];
    const skill = SKILLS[skillKey];
    if (!skill) return false;
    const tier = getSkillTier(skillKey);

    const stats = loadRpgStats();
    const u = getRpgUser(stats, userId);
    if (u.learnedSkills.includes(skillKey)) {
      await interaction.update(
        buildSkillShopView(userId, `✅ มึงบรรลุ **${skill.name}** ไปแล้วเพื่อน!`)
      );
      return true;
    }
    if (!hasPrereqMet(u.learnedSkills, skillKey)) {
      const pre = SKILLS[skill.prereq];
      await interaction.update(
        buildSkillShopView(
          userId,
          `🔒 ต้องผ่านวิชา ${pre.emoji} **${pre.name}** ก่อนนะเพื่อน!`
        )
      );
      return true;
    }

    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    const hasCoupon = Boolean(ecoUser.buffs?.skillCoupon50);
    const paidTuition = hasCoupon ? Math.floor(skill.price * 0.5) : skill.price;
    if (ecoUser.galleons < paidTuition) {
      await interaction.update(
        buildSkillShopView(
          userId,
          `❌ เงินไม่พอจ่ายค่าเล่าเรียน **${skill.name}** *(ต้องการ **${fmt(paidTuition)} G** มี **${fmt(ecoUser.galleons)} G**)*`
        )
      );
      return true;
    }

    // เช็กและหักสเตมิน่าก่อนเข้าเรียน
    const energyRes = consumeEnergy(userId, tier.staminaCost);
    if (!energyRes.ok) {
      const low = buildLowEnergyReply(energyRes);
      await interaction.update({
        content: low.content,
        embeds: [],
        components: low.components,
      });
      return true;
    }

    // หักค่าเล่าเรียน (โหลด eco ใหม่หลัง consumeEnergy เพื่อให้ cache sync)
    const eco2 = loadEconomy();
    const ecoUser2 = getEconomyUser(eco2, userId);
    ecoUser2.galleons -= paidTuition;
    if (hasCoupon && ecoUser2.buffs?.skillCoupon50) {
      delete ecoUser2.buffs.skillCoupon50;
    }
    saveEconomy(eco2);

    const bank = EXAM_BANKS[skill.category] || EXAM_BANKS["ทำลายล้าง"];
    const pickedQs = [...bank]
      .sort(() => Math.random() - 0.5)
      .slice(0, tier.stages);

    const session = {
      skillKey,
      paidTuition,
      stageIdx: 0,
      totalStages: pickedQs.length,
      questions: pickedQs,
      currentChoices: pickedQs[0].choices
        .map((c) => ({ ...c }))
        .sort(() => Math.random() - 0.5),
      createdAt: Date.now(),
    };
    activeExamSessions.set(userId, session);

    await interaction.update(buildExamStageView(session));
    return true;
  }

  // ===== ตอบข้อสอบแต่ละด่าน =====
  if (action === "exam_pick") {
    const expectedStage = parseInt(parts[2], 10);
    const choiceIdx = parseInt(parts[3], 10);
    const session = activeExamSessions.get(userId);

    if (
      !session ||
      session.stageIdx !== expectedStage ||
      Date.now() - session.createdAt > EXAM_SESSION_TTL_MS
    ) {
      activeExamSessions.delete(userId);
      await interaction.update(
        buildSkillShopView(userId, "⌛ ห้องสอบหมดเวลาแล้วเพื่อน ลงทะเบียนเรียนใหม่ได้เลย")
      );
      return true;
    }

    const skill = SKILLS[session.skillKey];
    const tier = getSkillTier(session.skillKey);
    const picked = session.currentChoices[choiceIdx];
    if (!picked) return false;

    // 💥 ตอบผิด = สอบตก! (คืนค่าเล่าเรียน 50% + สายศาสตร์มืดระดับสูงติดบาดเจ็บเบา!)
    if (!picked.correct) {
      activeExamSessions.delete(userId);
      const basePaid = typeof session.paidTuition === "number" ? session.paidTuition : skill.price;
      const refund = Math.floor(basePaid * 0.5);
      const lost = basePaid - refund;
      const eco = loadEconomy();
      const ecoUser = getEconomyUser(eco, userId);
      ecoUser.galleons += refund;
      saveEconomy(eco);

      const correctChoice =
        session.currentChoices.find((c) => c.correct) ||
        session.questions[session.stageIdx]?.choices?.find((c) => c.correct);

      await interaction.update(
        buildExamResultView({
          passed: false,
          skill,
          tier,
          stageIdx: session.stageIdx,
          totalStages: session.totalStages,
          pickedLabel: picked.label,
          correctLabel: correctChoice?.label || "-",
          lost,
          refund,
          galleonsLeft: ecoUser.galleons,
        })
      );

      const darkNote = skill.darkBacklash
        ? " • 🩹 โดนศาสตร์มืดสะท้อนส่งห้องพยาบาล!"
        : "";
      await sendSkillPublicAnnouncement(
        interaction,
        `💥 **สอบไม่ผ่าน!** <@${userId}> สอบฝึกคาถา ${tier.emoji}${skill.emoji} **${skill.name}** พลาดในด่านที่ ${session.stageIdx + 1}/${session.totalStages} *(คืนค่าเรียน 50%${darkNote})*`
      );

      if (skill.darkBacklash) {
        await sendToHospital(interaction.client, [userId], {
          severity: "light",
          reason: `สอบฝึกคาถาศาสตร์มืด ${skill.name} พลาดจนพลังสะท้อนใส่ตัว`,
          guildId: interaction.guildId || null,
        });
      }
      return true;
    }

    // ผ่านด่านนี้ -> ถ้ายังมีด่านต่อไป ขึ้นด่านถัดไป!
    if (session.stageIdx + 1 < session.totalStages) {
      session.stageIdx += 1;
      session.currentChoices = session.questions[session.stageIdx].choices
        .map((c) => ({ ...c }))
        .sort(() => Math.random() - 0.5);
      session.createdAt = Date.now();
      await interaction.update(buildExamStageView(session));
      return true;
    }

    // 🎉 สอบผ่านครบทุกด่าน! บรรลุคาถาถาวร!
    activeExamSessions.delete(userId);
    const stats = loadRpgStats();
    const u = getRpgUser(stats, userId);
    if (!u.learnedSkills.includes(skill.key)) {
      u.learnedSkills.push(skill.key);
      saveRpgStats(stats);
    }

    await interaction.update(
      buildExamResultView({
        passed: true,
        skill,
        tier,
        stageIdx: session.stageIdx,
        totalStages: session.totalStages,
        advLevel: u.level,
      })
    );

    const pubMsg =
      skill.tier === "high" || skill.tier === "master"
        ? `🎓✨ **สอบผ่านแล้ว!!** <@${userId}> บรรลุหลักสูตร **${tier.emoji} ${tier.label}** — ได้รับคาถา ${skill.emoji} **${skill.name}** ถาวรแล้ว!!`
        : `🎓 **สอบผ่าน!** <@${userId}> เรียนจบคาถา ${tier.emoji}${skill.emoji} **${skill.name}** *(ผ่าน ${session.totalStages}/${session.totalStages} ด่าน)* แล้ว!`;
    await sendSkillPublicAnnouncement(interaction, pubMsg);
    return true;
  }

  return false;
}

module.exports = {
  SKILLS,
  SKILL_ORDER,
  SPELL_TIERS,
  SPECIALTY_PATHS,
  SPECIALTY_ORDER,
  SPEC_MIN_LEVEL,
  SPEC_MIN_FLOOR,
  SPEC_MIN_CAT_SKILLS,
  SPEC_MIN_CAT_MASTER,
  SPEC_ENTRY_COST,
  SPEC_SWITCH_COST,
  SPEC_SWITCH_LEVEL_PENALTY,
  SKILL_UPGRADE_MAX,
  SKILL_UPGRADE_TIERS,
  SCROLL_MISCAST_CHANCE,
  MAX_DUNGEON_SLOTS,
  getSkillTier,
  getSkillUpgradeInfo,
  getEffectiveSkillMpCost,
  getSkillMiscastChance,
  getScrollMiscastChance,
  formatMiscastPct,
  isSkillCommand,
  getUserSkillSetup,
  getAllSpecialtySkillKeys,
  checkSpecialtyEligibility,
  buildSpecialtySpellsView,
  buildSpecialtyUpgradeView,
  buildSkillPanelPayload,
  buildMySpellbookView,
  handleSkillCommand,
  handleSkillInteraction,
  setOnSkillPublicEvent,
};
