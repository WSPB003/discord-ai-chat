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
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadPetStats,
  savePetStats,
  getPetUser,
  loadPanels,
  savePanels,
} = require("./storage");
const { SHOP_ITEMS } = require("./shop");
const { restoreEnergy } = require("./stamina");
const { GEMS } = require("./mining");

const ASSETS_DIR = path.join(__dirname, "assets");
const PETS_BANNER_FILE = path.join(ASSETS_DIR, "pets-banner.png");
const PETS_BANNER_NAME = "pets-banner.png";

const MAX_BARN_SLOTS = 6;
const BARN_UPGRADE_COSTS = {
  4: 800,
  5: 1800,
  6: 3500,
};

const MAX_PET_LEVEL = 10;
const HUNGER_FULL_DECAY_MS = 24 * 60 * 60 * 1000; // อิ่ม 100% -> 0% ใน 24 ชม.
const STARVE_DEATH_MS = 24 * 60 * 60 * 1000; // ปล่อยอด 0% เกิน 24 ชม. (รวม 48 ชม.) -> ตาย!
const ARENA_CHALLENGE_TTL_MS = 60 * 1000;

const pendingArenaDuels = new Map(); // duelId -> { id, challengerId, challengerName, targetId, bet, message, timer, channelId }
let arenaSeq = 1;
let onPetPublicEvent = null;

function setOnPetPublicEvent(cb) {
  onPetPublicEvent = typeof cb === "function" ? cb : null;
}

function isPetsLocked() {
  return Boolean(loadPanels()?._petsLocked);
}

function setPetsLocked(locked) {
  const panels = loadPanels();
  panels._petsLocked = Boolean(locked);
  savePanels(panels);
  return panels._petsLocked;
}

function isPetsAdmin(message) {
  if (message.guild?.ownerId === message.author.id) return true;
  if (message.member?.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const extraAdmins = (process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return extraAdmins.includes(message.author.id);
}

const PETS_LOCKED_NOTICE =
  "🔒 **ระบบสัตว์เลี้ยงวิเศษปิดปรับปรุงชั่วคราว!** รอแอดมินประกาศเปิดอีกครั้งเร็วๆ นี้นะเพื่อน";

// ===== 11 สัตว์วิเศษ 3 ระดับ (4 ธรรมดาซื้อตรอกไดแอกอน • 4 หายากจากกล่องสุ่ม • 3 ตำนานจาก SSR/บอสดันเจี้ยน) =====
const PET_SPECIES = {
  // ⚪ ธรรมดา 4 ชนิด (ซื้อได้ที่ #ตรอกไดแอกอน เท่านั้น!)
  owl: {
    key: "owl",
    emoji: "🦉",
    name: "นกฮูกขนเงิน",
    rarity: "common",
    rarityLabel: "⚪ ธรรมดา",
    shopPrice: 300,
    bannerFile: "pet-owl.png",
    harvestMin: 30,
    goldMin: 60,
    goldMax: 110,
    basePower: 28,
    skillName: "จิกตาบอส",
    skillType: "dmg",
    skillMult: 1.0,
    desc: "ส่งจดหมายเก็บเงินทุก 30 นาที • ช่วยจิกบอสในดันเจี้ยน",
  },
  toad: {
    key: "toad",
    emoji: "🐸",
    name: "คางคกสมุนไพร",
    rarity: "common",
    rarityLabel: "⚪ ธรรมดา",
    shopPrice: 450,
    bannerFile: "pet-toad.png",
    harvestMin: 45,
    goldMin: 90,
    goldMax: 150,
    staminaBonus: 10,
    basePower: 30,
    skillName: "พ่นเมือกสมุนไพร",
    skillType: "poison_heal",
    skillMult: 0.9,
    desc: "เก็บเงิน + ฟื้น +10 ⚡ ทุก 45 นาที • ช่วยพ่นพิษ + ฮีลเจ้าของ",
  },
  cat: {
    key: "cat",
    emoji: "🐱",
    name: "แมวครุกแชงก์ส",
    rarity: "common",
    rarityLabel: "⚪ ธรรมดา",
    shopPrice: 650,
    bannerFile: "pet-cat.png",
    harvestMin: 60,
    goldMin: 130,
    goldMax: 210,
    basePower: 36,
    skillName: "ตะปบกรงเล็บทอง",
    skillType: "crit_dmg",
    skillMult: 1.25,
    desc: "เก็บลูกไหมทองทุก 60 นาที • ตะปบคริติคอลแรงในดันเจี้ยน",
  },
  pygmy: {
    key: "pygmy",
    emoji: "🩷",
    name: "พิกมี่พัฟฟ์",
    rarity: "common",
    rarityLabel: "⚪ ธรรมดา",
    shopPrice: 900,
    bannerFile: "pet-pygmy.png",
    harvestMin: 60,
    goldMin: 180,
    goldMax: 280,
    gemPool: ["quartz"],
    gemChance: 0.35,
    basePower: 34,
    skillName: "เสียงเชียร์ปุยชมพู",
    skillType: "heal_mp",
    skillMult: 1.0,
    desc: "เก็บปุยชมพู + ลุ้นควอตซ์ทุก 60 นาที • ช่วยฮีล HP & เติม MP",
  },

  // 🟪 หายาก 4 ชนิด (หาจากกล่องสุ่มเท่านั้น!)
  niffler: {
    key: "niffler",
    emoji: "🦦",
    name: "นิฟเฟลอร์นักล่าทอง",
    rarity: "rare",
    rarityLabel: "🟪 หายาก",
    shopPrice: null,
    bannerFile: "pet-niffler.png",
    harvestMin: 75,
    goldMin: 240,
    goldMax: 400,
    gemPool: ["quartz", "emerald", "sapphire"],
    gemChance: 0.7,
    basePower: 50,
    skillName: "ฉกทองคำต้องคำสาป",
    skillType: "dmg_gold",
    skillMult: 1.35,
    desc: "ขุดอัญมณี + เก็บเงินทุก 75 นาที • ช่วยตีบอสแถมฉกเกลเลียน!",
  },
  hippogriff: {
    key: "hippogriff",
    emoji: "🦅",
    name: "ฮิปโปกริฟฟ์บัคบีค",
    rarity: "rare",
    rarityLabel: "🟪 หายาก",
    shopPrice: null,
    bannerFile: "pet-hippogriff.png",
    harvestMin: 90,
    goldMin: 350,
    goldMax: 560,
    basePower: 58,
    skillName: "โฉบปีกสายลมพิทักษ์",
    skillType: "dmg_shield",
    skillMult: 1.45,
    desc: "เก็บขนปีกสายลมทุก 90 นาที • โฉบตีบอสแรง + กางเกราะให้เจ้าของ!",
  },
  wolf: {
    key: "wolf",
    emoji: "🐺",
    name: "หมาป่าจันทรา",
    rarity: "rare",
    rarityLabel: "🟪 หายาก",
    shopPrice: null,
    bannerFile: "pet-wolf.png",
    harvestMin: 90,
    goldMin: 420,
    goldMax: 680,
    basePower: 64,
    skillName: "ขย้ำเขี้ยวแสงจันทร์",
    skillType: "bleed_dmg",
    skillMult: 1.6,
    desc: "เก็บเขี้ยวแสงจันทร์ทุก 90 นาที • ขย้ำบอสแรงมาก + เลือดออก!",
  },
  unicorn: {
    key: "unicorn",
    emoji: "🦄",
    name: "ยูนิคอร์นป่าต้องห้าม",
    rarity: "rare",
    rarityLabel: "🟪 หายาก",
    shopPrice: null,
    bannerFile: "pet-unicorn.png",
    harvestMin: 120,
    goldMin: 550,
    goldMax: 850,
    staminaBonus: 20,
    basePower: 62,
    skillName: "พรแสงสีเงินบริสุทธิ์",
    skillType: "big_heal",
    skillMult: 1.5,
    desc: "เก็บขนยูนิคอร์น + ฟื้น +20 ⚡ ทุก 2 ชม. • ฮีลเจ้าของ +18% HP + เติม MP!",
  },

  // 🌟 ในตำนาน 3 ชนิด (หีบ SSR & ดรอป % น้อยจากบอสดันเจี้ยนชั้น 15–30!)
  phoenix: {
    key: "phoenix",
    emoji: "🐦",
    name: "นกฟีนิกซ์ฟอกส์",
    rarity: "legendary",
    rarityLabel: "🌟 ตำนาน",
    shopPrice: null,
    bannerFile: "pet-phoenix.png",
    harvestMin: 180,
    goldMin: 1200,
    goldMax: 1800,
    tearChance: 0.25, // ลุ้นผลิต 💧 น้ำตาฟีนิกซ์ (ใช้ชุบชีวิตสัตว์/รักษาโคม่า!)
    basePower: 88,
    skillName: "เพลิงอมตะฟีนิกซ์",
    skillType: "fire_party_heal",
    skillMult: 2.0,
    desc: "ผลิตเงินสูง + ลุ้น 💧 น้ำตาฟีนิกซ์ ทุก 3 ชม. • เผาบอส + ฮีลทั้งปาร์ตี้!",
  },
  basilisk: {
    key: "basilisk",
    emoji: "🐍",
    name: "บาซิลิสก์จิ๋ว",
    rarity: "legendary",
    rarityLabel: "🌟 ตำนาน",
    shopPrice: null,
    bannerFile: "pet-basilisk.png",
    harvestMin: 180,
    goldMin: 1400,
    goldMax: 2200,
    gemPool: ["amethyst", "ruby"],
    gemChance: 0.55,
    basePower: 94,
    skillName: "เขี้ยวพิษราชันย์งู",
    skillType: "venom_vuln",
    skillMult: 2.25,
    desc: "เก็บพิษตำนาน + ลุ้นอเมทิสต์/ทับทิม ทุก 3 ชม. • พิษแรง + บอสเปราะ +20%!",
  },
  dragon: {
    key: "dragon",
    emoji: "🐉",
    name: "มังกรหางหนามฮังการี",
    rarity: "legendary",
    rarityLabel: "🌟 ตำนาน",
    shopPrice: null,
    bannerFile: "pet-dragon.png",
    harvestMin: 240,
    goldMin: 1800,
    goldMax: 2800,
    gemPool: ["ruby"],
    gemChance: 0.5,
    basePower: 105,
    skillName: "พ่นไฟมังกรบรรพกาล",
    skillType: "dragon_breath",
    skillMult: 2.65,
    desc: "เก็บเกล็ดมังกร + ลุ้น 🔴 ทับทิม ทุก 4 ชม. • พ่นไฟมังกรถล่มบอสมหาศาล!",
  },
  emperor_dragon: {
    key: "emperor_dragon",
    emoji: "🐉",
    name: "มังกรจักรพรรดิ",
    rarity: "legendary",
    rarityLabel: "👑 จักรพรรดิ",
    shopPrice: null,
    bannerFile: "pet-emperor-dragon.png",
    harvestMin: 240,
    goldMin: 2800,
    goldMax: 4200,
    gemPool: ["ruby"],
    gemChance: 0.75,
    basePower: 145,
    skillName: "เพลิงจักรพรรดิ & ปราการมังกรทอง",
    skillType: "emperor_wrath_aegis",
    skillMult: 4.5,
    desc: "สัตว์สูงสุดเฉพาะหีบ SSR! เก็บสมบัติ + ลุ้น 🔴 ทับทิมสูง ทุก 4 ชม. • ตีบอสแรงมหาศาลทะลุเกราะ + กางเกราะป้องกันให้ทุกคน!",
  },
};

const COMMON_PET_KEYS = ["owl", "toad", "cat", "pygmy"];
const FOOD_KEYS = ["food_basic", "food_premium", "food_nectar"];

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function formatWaitShort(ms) {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs} ชม. ${mins} นาที`;
  if (mins > 0) return `${mins} นาที`;
  return `${sec} วิ`;
}

function xpForPetLevel(lvl) {
  return 60 + (lvl - 1) * 55;
}

function getPetStageInfo(level = 1) {
  if (level >= 8) return { emoji: "👑", label: "โตเต็มวัย", mult: 1.65 };
  if (level >= 4) return { emoji: "🐾", label: "วัยรุ่น", mult: 1.3 };
  return { emoji: "🐣", label: "วัยเด็ก", mult: 1.0 };
}

function getPetDisplayName(pet) {
  const sp = PET_SPECIES[pet.species];
  return pet.customName ? `${sp?.emoji || "🐾"} ${pet.customName}` : `${sp?.emoji || "🐾"} ${sp?.name || pet.species}`;
}

function getPetPower(pet) {
  const sp = PET_SPECIES[pet.species];
  if (!sp) return 10;
  const stg = getPetStageInfo(pet.level || 1);
  return Math.round((sp.basePower + (pet.level - 1) * 9) * stg.mult);
}

// อัปเดตค่าความหิวและเช็กสถานะอดอาหารตาย (lazy-computed ไม่ใช้ background timer!)
function syncPetHungerState(pet, now = Date.now()) {
  if (!pet || pet.dead) return pet;
  if (typeof pet.hunger !== "number") pet.hunger = 100;
  if (typeof pet.hungerUpdatedAt !== "number") pet.hungerUpdatedAt = now;

  const elapsed = Math.max(0, now - pet.hungerUpdatedAt);
  if (elapsed <= 0) return pet;

  const decay = (elapsed / HUNGER_FULL_DECAY_MS) * 100;
  const newHunger = pet.hunger - decay;

  if (newHunger > 0) {
    pet.hunger = Math.min(100, Number(newHunger.toFixed(1)));
    pet.hungerUpdatedAt = now;
    pet.starvedAt = 0;
  } else {
    // คำนวณเวลาที่ความอิ่มแตะ 0%
    const msUntilZero = (pet.hunger / 100) * HUNGER_FULL_DECAY_MS;
    if (!pet.starvedAt || pet.starvedAt <= 0) {
      pet.starvedAt = pet.hungerUpdatedAt + msUntilZero;
    }
    pet.hunger = 0;
    pet.hungerUpdatedAt = now;
    if (now - pet.starvedAt >= STARVE_DEATH_MS) {
      pet.dead = true;
    }
  }
  return pet;
}

function syncAllUserPets(pUser, now = Date.now()) {
  let changed = false;
  for (const pet of pUser.pets) {
    const prevDead = Boolean(pet.dead);
    syncPetHungerState(pet, now);
    if (pet.dead && !prevDead) {
      changed = true;
      if (pUser.activeCompanionId === pet.id) {
        pUser.activeCompanionId = null;
      }
    }
  }
  return changed;
}

function addPetXp(pet, gain) {
  let leveled = 0;
  pet.xp = (pet.xp || 0) + gain;
  while (pet.level < MAX_PET_LEVEL && pet.xp >= xpForPetLevel(pet.level)) {
    pet.xp -= xpForPetLevel(pet.level);
    pet.level += 1;
    leveled += 1;
  }
  return leveled;
}

function createNewPetObject(pUser, speciesKey) {
  const id = `pet_${pUser.petSeq++}_${Date.now().toString(36).slice(-4)}`;
  const now = Date.now();
  return {
    id,
    species: speciesKey,
    customName: "",
    level: 1,
    xp: 0,
    hunger: 100,
    hungerUpdatedAt: now,
    starvedAt: 0,
    dead: false,
    lastHarvestAt: now,
    createdAt: now,
  };
}

function buildBannerAttachment(fileName) {
  const fullPath = path.join(ASSETS_DIR, fileName);
  if (!fs.existsSync(fullPath)) return null;
  return {
    attachment: new AttachmentBuilder(fullPath, { name: fileName }),
    url: `attachment://${fileName}`,
  };
}

function isPetCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!pet" ||
    cmd === "!pets" ||
    cmd === "!สัตว์" ||
    cmd === "!สัตว์เลี้ยง" ||
    cmd === "!ปิดสัตว์เลี้ยง" ||
    cmd === "!เปิดสัตว์เลี้ยง" ||
    cmd === "!ปิดสัตว์" ||
    cmd === "!เปิดสัตว์"
  );
}

// ===== แผงหลักห้อง #สัตว์เลี้ยง (PET_CHANNEL_ID) =====
function buildPetsPanelPayload() {
  const banner = buildBannerAttachment(PETS_BANNER_NAME);

  const embed = new EmbedBuilder()
    .setTitle("🐾 ศูนย์สัตว์เลี้ยงวิเศษฮอกวอตส์ | Magical Creatures Sanctuary")
    .setDescription(
      "เลี้ยงดู ตั้งชื่อ ให้อาหาร เก็บผลผลิต พาออกลุยดันเจี้ยน และส่งลง **⚔️ สนามชนสัตว์ 1v1**!\n\n" +
        "• 🦉 **สัตว์ธรรมดา 4 ชนิด + อาหาร 3 เกรด + ขยายคอก:** ซื้อได้เฉพาะที่ **`#ตรอกไดแอกอน`** เท่านั้น!\n" +
        "• 🟪 **สัตว์หายาก 4 ชนิด:** ฟักจากไข่ที่ได้จาก **🎁 กล่องสุ่มเวทมนตร์**\n" +
        "• 🌟 **สัตว์ในตำนาน 3 ชนิด (`ฟีนิกซ์ / บาซิลิสก์ / มังกร`):** ฟักจากไข่ **👑 หีบ SSR** หรือดรอปจาก **บอสดันเจี้ยนชั้น 15–30**!\n\n" +
        "• 🏷️ **ตั้งชื่อสัตว์เองได้** • 🖼️ **โชว์ Banner ประจำตัวสัตว์** *(เปลี่ยนตัวโชว์ Banner เปลี่ยนทันที!)*\n" +
        "• 🐾 **สลับโหมด:** **พาไปด้วย** *(ช่วยออกสกิลสู้บอสในดันเจี้ยน + ได้ EXP)* vs **🏡 ให้อยู่ที่คอก** *(เก็บผลผลิตปลอดภัย)*\n" +
        "• 💀 **ระวังอดอาหารตาย!** อิ่ม 0% ทิ้งไว้เกิน 24 ชม. น้องจะสิ้นใจ — **ชุบชีวิตด้วยไอเทมเท่านั้น** *(🪶 ขนนกฟีนิกซ์ / 💧 น้ำตาฟีนิกซ์ — จ่ายเงินชุบไม่ได้!)*"
    )
    .setColor(0x2ecc71);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("pets:mybarn")
      .setLabel("คอกสัตว์เลี้ยงของฉัน")
      .setEmoji("🐾")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("pets:harvest_all")
      .setLabel("เก็บผลผลิตทั้งหมด")
      .setEmoji("🧺")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("pets:arena_menu")
      .setLabel("สนามชนสัตว์ 1v1")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("pets:hatch_menu")
      .setLabel("ฟักไข่สัตว์วิเศษ")
      .setEmoji("🥚")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== ร้านขายสัตว์ธรรมดา + อาหาร 3 เกรด + ขยายคอก (เปิดจาก #ตรอกไดแอกอน เท่านั้น!) =====
function buildPetShopView(userId, notice = "") {
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);

  const nextBarnSlot = pUser.barnSlots < MAX_BARN_SLOTS ? pUser.barnSlots + 1 : null;
  const nextBarnCost = nextBarnSlot ? BARN_UPGRADE_COSTS[nextBarnSlot] : null;

  const petLines = COMMON_PET_KEYS.map((k) => {
    const sp = PET_SPECIES[k];
    return `${sp.emoji} **${sp.name}** — \`${fmt(sp.shopPrice)} G\`\n└ ${sp.desc}`;
  }).join("\n");

  const foodLines = FOOD_KEYS.map((k) => {
    const f = SHOP_ITEMS[k];
    const have = eUser.inventory[k] || 0;
    return `• **${f.name}** — \`${fmt(f.price)} G\` *(มี ×${have})* — ${f.desc}`;
  }).join("\n");

  const barnLine = nextBarnSlot
    ? `🏡 **ขยายคอกสัตว์:** ปัจจุบัน \`${pUser.pets.length}/${pUser.barnSlots}\` ช่อง → อัปเป็น **${nextBarnSlot} ช่อง** ราคา **\`${fmt(nextBarnCost)} G\`**`
    : `🏡 **คอกสัตว์เต็มระดับสูงสุดแล้ว (${pUser.pets.length}/${MAX_BARN_SLOTS} ช่อง MAX)!**`;

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🦉 ร้านสัตว์วิเศษ & อาหารตรอกไดแอกอน | Magical Menagerie")
    .setDescription(
      `${header}💰 เงินสดของคุณ: **${fmt(eUser.galleons)} G** | 🏡 คอกสัตว์: **${pUser.pets.length}/${pUser.barnSlots} ช่อง**\n\n` +
        `**⚪ สัตว์เลี้ยงธรรมดา 4 ชนิด (ซื้อได้ที่ตรอกไดแอกอนเท่านั้น!):**\n${petLines}\n\n` +
        `**🍖 อาหารสัตว์ 3 เกรด (ซื้อทีละ 1 ชิ้น):**\n${foodLines}\n\n` +
        `${barnLine}`
    )
    .setColor(0x27ae60);

  const options = [];
  for (const k of COMMON_PET_KEYS) {
    const sp = PET_SPECIES[k];
    options.push({
      label: `ซื้อสัตว์: ${sp.name} (${fmt(sp.shopPrice)} G)`,
      description: sp.desc.slice(0, 95),
      value: `buy_pet:${k}`,
      emoji: sp.emoji,
    });
  }
  for (const k of FOOD_KEYS) {
    const f = SHOP_ITEMS[k];
    options.push({
      label: `ซื้ออาหาร ×1: ${f.name} (${fmt(f.price)} G)`,
      description: f.desc.slice(0, 95),
      value: `buy_food:${k}:1`,
    });
    options.push({
      label: `ซื้ออาหาร ×5: ${f.name} (${fmt(f.price * 5)} G)`,
      description: `เหมา 5 ชิ้น ประหยัดเวลา!`,
      value: `buy_food:${k}:5`,
    });
  }
  if (nextBarnSlot) {
    options.push({
      label: `🏡 ขยายคอกเป็น ${nextBarnSlot} ช่อง (${fmt(nextBarnCost)} G)`,
      description: `เพิ่มพื้นที่เลี้ยงสัตว์วิเศษในคอกเป็น ${nextBarnSlot} ตัว`,
      value: `expand_barn:${nextBarnSlot}`,
    });
  }

  const row1 = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("pets:shop_buy")
      .setPlaceholder("เลือกซื้อสัตว์ธรรมดา / อาหารสัตว์ / ขยายคอก...")
      .addOptions(options.slice(0, 25))
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:menu")
      .setLabel("ไปเปิดกล่องสุ่มหาสัตว์หายาก/ตำนาน")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [embed], components: [row1, row2] };
}

// ===== มุมมองคอกสัตว์เลี้ยงของฉัน + Per-Pet Showcase Banner! =====
function buildMyBarnView(userId, displayName, selectedPetId = null, notice = "") {
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  if (syncAllUserPets(pUser)) {
    savePetStats(pStats);
  }

  const now = Date.now();
  const header = notice ? `${notice}\n\n` : "";

  if (pUser.pets.length === 0) {
    const banner = buildBannerAttachment(PETS_BANNER_NAME);
    const embed = new EmbedBuilder()
      .setTitle(`🐾 คอกสัตว์เลี้ยงของ ${displayName} (0/${pUser.barnSlots} ช่อง)`)
      .setDescription(
        `${header}คุณยังไม่มีสัตว์เลี้ยงเลยเพื่อน!\n\n` +
          "• 🦉 **ซื้อสัตว์ธรรมดา (เริ่มต้น 300 G)** ได้ที่ห้อง **`#ตรอกไดแอกอน`** → กดปุ่ม `🦉 ซื้อสัตว์ & อาหาร`\n" +
          "• 🥚 **มีไข่สัตว์จากกล่องสุ่ม/บอสดันเจี้ยน?** กดปุ่ม `🥚 ฟักไข่สัตว์วิเศษ` ด้านล่างได้เลย!"
      )
      .setColor(0x95a5a6);
    if (banner) embed.setImage(banner.url);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("pets:hatch_menu")
        .setLabel("ฟักไข่สัตว์วิเศษ")
        .setEmoji("🥚")
        .setStyle(ButtonStyle.Primary)
    );
    return { embeds: [embed], components: [row], files: banner ? [banner.attachment] : [] };
  }

  // เลือกสัตว์ที่จะโชว์บน Banner (ที่กดเลือก หรือ showcasePetId หรือตัวแรก)
  const activePet =
    pUser.pets.find((p) => p.id === selectedPetId) ||
    pUser.pets.find((p) => p.id === pUser.showcasePetId) ||
    pUser.pets[0];

  if (activePet && pUser.showcasePetId !== activePet.id) {
    pUser.showcasePetId = activePet.id;
    savePetStats(pStats);
  }

  const sp = PET_SPECIES[activePet.species];
  const stg = getPetStageInfo(activePet.level);
  const banner = buildBannerAttachment(sp?.bannerFile || PETS_BANNER_NAME);
  const isCompanion = pUser.activeCompanionId === activePet.id;
  const harvestMs = (sp?.harvestMin || 60) * 60 * 1000;
  const harvestLeft = Math.max(0, harvestMs - (now - (activePet.lastHarvestAt || now)));

  const statusLine = activePet.dead
    ? "💀 **สิ้นใจแล้ว (อดอาหารเกินกำหนด!)** — *ต้องใช้ 🪶 ขนนกฟีนิกซ์ หรือ 💧 น้ำตาฟีนิกซ์ ชุบชีวิตเท่านั้น!*"
    : isCompanion
      ? `🐾 **กำลังพาออกศึก (คู่หูช่วยสู้ในดันเจี้ยน)** | 🍖 อิ่ม: **${Math.round(activePet.hunger)}%**`
      : `🏡 **อยู่ในคอก (ออกผลผลิต)** | 🍖 อิ่ม: **${Math.round(activePet.hunger)}%** | 🧺 ผลผลิต: ${harvestLeft <= 0 ? "✅ **พร้อมเก็บแล้ว!**" : `⏳ อีก ${formatWaitShort(harvestLeft)}`}`;

  const petListLines = pUser.pets.map((p, idx) => {
    const pSp = PET_SPECIES[p.species];
    const pStg = getPetStageInfo(p.level);
    const modeTag = p.dead
      ? "💀ตาย"
      : pUser.activeCompanionId === p.id
        ? "🐾พาไปด้วย"
        : "🏡อยู่คอก";
    const selPtr = p.id === activePet.id ? "▶ " : "";
    return `${selPtr}${idx + 1}. **${getPetDisplayName(p)}** *(Lv.${p.level} ${pStg.emoji} • พลัง ${getPetPower(p)} • 🍖${Math.round(p.hunger)}% • ${modeTag})*`;
  });

  const foodSummary = FOOD_KEYS.map(
    (k) => `${SHOP_ITEMS[k].name} ×${eUser.inventory[k] || 0}`
  ).join(" • ");
  const reviveQty = (eUser.inventory.phoenix_feather || 0) + (eUser.inventory.phoenix_tear || 0);

  const embed = new EmbedBuilder()
    .setTitle(`🖼️ ${getPetDisplayName(activePet)} — คอกของ ${displayName} (${pUser.pets.length}/${pUser.barnSlots})`)
    .setDescription(
      `${header}**${sp.rarityLabel}** • **${sp.name}** • ${stg.emoji} **${stg.label} Lv.${activePet.level}/${MAX_PET_LEVEL}** *(EXP ${activePet.xp}/${xpForPetLevel(activePet.level)} • พลังรบ ${getPetPower(activePet)})*\n` +
        `${statusLine}\n` +
        `✨ **สกิลช่วยสู้ดันเจี้ยน:** ${sp.skillName} — *${sp.desc}*\n\n` +
        `📋 **สัตว์ทั้งหมดในคอก:**\n${petListLines.join("\n")}\n\n` +
        `🍖 **อาหารที่มี:** ${foodSummary}\n` +
        `🪶 **ไอเทมชุบชีวิตที่มี:** **×${reviveQty}** *(ขนนก ×${eUser.inventory.phoenix_feather || 0} • น้ำตา ×${eUser.inventory.phoenix_tear || 0})*`
    )
    .setColor(activePet.dead ? 0x7f8c8d : sp.rarity === "legendary" ? 0xf1c40f : sp.rarity === "rare" ? 0x9b59b6 : 0x2ecc71);

  if (banner) {
    embed.setImage(banner.url);
  }

  const components = [];

  // แถว 1: สลับสัตว์ที่เลือก (เปลี่ยน Banner โชว์ทันที!)
  if (pUser.pets.length > 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("pets:select_pet")
          .setPlaceholder("🖼️ เปลี่ยนสัตว์ที่ต้องการดูแล / เปลี่ยน Banner โชว์...")
          .addOptions(
            pUser.pets.map((p) => {
              const pSp = PET_SPECIES[p.species];
              return {
                label: `${p.customName || pSp.name} (Lv.${p.level})${p.dead ? " [💀ตาย]" : ""}`.slice(0, 100),
                description: `${pSp.rarityLabel} • อิ่ม ${Math.round(p.hunger)}% • ${pUser.activeCompanionId === p.id ? "กำลังพาไปด้วย" : "อยู่ในคอก"}`.slice(0, 100),
                value: p.id,
                default: p.id === activePet.id,
                emoji: pSp.emoji,
              };
            })
          )
      )
    );
  }

  // แถว 2: ปุ่มดูแลสัตว์ตัวที่เลือก (ให้อาหาร / ตั้งชื่อ / สลับโหมดพาไปด้วย-อยู่คอก / ชุบชีวิต!)
  const careRow = new ActionRowBuilder();
  if (activePet.dead) {
    careRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`pets:revive:${activePet.id}`)
        .setLabel(`ชุบชีวิตด้วยไอเทม [มี ×${reviveQty}]`)
        .setEmoji("🪶")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(reviveQty <= 0)
    );
  } else {
    careRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`pets:feed_menu:${activePet.id}`)
        .setLabel("ให้อาหาร")
        .setEmoji("🍖")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`pets:toggle_mode:${activePet.id}`)
        .setLabel(isCompanion ? "ส่งกลับเข้าคอก" : "พาไปด้วย (สู้ดัน)")
        .setEmoji(isCompanion ? "🏡" : "🐾")
        .setStyle(isCompanion ? ButtonStyle.Secondary : ButtonStyle.Primary)
    );
  }

  careRow.addComponents(
    new ButtonBuilder()
      .setCustomId(`pets:rename:${activePet.id}`)
      .setLabel("ตั้งชื่อสัตว์")
      .setEmoji("🏷️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("pets:harvest_all")
      .setLabel("เก็บผลผลิต")
      .setEmoji("🧺")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("pets:hatch_menu")
      .setLabel("ฟักไข่")
      .setEmoji("🥚")
      .setStyle(ButtonStyle.Secondary)
  );
  components.push(careRow);

  const manageRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pets:release_ask:${activePet.id}`)
      .setLabel("ปล่อย / ลบสัตว์ตัวนี้")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger)
  );
  components.push(manageRow);

  return {
    embeds: [embed],
    components,
    files: banner ? [banner.attachment] : [],
  };
}

function buildReleaseConfirmView(userId, displayName, petId) {
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  const pet = pUser.pets.find((p) => p.id === petId);
  if (!pet) {
    return buildMyBarnView(userId, displayName, null, "❌ ไม่พบสัตว์ตัวนี้ในคอกแล้ว");
  }
  const sp = PET_SPECIES[pet.species];
  const stg = getPetStageInfo(pet.level);
  const petName = getPetDisplayName(pet);

  const embed = new EmbedBuilder()
    .setTitle(`⚠️ ยืนยันการปล่อย / ลบสัตว์เลี้ยง — ${petName}`)
    .setDescription(
      `คุณแน่ใจหรือไม่ว่าจะปล่อย **${petName}** ออกจากคอก?\n\n` +
        `• **สายพันธุ์:** ${sp?.rarityLabel || ""} ${sp?.name || pet.species}\n` +
        `• **ระดับ:** ${stg.emoji} ${stg.label} **Lv.${pet.level}** *(พลังรบ ${getPetPower(pet)})*\n` +
        `• **สถานะ:** ${pet.dead ? "💀 สิ้นใจแล้ว" : pUser.activeCompanionId === pet.id ? "🐾 กำลังพาออกศึก" : "🏡 อยู่ในคอก"}\n\n` +
        `🚨 **คำเตือน:** เมื่อกดยืนยันแล้วสัตว์ตัวนี้จะ **หายถาวร กู้คืนไม่ได้ และไม่ได้รับเงินคืน** *(แต่จะเพิ่มช่องว่างในคอกคืนมา 1 ช่องทันที)*`
    )
    .setColor(0xe74c3c);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pets:release_confirm:${pet.id}`)
      .setLabel(`ยืนยันปล่อย ${pet.customName || sp?.name || "สัตว์"} ถาวร!`.slice(0, 80))
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`pets:back:${pet.id}`)
      .setLabel("ยกเลิก กลับเข้าคอก")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row], files: [] };
}

function buildFeedView(userId, petId) {
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  const pet = pUser.pets.find((p) => p.id === petId);
  if (!pet) return buildMyBarnView(userId, "คุณ", null, "❌ ไม่พบสัตว์ตัวนี้");

  const embed = new EmbedBuilder()
    .setTitle(`🍖 ให้อาหาร — ${getPetDisplayName(pet)}`)
    .setDescription(
      `ความอิ่มตอนนี้: **${Math.round(pet.hunger)}%** | Lv.${pet.level} *(EXP ${pet.xp}/${xpForPetLevel(pet.level)})*\n\n` +
        FOOD_KEYS.map((k) => {
          const f = SHOP_ITEMS[k];
          return `• **${f.name}** *(มี ×${eUser.inventory[k] || 0})* — ${f.desc}`;
        }).join("\n") +
        "\n\n*(กดเลือกชนิดอาหารด้านล่าง แล้วเลือกจำนวนชิ้นที่จะป้อนได้เลย! • ซื้อเพิ่มได้ที่ `#ตรอกไดแอกอน`)*"
    )
    .setColor(0x2ecc71);

  const row = new ActionRowBuilder().addComponents(
    ...FOOD_KEYS.map((k) => {
      const f = SHOP_ITEMS[k];
      const qty = eUser.inventory[k] || 0;
      return new ButtonBuilder()
        .setCustomId(`pets:feed_pick:${pet.id}:${k}`)
        .setLabel(`${f.name.replace(/^.\s*/, "")} [×${qty}]`.slice(0, 80))
        .setStyle(ButtonStyle.Success)
        .setDisabled(qty <= 0);
    }),
    new ButtonBuilder()
      .setCustomId(`pets:back:${pet.id}`)
      .setLabel("กลับคอก")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row], files: [], attachments: [] };
}

function buildFeedQtyView(userId, petId, foodKey, notice = "") {
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);
  const pet = pUser.pets.find((p) => p.id === petId);
  const food = SHOP_ITEMS[foodKey];
  if (!pet) return buildMyBarnView(userId, "คุณ", null, "❌ ไม่พบสัตว์ตัวนี้");
  if (!food || !(eUser.inventory[foodKey] > 0)) {
    return buildFeedView(userId, petId);
  }

  const owned = eUser.inventory[foodKey] || 0;
  const header = notice ? `> ${notice}\n\n` : "";
  const reduceHint =
    food.harvestReduceMin > 0
      ? ` • ⏳ เร่งผลผลิต -${food.harvestReduceMin} นาที/ชิ้น`
      : "";

  const embed = new EmbedBuilder()
    .setTitle(`🍖 เลือกจำนวนที่จะป้อน — ${getPetDisplayName(pet)}`)
    .setDescription(
      `${header}🍽️ **อาหารที่เลือก:** **${food.name}** *(มีในคลัง **×${fmt(owned)}** ชิ้น)*\n` +
        `✨ **ต่อ 1 ชิ้น:** อิ่ม **+${food.hungerRestore}%** • **+${food.xpGain} EXP**${reduceHint}\n` +
        `🐾 **สถานะน้อง:** อิ่ม **${Math.round(pet.hunger)}%** • Lv.**${pet.level}** *(EXP ${pet.xp}/${xpForPetLevel(pet.level)})*\n\n` +
        `👇 เลือกจำนวนชิ้นที่ต้องการป้อนด้านล่าง หรือกด **🔢 พิมพ์จำนวนเอง** ได้เลย!`
    )
    .setColor(0x2ecc71);

  const quickRow = new ActionRowBuilder().addComponents(
    ...[1, 5, 10, 20].map((q) =>
      new ButtonBuilder()
        .setCustomId(`pets:feed_do:${pet.id}:${foodKey}:${q}`)
        .setLabel(`ป้อน ×${q}`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(owned < q)
    )
  );

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pets:feed_do_all:${pet.id}:${foodKey}`)
      .setLabel(`ป้อนทั้งหมด (×${owned})`.slice(0, 80))
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(owned <= 0),
    new ButtonBuilder()
      .setCustomId(`pets:feed_custom:${pet.id}:${foodKey}`)
      .setLabel("พิมพ์จำนวนเอง")
      .setEmoji("🔢")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(owned <= 0),
    new ButtonBuilder()
      .setCustomId(`pets:feed_menu:${pet.id}`)
      .setLabel("เปลี่ยนอาหาร")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [quickRow, actionRow], files: [], attachments: [] };
}

function applyFeedPet(userId, displayName, petId, foodKey, requestedQty) {
  const food = SHOP_ITEMS[foodKey];
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);
  const pet = pUser.pets.find((p) => p.id === petId);

  if (!pet || pet.dead) {
    return buildMyBarnView(
      userId,
      displayName,
      petId,
      "❌ ไม่สามารถให้อาหารสัตว์ที่สิ้นใจแล้วได้ ต้องชุบชีวิตก่อน!"
    );
  }
  const owned = eUser.inventory[foodKey] || 0;
  if (!food || owned <= 0) {
    return buildMyBarnView(
      userId,
      displayName,
      petId,
      "❌ อาหารชนิดนี้หมดแล้ว ไปซื้อที่ #ตรอกไดแอกอน ก่อนนะ"
    );
  }

  const qty = Math.max(1, Math.min(owned, Math.floor(Number(requestedQty) || 1)));
  eUser.inventory[foodKey] = owned - qty;
  if (eUser.inventory[foodKey] <= 0) delete eUser.inventory[foodKey];

  const prevLevel = pet.level;
  pet.hunger = Math.min(100, pet.hunger + food.hungerRestore * qty);
  pet.hungerUpdatedAt = Date.now();
  pet.starvedAt = 0;
  const totalReduceMin = (food.harvestReduceMin || 0) * qty;
  if (totalReduceMin > 0) {
    pet.lastHarvestAt = Math.max(
      0,
      (pet.lastHarvestAt || Date.now()) - totalReduceMin * 60 * 1000
    );
  }
  const totalXp = food.xpGain * qty;
  const lvUp = addPetXp(pet, totalXp);
  saveEconomy(eco);
  savePetStats(pStats);

  const extra = [
    `อิ่ม **${Math.round(pet.hunger)}%**`,
    `+${fmt(totalXp)} EXP`,
    totalReduceMin > 0 ? `เร่งผลผลิต -${fmt(totalReduceMin)} นาที` : "",
    lvUp > 0
      ? `🎉 **โตขึ้น Lv.${prevLevel} ➜ Lv.${pet.level} (${getPetStageInfo(pet.level).label})!**`
      : "",
  ]
    .filter(Boolean)
    .join(" • ");

  return buildMyBarnView(
    userId,
    displayName,
    pet.id,
    `🍖 ป้อน **${food.name} ×${fmt(qty)}** ให้ **${getPetDisplayName(pet)}** แล้ว! *(${extra})*`
  );
}

function buildHatchView(userId, notice = "") {
  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);

  const eggEntries = Object.entries(eUser.inventory || {}).filter(
    ([k, q]) => q > 0 && SHOP_ITEMS[k]?.type === "egg"
  );

  const header = notice ? `${notice}\n\n` : "";
  const listText = eggEntries.length
    ? eggEntries
        .map(([k, q]) => `• **${SHOP_ITEMS[k].name}** ×${q} — ${SHOP_ITEMS[k].desc}`)
        .join("\n")
    : "*ยังไม่มีไข่สัตว์หายากหรือไข่ตำนานในคลัง (หาได้จาก 🎁 กล่องสุ่มในตรอกไดแอกอน & บอสดันเจี้ยนชั้น 15–30!)*";

  const embed = new EmbedBuilder()
    .setTitle("🥚 ตู้ฟักไข่สัตว์วิเศษ")
    .setDescription(
      `${header}🏡 พื้นที่คอกตอนนี้: **${pUser.pets.length}/${pUser.barnSlots} ช่อง**\n\n${listText}`
    )
    .setColor(0x9b59b6);

  const components = [];
  if (eggEntries.length > 0 && pUser.pets.length < pUser.barnSlots) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("pets:hatch_select")
          .setPlaceholder("🥚 เลือกไข่ที่ต้องการฟักเข้าคอก...")
          .addOptions(
            eggEntries.slice(0, 25).map(([k, q]) => ({
              label: `ฟัก ${SHOP_ITEMS[k].name} [×${q}]`.slice(0, 100),
              description: SHOP_ITEMS[k].desc.slice(0, 100),
              value: k,
            }))
          )
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("pets:mybarn")
        .setLabel("กลับคอกสัตว์เลี้ยง")
        .setEmoji("🐾")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components, files: [], attachments: [] };
}

// ===== 🧺 เก็บผลผลิตทั้งหมดจากสัตว์ที่อยู่ในคอก =====
function harvestAllBarnPets(userId) {
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);

  const eco = loadEconomy();
  const eUser = getEconomyUser(eco, userId);
  const now = Date.now();

  let totalGold = 0;
  let totalStamina = 0;
  let harvestedCount = 0;
  const bonusItems = [];
  const details = [];

  for (const pet of pUser.pets) {
    if (pet.dead) continue;
    if (pUser.activeCompanionId === pet.id) continue; // พาไปสู้ดันเจี้ยนอยู่ ไม่เก็บผลผลิตในคอก
    const sp = PET_SPECIES[pet.species];
    if (!sp) continue;

    const cycleMs = sp.harvestMin * 60 * 1000;
    if (now - (pet.lastHarvestAt || 0) < cycleMs) continue;

    const stg = getPetStageInfo(pet.level);
    const gold = Math.round(randInt(sp.goldMin, sp.goldMax) * stg.mult);
    totalGold += gold;
    pet.lastHarvestAt = now;
    harvestedCount += 1;
    pUser.totalHarvests = (pUser.totalHarvests || 0) + 1;

    const extras = [];
    if (sp.staminaBonus) {
      totalStamina += sp.staminaBonus;
      extras.push(`+${sp.staminaBonus} ⚡`);
    }
    if (sp.gemPool && sp.gemChance && Math.random() < sp.gemChance) {
      const gk = sp.gemPool[randInt(0, sp.gemPool.length - 1)];
      eUser.gems[gk] = (eUser.gems[gk] || 0) + 1;
      extras.push(`${GEMS[gk].emoji} ${GEMS[gk].name}`);
      bonusItems.push(`${GEMS[gk].emoji} ${GEMS[gk].name}`);
    }
    if (sp.tearChance && Math.random() < sp.tearChance) {
      eUser.inventory.phoenix_tear = (eUser.inventory.phoenix_tear || 0) + 1;
      extras.push("💧 **น้ำตาฟีนิกซ์ ×1!!**");
      bonusItems.push("💧 น้ำตาฟีนิกซ์");
    }

    const lvUp = addPetXp(pet, 12);
    details.push(
      `• **${getPetDisplayName(pet)}**: **+${fmt(gold)} G**${extras.length ? ` (${extras.join(", ")})` : ""}${lvUp ? ` 🎉Lv.${pet.level}` : ""}`
    );
  }

  if (harvestedCount === 0) {
    savePetStats(pStats);
    return {
      ok: false,
      notice: "⏳ ยังไม่มีสัตว์ในคอกที่พร้อมเก็บผลผลิตเลยเพื่อน *(ตัวที่พาออกศึก/สิ้นใจจะไม่ออกผลผลิต)*",
    };
  }

  eUser.galleons += totalGold;
  saveEconomy(eco);
  savePetStats(pStats);

  if (totalStamina > 0) {
    restoreEnergy(userId, totalStamina);
  }

  return {
    ok: true,
    harvestedCount,
    totalGold,
    totalStamina,
    bonusItems,
    notice:
      `🧺 **เก็บผลผลิตจากสัตว์ ${harvestedCount} ตัวสำเร็จ!!**\n` +
      `${details.join("\n")}\n` +
      `💰 รวมเงินที่ได้: **+${fmt(totalGold)} G**` +
      (totalStamina > 0 ? ` • ⚡ ฟื้นสเตมิน่า **+${totalStamina}**` : ""),
  };
}

// ===== 🐾 Hook ช่วยสู้ในดันเจี้ยน (เรียกจาก dungeon.js!) =====
function getActiveCompanionPet(userId) {
  if (isPetsLocked()) return null;
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);
  if (!pUser.activeCompanionId) return null;
  const pet = pUser.pets.find((p) => p.id === pUser.activeCompanionId);
  if (!pet || pet.dead) return null;
  return pet;
}

function triggerCompanionSkillInDungeon(userId, fighter, battle, allies = [fighter]) {
  const pet = getActiveCompanionPet(userId);
  if (!pet || battle.bossHp <= 0) return null;
  const sp = PET_SPECIES[pet.species];
  if (!sp) return null;

  const petName = getPetDisplayName(pet);
  const power = getPetPower(pet);
  const baseDmg = Math.max(12, Math.round(power * 0.45 * sp.skillMult));

  if (sp.skillType === "heal_mp") {
    const heal = Math.round(fighter.maxHp * 0.1);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + heal);
    fighter.mp = Math.min(fighter.maxMp, fighter.mp + 10);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ฮีล **${fighter.name}** **+${heal} HP** & **+10 MP**!`;
  }

  if (sp.skillType === "big_heal") {
    const heal = Math.round(fighter.maxHp * 0.16);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + heal);
    fighter.mp = Math.min(fighter.maxMp, fighter.mp + 15);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ฮีล **${fighter.name}** **+${heal} HP** & **+15 MP**!`;
  }

  if (sp.skillType === "fire_party_heal") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 2);
    for (const a of allies.filter((x) => x.hp > 0)) {
      a.hp = Math.min(a.maxHp, a.hp + Math.round(a.maxHp * 0.12));
    }
    return `🐾 **${petName}** ร่าย **${sp.skillName}**! เผาบอส **-${fmt(baseDmg)} HP** + ฮีลทั้งตี้ **+12% HP**!`;
  }

  if (sp.skillType === "dmg_shield") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    fighter.shield = true;
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ซัดบอส **-${fmt(baseDmg)} HP** + กางเกราะให้ **${fighter.name}**!`;
  }

  if (sp.skillType === "poison_heal") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 1);
    const heal = Math.round(fighter.maxHp * 0.08);
    fighter.hp = Math.min(fighter.maxHp, fighter.hp + heal);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ตีบอส **-${fmt(baseDmg)} HP** + พิษ & ฮีล **+${heal} HP**!`;
  }

  if (sp.skillType === "bleed_dmg") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossBleed = Math.max(battle.bossBleed || 0, 2);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ขย้ำบอส **-${fmt(baseDmg)} HP** + เลือดออก!`;
  }

  if (sp.skillType === "venom_vuln") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossPoison = Math.max(battle.bossPoison || 0, 2);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 2);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! กัดบอส **-${fmt(baseDmg)} HP** + พิษ & บอสเปราะ +20%!`;
  }

  if (sp.skillType === "emperor_wrath_aegis") {
    const shattered = battle.bossShield > 0;
    if (shattered) battle.bossShield = 0;
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    battle.bossVulnerable = Math.max(battle.bossVulnerable || 0, 2);
    for (const a of allies.filter((x) => x.hp > 0)) {
      a.shield = true;
    }
    const shieldLabel = allies.length > 1 ? "ทั้งปาร์ตี้" : fighter.name;
    return (
      `👑🐉 **${petName}** ปลดปล่อย **${sp.skillName}!!** ` +
      `พ่นเพลิงถล่มบอส${shattered ? "ทำลายเกราะเวท " : ""} **-${fmt(baseDmg)} HP!!** ` +
      `*(🔥 เผา 3 ตา • 💔 เปราะ +20%)* + **🛡️ กางเกราะมังกรป้องกันให้ ${shieldLabel} (-55% ดาเมจ)!!**`
    );
  }

  if (sp.skillType === "dragon_breath") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    battle.bossBurn = Math.max(battle.bossBurn || 0, 3);
    return `🐾 **${petName}** ปลดปล่อย **${sp.skillName}!!** เผาถล่มบอส **-${fmt(baseDmg)} HP** + ไฟไหม้ 3 เทิร์น!`;
  }

  if (sp.skillType === "dmg_gold") {
    battle.bossHp = Math.max(0, battle.bossHp - baseDmg);
    const bonusG = randInt(15, 40);
    const eco = loadEconomy();
    getEconomyUser(eco, userId).galleons += bonusG;
    saveEconomy(eco);
    return `🐾 **${petName}** ใช้ **${sp.skillName}**! ตีบอส **-${fmt(baseDmg)} HP** + แอบฉกทอง **+${bonusG} G**!`;
  }

  // Default / crit_dmg / dmg
  const isCrit = sp.skillType === "crit_dmg" && Math.random() < 0.4;
  const finalDmg = isCrit ? Math.round(baseDmg * 1.6) : baseDmg;
  battle.bossHp = Math.max(0, battle.bossHp - finalDmg);
  return `🐾 **${petName}** ใช้ **${sp.skillName}**! ซัดบอส **-${fmt(finalDmg)} HP**${isCrit ? " 💥คริ!" : ""}`;
}

function grantCompanionDungeonXp(userId, floor = 1) {
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  if (!pUser.activeCompanionId) return null;
  const pet = pUser.pets.find((p) => p.id === pUser.activeCompanionId && !p.dead);
  if (!pet) return null;
  const xpGain = 15 + Math.floor(floor * 1.5);
  const lvUp = addPetXp(pet, xpGain);
  savePetStats(pStats);
  return {
    petName: getPetDisplayName(pet),
    xpGain,
    leveledUp: lvUp,
    newLevel: pet.level,
  };
}

// ===== ⚔️ สนามชนสัตว์ 1v1 =====
function getAlivePets(userId) {
  const pStats = loadPetStats();
  const pUser = getPetUser(pStats, userId);
  syncAllUserPets(pUser);
  return {
    pUser,
    alive: pUser.pets.filter((p) => !p.dead),
  };
}

function getBestAlivePet(userId, preferredPetId = null) {
  const { pUser, alive } = getAlivePets(userId);
  if (alive.length === 0) return null;
  if (preferredPetId) {
    const exact = alive.find((p) => p.id === preferredPetId);
    if (exact) return exact;
  }
  const comp = alive.find((p) => p.id === pUser.activeCompanionId);
  if (comp) return comp;
  return [...alive].sort((a, b) => getPetPower(b) - getPetPower(a))[0];
}

function buildArenaMenuView(userId, selectedPetId = null) {
  const { alive } = getAlivePets(userId);
  const myPet = getBestAlivePet(userId, selectedPetId);
  if (!myPet) return null;

  const sp = PET_SPECIES[myPet.species];
  const embed = new EmbedBuilder()
    .setTitle("⚔️ สนามชนสัตว์วิเศษ 1v1 | Creature Arena")
    .setDescription(
      `🐾 **สัตว์ที่เลือกส่งลงสนาม:** **${getPetDisplayName(myPet)}** *(${sp?.rarityLabel || ""} • Lv.${myPet.level} • พลังรบ ${getPetPower(myPet)})*\n` +
        `✨ **สกิล:** ${sp?.skillName || "-"}\n\n` +
        (alive.length > 1
          ? "👇 *เปลี่ยนตัวที่จะส่งออกไปสู้ได้จากเมนูด้านล่าง แล้วเลือกยอดเดิมพันเพื่อท้าเพื่อนได้เลย!*\n"
          : "") +
        "*(ผู้ชนะรับเงินเดิมพัน +60 EXP สัตว์ • ผู้แพ้ได้ +25 EXP สัตว์)*"
    )
    .setColor(0xe74c3c);

  const components = [];
  if (alive.length > 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("pets:arena_my_pet")
          .setPlaceholder("🐾 เลือกสัตว์ที่จะส่งออกไปสู้ในสนามชนสัตว์...")
          .addOptions(
            alive.slice(0, 25).map((p) => {
              const pSp = PET_SPECIES[p.species];
              return {
                label: `${p.customName || pSp.name} (Lv.${p.level} • พลัง ${getPetPower(p)})`.slice(0, 100),
                description: `${pSp.rarityLabel} • สกิล: ${pSp.skillName}`.slice(0, 100),
                value: p.id,
                emoji: pSp.emoji,
                default: p.id === myPet.id,
              };
            })
          )
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`pets:arena_bet:200:${myPet.id}`)
        .setLabel("เดิมพัน 200 G")
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`pets:arena_bet:500:${myPet.id}`)
        .setLabel("เดิมพัน 500 G")
        .setEmoji("🔥")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`pets:arena_bet:1000:${myPet.id}`)
        .setLabel("เดิมพัน 1,000 G")
        .setEmoji("👑")
        .setStyle(ButtonStyle.Danger)
    )
  );

  return { embeds: [embed], components, files: [] };
}

function buildArenaChallengePayload(duel, myPet, theirPet, theirAlive = []) {
  const components = [];
  if (theirAlive.length > 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`pets:arena_target_pet:${duel.id}`)
          .setPlaceholder("🔵 ผู้รับคำท้าเลือกสัตว์ที่จะส่งออกไปรับมือ...")
          .addOptions(
            theirAlive.slice(0, 25).map((p) => {
              const pSp = PET_SPECIES[p.species];
              return {
                label: `${p.customName || pSp.name} (Lv.${p.level} • พลัง ${getPetPower(p)})`.slice(0, 100),
                description: `${pSp.rarityLabel} • สกิล: ${pSp.skillName}`.slice(0, 100),
                value: p.id,
                emoji: pSp.emoji,
                default: p.id === theirPet.id,
              };
            })
          )
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`pets:arena_accept:${duel.id}`)
        .setLabel(`รับคำท้า! (${fmt(duel.bet)} G)`)
        .setEmoji("⚔️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`pets:arena_decline:${duel.id}`)
        .setLabel("ปฏิเสธ")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return {
    content: `<@${duel.targetId}> มีคนท้าชนสัตว์เลี้ยง!!`,
    embeds: [
      new EmbedBuilder()
        .setTitle(`⚔️ ท้าประลองสนามชนสัตว์ 1v1! (เดิมพัน ${fmt(duel.bet)} G)`)
        .setDescription(
          `🔴 **ผู้ท้าชิง:** <@${duel.challengerId}> ส่ง **${getPetDisplayName(myPet)}** *(Lv.${myPet.level} • พลัง ${getPetPower(myPet)})*\n` +
            `🔵 **ผู้รับคำท้า:** <@${duel.targetId}> ส่ง **${getPetDisplayName(theirPet)}** *(Lv.${theirPet.level} • พลัง ${getPetPower(theirPet)})*` +
            (theirAlive.length > 1 ? " *(เปลี่ยนตัวได้จากเมนูด้านล่าง!)*" : "") +
            `\n\n💰 ผู้ชนะรับ **+${fmt(duel.bet)} G** + **+60 EXP สัตว์** | ผู้แพ้เสีย **-${fmt(duel.bet)} G** + **+25 EXP สัตว์**\n` +
            `⏱️ *กดรับคำท้าภายใน 60 วินาที*`
        )
        .setColor(0xe67e22),
    ],
    components,
  };
}

function simulatePetArena(petA, ownerA, petB, ownerB) {
  const powA = getPetPower(petA);
  const powB = getPetPower(petB);
  const spA = PET_SPECIES[petA.species];
  const spB = PET_SPECIES[petB.species];
  const nameA = getPetDisplayName(petA);
  const nameB = getPetDisplayName(petB);

  let hpA = 100 + powA * 2;
  let hpB = 100 + powB * 2;
  const logs = [];

  for (let round = 1; round <= 4 && hpA > 0 && hpB > 0; round++) {
    const dmgA = Math.max(12, Math.round(powA * (0.42 + Math.random() * 0.35)));
    hpB = Math.max(0, hpB - dmgA);
    logs.push(`⚔️ รอบ ${round}: **${nameA}** (${ownerA}) ใช้ **${spA.skillName}** ซัด **-${dmgA} HP** *(เหลือ ${hpB})*`);
    if (hpB <= 0) break;

    const dmgB = Math.max(12, Math.round(powB * (0.42 + Math.random() * 0.35)));
    hpA = Math.max(0, hpA - dmgB);
    logs.push(`💥 รอบ ${round}: **${nameB}** (${ownerB}) สวนด้วย **${spB.skillName}** ซัด **-${dmgB} HP** *(เหลือ ${hpA})*`);
  }

  const aWon = hpA >= hpB;
  return { aWon, logs, nameA, nameB, hpA, hpB };
}

async function handlePetCommand(message) {
  const parts = message.content.trim().toLowerCase().split(/\s+/);
  const cmd = parts[0];
  const sub = parts[1] || "";

  if (
    cmd === "!ปิดสัตว์เลี้ยง" ||
    cmd === "!ปิดสัตว์" ||
    ((cmd === "!pet" || cmd === "!pets" || cmd === "!สัตว์" || cmd === "!สัตว์เลี้ยง") &&
      (sub === "close" || sub === "lock" || sub === "off" || sub === "ปิด"))
  ) {
    if (!isPetsAdmin(message)) {
      await message.reply("❌ เฉพาะแอดมินเท่านั้นที่ปิด/เปิดระบบสัตว์เลี้ยงได้นะเพื่อน");
      return;
    }
    setPetsLocked(true);
    await message.reply(
      "🔒 **ปิดระบบสัตว์เลี้ยงวิเศษชั่วคราวเรียบร้อยแล้ว!** *(ผู้เล่นจะเข้าคอก ซื้อสัตว์/อาหาร ขยายคอก ฟักไข่ หรือชนสัตว์ไม่ได้จนกว่าจะพิมพ์ `!เปิดสัตว์เลี้ยง` หรือ `!pet open`)*"
    );
    return;
  }

  if (
    cmd === "!เปิดสัตว์เลี้ยง" ||
    cmd === "!เปิดสัตว์" ||
    ((cmd === "!pet" || cmd === "!pets" || cmd === "!สัตว์" || cmd === "!สัตว์เลี้ยง") &&
      (sub === "open" || sub === "unlock" || sub === "on" || sub === "เปิด"))
  ) {
    if (!isPetsAdmin(message)) {
      await message.reply("❌ เฉพาะแอดมินเท่านั้นที่ปิด/เปิดระบบสัตว์เลี้ยงได้นะเพื่อน");
      return;
    }
    setPetsLocked(false);
    await message.reply(
      "🔓 **เปิดระบบสัตว์เลี้ยงวิเศษเรียบร้อยแล้ว!** ผู้เล่นสามารถใช้งานระบบสัตว์เลี้ยงได้ตามปกติเลย!"
    );
    return;
  }

  if (isPetsLocked()) {
    await message.reply(PETS_LOCKED_NOTICE);
    return;
  }

  const displayName =
    message.member?.displayName ||
    message.author.displayName ||
    message.author.username;
  await message.reply(buildMyBarnView(message.author.id, displayName));
}

async function handlePetInteraction(interaction) {
  // ===== Modal Submit: พิมพ์จำนวนอาหารที่จะป้อน =====
  if (interaction.isModalSubmit() && interaction.customId.startsWith("pets:feed_modal:")) {
    if (isPetsLocked()) {
      await interaction.reply({ content: PETS_LOCKED_NOTICE, flags: MessageFlags.Ephemeral });
      return true;
    }
    const [, , petId, foodKey] = interaction.customId.split(":");
    const userId = interaction.user.id;
    const displayName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    const rawQty = (interaction.fields.getTextInputValue("feed_qty") || "").trim();
    const parsedQty = parseInt(rawQty, 10);

    if (!Number.isFinite(parsedQty) || parsedQty < 1) {
      const payload = buildFeedQtyView(
        userId,
        petId,
        foodKey,
        "❌ กรุณาพิมพ์ตัวเลขจำนวนชิ้นตั้งแต่ `1` ขึ้นไปนะเพื่อน"
      );
      if (interaction.isFromMessage?.()) {
        await interaction.update({ attachments: [], ...payload });
      } else {
        await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
      }
      return true;
    }

    const resultPayload = applyFeedPet(userId, displayName, petId, foodKey, parsedQty);
    if (interaction.isFromMessage?.()) {
      await interaction.update({ attachments: [], ...resultPayload });
    } else {
      await interaction.reply({ ...resultPayload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  // ===== Modal Submit: ตั้งชื่อสัตว์ =====
  if (interaction.isModalSubmit() && interaction.customId.startsWith("pets:rename_modal:")) {
    if (isPetsLocked()) {
      await interaction.reply({ content: PETS_LOCKED_NOTICE, flags: MessageFlags.Ephemeral });
      return true;
    }
    const petId = interaction.customId.split(":")[2];
    const userId = interaction.user.id;
    const displayName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    const rawName = (interaction.fields.getTextInputValue("pet_name") || "")
      .replace(/[@#`*_~]/g, "")
      .trim()
      .slice(0, 24);

    const pStats = loadPetStats();
    const pUser = getPetUser(pStats, userId);
    const pet = pUser.pets.find((p) => p.id === petId);
    if (!pet) {
      await interaction.reply({ content: "❌ ไม่พบสัตว์ตัวนี้ในคอกแล้ว", flags: MessageFlags.Ephemeral });
      return true;
    }
    pet.customName = rawName;
    savePetStats(pStats);

    const payload = buildMyBarnView(
      userId,
      displayName,
      pet.id,
      `🏷️ ตั้งชื่อสัตว์เลี้ยงใหม่เป็น **${getPetDisplayName(pet)}** เรียบร้อย!`
    );
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    return true;
  }

  if (
    !interaction.isButton() &&
    !interaction.isStringSelectMenu() &&
    !interaction.isUserSelectMenu()
  ) {
    return false;
  }
  if (!interaction.customId.startsWith("pets:")) return false;

  const isFromEphemeral = interaction.message?.flags?.has(MessageFlags.Ephemeral);

  if (isPetsLocked()) {
    if (isFromEphemeral) {
      await interaction.update({
        content: PETS_LOCKED_NOTICE,
        embeds: [],
        components: [],
        files: [],
        attachments: [],
      });
    } else {
      await interaction.reply({ content: PETS_LOCKED_NOTICE, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  const respond = async (payload) => {
    if (isFromEphemeral) {
      await interaction.update({ attachments: [], ...payload });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
  };

  // ===== UserSelectMenu: เลือกคู่แข่งชนสัตว์ 1v1 =====
  if (interaction.isUserSelectMenu() && interaction.customId.startsWith("pets:arena_pick:")) {
    const pickParts = interaction.customId.split(":");
    const bet = parseInt(pickParts[2], 10) || 200;
    const chosenPetId = pickParts[3] || null;
    const targetUser = interaction.users.first();
    if (!targetUser || targetUser.bot || targetUser.id === userId) {
      await interaction.update({
        content: "❌ เลือกเพื่อนที่เป็นคนจริงและไม่ใช่ตัวเองนะเพื่อน!",
        embeds: [],
        components: [],
      });
      return true;
    }

    const myPet = getBestAlivePet(userId, chosenPetId);
    const { alive: theirAlive } = getAlivePets(targetUser.id);
    const theirPet = getBestAlivePet(targetUser.id);
    if (!myPet) {
      await interaction.update({ content: "❌ คุณยังไม่มีสัตว์เลี้ยงที่ยังมีชีวิตอยู่เลย!", embeds: [], components: [] });
      return true;
    }
    if (!theirPet) {
      await interaction.update({ content: `❌ <@${targetUser.id}> ยังไม่มีสัตว์เลี้ยงที่พร้อมลงสนามเลยเพื่อน!`, embeds: [], components: [] });
      return true;
    }

    const eco = loadEconomy();
    if (getEconomyUser(eco, userId).galleons < bet) {
      await interaction.update({ content: `❌ เงินไม่พอเดิมพัน **${fmt(bet)} G**!`, embeds: [], components: [] });
      return true;
    }
    if (getEconomyUser(eco, targetUser.id).galleons < bet) {
      await interaction.update({ content: `❌ <@${targetUser.id}> มีเงินไม่พอรับคำท้า **${fmt(bet)} G**!`, embeds: [], components: [] });
      return true;
    }

    const duelId = `${Date.now()}_${arenaSeq++}`;
    await interaction.update({
      content: `⚔️ ส่ง **${getPetDisplayName(myPet)}** ท้าชนสัตว์เดิมพัน **${fmt(bet)} G** ไปหา <@${targetUser.id}> ในห้องแล้ว!`,
      embeds: [],
      components: [],
    });

    const duelObj = {
      id: duelId,
      challengerId: userId,
      challengerName: displayName,
      challengerPetId: myPet.id,
      targetId: targetUser.id,
      targetPetId: theirPet.id,
      bet,
      message: null,
      channelId: interaction.channelId,
      timer: null,
    };

    const sent = await interaction.channel?.send(
      buildArenaChallengePayload(duelObj, myPet, theirPet, theirAlive)
    );

    if (sent) {
      const timer = setTimeout(() => {
        const d = pendingArenaDuels.get(duelId);
        if (!d) return;
        pendingArenaDuels.delete(duelId);
        sent.edit({ content: "⌛ คำท้าชนสัตว์หมดเวลาแล้ว", components: [] }).catch(() => {});
        if (onPetPublicEvent) onPetPublicEvent(sent.channelId);
      }, ARENA_CHALLENGE_TTL_MS);
      timer.unref?.();

      duelObj.message = sent;
      duelObj.channelId = sent.channelId;
      duelObj.timer = timer;
      pendingArenaDuels.set(duelId, duelObj);
    }
    return true;
  }

  // ===== StringSelectMenus =====
  if (interaction.isStringSelectMenu()) {
    // 1) ซื้อสัตว์ธรรมดา / อาหาร / ขยายคอก (จาก #ตรอกไดแอกอน!)
    if (interaction.customId === "pets:shop_buy") {
      const val = interaction.values[0];
      const [kind, arg1, arg2] = val.split(":");
      const eco = loadEconomy();
      const eUser = getEconomyUser(eco, userId);
      const pStats = loadPetStats();
      const pUser = getPetUser(pStats, userId);
      syncAllUserPets(pUser);

      if (kind === "buy_pet") {
        const sp = PET_SPECIES[arg1];
        if (!sp || !sp.shopPrice) {
          await interaction.update(buildPetShopView(userId, "❌ สัตว์ชนิดนี้ไม่มีขายในร้าน ต้องหาจากกล่องสุ่ม/ดันเจี้ยน!"));
          return true;
        }
        if (pUser.pets.length >= pUser.barnSlots) {
          await interaction.update(
            buildPetShopView(
              userId,
              `❌ คอกสัตว์เต็มแล้ว (${pUser.pets.length}/${pUser.barnSlots} ช่อง)! ขยายคอกก่อนนะเพื่อน`
            )
          );
          return true;
        }
        if (eUser.galleons < sp.shopPrice) {
          await interaction.update(
            buildPetShopView(
              userId,
              `❌ เงินไม่พอซื้อ ${sp.emoji} **${sp.name}** *(ต้องใช้ ${fmt(sp.shopPrice)} G มี ${fmt(eUser.galleons)} G)*`
            )
          );
          return true;
        }
        eUser.galleons -= sp.shopPrice;
        const newPet = createNewPetObject(pUser, sp.key);
        pUser.pets.push(newPet);
        if (!pUser.showcasePetId) pUser.showcasePetId = newPet.id;
        saveEconomy(eco);
        savePetStats(pStats);
        await interaction.update(
          buildPetShopView(
            userId,
            `🎉 ซื้อ ${sp.emoji} **${sp.name}** สำเร็จ! *(คงเหลือ ${fmt(eUser.galleons)} G • ไปตั้งชื่อและดูแลน้องได้ที่ **#สัตว์เลี้ยง** เลย!)*`
          )
        );
        return true;
      }

      if (kind === "buy_food") {
        const food = SHOP_ITEMS[arg1];
        const qty = Math.max(1, parseInt(arg2, 10) || 1);
        const totalCost = (food?.price || 0) * qty;
        if (!food || food.type !== "pet_food") return false;
        if (eUser.galleons < totalCost) {
          await interaction.update(
            buildPetShopView(userId, `❌ เงินไม่พอซื้อ **${food.name} ×${qty}** *(ต้องใช้ ${fmt(totalCost)} G)*`)
          );
          return true;
        }
        eUser.galleons -= totalCost;
        eUser.inventory[arg1] = (eUser.inventory[arg1] || 0) + qty;
        saveEconomy(eco);
        await interaction.update(
          buildPetShopView(
            userId,
            `🍖 ซื้อ **${food.name} ×${qty}** สำเร็จ! *(มีในคลัง ×${eUser.inventory[arg1]} • คงเหลือ ${fmt(eUser.galleons)} G)*`
          )
        );
        return true;
      }

      if (kind === "expand_barn") {
        const targetSlot = parseInt(arg1, 10);
        const cost = BARN_UPGRADE_COSTS[targetSlot];
        if (!cost || pUser.barnSlots >= targetSlot) {
          await interaction.update(buildPetShopView(userId, "⚠️ ขยายคอกขั้นนี้ไปแล้วเพื่อน"));
          return true;
        }
        if (eUser.galleons < cost) {
          await interaction.update(
            buildPetShopView(userId, `❌ เงินไม่พอขยายคอกเป็น ${targetSlot} ช่อง *(ต้องใช้ ${fmt(cost)} G)*`)
          );
          return true;
        }
        eUser.galleons -= cost;
        pUser.barnSlots = targetSlot;
        saveEconomy(eco);
        savePetStats(pStats);
        await interaction.update(
          buildPetShopView(
            userId,
            `🏡 ขยายคอกสัตว์เป็น **${targetSlot} ช่อง** เรียบร้อย! *(คงเหลือ ${fmt(eUser.galleons)} G)*`
          )
        );
        return true;
      }
      return true;
    }

    // 2) สลับสัตว์ที่โชว์บน Banner
    if (interaction.customId === "pets:select_pet") {
      const petId = interaction.values[0];
      await interaction.update({
        attachments: [],
        ...buildMyBarnView(userId, displayName, petId),
      });
      return true;
    }

    // 3) ผู้ท้าชิงเลือกสัตว์ที่จะส่งลงสนามชนสัตว์ 1v1
    if (interaction.customId === "pets:arena_my_pet") {
      const petId = interaction.values[0];
      const view = buildArenaMenuView(userId, petId);
      if (!view) {
        await interaction.update({ content: "❌ ไม่พบสัตว์เลี้ยงที่พร้อมสู้แล้ว", embeds: [], components: [] });
        return true;
      }
      await interaction.update(view);
      return true;
    }

    // 4) ผู้รับคำท้าเลือกสัตว์ที่จะส่งออกไปรับมือในสนามชนสัตว์ 1v1
    if (interaction.customId.startsWith("pets:arena_target_pet:")) {
      const duelId = interaction.customId.split(":")[2];
      const duel = pendingArenaDuels.get(duelId);
      if (!duel) {
        await interaction.reply({ content: "⌛ คำท้านี้หมดเวลาไปแล้วเพื่อน", flags: MessageFlags.Ephemeral });
        return true;
      }
      if (userId !== duel.targetId) {
        await interaction.reply({ content: "❌ เฉพาะผู้รับคำท้าเท่านั้นที่เลือกสัตว์ฝั่งตัวเองได้นะเพื่อน", flags: MessageFlags.Ephemeral });
        return true;
      }
      const chosenId = interaction.values[0];
      const { alive: theirAlive } = getAlivePets(duel.targetId);
      const theirPet = theirAlive.find((p) => p.id === chosenId);
      const myPet = getBestAlivePet(duel.challengerId, duel.challengerPetId);
      if (!theirPet || !myPet) {
        await interaction.reply({ content: "❌ สัตว์ตัวนี้ไม่พร้อมสู้แล้วเพื่อน", flags: MessageFlags.Ephemeral });
        return true;
      }
      duel.targetPetId = theirPet.id;
      await interaction.update(
        buildArenaChallengePayload(duel, myPet, theirPet, theirAlive)
      );
      return true;
    }

    // 3) ฟักไข่สัตว์หายาก / ในตำนาน
    if (interaction.customId === "pets:hatch_select") {
      const eggKey = interaction.values[0];
      const egg = SHOP_ITEMS[eggKey];
      const eco = loadEconomy();
      const eUser = getEconomyUser(eco, userId);
      const pStats = loadPetStats();
      const pUser = getPetUser(pStats, userId);
      syncAllUserPets(pUser);

      if (!egg || egg.type !== "egg" || !(eUser.inventory[eggKey] > 0)) {
        await interaction.update(buildHatchView(userId, "❌ ไม่พบไข่นี้ในคลังแล้วเพื่อน"));
        return true;
      }
      if (pUser.pets.length >= pUser.barnSlots) {
        await interaction.update(
          buildHatchView(userId, `❌ คอกสัตว์เต็มแล้ว (${pUser.pets.length}/${pUser.barnSlots})! ไปขยายคอกที่ #ตรอกไดแอกอน ก่อนนะ`)
        );
        return true;
      }

      eUser.inventory[eggKey] -= 1;
      if (eUser.inventory[eggKey] <= 0) delete eUser.inventory[eggKey];
      const newPet = createNewPetObject(pUser, egg.petSpecies);
      pUser.pets.push(newPet);
      pUser.showcasePetId = newPet.id;
      saveEconomy(eco);
      savePetStats(pStats);

      const sp = PET_SPECIES[egg.petSpecies];
      await interaction.update({
        attachments: [],
        ...buildMyBarnView(
          userId,
          displayName,
          newPet.id,
          `🎉🥚 **ฟักไข่สำเร็จ!!** ได้รับ **${sp.rarityLabel} ${sp.emoji} ${sp.name}** เข้าคอกแล้ว!!`
        ),
      });

      if (sp.rarity === "legendary" || sp.rarity === "rare") {
        await interaction.channel
          ?.send(
            `🥚✨ **ฟักไข่สัตว์วิเศษ!!** <@${userId}> ฟักไข่ได้รับ **${sp.rarityLabel} ${sp.emoji} ${sp.name}** เข้าคอกแล้ว!!`
          )
          .catch(() => {});
        if (onPetPublicEvent) onPetPublicEvent(interaction.channelId);
      }
      return true;
    }

    return false;
  }

  // ===== Buttons =====
  const parts = interaction.customId.split(":");
  const action = parts[1];

  if (action === "shop") {
    await respond(buildPetShopView(userId));
    return true;
  }

  if (action === "mybarn") {
    await respond(buildMyBarnView(userId, displayName));
    return true;
  }

  if (action === "back") {
    await respond(buildMyBarnView(userId, displayName, parts[2]));
    return true;
  }

  if (action === "hatch_menu") {
    await respond(buildHatchView(userId));
    return true;
  }

  if (action === "harvest_all") {
    const res = harvestAllBarnPets(userId);
    await respond(buildMyBarnView(userId, displayName, null, res.notice));
    return true;
  }

  if (action === "feed_menu") {
    await respond(buildFeedView(userId, parts[2]));
    return true;
  }

  if (action === "feed_pick") {
    const petId = parts[2];
    const foodKey = parts[3];
    await respond(buildFeedQtyView(userId, petId, foodKey));
    return true;
  }

  if (action === "feed_do" || action === "feed_do_all" || action === "feed_use") {
    const petId = parts[2];
    const foodKey = parts[3];
    const qty =
      action === "feed_do_all"
        ? 999999
        : action === "feed_do"
          ? parseInt(parts[4], 10) || 1
          : 1;
    await respond(applyFeedPet(userId, displayName, petId, foodKey, qty));
    return true;
  }

  if (action === "feed_custom") {
    const petId = parts[2];
    const foodKey = parts[3];
    const food = SHOP_ITEMS[foodKey];
    const eco = loadEconomy();
    const owned = getEconomyUser(eco, userId).inventory?.[foodKey] || 0;
    if (!food || owned <= 0) {
      await respond(buildFeedView(userId, petId));
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`pets:feed_modal:${petId}:${foodKey}`)
      .setTitle(`🍖 ป้อน ${food.name.replace(/^.\s*/, "")}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("feed_qty")
            .setLabel(`จำนวนชิ้นที่ต้องการป้อน (มี ×${owned} ชิ้น)`.slice(0, 45))
            .setPlaceholder(`ใส่ตัวเลข 1–${owned}`)
            .setStyle(TextInputStyle.Short)
            .setMaxLength(4)
            .setRequired(true)
            .setValue(String(Math.min(owned, 5)))
        )
      );
    await interaction.showModal(modal);
    return true;
  }

  // สลับโหมด พาไปด้วย vs ให้อยู่ที่คอก
  if (action === "toggle_mode") {
    const petId = parts[2];
    const pStats = loadPetStats();
    const pUser = getPetUser(pStats, userId);
    syncAllUserPets(pUser);
    const pet = pUser.pets.find((p) => p.id === petId);
    if (!pet || pet.dead) {
      await respond(buildMyBarnView(userId, displayName, petId, "❌ สัตว์ตัวนี้ไม่พร้อมออกศึก"));
      return true;
    }

    let notice = "";
    if (pUser.activeCompanionId === pet.id) {
      pUser.activeCompanionId = null;
      pet.lastHarvestAt = Date.now();
      notice = `🏡 ส่ง **${getPetDisplayName(pet)}** กลับเข้าคอกแล้ว! *(เริ่มนับรอบออกผลผลิตอย่างปลอดภัย)*`;
    } else {
      pUser.activeCompanionId = pet.id;
      notice = `🐾 พา **${getPetDisplayName(pet)}** ออกเดินทางไปด้วยแล้ว! *(จะตามไปช่วยออกสกิลสู้บอสใน #ดันเจี้ยน + รับ EXP สัตว์ทุกครั้งที่ชนะ!)*`;
    }
    savePetStats(pStats);
    await respond(buildMyBarnView(userId, displayName, pet.id, notice));
    return true;
  }

  // ปล่อย / ลบสัตว์เลี้ยงออกจากคอก (2 ขั้นตอนป้องกันกดพลาด!)
  if (action === "release_ask") {
    const petId = parts[2];
    await respond(buildReleaseConfirmView(userId, displayName, petId));
    return true;
  }

  if (action === "release_confirm") {
    const petId = parts[2];
    const pStats = loadPetStats();
    const pUser = getPetUser(pStats, userId);
    const idx = pUser.pets.findIndex((p) => p.id === petId);
    if (idx === -1) {
      await respond(buildMyBarnView(userId, displayName, null, "❌ ไม่พบสัตว์ตัวนี้ในคอกแล้ว"));
      return true;
    }
    const [removed] = pUser.pets.splice(idx, 1);
    const removedName = getPetDisplayName(removed);
    if (pUser.activeCompanionId === petId) {
      pUser.activeCompanionId = null;
    }
    if (pUser.showcasePetId === petId) {
      pUser.showcasePetId = pUser.pets[0]?.id || null;
    }
    savePetStats(pStats);

    await respond(
      buildMyBarnView(
        userId,
        displayName,
        pUser.showcasePetId,
        `🌲 ปล่อย **${removedName}** ออกจากคอกเรียบร้อยแล้ว! *(ตอนนี้ใช้พื้นที่คอก **${pUser.pets.length}/${pUser.barnSlots} ช่อง**)*`
      )
    );
    return true;
  }

  // ชุบชีวิตสัตว์เลี้ยง (ใช้ไอเทมเท่านั้น — จ่ายเงินชุบไม่ได้!)
  if (action === "revive") {
    const petId = parts[2];
    const eco = loadEconomy();
    const eUser = getEconomyUser(eco, userId);
    const pStats = loadPetStats();
    const pUser = getPetUser(pStats, userId);
    syncAllUserPets(pUser);
    const pet = pUser.pets.find((p) => p.id === petId);

    if (!pet || !pet.dead) {
      await respond(buildMyBarnView(userId, displayName, petId, "✅ สัตว์ตัวนี้ยังมีชีวิตอยู่ปกติเพื่อน!"));
      return true;
    }

    let usedItemName = "";
    if ((eUser.inventory.phoenix_tear || 0) > 0) {
      eUser.inventory.phoenix_tear -= 1;
      if (eUser.inventory.phoenix_tear <= 0) delete eUser.inventory.phoenix_tear;
      usedItemName = "💧 น้ำตาฟีนิกซ์";
    } else if ((eUser.inventory.phoenix_feather || 0) > 0) {
      eUser.inventory.phoenix_feather -= 1;
      if (eUser.inventory.phoenix_feather <= 0) delete eUser.inventory.phoenix_feather;
      usedItemName = "🪶 ขนนกฟีนิกซ์ชุบชีวิต";
    } else {
      await respond(
        buildMyBarnView(
          userId,
          displayName,
          petId,
          "❌ **ไม่มีไอเทมชุบชีวิต!** *(จ่ายเงินชุบไม่ได้ — ต้องใช้ **🪶 ขนนกฟีนิกซ์ชุบชีวิต** หรือ **💧 น้ำตาฟีนิกซ์** จากกล่องสุ่ม/นกฟีนิกซ์เท่านั้น!)*"
        )
      );
      return true;
    }

    pet.dead = false;
    pet.hunger = 100;
    pet.hungerUpdatedAt = Date.now();
    pet.starvedAt = 0;
    pet.lastHarvestAt = Date.now();
    saveEconomy(eco);
    savePetStats(pStats);

    await respond(
      buildMyBarnView(
        userId,
        displayName,
        pet.id,
        `✨🪶 ใช้ **${usedItemName}** ชุบชีวิต **${getPetDisplayName(pet)}** คืนชีพสำเร็จ!! *(ความอิ่มเต็ม 100% — อย่าลืมป้อนอาหารให้น้องด้วยนะ!)*`
      )
    );
    return true;
  }

  // เปิด Modal ตั้งชื่อสัตว์
  if (action === "rename") {
    const petId = parts[2];
    const pStats = loadPetStats();
    const pUser = getPetUser(pStats, userId);
    const pet = pUser.pets.find((p) => p.id === petId);
    if (!pet) {
      await respond(buildMyBarnView(userId, displayName, null, "❌ ไม่พบสัตว์ตัวนี้"));
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`pets:rename_modal:${pet.id}`)
      .setTitle("🏷️ ตั้งชื่อสัตว์เลี้ยงวิเศษ")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("pet_name")
            .setLabel("ใส่ชื่อใหม่ให้น้อง (สูงสุด 24 ตัวอักษร)")
            .setStyle(TextInputStyle.Short)
            .setMaxLength(24)
            .setRequired(true)
            .setValue(pet.customName || PET_SPECIES[pet.species]?.name || "")
        )
      );
    await interaction.showModal(modal);
    return true;
  }

  // สนามชนสัตว์ 1v1: เลือกสัตว์ที่จะส่งสู้ + เลือกยอดเดิมพัน
  if (action === "arena_menu") {
    const view = buildArenaMenuView(userId);
    if (!view) {
      await respond(
        buildMyBarnView(
          userId,
          displayName,
          null,
          "❌ ต้องมีสัตว์เลี้ยงที่ยังมีชีวิตอย่างน้อย 1 ตัวก่อนลง **⚔️ สนามชนสัตว์ 1v1**!"
        )
      );
      return true;
    }
    await respond(view);
    return true;
  }

  if (action === "arena_bet") {
    const bet = parseInt(parts[2], 10) || 200;
    const chosenPetId = parts[3] || "";
    const myPet = getBestAlivePet(userId, chosenPetId);
    if (!myPet) {
      await interaction.update({ content: "❌ ไม่พบสัตว์เลี้ยงที่พร้อมลงสนามแล้วเพื่อน!", embeds: [], components: [] });
      return true;
    }
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle(`⚔️ เลือกเพื่อนที่จะท้าชนสัตว์ (เดิมพัน ${fmt(bet)} G)`)
          .setDescription(
            `🐾 **สัตว์ที่คุณส่งลงสนาม:** **${getPetDisplayName(myPet)}** *(Lv.${myPet.level} • พลัง ${getPetPower(myPet)})*\n` +
              "เลือกคู่แข่งจากรายชื่อด้านล่างได้เลย!"
          )
          .setColor(0xe67e22),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder()
            .setCustomId(`pets:arena_pick:${bet}:${myPet.id}`)
            .setPlaceholder("เลือกเพื่อนที่จะท้าชนสัตว์...")
        ),
      ],
    });
    return true;
  }

  if (action === "arena_decline") {
    const duelId = parts[2];
    const duel = pendingArenaDuels.get(duelId);
    if (!duel) return true;
    if (userId !== duel.targetId && userId !== duel.challengerId) {
      await interaction.reply({ content: "❌ ไม่ใช่คู่แข่งในแมตช์นี้เพื่อน", flags: MessageFlags.Ephemeral });
      return true;
    }
    clearTimeout(duel.timer);
    pendingArenaDuels.delete(duelId);
    await interaction.update({
      content: "",
      embeds: [
        new EmbedBuilder()
          .setTitle("❌ ยกเลิกศึกชนสัตว์ 1v1")
          .setDescription(`<@${userId}> ปฏิเสธ/ยกเลิกคำท้าแล้ว`)
          .setColor(0x95a5a6),
      ],
      components: [],
    });
    if (onPetPublicEvent) onPetPublicEvent(duel.channelId);
    return true;
  }

  if (action === "arena_accept") {
    const duelId = parts[2];
    const duel = pendingArenaDuels.get(duelId);
    if (!duel) {
      await interaction.reply({ content: "⌛ คำท้านี้หมดเวลาไปแล้วเพื่อน", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (userId !== duel.targetId) {
      await interaction.reply({ content: "❌ รอเจ้าตัวที่ถูกท้ามากดรับคำท้านะเพื่อน", flags: MessageFlags.Ephemeral });
      return true;
    }
    clearTimeout(duel.timer);
    pendingArenaDuels.delete(duelId);

    const eco = loadEconomy();
    const eA = getEconomyUser(eco, duel.challengerId);
    const eB = getEconomyUser(eco, duel.targetId);
    if (eA.galleons < duel.bet || eB.galleons < duel.bet) {
      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกศึกชนสัตว์ (เงินเดิมพันไม่พอแล้ว)")
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      return true;
    }

    const pStats = loadPetStats();
    const uA = getPetUser(pStats, duel.challengerId);
    const uB = getPetUser(pStats, duel.targetId);
    syncAllUserPets(uA);
    syncAllUserPets(uB);

    const pickAlive = (u, preferredId) => {
      const alive = u.pets.filter((p) => !p.dead);
      if (preferredId) {
        const exact = alive.find((p) => p.id === preferredId);
        if (exact) return exact;
      }
      return alive.find((p) => p.id === u.activeCompanionId) || alive.sort((a, b) => getPetPower(b) - getPetPower(a))[0];
    };
    const petA = pickAlive(uA, duel.challengerPetId);
    const petB = pickAlive(uB, duel.targetPetId);
    if (!petA || !petB) {
      await interaction.update({ content: "❌ สัตว์เลี้ยงของฝ่ายใดฝ่ายหนึ่งไม่พร้อมสู้แล้ว", embeds: [], components: [] });
      return true;
    }

    const targetName = displayName;
    const sim = simulatePetArena(petA, duel.challengerName, petB, targetName);
    const winId = sim.aWon ? duel.challengerId : duel.targetId;
    const loseId = sim.aWon ? duel.targetId : duel.challengerId;
    const winPet = sim.aWon ? petA : petB;
    const losePet = sim.aWon ? petB : petA;
    const winUser = sim.aWon ? uA : uB;
    const loseUser = sim.aWon ? uB : uA;

    const eWin = sim.aWon ? eA : eB;
    const eLose = sim.aWon ? eB : eA;
    eLose.galleons -= duel.bet;
    eWin.galleons += duel.bet;
    winUser.arenaWins = (winUser.arenaWins || 0) + 1;
    loseUser.arenaLosses = (loseUser.arenaLosses || 0) + 1;
    const winLv = addPetXp(winPet, 60);
    const loseLv = addPetXp(losePet, 25);
    saveEconomy(eco);
    savePetStats(pStats);

    await interaction.update({
      content: "",
      embeds: [
        new EmbedBuilder()
          .setTitle(`🏆 ผลศึกชนสัตว์ 1v1: ${getPetDisplayName(winPet)} ชนะ!!`)
          .setDescription(
            `${sim.logs.join("\n")}\n\n` +
              `👑 **ผู้ชนะ:** <@${winId}> (${getPetDisplayName(winPet)}) รับ **+${fmt(duel.bet)} G** + **+60 EXP**${winLv ? ` 🎉Lv.${winPet.level}!` : ""}\n` +
              `💸 **ผู้แพ้:** <@${loseId}> (${getPetDisplayName(losePet)}) เสีย **-${fmt(duel.bet)} G** + **+25 EXP**${loseLv ? ` 🎉Lv.${losePet.level}!` : ""}`
          )
          .setColor(0xf1c40f),
      ],
      components: [],
    });
    if (onPetPublicEvent) onPetPublicEvent(duel.channelId);
    return true;
  }

  return false;
}

function cleanupPetsOnShutdown() {
  for (const d of pendingArenaDuels.values()) {
    clearTimeout(d.timer);
  }
  pendingArenaDuels.clear();
}

module.exports = {
  PET_SPECIES,
  COMMON_PET_KEYS,
  FOOD_KEYS,
  MAX_BARN_SLOTS,
  BARN_UPGRADE_COSTS,
  getPetStageInfo,
  getPetDisplayName,
  getPetPower,
  syncPetHungerState,
  syncAllUserPets,
  harvestAllBarnPets,
  getActiveCompanionPet,
  triggerCompanionSkillInDungeon,
  grantCompanionDungeonXp,
  isPetsLocked,
  setPetsLocked,
  isPetCommand,
  buildPetsPanelPayload,
  buildPetShopView,
  buildMyBarnView,
  handlePetCommand,
  handlePetInteraction,
  setOnPetPublicEvent,
  cleanupPetsOnShutdown,
};
