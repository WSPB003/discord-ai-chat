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
const { SHOP_ITEMS, getArmorEffectiveInfo, getEquipmentBonusSummary } = require("./shop");
const { rollFreeBoxDrop } = require("./gacha");
const { GEMS, getWandEffectiveInfo } = require("./mining");
const {
  triggerCompanionSkillInDungeon,
  grantCompanionDungeonXp,
} = require("./pets");
const {
  SKILLS,
  SPECIALTY_PATHS,
  getSkillUpgradeInfo,
  getEffectiveSkillMpCost,
  getSkillMiscastChance,
  getScrollMiscastChance,
  formatMiscastPct,
  getUserSkillSetup,
} = require("./skills");
const {
  MAX_ENERGY,
  getEnergyState,
  checkEnergyEnough,
  consumeEnergy,
  restoreEnergy,
  buildLowEnergyReply,
} = require("./stamina");
const { getJailStatus } = require("./jail");
const { getHospitalStatus, sendToHospital } = require("./hospital");

const MAX_FLOOR = 30;
const DE_MAX_FLOOR = 50; // ดันเจี้ยนที่ 2: ป้อมปราการผู้เสพความตาย (50 ชั้น)
const DE_UNLOCK_OLD_FLOOR = 25; // ต้องผ่านหอคอยฮอกวอตส์ชั้น 25 ก่อน!
const HALLOWS_MAX_FLOOR = 30; // ดันเจี้ยนที่ 3: เครื่องรางยมทูต (แดนจิตใจ • 30 ชั้น)
const MIND_SELF_BREAK_CHANCE = 0.15; // โอกาสหลุดจากการครอบงำจิตใจได้เอง 15%/เทิร์น
const MIND_CURSE_BREAK_SUCCESS_CHANCE = 0.65; // โอกาสปลดคำสาปจิตใจสำเร็จเมื่อทุกคนในทีมกดร่วมใจ 65%
const PARTY_MIN_PLAYERS = 2; // ลงตี้ได้ตั้งแต่ 2 คนขึ้นไป ไม่จำกัดจำนวนคน!
const PARTY_LOBBY_TTL_MS = 2 * 60 * 1000;
const PARTY_TURN_TIMEOUT_MS = 15 * 1000;
const SOLO_TTL_MS = 10 * 60 * 1000;

const ASSETS_DIR = path.join(__dirname, "assets");
const DUNGEON_BANNER_FILE = path.join(ASSETS_DIR, "dungeon-banner.png");
const DUNGEON_BANNER_NAME = "dungeon-banner.png";

const activeSoloRuns = new Map(); // userId -> run
const partyDungeons = new Map(); // partyId -> lobby/battle
let partySeq = 1;
let onDungeonPublicEvent = null;

function setOnDungeonPublicEvent(cb) {
  onDungeonPublicEvent = typeof cb === "function" ? cb : null;
}

function hasActiveDungeonPartyInChannel(channelId) {
  if (!channelId) return false;
  for (const p of partyDungeons.values()) {
    if (p.channelId === channelId) return true;
  }
  return false;
}

function isUserInAnyDungeonParty(userId) {
  for (const p of partyDungeons.values()) {
    if (p.members.some((m) => m.id === userId)) return p;
  }
  return null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function makeHpBar(cur, max, len = 7, color = "🟩") {
  const ratio = Math.max(0, Math.min(1, cur / Math.max(1, max)));
  const filled = cur > 0 ? Math.max(1, Math.round(ratio * len)) : 0;
  return color.repeat(filled) + "⬛".repeat(len - filled);
}

function getPlayerHpBarEmoji(hp, maxHp) {
  const ratio = hp / Math.max(1, maxHp);
  if (ratio <= 0.25) return "🟥";
  if (ratio <= 0.5) return "🟨";
  return "🟩";
}

function buildDungeonBannerAttachment() {
  if (!fs.existsSync(DUNGEON_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(DUNGEON_BANNER_FILE, {
      name: DUNGEON_BANNER_NAME,
    }),
    url: `attachment://${DUNGEON_BANNER_NAME}`,
  };
}

function isDungeonCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!dungeon" ||
    cmd === "!ดัน" ||
    cmd === "!ดันเจี้ยน" ||
    cmd === "!tower" ||
    cmd === "!หอคอย"
  );
}

// ===== ข้อมูล 6 โซน (30 ชั้น) + บอสประจำทุก 5 ชั้น =====
const ZONES = [
  {
    index: 1,
    start: 1,
    end: 5,
    emoji: "🌲",
    name: "ป่าต้องห้ามรอบนอก",
    mobs: ["แมงมุมป่าต้องห้าม", "พิกซี่คอร์นิชคลั่ง", "โบว์ทรัคเกิลยักษ์", "หมาป่าเงามืด"],
    bossName: "🕷️ ราชาแมงมุมอาราก็อก",
    bossSkill: "พ่นพิษแมงมุมยักษ์",
    bossTrophy: "เขี้ยวราชาแมงมุมอาราก็อก",
    gems: ["quartz", "emerald"],
  },
  {
    index: 2,
    start: 6,
    end: 10,
    emoji: "🕯️",
    name: "คุกใต้ดินฮอกวอตส์",
    mobs: ["ผีเกราะอัศวิน", "ก็อบลินกบฏ", "อิมป์คุกใต้ดิน", "โทรลล์เฝ้าทางเดิน"],
    bossName: "🧌 โทรลล์ภูเขาคลั่ง",
    bossSkill: "ฟาดกระบองยักษ์แผ่นดินสะเทือน",
    bossTrophy: "เศษกระบองโทรลล์ภูเขา",
    gems: ["emerald", "sapphire"],
  },
  {
    index: 3,
    start: 11,
    end: 15,
    emoji: "🐍",
    name: "ห้องแห่งความลับ",
    mobs: ["งูพิษสลีธีริน", "เงาสะท้อนต้องคำสาป", "แมงป่องศิลา", "ผู้เฝ้าประตูงู"],
    bossName: "🐍 บาซิลิสก์พันปี",
    bossSkill: "สายตาสาปศิลาและเขี้ยวพิษ",
    bossTrophy: "เขี้ยวบาซิลิสก์พันปี",
    gems: ["sapphire", "amethyst"],
  },
  {
    index: 4,
    start: 16,
    end: 20,
    emoji: "👻",
    name: "ป้อมอัซคาบันร้าง",
    mobs: ["วิญญาณอาฆาต", "ผู้คุมวิญญาณฝึกหัด", "หมาดำทมิฬ", "เงาแห่งความสิ้นหวัง"],
    bossName: "👻 จอมผู้คุมวิญญาณ",
    bossSkill: "จุมพิตดูดวิญญาณเยือกแข็ง",
    bossTrophy: "เศษผ้าคลุมผู้คุมวิญญาณ",
    gems: ["sapphire", "amethyst", "ruby"],
  },
  {
    index: 5,
    start: 21,
    end: 25,
    emoji: "🐉",
    name: "รังมังกรฮังการี",
    mobs: ["ลูกมังกรเพลิง", "ไวเวิร์นเกล็ดเหล็ก", "ซาลาแมนเดอร์ลาวา", "องครักษ์รังมังกร"],
    bossName: "🐉 มังกรหางหนามฮังการี",
    bossSkill: "พ่นไฟมังกรแผดเผาทั้งสนาม",
    bossTrophy: "เกล็ดมังกรหางหนามทองคำ",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 6,
    start: 26,
    end: 30,
    emoji: "💀",
    name: "วิหารผู้เสพความตาย",
    mobs: ["ผู้เสพความตายหน้ากากเงิน", "มนุษย์หมาป่าเกรย์แบ็ก", "อัศวินศาสตร์มืด", "ขุนพลเบลลาทริกซ์"],
    bossName: "💀 จอมมารโวลเดอมอร์",
    bossSkill: "คำสาปศาสตร์มืดแห่งความตาย",
    bossTrophy: "ตรามารแห่งโวลเดอมอร์",
    gems: ["amethyst", "ruby"],
  },
];

function getZoneForFloor(floor) {
  return ZONES.find((z) => floor >= z.start && floor <= z.end) || ZONES[0];
}

// ===== ☠️ ดันเจี้ยนที่ 2: ป้อมปราการผู้เสพความตาย (10 โซน • 50 ชั้น • ของดรอปดีกว่าเดิม + ลุ้นกล่องสุ่ม!) =====
const DE_ZONES = [
  {
    index: 1,
    start: 1,
    end: 5,
    emoji: "🏚️",
    name: "คฤหาสน์ริดเดิลร้าง",
    mobs: ["สาวกหน้ากากดำ", "งูอาถรรพ์ริดเดิล", "ยามเสพความตายฝึกหัด", "มือสังหารเงา"],
    bossName: "🐍 นากินีอสรพิษทมิฬ",
    bossSkill: "เขี้ยวพิษฮอร์ครักซ์รัดสังหาร",
    bossTrophy: "เกล็ดอสรพิษนากินี",
    gems: ["sapphire", "amethyst"],
  },
  {
    index: 2,
    start: 6,
    end: 10,
    emoji: "🌑",
    name: "ป่าอาถรรพ์ผู้เสพความตาย",
    mobs: ["นักล่าสนัชเชอร์", "มนุษย์หมาป่าคลั่ง", "นักเวทศาสตร์มืดเร่ร่อน", "สุนัขล่าเนื้อทมิฬ"],
    bossName: "🐺 เฟนเรียร์ เกรย์แบ็ก (อัลฟ่าคลั่ง)",
    bossSkill: "กรงเล็บสีเลือดฉีกกระชากทั้งสนาม",
    bossTrophy: "กรงเล็บอัลฟ่าเกรย์แบ็ก",
    gems: ["sapphire", "amethyst", "ruby"],
  },
  {
    index: 3,
    start: 11,
    end: 15,
    emoji: "🏛️",
    name: "กองปริศนากระทรวงต้องคำสาป",
    mobs: ["ผู้เสพความตายหน้ากากเงิน", "ผู้คุมลูกแก้วพยากรณ์", "นักฆ่าในเงาเสาหิน", "องครักษ์มัลฟอย"],
    bossName: "🎭 ลูเซียส มัลฟอย (ขุนนางหน้ากากเงิน)",
    bossSkill: "ไม้เท้าหัวอสรพิษฟาดสายฟ้ามืด",
    bossTrophy: "หน้ากากเงินตระกูลมัลฟอย",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 4,
    start: 16,
    end: 20,
    emoji: "⛓️",
    name: "คุกใต้ดินคฤหาสน์มัลฟอย",
    mobs: ["ผู้คุมทรมานคุกใต้ดิน", "วิญญาณนักโทษอาฆาต", "ผู้เสพความตายมือเปื้อนเลือด", "นักรบศาสตร์มืด"],
    bossName: "🩸 ปีเตอร์ เพ็ตติกรูว์ (หางหนอนมือเงิน)",
    bossSkill: "มือเงินเวทมนตร์รัดวิญญาณ",
    bossTrophy: "มือเงินเวทมนตร์",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 5,
    start: 21,
    end: 25,
    emoji: "🔥",
    name: "หอคอยศาสตร์มืดแคร์โรว์",
    mobs: ["อาจารย์ศาสตร์มืดเถื่อน", "ผู้คลั่งเพลิงปีศาจ", "ขุนพลโดโลฮอฟเงา", "นักรบตรามาร"],
    bossName: "🔥 พี่น้องแคร์โรว์ & อันโตนิน โดโลฮอฟ",
    bossSkill: "เพลิงปีศาจ & คำสาปสีม่วงทะลวงเกราะ",
    bossTrophy: "ตราเพลิงศาสตร์มืดแคร์โรว์",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 6,
    start: 26,
    end: 30,
    emoji: "⚡",
    name: "สะพานฮอกวอตส์ทมิฬ",
    mobs: ["กองทัพยักษ์ภูเขา", "แมงมุมยักษ์อาราก็อกคลั่ง", "กองพันผู้เสพความตาย", "ผู้ร่ายคำสาปต้องห้าม"],
    bossName: "⚡ บาร์ตี้ เคราช์ จูเนียร์ (คำสาปคลั่ง)",
    bossSkill: "มหาคำสาปโทษผิดสถานเดียวต่อเนื่อง",
    bossTrophy: "ขวดน้ำยาสรรพรสต้องห้าม",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 7,
    start: 31,
    end: 35,
    emoji: "❄️",
    name: "วิหารน้ำแข็งอัซคาบันทมิฬ",
    mobs: ["ฝูงผู้คุมวิญญาณกระหายเลือด", "เงาแห่งความสิ้นหวังขั้นสุด", "อัศวินน้ำแข็งศาสตร์มืด", "ผู้เฝ้าประตูอเวจี"],
    bossName: "👻 ราชาผู้คุมวิญญาณแห่งความสิ้นหวัง",
    bossSkill: "จุมพิตเยือกแข็งสูบวิญญาณทั้งสนาม",
    bossTrophy: "มงกุฎน้ำแข็งผู้คุมวิญญาณ",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 8,
    start: 36,
    end: 40,
    emoji: "🗡️",
    name: "โถงสังหารตระกูลเลสแตรงจ์",
    mobs: ["มือสังหารเลสแตรงจ์", "ราชินีคำสาปกรีดแทง", "องครักษ์โหดอำมหิต", "ปีศาจคลั่งแห่งตรามาร"],
    bossName: "💀 เบลลาทริกซ์ เลสแตรงจ์ (ร่างคลั่งสมบูรณ์)",
    bossSkill: "พายุกรีดแทง & กริชเงินสังหารหมู่",
    bossTrophy: "กริชเงินต้องคำสาปเบลลาทริกซ์",
    gems: ["ruby"],
  },
  {
    index: 9,
    start: 41,
    end: 45,
    emoji: "🌌",
    name: "แท่นบูชาฮอร์ครักซ์ทั้งเจ็ด",
    mobs: ["เงาสมุดบันทึกริดเดิล", "วิญญาณแหวนก๊อนท์", "อาถรรพ์ล็อกเกตสลิธีริน", "เพลิงรัดเกล้าเรเวนคลอ"],
    bossName: "🌌 เงาฮอร์ครักซ์ทั้งเจ็ด (Seven Horcruxes)",
    bossSkill: "คำสาปวิญญาณอมตะกลืนกินทั้งมิติ",
    bossTrophy: "เศษวิญญาณฮอร์ครักซ์",
    gems: ["ruby"],
  },
  {
    index: 10,
    start: 46,
    end: 50,
    emoji: "👑",
    name: "บัลลังก์จอมมารผู้เป็นอมตะ",
    mobs: ["ขุนพลเงาผู้เสพความตาย", "ผู้พิทักษ์ไม้เอลเดอร์ทมิฬ", "จตุรอาชาแห่งตรามาร", "ร่างแยกจอมมาร"],
    bossName: "👑💀 ลอร์ดโวลเดอมอร์ (ร่างอมตะครองไม้เอลเดอร์)",
    bossSkill: "อะวาดา เคดาฟรา พิพากษาอเวจีทั้งสนาม",
    bossTrophy: "ตรามารจอมมารอมตะ",
    gems: ["ruby"],
  },
];

function getDeZoneForFloor(floor) {
  return DE_ZONES.find((z) => floor >= z.start && floor <= z.end) || DE_ZONES[0];
}

// ===== ⚯ ดันเจี้ยนที่ 3: เครื่องรางยมทูต — แดนจิตใจ (6 โซน • 30 ชั้น • ครอบงำจิตใจ + ดรอปหีบเครื่องรางยมทูต SSR!) =====
const HALLOWS_ZONES = [
  {
    index: 1,
    start: 1,
    end: 5,
    emoji: "🌫️",
    name: "หมอกลวงตาผ้าคลุมล่องหน",
    mobs: ["เงาลวงตาไร้หน้า", "เสียงกระซิบแห่งความกลัว", "ร่างเงาผ้าคลุมทมิฬ", "ภูตหมอกกลืนสติ"],
    bossName: "👻 เงาพรายผ้าคลุมล่องหน",
    bossSkill: "ม่านหมอกลวงตาครอบงำจิตใจ",
    bossTrophy: "เศษผ้าคลุมล่องหนลวงตา",
    gems: ["sapphire", "amethyst"],
  },
  {
    index: 2,
    start: 6,
    end: 10,
    emoji: "🪞",
    name: "กระจกเงาแอริเซดทมิฬ",
    mobs: ["เงาสะท้อนต้องคำสาป", "ภาพหลอนกิเลสในใจ", "ผู้เฝ้ากระจกไร้เงา", "เงาอิจฉาริษยา"],
    bossName: "🪞 ภาพสะท้อนกิเลสแห่งแอริเซด",
    bossSkill: "กระจกสะกดวิญญาณแปรพักตร์",
    bossTrophy: "เศษกระจกเงาแอริเซด",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 3,
    start: 11,
    end: 15,
    emoji: "🕯️",
    name: "สุสานความทรงจำหินชุบวิญญาณ",
    mobs: ["วิญญาณอดีตผู้โศกเศร้า", "เงาคนรักที่หายไป", "เสียงเรียกจากปรโลก", "อสูรความทรงจำ"],
    bossName: "🕯️ ราชันย์วิญญาณแห่งหินชุบชีวิต",
    bossSkill: "เสียงเรียกปรโลกดึงจิตวิญญาณ",
    bossTrophy: "เศษหินชุบวิญญาณ",
    gems: ["amethyst", "ruby"],
  },
  {
    index: 4,
    start: 16,
    end: 20,
    emoji: "🧠",
    name: "วิหารพินิจใจต้องห้าม",
    mobs: ["นักพินิจใจไร้ปรานี", "ปรสิตกินความคิด", "ผู้คุมห้วงฝันร้าย", "อัศวินจิตคลั่ง"],
    bossName: "🧠 จอมพินิจใจแห่งฝันร้ายนิรันดร์",
    bossSkill: "พินิจใจฉีกสติควบคุมทั้งสนาม",
    bossTrophy: "ผลึกพินิจใจต้องห้าม",
    gems: ["ruby"],
  },
  {
    index: 5,
    start: 21,
    end: 25,
    emoji: "⛓️",
    name: "สะพานสามพี่น้องเพฟเวอเรลล์",
    mobs: ["เงาแอนติโอคผู้กระหายอำนาจ", "เงาแคดมัสผู้จมความเศร้า", "เงาอิกโนตัสใต้ผ้าคลุม", "ผู้พิทักษ์สะพานมรณะ"],
    bossName: "⚔️ วิญญาณสามพี่น้องเพฟเวอเรลล์",
    bossSkill: "พิพากษาเครื่องรางทั้งสามพร้อมกัน",
    bossTrophy: "ตราสัญลักษณ์สามพี่น้อง",
    gems: ["ruby"],
  },
  {
    index: 6,
    start: 26,
    end: 30,
    emoji: "👑",
    name: "แดนจิตใจแห่งมัจจุราช",
    mobs: ["ยมทูตเก็บเกี่ยววิญญาณ", "เงาไม้เอลเดอร์เปื้อนเลือด", "ผู้กลืนกินความทรงจำ", "มือขวาแห่งมัจจุราช"],
    bossName: "☠️👑 มัจจุราชแห่งเครื่องรางยมทูต (Death Incarnate)",
    bossSkill: "พันธนาการมัจจุราชกลืนจิตและวิญญาณ",
    bossTrophy: "ตรามัจจุราชเครื่องรางยมทูต",
    gems: ["ruby"],
  },
];

function getHallowsZoneForFloor(floor) {
  return HALLOWS_ZONES.find((z) => floor >= z.start && floor <= z.end) || HALLOWS_ZONES[0];
}

function normalizeDungeonKey(key) {
  if (key === "deatheater") return "deatheater";
  if (key === "hallows") return "hallows";
  return "hogwarts";
}

function hasUnlockedDeathEaterDungeon(rUser) {
  return (
    (rUser?.highestCleared || 0) >= DE_UNLOCK_OLD_FLOOR ||
    (rUser?.maxFloor || 1) > DE_UNLOCK_OLD_FLOOR
  );
}

function getDeathEaterLockMessage(rUser, targetName = "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)") {
  const cleared = rUser?.highestCleared || 0;
  return (
    `🔒 **ยังไม่ปลดล็อก ${targetName}!**\n` +
    `ต้องพิชิต **🏰 หอคอยฮอกวอตส์ให้ผ่านชั้น ${DE_UNLOCK_OLD_FLOOR}** ก่อนจึงจะเข้าดันเจี้ยนนี้ได้!\n` +
    `*(ความคืบหน้าปัจจุบันของคุณ: พิชิตหอคอยฮอกวอตส์สูงสุด **ชั้น ${cleared}/${DE_UNLOCK_OLD_FLOOR}**)*`
  );
}

function getFloorSpec(floor, dungeonKey = "hogwarts") {
  const dKey = normalizeDungeonKey(dungeonKey);

  // ===== ⚯ ดันเจี้ยนที่ 3: เครื่องรางยมทูต — แดนจิตใจ (30 ชั้น • โหดมหาภัยทุกชั้น!) =====
  if (dKey === "hallows") {
    const f = Math.max(1, Math.min(HALLOWS_MAX_FLOOR, Math.floor(floor)));
    const zone = getHallowsZoneForFloor(f);
    const isBoss = f % 5 === 0;
    const isNightmare = true;
    const isAbyssZone = true; // ทุกชั้น 1–30 ตีหมู่ AoE โหดทุกตา!
    const isAbyssBoss = isBoss; // บอสทุก 5 ชั้น (5,10,15,20,25,30) ใช้ชุดสกิลอเวจี + คืนชีพร่างแท้จริง!
    const isApexBoss = isBoss && f >= 15; // บอสชั้น 15,20,25,30 มีลบล้างสกิล + กระจกสะท้อนสกิล 100%!

    const enemyName = isBoss
      ? zone.bossName
      : `${zone.emoji} ${zone.mobs[(f - 1) % zone.mobs.length]}`;

    const bossHpMult = isBoss
      ? f >= 30
        ? 3.4
        : f >= 20
          ? 2.8
          : f >= 15
            ? 2.35
            : 1.75
      : 1.0;
    const baseHp = Math.round(
      (28000 + f * 4800 + Math.pow(f, 2.05) * 140) * bossHpMult
    );
    const bossF15AtkMult = isBoss && f >= 15 ? 1.18 : 1.0;
    const minDmg = Math.round((260 + f * 18) * (isBoss ? 1.25 : 1.0) * bossF15AtkMult);
    const maxDmg = Math.round((390 + f * 26) * (isBoss ? 1.28 : 1.0) * bossF15AtkMult);

    const staminaCost = f <= 15 ? 25 : 30;
    const goldMin =
      f >= 30
        ? 450000
        : Math.round((2500 + f * 1200 + f * f * 85) * (isBoss ? 2.1 : 1.0));
    const goldMax = f >= 30 ? 650000 : Math.round(goldMin * 1.45);
    const xpReward = Math.round((300 + f * 60) * (isBoss ? 1.8 : 1.0));

    return {
      dungeonKey: "hallows",
      dungeonName: "⚯ เครื่องรางยมทูต",
      maxFloor: HALLOWS_MAX_FLOOR,
      isDeathEater: false,
      isHallows: true,
      floor: f,
      zone,
      isBoss,
      isApexBoss,
      isNightmare,
      isAbyssZone,
      isAbyssBoss,
      diffMult: 2.0,
      enemyName,
      bossSkill: zone.bossSkill,
      baseHp,
      minDmg,
      maxDmg,
      staminaCost,
      goldMin,
      goldMax,
      xpReward,
      hospitalSeverity: "heavy",
      hospitalMinutes: 30,
      hospitalCost: f >= 25 ? 28000 : 18000,
    };
  }

  // ===== ☠️ ดันเจี้ยนที่ 2: ป้อมปราการผู้เสพความตาย (50 ชั้น — ค่าดั้งเดิมไม่ปรับเพิ่ม!) =====
  if (dKey === "deatheater") {
    const f = Math.max(1, Math.min(DE_MAX_FLOOR, Math.floor(floor)));
    const zone = getDeZoneForFloor(f);
    const isBoss = f % 5 === 0;
    const isNightmare = true;
    const isAbyssZone = f >= 11;
    const isAbyssBoss = isBoss && f >= 15;
    const isApexBoss = isBoss && f >= 40; // บอสชั้น 40, 45, 50 มีลบล้างสกิลทั้งหมด + สะท้อนสกิล 100%!

    const enemyName = isBoss
      ? zone.bossName
      : `${zone.emoji} ${zone.mobs[(f - 1) % zone.mobs.length]}`;

    const bossHpMult = isBoss
      ? f >= 50
        ? 1.95
        : f >= 40
          ? 1.75
          : 1.5
      : 1.0;
    const baseHp = Math.round(
      (4200 + f * 650 + Math.pow(f, 1.85) * 14) * bossHpMult
    );
    const minDmg = Math.round((105 + f * 4.4) * (isBoss ? 1.2 : 1.0));
    const maxDmg = Math.round((155 + f * 6.4) * (isBoss ? 1.22 : 1.0));

    const staminaCost = f <= 20 ? 25 : 30;
    const goldMin =
      f >= 50
        ? 500000
        : Math.round((1800 + f * 700 + f * f * 35) * (isBoss ? 2.2 : 1.0));
    const goldMax =
      f >= 50
        ? 750000
        : Math.round(goldMin * 1.45);
    const xpReward = Math.round((260 + f * 42) * (isBoss ? 1.8 : 1.0));

    const hospitalSeverity = "heavy";
    const hospitalMinutes = 30;
    const hospitalCost = f >= 45 ? 30000 : f >= 30 ? 22000 : 16000;

    return {
      dungeonKey: "deatheater",
      dungeonName: "☠️ ป้อมผู้เสพความตาย",
      maxFloor: DE_MAX_FLOOR,
      isDeathEater: true,
      floor: f,
      zone,
      isBoss,
      isApexBoss,
      isNightmare,
      isAbyssZone,
      isAbyssBoss,
      diffMult: 2.0,
      enemyName,
      bossSkill: zone.bossSkill,
      baseHp,
      minDmg,
      maxDmg,
      staminaCost,
      goldMin,
      goldMax,
      xpReward,
      hospitalSeverity,
      hospitalMinutes,
      hospitalCost,
    };
  }

  // ===== 🏰 ดันเจี้ยนที่ 1: หอคอยฮอกวอตส์ (30 ชั้น — เดิม) =====
  const f = Math.max(1, Math.min(MAX_FLOOR, Math.floor(floor)));
  const zone = getZoneForFloor(f);
  const isApexBoss = f >= 29; // ชั้น 29–30: มหาบอสอเวจีระดับเทพ (โหดกว่าเดิมมากๆ + ลบล้างสกิลทั้งหมด + สะท้อนสกิลกลับ!)
  const isBoss = f % 5 === 0 || isApexBoss;
  const isNightmare = f >= 20; // ชั้น 20–30: โหมดนรก ยากขึ้นเท่าตัว (×2) + สกิลบอสหลากหลาย + รางวัลจัดเต็ม!
  const isAbyssZone = f >= 25; // ชั้น 25–30: เขตอเวจี ตีหมู่แรงมากทุกชั้น!
  const isAbyssBoss = isBoss && f >= 25; // บอสชั้น 25, 29, 30: บอสมหาภัยระดับอเวจี (ตีหมู่ทุกท่า + ร่างแท้จริง + สกิลครบชุด!)
  const diffMult = isNightmare ? 2.0 : 1.0;
  const abyssHpMult =
    f >= 30 ? 12.85 : f === 29 ? 6.2 : isAbyssBoss ? 3.2 : isAbyssZone ? 1.5 : 1.0;
  const abyssAtkMult =
    f >= 30 ? 2.8 : f === 29 ? 2.4 : isAbyssBoss ? 1.65 : isAbyssZone ? 1.35 : 1.0;
  const rewardGoldMult =
    (isNightmare ? 2.0 : 1.0) * (isApexBoss ? 2.2 : isAbyssBoss ? 1.5 : 1.0);
  const rewardXpMult =
    (isNightmare ? 1.8 : 1.0) * (isApexBoss ? 2.2 : isAbyssBoss ? 1.5 : 1.0);

  const enemyName =
    f === 29
      ? "💀 ขุนพลเบลลาทริกซ์ (บอสชั้น 29)"
      : isBoss
        ? zone.bossName
        : `${zone.emoji} ${zone.mobs[(f - 1) % zone.mobs.length]}`;

  const baseHp = Math.round(
    (95 + f * 38 + Math.pow(f, 1.55) * 3.8) *
      (isBoss ? 1.38 : 1.0) *
      diffMult *
      abyssHpMult
  );
  const minDmg = Math.round(
    (8 + f * 1.45) * (isBoss ? 1.15 : 1.0) * diffMult * abyssAtkMult
  );
  const maxDmg = Math.round(
    (13 + f * 2.05) * (isBoss ? 1.2 : 1.0) * diffMult * abyssAtkMult
  );

  const staminaCost = f <= 10 ? 15 : f <= 20 ? 20 : 25;
  const goldMin =
    f >= 30
      ? 300000
      : Math.round((55 + f * 36) * (isBoss ? 1.55 : 1.0) * rewardGoldMult);
  const goldMax =
    f >= 30
      ? 450000
      : Math.round((90 + f * 52) * (isBoss ? 1.65 : 1.0) * rewardGoldMult);
  const xpReward = Math.round((30 + f * 11) * (isBoss ? 1.55 : 1.0) * rewardXpMult);

  const hospitalSeverity = f >= 20 ? "heavy" : f >= 11 ? "medium" : "light";
  const hospitalMinutes = f >= 20 ? 30 : f >= 11 ? 15 : 5;
  const hospitalCost =
    f >= 30
      ? 25000
      : f >= 25
        ? 15000 + (f - 25) * 1000
        : f >= 20
          ? 900
          : f >= 11
            ? 400
            : 150;

  return {
    dungeonKey: "hogwarts",
    dungeonName: "🏰 หอคอยฮอกวอตส์",
    maxFloor: MAX_FLOOR,
    isDeathEater: false,
    floor: f,
    zone,
    isBoss,
    isApexBoss,
    isNightmare,
    isAbyssZone,
    isAbyssBoss,
    diffMult,
    enemyName,
    bossSkill: zone.bossSkill,
    baseHp,
    minDmg,
    maxDmg,
    staminaCost,
    goldMin,
    goldMax,
    xpReward,
    hospitalSeverity,
    hospitalMinutes,
    hospitalCost,
  };
}

function xpForNextLevel(level) {
  return 80 + (level - 1) * 45;
}

// คำนวณสเตตัสนักผจญภัย (ใช้ไม้กายสิทธิ์ + ตีบวก + เกราะ + แหวน/สร้อย/กำไล + เลเวล + ยาบำรุง + บัฟ!)
function createDungeonFighter(userId, displayName, { consumeBuff = false } = {}) {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);

  const wandInfo = getWandEffectiveInfo(ecoUser, ecoUser.equippedWand);
  const armorInfo = getArmorEffectiveInfo(ecoUser);
  const eq = getEquipmentBonusSummary(ecoUser);
  const skillSetup = getUserSkillSetup(userId);
  const hpBuff = rUser.hpBuff || 0;
  if (consumeBuff && hpBuff > 0) {
    rUser.hpBuff = 0;
    saveRpgStats(rpgStats);
  }

  let dragonBloodUsed = false;
  let pierceRuneUsed = false;
  let antiHealUsed = false;
  let titanPowerUsed = false;
  let mindWardUsed = false;
  let bossSlayerUsed = false;
  let bossGodUsed = false;
  let ecoDirty = false;
  if (consumeBuff && ecoUser.buffs) {
    if (ecoUser.buffs.dragonBlood) {
      delete ecoUser.buffs.dragonBlood;
      dragonBloodUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.pierceRune) {
      delete ecoUser.buffs.pierceRune;
      pierceRuneUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.antiHeal) {
      delete ecoUser.buffs.antiHeal;
      antiHealUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.titanPower) {
      delete ecoUser.buffs.titanPower;
      titanPowerUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.mindWard) {
      delete ecoUser.buffs.mindWard;
      mindWardUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.bossSlayer) {
      delete ecoUser.buffs.bossSlayer;
      bossSlayerUsed = true;
      ecoDirty = true;
    }
    if (ecoUser.buffs.bossGodBuff) {
      delete ecoUser.buffs.bossGodBuff;
      bossGodUsed = true;
      ecoDirty = true;
    }
    if (ecoDirty) saveEconomy(eco);
  }

  const maxHp =
    100 +
    (rUser.level - 1) * 10 +
    hpBuff +
    eq.bonusHp +
    (dragonBloodUsed ? 50 : 0) +
    (bossSlayerUsed ? 200 : 0) +
    (bossGodUsed ? 350 : 0);
  const maxMp = 100 + eq.bonusMp;
  const bonusDmg = (rUser.level - 1) * 2 + wandInfo.totalDmg + eq.accBonusDmg;
  const totalDmgMult =
    (dragonBloodUsed ? 1.2 : 1.0) *
    (1 +
      eq.dmgMult +
      (titanPowerUsed ? 0.45 : 0) +
      (mindWardUsed ? 0.3 : 0) +
      (bossSlayerUsed ? 0.75 : 0) +
      (bossGodUsed ? 1.1 : 0));

  return {
    id: userId,
    name: displayName,
    level: rUser.level,
    specialty: skillSetup.specialty || null,
    wandName: wandInfo.displayName,
    armorName: armorInfo.name,
    armorReduce: eq.dmgReduce,
    dragonBloodMult: totalDmgMult,
    titanPowerUsed,
    dragonBloodUsed,
    mindWardUsed: mindWardUsed || bossGodUsed,
    bossSlayerUsed,
    bossGodUsed,
    eqDmgMult: eq.dmgMult,
    armorPierce: eq.armorPierce || pierceRuneUsed || bossSlayerUsed || bossGodUsed,
    antiHeal: Math.max(
      eq.antiHeal,
      antiHealUsed ? 0.8 : 0,
      bossGodUsed ? 0.9 : 0
    ),
    lifesteal: eq.lifesteal,
    mpRegen: eq.mpRegen,
    bonusDmg,
    bonusCrit:
      0.1 +
      wandInfo.bonusCrit +
      eq.accBonusCrit +
      (titanPowerUsed ? 0.15 : 0) +
      (bossSlayerUsed ? 0.2 : 0) +
      (bossGodUsed ? 0.25 : 0),
    hp: maxHp,
    maxHp,
    mp: maxMp,
    maxMp,
    shield: false,
    luckyCrit: false,
    empowered: false, // บัฟเสริมพลังโจมตีรอบหน้า +35% จากคาถาผู้พิทักษ์
    skillNullified: 0, // ถูกลบล้างสกิลทั้งหมดจากบอสชั้น 29+ (ห้ามใช้สกิลตามจำนวนเทิร์น)
    mindControlled: false, // ถูกบอสดันเจี้ยนเครื่องรางยมทูตดึงไปอยู่ฝั่งบอส!
    mindImmune: 0, // ภูมิคุ้มกันครอบงำจิตใจชั่วคราวหลังหลุดออกมา
    turnSkipped: 0, // ถูกบอสดันเจี้ยนใหม่ขัดเทิร์น (ข้ามคิวรอบถัดไป!)
    skipImmune: 0, // กันโดนขัดเทิร์นซ้ำติดกัน 2 เทิร์น
    deathCause: null, // สาเหตุการตาย (บันทึกไว้แสดงตอนหมดสติ & หน้าแพ้!)
    loadout: skillSetup.dungeonLoadout,
    skillUpgrades: { ...(skillSetup.skillUpgrades || {}) },
    skillCds: {}, // skillKey -> remaining turns
    buffUsed:
      hpBuff > 0 ||
      dragonBloodUsed ||
      pierceRuneUsed ||
      antiHealUsed ||
      titanPowerUsed ||
      mindWardUsed ||
      bossSlayerUsed ||
      bossGodUsed,
  };
}

// แจกรางวัล + EXP + เลเวลอัป + ดรอปไอเทม/อัญมณี/ม้วนคาถา
function grantDungeonVictoryRewards(userId, spec) {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);

  const gold = randInt(spec.goldMin, spec.goldMax);
  ecoUser.galleons += gold;

  const drops = [];

  // 1) ดรอปอัญมณี (ป้อมผู้เสพฯ & เครื่องรางยมทูต 100% ทุกชั้น 2–6 เม็ด! | ฮอกวอตส์เหมือนเดิม)
  if (spec.isDeathEater || spec.isHallows) {
    const gKey = spec.zone.gems[randInt(0, spec.zone.gems.length - 1)];
    const qty = spec.isBoss ? randInt(4, 6) : randInt(2, 3);
    ecoUser.gems[gKey] = (ecoUser.gems[gKey] || 0) + qty;
    drops.push(`${GEMS[gKey].emoji} **${GEMS[gKey].name}** ×${qty}`);
  } else {
    const gemChance = spec.isBoss ? 1.0 : spec.isNightmare ? 0.8 : 0.45;
    if (Math.random() < gemChance) {
      const gKey = spec.zone.gems[randInt(0, spec.zone.gems.length - 1)];
      const qty = spec.isNightmare
        ? spec.isBoss
          ? 3
          : randInt(1, 2)
        : 1;
      ecoUser.gems[gKey] = (ecoUser.gems[gKey] || 0) + qty;
      drops.push(`${GEMS[gKey].emoji} **${GEMS[gKey].name}** ×${qty}`);
    }
  }

  // 2) ดรอปน้ำยา / ม้วนคาถาต้องห้าม (ป้อมผู้เสพฯ & เครื่องรางยมทูต ดรอปของเกรดสูงถี่กว่ามาก!)
  if (spec.isDeathEater || spec.isHallows) {
    const deItemChance = spec.isBoss ? 1.0 : 0.75;
    if (Math.random() < deItemChance) {
      const dePool = [
        "heal_elixir",
        "mana_elixir",
        "felix_felicis",
        "crucio_scroll",
        "imperio_scroll",
        "avada_scroll",
      ];
      if (spec.floor >= 20) dePool.push("phoenix_feather", "avada_scroll");
      const pickedKey = dePool[randInt(0, dePool.length - 1)];
      const qty = spec.isBoss && spec.floor >= 30 ? 2 : 1;
      ecoUser.inventory[pickedKey] = (ecoUser.inventory[pickedKey] || 0) + qty;
      drops.push(`📦 **${SHOP_ITEMS[pickedKey]?.name || pickedKey}** ×${qty}`);
    }
  } else {
    const itemChance = spec.isNightmare
      ? spec.isBoss
        ? 1.0
        : 0.45
      : spec.isBoss
      ? 0.65
      : 0.22;
    if (Math.random() < itemChance) {
      const pool = ["pepperup", "episkey_kit"];
      if (spec.floor >= 8) pool.push("felix_felicis");
      if (spec.floor >= 11) pool.push("sectum_scroll");
      if (spec.floor >= 16) pool.push("crucio_scroll");
      if (spec.floor >= 20) pool.push("imperio_scroll");
      if (spec.isBoss && spec.floor >= 20) pool.push("avada_scroll");

      const pickedKey = pool[randInt(0, pool.length - 1)];
      ecoUser.inventory[pickedKey] = (ecoUser.inventory[pickedKey] || 0) + 1;
      drops.push(`📦 **${SHOP_ITEMS[pickedKey]?.name || pickedKey}** ×1`);
    }
  }

  // 3) ถ้วยรางวัลของสะสมตำนานจากบอสทุก 5 ชั้น
  const trophyChance =
    spec.isDeathEater || spec.isHallows
      ? spec.floor === spec.maxFloor || spec.floor === 25
        ? 1.0
        : 0.75
      : spec.floor === 30
        ? 1.0
        : spec.isNightmare
          ? 0.65
          : 0.4;
  if (spec.isBoss && Math.random() < trophyChance) {
    const trophy = spec.zone.bossTrophy;
    ecoUser.customItems[trophy] = (ecoUser.customItems[trophy] || 0) + 1;
    drops.push(`🏆 **${trophy}** ×1`);
  }

  // 4) 🌟 ไข่สัตว์ในตำนานดรอป % น้อยจากบอสใหญ่!
  if (spec.isBoss && (spec.isDeathEater || spec.floor >= 15)) {
    const legEggChance = spec.isDeathEater
      ? spec.floor >= 45
        ? 0.01
        : spec.floor >= 25
          ? 0.006
          : 0.004
      : spec.floor >= 30
        ? 0.005
        : spec.floor >= 25
          ? 0.0035
          : spec.floor >= 20
            ? 0.002
            : 0.001;
    if (Math.random() < legEggChance) {
      const r = Math.random();
      const pickedEgg =
        r < 0.15 ? "egg_dragon" : r < 0.58 ? "egg_phoenix" : "egg_basilisk";
      ecoUser.inventory[pickedEgg] = (ecoUser.inventory[pickedEgg] || 0) + 1;
      drops.push(`🌟 **${SHOP_ITEMS[pickedEgg].name}** ×1!!`);
    }
  }

  // 5) 🎁 ดรอปกล่องสุ่มเข้าคลังในดันเจี้ยนผู้เสพความตาย! (box_student / box_wizard / box_ssr)
  if (spec.isDeathEater) {
    let droppedBoxKey = null;
    let droppedBoxQty = 1;
    if (spec.floor >= 50 && spec.isBoss) {
      droppedBoxKey = "box_ssr";
      droppedBoxQty = Math.random() < 0.3 ? 2 : 1; // บอสชั้น 50 การันตีหีบ SSR ×1 (ลุ้น ×2!)
    } else if (spec.isBoss) {
      const roll = Math.random();
      if (spec.floor >= 40) {
        droppedBoxKey = roll < 0.35 ? "box_ssr" : "box_wizard";
      } else if (spec.floor >= 25) {
        droppedBoxKey = roll < 0.18 ? "box_ssr" : roll < 0.73 ? "box_wizard" : "box_student";
      } else {
        if (roll < 0.06) droppedBoxKey = "box_ssr";
        else if (roll < 0.4) droppedBoxKey = "box_wizard";
        else if (roll < 0.85) droppedBoxKey = "box_student";
      }
    } else {
      const roll = Math.random();
      if (spec.floor >= 31) {
        if (roll < 0.05) droppedBoxKey = "box_ssr";
        else if (roll < 0.25) droppedBoxKey = "box_wizard";
        else if (roll < 0.45) droppedBoxKey = "box_student";
      } else if (spec.floor >= 16) {
        if (roll < 0.02) droppedBoxKey = "box_ssr";
        else if (roll < 0.16) droppedBoxKey = "box_wizard";
        else if (roll < 0.38) droppedBoxKey = "box_student";
      } else {
        if (roll < 0.08) droppedBoxKey = "box_wizard";
        else if (roll < 0.3) droppedBoxKey = "box_student";
      }
    }

    if (droppedBoxKey && SHOP_ITEMS[droppedBoxKey]) {
      ecoUser.inventory[droppedBoxKey] =
        (ecoUser.inventory[droppedBoxKey] || 0) + droppedBoxQty;
      drops.push(
        `🎁 **กล่องสุ่มดรอป:** **${SHOP_ITEMS[droppedBoxKey].name}** ×${droppedBoxQty}!! *(เก็บในคลัง → กด 🎒 เปิดกล่องในคลัง)*`
      );
    }
  }

  // 5B) ⚯ ดรอปหีบเครื่องรางยมทูต [SSR] (ซื้อไม่ได้! สุ่มดรอปเฉพาะจากบอสดันเจี้ยนเครื่องรางยมทูตเท่านั้น!)
  if (spec.isHallows) {
    if (spec.isBoss) {
      const hallowsBoxChance =
        spec.floor >= 30
          ? 0.75
          : spec.floor >= 25
            ? 0.55
            : spec.floor >= 20
              ? 0.4
              : spec.floor >= 15
                ? 0.3
                : spec.floor >= 10
                  ? 0.22
                  : 0.15;
      if (Math.random() < hallowsBoxChance && SHOP_ITEMS.box_hallows) {
        ecoUser.inventory.box_hallows =
          (ecoUser.inventory.box_hallows || 0) + 1;
        drops.push(
          `🕯️🌟 **ดรอปหีบเฉพาะบอส!!** **${SHOP_ITEMS.box_hallows.name}** ×1!! *(เก็บในคลัง → กด 🎒 เปิดกล่องในคลัง)*`
        );
      } else if (Math.random() < 0.55 && SHOP_ITEMS.box_wizard) {
        ecoUser.inventory.box_wizard = (ecoUser.inventory.box_wizard || 0) + 1;
        drops.push(`🎁 **กล่องสุ่มดรอป:** **${SHOP_ITEMS.box_wizard.name}** ×1 *(เก็บในคลัง → กด 🎒 เปิดกล่องในคลัง)*`);
      }
    } else if (Math.random() < 0.25) {
      const fallbackKey =
        spec.floor >= 20 && Math.random() < 0.12 ? "box_ssr" : "box_wizard";
      ecoUser.inventory[fallbackKey] =
        (ecoUser.inventory[fallbackKey] || 0) + 1;
      drops.push(
        `🎁 **กล่องสุ่มดรอป:** **${SHOP_ITEMS[fallbackKey].name}** ×1 *(เก็บในคลัง → กด 🎒 เปิดกล่องในคลัง)*`
      );
    }
  }

  // 6) 👑 รางวัลพิชิตบอสชั้น 30 (หอคอยฮอกวอตส์): การันตีสุ่มของจากหีบต้องห้าม SSR 1 ชิ้นทันที!
  if (!spec.isDeathEater && !spec.isHallows && spec.floor >= 30) {
    const rolled = rollFreeBoxDrop("ssr_box");
    if (rolled?.itemKey) {
      ecoUser.inventory[rolled.itemKey] =
        (ecoUser.inventory[rolled.itemKey] || 0) + 1;
      const itemLabel = rolled.item?.name || rolled.itemKey;
      drops.push(
        `👑 **ของสุ่มหีบต้องห้าม SSR:** ${rolled.rarityInfo.emoji} **[${rolled.rarityInfo.label}] ${itemLabel}** ×1!!`
      );
    }
  }

  // เช็กบัฟเทียนแห่งปัญญา (EXP×2)
  const usedExpCandle = Boolean(ecoUser.buffs?.expDouble);
  if (usedExpCandle) {
    delete ecoUser.buffs.expDouble;
  }

  saveEconomy(eco);
  if (spec.isDeathEater || spec.isHallows || spec.floor >= 30) flushAllCaches();

  // EXP + เลเวลอัป + ปลดล็อกชั้นถัดไป (แยกความคืบหน้าของ 3 ดันเจี้ยนชัดเจน!)
  const finalXp = spec.xpReward * (usedExpCandle ? 2 : 1);
  rUser.xp += finalXp;
  rUser.clearedRuns += 1;
  if (spec.isBoss) rUser.bossesKilled += 1;

  let unlockedNext = false;
  let unlockedDeathEaterNow = false;
  let nextFloor = spec.floor;

  if (spec.isHallows) {
    if (spec.floor > (rUser.hlHighestCleared || 0)) {
      rUser.hlHighestCleared = spec.floor;
    }
    if (spec.floor >= (rUser.hlMaxFloor || 1) && (rUser.hlMaxFloor || 1) < HALLOWS_MAX_FLOOR) {
      rUser.hlMaxFloor = spec.floor + 1;
      unlockedNext = true;
    }
    nextFloor = rUser.hlMaxFloor || 1;
  } else if (spec.isDeathEater) {
    if (spec.floor > (rUser.deHighestCleared || 0)) {
      rUser.deHighestCleared = spec.floor;
    }
    if (spec.floor >= (rUser.deMaxFloor || 1) && (rUser.deMaxFloor || 1) < DE_MAX_FLOOR) {
      rUser.deMaxFloor = spec.floor + 1;
      unlockedNext = true;
    }
    nextFloor = rUser.deMaxFloor || 1;
  } else {
    const hadDeBefore = hasUnlockedDeathEaterDungeon(rUser);
    if (spec.floor > rUser.highestCleared) rUser.highestCleared = spec.floor;
    if (spec.floor >= rUser.maxFloor && rUser.maxFloor < MAX_FLOOR) {
      rUser.maxFloor = spec.floor + 1;
      unlockedNext = true;
    }
    if (!hadDeBefore && hasUnlockedDeathEaterDungeon(rUser)) {
      unlockedDeathEaterNow = true;
    }
    nextFloor = rUser.maxFloor;
  }

  let leveledUp = 0;
  while (rUser.xp >= xpForNextLevel(rUser.level)) {
    rUser.xp -= xpForNextLevel(rUser.level);
    rUser.level += 1;
    leveledUp += 1;
  }
  saveRpgStats(rpgStats);

  // เลเวลอัป -> ฟื้นสเตมิน่าเต็ม 100/100 ทันที!
  if (leveledUp > 0) {
    restoreEnergy(userId, MAX_ENERGY);
  }

  // แจก EXP ให้สัตว์เลี้ยงคู่หูที่พามาด้วย!
  const petXpRes = grantCompanionDungeonXp(userId, spec.floor);
  if (petXpRes) {
    drops.push(
      `🐾 ${petXpRes.petName} +${petXpRes.xpGain} EXP${petXpRes.leveledUp ? ` 🎉Lv.${petXpRes.newLevel}!` : ""}`
    );
  }

  return {
    gold,
    newBalance: ecoUser.galleons,
    xp: finalXp,
    drops,
    leveledUp,
    newLevel: rUser.level,
    unlockedNext,
    unlockedDeathEaterNow,
    nextFloor,
  };
}

function grantConsolationXp(userId, spec) {
  const consolationXp = Math.max(5, Math.round(spec.xpReward * 0.2));
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);
  rUser.xp += consolationXp;
  let leveledUp = 0;
  while (rUser.xp >= xpForNextLevel(rUser.level)) {
    rUser.xp -= xpForNextLevel(rUser.level);
    rUser.level += 1;
    leveledUp += 1;
  }
  saveRpgStats(rpgStats);
  if (leveledUp > 0) restoreEnergy(userId, MAX_ENERGY);
  return { consolationXp, leveledUp, newLevel: rUser.level };
}

// ===== ม้วนคาถาต้องห้ามที่มีในคลัง (ใช้ในดันเจี้ยนได้จริง!) =====
const DUNGEON_SCROLLS = [
  { key: "avada_scroll", name: "คำสาปพิฆาต", minDmg: 150, maxDmg: 220 },
  { key: "crucio_scroll", name: "คำสาปกรีดแทง", minDmg: 85, maxDmg: 120 },
  { key: "imperio_scroll", name: "คำสาปสะกดใจ", minDmg: 75, maxDmg: 105 },
  { key: "sectum_scroll", name: "คมดาบโลหิต", minDmg: 65, maxDmg: 95 },
];

function getBestScrollInInventory(userId) {
  const eco = loadEconomy();
  const u = getEconomyUser(eco, userId);
  for (const s of DUNGEON_SCROLLS) {
    if ((u.inventory?.[s.key] || 0) > 0) {
      return { ...s, qty: u.inventory[s.key] };
    }
  }
  return null;
}

// ===== แผงหลักห้อง #ดันเจี้ยน (รองรับ 2 ดันเจี้ยน: หอคอยฮอกวอตส์ 30 ชั้น & ป้อมปราการผู้เสพความตาย 50 ชั้น!) =====
function buildDungeonPanelPayload() {
  const banner = buildDungeonBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🏰 ระบบดันเจี้ยนฮอกวอตส์ & ป้อมผู้เสพความตาย | Boss Towers")
    .setDescription(
      "ท้าทายมอนสเตอร์และบอสยักษ์เพื่อสะสม **EXP อัปเลเวล**, เหรียญ **Galleons**, อัญมณีตีบวกไม้, ของตำนาน และ **กล่องสุ่มฟรี!**\n\n" +
        "**🏰 ดันเจี้ยน 1: หอคอยฮอกวอตส์ (30 ชั้น)**\n" +
        "• 🌲 ชั้น 1–5 ป่าต้องห้าม • 🕯️ ชั้น 6–10 คุกใต้ดิน • 🐍 ชั้น 11–15 ห้องแห่งความลับ\n" +
        "• 👻 ชั้น 16–20 อัซคาบันร้าง • 🐉 ชั้น 21–25 รังมังกร • 💀 ชั้น 26–30 วิหารศาสตร์มืด *(บอสชั้น 30 การันตี 300K+ G & ของหีบ SSR×1!)*\n\n" +
        "**☠️ ดันเจี้ยน 2: ป้อมปราการผู้เสพความตาย (50 ชั้น)**\n" +
        "• 🔓 ผ่านหอคอยฮอกวอตส์ชั้น 25 • 10 โซนสุดโหด • เงิน/EXP/อัญมณีสูงมาก + **มีโอกาสดรอปกล่องสุ่มเข้าคลัง!** *(บอสชั้น 50 การันตี 500K–750K G + 👑 หีบ SSR ×1–2!)*\n\n" +
        "**⚯ ดันเจี้ยน 3: เครื่องรางยมทูต — แดนจิตใจ (30 ชั้น • 👥 แนะนำให้เล่นเป็นทีม!!)**\n" +
        "• 🔓 ผ่านหอคอยฮอกวอตส์ชั้น 25 • **👥 แนะนำให้เล่นเป็นทีม (เปิดตี้ลงด้วยกัน!)** เพราะบอสโหดมาก มีทั้ง **🧠 ดึงเพื่อนเข้าฝั่งบอส + ลูกหลง 100%**, **💫 ขัดเทิร์น**, และ **☠️ บอสทุก 5 ชั้นมีสกิลโจมตีจุดตายฆ่าทันที 1 คน!**\n" +
        "• 🌟 **รางวัลเฉพาะบอส:** สุ่มดรอป **⚯ หีบเครื่องรางยมทูต [SSR]** *(ซื้อด้วยเงินไม่ได้! การันตี SSR/MYTHIC ลุ้น 3 เครื่องรางยมทูตแท้!)*"
    )
    .setColor(0x8e44ad);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("dungeon:pick_dungeon:solo_highest")
      .setLabel("ลุยชั้นสูงสุด (เดี่ยว)")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("dungeon:pick_dungeon:solo_pick")
      .setLabel("เลือกชั้นฟาร์ม (เดี่ยว)")
      .setEmoji("🗺️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("dungeon:pick_dungeon:party_pick")
      .setLabel("เปิดตี้ลงดัน (ไม่จำกัดคน)")
      .setEmoji("👥")
      .setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("dungeon:profile")
      .setLabel("โปรไฟล์")
      .setEmoji("🧙")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("skill:mybook")
      .setLabel("สมุดสกิล")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("dungeon:leaderboard")
      .setLabel("อันดับ")
      .setEmoji("🏆")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("hosp:status")
      .setLabel("สุขภาพ")
      .setEmoji("🏥")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== หน้าเลือกดันเจี้ยน (เด้งหลังกดปุ่มลุยเดี่ยว / เลือกชั้น / เปิดตี้) =====
function buildDungeonChooserPayload(userId, actionMode) {
  const rUser = getRpgUser(loadRpgStats(), userId);
  const deUnlocked = hasUnlockedDeathEaterDungeon(rUser);

  const modeMeta = {
    solo_highest: {
      title: "⚔️ เลือกดันเจี้ยนที่จะลุยชั้นสูงสุด (เดี่ยว)",
      hwId: "dungeon:solo:highest:hogwarts",
      deId: "dungeon:solo:highest:deatheater",
      hlId: "dungeon:solo:highest:hallows",
      hwLabel: `ฮอกวอตส์ (ชั้น ${rUser.maxFloor || 1})`,
      deLabel: deUnlocked
        ? `ผู้เสพฯ (ชั้น ${rUser.deMaxFloor || 1})`
        : `ผู้เสพฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
      hlLabel: deUnlocked
        ? `เครื่องรางฯ (ชั้น ${rUser.hlMaxFloor || 1})`
        : `เครื่องรางฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
    },
    solo_pick: {
      title: "🗺️ เลือกดันเจี้ยนที่จะเลือกชั้นฟาร์ม (เดี่ยว)",
      hwId: "dungeon:solo:pick:hogwarts",
      deId: "dungeon:solo:pick:deatheater",
      hlId: "dungeon:solo:pick:hallows",
      hwLabel: "ฮอกวอตส์ (30 ชั้น)",
      deLabel: deUnlocked
        ? "ผู้เสพฯ (50 ชั้น)"
        : `ผู้เสพฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
      hlLabel: deUnlocked
        ? "เครื่องรางยมทูต (30 ชั้น)"
        : `เครื่องรางฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
    },
    party_pick: {
      title: "👥 เลือกดันเจี้ยนที่จะเปิดตี้ (ไม่จำกัดคน)",
      hwId: "dungeon:party:pick:hogwarts",
      deId: "dungeon:party:pick:deatheater",
      hlId: "dungeon:party:pick:hallows",
      hwLabel: "ฮอกวอตส์ (30 ชั้น)",
      deLabel: deUnlocked
        ? "ผู้เสพฯ (50 ชั้น)"
        : `ผู้เสพฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
      hlLabel: deUnlocked
        ? "เครื่องรางยมทูต (30 ชั้น)"
        : `เครื่องรางฯ (ผ่าน ${DE_UNLOCK_OLD_FLOOR})`,
    },
  }[actionMode] || {
    title: "🗺️ เลือกดันเจี้ยนที่จะเข้าลุย",
    hwId: "dungeon:solo:pick:hogwarts",
    deId: "dungeon:solo:pick:deatheater",
    hlId: "dungeon:solo:pick:hallows",
    hwLabel: "ฮอกวอตส์ (30 ชั้น)",
    deLabel: "ผู้เสพฯ (50 ชั้น)",
    hlLabel: "เครื่องรางยมทูต (30 ชั้น)",
  };

  const deDesc = deUnlocked
    ? `ปลดล็อกถึง **ชั้น ${rUser.deMaxFloor || 1}/${DE_MAX_FLOOR}** *(ผ่านสูงสุดชั้น ${rUser.deHighestCleared || 0})* • ของดรอปโหดกว่า + **ลุ้นกล่องสุ่มเข้าคลัง!**`
    : `🔒 **ยังล็อกอยู่** — ต้องผ่าน **หอคอยฮอกวอตส์ชั้น ${DE_UNLOCK_OLD_FLOOR}** ก่อน *(คุณผ่านแล้ว ${rUser.highestCleared || 0}/${DE_UNLOCK_OLD_FLOOR})*`;
  const hlDesc = deUnlocked
    ? `ปลดล็อกถึง **ชั้น ${rUser.hlMaxFloor || 1}/${HALLOWS_MAX_FLOOR}** *(ผ่านสูงสุดชั้น ${rUser.hlHighestCleared || 0})* • **👥 แนะนำให้เล่นเป็นทีม!** (บอสดึงเพื่อน + ขัดเทิร์น + ☠️ โจมตีจุดตายทุก 5 ชั้น • **สุ่มดรอป ⚯ หีบเครื่องรางยมทูต SSR!**)`
    : `🔒 **ยังล็อกอยู่** — ต้องผ่าน **หอคอยฮอกวอตส์ชั้น ${DE_UNLOCK_OLD_FLOOR}** ก่อน *(👥 แนะนำให้เล่นเป็นทีม!)*`;

  const embed = new EmbedBuilder()
    .setTitle(modeMeta.title)
    .setDescription(
      `เลือกดันเจี้ยนที่ต้องการเข้าไปลุยด้านล่างเลยครับ:\n\n` +
        `🏰 **1. หอคอยฮอกวอตส์ (30 ชั้น)**\n` +
        `• ปลดล็อกถึง **ชั้น ${rUser.maxFloor || 1}/${MAX_FLOOR}** *(ผ่านสูงสุดชั้น ${rUser.highestCleared || 0})*\n\n` +
        `☠️ **2. ป้อมปราการผู้เสพความตาย (50 ชั้น)**\n` +
        `• ${deDesc}\n\n` +
        `⚯ **3. เครื่องรางยมทูต — แดนจิตใจ (30 ชั้น)**\n` +
        `• ${hlDesc}`
    )
    .setColor(0x9b59b6);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(modeMeta.hwId)
      .setLabel(modeMeta.hwLabel)
      .setEmoji("🏰")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(modeMeta.deId)
      .setLabel(modeMeta.deLabel)
      .setEmoji(deUnlocked ? "☠️" : "🔒")
      .setStyle(deUnlocked ? ButtonStyle.Danger : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(modeMeta.hlId)
      .setLabel(modeMeta.hlLabel)
      .setEmoji(deUnlocked ? "🕯️" : "🔒")
      .setStyle(deUnlocked ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== ⚠️ Alert แจ้งเตือนก่อนเข้าเล่น ⚯ ดันเจี้ยนเครื่องรางยมทูต (แนะนำให้เล่นเป็นทีม!) =====
function buildHallowsTeamAlertPayload(actionSub, rUser) {
  const isHighest = actionSub === "highest";
  const nextFloor = rUser?.hlMaxFloor || 1;
  const confirmId = isHighest
    ? "dungeon:solo:highest_ok:hallows"
    : "dungeon:solo:pick_ok:hallows";
  const backMode = isHighest ? "solo_highest" : "solo_pick";

  const embed = new EmbedBuilder()
    .setTitle("⚠️ คำเตือนสำคัญ!! ดันเจี้ยนเครื่องรางยมทูต — แนะนำให้เล่นเป็นทีม!!")
    .setDescription(
      `🚨 **คุณกำลังจะเข้า ⚯ ดันเจี้ยนเครื่องรางยมทูต (${isHighest ? `ลุยเดี่ยวชั้นสูงสุด: ชั้น ${nextFloor}` : "เลือกชั้นลุยเดี่ยว"})**\n\n` +
        `👥 **ดันเจี้ยนนี้โหดมากและออกแบบมาให้ "เล่นเป็นทีม (เปิดตี้ลงด้วยกัน)"!!**\n` +
        `• ☠️ **บอสทุก 5 ชั้น (5, 10, 15, 20, 25, 30) มีสกิล "โจมตีจุดตาย"** ฆ่าผู้เล่น 1 คนตายทันทีในพริบตา! *(ลงคนเดียวถ้าไม่มีขนนกฟีนิกซ์คือตายจบรอบทันที!)*\n` +
        `• 🧠 **บอสครอบงำจิตใจ + 💫 ขัดเทิร์น + ตีหมู่แรงมากทุกชั้น**\n` +
        `• 🛡️ ควรมีเพื่อนสายซัพพอร์ต / ช่วยชุบชีวิต / ช่วยกันกด **\`🕯️ ปลดคำสาปจิตใจ\`**\n\n` +
        `👉 แนะนำกดปุ่มสีเขียว **👥 เปลี่ยนไปเปิดตี้ (แนะนำ!)** ด้านล่างเพื่อชวนเพื่อนลงด้วยกันครับ!`
    )
    .setColor(0xe74c3c);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("dungeon:party:pick:hallows")
      .setLabel("เปลี่ยนไปเปิดตี้ (แนะนำ!)")
      .setEmoji("👥")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(confirmId)
      .setLabel("ยืนยันลุยเดี่ยวต่อ")
      .setEmoji("⚠️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`dungeon:pick_dungeon:${backMode}`)
      .setLabel("เลือกดันเจี้ยนอื่น")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== โปรไฟล์ & อันดับหอคอย =====
function buildDungeonProfileEmbed(userId, displayName) {
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const wandInfo = getWandEffectiveInfo(ecoUser, ecoUser.equippedWand);
  const energy = getEnergyState(userId);
  const needXp = xpForNextLevel(rUser.level);

  const maxHp = 100 + (rUser.level - 1) * 10 + (rUser.hpBuff || 0);
  const totalBonusDmg = (rUser.level - 1) * 2 + wandInfo.totalDmg;
  const deUnlocked = hasUnlockedDeathEaterDungeon(rUser);
  const deStatusLine = deUnlocked
    ? `☠️ **ป้อมผู้เสพความตาย:** **ชั้น ${rUser.deMaxFloor || 1}/${DE_MAX_FLOOR}** *(พิชิตสูงสุด: ชั้น ${rUser.deHighestCleared || 0})*`
    : `☠️ **ป้อมผู้เสพความตาย:** 🔒 *ล็อก (ต้องผ่านหอคอยฮอกวอตส์ชั้น ${DE_UNLOCK_OLD_FLOOR} ก่อน)*`;
  const hlStatusLine = deUnlocked
    ? `⚯ **เครื่องรางยมทูต:** **ชั้น ${rUser.hlMaxFloor || 1}/${HALLOWS_MAX_FLOOR}** *(พิชิตสูงสุด: ชั้น ${rUser.hlHighestCleared || 0})*`
    : `⚯ **เครื่องรางยมทูต:** 🔒 *ล็อก (ต้องผ่านหอคอยฮอกวอตส์ชั้น ${DE_UNLOCK_OLD_FLOOR} ก่อน)*`;
  const specInfo = rUser.specialty ? SPECIALTY_PATHS[rUser.specialty] : null;
  const specStatusLine = specInfo
    ? `🌟 **สายเฉพาะทาง:** ${specInfo.emoji} **${specInfo.title}** *(${specInfo.shortLabel})*`
    : `🌟 **สายเฉพาะทาง:** *ยังไม่ได้เลือกสาย*`;

  return new EmbedBuilder()
    .setTitle(`🧙 โปรไฟล์นักผจญภัยของ ${displayName}`)
    .setDescription(
      `⭐ **เลเวล:** **Lv.${rUser.level}** *(EXP: ${rUser.xp}/${needXp})*\n` +
        `${specStatusLine}\n` +
        `🏰 **หอคอยฮอกวอตส์:** **ชั้น ${rUser.maxFloor}/${MAX_FLOOR}** *(พิชิตสูงสุด: ชั้น ${rUser.highestCleared})*\n` +
        `${deStatusLine}\n` +
        `${hlStatusLine}\n` +
        `❤️ **พลังชีวิตในดันเจี้ยน:** **${maxHp} HP**${rUser.hpBuff > 0 ? ` *(รวมยาบำรุง +${rUser.hpBuff})*` : ""}\n` +
        `🪄 **ไม้ที่ถือ:** **${wandInfo.displayName}** *(โบนัสดาเมจรวม: **+${totalBonusDmg}** | คริ **${Math.round((0.1 + wandInfo.bonusCrit) * 100)}%**)*\n` +
        `⚡ **สเตมิน่า:** **${energy.stamina}/${energy.maxStamina}** ${energy.bar}\n` +
        `🏆 เคลียร์ดันเจี้ยน: **${rUser.clearedRuns}** รอบ • สังหารบอสใหญ่: **${rUser.bossesKilled}** ตัว`
    )
    .setColor(0x9b59b6);
}

function buildDungeonLeaderboardEmbed() {
  const stats = loadRpgStats();
  const entries = Object.entries(stats)
    .filter(([, u]) => u && (u.highestCleared > 0 || (u.deHighestCleared || 0) > 0 || (u.hlHighestCleared || 0) > 0 || u.level > 1))
    .sort((a, b) => {
      const scoreB = (b[1].hlHighestCleared || 0) * 120 + (b[1].deHighestCleared || 0) * 100 + (b[1].highestCleared || 0);
      const scoreA = (a[1].hlHighestCleared || 0) * 120 + (a[1].deHighestCleared || 0) * 100 + (a[1].highestCleared || 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return (b[1].level || 1) - (a[1].level || 1);
    });

  if (entries.length === 0) {
    return new EmbedBuilder()
      .setTitle("🏆 หอเกียรติยศผู้พิชิตดันเจี้ยน")
      .setDescription("ยังไม่มีพ่อมดคนไหนพิชิตชั้นที่ 1 เลยเพื่อน ลองลุยเป็นคนแรกดิ๊!")
      .setColor(0xf1c40f);
  }

  const medals = ["🥇", "🥈", "🥉"];
  const lines = entries.slice(0, 10).map(([uid, u], idx) => {
    const icon = medals[idx] || `**${idx + 1}.**`;
    const deTag = (u.deHighestCleared || 0) > 0 ? ` • ☠️ **${u.deHighestCleared}/${DE_MAX_FLOOR}**` : "";
    const hlTag = (u.hlHighestCleared || 0) > 0 ? ` • ⚯ **${u.hlHighestCleared}/${HALLOWS_MAX_FLOOR}**` : "";
    return `${icon} <@${uid}> — 🏰 **${u.highestCleared}/${MAX_FLOOR}**${deTag}${hlTag} • **Lv.${u.level}** *(บอส ${u.bossesKilled})*`;
  });

  return new EmbedBuilder()
    .setTitle("🏆 หอเกียรติยศผู้พิชิตดันเจี้ยน (Top 10)")
    .setDescription(lines.join("\n"))
    .setColor(0xf1c40f);
}

// ===== ตัวช่วยเลือกโซน -> เลือกชั้น (รองรับครบทั้ง 3 ดันเจี้ยน!) =====
function buildZonePickerPayload(userId, mode, dungeonKey = "hogwarts") {
  const dKey = normalizeDungeonKey(dungeonKey);
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);

  const isDE = dKey === "deatheater";
  const isHL = dKey === "hallows";
  const zoneList = isHL ? HALLOWS_ZONES : isDE ? DE_ZONES : ZONES;
  const userMaxFloor = isHL
    ? rUser.hlMaxFloor || 1
    : isDE
      ? rUser.deMaxFloor || 1
      : rUser.maxFloor || 1;
  const totalFloors = isHL ? HALLOWS_MAX_FLOOR : isDE ? DE_MAX_FLOOR : MAX_FLOOR;
  const dungeonLabel = isHL
    ? "⚯ เครื่องรางยมทูต"
    : isDE
      ? "☠️ ป้อมผู้เสพความตาย"
      : "🏰 หอคอยฮอกวอตส์";

  const unlockedZones = zoneList.filter((z) => userMaxFloor >= z.start);
  const options = unlockedZones.map((z) => {
    const maxInZone = Math.min(z.end, userMaxFloor);
    return {
      label: `โซน ${z.index}: ${z.name} (ชั้น ${z.start}–${maxInZone})`.slice(0, 100),
      description: `บอสชั้น ${z.end}: ${z.bossName.replace(/^[^\s]+\s/, "")}`.slice(0, 100),
      value: String(z.index),
      emoji: z.emoji,
    };
  });

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(
          mode === "party"
            ? `👥 เปิดตี้ ${dungeonLabel} — เลือกโซน (1–${zoneList.length})`
            : `🗺️ เลือกชั้นเดี่ยว ${dungeonLabel} — เลือกโซน (1–${zoneList.length})`
        )
        .setDescription(
          `${dungeonLabel}: ตอนนี้คุณปลดล็อกถึง **ชั้น ${userMaxFloor}/${totalFloors}** แล้ว` +
            (isHL
              ? "\n👥 **คำแนะนำ: แนะนำให้เล่นเป็นทีม (เปิดตี้ลงด้วยกัน)!**\n🧠 *บอสโหดมาก มีดึงเพื่อนเข้าฝั่งบอส + ลูกหลง 100% + ขัดเทิร์น + ☠️ บอสทุก 5 ชั้นมีสกิลโจมตีจุดตาย (บอสสุ่มดรอป ⚯ หีบเครื่องรางยมทูต SSR!)*"
              : isDE
                ? "\n🎁 *มีโอกาสดรอปกล่องสุ่มเข้าคลังทุกชั้น (บอสชั้น 50 การันตี 👑 หีบ SSR!)*"
                : "") +
            "\nเลือกโซนที่ต้องการด้านล่างเพื่อเลือกชั้น:"
        )
        .setColor(isHL ? 0x1abc9c : isDE ? 0xc0392b : 0x9b59b6),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`dungeon:zone_select:${mode}:${dKey}`)
          .setPlaceholder("เลือกโซนของดันเจี้ยน...")
          .addOptions(options)
      ),
    ],
  };
}

function buildFloorPickerPayload(userId, mode, zoneIdx, dungeonKey = "hogwarts") {
  const dKey = normalizeDungeonKey(dungeonKey);
  const isDE = dKey === "deatheater";
  const isHL = dKey === "hallows";
  const rpgStats = loadRpgStats();
  const rUser = getRpgUser(rpgStats, userId);
  const zoneList = isHL ? HALLOWS_ZONES : isDE ? DE_ZONES : ZONES;
  const userMaxFloor = isHL
    ? rUser.hlMaxFloor || 1
    : isDE
      ? rUser.deMaxFloor || 1
      : rUser.maxFloor || 1;
  const zone = zoneList.find((z) => z.index === zoneIdx) || zoneList[0];

  const options = [];
  for (let f = zone.start; f <= Math.min(zone.end, userMaxFloor); f++) {
    const spec = getFloorSpec(f, dKey);
    const nmTag = isHL ? " [⚯]" : isDE ? " [☠️]" : spec.isNightmare ? " [×2💀]" : "";
    const extraReward = isHL
      ? spec.isBoss
        ? " + ลุ้นหีบยมทูตSSR!"
        : " + ลุ้นกล่องสุ่ม"
      : isDE
        ? f >= 50
          ? " + หีบSSR×1-2!"
          : " + ลุ้นกล่องสุ่ม"
        : f >= 30
          ? " + หีบSSR×1"
          : "";
    options.push({
      label: `ชั้น ${f}${spec.isBoss ? " [BOSS 🔥]" : ""}${nmTag} — ${spec.enemyName.replace(/^[^\s]+\s/, "")}`.slice(0, 100),
      description: `HP ${fmt(spec.baseHp)} • ATK ${spec.minDmg}-${spec.maxDmg} • ${fmt(spec.goldMin)}-${fmt(spec.goldMax)}G${extraReward}`.slice(0, 100),
      value: String(f),
      emoji: spec.isBoss ? "💀" : spec.isNightmare ? "🔥" : zone.emoji,
    });
  }

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(`${zone.emoji} ${zone.name} (${isHL ? "เครื่องรางยมทูต" : isDE ? "ป้อมผู้เสพฯ" : "ฮอกวอตส์"}) — เลือกชั้นที่จะลง`)
        .setDescription(
          mode === "party"
            ? "เลือกชั้นเพื่อเปิด **Lobby ชวนเพื่อน (2 คนขึ้นไป ไม่จำกัดจำนวน!)** ในห้อง `#ดันเจี้ยน`!"
            : "เลือกชั้นเพื่อ **ลุยเดี่ยว** ทันที!"
        )
        .setColor(isHL ? 0x1abc9c : isDE ? 0xc0392b : 0x9b59b6),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`dungeon:floor_select:${mode}:${dKey}`)
          .setPlaceholder("เลือกชั้นที่จะลุย...")
          .addOptions(options)
      ),
    ],
  };
}

function formatBossDebuffs(battle) {
  const tags = [];
  if (battle.bossTrueForm) tags.push(`🌌 ร่างแท้จริง(+25%)`);
  if (battle.bossEnraged) tags.push(`😡 คลั่ง+20%`);
  if (battle.bossShield > 0) tags.push(`🛡️ เกราะเวท(-50%)`);
  if (battle.bossSkillReflect > 0) tags.push(`🪞 สะท้อนสกิล 100%!!`);
  if (battle.bossReflect > 0) tags.push(`🪞 สะท้อน(30%)`);
  if (battle.bossBurn > 0) tags.push(`🔥 เผา(${battle.bossBurn})`);
  if (battle.bossBleed > 0) tags.push(`🩸 เลือดออก(${battle.bossBleed})`);
  if (battle.bossPoison > 0) tags.push(`🐍 พิษ(${battle.bossPoison})`);
  if (battle.bossVulnerable > 0) tags.push(`💔 เปราะ+20%(${battle.bossVulnerable})`);
  if (battle.bossStun > 0) tags.push(`🧊 แช่แข็ง`);
  if (battle.bossChronoStop > 0) tags.push(`⛓️ ตรึงกาลหยุดสมบูรณ์`);
  if (battle.bossDragonSeal > 0) tags.push(`🐉 สยบมังกรทลายสวรรค์`);
  if (battle.bossSilenced > 0) tags.push(`🔇 ปิดผนึกสกิล`);
  if (battle.bossAntiHealTurns > 0 && battle.bossAntiHeal > 0) {
    tags.push(`🩸 ตัดฮีล-${Math.round(battle.bossAntiHeal * 100)}%`);
  }
  if (battle.bossConfuse > 0) tags.push(`🌀 สับสน(${battle.bossConfuse})`);
  if (battle.bossWeaken > 0) tags.push(`⚡ อ่อนแรง(${battle.bossWeaken})`);
  return tags.length > 0 ? ` • ${tags.join(" ")}` : "";
}

// ===== บอสชั้น 25+ ตายครั้งแรก -> คืนชีพเป็น "ร่างแท้จริง" (ชั้น 29+ ฟื้น 30% + กางกระจกสะท้อนสกิล + ATK +35%!) =====
function checkBossTrueFormRevive(battle, logs) {
  if (!battle.spec?.isAbyssBoss) return false;
  if (battle.bossHp > 0 || battle.bossRevived) return false;

  const isApex = Boolean(battle.spec?.isApexBoss);
  battle.bossRevived = true;
  battle.bossTrueForm = true;
  const revivePct = isApex ? 0.3 : 0.2;
  battle.bossHp = Math.max(100, Math.round(battle.bossMaxHp * revivePct));
  battle.bossBurn = 0;
  battle.bossBleed = 0;
  battle.bossPoison = 0;
  battle.bossVulnerable = 0;
  battle.bossStun = 0;
  battle.bossConfuse = 0;
  battle.bossWeaken = 0;
  battle.bossShield = 1; // กางเกราะเวททันทีตอนจุติร่างแท้จริง!
  if (isApex) {
    battle.bossAntiHeal = 0;
    battle.bossAntiHealTurns = 0;
    battle.bossSilenced = 0;
    battle.bossChronoStop = 0;
    battle.bossDragonSeal = 0;
    battle.bossSkillReflect = 1; // กางกระจกสะท้อนสกิล 100% ทันที!
  }

  logs.push(
    isApex
      ? `☠️🌌 **ร่างเทพอเวจีแท้จริงตื่นขึ้น!!** **${battle.spec.enemyName}** ฉีกความตายและคืนชีพ!! ฟื้นเลือด **+${fmt(battle.bossHp)} HP (30%)** + ล้างดีบัฟทั้งหมด + กาง **🛡️ เกราะเวท & 🪞 กระจกสะท้อนสกิล 100%** + **โจมตีแรงขึ้นถาวร +35%!!**`
      : `🌌💀 **ร่างแท้จริงตื่นขึ้น!!** **${battle.spec.enemyName}** ปฏิเสธความตายและคืนชีพเป็น **ร่างแท้จริง!!** ฟื้นเลือดกลับมา **+${fmt(battle.bossHp)} HP (20%)** + ล้างดีบัฟทั้งหมด + กาง **🛡️ เกราะเวท** + **โจมตีแรงขึ้นถาวร +25%!!**`
  );
  return true;
}

const SELF_SUPPORT_SKILLS = new Set([
  "shield",
  "mana_surge",
  "heal",
  "patronum",
  "party_heal",
  "party_shield",
  "phoenix_song",
  "spec_merlin_sanctuary",
  "spec_ctrl_chrono_rewind",
  "spec_ctrl_time_dominion",
  "spec_sup_divine_mend",
  "spec_sup_phoenix_rebirth",
  "spec_sup_holy_grace",
  "spec_sup_immortal_vow",
  "spec_sup_mana_fountain",
  "spec_sup_mind_aegis",
  "spec_sup_war_banner",
  "spec_sup_citadel_blessing",
]);

const CONTROL_REFLECT_SKILLS = new Set([
  "freeze",
  "confundo",
  "incarcerous",
  "time_freeze",
  "silencio_maxima",
  "chrono_lock",
  "dragon_heavens",
]);

function formatFighterBuffs(f) {
  const tags = [];
  if (f.mindControlled) tags.push("🧠ฝั่งบอส");
  if (f.turnSkipped > 0) tags.push("💫ขัดเทิร์น");
  if (f.mindWardUsed) tags.push("🕯️กันจิต100%");
  if (f.mindImmune > 0) tags.push(`✨กันจิต(${f.mindImmune})`);
  if (f.shield) tags.push("🛡️");
  if (f.luckyCrit) tags.push("🍀");
  if (f.empowered) tags.push("🦌+35%");
  if (f.skillNullified > 0) tags.push(`🚫ผนึกสกิล(${f.skillNullified})`);
  return tags.length > 0 ? ` ${tags.join(" ")}` : "";
}

function recordDeathIfKo(target, cause) {
  if (target && target.hp <= 0 && !target.deathCause) {
    target.deathCause = cause;
  }
}

// ===== คำนวณการออกท่าของผู้เล่น (รองรับสกิลประจำตัวครบทุกสกิล + เกราะเวทบอส/สะท้อนสกิล/ลบล้างสกิล/คืนชีพร่างแท้จริง!) =====
function applyPlayerMove(fighter, battle, moveType, allies = [fighter]) {
  const prevBossHp = battle.bossHp;
  const res = executePlayerMoveCore(fighter, battle, moveType, allies);
  if (!res.ok || res.freeAction) return res;

  if (!res.skillNullifyAppliedNow && (fighter.skillNullified || 0) > 0) {
    fighter.skillNullified = Math.max(0, fighter.skillNullified - 1);
  }

  const dealtToBoss = prevBossHp - battle.bossHp;
  if (dealtToBoss > 0) {
    // 💥🧠 โดนลูกหลงเต็มๆ 100%! เพื่อนที่ถูกบอสดึงไปอยู่ฝั่งบอสรับดาเมจเต็มจำนวนทุกครั้งที่ทีมตีบอส/ร่ายสกิล!
    const controlledTargets = (allies || []).filter(
      (a) => a.hp > 0 && a.mindControlled
    );
    for (const mc of controlledTargets) {
      mc.hp = Math.max(0, mc.hp - dealtToBoss);
      if (mc.hp <= 0) {
        mc.mindControlled = false;
        recordDeathIfKo(
          mc,
          `💥 โดนลูกหลง 100% จาก ${fighter.name} ตีบอส (ขณะอยู่ฝั่งบอส)`
        );
        res.logs.push(
          `💥🧠 **โดนลูกหลงเต็มๆ 100%!!** **${mc.name}** *(ที่ถูกดึงอยู่ฝั่งบอส)* รับดาเมจไปด้วย **-${fmt(dealtToBoss)} HP** 💀 *(หมดสติหลุดจากฝั่งบอส!)*`
        );
      } else {
        res.logs.push(
          `💥🧠 **โดนลูกหลงเต็มๆ 100%!!** **${mc.name}** *(ที่ถูกดึงอยู่ฝั่งบอส)* รับดาเมจไปด้วย **-${fmt(dealtToBoss)} HP** *(เหลือ ${mc.hp}/${mc.maxHp} HP)*`
        );
      }
    }

    // 🌑 พาสซีฟสายเฉพาะทาง "ศาสตร์มืด": ร่ายคาถาศาสตร์มืดดูดเลือด 20% + ตัดฮีลบอส -50% (2 ตา)
    if (
      fighter.specialty === "dark" &&
      SKILLS[moveType]?.category === "ศาสตร์มืด"
    ) {
      if (fighter.hp > 0) {
        const darkLs = Math.max(10, Math.round(dealtToBoss * 0.2));
        const actualDarkLs = Math.min(fighter.maxHp - fighter.hp, darkLs);
        fighter.hp = Math.min(fighter.maxHp, fighter.hp + darkLs);
        battle.bossAntiHeal = Math.max(battle.bossAntiHeal || 0, 0.5);
        battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 2);
        res.logs.push(
          `🌑 **พาสซีฟสายศาสตร์มืด:** ดูดเลือด **+${actualDarkLs} HP** + ตัดฮีลบอส -50%!`
        );
      }
    }

    if (fighter.lifesteal > 0 && fighter.hp > 0) {
      const ls = Math.max(1, Math.round(dealtToBoss * fighter.lifesteal));
      const actualLs = Math.min(fighter.maxHp - fighter.hp, ls);
      fighter.hp = Math.min(fighter.maxHp, fighter.hp + ls);
      if (actualLs > 0) {
        res.logs.push(`🩸 **ดูดเลือดจากอุปกรณ์** ฟื้นให้ **${fighter.name}** **+${actualLs} HP**!`);
      }
    }
    if (fighter.antiHeal > 0) {
      battle.bossAntiHeal = Math.max(battle.bossAntiHeal || 0, fighter.antiHeal);
      battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 2);
    }
  }

  // 🛡️💧 พาสซีฟสายเฉพาะทาง "ซัพพอร์ต": ร่ายคาถาสายซัพพอร์ตฟื้นมานา +15 MP ให้ฝั่งผู้เล่นทุกคน!
  if (
    fighter.specialty === "support" &&
    SKILLS[moveType]?.category === "ซัพพอร์ต"
  ) {
    const goodAlive = (allies || []).filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.mp = Math.min(a.maxMp, a.mp + 15);
    }
    if (goodAlive.length > 0) {
      res.logs.push(`🛡️💧 **พาสซีฟสายซัพพอร์ต:** ฟื้นมานาให้ฝั่งผู้เล่นทุกคน **+15 MP**!`);
    }
  }
  if (fighter.mpRegen > 0 && fighter.hp > 0) {
    const mpGain = Math.min(fighter.maxMp - fighter.mp, fighter.mpRegen);
    if (mpGain > 0) {
      fighter.mp = Math.min(fighter.maxMp, fighter.mp + mpGain);
    }
  }
  if (dealtToBoss > 0 && battle.bossReflect > 0) {
    const reflectDmg = Math.min(
      Math.round(fighter.maxHp * 0.45),
      Math.max(15, Math.round(dealtToBoss * 0.3))
    );
    fighter.hp = Math.max(0, fighter.hp - reflectDmg);
    recordDeathIfKo(fighter, `🪞 โดนเกราะสะท้อนดาเมจของ ${battle.spec.enemyName}`);
    res.logs.push(
      `🪞 **เกราะสะท้อนของบอส** สะท้อนดาเมจกลับใส่ **${fighter.name}** **-${reflectDmg} HP**!${fighter.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
    );
  } else if (
    dealtToBoss > 0 &&
    battle.spec?.isApexBoss &&
    SKILLS[moveType] &&
    !SELF_SUPPORT_SKILLS.has(moveType) &&
    fighter.hp > 0 &&
    Math.random() < (battle.spec.floor >= 30 ? 0.3 : 0.2)
  ) {
    // ออร่าสะท้อนสกิลติดตัวของบอสชั้น 29 (20%) & ชั้น 30 (30%)!
    const passiveReflect = Math.min(
      Math.round(fighter.maxHp * 0.6),
      Math.max(35, Math.round(dealtToBoss * 0.45))
    );
    fighter.hp = Math.max(0, fighter.hp - passiveReflect);
    recordDeathIfKo(
      fighter,
      `🪞⚡ โดนออร่าสะท้อนสกิล (${SKILLS[moveType].name}) ของ ${battle.spec.enemyName}`
    );
    res.logs.push(
      `🪞⚡ **ออร่าสะท้อนสกิลของบอสชั้น ${battle.spec.floor}!** สะท้อนพลังคาถา **${SKILLS[moveType].name}** กลับใส่ **${fighter.name}** **-${passiveReflect} HP**!!${fighter.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
    );
  }

  checkBossTrueFormRevive(battle, res.logs);

  // 🐾 สัตว์เลี้ยงคู่หู (โหมดพาไปด้วย) ออกสกิลช่วยสู้ทุกเทิร์น!
  if (battle.bossHp > 0 && fighter.hp > 0) {
    const petLog = triggerCompanionSkillInDungeon(fighter.id, fighter, battle, allies);
    if (petLog) {
      res.logs.push(petLog);
      checkBossTrueFormRevive(battle, res.logs);
    }
  }
  return res;
}

function executePlayerMoveCore(fighter, battle, moveType, allies = [fighter]) {
  const logs = [];
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, fighter.id);

  if (moveType === "potion_heal") {
    if ((ecoUser.inventory?.episkey_kit || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **🧪 น้ำยาฟื้นฟู** ในคลังเลยเพื่อน" };
    }
    if (fighter.hp >= fighter.maxHp) {
      return { ok: false, error: `❤️ เลือดเต็มหลอด (${fighter.maxHp} HP) อยู่แล้วเพื่อน!` };
    }
    ecoUser.inventory.episkey_kit -= 1;
    if (ecoUser.inventory.episkey_kit <= 0) delete ecoUser.inventory.episkey_kit;
    saveEconomy(eco);
    const healed = Math.min(fighter.maxHp - fighter.hp, 45);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + 45);
    logs.push(`🧪 **${fighter.name}** ซดน้ำยาฟื้นฟู เลือดเพิ่ม **+${healed} HP** *(ไม่เสียเทิร์น!)*`);
    return { ok: true, freeAction: true, logs };
  }

  if (moveType === "potion_heal_100") {
    if ((ecoUser.inventory?.heal_elixir || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **❤️ น้ำยาฟื้นฟูขั้นสูง (+100 HP)** ในคลังเลยเพื่อน" };
    }
    if (fighter.hp >= fighter.maxHp) {
      return { ok: false, error: `❤️ เลือดเต็มหลอด (${fighter.maxHp} HP) อยู่แล้วเพื่อน!` };
    }
    ecoUser.inventory.heal_elixir -= 1;
    if (ecoUser.inventory.heal_elixir <= 0) delete ecoUser.inventory.heal_elixir;
    saveEconomy(eco);
    const healed = Math.min(fighter.maxHp - fighter.hp, 100);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + 100);
    logs.push(
      `❤️ **${fighter.name}** ซด **น้ำยาฟื้นฟูขั้นสูง** เลือดเพิ่ม **+${healed} HP** *(ตอนนี้ ${fighter.hp}/${fighter.maxHp} HP • ไม่เสียเทิร์น!)*`
    );
    return { ok: true, freeAction: true, logs };
  }

  if (moveType === "potion_mana") {
    if ((ecoUser.inventory?.mana_elixir || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **💧 น้ำยามานาบริสุทธิ์ (+100 MP)** ในคลังเลยเพื่อน" };
    }
    if (fighter.mp >= fighter.maxMp) {
      return { ok: false, error: `💧 มานาเต็มหลอด (${fighter.maxMp} MP) อยู่แล้วเพื่อน!` };
    }
    ecoUser.inventory.mana_elixir -= 1;
    if (ecoUser.inventory.mana_elixir <= 0) delete ecoUser.inventory.mana_elixir;
    saveEconomy(eco);
    const gained = Math.min(fighter.maxMp - fighter.mp, 100);
    fighter.mp = Math.min(fighter.maxMp, fighter.mp + 100);
    logs.push(
      `💧 **${fighter.name}** ซด **น้ำยามานาบริสุทธิ์** ฟื้นมานา **+${gained} MP** *(ตอนนี้ ${fighter.mp}/${fighter.maxMp} MP • ไม่เสียเทิร์น!)*`
    );
    return { ok: true, freeAction: true, logs };
  }

  if (moveType === "potion_lucky") {
    if ((ecoUser.inventory?.felix_felicis || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **🍀 น้ำยานำโชค** ในคลังเลยเพื่อน" };
    }
    if (fighter.luckyCrit) {
      return { ok: false, error: "🍀 เปิดบัฟคริติคอล 100% ค้างไว้อยู่แล้วเพื่อน!" };
    }
    ecoUser.inventory.felix_felicis -= 1;
    if (ecoUser.inventory.felix_felicis <= 0) delete ecoUser.inventory.felix_felicis;
    saveEconomy(eco);
    fighter.luckyCrit = true;
    logs.push(`🍀 **${fighter.name}** ซดน้ำยานำโชค! โจมตีครั้งถัดไปติดคริติคอล **×2 แน่นอน 100%** *(ไม่เสียเทิร์น!)*`);
    return { ok: true, freeAction: true, logs };
  }

  if (moveType === "revive_ally") {
    const fallen = allies.find((a) => a.hp <= 0);
    if (!fallen) {
      return { ok: false, error: "✅ ไม่มีเพื่อนในตี้ที่หมดสติอยู่เลยเพื่อน!" };
    }
    if ((ecoUser.inventory?.phoenix_feather || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **🪶 ขนนกฟีนิกซ์ชุบชีวิต** ในคลังเลยเพื่อน!" };
    }
    ecoUser.inventory.phoenix_feather -= 1;
    if (ecoUser.inventory.phoenix_feather <= 0) delete ecoUser.inventory.phoenix_feather;
    saveEconomy(eco);
    fallen.hp = Math.max(1, Math.round(fallen.maxHp * 0.6));
    fallen.mp = Math.min(fallen.maxMp, fallen.mp + 40);
    fallen.mindControlled = false;
    fallen.deathCause = null;
    logs.push(
      `🪶✨ **${fighter.name}** โบก **ขนนกฟีนิกซ์ชุบชีวิต!!** ชุบชีวิต **${fallen.name}** กลับมาสู้ต่อด้วยเลือด **${fallen.hp}/${fallen.maxHp} HP** *(ไม่เสียเทิร์น!)*`
    );
    return { ok: true, freeAction: true, logs };
  }

  if (moveType === "mass_revive_all") {
    const fallenList = allies.filter((a) => a.hp <= 0);
    if (fallenList.length === 0) {
      return { ok: false, error: "✅ ไม่มีเพื่อนในตี้ที่หมดสติอยู่เลยเพื่อน!" };
    }
    if ((ecoUser.inventory?.hallows_mass_feather || 0) <= 0) {
      return { ok: false, error: "❌ ไม่มี **🪶 ขนนกคืนชีพหมู่ (Hallows)** ในคลังเลยเพื่อน!" };
    }
    ecoUser.inventory.hallows_mass_feather -= 1;
    if (ecoUser.inventory.hallows_mass_feather <= 0) {
      delete ecoUser.inventory.hallows_mass_feather;
    }
    saveEconomy(eco);
    for (const fallen of fallenList) {
      fallen.hp = Math.max(1, Math.round(fallen.maxHp * 0.7));
      fallen.mp = Math.min(fallen.maxMp, fallen.mp + 50);
      fallen.mindControlled = false;
      fallen.deathCause = null;
    }
    logs.push(
      `🪶🌟 **${fighter.name}** ปลดปล่อย **ขนนกคืนชีพหมู่ (Hallows)!!** ชุบชีวิตเพื่อนที่หมดสติทั้งหมด **${fallenList.length} คน** กลับมาพร้อมเลือด **70% HP + 50 MP** *(ไม่เสียเทิร์น!)*`
    );
    return { ok: true, freeAction: true, logs };
  }

  const skillUpg = SKILLS[moveType]?.specialtyOnly
    ? getSkillUpgradeInfo(fighter.skillUpgrades?.[moveType] || 0)
    : getSkillUpgradeInfo(0);
  const supportHealMult =
    (fighter.specialty === "support" ? 1.35 : 1.0) *
    (skillUpg.level > 0 ? skillUpg.powerMult : 1.0);

  const tickSkillCds = () => {
    for (const k of Object.keys(fighter.skillCds || {})) {
      if (fighter.skillCds[k] > 0) fighter.skillCds[k] -= 1;
    }
  };

  const calcFinalDmg = (rawDmg, extraCrit = 0) => {
    const totalMult = fighter.dragonBloodMult || 1.0;
    let dmg = Math.round(rawDmg * totalMult);
    let critBonus = extraCrit;
    const notes = [];
    if (skillUpg.level > 0) {
      dmg = Math.round(dmg * skillUpg.powerMult);
      critBonus += skillUpg.critBonus || 0;
      notes.push(
        `⬆️ ขั้นกว่า +${skillUpg.level} (+${Math.round((skillUpg.powerMult - 1) * 100)}%)`
      );
    }
    if (
      fighter.specialty === "destruction" &&
      SKILLS[moveType]?.category === "ทำลายล้าง"
    ) {
      dmg = Math.round(dmg * 1.25);
      critBonus += 0.1;
      notes.push("🔥 สายทำลายล้าง +25%");
    }
    if (totalMult > 1.01) {
      notes.push(`⚡ พลังเสริม +${Math.round((totalMult - 1) * 100)}%`);
    }
    if (battle.bossVulnerable > 0) {
      dmg = Math.round(dmg * 1.2);
      notes.push("💔 เปราะ +20%");
    }
    if (fighter.empowered) {
      dmg = Math.round(dmg * 1.35);
      fighter.empowered = false;
      notes.push("🦌 เสริมพลัง +35%");
    }
    const isCrit =
      fighter.luckyCrit || Math.random() < fighter.bonusCrit + critBonus;
    if (isCrit) {
      dmg = Math.round(dmg * 1.75);
      fighter.luckyCrit = false;
      notes.push("💥 คริติคอล!");
    }
    if (battle.bossShield > 0) {
      const shattersShield =
        moveType === "reducto" ||
        moveType === "avada_mastery" ||
        moveType === "celestial_bolt" ||
        moveType === "dragon_heavens" ||
        moveType === "spec_supernova" ||
        moveType === "spec_dest_solar_flare" ||
        moveType === "spec_dest_phoenix_cataclysm" ||
        moveType === "spec_dark_doomsday";
      if (shattersShield) {
        battle.bossShield = 0;
        notes.push("💥 ทะลุ & ทำลายเกราะเวทบอส!");
      } else if (
        fighter.armorPierce ||
        moveType === "abyss_rend" ||
        moveType === "spec_soul_eclipse" ||
        moveType === "spec_dest_thunder_spear" ||
        moveType === "spec_dest_railgun_bolt" ||
        moveType === "spec_dest_zeus_wrath" ||
        moveType === "spec_dark_crimson_pact" ||
        moveType === "spec_dark_vampiric_nova" ||
        moveType === "spec_dark_immortal_drain" ||
        moveType === "spec_dark_oblivion" ||
        moveType === "spec_dark_soul_shackle"
      ) {
        notes.push("🗡️ เจาะเกราะ 100%!");
      } else {
        dmg = Math.max(1, Math.round(dmg * 0.5));
        notes.push("🛡️ เกราะเวทบอส -50%");
      }
    }
    // 🚨 บอสดันเจี้ยนเครื่องรางยมทูตชั้น 15+ (ลงคนเดียว): ออร่าต้านสู้เดี่ยว ลดดาเมจที่บอสได้รับ -60%!
    if (
      battle.spec?.isHallows &&
      battle.spec?.isBoss &&
      battle.spec?.floor >= 15 &&
      (allies || []).length === 1
    ) {
      dmg = Math.max(1, Math.round(dmg * 0.4));
      notes.push("👥 เกราะต้านสู้เดี่ยว -60%");
    }
    return { dmg, note: notes.length > 0 ? ` *(${notes.join(" • ")})*` : "" };
  };

  if (moveType === "scroll") {
    const scroll = getBestScrollInInventory(fighter.id);
    if (!scroll) {
      return { ok: false, error: "❌ ไม่มีม้วนคาถาต้องห้ามในคลังเลยเพื่อน" };
    }
    ecoUser.inventory[scroll.key] -= 1;
    if (ecoUser.inventory[scroll.key] <= 0) delete ecoUser.inventory[scroll.key];
    saveEconomy(eco);
    tickSkillCds();

    // ม้วนคาถาซื้อใช้ครั้งเดียวมีโอกาสร่ายพลาด 22% (ลดลงตามเลเวลนักผจญภัย ต่ำสุด 10% • น้ำยานำโชคไม่พลาด 100%)
    const scrollMissChance = getScrollMiscastChance(fighter.level);
    if (!fighter.luckyCrit && Math.random() < scrollMissChance) {
      logs.push(
        `💨 📜 **${fighter.name}** ฉีกม้วน **${scroll.name}** แต่ออกเสียงเพี้ยน! ม้วนไหม้เป็นควันฟู่ — **ร่ายพลาด!** *(โอกาสพลาดม้วน ${formatMiscastPct(scrollMissChance)} ที่ Lv.${fighter.level})*`
      );
      return { ok: true, freeAction: false, logs };
    }

    const { dmg, note } = calcFinalDmg(
      randInt(scroll.minDmg, scroll.maxDmg) + fighter.bonusDmg
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `💀 **${fighter.name}** ฉีกม้วน **${scroll.name}** ซัดบอสไป **${fmt(dmg)} ดาเมจ**!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // เช็กคูลดาวน์และ MP ของสกิลในแค็ตตาล็อก SKILLS
  const skillDef = SKILLS[moveType];
  if (skillDef) {
    if ((fighter.skillNullified || 0) > 0) {
      return {
        ok: false,
        error: `🚫 คุณติดสถานะ **ถูกลบล้างสกิลทั้งหมด!** ไม่สามารถใช้สกิลใดๆ ได้ในตานี้ *(กด ⚡ ปลดอาวุธ หรือ ใช้น้ำยาแทน!)*`,
      };
    }
    const cdLeft = fighter.skillCds?.[moveType] || 0;
    if (cdLeft > 0) {
      return {
        ok: false,
        error: `⏳ ${skillDef.emoji} **${skillDef.name}** ยังติดคูลดาวน์อีก **${cdLeft} เทิร์น**`,
      };
    }
    const effMpCost = getEffectiveSkillMpCost(skillDef, skillUpg.level);
    if (effMpCost > 0 && fighter.mp < effMpCost) {
      return {
        ok: false,
        error: `❌ มานาไม่พอร่าย ${skillDef.emoji} **${skillDef.name}** (ต้องใช้ **${effMpCost} MP**)`,
      };
    }
    if (effMpCost > 0) {
      fighter.mp -= effMpCost;
    } else {
      fighter.mp = Math.min(fighter.maxMp, fighter.mp + Math.abs(effMpCost));
    }
    tickSkillCds();
    if (skillDef.cooldown > 0) {
      const cdReduce =
        (fighter.specialty === "control" && skillDef.category === "คุมเกม"
          ? 1
          : 0) + (skillUpg.cdReduce || 0);
      fighter.skillCds[moveType] = Math.max(1, skillDef.cooldown - cdReduce);
    }

    // คาถาที่เรียนมามีโอกาสร่ายพลาดน้อยและยิ่งเลเวลสูงยิ่งแม่น (เกราะ/ฮีล และน้ำยานำโชคไม่พลาด 100%)
    const missChance = getSkillMiscastChance(moveType, fighter.level);
    if (missChance > 0 && !fighter.luckyCrit && Math.random() < missChance) {
      logs.push(
        `💨 ${skillDef.emoji} **${fighter.name}** ร่าย **${skillDef.name}** พลาดเป้า! *(ไม้กายสิทธิ์พ่นควันฟู่ — โอกาสพลาด ${formatMiscastPct(missChance)} ที่ Lv.${fighter.level})*`
      );
      return { ok: true, freeAction: false, logs };
    }

    // 🪞 กระจกสะท้อนสกิล 100% ของบอสชั้น 29+: สะท้อนสกิลโจมตี/คุมเกมทุกชนิดกลับใส่คนร่ายเต็มๆ! (ยกเว้น สกิลขั้นกว่าสายคุมเกม ⏳ พินาศกาลเวลา ที่ทุบกระจกแตกได้!)
    if (
      battle.bossSkillReflect > 0 &&
      !SELF_SUPPORT_SKILLS.has(moveType) &&
      moveType !== "spec_time_shatter" &&
      moveType !== "spec_ctrl_mirror_break" &&
      moveType !== "spec_ctrl_void_dispel"
    ) {
      const floorMult = battle.spec?.floor >= 30 ? 1.55 : 1.35;
      const rawReflect = Math.round(
        (40 + (fighter.bonusDmg || 0) * 0.9 + Math.max(20, skillDef.mpCost || 20) * 1.45) *
          floorMult
      );
      const afterArmor =
        fighter.armorReduce > 0
          ? Math.round(rawReflect * (1 - fighter.armorReduce * 0.5))
          : rawReflect;
      const reflectDmg = Math.min(
        Math.round(fighter.maxHp * 0.8),
        Math.max(55, afterArmor)
      );
      fighter.hp = Math.max(0, fighter.hp - reflectDmg);
      recordDeathIfKo(
        fighter,
        `🪞💥 โดนกระจกสะท้อนสกิล 100% (${skillDef.name}) สะท้อนใส่ตัวเอง`
      );

      let extraEffect = "";
      let skillNullifyAppliedNow = false;
      if (CONTROL_REFLECT_SKILLS.has(moveType) && fighter.hp > 0) {
        fighter.skillNullified = Math.max(fighter.skillNullified || 0, 1);
        fighter.mp = Math.max(0, fighter.mp - 20);
        skillNullifyAppliedNow = true;
        extraEffect = " + **โดนคำสาปย้อนกลับติด 🚫 ผนึกสกิล 1 เทิร์น & -20 MP!**";
      }
      const ko = fighter.hp <= 0 ? " 💀 *(หมดสติ!)*" : "";
      logs.push(
        `🪞💥 **กระจกสะท้อนสกิลทำงาน!!** **${battle.spec.enemyName}** สะท้อน ${skillDef.emoji} **${skillDef.name}** กลับใส่ **${fighter.name}** เต็มๆ **-${fmt(reflectDmg)} HP**${extraEffect}${ko} *(บอสไม่ได้รับดาเมจและไม่ติดสถานะใดๆ!)*`
      );
      return { ok: true, freeAction: false, skillNullifyAppliedNow, logs };
    }
  }

  if (moveType === "slash") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(24, 34) + fighter.bonusDmg) * 1.25)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 2);
    logs.push(
      `🗡️ **${fighter.name}** ร่าย **เฉือนคมมีด** ทำดาเมจ **${fmt(dmg)}** + ติดเลือดออก!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "heavy") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(28, 40) + fighter.bonusDmg) * 1.45)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 2);
    logs.push(
      `🔥 **${fighter.name}** ร่าย **เพลิงผลาญ** ใส่บอส **${fmt(dmg)} ดาเมจ** + ติดไฟไหม้!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "freeze") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(22, 32) + fighter.bonusDmg) * 1.15)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    const freezeChance = Math.min(
      0.95,
      0.45 + (fighter.specialty === "control" ? 0.25 : 0)
    );
    const froze = Math.random() < freezeChance;
    if (froze) battle.bossStun = 1;
    logs.push(
      `🧊 **${fighter.name}** ร่าย **แช่แข็งตัว** ทำดาเมจ **${fmt(dmg)}**${froze ? " ❄️ **บอสโดนแช่แข็งข้ามเทิร์น!**" : ""}${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "confundo") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(20, 28) + fighter.bonusDmg) * 1.1)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossConfuse = Math.max(battle.bossConfuse || 0, 2);
    logs.push(
      `🌀 **${fighter.name}** ร่าย **คาถางงงวย** ทำดาเมจ **${fmt(dmg)}** + บอสติดสับสน 2 เทิร์น!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "lightning") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(28, 38) + fighter.bonusDmg) * 1.6),
      0.35
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `⚡ **${fighter.name}** ฟาด **พายุสายฟ้า** ใส่บอส **${fmt(dmg)} ดาเมจ!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "bombarda") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(34, 46) + fighter.bonusDmg) * 2.15)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `💣 **${fighter.name}** ระเบิด **ระเบิดกัมปนาท** ซัดบอส **${fmt(dmg)} ดาเมจ!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "basilisk_venom") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(24, 34) + fighter.bonusDmg) * 1.3)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 3);
    logs.push(
      `🐍 **${fighter.name}** ปล่อย **พิษบาซิลิสก์** ทำดาเมจ **${fmt(dmg)}** + พิษ 3 เทิร์น & บอสเปราะรับดาเมจ +20%!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "life_drain") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(28, 40) + fighter.bonusDmg) * 1.75)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    const drain = Math.max(10, Math.round(dmg * 0.5));
    const actual = Math.min(fighter.maxHp - fighter.hp, drain);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + drain);
    logs.push(
      `🩸 **${fighter.name}** ร่าย **ดูดพลังชีวิต** ทำดาเมจ **${fmt(dmg)}** และดูดเลือดคืน **+${actual} HP**!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "fiendfyre") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(38, 52) + fighter.bonusDmg) * 2.75)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    logs.push(
      `☄️ **${fighter.name}** ปลดปล่อย **เพลิงปีศาจ Fiendfyre** เผาผลาญบอส **${fmt(dmg)} ดาเมจ!!** + เผา 3 เทิร์น!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "reducto") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(26, 36) + fighter.bonusDmg) * 1.45)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `💥 **${fighter.name}** ร่าย **คาถาทำลายล้าง (Reducto)** ซัดบอส **${fmt(dmg)} ดาเมจ!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "confringo") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(34, 46) + fighter.bonusDmg) * 2.3)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 2);
    logs.push(
      `🌋 **${fighter.name}** ร่าย **เพลิงระเบิด (Confringo)** ซัดบอส **${fmt(dmg)} ดาเมจ!!** + เผา 3 เทิร์น & บอสเปราะ +20%!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "meteor_hex") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(40, 54) + fighter.bonusDmg) * 3.1)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `🌠 **${fighter.name}** อัญเชิญ **อุกกาบาตเวท** ถล่มบอส **${fmt(dmg)} ดาเมจมหาศาล!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "incarcerous") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(22, 32) + fighter.bonusDmg) * 1.2)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 2);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 2);
    logs.push(
      `⛓️ **${fighter.name}** เสก **โซ่ตรวนเวท** ทำดาเมจ **${fmt(dmg)}** + บอสอ่อนแรง -30% & เลือดออก 2 เทิร์น!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "time_freeze") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(26, 36) + fighter.bonusDmg) * 1.5)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    const tfChance = Math.min(
      0.98,
      0.75 + (fighter.specialty === "control" ? 0.2 : 0)
    );
    const froze = Math.random() < tfChance;
    if (froze) battle.bossStun = 1;
    logs.push(
      `⏳ **${fighter.name}** หมุน **หยุดเวลา (Time-Turner)** ทำดาเมจ **${fmt(dmg)}**${froze ? " ❄️ **บอสถูกหยุดเวลาข้ามเทิร์น!**" : ""}${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "phoenix_song") {
    const aliveAllies = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of aliveAllies) {
      a.hp = Math.min(
        a.maxHp,
        a.hp + Math.round(a.maxHp * 0.35 * supportHealMult)
      );
      a.shield = true;
      a.empowered = true;
    }
    const pctLabel = Math.round(35 * supportHealMult);
    logs.push(
      aliveAllies.length > 1
        ? `🐦✨ **${fighter.name}** ขับขาน **บทเพลงฟีนิกซ์**! ฝั่งผู้เล่นฮีล **+${pctLabel}% HP** + กางเกราะ -55% + โจมตีรอบหน้าแรงขึ้น **+35%** ทุกคน!!`
        : `🐦✨ **${fighter.name}** ขับขาน **บทเพลงฟีนิกซ์**! ฮีล **+${pctLabel}% HP** + กางเกราะ -55% + โจมตีรอบหน้าแรงขึ้น **+35%**!!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "dark_bolt") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(26, 36) + fighter.bonusDmg) * 1.45)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `🌑 **${fighter.name}** ยิง **ศรความมืด** ทำดาเมจ **${fmt(dmg)}** *(ประหยัดมานาสุดๆ!)*${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "curse_weak") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(24, 34) + fighter.bonusDmg) * 1.35)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 2);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 2);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 2);
    logs.push(
      `🕸️ **${fighter.name}** สาป **คำสาปกัดกร่อน** ทำดาเมจ **${fmt(dmg)}** + พิษ & อ่อนแรง & บอสเปราะ 2 เทิร์น!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "crucio_mastery") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(38, 52) + fighter.bonusDmg) * 2.9)
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 3);
    const stunned = Math.random() < 0.4;
    if (stunned) battle.bossStun = 1;
    logs.push(
      `💀 **${fighter.name}** ร่าย **กรีดแทงขั้นสุด** ซัดบอส **${fmt(dmg)} ดาเมจ!!** + เลือดออก 3 เทิร์น${stunned ? " 🧊 **บอสชะงักข้ามเทิร์น!**" : ""}${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "avada_mastery") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(46, 62) + fighter.bonusDmg) * 3.8),
      0.25
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `☠️⚡ **${fighter.name}** ปลดปล่อย **คำสาปพิฆาตต้องห้าม (Lv.15)** ทำลายล้างบอส **${fmt(dmg)} ดาเมจ!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "patronum") {
    const healAmt = Math.round(fighter.maxHp * 0.2 * supportHealMult);
    const actual = Math.min(fighter.maxHp - fighter.hp, healAmt);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + healAmt);
    fighter.empowered = true;
    logs.push(
      `🦌 **${fighter.name}** เสก **คาถาผู้พิทักษ์**! ฮีล **+${actual} HP** • ฟื้น **+25 MP** • โจมตีรอบหน้าแรงขึ้น **+35%**!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "party_heal") {
    const aliveAllies = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    const pct = (aliveAllies.length > 1 ? 0.28 : 0.45) * supportHealMult;
    for (const a of aliveAllies) {
      a.hp = Math.min(a.maxHp, a.hp + Math.round(a.maxHp * pct));
    }
    const pctLabel = Math.round(pct * 100);
    logs.push(
      aliveAllies.length > 1
        ? `✨ **${fighter.name}** ร่าย **แสงฟื้นฟูหมู่**! ฮีลฝั่งผู้เล่นทุกคน **+${pctLabel}% HP**!`
        : `✨ **${fighter.name}** ร่าย **แสงฟื้นฟูหมู่**! ฮีลเลือดตัวเอง **+${pctLabel}% HP**!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "party_shield") {
    const aliveAllies = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of aliveAllies) {
      a.shield = true;
    }
    logs.push(
      aliveAllies.length > 1
        ? `🏰 **${fighter.name}** กาง **ม่านพลังฮอกวอตส์**! ฝั่งผู้เล่นทุกคนได้เกราะลดดาเมจ 55%!`
        : `🏰 **${fighter.name}** กาง **ม่านพลังฮอกวอตส์**! ได้เกราะลดดาเมจ 55%!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "shield") {
    fighter.shield = true;
    logs.push(`🛡️ **${fighter.name}** กางเกราะเวท *(ลดดาเมจบอส 55% รอบหน้า + ฟื้น MP +35)*`);
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "mana_surge") {
    logs.push(
      `💠 **${fighter.name}** ร่าย **ธารามานา (Mana Surge)**! ฟื้นมานาเต็มพิกัด **+100 MP** *(ตอนนี้ ${fighter.mp}/${fighter.maxMp} MP)*`
    );
    return { ok: true, freeAction: false, logs };
  }

  // ===== 👑 5 มหาคาถาใหม่ (ใช้มานาหนัก • พัก 2-3 ตา • ดาเมจ/ปิดผนึกบอส!) =====
  if (moveType === "celestial_bolt") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(46, 62) + fighter.bonusDmg) * 4.2),
      0.25
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `⚡🌌 **${fighter.name}** อัญเชิญ **อัสนีบาตทลายสวรรค์** ฟาดบอสทะลุเกราะ **${fmt(dmg)} ดาเมจ!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "dragon_heavens") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(58, 76) + fighter.bonusDmg) * 6.5),
      0.3
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossDragonSeal = 1;
    logs.push(
      `🐉🔥 **${fighter.name}** ปลดปล่อยมหาคาถาสูงสุด **มังกรทลายสวรรค์!!** พุ่งทะลุเกราะบอส **${fmt(dmg)} ดาเมจมหึมา!!** + **สยบบอสห้ามโจมตีในตาบอส 100%!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "abyss_rend") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(48, 64) + fighter.bonusDmg) * 4.8),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = Math.max(battle.bossAntiHeal || 0, 0.8);
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 2);
    const drain = Math.max(25, Math.round(dmg * 0.35));
    const healed = Math.min(fighter.maxHp - fighter.hp, drain);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + drain);
    logs.push(
      `🩸☠️ **${fighter.name}** ปลดปล่อย **คำสาปสูบวิญญาณอเวจี** ทะลุเกราะ **${fmt(dmg)} ดาเมจ!!** + ตัดดูดเลือดบอส **-80% (2 ตา)** + ดูดเลือด **+${healed} HP**!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "phoenix_nova") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(40, 54) + fighter.bonusDmg) * 3.4),
      0.1
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    const aliveAllies = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of aliveAllies) {
      a.hp = Math.min(
        a.maxHp,
        a.hp + Math.round(a.maxHp * 0.3 * supportHealMult)
      );
      a.shield = true;
    }
    const pctLabel = Math.round(30 * supportHealMult);
    logs.push(
      `🌞🔥 **${fighter.name}** ปลดปล่อย **สุริยันพิพากษาฟีนิกซ์** เผาบอส **${fmt(dmg)} ดาเมจ** (เผา 3 ตา) + ฮีลฝั่งผู้เล่น **+${pctLabel}% HP** + กางเกราะหมู่!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "silencio_maxima") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(34, 46) + fighter.bonusDmg) * 2.2),
      0.05
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossSilenced = Math.max(battle.bossSilenced || 0, 1);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 1);
    logs.push(
      `🔇✨ **${fighter.name}** ร่าย **ปิดผนึกอาคมสูงสุด (Silencio Maxima)** ซัด **${fmt(dmg)} ดาเมจ** + **ปิดผนึกสกิลบอส 100% ในตาหน้า** *(บอสห้ามใช้สกิลใดๆ เลย + อ่อนแรง -30%!)*${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "chrono_lock") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(36, 48) + fighter.bonusDmg) * 2.6),
      0.05
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    if ((battle.bossChronoImmune || 0) > 0) {
      logs.push(
        `⛓️ **${fighter.name}** ร่าย **ตรึงกาลอเวจี** ซัด **${fmt(dmg)} ดาเมจ** *(⚠️ บอสยังมีภูมิกันตรึงกาลซ้ำ 1 ตา จึงไม่หยุดเทิร์น)*${note}`
      );
    } else {
      battle.bossChronoStop = 1;
      battle.bossChronoImmune = 2; // กันสแปมซ้ำติดกัน 1 เทิร์นหลังบอสหลุด!
      logs.push(
        `⛓️🌌 **${fighter.name}** ร่าย **ตรึงกาลอเวจี (Chrono Seal)** ซัด **${fmt(dmg)} ดาเมจ** + **หยุดบอสสมบูรณ์ 100% ข้ามตาบอสทันที!!**${note}`
      );
    }
    return { ok: true, freeAction: false, logs };
  }

  // ===== 🌟 4 คาถาขั้นกว่าประจำสายเฉพาะทาง (1 คนเลือกได้ 1 สาย • ดันเจี้ยนเท่านั้น!) =====
  if (moveType === "spec_supernova") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(62, 82) + fighter.bonusDmg) * 7.2),
      0.35
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 2);
    logs.push(
      `☄️👑 **${fighter.name}** ปลดปล่อยคาถาขั้นกว่า **[สายทำลายล้าง] ซูเปอร์โนวาทลายดารา!!** ทุบเกราะเวทแตกกระจาย **${fmt(dmg)} ดาเมจมหาประลัย!!** + เผา 3 ตา & เปราะ +20%!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_time_shatter") {
    const shattered = [];
    if (battle.bossSkillReflect > 0) {
      battle.bossSkillReflect = 0;
      shattered.push("🪞กระจกสะท้อนสกิล 100%");
    }
    if (battle.bossReflect > 0) {
      battle.bossReflect = 0;
      shattered.push("🪞เกราะสะท้อน");
    }
    if (battle.bossShield > 0) {
      battle.bossShield = 0;
      shattered.push("🛡️เกราะเวท");
    }
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(44, 58) + fighter.bonusDmg) * 3.6),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossSilenced = Math.max(battle.bossSilenced || 0, 1);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 2);
    const shatterNote =
      shattered.length > 0 ? ` + **ทุบทำลาย ${shattered.join(", ")} แตกทันที!!**` : "";
    logs.push(
      `⏳💥 **${fighter.name}** ปลดปล่อยคาถาขั้นกว่า **[สายคุมเกม] พินาศกาลเวลา!!** ซัด **${fmt(dmg)} ดาเมจ**${shatterNote} + ปิดผนึกสกิลบอส 1 ตา + อ่อนแรง 2 ตา!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_merlin_sanctuary") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.hp = Math.min(
        a.maxHp,
        a.hp + Math.round(a.maxHp * 0.5 * supportHealMult)
      );
      a.mp = Math.min(a.maxMp, a.mp + 25);
      a.shield = true;
      a.skillNullified = 0;
      a.turnSkipped = 0;
    }
    const fallenToRevive = allies.filter((a) => a.hp <= 0).slice(0, 2);
    for (const f of fallenToRevive) {
      f.hp = Math.max(1, Math.round(f.maxHp * 0.6));
      f.mp = Math.min(f.maxMp, f.mp + 30);
      f.shield = true;
      f.skillNullified = 0;
      f.mindControlled = false;
      f.deathCause = null;
    }
    const pctLabel = Math.round(50 * supportHealMult);
    const revNote =
      fallenToRevive.length > 0
        ? ` + 🪶 **ชุบชีวิต ${fallenToRevive.map((x) => x.name).join(", ")} กลับมา 60% HP!!**`
        : "";
    logs.push(
      `🏛️✨ **${fighter.name}** ปลดปล่อยคาถาขั้นกว่า **[สายซัพพอร์ต] มหาวิหารเมอร์ลิน!!** ฮีลฝั่งผู้เล่น **+${pctLabel}% HP** + ฟื้น **+25 MP** + กางเกราะหมู่ + ล้างผนึกสกิลทุกคน${revNote}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_soul_eclipse") {
    const missingPct = Math.max(
      0,
      Math.min(1, 1 - battle.bossHp / Math.max(1, battle.bossMaxHp))
    );
    const execMult = 1 + 0.6 * missingPct;
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(54, 70) + fighter.bonusDmg) * 5.2 * execMult),
      0.2
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = 1.0;
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 3);
    const drain = Math.max(30, Math.round(dmg * 0.4));
    const healed = Math.min(fighter.maxHp - fighter.hp, drain);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + drain);
    logs.push(
      `🌘☠️ **${fighter.name}** ปลดปล่อยคาถาขั้นกว่า **[สายศาสตร์มืด] สุริยคราสกลืนวิญญาณ!!** ทะลุเกราะ **${fmt(dmg)} ดาเมจ** *(ประหาร ×${execMult.toFixed(2)})* + ตัดฮีลบอส **100% (3 ตา)** + ดูดเลือด **+${healed} HP**!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // ===== 🌿 16 คาถาสายย่อยเฉพาะทาง (4 สายหลัก × 2 สายย่อย × 2 ท่า) =====
  // --- 🔥 ทำลายล้าง: สายย่อย 1A เพลิงผลาญ ---
  if (moveType === "spec_dest_inferno_wave") {
    const detonateBonus = (battle.bossBurn || 0) > 0 ? 1.4 : 1.0;
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(44, 58) + fighter.bonusDmg) * 3.2 * detonateBonus),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 4);
    logs.push(
      `🔥🌋 **${fighter.name}** ร่าย **[ย่อย: เพลิงผลาญ] คลื่นอัคคีนรก** ซัดบอส **${fmt(dmg)} ดาเมจ**${detonateBonus > 1 ? " 💥*(จุดระเบิดไฟซ้ำ +40%!)*" : ""} + เผา 4 ตา!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dest_solar_flare") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(52, 68) + fighter.bonusDmg) * 5.0),
      0.25
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 3);
    logs.push(
      `☀️🔥 **${fighter.name}** ร่าย **[ย่อย: เพลิงผลาญ] แสงสุริยันเผาเกราะ** ทำลายเกราะเวทบอส **${fmt(dmg)} ดาเมจ!!** + เปราะ +20% (3 ตา) + เผา 3 ตา!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🔥 ทำลายล้าง: สายย่อย 1B อัสนีคริติคอล ---
  if (moveType === "spec_dest_thunder_spear") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(44, 58) + fighter.bonusDmg) * 3.4),
      0.45
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `⚡🗡️ **${fighter.name}** ขว้าง **[ย่อย: อัสนีคริ] หอกสายฟ้าทะลวง** เจาะเกราะ 100% **${fmt(dmg)} ดาเมจ!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dest_starfall") {
    const prevLucky = fighter.luckyCrit;
    fighter.luckyCrit = true; // การันตีคริติคอล 100%!
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(56, 72) + fighter.bonusDmg) * 5.8),
      0.5
    );
    fighter.luckyCrit = prevLucky;
    fighter.empowered = true;
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `🌠⚡ **${fighter.name}** อัญเชิญ **[ย่อย: อัสนีคริ] ดาราพิพากษา!!** การันตีคริ 100% ถล่ม **${fmt(dmg)} ดาเมจ!!** + เสริมพลังตาหน้า +35%!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🧊 คุมเกม: สายย่อย 2A เหมันต์แช่แข็ง ---
  if (moveType === "spec_ctrl_glacial_prison") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(38, 50) + fighter.bonusDmg) * 2.6),
      0.1
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 2);
    const froze = Math.random() < 0.95;
    if (froze) battle.bossStun = 1;
    logs.push(
      `❄️🧊 **${fighter.name}** ร่าย **[ย่อย: เหมันต์] คุกน้ำแข็งนิรันดร์** ซัด **${fmt(dmg)} ดาเมจ** + อ่อนแรง 2 ตา${froze ? " ❄️ **บอสโดนแช่แข็งข้ามเทิร์น!!**" : ""}${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_blizzard_seal") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(44, 58) + fighter.bonusDmg) * 3.8),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossConfuse = Math.max(battle.bossConfuse || 0, 3);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 3);
    logs.push(
      `🌨️❄️ **${fighter.name}** ปลดปล่อย **[ย่อย: เหมันต์] พายุหิมะสะกดบอส** ซัด **${fmt(dmg)} ดาเมจ** + สับสน + อ่อนแรง + เปราะ +20% (3 ตา)!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🧊 คุมเกม: สายย่อย 2B มิติกาลลบล้าง ---
  if (moveType === "spec_ctrl_mirror_break") {
    const broken = [];
    if (battle.bossSkillReflect > 0) {
      battle.bossSkillReflect = 0;
      broken.push("🪞กระจกสะท้อน 100%");
    }
    if (battle.bossReflect > 0) {
      battle.bossReflect = 0;
      broken.push("🪞เกราะสะท้อน");
    }
    if (battle.bossShield > 0) {
      battle.bossShield = 0;
      broken.push("🛡️เกราะเวท");
    }
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(36, 48) + fighter.bonusDmg) * 2.4),
      0.1
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    fighter.mp = Math.min(fighter.maxMp, fighter.mp + 25);
    logs.push(
      `🪞💥 **${fighter.name}** หวด **[ย่อย: มิติกาล] ค้อนสลายกระจกเวท** ซัด **${fmt(dmg)} ดาเมจ**${broken.length > 0 ? ` + **ทุบทำลาย ${broken.join(", ")} แตกทันที!!**` : ""} + ฟื้น +25 MP!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_chrono_rewind") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.turnSkipped = 0;
      a.skillNullified = 0;
      for (const k of Object.keys(a.skillCds || {})) {
        if (k !== "spec_ctrl_chrono_rewind" && a.skillCds[k] > 0) {
          a.skillCds[k] = Math.max(0, a.skillCds[k] - 1);
        }
      }
    }
    battle.bossSilenced = Math.max(battle.bossSilenced || 0, 1);
    logs.push(
      `🕰️✨ **${fighter.name}** ร่าย **[ย่อย: มิติกาล] ย้อนเวลาคืนสติ!!** ล้างขัดเทิร์น & ผนึกสกิลทั้งทีม + **ลดคูลดาวน์สกิลทุกคน -1 ตา** + ปิดผนึกสกิลบอส 1 ตา!!`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🛡️ ซัพพอร์ต: สายย่อย 3A นักบุญคืนชีพ ---
  if (moveType === "spec_sup_divine_mend") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.hp = Math.min(
        a.maxHp,
        a.hp + Math.round(a.maxHp * 0.4 * supportHealMult)
      );
      a.turnSkipped = 0;
      a.skillNullified = 0;
    }
    const pctLabel = Math.round(40 * supportHealMult);
    logs.push(
      `💚✨ **${fighter.name}** ร่าย **[ย่อย: นักบุญ] แสงเทพฟื้นชีวิต** ฮีลฝั่งผู้เล่นทุกคน **+${pctLabel}% HP** + ล้างขัดเทิร์น & ผนึกสกิลเกลี้ยง!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_phoenix_rebirth") {
    const fallenAll = allies.filter((a) => a.hp <= 0);
    for (const f of fallenAll) {
      f.hp = Math.max(1, Math.round(f.maxHp * 0.55));
      f.mp = Math.min(f.maxMp, f.mp + 40);
      f.shield = true;
      f.mindControlled = false;
      f.turnSkipped = 0;
      f.skillNullified = 0;
      f.deathCause = null;
    }
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.shield = true;
    }
    logs.push(
      fallenAll.length > 0
        ? `🪶🔥 **${fighter.name}** ร่าย **[ย่อย: นักบุญ] อัญเชิญฟีนิกซ์คืนชีพหมู่!!** ชุบชีวิตเพื่อนที่ตายทั้งหมด **${fallenAll.length} คน** (${fallenAll.map((x) => x.name).join(", ")}) กลับมาเลือด 55% HP + กางเกราะหมู่!!`
        : `🪶✨ **${fighter.name}** ร่าย **[ย่อย: นักบุญ] อัญเชิญฟีนิกซ์คืนชีพหมู่!** กางเกราะหมู่ให้ฝั่งผู้เล่นทุกคน *(ไม่มีคนตายให้ชุบ)*`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🛡️ ซัพพอร์ต: สายย่อย 3B ปราการคุ้มครองจิต ---
  if (moveType === "spec_sup_mana_fountain") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    const mpAmt = Math.round(80 * skillUpg.powerMult);
    for (const a of goodAlive) {
      a.mp = Math.min(a.maxMp, a.mp + mpAmt);
      a.shield = true;
    }
    const upgTag = skillUpg.level > 0 ? ` *(⬆️ ขั้นกว่า +${skillUpg.level})*` : "";
    logs.push(
      `💧🏰 **${fighter.name}** เปิด **[ย่อย: ปราการ] น้ำพุเวทมนตร์หมู่!!** เติมมานาให้ฝั่งผู้เล่นทุกคน **+${mpAmt} MP** + กางเกราะหมู่ -55%!${upgTag}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_mind_aegis") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.shield = true;
      a.empowered = true;
      a.mindImmune = Math.max(a.mindImmune || 0, 2);
      a.skipImmune = Math.max(a.skipImmune || 0, 2);
    }
    logs.push(
      `🕯️🛡️ **${fighter.name}** กาง **[ย่อย: ปราการ] ม่านคุ้มครองจิตใจ!!** ทั้งทีมได้เกราะหมู่ + บัฟตีแรง +35% + **กันบอสดึงเข้าฝั่งบอส & กันขัดเทิร์น 2 ตา!!**`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🌑 ศาสตร์มืด: สายย่อย 4A แวมไพร์สูบโลหิต ---
  if (moveType === "spec_dark_crimson_pact") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(44, 58) + fighter.bonusDmg) * 3.3),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 4);
    const drain = Math.max(30, Math.round(dmg * 0.55));
    const healed = Math.min(fighter.maxHp - fighter.hp, drain);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + drain);
    logs.push(
      `🩸🌑 **${fighter.name}** ร่าย **[ย่อย: สูบโลหิต] พันธสัญญาโลหิต** เจาะเกราะ **${fmt(dmg)} ดาเมจ** + เลือดออก 4 ตา + ดูดเลือด **+${healed} HP**!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_blood_feast") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(50, 66) + fighter.bonusDmg) * 4.8),
      0.2
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = Math.max(battle.bossAntiHeal || 0, 0.9);
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 3);
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.hp = Math.min(a.maxHp, a.hp + Math.round(a.maxHp * 0.25));
    }
    logs.push(
      `🧛🩸 **${fighter.name}** เปิด **[ย่อย: สูบโลหิต] งานเลี้ยงโลหิตอเวจี!!** ซัด **${fmt(dmg)} ดาเมจ** + ฮีลฝั่งผู้เล่นทุกคน **+25% HP** + ตัดฮีลบอส -90% (3 ตา)!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // --- 🌑 ศาสตร์มืด: สายย่อย 4B คำสาปพิฆาตต้องห้าม ---
  if (moveType === "spec_dark_plague_hex") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(42, 54) + fighter.bonusDmg) * 3.0),
      0.1
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 3);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 3);
    logs.push(
      `☠️🧪 **${fighter.name}** สาป **[ย่อย: คำสาปพิฆาต] คำสาปกาฬโรคต้องห้าม!!** ซัด **${fmt(dmg)} ดาเมจ** + **ยัด 4 ดีบัฟรวด (เผา + เลือดออก + พิษ + เปราะ 3 ตา)!!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_oblivion") {
    const debuffCount = [
      battle.bossBurn > 0,
      battle.bossBleed > 0,
      battle.bossPoison > 0,
      battle.bossVulnerable > 0,
      battle.bossWeaken > 0,
      battle.bossConfuse > 0,
      battle.bossAntiHealTurns > 0,
    ].filter(Boolean).length;
    const debuffMult = 1 + Math.min(0.9, debuffCount * 0.15);
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(56, 72) + fighter.bonusDmg) * 6.0 * debuffMult),
      0.2
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = 1.0;
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 2);
    logs.push(
      `🕳️☠️ **${fighter.name}** ปลดปล่อย **[ย่อย: คำสาปพิฆาต] ห้วงอเวจีดับสูญ!!** เจาะเกราะ **${fmt(dmg)} ดาเมจ** *(โบนัส ${debuffCount} ดีบัฟ ×${debuffMult.toFixed(2)})* + ตัดฮีล 100%!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  // ===== 🌿 เพิ่มอีก 16 คาถาสายย่อยขั้น 3 & ขั้น 4 (รวมสายย่อยละ 4 ท่า • 36 ท่าเฉพาะทาง!) =====
  if (moveType === "spec_dest_magma_eruption") {
    const detonate = (battle.bossBurn || 0) > 0 ? 1.3 : 1.0;
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(54, 70) + fighter.bonusDmg) * 5.8 * detonate),
      0.25
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 5);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 4);
    logs.push(
      `🌋🔥 **${fighter.name}** ปะทุ **[ย่อย: เพลิงผลาญ] ภูเขาไฟระเบิดปฐพี!!** ซัด **${fmt(dmg)} ดาเมจ**${detonate > 1 ? " 💥*(ระเบิดไฟซ้ำ +30%!)*" : ""} + เผา 5 ตา + เปราะ 4 ตา!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dest_phoenix_cataclysm") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(64, 84) + fighter.bonusDmg) * 8.0),
      0.35
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 5);
    const healSelf = Math.round(fighter.maxHp * 0.25);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + healSelf);
    fighter.shield = true;
    logs.push(
      `🔥👑 **${fighter.name}** ปลดปล่อยท่าสูงสุด **[ย่อย: เพลิงผลาญ] เพลิงจักรพรรดิเผาฟ้า!!** ทำลายเกราะเวท **${fmt(dmg)} ดาเมจมหึมา!!** + เผา 5 ตา + ฮีลตัวเอง +25% HP & กางเกราะ!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dest_railgun_bolt") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(54, 70) + fighter.bonusDmg) * 5.4),
      0.6
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    fighter.mp = Math.min(fighter.maxMp, fighter.mp + 40);
    logs.push(
      `⚡💥 **${fighter.name}** ยิง **[ย่อย: อัสนีคริ] อัสนีทลายมิติ!!** เจาะเกราะ 100% **${fmt(dmg)} ดาเมจ!!** + ฟื้น +40 MP!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dest_zeus_wrath") {
    fighter.luckyCrit = true; // การันตีคริ 100% ท่านี้!
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(66, 86) + fighter.bonusDmg) * 8.4),
      0.5
    );
    fighter.luckyCrit = true; // การันตีคริ 100% ในตาหน้าอีกที!
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    logs.push(
      `🌩️👑 **${fighter.name}** อัญเชิญท่าสูงสุด **[ย่อย: อัสนีคริ] ทัณฑ์เทพอัสนีพิพากษา!!** เจาะเกราะ 100% คริการันตี **${fmt(dmg)} ดาเมจ!!** + ตาหน้าคริ 100% อีกครั้ง!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_absolute_zero") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(48, 62) + fighter.bonusDmg) * 4.6),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossStun = 1;
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 4);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 3);
    logs.push(
      `🧊❄️ **${fighter.name}** ปลดปล่อย **[ย่อย: เหมันต์] ศูนย์องศาสัมบูรณ์!!** ซัด **${fmt(dmg)} ดาเมจ** + **แช่แข็งบอส 100%** + เปราะ 4 ตา + อ่อนแรง 3 ตา!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_ice_age") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(54, 70) + fighter.bonusDmg) * 6.2),
      0.2
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    if ((battle.bossChronoImmune || 0) <= 0) {
      battle.bossChronoStop = 1;
      battle.bossChronoImmune = 2;
    } else {
      battle.bossStun = 1;
    }
    battle.bossConfuse = Math.max(battle.bossConfuse || 0, 3);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 4);
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) a.shield = true;
    logs.push(
      `🏔️👑 **${fighter.name}** ปลดปล่อยท่าสูงสุด **[ย่อย: เหมันต์] ยุคน้ำแข็งนิรันดร์!!** ซัด **${fmt(dmg)} ดาเมจ** + **หยุดบอสข้ามเทิร์น 100%** + สับสน 3 ตา + อ่อนแรง 4 ตา + เกราะหมู่!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_void_dispel") {
    const broken = [];
    if (battle.bossSkillReflect > 0) {
      battle.bossSkillReflect = 0;
      broken.push("🪞กระจกสะท้อน 100%");
    }
    if (battle.bossReflect > 0) {
      battle.bossReflect = 0;
      broken.push("🪞เกราะสะท้อน");
    }
    if (battle.bossShield > 0) {
      battle.bossShield = 0;
      broken.push("🛡️เกราะเวท");
    }
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(46, 60) + fighter.bonusDmg) * 4.2),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossSilenced = Math.max(battle.bossSilenced || 0, 2);
    logs.push(
      `🌀💥 **${fighter.name}** ร่าย **[ย่อย: มิติกาล] ลบล้างอาคมบอสสมบูรณ์!!** ซัด **${fmt(dmg)} ดาเมจ**${broken.length > 0 ? ` + **ทำลาย ${broken.join(", ")}!**` : ""} + **ปิดผนึกสกิลบอส 2 ตา!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_ctrl_time_dominion") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.turnSkipped = 0;
      a.skillNullified = 0;
      a.mp = Math.min(a.maxMp, a.mp + 40);
      for (const k of Object.keys(a.skillCds || {})) {
        if (k !== "spec_ctrl_time_dominion" && a.skillCds[k] > 0) {
          a.skillCds[k] = Math.max(0, a.skillCds[k] - 2);
        }
      }
    }
    battle.bossSilenced = Math.max(battle.bossSilenced || 0, 2);
    logs.push(
      `⏳👑 **${fighter.name}** เปิดท่าสูงสุด **[ย่อย: มิติกาล] อาณาจักรกาลเวลา!!** ล้างขัดเทิร์น & ผนึกสกิลทั้งทีม + **ลดคูลดาวน์ทุกคน -2 ตา + เติม +40 MP ทั้งทีม + ปิดผนึกสกิลบอส 2 ตา!!**`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_holy_grace") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.hp = Math.min(
        a.maxHp,
        a.hp + Math.round(a.maxHp * 0.65 * supportHealMult)
      );
      a.mp = Math.min(a.maxMp, a.mp + 35);
      a.shield = true;
      a.turnSkipped = 0;
      a.skillNullified = 0;
    }
    const pctLabel = Math.round(65 * supportHealMult);
    logs.push(
      `✨💚 **${fighter.name}** ร่าย **[ย่อย: นักบุญ] พรแห่งแสงบริสุทธิ์!!** ฮีลฝั่งผู้เล่น **+${pctLabel}% HP** + เติม +35 MP + กางเกราะหมู่ + ล้างขัดเทิร์น/ผนึกสกิล!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_immortal_vow") {
    const fallenAll = allies.filter((a) => a.hp <= 0);
    for (const f of fallenAll) {
      f.hp = f.maxHp;
      f.mp = Math.min(f.maxMp, f.mp + 60);
      f.shield = true;
      f.mindControlled = false;
      f.turnSkipped = 0;
      f.skillNullified = 0;
      f.deathCause = null;
    }
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.hp = a.maxHp;
      a.shield = true;
      a.turnSkipped = 0;
      a.skillNullified = 0;
    }
    logs.push(
      `🕊️👑 **${fighter.name}** ปลดปล่อยท่าสูงสุด **[ย่อย: นักบุญ] คำปฏิญาณอมตะ!!** ${fallenAll.length > 0 ? `ชุบคนตายทั้งหมด **${fallenAll.length} คน** กลับมาเต็ม 100% HP + ` : ""}ฮีลฝั่งผู้เล่นทุกคน **เต็ม 100% HP** + กางเกราะหมู่ + ล้างดีบัฟเกลี้ยง!!`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_war_banner") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.shield = true;
      a.empowered = true;
      a.luckyCrit = true;
    }
    logs.push(
      `🚩🔥 **${fighter.name}** ปัก **[ย่อย: ปราการ] ธงศึกมหาจอมเวท!!** ฝั่งผู้เล่นทุกคนได้เกราะหมู่ + **ตีแรง +35% + การันตีคริ 100% ในตาถัดไป!!**`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_sup_citadel_blessing") {
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      a.mp = Math.min(a.maxMp, a.mp + 100);
      a.shield = true;
      a.empowered = true;
      a.mindImmune = Math.max(a.mindImmune || 0, 3);
      a.skipImmune = Math.max(a.skipImmune || 0, 3);
    }
    logs.push(
      `🏰👑 **${fighter.name}** กางท่าสูงสุด **[ย่อย: ปราการ] ป้อมปราการเทพพิทักษ์!!** เติม **+100 MP** ทั้งทีม + เกราะหมู่ + ตีแรง +35% + **กันครอบงำจิตใจ & กันขัดเทิร์น 3 ตาทุกคน!!**`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_vampiric_nova") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(52, 68) + fighter.bonusDmg) * 5.5),
      0.2
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 5);
    const drain = Math.max(40, Math.round(dmg * 0.65));
    const healed = Math.min(fighter.maxHp - fighter.hp, drain);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + drain);
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      if (a.id !== fighter.id) {
        a.hp = Math.min(a.maxHp, a.hp + Math.round(a.maxHp * 0.2));
      }
    }
    logs.push(
      `🩸🌋 **${fighter.name}** ระเบิด **[ย่อย: สูบโลหิต] โนวาโลหิตกลืนกิน!!** เจาะเกราะ **${fmt(dmg)} ดาเมจ** + เลือดออก 5 ตา + ดูดเลือด **+${healed} HP** & ฮีลเพื่อน +20% HP!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_immortal_drain") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(60, 78) + fighter.bonusDmg) * 7.4),
      0.25
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = 1.0;
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 4);
    fighter.hp = fighter.maxHp;
    const goodAlive = allies.filter((a) => a.hp > 0 && !a.mindControlled);
    for (const a of goodAlive) {
      if (a.id !== fighter.id) {
        a.hp = Math.min(a.maxHp, a.hp + Math.round(a.maxHp * 0.35));
      }
    }
    logs.push(
      `🦇👑 **${fighter.name}** ปลดปล่อยท่าสูงสุด **[ย่อย: สูบโลหิต] ราชันย์แวมไพร์อมตะ!!** เจาะเกราะ **${fmt(dmg)} ดาเมจ!!** + ฟื้นเลือดตัวเองเต็ม 100% + ฮีลเพื่อน +35% + ตัดฮีล 100% (4 ตา)!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_soul_shackle") {
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(50, 66) + fighter.bonusDmg) * 5.2),
      0.15
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 4);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 4);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 4);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 4);
    battle.bossWeaken = Math.max(battle.bossWeaken || 0, 4);
    battle.bossAntiHeal = 1.0;
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 3);
    logs.push(
      `⛓️☠️ **${fighter.name}** สาป **[ย่อย: คำสาปพิฆาต] โซ่ตรวนกลืนวิญญาณ!!** เจาะเกราะ **${fmt(dmg)} ดาเมจ** + **ยัด 5 ดีบัฟรวด (เผา/เลือดออก/พิษ/เปราะ/อ่อนแรง 4 ตา) + ตัดฮีล 100%!**${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "spec_dark_doomsday") {
    const missingPct = Math.max(
      0,
      Math.min(1, 1 - battle.bossHp / Math.max(1, battle.bossMaxHp))
    );
    const debuffCount = [
      battle.bossBurn > 0,
      battle.bossBleed > 0,
      battle.bossPoison > 0,
      battle.bossVulnerable > 0,
      battle.bossWeaken > 0,
      battle.bossConfuse > 0,
      battle.bossAntiHealTurns > 0,
    ].filter(Boolean).length;
    const totalBonus = (1 + 0.5 * missingPct) * (1 + Math.min(0.72, debuffCount * 0.12));
    const { dmg, note } = calcFinalDmg(
      Math.round((randInt(62, 82) + fighter.bonusDmg) * 7.8 * totalBonus),
      0.3
    );
    battle.bossHp = Math.max(0, battle.bossHp - dmg);
    battle.bossAntiHeal = 1.0;
    battle.bossAntiHealTurns = Math.max(battle.bossAntiHealTurns || 0, 4);
    logs.push(
      `🌑👑 **${fighter.name}** ปลดปล่อยท่าสูงสุด **[ย่อย: คำสาปพิฆาต] วันพิพากษาต้องห้าม!!** ทำลายเกราะ **${fmt(dmg)} ดาเมจมหึมา!!** *(ประหาร ×${totalBonus.toFixed(2)})* + ตัดฮีล 100% (4 ตา)!${note}`
    );
    return { ok: true, freeAction: false, logs };
  }

  if (moveType === "heal") {
    const amount = Math.round(fighter.maxHp * 0.35 * supportHealMult);
    const actual = Math.min(fighter.maxHp - fighter.hp, amount);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + amount);
    logs.push(`💚 **${fighter.name}** ร่ายคาถาฟื้นฟู เลือดเพิ่ม **+${actual} HP**`);
    return { ok: true, freeAction: false, logs };
  }

  // Default: ปลดอาวุธ (+20 MP) ตีฟรีติดตัวทุกคนเสมอ
  tickSkillCds();
  fighter.mp = Math.min(fighter.maxMp, fighter.mp + 20);
  const { dmg, note } = calcFinalDmg(randInt(18, 26) + fighter.bonusDmg);
  battle.bossHp = Math.max(0, battle.bossHp - dmg);
  battle.bossWeaken = Math.max(battle.bossWeaken || 0, 1);
  logs.push(
    `⚡ **${fighter.name}** ร่าย **ปลดอาวุธ** ทำดาเมจ **${fmt(dmg)}** *(บอสอ่อนแรง -30% + ฟื้น MP +20)*${note}`
  );
  return { ok: true, freeAction: false, logs };
}

function tryHallowsMindPull(battle, targets, logs) {
  if (!battle.spec?.isHallows || battle.bossHp <= 0) return;

  // โหมดตี้ (2 คนขึ้นไป): บอสสุ่มดึงเพื่อนจากฝั่งผู้เล่นไปอยู่ฝั่งบอส!
  if (targets.length >= 2) {
    const goodAlive = targets.filter((t) => t.hp > 0 && !t.mindControlled);
    const curPulled = targets.filter((t) => t.hp > 0 && t.mindControlled).length;
    const maxPulled = targets.length >= 6 ? 2 : 1;
    if (goodAlive.length < 2 || curPulled >= maxPulled) return;

    const candidates = goodAlive.filter(
      (t) => !t.mindWardUsed && (t.mindImmune || 0) <= 0
    );
    if (candidates.length === 0) return;

    const pullChance =
      battle.turn === 1 ? 1.0 : battle.spec.isBoss ? 0.55 : 0.4;
    if (Math.random() >= pullChance) return;

    let countToPull = 1;
    if (
      battle.spec.isBoss &&
      battle.spec.floor >= 20 &&
      maxPulled >= 2 &&
      curPulled === 0 &&
      goodAlive.length >= 3 &&
      candidates.length >= 2 &&
      Math.random() < 0.45
    ) {
      countToPull = 2;
    }

    const pool = [...candidates];
    const pulled = [];
    for (let i = 0; i < countToPull && pool.length > 0; i++) {
      const idx = randInt(0, pool.length - 1);
      const picked = pool.splice(idx, 1)[0];
      picked.mindControlled = true;
      picked.shield = false;
      pulled.push(picked);
    }

    if (pulled.length > 0) {
      const names = pulled.map((p) => `**${p.name}**`).join(" และ ");
      logs.push(
        `🧠🌑 **คำสาปครอบงำจิตใจ!!** **${battle.spec.enemyName}** ดึง ${names} ไปอยู่ **ฝั่งบอส!!** *(บอสจะคุมตีเพื่อนเอง • ตีบอสจะโดนลูกหลงเพื่อนเต็มๆ 100% • กด **🕯️ ปลดคำสาปจิตใจ** ครบทุกคนเพื่อดึงกลับ!)*`
      );
    }
    return;
  }

  // โหมดลงเดี่ยว (1 คน): บอสสุ่มดึงเงาจิตใจไปอยู่ฝั่งบอส!
  if (targets.length === 1) {
    const t = targets[0];
    if (
      !battle.soloMindShadow &&
      t.hp > 0 &&
      !t.mindWardUsed &&
      (t.mindImmune || 0) <= 0
    ) {
      const pullChance =
        battle.spec?.isBoss && battle.spec?.floor >= 15
          ? battle.turn === 1
            ? 1.0
            : 0.75
          : battle.turn === 1
            ? 0.7
            : 0.4;
      if (Math.random() < pullChance) {
        battle.soloMindShadow = true;
        logs.push(
          `🧠🌑 **คำสาปแบ่งแยกจิต!!** **${battle.spec.enemyName}** ดึง **เงาจิตใจ** ของ **${t.name}** ไปอยู่ฝั่งบอส! *(เงาจะโจมตีคุณทุกเทิร์น — กด **🕯️ ปลดคำสาปจิตใจ** เพื่อดึงจิตกลับ!)*`
        );
      }
    }
  }
}

// เลือกผู้เล่นฝั่งดีที่จะถูกบอสดันเจี้ยนใหม่ "ขัดเทิร์น" (กันล็อกทั้งตี้และกันโดนซ้ำติดกัน 2 เทิร์น!)
function applyTurnSkipToTargets(aliveTargets, requestedCount = 1, preferredTargets = null) {
  const goodAlive = (aliveTargets || []).filter(
    (t) => t.hp > 0 && !t.mindControlled
  );
  if (goodAlive.length === 0) return [];

  const alreadySkipped = goodAlive.filter((t) => (t.turnSkipped || 0) > 0).length;
  // ในตี้ 2+ คน: เหลือคนออกท่าได้อย่างน้อย 1 คนเสมอ เพื่อไม่ให้โดนล็อกทั้งตี้พร้อมกัน!
  const maxTotalSkipped =
    goodAlive.length >= 2 ? Math.max(1, goodAlive.length - 1) : 1;
  const remainingSlots = Math.max(0, maxTotalSkipped - alreadySkipped);
  const count = Math.min(requestedCount, remainingSlots);
  if (count <= 0) return [];

  const isEligible = (t) =>
    t &&
    t.hp > 0 &&
    !t.mindControlled &&
    (t.turnSkipped || 0) <= 0 &&
    (t.skipImmune || 0) <= 0;

  const picked = [];
  if (Array.isArray(preferredTargets) && preferredTargets.length > 0) {
    for (const p of preferredTargets) {
      if (picked.length >= count) break;
      if (isEligible(p) && !picked.includes(p)) {
        p.turnSkipped = 1;
        picked.push(p);
      }
    }
  }

  if (picked.length < count) {
    const pool = goodAlive.filter((t) => isEligible(t) && !picked.includes(t));
    while (picked.length < count && pool.length > 0) {
      const idx = randInt(0, pool.length - 1);
      const chosen = pool.splice(idx, 1)[0];
      chosen.turnSkipped = 1;
      picked.push(chosen);
    }
  }
  return picked;
}

function applyBossTurn(battle, targets) {
  const logs = [];
  if (battle.bossHp <= 0) return logs;

  // ลดภูมิคุ้มกันครอบงำจิตใจ & กันโดนขัดเทิร์นซ้ำลง 1 เทิร์น
  for (const t of targets) {
    if (t.hp > 0 && !t.mindControlled && (t.mindImmune || 0) > 0) {
      t.mindImmune -= 1;
    }
    if (t.hp > 0 && (t.skipImmune || 0) > 0) {
      t.skipImmune -= 1;
    }
  }

  // เกราะเวท & เกราะสะท้อนของบอสอยู่ครบ 1 รอบการโจมตีของผู้เล่น แล้วค่อยสลายตอนเข้าเทิร์นบอสใหม่
  if (battle.bossShield > 0) battle.bossShield -= 1;
  if (battle.bossReflect > 0) battle.bossReflect -= 1;
  if (battle.bossSkillReflect > 0) battle.bossSkillReflect -= 1;
  if (battle.bossFatalCd > 0) battle.bossFatalCd -= 1;

  const dotCap =
    battle.spec?.isHallows
      ? 4500
      : battle.spec?.isDeathEater
        ? 1800
        : battle.spec?.floor >= 30
          ? 1500
          : battle.spec?.isApexBoss
            ? 1200
            : Infinity;

  if (battle.bossBurn > 0) {
    const burnDmg = Math.min(dotCap, Math.max(12, Math.round(battle.bossMaxHp * 0.045)));
    battle.bossHp = Math.max(0, battle.bossHp - burnDmg);
    battle.bossBurn -= 1;
    logs.push(`🔥 บอสโดนไฟไหม้เสียเลือด **-${fmt(burnDmg)} HP**`);
    if (battle.bossHp <= 0 && !checkBossTrueFormRevive(battle, logs)) return logs;
  }

  if (battle.bossBleed > 0) {
    const bleedDmg = Math.min(dotCap, Math.max(10, Math.round(battle.bossMaxHp * 0.035)));
    battle.bossHp = Math.max(0, battle.bossHp - bleedDmg);
    battle.bossBleed -= 1;
    logs.push(`🩸 บอสเลือดไหลเสียเลือด **-${fmt(bleedDmg)} HP**`);
    if (battle.bossHp <= 0 && !checkBossTrueFormRevive(battle, logs)) return logs;
  }

  if (battle.bossPoison > 0) {
    const poisonDmg = Math.min(dotCap, Math.max(14, Math.round(battle.bossMaxHp * 0.05)));
    battle.bossHp = Math.max(0, battle.bossHp - poisonDmg);
    battle.bossPoison -= 1;
    logs.push(`🐍 พิษบาซิลิสก์กัดกร่อนบอส **-${fmt(poisonDmg)} HP**`);
    if (battle.bossHp <= 0 && !checkBossTrueFormRevive(battle, logs)) return logs;
  }

  if (battle.bossVulnerable > 0) {
    battle.bossVulnerable -= 1;
  }
  if (battle.bossChronoImmune > 0) {
    battle.bossChronoImmune -= 1;
  }

  const activeAntiHeal =
    battle.bossAntiHealTurns > 0 ? Math.min(0.9, battle.bossAntiHeal || 0) : 0;
  if (battle.bossAntiHealTurns > 0) {
    battle.bossAntiHealTurns -= 1;
    if (battle.bossAntiHealTurns <= 0) battle.bossAntiHeal = 0;
  }
  const applyBossHealWithAntiHeal = (rawHeal) => {
    if (activeAntiHeal <= 0) {
      const actual = Math.min(battle.bossMaxHp - battle.bossHp, rawHeal);
      battle.bossHp = Math.min(battle.bossMaxHp, battle.bossHp + rawHeal);
      return { actual, antiNote: "" };
    }
    const reduced = Math.max(1, Math.round(rawHeal * (1 - activeAntiHeal)));
    const actual = Math.min(battle.bossMaxHp - battle.bossHp, reduced);
    battle.bossHp = Math.min(battle.bossMaxHp, battle.bossHp + reduced);
    return {
      actual,
      antiNote: ` *(🩸 ถูกตัดดูดเลือด/ฮีล -${Math.round(activeAntiHeal * 100)}%!)*`,
    };
  };

  // 🧠 เพื่อนที่ถูกดึงไปอยู่ฝั่งบอส: มีโอกาสหลุดเอง 15% ถ้าไม่หลุด บอสคุมให้หันมาตีเพื่อนฝั่งผู้เล่นทันที!
  const controlledAllies = targets.filter((t) => t.hp > 0 && t.mindControlled);
  for (const ctrl of controlledAllies) {
    if (Math.random() < MIND_SELF_BREAK_CHANCE) {
      ctrl.mindControlled = false;
      ctrl.mindImmune = 2;
      logs.push(
        `✨🧠 **${ctrl.name}** ต้านทานคำสาปจิตใจได้และ **หลุดพ้นกลับมาฝั่งผู้เล่นเอง!!** *(กันครอบงำ 2 เทิร์น)*`
      );
      continue;
    }
    const goodTargets = targets.filter((t) => t.hp > 0 && !t.mindControlled);
    if (goodTargets.length === 0) break;
    const victim = goodTargets[randInt(0, goodTargets.length - 1)];
    let tDmg = Math.max(
      25,
      Math.round(
        (32 + (ctrl.bonusDmg || 0) * 1.15) * (ctrl.dragonBloodMult || 1.0)
      )
    );
    const tNotes = [];
    if (victim.shield) {
      tDmg = Math.max(1, Math.round(tDmg * 0.45));
      victim.shield = false;
      tNotes.push("เกราะ -55%");
    }
    if (victim.armorReduce > 0) {
      tDmg = Math.max(1, Math.round(tDmg * (1 - victim.armorReduce)));
      tNotes.push(`ชุดเกราะ -${Math.round(victim.armorReduce * 100)}%`);
    }
    tDmg = Math.min(Math.round(victim.maxHp * 0.65), Math.max(20, tDmg));
    victim.hp = Math.max(0, victim.hp - tDmg);
    recordDeathIfKo(victim, `🧠⚔️ โดนเพื่อนฝั่งบอส (${ctrl.name}) ฟาดตาย`);
    const noteStr = tNotes.length > 0 ? ` *(${tNotes.join(", ")})*` : "";
    const koStr = victim.hp <= 0 ? " 💀 *(หมดสติ!)*" : "";
    logs.push(
      `🧠⚔️ **[ฝั่งบอสคุม!] ${ctrl.name}** หันไม้กายสิทธิ์ฟาดเพื่อน **${victim.name}** **-${fmt(tDmg)} HP**${noteStr}${koStr}`
    );
  }

  // 🧠 โหมดเดี่ยวเครื่องรางยมทูต: เงาจิตใจที่ถูกดึงไปโจมตีผู้เล่นทุกเทิร์น (มีโอกาสหลุดเอง 15%)
  if (battle.soloMindShadow && targets.length === 1 && targets[0].hp > 0) {
    const soloT = targets[0];
    if (Math.random() < MIND_SELF_BREAK_CHANCE) {
      battle.soloMindShadow = false;
      soloT.mindImmune = 2;
      logs.push(
        `✨🧠 **${soloT.name}** ต้านทานคำสาปและ **สลายเงาจิตใจได้ด้วยตัวเอง!!** *(กันครอบงำ 2 เทิร์น)*`
      );
    } else {
      let sDmg = Math.max(30, Math.round(35 + (soloT.bonusDmg || 0) * 0.7));
      if (soloT.shield) {
        sDmg = Math.max(1, Math.round(sDmg * 0.45));
        soloT.shield = false;
      }
      if (soloT.armorReduce > 0) {
        sDmg = Math.max(1, Math.round(sDmg * (1 - soloT.armorReduce)));
      }
      sDmg = Math.min(Math.round(soloT.maxHp * 0.35), Math.max(20, sDmg));
      soloT.hp = Math.max(0, soloT.hp - sDmg);
      recordDeathIfKo(soloT, `🧠🌑 โดนเงาจิตใจฝั่งบอสสังหาร`);
      logs.push(
        `🧠🌑 **เงาจิตใจฝั่งบอส** โจมตีใส่ **${soloT.name}** **-${fmt(sDmg)} HP**!${soloT.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
      );
    }
  }

  if (battle.bossDragonSeal > 0) {
    battle.bossDragonSeal -= 1;
    logs.push(
      `🐉🔥 **${battle.spec.enemyName}** ถูกแรงกดดันของ **มังกรทลายสวรรค์** สยบจนขยับตัวไม่ได้! ไม่สามารถโจมตีในตานี้ได้ 100%!!`
    );
    return logs;
  }

  if (battle.bossChronoStop > 0) {
    battle.bossChronoStop -= 1;
    logs.push(`⛓️🌌 **${battle.spec.enemyName}** ถูก **ตรึงกาลอเวจี** หยุดนิ่งสมบูรณ์ 100% ข้ามตาบอสทันที!`);
    return logs;
  }

  if (battle.bossStun > 0) {
    battle.bossStun -= 1;
    logs.push(`🧊 **${battle.spec.enemyName}** ถูกแช่แข็งขยับตัวไม่ได้ ข้ามเทิร์นนี้ฟรี!`);
    return logs;
  }

  if (battle.bossConfuse > 0) {
    battle.bossConfuse -= 1;
    if (Math.random() < 0.5) {
      const selfDmg = Math.max(15, Math.round(battle.spec.maxDmg * 0.9));
      battle.bossHp = Math.max(0, battle.bossHp - selfDmg);
      logs.push(
        `🌀 **${battle.spec.enemyName}** สับสนฟาดพลาดโดนตัวเอง **-${selfDmg} HP**!`
      );
      checkBossTrueFormRevive(battle, logs);
      return logs;
    }
  }

  const alive = targets.filter((t) => t.hp > 0 && !t.mindControlled);
  if (alive.length === 0) return logs;

  const isNightmare = Boolean(battle.spec.isNightmare);
  const isAbyssBoss = Boolean(battle.spec.isAbyssBoss);
  const isApexBoss = Boolean(battle.spec.isApexBoss);
  // ⚯ เฉพาะดันเจี้ยนเครื่องรางยมทูตเท่านั้นที่มีชุดท่าเสริมความโหด + ขัดเทิร์นผู้เล่น! (ป้อมผู้เสพฯ 50 ชั้น & ฮอกวอตส์เหมือนเดิม!)
  const isNewDungeon = Boolean(battle.spec?.isHallows);

  // โหมดนรก (ชั้น 20+): บอส/มอนสเตอร์เลือดต่ำกว่า 50% เข้าโหมดคลั่งถาวร (+20% ATK)!
  if (
    isNightmare &&
    !battle.bossEnraged &&
    battle.bossHp <= Math.floor(battle.bossMaxHp * 0.5)
  ) {
    battle.bossEnraged = true;
    logs.push(
      `😡 **${battle.spec.enemyName}** เข้าสู่ **โหมดคลั่งนรก!!** *(พลังโจมตีเพิ่มขึ้นถาวร +20%)*`
    );
  }

  const isSoloHallowsHighBoss = Boolean(
    battle.spec?.isHallows &&
      battle.spec?.isBoss &&
      battle.spec?.floor >= 15 &&
      targets.length === 1
  );

  const enrageMult =
    (battle.bossEnraged ? 1.2 : 1.0) *
    (battle.bossTrueForm ? (isApexBoss ? 1.35 : 1.25) : 1.0) *
    (isSoloHallowsHighBoss ? 1.65 : 1.0);
  const weakenActive = battle.bossWeaken > 0;
  if (weakenActive) {
    battle.bossWeaken -= 1;
  }

  let activeBossSkillCause = `👹 โดน ${battle.spec.enemyName} โจมตี`;
  const applyHitToTarget = (
    target,
    rawDmg,
    { pierceShield = false, cause = "" } = {}
  ) => {
    let dmg = Math.round(rawDmg * enrageMult);
    const notes = [];
    if (weakenActive) {
      dmg = Math.max(1, Math.round(dmg * 0.7));
      notes.push("อ่อนแรง -30%");
    }
    if (target.shield) {
      if (pierceShield === "full") {
        notes.push("ทะลวงเกราะ 100%!");
      } else if (pierceShield) {
        dmg = Math.max(1, Math.round(dmg * 0.75));
        notes.push("เจาะเกราะ ลดแค่ 25%");
      } else {
        dmg = Math.max(1, Math.round(dmg * 0.45));
        notes.push("เกราะ -55%");
      }
      target.shield = false;
    }
    if (target.armorReduce > 0) {
      const effReduce = isSoloHallowsHighBoss
        ? target.armorReduce * 0.5
        : target.armorReduce;
      dmg = Math.max(1, Math.round(dmg * (1 - effReduce)));
      notes.push(`ชุดเกราะ -${Math.round(effReduce * 100)}%`);
    }
    if (isSoloHallowsHighBoss) {
      target.mp = Math.max(0, target.mp - 25);
      notes.push("🚨 แรงกดดันสู้เดี่ยว ×1.65 & -25 MP");
    }
    target.hp = Math.max(0, target.hp - dmg);
    recordDeathIfKo(target, cause || activeBossSkillCause);
    return {
      dmg,
      modNote: notes.length > 0 ? ` *(${notes.join(", ")})*` : "",
      ko: target.hp <= 0 ? " 💀 *(หมดสติ!)*" : "",
    };
  };

  const baseRoll = randInt(battle.spec.minDmg, battle.spec.maxDmg);

  // 🔇 หากบอสโดนปิดผนึกอาคมสูงสุด (Silencio Maxima) -> บอสห้ามใช้สกิลพิเศษใดๆ เลยในตานี้! ตีธรรมดาได้แค่ 1 เป้า!
  if (battle.bossSilenced > 0) {
    battle.bossSilenced -= 1;
    const t = alive[randInt(0, alive.length - 1)];
    const res = applyHitToTarget(t, Math.round(baseRoll * 0.75));
    logs.push(
      `🔇 **${battle.spec.enemyName}** ถูก **ปิดผนึกอาคม!** ใช้สกิลใดๆ ไม่ได้เลย ได้แต่ฟาดธรรมดาใส่ **${t.name}** **-${res.dmg} HP**${res.modNote}${res.ko}`
    );
    return logs;
  }

  const NEW_DUNGEON_VARIED_SKILLS = [
    "new_turn_disrupt",
    "new_chain_barrage",
    "new_mvp_suppress",
    "new_reaper_execute",
    "new_void_collapse",
    "new_twin_curse",
  ];

  // ⚔️ ชุดท่าโจมตีหลากหลาย + ขัดเทิร์นผู้เล่น (เฉพาะดันเจี้ยนใหม่: เครื่องรางยมทูต & ป้อมผู้เสพความตาย!)
  const runNewDungeonVariedSkill = (picked) => {
    const isHL = Boolean(battle.spec?.isHallows);

    // 1) ⚡💫 คลื่นสยบจังหวะ / ระฆังหยุดสติ (ตีหมู่ AoE + สูบ MP + ขัดเทิร์นผู้เล่น 1–3 คน!)
    if (picked === "new_turn_disrupt") {
      activeBossSkillCause = isHL
        ? "⚡💫 โดนระฆังหยุดสติยมทูต"
        : "⚡💫 โดนคำสาปตรึงร่างหมู่";
      const hits = [];
      const mult = alive.length > 1 ? 0.85 : 1.15;
      for (const t of alive) {
        const res = applyHitToTarget(t, Math.round(baseRoll * mult));
        t.mp = Math.max(0, t.mp - 20);
        hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
      }
      const wantSkip = alive.length >= 7 ? 3 : alive.length >= 4 ? 2 : 1;
      const skipped = applyTurnSkipToTargets(alive, wantSkip);
      const skipNote =
        skipped.length > 0
          ? ` + 💫 **ขัดเทิร์นข้ามคิว:** ${skipped.map((x) => `**${x.name}**`).join(", ")}!`
          : "";
      const skillTitle = isHL
        ? "ระฆังหยุดสติยมทูต (ตีหมู่ + ขัดเทิร์น!!)"
        : "คำสาปตรึงร่างหมู่ Petrificus Maxima (ตีหมู่ + ขัดเทิร์น!!)";
      logs.push(
        `⚡💫 **${battle.spec.enemyName}** ปลดปล่อย **${skillTitle}** สูบ -20 MP${skipNote} → ${hits.join(" | ")}`
      );
      return true;
    }

    // 2) 🌩️ พายุอสุนีสุ่มฟาด (ยิงสายฟ้าสุ่ม 4–5 นัดซ้อน โดนซ้ำคนเดิมได้ + ขัดเทิร์น 1 คน!)
    if (picked === "new_chain_barrage") {
      activeBossSkillCause = "🌩️⚡ โดนพายุอสุนีสุ่มฟาด";
      const boltCount = battle.spec.isBoss ? 5 : 4;
      const hitMap = new Map();
      const victimSet = new Set();
      for (let i = 0; i < boltCount; i++) {
        const livingNow = alive.filter((t) => t.hp > 0);
        if (livingNow.length === 0) break;
        const t = livingNow[randInt(0, livingNow.length - 1)];
        const res = applyHitToTarget(t, Math.round(baseRoll * 0.62), {
          pierceShield: true,
        });
        victimSet.add(t);
        const prev = hitMap.get(t.id) || { name: t.name, dmg: 0, hits: 0, ko: "" };
        prev.dmg += res.dmg;
        prev.hits += 1;
        if (t.hp <= 0) prev.ko = " 💀";
        hitMap.set(t.id, prev);
      }
      const skipped = applyTurnSkipToTargets(alive, 1, [...victimSet]);
      const skipNote =
        skipped.length > 0
          ? ` + 💫 **ช็อตขัดเทิร์น:** **${skipped[0].name}**!`
          : "";
      const summary = [...hitMap.values()]
        .map((v) => `**${v.name}** -${v.dmg}${v.hits > 1 ? ` (×${v.hits})` : ""}${v.ko}`)
        .join(" | ");
      logs.push(
        `🌩️⚡ **${battle.spec.enemyName}** กระหน่ำ **พายุอสุนีสุ่มฟาด ${boltCount} สาย!!**${skipNote} → ${summary}`
      );
      return true;
    }

    // 3) 🎯⏳ พันธนาการข่มจอมเวท (ล็อกเป้าผู้เล่นที่ดาเมจ/เลเวลแรงสุด + ดันคูลดาวน์ +1 + ขัดเทิร์น!)
    if (picked === "new_mvp_suppress") {
      activeBossSkillCause = "🎯⏳ โดนพันธนาการข่มจอมเวท";
      const sortedByPower = [...alive].sort(
        (a, b) =>
          (b.bonusDmg || 0) * (b.dragonBloodMult || 1) +
          (b.level || 1) * 5 -
          ((a.bonusDmg || 0) * (a.dragonBloodMult || 1) + (a.level || 1) * 5)
      );
      const targetCount = alive.length >= 5 ? 2 : 1;
      const mvps = sortedByPower.slice(0, targetCount);
      const hits = [];
      for (const mvp of mvps) {
        const res = applyHitToTarget(mvp, Math.round(baseRoll * 1.25), {
          pierceShield: true,
        });
        for (const sKey of mvp.loadout || []) {
          mvp.skillCds[sKey] = Math.max(mvp.skillCds[sKey] || 0, 1);
        }
        hits.push(`**${mvp.name}** -${res.dmg}${res.ko}`);
      }
      const skipped = applyTurnSkipToTargets(alive, targetCount, mvps);
      const skipNote =
        skipped.length > 0
          ? ` + 💫 **ขัดเทิร์นตัวแบก:** ${skipped.map((x) => `**${x.name}**`).join(", ")}!`
          : "";
      logs.push(
        `🎯⏳ **${battle.spec.enemyName}** ล็อกเป้าตัวตึง! ร่าย **พันธนาการข่มจอมเวท** ดันคูลดาวน์สกิล +1${skipNote} → ${hits.join(" | ")}`
      );
      return true;
    }

    // 4) 🩸🎯 คมเคียวปลิดชีพคนเลือดน้อย (เจาะเกราะ 100% ใส่คนที่เลือดน้อยสุด — ถ้าฆ่าได้บอสฮีลตัวเอง!)
    if (picked === "new_reaper_execute") {
      activeBossSkillCause = "🩸🎯 โดนคมเคียวปลิดชีพ (เจาะเกราะ 100%)";
      const sortedByLowHp = [...alive].sort((a, b) => a.hp - b.hp);
      const count = alive.length >= 5 ? 2 : 1;
      const preyList = sortedByLowHp.slice(0, count);
      const hits = [];
      let killedAny = false;
      for (const prey of preyList) {
        const res = applyHitToTarget(prey, Math.round(baseRoll * 1.35), {
          pierceShield: "full",
        });
        if (prey.hp <= 0) killedAny = true;
        hits.push(`**${prey.name}** -${res.dmg}${res.ko}`);
      }
      let healNote = "";
      if (killedAny) {
        const rawHeal = Math.min(8000, Math.max(150, Math.round(battle.bossMaxHp * 0.08)));
        const { actual, antiNote } = applyBossHealWithAntiHeal(rawHeal);
        healNote = ` • 💀 **เก็บวิญญาณสำเร็จ! บอสฮีล +${fmt(actual)} HP**${antiNote}`;
      }
      logs.push(
        `🩸🎯 **${battle.spec.enemyName}** หวด **คมเคียวปลิดชีพ** ล็อกเป้าคนเลือดน้อยสุด (เจาะเกราะ 100%!) → ${hits.join(" | ")}${healNote}`
      );
      return true;
    }

    // 5) 🌑 หลุมดำสูบพลัง & ล้างเกราะ (AoE ล้างเกราะ + ลบบัฟเสริมพลัง + สูบ -35 MP + บอสกางเกราะเวท!)
    if (picked === "new_void_collapse") {
      activeBossSkillCause = "🌑🌀 โดนหลุมดำสูบอาคม";
      battle.bossShield = 1;
      const hits = [];
      const mult = alive.length > 1 ? 0.85 : 1.15;
      for (const t of alive) {
        t.shield = false;
        t.empowered = false;
        t.mp = Math.max(0, t.mp - 35);
        const res = applyHitToTarget(t, Math.round(baseRoll * mult));
        hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
      }
      logs.push(
        `🌑🌀 **${battle.spec.enemyName}** เปิด **หลุมดำสูบอาคม!!** ล้างเกราะ & บัฟทั้งหมด + สูบ **-35 MP** ทุกคน + กาง **🛡️ เกราะเวทบอส (-50%)** → ${hits.join(" | ")}`
      );
      return true;
    }

    // 6) 🔥❄️ เพลิงน้ำแข็งคู่พิฆาต (แบ่งครึ่งตี้: ครึ่งแรกโดนไฟเจาะเกราะ / ครึ่งหลังโดนน้ำแข็งสูบ MP + ขัดเทิร์น!)
    if (picked === "new_twin_curse") {
      activeBossSkillCause = "🔥❄️ โดนเพลิงน้ำแข็งคู่พิฆาต";
      if (alive.length === 1) {
        const t = alive[0];
        const r1 = applyHitToTarget(t, Math.round(baseRoll * 0.7), { pierceShield: true });
        const r2 = t.hp > 0 ? applyHitToTarget(t, Math.round(baseRoll * 0.6)) : { dmg: 0, ko: "" };
        t.mp = Math.max(0, t.mp - 25);
        const skipped = applyTurnSkipToTargets(alive, 1, [t]);
        const skipNote = skipped.length > 0 ? " + 💫 **โดนแช่แข็งขัดเทิร์น!**" : "";
        logs.push(
          `🔥❄️ **${battle.spec.enemyName}** กระหน่ำ **เพลิงน้ำแข็งคู่พิฆาต** ใส่ **${t.name}** -${r1.dmg} (🔥) & -${r2.dmg} (❄️) + สูบ -25 MP${skipNote}${t.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
        );
        return true;
      }
      const mid = Math.ceil(alive.length / 2);
      const fireGroup = alive.slice(0, mid);
      const iceGroup = alive.slice(mid);
      const fireHits = [];
      const iceHits = [];
      for (const t of fireGroup) {
        const res = applyHitToTarget(t, Math.round(baseRoll * 1.05), { pierceShield: true });
        fireHits.push(`**${t.name}** -${res.dmg}${res.ko}`);
      }
      for (const t of iceGroup) {
        const res = applyHitToTarget(t, Math.round(baseRoll * 0.75));
        t.mp = Math.max(0, t.mp - 25);
        iceHits.push(`**${t.name}** -${res.dmg}${res.ko}`);
      }
      const skipped = applyTurnSkipToTargets(alive, 1, iceGroup);
      const skipNote =
        skipped.length > 0 ? ` + 💫 **แช่แข็งขัดเทิร์น:** **${skipped[0].name}**!` : "";
      logs.push(
        `🔥❄️ **${battle.spec.enemyName}** ปลดปล่อย **เพลิงน้ำแข็งคู่พิฆาต!!**${skipNote}\n` +
          `• 🔥 เผาเจาะเกราะ: ${fireHits.join(" | ")}\n` +
          `• ❄️ เยือกแข็ง (-25 MP): ${iceHits.join(" | ")}`
      );
      return true;
    }

    return false;
  };

  const runBossMainAction = () => {
  // =========================================================
  // 🌌 บอสอเวจี (บอสชั้น 25, 29, 30): สกิลระดับเรดบอสโคตรโหดครบชุด!
  // =========================================================
  if (isAbyssBoss) {
    const abyssSkillPool = [
      "abyss_lifesteal",
      "abyss_magic_shield",
      "abyss_reflect_shield",
      ...(battle.spec?.isHallows ? [] : ["abyss_mind_control"]),
      "abyss_true_pierce",
      "abyss_legendary_spell",
      "abyss_aoe_cataclysm",
    ];
    if (isNewDungeon) {
      // เฉพาะบอสดันเจี้ยนใหม่: เพิ่มชุดท่าหลากหลาย + ท่าขัดเทิร์นผู้เล่น!
      abyssSkillPool.push(...NEW_DUNGEON_VARIED_SKILLS, "new_turn_disrupt");
    }
    if (
      battle.spec?.isHallows &&
      battle.spec?.isBoss &&
      (battle.bossFatalCd || 0) <= 0
    ) {
      // ☠️ เฉพาะบอสทุก 5 ชั้นของดันเจี้ยนเครื่องรางยมทูต (5,10,15,20,25,30): สกิลโจมตีจุดตาย ฆ่าผู้เล่น 1 คนทันที!
      abyssSkillPool.push("hallows_fatal_strike", "hallows_fatal_strike");
      if (isSoloHallowsHighBoss) {
        abyssSkillPool.push("hallows_fatal_strike", "hallows_fatal_strike");
      }
    }
    if (isApexBoss) {
      // บอสชั้น 29–30: เพิ่มสกิลสุดโหด "ลบล้างสกิลผู้เล่นทั้งหมด" และ "กระจกสะท้อนสกิล 100%" (น้ำหนักสูง!)
      abyssSkillPool.push(
        "apex_nullify_all",
        "apex_nullify_all",
        "apex_skill_reflect",
        "apex_skill_reflect"
      );
    }
    if (
      battle.bossHp < Math.floor(battle.bossMaxHp * 0.85) &&
      (battle.bossHealCount || 0) < (isApexBoss ? 4 : 3)
    ) {
      abyssSkillPool.push("abyss_heal");
    }

    // บอสชั้น 29+ ออกสกิลพิเศษทุกเทิร์น 100%! (ชั้น 25 ออก 85% / เทิร์นคู่ 100%)
    if (isApexBoss || battle.turn % 2 === 0 || Math.random() < 0.85) {
      const picked = abyssSkillPool[randInt(0, abyssSkillPool.length - 1)];

      // ☠️💀 โจมตีจุดตาย (เฉพาะบอสทุก 5 ชั้นของดันเจี้ยนเครื่องรางยมทูต): ทะลุเกราะปลิดชีพผู้เล่น 1 คนตายทันที!
      if (picked === "hallows_fatal_strike") {
        const victim = alive[randInt(0, alive.length - 1)];
        victim.hp = 0;
        victim.shield = false;
        victim.empowered = false;
        victim.turnSkipped = 0;
        recordDeathIfKo(
          victim,
          `☠️💀 โดนสกิล "โจมตีจุดตาย" ของ ${battle.spec.enemyName} ฆ่าทันที`
        );
        battle.bossFatalCd = 2; // เว้นอย่างน้อย 1 เทิร์นก่อนใช้ซ้ำได้
        logs.push(
          `☠️💀 **${battle.spec.enemyName}** ปลดปล่อยท่าปลิดชีพ **โจมตีจุดตาย (Death's Fatal Strike)!!** ทะลุเกราะสังหาร **${victim.name}** **ตายทันทีในพริบตา!! 💀** *(0/${victim.maxHp} HP — ชุบได้ด้วยขนนกฟีนิกซ์ / คืนชีพหมู่ / มหาวิหารเมอร์ลิน!)*`
        );
        return logs;
      }

      if (isNewDungeon && runNewDungeonVariedSkill(picked)) {
        return logs;
      }

      // 0A) 🌀 ม่านลบล้างอาคมสูงสุด (บอสชั้น 29+): ลบล้างบัฟ + ผนึกสกิลผู้เล่นทั้งหมด + รีเซ็ตคูลดาวน์ + ล้างดีบัฟบนบอส + ตีหมู่ AoE!
      if (picked === "apex_nullify_all") {
        activeBossSkillCause = "🌀🚫 โดนม่านลบล้างอาคมสูงสุด";
        // ล้างดีบัฟทุกอย่างที่ผู้เล่นใส่ไว้บนตัวบอส!
        battle.bossBurn = 0;
        battle.bossBleed = 0;
        battle.bossPoison = 0;
        battle.bossVulnerable = 0;
        battle.bossWeaken = 0;
        battle.bossConfuse = 0;
        battle.bossAntiHeal = 0;
        battle.bossAntiHealTurns = 0;

        const hits = [];
        const mult = alive.length > 1 ? 0.95 : 1.3;
        for (const t of alive) {
          t.shield = false;
          t.empowered = false;
          t.luckyCrit = false;
          t.skillNullified = Math.max(t.skillNullified || 0, 1);
          t.mp = Math.max(0, t.mp - 35);
          for (const sKey of t.loadout || []) {
            t.skillCds[sKey] = Math.max(t.skillCds[sKey] || 0, 2);
          }
          const res = applyHitToTarget(t, Math.round(baseRoll * mult), {
            pierceShield: "full",
          });
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🌀🚫 **${battle.spec.enemyName}** ปลดปล่อย **ม่านลบล้างอาคมสูงสุด!!** **ลบล้างบัฟ & ผนึกสกิลผู้เล่นทั้งหมด (1 ตา + ดันคูลดาวน์สกิล +2 + สูบ -35 MP)** และล้างดีบัฟบนตัวบอสเกลี้ยง! พร้อมคลื่นพลังตีหมู่ → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 0B) 🪞 กระจกสะท้อนสกิลต้องห้าม (บอสชั้น 29+): กางกระจกสะท้อนสกิล 100% กลับใส่ผู้เล่น + ตีหมู่ AoE!
      if (picked === "apex_skill_reflect") {
        activeBossSkillCause = "🪞☠️ โดนคลื่นกระจกสะท้อนสกิลต้องห้าม";
        battle.bossSkillReflect = 1;
        const hits = [];
        const mult = alive.length > 1 ? 0.85 : 1.15;
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * mult));
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🪞☠️ **${battle.spec.enemyName}** กาง **กระจกสะท้อนสกิลต้องห้าม!!** *(รอบหน้าใครร่ายสกิลโจมตี/คุมเกมใส่บอสจะถูก **สะท้อนกลับใส่ตัวเองเต็มๆ 100%** บอสไม่โดนดาเมจ!)* พร้อมคลื่นกระแทกตีหมู่ → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 1) 🩸 ดูดเลือดอเวจี (ตีหมู่ AoE แรงมาก + ดูดเลือดฟื้น 65% ของดาเมจรวม!)
      if (picked === "abyss_lifesteal") {
        activeBossSkillCause = "🩸 โดนสูบโลหิตอเวจี (ตีหมู่)";
        let totalDealt = 0;
        const hits = [];
        const mult = alive.length > 1 ? 0.95 : 1.35;
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * mult));
          totalDealt += res.dmg;
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        const rawHealAmt = Math.max(90, Math.round(totalDealt * 0.65));
        const { actual: healAmt, antiNote } = applyBossHealWithAntiHeal(rawHealAmt);
        logs.push(
          `🩸 **${battle.spec.enemyName}** ร่าย **สูบโลหิตอเวจี (ตีหมู่ AoE แรง + ดูดเลือด)** ฟื้นเลือด **+${fmt(healAmt)} HP**${antiNote}! → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 2) 🛡️ กางเกราะเวทมนตร์ (ลดดาเมจที่บอสได้รับ -50% ตลอดรอบหน้า + คลื่นกระแทกตีหมู่ AoE!)
      if (picked === "abyss_magic_shield") {
        activeBossSkillCause = "🛡️ โดนคลื่นเกราะเวทมนตร์ทมิฬ";
        battle.bossShield = 1;
        const hits = [];
        const mult = alive.length > 1 ? 0.85 : 1.15;
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * mult));
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🛡️ **${battle.spec.enemyName}** กาง **เกราะเวทมนตร์ทมิฬ** *(ลดดาเมจที่บอสได้รับ -50% รอบหน้า!)* พร้อมคลื่นเวท **ตีหมู่ AoE** → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 3) 🪞 กางเกราะสะท้อนการโจมตี (สะท้อน 30% ดาเมจกลับใส่คนตีตลอดรอบหน้า + คลื่นพลังตีหมู่แรง!)
      if (picked === "abyss_reflect_shield") {
        activeBossSkillCause = "🪞 โดนคลื่นเกราะกระจกสะท้อนเวท";
        battle.bossReflect = 1;
        const hits = [];
        const mult = alive.length > 1 ? 0.75 : 1.05;
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * mult));
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🪞 **${battle.spec.enemyName}** กาง **เกราะกระจกสะท้อนเวท!** *(ใครตีบอสรอบหน้าโดนสะท้อนดาเมจกลับ **30%**!)* พร้อมคลื่นกระแทก **ตีหมู่ AoE** → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 4) 🧠 สกิลบังคับจิตใจ (Imperio): คุมผู้เล่นให้หันมาตีเพื่อนร่วมตี้เอง! (หรือตีตัวเองถ้าลงเดี่ยว)
      if (picked === "abyss_mind_control") {
        if (alive.length >= 2) {
          const ctrlIdx = randInt(0, alive.length - 1);
          const controlled = alive[ctrlIdx];
          const others = alive.filter((_, i) => i !== ctrlIdx);
          const victim = others[randInt(0, others.length - 1)];
          const rawFf = Math.round(
            (randInt(32, 46) + (controlled.bonusDmg || 0) * 0.9) *
              (battle.bossTrueForm ? 1.25 : 1.0)
          );
          let ffDmg = rawFf;
          let shieldNote = "";
          if (victim.shield) {
            ffDmg = Math.max(1, Math.round(ffDmg * 0.5));
            victim.shield = false;
            shieldNote = " *(ติดเกราะ -50%)*";
          }
          victim.hp = Math.max(0, victim.hp - ffDmg);
          recordDeathIfKo(
            victim,
            `🧠⚡ โดนคำสาปบังคับจิตใจ Imperio ให้ ${controlled.name} ฟาดตาย`
          );
          const ko = victim.hp <= 0 ? " 💀 *(หมดสติ!)*" : "";
          logs.push(
            `🧠⚡ **${battle.spec.enemyName}** ร่าย **คำสาปบังคับจิตใจ (Imperio)!!** ควบคุม **${controlled.name}** ให้หันไม้กายสิทธิ์ซัดเพื่อนร่วมตี้ **${victim.name}** ไป **-${ffDmg} HP**${shieldNote}${ko}!!`
          );
        } else {
          const t = alive[0];
          const selfDmg = Math.max(
            28,
            Math.round(
              (randInt(30, 42) + (t.bonusDmg || 0) * 0.85) *
                (battle.bossTrueForm ? 1.25 : 1.0)
            )
          );
          t.hp = Math.max(0, t.hp - selfDmg);
          recordDeathIfKo(t, "🧠⚡ โดนคำสาปบังคับจิตใจ Imperio บังคับยิงตัวเองตาย");
          t.mp = Math.max(0, t.mp - 15);
          const ko = t.hp <= 0 ? " 💀 *(หมดสติ!)*" : "";
          logs.push(
            `🧠⚡ **${battle.spec.enemyName}** ร่าย **คำสาปบังคับจิตใจ (Imperio)!!** บังคับ **${t.name}** ให้หันไม้กายสิทธิ์ยิงใส่ตัวเอง **-${selfDmg} HP** + เสีย **-15 MP**${ko}!!`
          );
        }
        return logs;
      }

      // 5) ⚔️ เวทตีเจาะเกราะ 100% (ตีหมู่ AoE ทะลุเกราะเวททุกคนเต็มๆ + แรงสุดขีด!)
      if (picked === "abyss_true_pierce") {
        activeBossSkillCause = "⚔️💥 โดนเวททะลวงเกราะมรณะ (เจาะเกราะ 100%)";
        const hits = [];
        const mult = alive.length > 1 ? 1.15 : 1.55;
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * mult), {
            pierceShield: "full",
          });
          hits.push(`**${t.name}** -${res.dmg}${res.modNote}${res.ko}`);
        }
        logs.push(
          `⚔️💥 **${battle.spec.enemyName}** ร่าย **เวททะลวงเกราะมรณะ (ตีหมู่ AoE เจาะเกราะ 100%!!)** กวาดทั้งตี้ → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 6) 🌠 สกิลตำนานที่ผู้เล่นใช้! (ทุกท่าตีหมู่ AoE แรงมาก!)
      if (picked === "abyss_legendary_spell") {
        const legRoll = randInt(1, 4);
        if (legRoll === 1) {
          activeBossSkillCause = "🌠🔥 โดนคาถาตำนาน อุกกาบาตเวท";
          // 🌠 อุกกาบาตเวท (AoE กวาดทั้งตี้แรงมาก!)
          const hits = [];
          for (const t of alive) {
            const res = applyHitToTarget(
              t,
              Math.round(baseRoll * (alive.length > 1 ? 1.1 : 1.45))
            );
            hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
          }
          logs.push(
            `🌠🔥 **${battle.spec.enemyName}** ปลดปล่อยคาถาตำนาน **อุกกาบาตเวท (Meteor Hex — ตีหมู่ AoE)!!** ถล่มทั้งสนาม → ${hits.join(" | ")}`
          );
        } else if (legRoll === 2) {
          activeBossSkillCause = "☄️🔥 โดนคาถาตำนาน เพลิงปีศาจ Fiendfyre";
          // ☄️ เพลิงปีศาจ Fiendfyre (AoE เจาะเกราะบางส่วน + เผา MP!)
          const hits = [];
          for (const t of alive) {
            const res = applyHitToTarget(
              t,
              Math.round(baseRoll * (alive.length > 1 ? 1.05 : 1.4)),
              { pierceShield: true }
            );
            t.mp = Math.max(0, t.mp - 20);
            hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
          }
          logs.push(
            `☄️🔥 **${battle.spec.enemyName}** ปลดปล่อยคาถาตำนาน **เพลิงปีศาจ (Fiendfyre — ตีหมู่เจาะเกราะ)!!** สูบ -20 MP ทุกคน → ${hits.join(" | ")}`
          );
        } else if (legRoll === 3) {
          activeBossSkillCause = "💀⚡ โดนคาถาตำนาน กรีดแทงขั้นสุด";
          // 💀 กรีดแทงขั้นสุด (Crucio Mastery — ตีหมู่ AoE เจาะเกราะ 100% + สูบ MP + ลบบัฟ!)
          const hits = [];
          for (const t of alive) {
            const res = applyHitToTarget(
              t,
              Math.round(baseRoll * (alive.length > 1 ? 1.05 : 1.45)),
              { pierceShield: "full" }
            );
            t.mp = Math.max(0, t.mp - 25);
            t.empowered = false;
            hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
          }
          logs.push(
            `💀⚡ **${battle.spec.enemyName}** ปลดปล่อยคาถาตำนาน **กรีดแทงขั้นสุด (Crucio Mastery — ตีหมู่เจาะเกราะ 100%)!!** สูบ -25 MP ทุกคน → ${hits.join(" | ")}`
          );
        } else {
          activeBossSkillCause = "☠️⚡ โดนคาถาตำนาน คำสาปพิฆาตต้องห้าม";
          // ☠️ คำสาปพิฆาตต้องห้าม (Avada Mastery — ตีหมู่ AoE เจาะเกราะ 100% แรงสุดขีด!)
          const hits = [];
          for (const t of alive) {
            const res = applyHitToTarget(
              t,
              Math.round(baseRoll * (alive.length > 1 ? 1.2 : 1.65)),
              { pierceShield: "full" }
            );
            hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
          }
          logs.push(
            `☠️⚡ **${battle.spec.enemyName}** ปลดปล่อยคาถาตำนาน **คำสาปพิฆาตต้องห้าม (Avada Mastery — ตีหมู่เจาะเกราะ 100%)!!** กวาดทั้งสนาม → ${hits.join(" | ")}`
          );
        }
        return logs;
      }

      // 7) 🌪️ มหาพายุอเวจี (ตีหมู่ AoE กวาดทั้งตี้แรงมาก + สูบ -20 MP!)
      if (picked === "abyss_aoe_cataclysm") {
        activeBossSkillCause = "🌪️💀 โดนมหาพายุอเวจี";
        const hits = [];
        for (const t of alive) {
          const res = applyHitToTarget(
            t,
            Math.round(baseRoll * (alive.length > 1 ? 1.05 : 1.45)),
            { pierceShield: true }
          );
          t.mp = Math.max(0, t.mp - 20);
          hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🌪️💀 **${battle.spec.enemyName}** ปลดปล่อย **มหาพายุอเวจี (ตีหมู่ AoE เจาะเกราะ)** กวาดทั้งตี้ + สูบ -20 MP! → ${hits.join(" | ")}`
        );
        return logs;
      }

      // 8) 💚 ฟื้นฟูศาสตร์มืด
      if (picked === "abyss_heal") {
        battle.bossHealCount = (battle.bossHealCount || 0) + 1;
        const rawHeal = Math.min(
          battle.spec?.isHallows
            ? 25000
            : battle.spec?.isDeathEater
              ? 10000
              : battle.spec?.floor >= 30
                ? 7000
                : Infinity,
          Math.max(120, Math.round(battle.bossMaxHp * 0.14))
        );
        const { actual: actualHeal, antiNote } = applyBossHealWithAntiHeal(rawHeal);
        if (battle.bossBurn > 0) battle.bossBurn -= 1;
        if (battle.bossBleed > 0) battle.bossBleed -= 1;
        if (battle.bossPoison > 0) battle.bossPoison -= 1;
        logs.push(
          `💚 **${battle.spec.enemyName}** ร่าย **ฟื้นฟูศาสตร์มืด!** เพิ่มเลือดตัวเอง **+${fmt(actualHeal)} HP**${antiNote} *(และลดดีบัฟลง 1 เทิร์น!)*`
        );
        return logs;
      }
    }

    // โจมตีปกติของบอสชั้น 25+ ก็เป็น ตีหมู่ AoE แรง! (ถ้าอยู่ในร่างแท้จริงจะตีเจาะเกราะ 100% + ดูดเลือดติดตัวด้วย!)
    let totalNormalDmg = 0;
    const normalHits = [];
    const nMult = alive.length > 1 ? 0.95 : 1.3;
    for (const t of alive) {
      const res = applyHitToTarget(t, Math.round(baseRoll * nMult), {
        pierceShield: battle.bossTrueForm ? "full" : false,
      });
      totalNormalDmg += res.dmg;
      normalHits.push(`**${t.name}** -${res.dmg}${res.ko}`);
    }
    let drainNote = "";
    if (battle.bossTrueForm) {
      const rawDrain = Math.max(40, Math.round(totalNormalDmg * 0.35));
      const { actual: drain, antiNote } = applyBossHealWithAntiHeal(rawDrain);
      drainNote = ` + ดูดเลือด **+${fmt(drain)} HP**${antiNote}`;
    }
    logs.push(
      `👹⚡ **${battle.spec.enemyName}** ฟาดคลื่นพลัง **ตีหมู่ AoE แรง!!**${battle.bossTrueForm ? " *(เจาะเกราะ 100%)*" : ""}${drainNote} → ${normalHits.join(" | ")}`
    );
    return logs;
  }

  // โหมดนรก (ชั้น 20+) ใช้สกิลบอสหลากหลายทุก 2 เทิร์น (ดันเจี้ยนใหม่: ออกท่าหลากหลาย + ขัดเทิร์นได้เกือบทุกตา 85% / บอส 100%!)
  const isSpecial = isNewDungeon
    ? battle.spec.isBoss || battle.turn % 2 === 0 || Math.random() < 0.85
    : isNightmare
      ? battle.turn % 2 === 0
      : battle.turn % 3 === 0;

  if (isNightmare && isSpecial) {
    const skillPool = [
      "aoe_storm",
      "aoe_hellfire",
      "aoe_soul_harvest",
      "aoe_frostwave",
      "signature",
    ];
    if (isNewDungeon) {
      skillPool.push(...NEW_DUNGEON_VARIED_SKILLS, "new_turn_disrupt");
    }
    // โหมดนรกชั้น 20+: ถ้าเลือดบอสลดต่ำกว่า 85% มีโอกาสใช้สกิลฮีลฟื้นเลือดตัวเอง (สูงสุด 3 ครั้ง/รอบ)
    if (
      battle.bossHp < Math.floor(battle.bossMaxHp * 0.85) &&
      (battle.bossHealCount || 0) < 3
    ) {
      skillPool.push("boss_heal");
    }
    const picked = skillPool[randInt(0, skillPool.length - 1)];

    if (isNewDungeon && runNewDungeonVariedSkill(picked)) {
      return logs;
    }

    // 0) ฟื้นฟูศาสตร์มืด (บอสฮีลเลือดตัวเอง +14% Max HP + ล้างดีบัฟลด 1 เทิร์น!)
    if (picked === "boss_heal") {
      battle.bossHealCount = (battle.bossHealCount || 0) + 1;
      const rawHeal = Math.max(80, Math.round(battle.bossMaxHp * 0.14));
      const { actual: actualHeal, antiNote } = applyBossHealWithAntiHeal(rawHeal);
      if (battle.bossBurn > 0) battle.bossBurn -= 1;
      if (battle.bossBleed > 0) battle.bossBleed -= 1;
      if (battle.bossPoison > 0) battle.bossPoison -= 1;
      logs.push(
        `💚 **${battle.spec.enemyName}** ร่าย **ฟื้นฟูศาสตร์มืด!** เพิ่มเลือดตัวเอง **+${fmt(actualHeal)} HP**${antiNote} *(และลดดีบัฟเผา/พิษลง 1 เทิร์น!)*`
      );
      return logs;
    }

    // 1) พายุศาสตร์มืด (AoE กวาดทั้งตี้ + สูบ MP ทุกคน)
    if (picked === "aoe_storm") {
      activeBossSkillCause = "🌊 โดนพายุศาสตร์มืด";
      if (alive.length > 1) {
        const hitSummaries = [];
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * 0.8));
          t.mp = Math.max(0, t.mp - 10);
          hitSummaries.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🌊 **${battle.spec.enemyName}** ร่าย **พายุศาสตร์มืด (ตีหมู่ AoE)** กวาดทั้งตี้ + สูบ -10 MP ทุกคน! → ${hitSummaries.join(" | ")}`
        );
      } else {
        const t = alive[0];
        const res = applyHitToTarget(t, Math.round(baseRoll * 1.2));
        t.mp = Math.max(0, t.mp - 15);
        logs.push(
          `🌊 **${battle.spec.enemyName}** ร่าย **พายุศาสตร์มืด** ถล่ม **${t.name}** ทำดาเมจ **${res.dmg}**${res.modNote} + สูบ **-15 MP**${res.ko}`
        );
      }
      return logs;
    }

    // 2) คลื่นเพลิงนรก (AoE เจาะเกราะบางส่วน กวาดเผาทั้งสนาม!)
    if (picked === "aoe_hellfire") {
      activeBossSkillCause = "🔥 โดนคลื่นเพลิงนรก";
      if (alive.length > 1) {
        const hitSummaries = [];
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * 0.85), {
            pierceShield: true,
          });
          hitSummaries.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `🔥 **${battle.spec.enemyName}** ปลดปล่อย **คลื่นเพลิงนรก (ตีหมู่ AoE เจาะเกราะ)** เผาทั้งตี้! → ${hitSummaries.join(" | ")}`
        );
      } else {
        const t = alive[0];
        const res = applyHitToTarget(t, Math.round(baseRoll * 1.3), {
          pierceShield: true,
        });
        logs.push(
          `🔥 **${battle.spec.enemyName}** ปลดปล่อย **คลื่นเพลิงนรก** เผา **${t.name}** ทำดาเมจ **${res.dmg}**${res.modNote}${res.ko}`
        );
      }
      return logs;
    }

    // 3) คำสาปสูบวิญญาณหมู่ (AoE ดูดเลือดจากทุกคนในตี้มาฟื้นให้บอส!)
    if (picked === "aoe_soul_harvest") {
      activeBossSkillCause = "🩸 โดนคำสาปสูบวิญญาณหมู่";
      if (alive.length > 1) {
        let totalDealt = 0;
        const hitSummaries = [];
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * 0.7));
          totalDealt += res.dmg;
          hitSummaries.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        const healBoss = Math.max(40, Math.round(totalDealt * 0.45));
        battle.bossHp = Math.min(battle.bossMaxHp, battle.bossHp + healBoss);
        logs.push(
          `🩸 **${battle.spec.enemyName}** ร่าย **คำสาปสูบวิญญาณหมู่ (ตีหมู่ AoE)** ฟื้นเลือดตัวเอง **+${healBoss} HP**! → ${hitSummaries.join(" | ")}`
        );
      } else {
        const t = alive[0];
        const res = applyHitToTarget(t, Math.round(baseRoll * 1.15));
        const healBoss = Math.max(30, Math.round(res.dmg * 0.8));
        battle.bossHp = Math.min(battle.bossMaxHp, battle.bossHp + healBoss);
        logs.push(
          `🩸 **${battle.spec.enemyName}** ใช้ **คำสาปสูบวิญญาณ** ใส่ **${t.name}** ทำดาเมจ **${res.dmg}**${res.modNote} + ดูดเลือดฟื้นตัวเอง **+${healBoss} HP**!${res.ko}`
        );
      }
      return logs;
    }

    // 4) คลื่นเยือกแข็งสลายเวท (AoE กวาดทั้งตี้ + สูบ -20 MP + ลบบัฟเสริมพลังทุกคน!)
    if (picked === "aoe_frostwave") {
      activeBossSkillCause = "❄️ โดนคลื่นเยือกแข็งสลายเวท";
      if (alive.length > 1) {
        const hitSummaries = [];
        for (const t of alive) {
          const res = applyHitToTarget(t, Math.round(baseRoll * 0.65));
          t.mp = Math.max(0, t.mp - 20);
          t.empowered = false;
          hitSummaries.push(`**${t.name}** -${res.dmg}${res.ko}`);
        }
        logs.push(
          `❄️ **${battle.spec.enemyName}** ปล่อย **คลื่นเยือกแข็งสลายเวท (ตีหมู่ AoE)** สูบ **-20 MP** & ลบบัฟทั้งตี้! → ${hitSummaries.join(" | ")}`
        );
      } else {
        const t = alive[0];
        const res = applyHitToTarget(t, Math.round(baseRoll * 1.05));
        t.mp = Math.max(0, t.mp - 25);
        t.empowered = false;
        logs.push(
          `❄️ **${battle.spec.enemyName}** ใช้ **คลื่นเยือกแข็งสลายเวท** ใส่ **${t.name}** ทำดาเมจ **${res.dmg}**${res.modNote} + ดูด **-25 MP**!${res.ko}`
        );
      }
      return logs;
    }

    // 5) ท่าไม้ตายประจำโซน (เป้าหมายเดี่ยวสุดโหด ×1.45 เจาะเกราะบางส่วน!)
    activeBossSkillCause = `💢 โดนท่าไม้ตาย "${battle.spec.bossSkill}"`;
    const target = alive[randInt(0, alive.length - 1)];
    const res = applyHitToTarget(target, Math.round(baseRoll * 1.45), {
      pierceShield: true,
    });
    logs.push(
      `💢 **${battle.spec.enemyName}** ปลดปล่อยท่าไม้ตาย **${battle.spec.bossSkill}** ใส่ **${target.name}** ทำดาเมจ **${res.dmg}**${res.modNote}${res.ko}`
    );
    return logs;
  }

  // บอสใหญ่ชั้น 5, 10, 15: เมื่อเลือดต่ำกว่า 60% ในรอบสกิล มีโอกาส 35% ฮีลฟื้นเลือด +12% Max HP (สูงสุด 2 ครั้ง/รอบ)
  if (
    !isNightmare &&
    battle.spec.isBoss &&
    isSpecial &&
    battle.bossHp < Math.floor(battle.bossMaxHp * 0.6) &&
    (battle.bossHealCount || 0) < 2 &&
    Math.random() < 0.35
  ) {
    battle.bossHealCount = (battle.bossHealCount || 0) + 1;
    const healAmt = Math.max(50, Math.round(battle.bossMaxHp * 0.12));
    const actualHeal = Math.min(battle.bossMaxHp - battle.bossHp, healAmt);
    battle.bossHp = Math.min(battle.bossMaxHp, battle.bossHp + healAmt);
    logs.push(
      `💚 **${battle.spec.enemyName}** เร่งพลังบอสฟื้นฟูบาดแผล เพิ่มเลือดตัวเอง **+${fmt(actualHeal)} HP**!`
    );
    return logs;
  }

  // ชั้น 25–29 (มอนสเตอร์เขตอเวจี): ตีหมู่ AoE แรงทุกเทิร์น!
  if (battle.spec.isAbyssZone && alive.length > 1) {
    activeBossSkillCause = isSpecial
      ? `💢 โดน "${battle.spec.bossSkill}" (ตีหมู่)`
      : `👹⚡ โดน ${battle.spec.enemyName} กวาดตีหมู่`;
    const mult = isSpecial ? 1.15 : 0.9;
    const hits = [];
    for (const t of alive) {
      const res = applyHitToTarget(t, Math.round(baseRoll * mult), {
        pierceShield: isSpecial,
      });
      hits.push(`**${t.name}** -${res.dmg}${res.ko}`);
    }
    const moveDesc = isSpecial
      ? `💢 **${battle.spec.enemyName}** ปลดปล่อย **${battle.spec.bossSkill} (ตีหมู่ AoE แรง!)**`
      : `👹⚡ **${battle.spec.enemyName}** กวาดโจมตี **ตีหมู่ AoE แรง!**`;
    logs.push(`${moveDesc} → ${hits.join(" | ")}`);
    return logs;
  }

  activeBossSkillCause = isSpecial
    ? `💢 โดนท่าไม้ตาย "${battle.spec.bossSkill}"`
    : `👹 โดน ${battle.spec.enemyName} โจมตี`;
  const target = alive[randInt(0, alive.length - 1)];
  const rawDmg = isSpecial ? Math.round(baseRoll * 1.35) : baseRoll;
  const res = applyHitToTarget(target, rawDmg);
  const moveDesc = isSpecial
    ? `💢 **${battle.spec.enemyName}** ใช้ท่าไม้ตาย **${battle.spec.bossSkill}** ใส่ **${target.name}**`
    : `👹 **${battle.spec.enemyName}** โจมตีใส่ **${target.name}**`;
  logs.push(`${moveDesc} ทำดาเมจ **${res.dmg}**${res.modNote}${res.ko}`);
  };

  runBossMainAction();
  tryHallowsMindPull(battle, targets, logs);
  return logs;
}

function buildCombatButtons(fighter, prefix, suffix = "", allies = null, battle = null) {
  const eco = loadEconomy();
  const u = getEconomyUser(eco, fighter.id);
  const healPotQty = u.inventory?.episkey_kit || 0;
  const heal100Qty = u.inventory?.heal_elixir || 0;
  const manaPotQty = u.inventory?.mana_elixir || 0;
  const luckyPotQty = u.inventory?.felix_felicis || 0;
  const featherQty = u.inventory?.phoenix_feather || 0;
  const massFeatherQty = u.inventory?.hallows_mass_feather || 0;
  const hasFallenAlly = Array.isArray(allies) && allies.some((a) => a.hp <= 0);
  const controlledList = Array.isArray(allies)
    ? allies.filter((a) => a.hp > 0 && a.mindControlled)
    : [];
  const hasMindCurse =
    controlledList.length > 0 || Boolean(battle?.soloMindShadow);
  const goodAliveAll = Array.isArray(allies)
    ? allies.filter((a) => a.hp > 0 && !a.mindControlled)
    : [];
  const goodCanAct = goodAliveAll.filter((a) => (a.turnSkipped || 0) <= 0);
  const goodAliveCount =
    goodCanAct.length > 0
      ? goodCanAct.length
      : goodAliveAll.length > 0
        ? goodAliveAll.length
        : 1;
  const votesCount = battle?.curseBreakVotes?.size || 0;
  const bestScroll = getBestScrollInInventory(fighter.id);
  const tail = suffix ? `:${suffix}` : "";

  // แถว 1: ปลดอาวุธ (+20 MP) + 4 สกิลประจำตัวจากสมุดคาถาของคนนั้น! (ตัดซ้ำกัน custom_id ชน)
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${prefix}:attack${tail}`)
      .setLabel("ปลดอาวุธ (+20)")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Primary)
  );

  const rawLoadout = fighter.loadout || ["slash", "heavy", "shield", "heal"];
  const loadout = [...new Set(rawLoadout)].filter((k) => Boolean(SKILLS[k])).slice(0, 4);
  for (const sKey of loadout) {
    const s = SKILLS[sKey];
    if (!s) continue;
    const cdLeft = fighter.skillCds?.[sKey] || 0;
    const isNullified = (fighter.skillNullified || 0) > 0;
    const upgLv = s.specialtyOnly ? Number(fighter.skillUpgrades?.[sKey]) || 0 : 0;
    const effMp = getEffectiveSkillMpCost(s, upgLv);
    const costTag = effMp > 0 ? `-${effMp}` : effMp < 0 ? `+${Math.abs(effMp)}` : "0";
    const nameWithLv = upgLv > 0 ? `${s.shortLabel}+${upgLv}` : s.shortLabel;
    const label = isNullified
      ? `🚫 ถูกลบล้าง`
      : cdLeft > 0
        ? `${nameWithLv} (รอ ${cdLeft})`
        : `${nameWithLv} (${costTag})`;
    const disabled =
      isNullified || cdLeft > 0 || (effMp > 0 && fighter.mp < effMp);

    row1.addComponents(
      new ButtonBuilder()
        .setCustomId(`${prefix}:${sKey}${tail}`)
        .setLabel(label)
        .setEmoji(s.emoji)
        .setStyle(s.style)
        .setDisabled(disabled)
    );
  }

  // แถว 2: น้ำยา & ม้วนคาถาจากคลังเก็บของ (ครบ 5 ปุ่มพอดี)
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${prefix}:potion_heal${tail}`)
      .setLabel(`ฟื้นฟู +45 [${healPotQty}]`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(healPotQty <= 0 || fighter.hp >= fighter.maxHp),
    new ButtonBuilder()
      .setCustomId(`${prefix}:potion_heal_100${tail}`)
      .setLabel(`ฟื้นฟู +100 [${heal100Qty}]`)
      .setEmoji("❤️")
      .setStyle(ButtonStyle.Success)
      .setDisabled(heal100Qty <= 0 || fighter.hp >= fighter.maxHp),
    new ButtonBuilder()
      .setCustomId(`${prefix}:potion_mana${tail}`)
      .setLabel(`มานา +100 [${manaPotQty}]`)
      .setEmoji("💧")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(manaPotQty <= 0 || fighter.mp >= fighter.maxMp),
    new ButtonBuilder()
      .setCustomId(`${prefix}:potion_lucky${tail}`)
      .setLabel(`นำโชค [${luckyPotQty}]`)
      .setEmoji("🍀")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(luckyPotQty <= 0 || fighter.luckyCrit),
    new ButtonBuilder()
      .setCustomId(`${prefix}:scroll${tail}`)
      .setLabel(
        bestScroll ? `${bestScroll.name} [${bestScroll.qty}]` : "ม้วนคาถา [0]"
      )
      .setEmoji("💀")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!bestScroll)
  );

  // แถว 3: ปลดคำสาปจิตใจ (ถ้ามีเพื่อนอยู่ฝั่งบอส/เงาจิตใจ) + ชุบเพื่อน + คืนชีพหมู่ + ถอยหนี
  const row3 = new ActionRowBuilder();
  if (hasMindCurse) {
    const breakLabel =
      goodAliveCount > 1
        ? `ปลดคำสาปจิตใจ (${votesCount}/${goodAliveCount})`
        : "ปลดคำสาปจิตใจ";
    row3.addComponents(
      new ButtonBuilder()
        .setCustomId(`${prefix}:break_mind_curse${tail}`)
        .setLabel(breakLabel)
        .setEmoji("🕯️")
        .setStyle(ButtonStyle.Danger)
    );
  }
  if (hasFallenAlly) {
    row3.addComponents(
      new ButtonBuilder()
        .setCustomId(`${prefix}:revive_ally${tail}`)
        .setLabel(`ชุบเพื่อน [${featherQty}]`)
        .setEmoji("🪶")
        .setStyle(ButtonStyle.Success)
        .setDisabled(featherQty <= 0)
    );
  }
  if (hasFallenAlly && massFeatherQty > 0) {
    row3.addComponents(
      new ButtonBuilder()
        .setCustomId(`${prefix}:mass_revive_all${tail}`)
        .setLabel(`คืนชีพหมู่ [${massFeatherQty}]`)
        .setEmoji("🌟")
        .setStyle(ButtonStyle.Success)
    );
  }
  row3.addComponents(
    new ButtonBuilder()
      .setCustomId(`${prefix}:flee${tail}`)
      .setLabel("ถอยหนี")
      .setEmoji("🏃")
      .setStyle(ButtonStyle.Secondary)
  );

  return [row1, row2, row3];
}

// =========================================================
// โหมด 1: ลงดันเจี้ยนเดี่ยว (Solo — Ephemeral)
// =========================================================
function buildSoloBattlePayload(run, logText = "") {
  const f = run.fighter;
  const spec = run.spec;
  const headerLog = logText ? `${logText}\n\n` : "";

  const bossTitleTag = spec.isApexBoss
    ? run.bossTrueForm
      ? " [☠️ ร่างเทพอเวจีแท้จริง!!]"
      : " [👑☠️ มหาบอสอเวจี!!]"
    : spec.isAbyssBoss
      ? run.bossTrueForm
        ? " [🌌 ร่างแท้จริง!!]"
        : " [🌌 บอสอเวจี!!]"
      : `${spec.isBoss ? " [BOSS 🔥]" : ""}${spec.isNightmare ? " [โหมดนรก ×2 💀]" : ""}`;

  const shadowLine = run.soloMindShadow
    ? `\n🧠🌑 **ฝั่งบอส:** เงาจิตใจของคุณกำลังโจมตีคุณอยู่! *(กด **🕯️ ปลดคำสาปจิตใจ** เพื่อดึงจิตกลับ)*`
    : "";
  const soloBossWarn =
    spec.isHallows && spec.isBoss && spec.floor >= 15
      ? `\n🚨 **ออร่ามหาบอสแดนจิตใจ (ชั้น 15+):** ลงคนเดียวโดน **ลดดาเมจ -60% & บอสตีแรง ×1.65 & สูบ -25 MP/ตา!** *(แนะนำเปิดตี้ลงเป็นทีม!!)*`
      : "";

  const hpColor = getPlayerHpBarEmoji(f.hp, f.maxHp);
  const embed = new EmbedBuilder()
    .setTitle(`${spec.dungeonName || "🏰 หอคอย"} ชั้น ${spec.floor}${bossTitleTag} — เทิร์นที่ ${run.turn}`)
    .setDescription(
      `${headerLog}` +
        `**${spec.enemyName}**${formatBossDebuffs(run)}\n` +
        `❤️ **${fmt(run.bossHp)}/${fmt(run.bossMaxHp)}** ${makeHpBar(run.bossHp, run.bossMaxHp, 8, "🟥")}${shadowLine}${soloBossWarn}\n\n` +
        `🧙 **${f.name}** *(Lv.${f.level} • ${f.wandName})*${formatFighterBuffs(f)}\n` +
        `❤️ **HP:** ${makeHpBar(f.hp, f.maxHp, 8, hpColor)} **${f.hp}/${f.maxHp}**\n` +
        `💧 **MP:** ${makeHpBar(f.mp, f.maxMp, 8, "🟦")} **${f.mp}/${f.maxMp}**`
    )
    .setColor(spec.isHallows ? 0x1abc9c : spec.isBoss ? 0xe74c3c : 0x9b59b6);

  return {
    content: "",
    embeds: [embed],
    components: buildCombatButtons(f, "dungeon:sact", "", [f], run),
  };
}

async function startSoloDungeon(
  interaction,
  floor,
  { isUpdate = false, dungeonKey = "hogwarts" } = {}
) {
  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  const dKey = normalizeDungeonKey(dungeonKey);
  if (dKey === "deatheater" || dKey === "hallows") {
    const rUser = getRpgUser(loadRpgStats(), userId);
    if (!hasUnlockedDeathEaterDungeon(rUser)) {
      const targetName =
        dKey === "hallows"
          ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
          : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
      const msg = {
        content: getDeathEaterLockMessage(rUser, targetName),
        embeds: [],
        components: [],
      };
      if (isUpdate) return interaction.update(msg);
      return interaction.reply({ ...msg, flags: MessageFlags.Ephemeral });
    }
  }

  const existing = activeSoloRuns.get(userId);
  if (
    existing &&
    existing.bossHp > 0 &&
    existing.fighter?.hp > 0 &&
    Date.now() - existing.createdAt < SOLO_TTL_MS
  ) {
    const payload = buildSoloBattlePayload(
      existing,
      "⚔️ กำลังสู้ค้างอยู่ในชั้นนี้ ลุยให้จบหรือกดถอยหนีก่อนนะเพื่อน!"
    );
    if (isUpdate) return interaction.update(payload);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }
  activeSoloRuns.delete(userId);

  const spec = getFloorSpec(floor, dKey);
  const energyRes = consumeEnergy(userId, spec.staminaCost);
  if (!energyRes.ok) {
    const low = buildLowEnergyReply(energyRes);
    if (isUpdate) {
      return interaction.update({
        content: low.content,
        embeds: [],
        components: low.components,
      });
    }
    return interaction.reply(low);
  }

  const fighter = createDungeonFighter(userId, displayName, { consumeBuff: true });
  const run = {
    userId,
    spec,
    fighter,
    bossHp: spec.baseHp,
    bossMaxHp: spec.baseHp,
    bossBurn: 0,
    bossBleed: 0,
    bossPoison: 0,
    bossVulnerable: 0,
    bossConfuse: 0,
    bossStun: 0,
    bossWeaken: 0,
    bossEnraged: false,
    bossShield: 0,
    bossReflect: 0,
    bossSkillReflect: 0,
    bossRevived: false,
    bossTrueForm: false,
    soloMindShadow: false,
    turn: 1,
    createdAt: Date.now(),
  };
  activeSoloRuns.set(userId, run);

  const buffTags = [];
  if (fighter.bossGodUsed) buffTags.push("🌌 ตราเทพ +110% DMG & กันจิต 100%");
  if (fighter.bossSlayerUsed) buffTags.push("🔥 คลั่งสังหารบอส +75% DMG");
  if (fighter.mindWardUsed && !fighter.bossGodUsed) buffTags.push("🕯️ ผนึกสติ 100% + ดาเมจ +30%");
  if (fighter.titanPowerUsed) buffTags.push("⚡ พลังไททัน +45%");
  if (fighter.dragonBloodUsed) buffTags.push("🐉 โลหิตมังกร +20%");
  else if (fighter.buffUsed && buffTags.length === 0) buffTags.push("✨ บัฟยาบำรุงทำงาน!");
  const buffNote = buffTags.length > 0 ? ` *(${buffTags.join(" • ")})*` : "";
  const payload = buildSoloBattlePayload(
    run,
    `⚔️ บุกเข้าสู่ **${spec.dungeonName || "หอคอย"} ชั้น ${spec.floor}** (${spec.zone.name}) ใช้ไป **-${spec.staminaCost} ⚡**${buffNote}`
  );
  if (isUpdate) return interaction.update(payload);
  return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

// =========================================================
// โหมด 2: เปิดตี้ปาร์ตี้ลงดันเจี้ยน (Co-op Lobby 2 คนขึ้นไป ไม่จำกัดคน ในห้อง #ดันเจี้ยน)
// =========================================================
function clampEmbedDesc(text, maxLen = 3950) {
  if (!text || text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 30)}\n*...และสมาชิกคนอื่นๆ ในตี้*`;
}

// หลอดข้อความแบบประหยัดอีโมจิ (ใช้ตัวอักษร █░ เพื่อไม่ชนลิมิตอีโมจิ ~120 ตัวของ Discord เวลามีคนในตี้เยอะๆ!)
function makeCompactBar(current, max, length = 5) {
  const safeMax = Math.max(1, Number(max) || 1);
  const clamped = Math.max(0, Math.min(safeMax, Number(current) || 0));
  const filled =
    clamped > 0
      ? Math.max(1, Math.min(length, Math.round((clamped / safeMax) * length)))
      : 0;
  return `\`${"█".repeat(filled)}${"░".repeat(length - filled)}\``;
}

// แบ่งรายชื่อสมาชิกตี้เป็นหลายคอลัมน์ (2 คอลัมน์เคียงกันสำหรับ 2–14 คน หรือ 3+ คอลัมน์ถ้าเกิน 14 คน) เพื่อให้เห็นครบทุกคนและไม่ยาวล้นจอ!
function buildPartyMemberFields(party) {
  const fighters = party.fighters || [];
  const total = fighters.length;
  if (total === 0) return [];

  const fields = [];
  const controlled = fighters.filter((f) => f.hp > 0 && f.mindControlled);
  if (controlled.length > 0) {
    const mcLines = controlled.map((f) => {
      const hpBar = makeCompactBar(f.hp, f.maxHp, 5);
      return `🔴 <@${f.id}> *(Lv.${f.level})* • ❤️ ${hpBar} **${f.hp}/${f.maxHp}**`;
    });
    fields.push({
      name: `🧠 ฝั่งบอส (ถูกครอบงำ ${controlled.length} คน — ตีบอสโดนด้วยเต็มๆ 100%!)`,
      value: mcLines.join("\n").slice(0, 1020),
      inline: false,
    });
  }

  const goodFighters = fighters
    .map((f, idx) => ({ f, idx }))
    .filter(({ f }) => !(f.hp > 0 && f.mindControlled));

  const entries = goodFighters.map(({ f, idx }) => {
    const num = idx + 1;
    const dead = f.hp <= 0;
    const isTurn = idx === party.turnIndex && !dead;
    if (dead) {
      const causeTag = f.deathCause ? ` • ${f.deathCause}` : "";
      return `**${num}.** 💀 ~~<@${f.id}>~~ *(Lv.${f.level}${causeTag})*`;
    }
    const hpBar = makeCompactBar(f.hp, f.maxHp, 5);
    const mpBar = makeCompactBar(f.mp, f.maxMp, 5);
    const buffs = formatFighterBuffs(f);
    const prefix = isTurn ? `🔥▶ **${num}.**` : `**${num}.**`;
    return (
      `${prefix} <@${f.id}> *(Lv.${f.level})*${buffs}\n` +
      `❤️ ${hpBar} **${f.hp}/${f.maxHp}**\n` +
      `💧 ${mpBar} **${f.mp}/${f.maxMp}**`
    );
  });

  const goodTotal = entries.length;
  if (goodTotal === 0) return fields;

  // แบ่งเป็น 2 คอลัมน์ (ซ้าย-ขวา) สำหรับ 2–14 คน; ถ้าเกิน 14 คน แบ่งคอลัมน์ละ 6 คน (ไม่เกิน 1,024 ตัวอักษรต่อฟิลด์แน่นอน!)
  const numCols = goodTotal <= 1 ? 1 : goodTotal <= 14 ? 2 : Math.ceil(goodTotal / 6);
  const perCol = Math.ceil(goodTotal / numCols);
  const colLabel = controlled.length > 0 ? "👥 ฝั่งผู้เล่น" : "👥 สมาชิกตี้";

  for (let start = 0; start < goodTotal; start += perCol) {
    const end = Math.min(goodTotal, start + perCol);
    const chunk = entries.slice(start, end);
    let value = chunk.join("\n");
    if (value.length > 1020) {
      value = `${value.slice(0, 1010)}…`;
    }
    fields.push({
      name: `${colLabel} (${start + 1}–${end})`,
      value,
      inline: true,
    });
  }
  return fields;
}

function buildPartyLobbyPayload(party) {
  const spec = party.spec;
  const lines = party.members.map(
    (m, i) => `**${i + 1}.** <@${m.id}>${m.id === party.hostId ? " *(หัวตี้)*" : ""}`
  );

  const scaledHp = Math.round(
    spec.baseHp * (1 + Math.max(0, party.members.length - 1) * 0.45)
  );

  const useColumns = party.members.length >= 6;
  const lobbyMemberBlock = useColumns
    ? ""
    : `⚔️ **สมาชิกในตี้ (${party.members.length} คน):**\n${lines.join("\n")}\n\n`;

  const hallowsMechanicNote = spec.isHallows
    ? "\n👥 **แนะนำให้เล่นเป็นทีม (มีซัพพอร์ต/ชุบชีวิต)!** • 🧠 **กติกาแดนจิตใจ:** บอสดึงเพื่อนไปอยู่ฝั่งบอสคุมเอง + **ตีบอสโดนลูกหลง 100%** + 💫 ขัดเทิร์น + **☠️ บอสทุก 5 ชั้นมีสกิลโจมตีจุดตายฆ่าทันที 1 คน!** *(กด **🕯️ ปลดคำสาปจิตใจ** ครบทุกคนเพื่อดึงเพื่อนกลับ!)*"
    : "";
  const extraRewardHint = spec.isHallows
    ? spec.isBoss
      ? " + ⚯ **ลุ้นดรอปหีบเครื่องรางยมทูต [SSR]!**"
      : " + 🎁 **มีโอกาสดรอปกล่องสุ่ม!**"
    : spec.isDeathEater
      ? spec.floor >= 50
        ? " + 👑 **การันตีหีบ SSR ×1–2!**"
        : " + 🎁 **มีโอกาสดรอปกล่องสุ่ม!**"
      : spec.floor >= 30
        ? " + 👑 **สุ่มของหีบต้องห้าม SSR ×1!**"
        : "";

  const embed = new EmbedBuilder()
    .setTitle(
      `👥 เปิดตี้ ${spec.dungeonName || "🏰 หอคอย"} ชั้น ${spec.floor}${spec.isApexBoss ? " [👑☠️ มหาบอสอเวจี!!]" : spec.isAbyssBoss ? " [🌌 บอสอเวจี!!]" : `${spec.isBoss ? " [BOSS 🔥]" : ""}${spec.isNightmare ? " [โหมดนรก ×2 💀]" : ""}`} (${party.members.length} คน • ไม่จำกัด)`
    )
    .setDescription(
      clampEmbedDesc(
        `👹 **ศัตรู:** **${spec.enemyName}** *(HP ประมาณ **${fmt(scaledHp)}** | ATK **${spec.minDmg}–${spec.maxDmg}**)*${hallowsMechanicNote}${!spec.isHallows && spec.isAbyssBoss ? "\n🌌 **บอสอเวจี:** ดูดเลือด • เกราะเวท & สะท้อน • สกิลตำนาน • 🧠 บังคับจิตใจ • เจาะเกราะ 100% • **ตายคืนชีพร่างแท้จริง!**" : !spec.isHallows && spec.isNightmare ? "\n💀 **โหมดนรก:** สกิลตีหมู่ AoE + คลั่ง • ของรางวัลระดับสูง!" : ""}\n` +
          `⚡ **ใช้สเตมิน่า:** คนละ **${spec.staminaCost} ⚡** | 💰 รางวัลคนละ **${fmt(spec.goldMin)}–${fmt(spec.goldMax)} G** + **+${spec.xpReward} XP**${extraRewardHint}\n\n` +
          `${lobbyMemberBlock}` +
          (spec.isDeathEater || spec.isHallows
            ? `🔒 *สมาชิกทุกคนต้องผ่านหอคอยฮอกวอตส์ชั้น ${DE_UNLOCK_OLD_FLOOR} แล้วจึงจะกดเข้าร่วมได้*\n`
            : "") +
          "⏱️ *รอเพื่อนเข้าร่วม (กี่คนก็ได้!) แล้วให้หัวตี้กด **🚀 บุกดันเจี้ยน!** (หมดอายุใน 2 นาที)*"
      )
    )
    .setColor(spec.isHallows ? 0x1abc9c : spec.isDeathEater ? 0xc0392b : 0x2ecc71);

  if (useColumns) {
    const total = lines.length;
    const numCols = total <= 16 ? 2 : Math.ceil(total / 8);
    const perCol = Math.ceil(total / numCols);
    const fields = [];
    for (let start = 0; start < total; start += perCol) {
      const end = Math.min(total, start + perCol);
      fields.push({
        name: `⚔️ สมาชิก (${start + 1}–${end})`,
        value: lines.slice(start, end).join("\n").slice(0, 1020),
        inline: true,
      });
    }
    embed.addFields(fields);
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`dungeon:p:join:${party.id}`)
      .setLabel(`เข้าร่วมตี้ (⚡${spec.staminaCost})`)
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`dungeon:p:start:${party.id}`)
      .setLabel("บุกดันเจี้ยน!")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(party.members.length < PARTY_MIN_PLAYERS),
    new ButtonBuilder()
      .setCustomId(`dungeon:p:leave:${party.id}`)
      .setLabel("ออกจากตี้")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`dungeon:p:cancel:${party.id}`)
      .setLabel("ยุบตี้")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  return { content: "", embeds: [embed], components: [row] };
}

function buildPartyBattlePayload(party, logText = "") {
  const spec = party.spec;
  const cur = party.fighters[party.turnIndex];
  const headerLog = logText ? `${logText}\n\n` : "";

  const bossTitleTag = spec.isApexBoss
    ? party.bossTrueForm
      ? " [☠️ ร่างเทพอเวจีแท้จริง!!]"
      : " [👑☠️ มหาบอสอเวจี!!]"
    : spec.isAbyssBoss
      ? party.bossTrueForm
        ? " [🌌 ร่างแท้จริง!!]"
        : " [🌌 บอสอเวจี!!]"
      : `${spec.isBoss ? " [BOSS 🔥]" : ""}${spec.isNightmare ? " [โหมดนรก ×2 💀]" : ""}`;

  const memberFields = buildPartyMemberFields(party);
  const goodAliveAll = party.fighters.filter(
    (f) => f.hp > 0 && !f.mindControlled
  );
  const goodCanAct = goodAliveAll.filter((f) => (f.turnSkipped || 0) <= 0);
  const goodAliveCount =
    goodCanAct.length > 0 ? goodCanAct.length : goodAliveAll.length;
  const voteCount = party.curseBreakVotes?.size || 0;
  const ritualLine =
    voteCount > 0
      ? `\n🕯️ **พิธีปลดคำสาปจิตใจ:** ร่วมใจแล้ว **${voteCount}/${goodAliveCount} คน** *(ต้องกดครบทุกคนในรอบนี้ ไม่งั้นพิธีถูกยกเลิก!)*`
      : "";

  const embed = new EmbedBuilder()
    .setTitle(`👥 ตี้ ${spec.dungeonName || "🏰 หอคอย"} (${party.fighters.length} คน) ชั้น ${spec.floor}${bossTitleTag} — เทิร์นที่ ${party.turn}`)
    .setDescription(
      clampEmbedDesc(
        `${headerLog}` +
          `**${spec.enemyName}**${formatBossDebuffs(party)}\n` +
          `❤️ **${fmt(party.bossHp)}/${fmt(party.bossMaxHp)}** ${makeHpBar(party.bossHp, party.bossMaxHp, 8, "🟥")}${ritualLine}\n\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `## 🎯 ตาของ: <@${cur.id}> ⏳ (15 วิ!)\n` +
          `> **กดเลือกสกิล / ไอเทมที่ปุ่มด้านล่างเลย!**`,
        3800
      )
    )
    .addFields(memberFields)
    .setColor(spec.isHallows ? 0x1abc9c : spec.isBoss ? 0xe74c3c : 0x9b59b6)
    .setFooter({
      text: `🎯 คิวตอนนี้: ${cur.name || "ผู้เล่น"} • ตี้ ${party.fighters.length} คน • เทิร์นที่ ${party.turn} • หมดเวลา 15 วิ ยิงคาถาให้อัตโนมัติ`,
    });

  return {
    content: `# 🎯 ตาของ <@${cur.id}> !!\n⏳ *เลือกท่าโจมตีด้านล่างภายใน 15 วินาที*`,
    embeds: [embed],
    components: buildCombatButtons(
      cur,
      "dungeon:pact",
      party.id,
      party.fighters,
      party
    ),
  };
}

function clearPartyTimers(party) {
  if (party.lobbyTimeout) {
    clearTimeout(party.lobbyTimeout);
    party.lobbyTimeout = null;
  }
  if (party.turnTimeout) {
    clearTimeout(party.turnTimeout);
    party.turnTimeout = null;
  }
}

async function finishPartyDungeon(party, won, interaction = null, lastLogs = []) {
  clearPartyTimers(party);
  partyDungeons.delete(party.id);
  party.status = "finished";

  const spec = party.spec;
  const logHeader = lastLogs.length > 0 ? `${lastLogs.join("\n")}\n\n` : "";

  if (won) {
    const rewardLines = [];
    for (const f of party.fighters) {
      const rw = grantDungeonVictoryRewards(f.id, spec);
      const dropStr = rw.drops.length > 0 ? ` • ดรอป: ${rw.drops.join(", ")}` : "";
      const lvStr = rw.leveledUp > 0 ? ` 🎉 **Lv.${rw.newLevel}!**` : "";
      const deUnlockStr = rw.unlockedDeathEaterNow
        ? " 🔓**ปลดล็อกป้อมผู้เสพฯ & เครื่องรางยมทูต!**"
        : "";
      rewardLines.push(
        `• <@${f.id}>: **+${fmt(rw.gold)} G** • **+${rw.xp} XP**${lvStr}${deUnlockStr}${dropStr}`
      );
    }

    const embed = new EmbedBuilder()
      .setTitle(
        spec.isBoss
          ? `🏆🔥 ตี้พิชิตบอส ${spec.dungeonName || ""} ชั้น ${spec.floor} สำเร็จ!! (${spec.enemyName})`
          : `🏆 ตี้เคลียร์ ${spec.dungeonName || "ดันเจี้ยน"} ชั้น ${spec.floor} สำเร็จ!`
      )
      .setDescription(
        clampEmbedDesc(
          `${logHeader}🎉 ทุกคนในตี้ (${party.fighters.length} คน) ได้รับรางวัลและปลดล็อกชั้นถัดไปเรียบร้อย!\n\n` +
            `${rewardLines.join("\n")}`
        )
      )
      .setColor(0x2ecc71);

    const payload = { content: "", embeds: [embed], components: [] };
    if (interaction && !interaction.replied && !interaction.deferred) {
      await interaction.update(payload).catch(async () => {
        await party.message?.edit(payload).catch(() => {});
      });
    } else {
      await party.message?.edit(payload).catch(() => {});
    }
  } else {
    const memberIds = party.fighters.map((f) => f.id);
    const deathLines = party.fighters.map((f) => {
      const cause =
        f.deathCause ||
        (f.mindControlled
          ? "🧠 ถูกบอสครอบงำอยู่ฝั่งบอสจนทีมพ่ายแพ้"
          : `👹 โดน ${spec.enemyName} โจมตีจนหมดสติ`);
      return `• <@${f.id}> — ${cause}`;
    });
    const failLines = memberIds.map((uid) => {
      const c = grantConsolationXp(uid, spec);
      return `• <@${uid}> ได้ EXP ปลอบใจ **+${c.consolationXp} XP**`;
    });

    const tierEmoji =
      spec.hospitalSeverity === "heavy"
        ? "🚑"
        : spec.hospitalSeverity === "medium"
        ? "🤕"
        : "🩹";
    const tierLabel =
      spec.hospitalSeverity === "heavy"
        ? "บาดเจ็บหนัก (โคม่า)"
        : spec.hospitalSeverity === "medium"
        ? "บาดเจ็บกลาง"
        : "บาดเจ็บเบา";

    const embed = new EmbedBuilder()
      .setTitle(`💀 ตี้พ่ายแพ้ที่ ${spec.dungeonName || "ดันเจี้ยน"} ชั้น ${spec.floor}!`)
      .setDescription(
        clampEmbedDesc(
          `${logHeader}☠️ **สาเหตุการตายของสมาชิก:**\n${deathLines.join("\n")}\n\n` +
            `${tierEmoji} ทุกคนในตี้ (${party.fighters.length} คน) **${tierLabel}** ถูกหามส่ง **🏥 ห้องพยาบาลฮอกวอตส์** พักฟื้น **${spec.hospitalMinutes} นาที** *(ค่ารักษาด่วนคนละ **${fmt(spec.hospitalCost)} G**)*\n\n` +
            `${failLines.join("\n")}`
        )
      )
      .setColor(0xe74c3c);

    // ตอบกลับ interaction ก่อนทันที (กันหมดเวลา 3 วิของ Discord) แล้วค่อยโพสต์แจ้งห้องพยาบาล
    const payload = { content: "", embeds: [embed], components: [] };
    if (interaction && !interaction.replied && !interaction.deferred) {
      await interaction.update(payload).catch(async () => {
        await party.message?.edit(payload).catch(() => {});
      });
    } else {
      await party.message?.edit(payload).catch(() => {});
    }

    const sendIds = [];
    const savedByCharm = [];
    const eco = loadEconomy();
    for (const uid of memberIds) {
      const eu = getEconomyUser(eco, uid);
      if (eu.buffs?.merlinCharm) {
        delete eu.buffs.merlinCharm;
        savedByCharm.push(uid);
      } else {
        sendIds.push(uid);
      }
    }
    if (savedByCharm.length > 0) saveEconomy(eco);

    if (sendIds.length > 0) {
      await sendToHospital(party.client, sendIds, {
        severity: spec.hospitalSeverity,
        minutes: spec.hospitalMinutes,
        healCost: spec.hospitalCost,
        reason: `แพ้ ${spec.enemyName} ที่ดันเจี้ยนชั้น ${spec.floor}`,
        guildId: party.guildId || party.message?.guildId || null,
      });
    }
  }

  if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
}

function schedulePartyTurnTimeout(party) {
  if (party.turnTimeout) clearTimeout(party.turnTimeout);
  const expectedTurn = party.turn;
  const expectedIdx = party.turnIndex;

  party.turnTimeout = setTimeout(async () => {
    const live = partyDungeons.get(party.id);
    if (
      !live ||
      live.status !== "playing" ||
      live.turn !== expectedTurn ||
      live.turnIndex !== expectedIdx
    ) {
      return;
    }
    const cur = live.fighters[expectedIdx];
    if (!cur || cur.hp <= 0 || cur.mindControlled) return;

    const logs = [];
    if (live.curseBreakVotes?.size > 0) {
      live.curseBreakVotes.clear();
      logs.push("⚠️ **พิธีปลดคำสาปจิตใจถูกยกเลิก!** เพราะหมดเวลารอและระบบยิงคาถาอัตโนมัติแทน");
    }
    const moveRes = applyPlayerMove(cur, live, "attack", live.fighters);
    logs.push(
      `⏱️ <@${cur.id}> หมดเวลา (15 วิ) — ระบบยิงคาถาให้อัตโนมัติ`,
      ...moveRes.logs
    );
    await advancePartyTurn(live, null, logs);
  }, PARTY_TURN_TIMEOUT_MS);
  party.turnTimeout.unref?.();
}

// หาผู้เล่นฝั่งดีคนถัดไปที่พร้อมออกท่า (ถ้าใครโดนบอสขัดเทิร์น -> ข้ามคิวทันทีและติดกันโดนซ้ำ 1 เทิร์น!)
function findNextActingPlayerIndex(party, startIndex, logs) {
  for (let i = startIndex; i < party.fighters.length; i++) {
    const f = party.fighters[i];
    if (!f || f.hp <= 0 || f.mindControlled) continue;
    if ((f.turnSkipped || 0) > 0) {
      f.turnSkipped -= 1;
      f.skipImmune = 1;
      logs.push(
        `💫 **${f.name}** ถูกบอส **ขัดเทิร์น!!** เสียจังหวะข้ามคิวในรอบนี้ทันที!`
      );
      continue;
    }
    return i;
  }
  return -1;
}

async function advancePartyTurn(
  party,
  interaction = null,
  logs = [],
  { forceBossTurn = false } = {}
) {
  if (party.bossHp <= 0) {
    await finishPartyDungeon(party, true, interaction, logs);
    return;
  }
  if (!party.fighters.some((f) => f.hp > 0 && !f.mindControlled)) {
    await finishPartyDungeon(party, false, interaction, logs);
    return;
  }

  // หาคนถัดไปฝั่งผู้เล่นที่ยังมีชีวิต ไม่ถูกครอบงำ และไม่โดนขัดเทิร์นในรอบนี้
  let nextIdx = forceBossTurn
    ? -1
    : findNextActingPlayerIndex(party, party.turnIndex + 1, logs);

  // ถ้าครบทุกคนในฝั่งผู้เล่นแล้ว (หรือทั้งทีมกด 🕯️ ปลดคำสาปจิตใจจบเทิร์นทันที) -> บอสโจมตี + ขึ้นเทิร์นใหม่!
  if (forceBossTurn || nextIdx === -1) {
    party.curseBreakVotes?.clear();
    const bossLogs = applyBossTurn(party, party.fighters);
    logs.push(...bossLogs);

    if (party.bossHp <= 0) {
      await finishPartyDungeon(party, true, interaction, logs);
      return;
    }
    const anyGoodAlive = party.fighters.some(
      (f) => f.hp > 0 && !f.mindControlled
    );
    if (!anyGoodAlive) {
      await finishPartyDungeon(party, false, interaction, logs);
      return;
    }

    party.turn += 1;
    nextIdx = findNextActingPlayerIndex(party, 0, logs);

    // กรณีผู้รอดชีวิตเหลือคนเดียวแล้วโดนขัดเทิร์น -> บอสฉวยโอกาสฟาดซ้ำ 1 ที (×0.75) แล้วคืนคิวให้เล่นต่อ (ไม่ค้าง!)
    if (nextIdx === -1) {
      const lone = party.fighters.find((f) => f.hp > 0 && !f.mindControlled);
      if (lone) {
        let followDmg = Math.round(
          randInt(party.spec.minDmg, party.spec.maxDmg) * 0.75
        );
        if (lone.shield) {
          followDmg = Math.max(1, Math.round(followDmg * 0.45));
          lone.shield = false;
        }
        if (lone.armorReduce > 0) {
          followDmg = Math.max(1, Math.round(followDmg * (1 - lone.armorReduce)));
        }
        lone.hp = Math.max(0, lone.hp - followDmg);
        recordDeathIfKo(
          lone,
          `⚡ โดน ${party.spec.enemyName} ฟาดซ้ำตอนติดขัดเทิร์น`
        );
        logs.push(
          `⚡ **${party.spec.enemyName}** ฉวยจังหวะที่ **${lone.name}** โดนขัดเทิร์นฟาดซ้ำ **-${fmt(followDmg)} HP**!${lone.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
        );
      }
      if (!party.fighters.some((f) => f.hp > 0 && !f.mindControlled)) {
        await finishPartyDungeon(party, false, interaction, logs);
        return;
      }
      nextIdx = party.fighters.findIndex((f) => f.hp > 0 && !f.mindControlled);
    }
  }

  party.turnIndex = nextIdx;
  const payload = buildPartyBattlePayload(party, logs.join("\n"));
  if (interaction && !interaction.replied && !interaction.deferred) {
    await interaction.update(payload).catch(async () => {
      await party.message?.edit(payload).catch(() => {});
    });
  } else {
    await party.message?.edit(payload).catch(() => {});
  }
  schedulePartyTurnTimeout(party);
}

async function createPartyDungeonLobby(interaction, floor, dungeonKey = "hogwarts") {
  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  const dKey = normalizeDungeonKey(dungeonKey);
  if (dKey === "deatheater" || dKey === "hallows") {
    const rUser = getRpgUser(loadRpgStats(), userId);
    if (!hasUnlockedDeathEaterDungeon(rUser)) {
      const targetName =
        dKey === "hallows"
          ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
          : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
      return interaction.update({
        content: getDeathEaterLockMessage(rUser, targetName),
        embeds: [],
        components: [],
      });
    }
  }

  if (isUserInAnyDungeonParty(userId)) {
    return interaction.update({
      content: "⚠️ มึงอยู่ในตี้ลงดันเจี้ยนอื่นอยู่แล้วเพื่อน ออกจากตี้เดิมก่อนหรือกดปุ่มด้านล่างเพื่อล้างค้างได้เลย!",
      embeds: [],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("dungeon:unstick")
            .setLabel("ล้างตี้ค้าง / ออกจากตี้เดิม")
            .setEmoji("🔧")
            .setStyle(ButtonStyle.Danger)
        ),
      ],
    });
  }

  const spec = getFloorSpec(floor, dKey);
  const energyCheck = checkEnergyEnough(userId, spec.staminaCost);
  if (!energyCheck.ok) {
    const low = buildLowEnergyReply(energyCheck);
    return interaction.update({
      content: low.content,
      embeds: [],
      components: low.components,
    });
  }

  const partyId = `${Date.now()}_${partySeq++}`;
  const party = {
    id: partyId,
    hostId: userId,
    spec,
    status: "lobby",
    members: [{ id: userId, name: displayName }],
    fighters: [],
    bossHp: spec.baseHp,
    bossMaxHp: spec.baseHp,
    bossBurn: 0,
    bossBleed: 0,
    bossPoison: 0,
    bossVulnerable: 0,
    bossConfuse: 0,
    bossStun: 0,
    bossWeaken: 0,
    bossEnraged: false,
    bossShield: 0,
    bossReflect: 0,
    bossSkillReflect: 0,
    bossRevived: false,
    bossTrueForm: false,
    curseBreakVotes: new Set(),
    turn: 1,
    turnIndex: 0,
    channelId: interaction.channelId,
    guildId: interaction.guildId || null,
    client: interaction.client,
    message: null,
    lobbyTimeout: null,
    turnTimeout: null,
  };

  await interaction.update({
    content: `✅ เปิดตี้ลงดันเจี้ยน **ชั้น ${spec.floor}** ในห้องแล้ว!`,
    embeds: [],
    components: [],
  });

  const sent = await interaction.channel?.send(buildPartyLobbyPayload(party));
  if (!sent) return;
  party.message = sent;
  party.channelId = sent.channelId;

  party.lobbyTimeout = setTimeout(async () => {
    const live = partyDungeons.get(partyId);
    if (!live || live.status !== "lobby") return;
    partyDungeons.delete(partyId);
    await sent
      .edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("⌛ ตี้ลงดันเจี้ยนหมดเวลา")
            .setDescription(`ไม่มีใครกดเริ่มบุกภายใน 2 นาที ปิดตี้ของ <@${live.hostId}> แล้ว`)
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
    if (onDungeonPublicEvent) onDungeonPublicEvent(sent.channelId);
  }, PARTY_LOBBY_TTL_MS);
  party.lobbyTimeout.unref?.();

  partyDungeons.set(partyId, party);
}

// ล้างรอบค้างเฉพาะผู้เล่น 1 คน (Solo + เอาออกจาก Party ที่ค้าง)
async function unstickUserDungeon(userId) {
  let clearedSolo = false;
  if (activeSoloRuns.delete(userId)) clearedSolo = true;

  let clearedParty = false;
  for (const [partyId, party] of [...partyDungeons.entries()]) {
    const idx = party.members.findIndex((m) => m.id === userId);
    if (idx === -1) continue;
    clearedParty = true;
    party.members.splice(idx, 1);
    if (party.status === "lobby") {
      if (party.members.length === 0) {
        clearPartyTimers(party);
        partyDungeons.delete(partyId);
        await party.message?.edit({ components: [] }).catch(() => {});
        if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
      } else {
        if (party.hostId === userId) party.hostId = party.members[0].id;
        await party.message?.edit(buildPartyLobbyPayload(party)).catch(() => {});
      }
    } else if (party.status === "playing") {
      const f = party.fighters.find((x) => x.id === userId);
      if (f) f.hp = 0;
      const anyAlive = party.fighters.some((x) => x.hp > 0);
      if (!anyAlive) {
        clearPartyTimers(party);
        partyDungeons.delete(partyId);
        await party.message?.edit({ components: [] }).catch(() => {});
        if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
      }
    }
  }
  return { clearedSolo, clearedParty };
}

// ล้างดันเจี้ยนที่ค้างทั้งหมดในหน่วยความจำ (สำหรับคำสั่งแอดมิน !dungeon fix / !ดัน รีเฟรช)
async function resetAllActiveDungeons() {
  const soloCount = activeSoloRuns.size;
  const partyCount = partyDungeons.size;
  activeSoloRuns.clear();
  for (const party of partyDungeons.values()) {
    clearPartyTimers(party);
    await party.message
      ?.edit({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🔧 รีเฟรชห้องดันเจี้ยนแล้ว")
            .setDescription("แอดมินล้างตี้ค้างและรีเฟรชระบบดันเจี้ยนแล้ว เปิดลงใหม่ได้เลย!")
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  partyDungeons.clear();
  return { soloCount, partyCount };
}

// ===== คำสั่งพิมพ์ !dungeon / !ดันเจี้ยน =====
async function handleDungeonCommand(message) {
  const args = message.content.trim().split(/\s+/).slice(1);
  const sub = (args[0] || "").toLowerCase();

  if (
    sub === "fix" ||
    sub === "reset" ||
    sub === "refresh" ||
    sub === "รีเฟรช" ||
    sub === "แก้ค้าง" ||
    sub === "ล้างค้าง"
  ) {
    const isAdmin =
      message.guild?.ownerId === message.author.id ||
      message.member?.permissions?.has?.("Administrator");

    if (sub === "fix" || (isAdmin && (sub === "refresh" || sub === "รีเฟรช" || sub === "reset"))) {
      const res = await resetAllActiveDungeons();
      await message.reply(
        `🔧 รีเฟรชระบบดันเจี้ยนเรียบร้อย! *(ล้างเดี่ยวค้าง ${res.soloCount} รอบ • ล้างตี้ค้าง ${res.partyCount} ตี้)* — ส่งแผงใหม่ให้ด้านล่างแล้ว!`
      );
      await message.channel.send(buildDungeonPanelPayload());
      return;
    }

    const res = await unstickUserDungeon(message.author.id);
    return message.reply(
      res.clearedSolo || res.clearedParty
        ? "🔧 ล้างรอบดันเจี้ยน/ตี้ที่ค้างของคุณเรียบร้อยแล้ว! ลองกดปุ่มลุยใหม่อีกรอบได้เลยครับ"
        : "✅ ไม่พบรอบดันเจี้ยนที่ค้างอยู่ของคุณครับ *(ถ้ากดปุ่มไม่ได้ ลองเช็กว่าติดคุกหรือบาดเจ็บอยู่ห้องพยาบาลมั้ย หรือพิมพ์ `!menu` เพื่อเรียกแผงใหม่)*"
    );
  }

  return message.reply(buildDungeonPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของระบบดันเจี้ยน =====
async function handleDungeonInteraction(interaction) {
  if (!interaction.customId?.startsWith("dungeon:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // Select menus (Zone -> Floor)
  if (interaction.isStringSelectMenu()) {
    const parts = interaction.customId.split(":");
    if (parts[1] === "zone_select") {
      const mode = parts[2];
      const dKey = normalizeDungeonKey(parts[3]);
      const zoneIdx = parseInt(interaction.values[0], 10);
      await interaction.update(buildFloorPickerPayload(userId, mode, zoneIdx, dKey));
      return true;
    }
    if (parts[1] === "floor_select") {
      const mode = parts[2];
      const dKey = normalizeDungeonKey(parts[3]);
      const floor = parseInt(interaction.values[0], 10);
      if (mode === "party") {
        await createPartyDungeonLobby(interaction, floor, dKey);
      } else {
        await startSoloDungeon(interaction, floor, { isUpdate: true, dungeonKey: dKey });
      }
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  if (action === "pick_dungeon") {
    const actionMode = parts[2] || "solo_pick";
    const payload = buildDungeonChooserPayload(userId, actionMode);
    if (isFromEphemeral) {
      await interaction.update(payload);
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "unstick") {
    await unstickUserDungeon(userId);
    await interaction.update({
      content: "🔧 ล้างตี้/รอบดันเจี้ยนที่ค้างของคุณเรียบร้อยแล้ว! กลับไปกดปุ่มลุยใหม่จากแผงได้เลยครับ",
      embeds: [],
      components: [],
    });
    return true;
  }

  if (action === "profile") {
    await interaction.reply({
      embeds: [buildDungeonProfileEmbed(userId, displayName)],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "leaderboard") {
    await interaction.reply({
      embeds: [buildDungeonLeaderboardEmbed()],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "solo") {
    const sub = parts[2];
    if (sub === "highest" || sub === "highest_ok") {
      const dKey = normalizeDungeonKey(parts[3]);
      const rpgStats = loadRpgStats();
      const rUser = getRpgUser(rpgStats, userId);
      if ((dKey === "deatheater" || dKey === "hallows") && !hasUnlockedDeathEaterDungeon(rUser)) {
        const targetName =
          dKey === "hallows"
            ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
            : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
        const lockMsg = {
          content: getDeathEaterLockMessage(rUser, targetName),
          embeds: [],
          components: [],
        };
        if (isFromEphemeral) {
          await interaction.update(lockMsg);
        } else {
          await interaction.reply({ ...lockMsg, flags: MessageFlags.Ephemeral });
        }
        return true;
      }
      // ⚠️ แจ้ง Alert แนะนำให้เล่นเป็นทีมก่อนเข้า ⚯ ดันเจี้ยนเครื่องรางยมทูตแบบเดี่ยว!
      if (dKey === "hallows" && sub === "highest") {
        const alertPayload = buildHallowsTeamAlertPayload("highest", rUser);
        if (isFromEphemeral) {
          await interaction.update(alertPayload);
        } else {
          await interaction.reply({ ...alertPayload, flags: MessageFlags.Ephemeral });
        }
        return true;
      }
      const targetFloor =
        dKey === "hallows"
          ? rUser.hlMaxFloor || 1
          : dKey === "deatheater"
            ? rUser.deMaxFloor || 1
            : rUser.maxFloor || 1;
      await startSoloDungeon(interaction, targetFloor, {
        isUpdate: isFromEphemeral,
        dungeonKey: dKey,
      });
      return true;
    }
    if (sub === "pick" || sub === "pick_ok") {
      const dKey = normalizeDungeonKey(parts[3]);
      const rUser = getRpgUser(loadRpgStats(), userId);
      if ((dKey === "deatheater" || dKey === "hallows") && !hasUnlockedDeathEaterDungeon(rUser)) {
        const targetName =
          dKey === "hallows"
            ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
            : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
        const lockMsg = {
          content: getDeathEaterLockMessage(rUser, targetName),
          embeds: [],
          components: [],
        };
        if (isFromEphemeral) {
          await interaction.update(lockMsg);
        } else {
          await interaction.reply({ ...lockMsg, flags: MessageFlags.Ephemeral });
        }
        return true;
      }
      // ⚠️ แจ้ง Alert แนะนำให้เล่นเป็นทีมก่อนเข้า ⚯ ดันเจี้ยนเครื่องรางยมทูตแบบเดี่ยว!
      if (dKey === "hallows" && sub === "pick") {
        const alertPayload = buildHallowsTeamAlertPayload("pick", rUser);
        if (isFromEphemeral) {
          await interaction.update(alertPayload);
        } else {
          await interaction.reply({ ...alertPayload, flags: MessageFlags.Ephemeral });
        }
        return true;
      }
      const zPayload = buildZonePickerPayload(userId, "solo", dKey);
      if (isFromEphemeral) {
        await interaction.update(zPayload);
      } else {
        await interaction.reply({ ...zPayload, flags: MessageFlags.Ephemeral });
      }
      return true;
    }
    if (sub === "again") {
      const floor = parseInt(parts[3], 10) || 1;
      const dKey = normalizeDungeonKey(parts[4]);
      await startSoloDungeon(interaction, floor, { isUpdate: true, dungeonKey: dKey });
      return true;
    }
    return false;
  }

  if (action === "party" && parts[2] === "pick") {
    const dKey = normalizeDungeonKey(parts[3]);
    const rUser = getRpgUser(loadRpgStats(), userId);
    if ((dKey === "deatheater" || dKey === "hallows") && !hasUnlockedDeathEaterDungeon(rUser)) {
      const targetName =
        dKey === "hallows"
          ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
          : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
      const lockMsg = {
        content: getDeathEaterLockMessage(rUser, targetName),
        embeds: [],
        components: [],
      };
      if (isFromEphemeral) {
        await interaction.update(lockMsg);
      } else {
        await interaction.reply({ ...lockMsg, flags: MessageFlags.Ephemeral });
      }
      return true;
    }
    const zPayload = buildZonePickerPayload(userId, "party", dKey);
    if (isFromEphemeral) {
      await interaction.update(zPayload);
    } else {
      await interaction.reply({ ...zPayload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  // ===== Solo Combat Actions =====
  if (action === "sact") {
    const move = parts[2];
    const run = activeSoloRuns.get(userId);
    if (!run) {
      await interaction.update({
        content: "⌛ ดันเจี้ยนรอบนี้จบไปแล้วเพื่อน กดลงใหม่จากแผงได้เลย",
        embeds: [],
        components: [],
      });
      return true;
    }

    if (move === "flee") {
      activeSoloRuns.delete(userId);
      await interaction.update({
        content: "🏃 ถอยหนีออกจากดันเจี้ยนอย่างปลอดภัย! *(ไม่บาดเจ็บเข้าห้องพยาบาล แต่ไม่ได้รับรางวัล)*",
        embeds: [],
        components: [],
      });
      return true;
    }

    const logs = [];
    let freeAction = false;
    if (move === "break_mind_curse") {
      if (!run.soloMindShadow) {
        await interaction.reply({
          content: "✅ ตอนนี้ไม่มีเงาจิตใจถูกดึงไปฝั่งบอสแล้วเพื่อน!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (Math.random() < MIND_CURSE_BREAK_SUCCESS_CHANCE) {
        run.soloMindShadow = false;
        run.fighter.mindImmune = 2;
        logs.push(
          `🕯️✨ **ปลดคำสาปจิตใจสำเร็จ!! (65%)** คุณดึงจิตกลับคืนร่างและสลายเงาจิตใจได้สำเร็จ! *(กันครอบงำ 2 เทิร์น • เสียเทิร์นเข้าตาบอส!)*`
        );
      } else {
        logs.push(
          `🕯️💔 **ปลดคำสาปจิตใจล้มเหลว!! (35%)** เงาจิตใจยังคงอยู่ และเสียเทิร์นเข้าตาบอสทันที!`
        );
      }
    } else {
      const moveRes = applyPlayerMove(run.fighter, run, move);
      if (!moveRes.ok) {
        await interaction.reply({
          content: moveRes.error,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      logs.push(...moveRes.logs);
      freeAction = Boolean(moveRes.freeAction);
    }

    if (!freeAction && run.bossHp > 0 && run.fighter.hp > 0) {
      logs.push(...applyBossTurn(run, [run.fighter]));
      run.turn += 1;

      // 💫 โหมดเดี่ยวดันเจี้ยนใหม่: ถ้าบอสขัดเทิร์นผู้เล่น -> เสียจังหวะ 1 รอบและบอสฉวยโอกาสฟาดซ้ำทันที!
      if (
        run.bossHp > 0 &&
        run.fighter.hp > 0 &&
        (run.fighter.turnSkipped || 0) > 0
      ) {
        run.fighter.turnSkipped -= 1;
        run.fighter.skipImmune = 1;
        let followDmg = Math.round(
          randInt(run.spec.minDmg, run.spec.maxDmg) * 0.75
        );
        if (run.fighter.shield) {
          followDmg = Math.max(1, Math.round(followDmg * 0.45));
          run.fighter.shield = false;
        }
        if (run.fighter.armorReduce > 0) {
          followDmg = Math.max(
            1,
            Math.round(followDmg * (1 - run.fighter.armorReduce))
          );
        }
        run.fighter.hp = Math.max(0, run.fighter.hp - followDmg);
        recordDeathIfKo(
          run.fighter,
          `⚡ โดน ${run.spec.enemyName} ฟาดซ้ำตอนติดขัดเทิร์น`
        );
        logs.push(
          `💫 **${run.fighter.name}** ถูกบอส **ขัดเทิร์น!!** เสียจังหวะขยับตัวไม่ได้ 1 รอบ — **${run.spec.enemyName}** ฉวยโอกาสฟาดซ้ำทันที **-${fmt(followDmg)} HP**!${run.fighter.hp <= 0 ? " 💀 *(หมดสติ!)*" : ""}`
        );
      }
    }

    // ชนะ!
    if (run.bossHp <= 0) {
      activeSoloRuns.delete(userId);
      const rw = grantDungeonVictoryRewards(userId, run.spec);
      const dropLine =
        rw.drops.length > 0 ? `\n🎁 **ของดรอป:** ${rw.drops.join(" • ")}` : "";
      const lvLine =
        rw.leveledUp > 0
          ? `\n🎉 **LEVEL UP!! Lv.${rw.newLevel}** *(Max HP +${rw.leveledUp * 10} • ดาเมจ +${rw.leveledUp * 2} • ฟื้นสเตมิน่าเต็ม 100%!)*`
          : "";
      const unlockLine = rw.unlockedNext
        ? `\n🔓 **ปลดล็อก ${run.spec.dungeonName || "หอคอย"} ชั้น ${rw.nextFloor} แล้ว!**`
        : "";
      const deUnlockLine = rw.unlockedDeathEaterNow
        ? `\n🔓 **ปลดล็อกดันเจี้ยนใหม่: ☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น) & ⚯ เครื่องรางยมทูต (30 ชั้น) เรียบร้อยแล้ว!!**`
        : "";

      const dMaxFloor = run.spec.maxFloor || MAX_FLOOR;
      const dKey = run.spec.dungeonKey || "hogwarts";
      const nextTargetFloor = Math.min(dMaxFloor, run.spec.floor + 1);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`dungeon:solo:again:${nextTargetFloor}:${dKey}`)
          .setLabel(
            run.spec.floor < dMaxFloor
              ? `ลุยชั้น ${nextTargetFloor} ต่อเลย!`
              : `ฟาร์มชั้น ${dMaxFloor} ต่อ!`
          )
          .setEmoji(run.spec.isHallows ? "🕯️" : run.spec.isDeathEater ? "☠️" : "⚔️")
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId("dungeon:profile")
          .setLabel("ดูโปรไฟล์")
          .setEmoji("🧙")
          .setStyle(ButtonStyle.Secondary)
      );

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(
              run.spec.isBoss
                ? `🏆🔥 พิชิตบอส ${run.spec.dungeonName || ""} ชั้น ${run.spec.floor} สำเร็จ!! (${run.spec.enemyName})`
                : `🏆 เคลียร์ ${run.spec.dungeonName || "ดันเจี้ยน"} ชั้น ${run.spec.floor} สำเร็จ!`
            )
            .setDescription(
              `${logs.join("\n")}\n\n` +
                `💰 เงินรางวัล: **+${fmt(rw.gold)} G** *(รวม ${fmt(rw.newBalance)} G)*\n` +
                `⭐ ประสบการณ์: **+${rw.xp} XP**${dropLine}${lvLine}${unlockLine}${deUnlockLine}`
            )
            .setColor(0x2ecc71),
        ],
        components: [row],
      });

      // ประกาศอวดทั้งห้องเมื่อปราบบอสใหญ่!
      if (run.spec.isBoss && (run.spec.isDeathEater || run.spec.isHallows || run.spec.floor >= 10)) {
        await interaction.channel
          ?.send(
            `🏰🔥 **ผู้กล้าปราบบอส!!** <@${userId}> ลุยเดี่ยวพิชิต **${run.spec.enemyName}** (${run.spec.dungeonName || "หอคอย"} ชั้น ${run.spec.floor}) สำเร็จ!!`
          )
          .catch(() => {});
        if (onDungeonPublicEvent) onDungeonPublicEvent(interaction.channelId);
      }
      return true;
    }

    // 🪶 ชุบชีวิตอัตโนมัติใน Solo ด้วย ขนนกฟีนิกซ์ชุบชีวิต!
    if (run.fighter.hp <= 0) {
      const ecoRev = loadEconomy();
      const euRev = getEconomyUser(ecoRev, userId);
      if ((euRev.inventory?.phoenix_feather || 0) > 0) {
        euRev.inventory.phoenix_feather -= 1;
        if (euRev.inventory.phoenix_feather <= 0) delete euRev.inventory.phoenix_feather;
        saveEconomy(ecoRev);
        run.fighter.hp = Math.max(1, Math.round(run.fighter.maxHp * 0.5));
        run.fighter.mp = Math.min(run.fighter.maxMp, run.fighter.mp + 50);
        run.fighter.deathCause = null;
        logs.push(
          `🪶✨ **ขนนกฟีนิกซ์ชุบชีวิตทำงานอัตโนมัติ!!** เปลวเพลิงสีทองคืนชีพให้ **${run.fighter.name}** กลับมาสู้ต่อด้วย **${run.fighter.hp}/${run.fighter.maxHp} HP**!`
        );
      }
    }

    // แพ้! -> ตอบกลับ interaction ทันที (กันหมดเวลา 3 วิของ Discord) แล้วค่อยส่งเข้าห้องพยาบาล
    if (run.fighter.hp <= 0) {
      activeSoloRuns.delete(userId);
      const c = grantConsolationXp(userId, run.spec);

      const ecoCharm = loadEconomy();
      const euCharm = getEconomyUser(ecoCharm, userId);
      const savedByMerlin = Boolean(euCharm.buffs?.merlinCharm);
      if (savedByMerlin) {
        delete euCharm.buffs.merlinCharm;
        saveEconomy(ecoCharm);
        await interaction.update({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setTitle(`🛡️ รอดพ้นห้องพยาบาล! (ยันต์คุ้มครองเมอร์ลินทำงาน!)`)
              .setDescription(
                `${logs.join("\n")}\n\n` +
                  `🛡️ **ยันต์คุ้มครองเมอร์ลิน** แตกสลายเพื่อพาคุณวาร์ปหนีออกจากดันเจี้ยนชั้น ${run.spec.floor} อย่างปลอดภัย! *(ไม่บาดเจ็บและไม่ต้องจ่ายค่ารักษา **${fmt(run.spec.hospitalCost)} G**!)*\n` +
                  `⭐ ได้ EXP ปลอบใจ: **+${c.consolationXp} XP**`
              )
              .setColor(0x3498db),
          ],
          components: [],
        });
        return true;
      }
      const tierEmoji =
        run.spec.hospitalSeverity === "heavy"
          ? "🚑"
          : run.spec.hospitalSeverity === "medium"
          ? "🤕"
          : "🩹";
      const tierLabel =
        run.spec.hospitalSeverity === "heavy"
          ? "บาดเจ็บหนัก (โคม่า)"
          : run.spec.hospitalSeverity === "medium"
          ? "บาดเจ็บกลาง"
          : "บาดเจ็บเบา";
      const potHint =
        run.spec.hospitalSeverity === "heavy"
          ? " *(❌ บาดเจ็บหนัก น้ำยาเอาไม่อยู่ ต้องจ่ายเงินรักษาหรือรอครบเวลา!)*"
          : run.spec.hospitalSeverity === "medium"
          ? " *(หรือใช้ 🧪 น้ำยาฟื้นฟู 2 ขวดฟรี!)*"
          : " *(หรือใช้ 🧪 น้ำยาฟื้นฟู 1 ขวดฟรี!)*";

      const soloDeathCause =
        run.fighter.deathCause ||
        `👹 โดน ${run.spec.enemyName} โจมตีจนหมดสติ`;

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(`💀 พ่ายแพ้ที่ ${run.spec.dungeonName || "ดันเจี้ยน"} ชั้น ${run.spec.floor}!`)
            .setDescription(
              `${logs.join("\n")}\n\n` +
                `☠️ **สาเหตุการตาย:** **${soloDeathCause}**\n\n` +
                `${tierEmoji} คุณ **${tierLabel}** และถูกหามส่ง **🏥 ห้องพยาบาลฮอกวอตส์**!\n` +
                `⏳ พักฟื้น: **${run.spec.hospitalMinutes} นาที** • 💊 ค่ารักษาด่วน: **${fmt(run.spec.hospitalCost)} G**${potHint}\n` +
                `⭐ ได้ EXP ปลอบใจ: **+${c.consolationXp} XP**`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await sendToHospital(interaction.client, [userId], {
        severity: run.spec.hospitalSeverity,
        minutes: run.spec.hospitalMinutes,
        healCost: run.spec.hospitalCost,
        reason: `แพ้ ${run.spec.enemyName} ที่ชั้น ${run.spec.floor} (${soloDeathCause.replace(/[*_`]/g, "")})`,
        guildId: interaction.guildId || null,
      });
      return true;
    }

    await interaction.update(buildSoloBattlePayload(run, logs.join("\n")));
    return true;
  }

  // ===== Party Lobby Actions (join / leave / cancel / start) =====
  if (action === "p") {
    const sub = parts[2];
    const partyId = parts[3];
    const party = partyDungeons.get(partyId);
    if (!party) {
      await interaction.reply({
        content: "⌛ ตี้นี้ลุยไปแล้วหรือหมดเวลาแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (sub === "join") {
      if (party.status !== "lobby") {
        await interaction.reply({
          content: "⌛ ตี้นี้เริ่มบุกไปแล้วหรือปิดไปแล้วเพื่อน เปิดตี้ใหม่จากแผงได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (party.members.some((m) => m.id === userId)) {
        await interaction.reply({
          content: "⚔️ มึงอยู่ในตี้นี้อยู่แล้วเพื่อน รอหัวตี้กดลุยได้เลย",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (isUserInAnyDungeonParty(userId)) {
        await interaction.reply({
          content: "⚠️ มึงอยู่ในตี้อื่นอยู่แล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (party.spec?.isDeathEater || party.spec?.isHallows) {
        const joinerRpg = getRpgUser(loadRpgStats(), userId);
        if (!hasUnlockedDeathEaterDungeon(joinerRpg)) {
          const targetName = party.spec?.isHallows
            ? "⚯ เครื่องรางยมทูต (30 ชั้น)"
            : "☠️ ป้อมปราการผู้เสพความตาย (50 ชั้น)";
          await interaction.reply({
            content: getDeathEaterLockMessage(joinerRpg, targetName),
            flags: MessageFlags.Ephemeral,
          });
          return true;
        }
      }
      const energyCheck = checkEnergyEnough(userId, party.spec.staminaCost);
      if (!energyCheck.ok) {
        await interaction.reply(buildLowEnergyReply(energyCheck));
        return true;
      }

      party.members.push({ id: userId, name: displayName });
      await interaction.update(buildPartyLobbyPayload(party));
      return true;
    }

    if (sub === "leave") {
      if (party.status !== "lobby") {
        await interaction.reply({
          content: "⌛ ตี้นี้เริ่มบุกไปแล้วหรือปิดไปแล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const idx = party.members.findIndex((m) => m.id === userId);
      if (idx === -1) {
        await interaction.reply({
          content: "❓ มึงไม่ได้อยู่ในตี้นี้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      party.members.splice(idx, 1);
      if (party.members.length === 0) {
        clearPartyTimers(party);
        partyDungeons.delete(partyId);
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ยุบตี้ลงดันเจี้ยนแล้ว")
              .setDescription("สมาชิกออกจากตี้หมดแล้ว")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
        if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
        return true;
      }
      if (party.hostId === userId) party.hostId = party.members[0].id;
      await interaction.update(buildPartyLobbyPayload(party));
      return true;
    }

    if (sub === "cancel") {
      if (party.status !== "lobby") {
        await interaction.reply({
          content: "⌛ ตี้นี้เริ่มบุกไปแล้วหรือปิดไปแล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (party.hostId !== userId) {
        await interaction.reply({
          content: "❌ เฉพาะหัวตี้เท่านั้นที่ยุบตี้ได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearPartyTimers(party);
      partyDungeons.delete(partyId);
      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยุบตี้ลงดันเจี้ยนแล้ว")
            .setDescription(`ยกเลิกโดยหัวตี้ <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
      return true;
    }

    if (sub === "start") {
      if (party.status !== "lobby") {
        await interaction.reply({
          content: "⌛ ตี้นี้เริ่มบุกไปแล้วหรือปิดไปแล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (party.hostId !== userId) {
        await interaction.reply({
          content: "❌ ให้หัวตี้เป็นคนกด **🚀 บุกดันเจี้ยน!** นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (party.members.length < 2) {
        await interaction.reply({
          content: "⚠️ ตี้ปาร์ตี้ต้องมีอย่างน้อย **2 คน** ขึ้นไป! (ถ้าจะลงคนเดียวกดปุ่มลุยเดี่ยวบนแผงได้เลย)",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // เช็กทุกคนว่าไม่ติดคุก ไม่บาดเจ็บ และมีสเตมิน่าพอ
      const badIds = [];
      for (const m of party.members) {
        if (
          getJailStatus(m.id).jailed ||
          getHospitalStatus(m.id).injured ||
          !checkEnergyEnough(m.id, party.spec.staminaCost).ok
        ) {
          badIds.push(m.id);
        }
      }
      if (badIds.length > 0) {
        party.members = party.members.filter((m) => !badIds.includes(m.id));
        if (party.members.length > 0 && !party.members.some((m) => m.id === party.hostId)) {
          party.hostId = party.members[0].id;
        }
        await interaction.reply({
          content: `⚠️ มีสมาชิกติดคุก / บาดเจ็บ / สเตมิน่าไม่พอ (${badIds.map((id) => `<@${id}>`).join(", ")}) ระบบคัดชื่อออกจากตี้ให้แล้ว`,
          flags: MessageFlags.Ephemeral,
        });
        if (party.members.length === 0) {
          clearPartyTimers(party);
          partyDungeons.delete(partyId);
          await party.message?.edit({ components: [] }).catch(() => {});
          if (onDungeonPublicEvent) onDungeonPublicEvent(party.channelId);
        } else {
          await party.message?.edit(buildPartyLobbyPayload(party)).catch(() => {});
        }
        return true;
      }

      clearPartyTimers(party);
      party.status = "playing";
      for (const m of party.members) {
        consumeEnergy(m.id, party.spec.staminaCost);
      }

      party.fighters = party.members.map((m) =>
        createDungeonFighter(m.id, m.name, { consumeBuff: true })
      );
      const scaledHp = Math.round(
        party.spec.baseHp * (1 + (party.fighters.length - 1) * 0.45)
      );
      party.bossHp = scaledHp;
      party.bossMaxHp = scaledHp;
      party.curseBreakVotes = new Set();
      party.turn = 1;
      party.turnIndex = 0;

      await interaction.update(
        buildPartyBattlePayload(
          party,
          `⚔️ ตี้ ${party.fighters.length} คนบุกเข้าสู่ **${party.spec.dungeonName || "หอคอย"} ชั้น ${party.spec.floor}** แล้ว! ลุยเลย!`
        )
      );
      schedulePartyTurnTimeout(party);
      return true;
    }
  }

  // ===== Party Combat Actions =====
  if (action === "pact") {
    const move = parts[2];
    const partyId = parts[3];
    const party = partyDungeons.get(partyId);
    if (!party || party.status !== "playing") {
      await interaction.reply({
        content: "⌛ แมตช์ตี้ดันเจี้ยนรอบนี้จบไปแล้วหรือหมดเวลาแล้วเพื่อน กดเปิดตี้ใหม่จากแผงได้เลย!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const cur = party.fighters[party.turnIndex];
    if (!cur || cur.id !== userId) {
      await interaction.reply({
        content: `⏳ ยังไม่ถึงคิวมึงเพื่อน ตอนนี้เป็นคิวของ <@${cur?.id}>`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (move === "flee") {
      const fleeLogs = [];
      if (party.curseBreakVotes?.size > 0) {
        party.curseBreakVotes.clear();
        fleeLogs.push("⚠️ **พิธีปลดคำสาปจิตใจถูกยกเลิก!** เพราะมีคนถอยหนีออกจากสนาม");
      }
      cur.hp = 0;
      cur.deathCause = "🏃 ถอยหนีออกจากสนามรบ";
      fleeLogs.push(`🏃 <@${userId}> หนีออกจากสนามรบไปแล้ว!`);
      await advancePartyTurn(party, interaction, fleeLogs);
      return true;
    }

    // 🕯️ ปลดคำสาปจิตใจ: ต้องกดครบทุกคนฝั่งผู้เล่น → เสียเทิร์นทั้งหมดเข้าสู่ตาบอสทันที (ลุ้น 65% สำเร็จ / 35% พลาด!)
    if (move === "break_mind_curse") {
      const controlled = party.fighters.filter(
        (f) => f.hp > 0 && f.mindControlled
      );
      if (controlled.length === 0) {
        await interaction.reply({
          content: "✅ ตอนนี้ไม่มีเพื่อนคนไหนถูกดึงไปฝั่งบอสแล้วเพื่อน!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (!(party.curseBreakVotes instanceof Set)) {
        party.curseBreakVotes = new Set();
      }
      party.curseBreakVotes.add(cur.id);
      const goodAliveAll = party.fighters.filter(
        (f) => f.hp > 0 && !f.mindControlled
      );
      const goodCanAct = goodAliveAll.filter((f) => (f.turnSkipped || 0) <= 0);
      const goodAlive = goodCanAct.length > 0 ? goodCanAct : goodAliveAll;
      const allVoted = goodAlive.every((f) => party.curseBreakVotes.has(f.id));

      if (allVoted) {
        party.curseBreakVotes.clear();
        const names = controlled.map((c) => `**${c.name}**`).join(" และ ");
        const logs = [];
        if (Math.random() < MIND_CURSE_BREAK_SUCCESS_CHANCE) {
          for (const c of controlled) {
            c.mindControlled = false;
            c.mindImmune = 2;
            c.hp = Math.min(c.maxHp, c.hp + Math.round(c.maxHp * 0.15));
          }
          logs.push(
            `🕯️✨ **ปลดคำสาปจิตใจสำเร็จ!! (65%)** ทั้งทีมยอมสละเทิร์นร่วมใจดึง ${names} กลับมาฝั่งผู้เล่นได้สำเร็จ!! *(ฟื้น +15% HP • กันครอบงำ 2 เทิร์น → จบเทิร์นผู้เล่นเข้าสู่ตาบอสทันที!)*`
          );
        } else {
          logs.push(
            `🕯️💔 **ปลดคำสาปจิตใจล้มเหลว!! (35%)** พลังครอบงำแข็งแกร่งเกินไป — ${names} ยังอยู่ฝั่งบอส และทั้งทีมเสียเทิร์นเข้าสู่ตาบอสทันที!!`
          );
        }
        await advancePartyTurn(party, interaction, logs, { forceBossTurn: true });
        return true;
      }

      const logs = [
        `🕯️ **${cur.name}** ร่วมสวด **ปลดคำสาปจิตใจ** *(ร่วมใจแล้ว **${party.curseBreakVotes.size}/${goodAlive.length} คน** — ทุกคนที่เหลือต้องกดปลดคำสาปจิตใจครบถึงจะดึงเพื่อนกลับได้ และจะจบเทิร์นเข้าตาบอสทันที!)*`,
      ];
      await advancePartyTurn(party, interaction, logs);
      return true;
    }

    const moveRes = applyPlayerMove(cur, party, move, party.fighters);
    if (!moveRes.ok) {
      await interaction.reply({
        content: moveRes.error,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (moveRes.freeAction) {
      await interaction.update(
        buildPartyBattlePayload(party, moveRes.logs.join("\n"))
      );
      schedulePartyTurnTimeout(party);
      return true;
    }

    const finalLogs = [];
    if (party.curseBreakVotes?.size > 0) {
      party.curseBreakVotes.clear();
      finalLogs.push(
        `⚠️ **พิธีปลดคำสาปจิตใจถูกยกเลิก!** เพราะ **${cur.name}** เลือกออกท่าอื่นแทน!`
      );
    }
    finalLogs.push(...moveRes.logs);

    await advancePartyTurn(party, interaction, finalLogs);
    return true;
  }

  return false;
}

async function cleanupDungeonOnShutdown() {
  for (const party of partyDungeons.values()) {
    clearPartyTimers(party);
    await party.message
      ?.edit({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🔄 ปิดตี้ลงดันเจี้ยนชั่วคราว")
            .setDescription("บอทกำลังรีสตาร์ทอัปเดตระบบ เปิดตี้ใหม่ได้เลยหลังบอทออนไลน์!")
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  partyDungeons.clear();
  activeSoloRuns.clear();
}

module.exports = {
  MAX_FLOOR,
  DE_MAX_FLOOR,
  HALLOWS_MAX_FLOOR,
  ZONES,
  DE_ZONES,
  HALLOWS_ZONES,
  getFloorSpec,
  createDungeonFighter,
  grantDungeonVictoryRewards,
  applyPlayerMove,
  applyBossTurn,
  applyTurnSkipToTargets,
  findNextActingPlayerIndex,
  buildCombatButtons,
  buildPartyMemberFields,
  buildHallowsTeamAlertPayload,
  isDungeonCommand,
  buildDungeonPanelPayload,
  handleDungeonCommand,
  handleDungeonInteraction,
  setOnDungeonPublicEvent,
  hasActiveDungeonPartyInChannel,
  cleanupDungeonOnShutdown,
  unstickUserDungeon,
  resetAllActiveDungeons,
};
