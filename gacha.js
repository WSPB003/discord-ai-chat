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
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  flushAllCaches,
  loadPanels,
  savePanels,
} = require("./storage");
const { SHOP_ITEMS } = require("./shop");

const ASSETS_DIR = path.join(__dirname, "assets");
const GACHA_BANNER_FILE = path.join(ASSETS_DIR, "gacha-banner.png");
const GACHA_BANNER_NAME = "gacha-banner.png";

const SSR_PITY_LIMIT = 30;
const activeOpenLocks = new Set(); // userId -> prevent double-click while animating
let onGachaPublicEvent = null;

function setOnGachaPublicEvent(cb) {
  onGachaPublicEvent = typeof cb === "function" ? cb : null;
}

function isGachaLocked() {
  return Boolean(loadPanels()?._gachaLocked);
}

function setGachaLocked(locked) {
  const panels = loadPanels();
  panels._gachaLocked = Boolean(locked);
  savePanels(panels);
  return panels._gachaLocked;
}

function isGachaAdmin(message) {
  if (message.guild?.ownerId === message.author.id) return true;
  if (message.member?.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const extraAdmins = (process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return extraAdmins.includes(message.author.id);
}

const GACHA_LOCKED_NOTICE =
  "🔒 **ระบบกล่องสุ่มเวทมนตร์ปิดปรับปรุงชั่วคราว!** รอแอดมินประกาศเปิดอีกครั้งเร็วๆ นี้นะเพื่อน";

const RARITIES = {
  common: { key: "common", label: "Common", emoji: "⚪", color: 0x95a5a6, beam: "⬜ แสงสีเงินอ่อน..." },
  rare: { key: "rare", label: "Rare", emoji: "🔵", color: 0x3498db, beam: "🔵 ลำแสงสีฟ้าเวทมนตร์พุ่งขึ้น!" },
  epic: { key: "epic", label: "Epic", emoji: "🟣", color: 0x9b59b6, beam: "🟣 ลำแสงสีม่วงเข้มสั่นสะเทือน!!" },
  ssr: { key: "ssr", label: "SSR", emoji: "🌟", color: 0xf1c40f, beam: "🌟✨ ลำแสงสีทองเจิดจรัสพุ่งทะลุเพดาน!!" },
  mythic: { key: "mythic", label: "MYTHIC", emoji: "👑", color: 0xff3b7f, beam: "👑🌈 แสงรุ้งจักรวาลระเบิดทั่วตรอกไดแอกอน!!!" },
};

const LOOT_POOLS = {
  common: [
    "choc_frog",
    "butterbeer_gold",
    "mine_magnet",
    "exp_candle",
    "rob_cloak",
    "gold_pouch_s",
    "armor_robe",
    "armor_house_cloak",
    "wand_willow",
  ],
  rare: [
    "elixir_stamina",
    "leprechaun_coin",
    "merlin_charm",
    "casino_fate_coin",
    "skill_coupon_50",
    "jail_key",
    "time_hourglass",
    "gem_bundle",
    "armor_shadow",
    "armor_seer_cloak",
    "armor_auror",
    "wand_frost",
    "wand_merfolk",
    "egg_niffler",
    "egg_hippogriff",
    "egg_wolf",
  ],
  epic: [
    "coma_cure",
    "dragon_blood",
    "upgrade_stone_100",
    "pierce_rune",
    "anti_heal_vial",
    "gold_pouch_l",
    "armor_dragon",
    "armor_moon_cloak",
    "armor_order_cloak",
    "ring_ravenclaw",
    "neck_time",
    "brace_dragon",
    "wand_thunder",
    "wand_bloodmoon",
    "wand_slytherin_fang",
    "egg_unicorn",
  ],
  ssr: [
    "phoenix_feather",
    "phoenix_tear",
    "titan_elixir",
    "armor_phoenix",
    "armor_merlin_robe",
    "wand_phoenix_gold",
    "wand_gryffindor_lion",
    "egg_phoenix",
    "egg_basilisk",
  ],
  mythic: [
    "wand_galaxy",
    "armor_hogwarts",
    "philosopher_shard",
    "egg_dragon",
  ],
};

// ===== ของ Exclusive เฉพาะกล่องพ่อมดชั้นสูง (10,000 G) =====
const WIZARD_EXCLUSIVE_POOLS = {};

// ===== ของ Exclusive เฉพาะหีบต้องห้าม SSR (100,000 G — เครื่องประดับ SSR/Mythic, ผ้าคลุมยมทูต & ไม้ตีแรงโคตร!) =====
const SSR_EXCLUSIVE_POOLS = {
  ssr: [
    "ring_armor_pierce",
    "neck_anti_heal",
    "brace_berserk",
    "wand_dark_phoenix",
    "wand_nebula",
  ],
  mythic: [
    "ring_resurrection",
    "neck_slytherin",
    "brace_phoenix",
    "armor_death_cloak",
    "wand_merlin_bolt",
    "wand_ancient_dragon",
    "wand_death_elder",
    "egg_emperor_dragon",
  ],
};

// ===== ของ Exclusive เฉพาะหีบเครื่องรางยมทูต [SSR] (ดรอปจากบอสดันเจี้ยนเครื่องรางยมทูตเท่านั้น • ซื้อไม่ได้!) =====
const HALLOWS_BOX_POOLS = {
  ssr: [
    "neck_erised_mind",
    "brace_hallows_unbind",
    "mind_ward_charm",
    "hallows_mass_feather",
    "upgrade_stone_pack",
  ],
  mythic: [
    "wand_true_elder",
    "armor_true_cloak",
    "ring_true_resurrection",
  ],
};

// ===== ⚔️ ของ Exclusive กล่องตีบอสระดับสูง 3 กล่อง (400,000 / 700,000 / 1,000,000 G) =====
const BOSS_SLAYER_POOLS = {
  ssr: [
    "wand_slayer_crimson",
    "armor_slayer_aegis",
    "ring_slayer_fang",
    "neck_slayer_curse",
    "brace_slayer_fury",
    "boss_slayer_elixir",
  ],
  mythic: [
    "wand_overlord_abyss",
    "armor_overlord_dragon",
    "ring_overlord_ruin",
    "neck_overlord_soul",
    "brace_overlord_titan",
  ],
};

const BOSS_OVERLORD_POOLS = {
  ssr: [
    "wand_slayer_crimson",
    "armor_slayer_aegis",
    "ring_slayer_fang",
    "neck_slayer_curse",
    "brace_slayer_fury",
    "boss_slayer_elixir",
    "boss_god_blessing",
  ],
  mythic: [
    "wand_overlord_abyss",
    "armor_overlord_dragon",
    "ring_overlord_ruin",
    "neck_overlord_soul",
    "brace_overlord_titan",
    "wand_emperor_cosmos",
    "armor_emperor_eclipse",
    "ring_emperor_infinity",
    "neck_emperor_god",
    "brace_emperor_apocalypse",
  ],
};

const BOSS_EMPEROR_POOLS = {
  ssr: [
    "boss_god_blessing",
    "boss_slayer_elixir",
    "wand_slayer_crimson",
    "armor_slayer_aegis",
  ],
  mythic: [
    "wand_emperor_cosmos",
    "armor_emperor_eclipse",
    "ring_emperor_infinity",
    "neck_emperor_god",
    "brace_emperor_apocalypse",
  ],
};

function getPoolForBoxRarity(boxKey, rarity) {
  if (boxKey === "hallows_box") {
    return HALLOWS_BOX_POOLS[rarity] || HALLOWS_BOX_POOLS.ssr;
  }
  if (boxKey === "boss_slayer_box") {
    return BOSS_SLAYER_POOLS[rarity] || BOSS_SLAYER_POOLS.ssr;
  }
  if (boxKey === "boss_overlord_box") {
    return BOSS_OVERLORD_POOLS[rarity] || BOSS_OVERLORD_POOLS.ssr;
  }
  if (boxKey === "boss_emperor_box") {
    return BOSS_EMPEROR_POOLS[rarity] || BOSS_EMPEROR_POOLS.mythic;
  }
  const base = LOOT_POOLS[rarity] || LOOT_POOLS.common;
  if (boxKey === "wizard_box" && WIZARD_EXCLUSIVE_POOLS[rarity]) {
    return [...base, ...WIZARD_EXCLUSIVE_POOLS[rarity]];
  }
  if (boxKey === "ssr_box" && SSR_EXCLUSIVE_POOLS[rarity]) {
    return [...base, ...SSR_EXCLUSIVE_POOLS[rarity]];
  }
  return base;
}

const ALL_GACHA_ITEM_KEYS = [
  ...new Set([
    ...Object.values(LOOT_POOLS).flat(),
    ...Object.values(WIZARD_EXCLUSIVE_POOLS).flat(),
    ...Object.values(SSR_EXCLUSIVE_POOLS).flat(),
    ...Object.values(HALLOWS_BOX_POOLS).flat(),
    ...Object.values(BOSS_SLAYER_POOLS).flat(),
    ...Object.values(BOSS_OVERLORD_POOLS).flat(),
    ...Object.values(BOSS_EMPEROR_POOLS).flat(),
  ]),
];

const GACHA_BOXES = {
  student_box: {
    key: "student_box",
    invKey: "box_student",
    emoji: "📦",
    name: "กล่องนักเรียนฮอกวอตส์",
    price: 4000,
    usesPity: false,
    rates: [
      { rarity: "common", weight: 64 },
      { rarity: "rare", weight: 26 },
      { rarity: "epic", weight: 8 },
      { rarity: "ssr", weight: 1.8 },
      { rarity: "mythic", weight: 0.2 },
    ],
    desc: "งบประหยัด • ลุ้นบัฟฟาร์มไว + 💎 อัญมณีตีบวก 100% + 💍📿🪬 เครื่องประดับ +MP (Epic) & สัตว์หายาก!",
  },
  wizard_box: {
    key: "wizard_box",
    invKey: "box_wizard",
    emoji: "🔮",
    name: "กล่องพ่อมดชั้นสูง",
    price: 10000,
    usesPity: false,
    rates: [
      { rarity: "common", weight: 24 },
      { rarity: "rare", weight: 46 },
      { rarity: "epic", weight: 21 },
      { rarity: "ssr", weight: 7.5 },
      { rarity: "mythic", weight: 1.5 },
    ],
    desc: "คุ้มสุด! ลุ้น 💍📿🪬 เครื่องประดับ +MP (Epic) + 💎 อัญมณีตีบวก 100% + 🗡️ เจาะเกราะ / 🩸 ตัดดูดเลือด + สัตว์หายาก!",
  },
  ssr_box: {
    key: "ssr_box",
    invKey: "box_ssr",
    emoji: "👑",
    name: "หีบต้องห้าม SSR",
    price: 100000,
    buyable: true,
    usesPity: true,
    rates: [
      { rarity: "epic", weight: 76 },
      { rarity: "ssr", weight: 20 },
      { rarity: "mythic", weight: 4 },
    ],
    desc: "การันตีขั้นต่ำ 🟣 Epic+ (ไม่มี Common/Rare!) • Pity 30 • ☠️ ไม้เอลเดอร์ยมทูต + 👑 มังกรจักรพรรดิ!",
  },
  boss_slayer_box: {
    key: "boss_slayer_box",
    invKey: "box_boss_slayer",
    emoji: "⚔️",
    name: "หีบนักล่าบอส",
    price: 400000,
    buyable: true,
    usesPity: false,
    rates: [
      { rarity: "ssr", weight: 70 },
      { rarity: "mythic", weight: 30 },
    ],
    desc: "กล่องตีบอส! การันตี 🌟 SSR 70% / 👑 MYTHIC 30% • เกียร์ตีบอสเจาะเกราะ ดูดเลือด ตัดฮีล & น้ำยาคลั่ง +75% DMG!",
  },
  boss_overlord_box: {
    key: "boss_overlord_box",
    invKey: "box_boss_overlord",
    emoji: "🔥",
    name: "หีบราชันย์สังหารบอส",
    price: 700000,
    buyable: true,
    usesPity: false,
    rates: [
      { rarity: "ssr", weight: 45 },
      { rarity: "mythic", weight: 55 },
    ],
    desc: "กล่องตีบอสขั้นสูง! 🌟 SSR 45% / 👑 MYTHIC 55% • ลุ้นเซตราชันย์อเวจี & เซตจักรพรรดิ + ตราเทพ +110% DMG!",
  },
  boss_emperor_box: {
    key: "boss_emperor_box",
    invKey: "box_boss_emperor",
    emoji: "🌌",
    name: "หีบจักรพรรดิพิชิตอเวจี",
    price: 1000000,
    buyable: true,
    usesPity: false,
    rates: [
      { rarity: "ssr", weight: 15 },
      { rarity: "mythic", weight: 85 },
    ],
    desc: "สุดยอดกล่องตีบอส! การันตี 👑 MYTHIC+ 85% / 🌟 SSR 15% • เซตจักรพรรดิทลายดาราแรงสุดในเกมสำหรับบอสชั้นลึก!",
  },
  hallows_box: {
    key: "hallows_box",
    invKey: "box_hallows",
    emoji: "🕯️",
    name: "หีบเครื่องรางยมทูต SSR",
    price: 0,
    buyable: false,
    usesPity: false,
    rates: [
      { rarity: "ssr", weight: 82 },
      { rarity: "mythic", weight: 18 },
    ],
    desc: "ซื้อไม่ได้! ดรอปเฉพาะบอส ⚯ ดันเจี้ยนเครื่องรางยมทูต • การันตี 🌟 SSR 82% / 👑 MYTHIC 18% (ลุ้น 3 เครื่องรางยมทูตแท้!)",
  },
};

const BOX_INV_KEYS = {
  student_box: "box_student",
  wizard_box: "box_wizard",
  ssr_box: "box_ssr",
  boss_slayer_box: "box_boss_slayer",
  boss_overlord_box: "box_boss_overlord",
  boss_emperor_box: "box_boss_emperor",
  hallows_box: "box_hallows",
};

const BOX_ORDER = [
  "student_box",
  "wizard_box",
  "ssr_box",
  "boss_slayer_box",
  "boss_overlord_box",
  "boss_emperor_box",
  "hallows_box",
];
const MAX_STASH_BUY_QTY = 50;
const MAX_STASH_OPEN_QTY = 10;

function getStoredBoxCounts(user) {
  const counts = {};
  let total = 0;
  for (const boxKey of BOX_ORDER) {
    const invKey = BOX_INV_KEYS[boxKey];
    const qty = Math.max(0, Number(user?.inventory?.[invKey]) || 0);
    counts[boxKey] = qty;
    total += qty;
  }
  return { counts, total };
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickRarityForBox(box, currentPity) {
  if (box.usesPity && currentPity + 1 >= SSR_PITY_LIMIT) {
    return {
      rarity: Math.random() < 0.25 ? "mythic" : "ssr",
      wasPity: true,
    };
  }
  const total = box.rates.reduce((sum, r) => sum + r.weight, 0);
  let roll = Math.random() * total;
  for (const entry of box.rates) {
    roll -= entry.weight;
    if (roll <= 0) return { rarity: entry.rarity, wasPity: false };
  }
  return { rarity: box.rates[0].rarity, wasPity: false };
}

function rollFreeBoxDrop(boxKey = "ssr_box") {
  const box = GACHA_BOXES[boxKey] || GACHA_BOXES.ssr_box;
  const { rarity } = pickRarityForBox(box, 0);
  const pool = getPoolForBoxRarity(box.key, rarity);
  const itemKey = pool[randInt(0, pool.length - 1)];
  const item = SHOP_ITEMS[itemKey];
  const rarityInfo = RARITIES[rarity] || RARITIES.epic;
  return { itemKey, item, rarity, rarityInfo };
}

function rollBoxItem(boxKey, userId) {
  if (isGachaLocked()) {
    return { ok: false, error: GACHA_LOCKED_NOTICE };
  }
  const box = GACHA_BOXES[boxKey];
  if (!box) return { ok: false, error: "❌ ไม่พบกล่องสุ่มนี้" };
  if (box.buyable === false) {
    return {
      ok: false,
      error: `❌ ${box.emoji} **${box.name}** ไม่สามารถซื้อด้วยเงินได้! ต้องปราบบอสใน **⚯ ดันเจี้ยนเครื่องรางยมทูต** เพื่อลุ้นดรอปแล้วเปิดจากคลังเท่านั้น!`,
    };
  }

  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);

  if (user.galleons < box.price) {
    return {
      ok: false,
      error: `❌ เงินไม่พอเปิด ${box.emoji} **${box.name}** *(ต้องใช้ **${fmt(box.price)} G** • มี **${fmt(user.galleons)} G**)*`,
    };
  }

  user.galleons -= box.price;
  user.gachaPulls = (user.gachaPulls || 0) + 1;

  const { rarity, wasPity } = pickRarityForBox(box, user.gachaPity || 0);
  if (box.usesPity) {
    if (rarity === "ssr" || rarity === "mythic") {
      user.gachaPity = 0;
    } else {
      user.gachaPity = (user.gachaPity || 0) + 1;
    }
  }

  const pool = getPoolForBoxRarity(boxKey, rarity);
  const itemKey = pool[randInt(0, pool.length - 1)];
  const item = SHOP_ITEMS[itemKey];
  const hadBefore = (user.inventory[itemKey] || 0) > 0;

  user.inventory[itemKey] = (user.inventory[itemKey] || 0) + 1;
  saveEconomy(eco);
  flushAllCaches();

  return {
    ok: true,
    box,
    rarity,
    wasPity,
    itemKey,
    item,
    hadBefore,
    galleonsLeft: user.galleons,
    pityNow: user.gachaPity,
    totalPulls: user.gachaPulls,
  };
}

function buyBoxToInventory(boxKey, userId, requestedQty = 1) {
  if (isGachaLocked()) {
    return { ok: false, error: GACHA_LOCKED_NOTICE };
  }
  const box = GACHA_BOXES[boxKey];
  if (!box || !box.invKey) return { ok: false, error: "❌ ไม่พบกล่องสุ่มนี้" };
  if (box.buyable === false) {
    return {
      ok: false,
      error: `❌ ${box.emoji} **${box.name}** ไม่สามารถซื้อด้วยเงินได้! ต้องปราบบอสใน **⚯ ดันเจี้ยนเครื่องรางยมทูต** เพื่อลุ้นดรอปเท่านั้น!`,
    };
  }

  const qty = Math.floor(Number(requestedQty));
  if (!Number.isFinite(qty) || qty < 1 || qty > MAX_STASH_BUY_QTY) {
    return {
      ok: false,
      error: `❌ กรุณาระบุจำนวนตั้งแต่ **1 ถึง ${MAX_STASH_BUY_QTY} กล่อง** ครับ`,
    };
  }

  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const totalCost = box.price * qty;

  if (user.galleons < totalCost) {
    return {
      ok: false,
      error: `❌ เงินไม่พอซื้อ ${box.emoji} **${box.name}** ×${qty} *(ต้องใช้ **${fmt(totalCost)} G** • มี **${fmt(user.galleons)} G**)*`,
    };
  }

  user.galleons -= totalCost;
  user.inventory[box.invKey] = (user.inventory[box.invKey] || 0) + qty;
  saveEconomy(eco);
  flushAllCaches();

  return {
    ok: true,
    box,
    invKey: box.invKey,
    qty,
    totalCost,
    ownedNow: user.inventory[box.invKey],
    galleonsLeft: user.galleons,
  };
}

function openStoredBox(boxKey, userId, requestedQty = 1) {
  if (isGachaLocked()) {
    return { ok: false, error: GACHA_LOCKED_NOTICE };
  }
  const box = GACHA_BOXES[boxKey];
  if (!box || !box.invKey) return { ok: false, error: "❌ ไม่พบกล่องสุ่มนี้" };

  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const owned = Math.max(0, Number(user.inventory?.[box.invKey]) || 0);
  if (owned <= 0) {
    return {
      ok: false,
      error: `❌ ไม่มี ${box.emoji} **${box.name}** เก็บไว้ในคลังเลยเพื่อน!`,
    };
  }

  const qty = Math.min(
    MAX_STASH_OPEN_QTY,
    owned,
    Math.max(1, Math.floor(Number(requestedQty) || 1))
  );

  user.inventory[box.invKey] = owned - qty;
  if (user.inventory[box.invKey] <= 0) delete user.inventory[box.invKey];

  const results = [];
  for (let i = 0; i < qty; i++) {
    user.gachaPulls = (user.gachaPulls || 0) + 1;
    const { rarity, wasPity } = pickRarityForBox(box, user.gachaPity || 0);
    if (box.usesPity) {
      if (rarity === "ssr" || rarity === "mythic") {
        user.gachaPity = 0;
      } else {
        user.gachaPity = (user.gachaPity || 0) + 1;
      }
    }
    const pool = getPoolForBoxRarity(boxKey, rarity);
    const itemKey = pool[randInt(0, pool.length - 1)];
    const item = SHOP_ITEMS[itemKey];
    const hadBefore = (user.inventory[itemKey] || 0) > 0;
    user.inventory[itemKey] = (user.inventory[itemKey] || 0) + 1;
    results.push({ rarity, wasPity, itemKey, item, hadBefore });
  }

  saveEconomy(eco);
  flushAllCaches();

  return {
    ok: true,
    box,
    invKey: box.invKey,
    count: qty,
    results,
    storedLeft: user.inventory[box.invKey] || 0,
    galleonsLeft: user.galleons,
    pityNow: user.gachaPity || 0,
    totalPulls: user.gachaPulls || 0,
  };
}

function buildGachaBannerAttachment() {
  if (!fs.existsSync(GACHA_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(GACHA_BANNER_FILE, {
      name: GACHA_BANNER_NAME,
    }),
    url: `attachment://${GACHA_BANNER_NAME}`,
  };
}

function buildGachaMenuView(userId, notice = "") {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const banner = buildGachaBannerAttachment();
  const header = notice ? `${notice}\n\n` : "";
  const stored = getStoredBoxCounts(user);
  const storedParts = BOX_ORDER.filter((bk) => stored.counts[bk] > 0).map(
    (bk) => `${GACHA_BOXES[bk].emoji} ×${stored.counts[bk]}`
  );
  const storedLine =
    stored.total > 0
      ? `🎒 **กล่องที่เก็บไว้ในคลัง (${stored.total} กล่อง):** ${storedParts.join(" • ")}\n`
      : "";

  const embed = new EmbedBuilder()
    .setTitle("🎁 คลังกล่องสุ่มเวทมนตร์ตรอกไดแอกอน | Hogwarts Mystery Vault")
    .setDescription(
      `${header}💰 เงินสดของคุณ: **${fmt(user.galleons)} G** | 🎯 Pity หีบต้องห้าม: **${user.gachaPity}/${SSR_PITY_LIMIT}** *(เปิดไปแล้ว ${fmt(user.gachaPulls)} ครั้ง)*\n` +
        `${storedLine}\n` +
        `**📦 กล่องทั่วไป & หีบ SSR:**\n` +
        `• 📦 **นักเรียน (\`${fmt(GACHA_BOXES.student_box.price)} G\`):** งบประหยัด ลุ้นบัฟฟาร์ม + ตีบวก 100% + เครื่องประดับ +MP\n` +
        `• 🔮 **พ่อมดชั้นสูง (\`${fmt(GACHA_BOXES.wizard_box.price)} G\`):** เรต Rare/Epic สูง ลุ้นตีบวก 100% & สัตว์หายาก\n` +
        `• 👑 **หีบต้องห้าม SSR (\`${fmt(GACHA_BOXES.ssr_box.price)} G\`):** การันตี Epic+ • Pity 30 • ☠️ ไม้เอลเดอร์ยมทูต + 👑 มังกรจักรพรรดิ\n\n` +
        `**⚔️ กล่องตีบอสระดับเทพ (400K – 1M • การันตี SSR/MYTHIC+ ล้วนๆ!!):**\n` +
        `• ⚔️ **หีบนักล่าบอส (\`400,000 G\`):** 🌟 SSR 70% / 👑 MYTHIC 30% *(เกียร์สังหารบอส + น้ำยาคลั่ง +75% DMG)*\n` +
        `• 🔥 **หีบราชันย์สังหารบอส (\`700,000 G\`):** 🌟 SSR 45% / 👑 MYTHIC 55% *(ลุ้นเซตราชันย์ & จักรพรรดิ + ตราเทพ +110%)*\n` +
        `• 🌌 **หีบจักรพรรดิพิชิตอเวจี (\`1,000,000 G\`):** 👑 **MYTHIC+ 85%** / 🌟 SSR 15% *(เซตจักรพรรดิทลายดาราแรงสุดในเกม!)*\n` +
        `• 🕯️ **หีบเครื่องรางยมทูต SSR (\`ดรอปบอสเท่านั้น!\`):** 🌟 SSR 82% / 👑 MYTHIC 18% *(เฉพาะบอสดันเจี้ยนเครื่องรางยมทูต)*\n\n` +
        `⚡ **แถวปุ่มบน (เปิดสด):** จ่ายเงินแล้วหมุนเปิดทันที\n` +
        `📍 **ซื้อเก็บ / กล่องดรอปจากบอสไปอยู่ไหน?** จะเก็บไว้ใน **📦 คลังเก็บของ** → กดปุ่ม **🎒 เปิดกล่องในคลัง** ด้านล่าง *(หรือหน้า #ตรอกไดแอกอน / ในคลังเก็บของ)* เพื่อเปิดทีละ 1 หรือเปิดรวด ×5 / ×10 ได้เลย!`
    )
    .setColor(0x9b59b6);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:open:student_box")
      .setLabel("เปิดสด: นักเรียน (4K)")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < GACHA_BOXES.student_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:wizard_box")
      .setLabel("เปิดสด: พ่อมด (10K)")
      .setEmoji("🔮")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons < GACHA_BOXES.wizard_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:ssr_box")
      .setLabel("เปิดสด: หีบ SSR (100K)")
      .setEmoji("👑")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.ssr_box.price)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:open:boss_slayer_box")
      .setLabel("เปิดสด: นักล่าบอส (400K)")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < GACHA_BOXES.boss_slayer_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:boss_overlord_box")
      .setLabel("เปิดสด: ราชันย์ (700K)")
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.boss_overlord_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:boss_emperor_box")
      .setLabel("เปิดสด: จักรพรรดิ (1M)")
      .setEmoji("🌌")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.boss_emperor_box.price)
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_menu")
      .setLabel("ซื้อเก็บเข้าคลัง")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("gacha:stash_open_menu")
      .setLabel(
        stored.total > 0
          ? `เปิดกล่องในคลัง (${stored.total})`
          : "เปิดกล่องในคลัง"
      )
      .setEmoji("🎒")
      .setStyle(stored.total > 0 ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("gacha:rates")
      .setLabel("อัตราออก")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2, row3],
    files: banner ? [banner.attachment] : [],
  };
}

function buildStashBuyMenuView(userId, notice = "") {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const stored = getStoredBoxCounts(user);
  const header = notice ? `${notice}\n\n` : "";
  const storedSummary =
    BOX_ORDER.filter((bk) => stored.counts[bk] > 0)
      .map((bk) => `${GACHA_BOXES[bk].emoji} ×${stored.counts[bk]}`)
      .join(" • ") || "*ยังไม่มีกล่องในคลัง*";

  const embed = new EmbedBuilder()
    .setTitle("🛒 ซื้อกล่องสุ่มเก็บเข้าคลัง (Stash Mystery Boxes)")
    .setDescription(
      `${header}💰 เงินสดของคุณ: **${fmt(user.galleons)} G**\n` +
        `🎒 **กล่องในคลังตอนนี้:** ${storedSummary}\n\n` +
        `📦 **ซื้อแล้วเก็บที่ไหน?** กล่องที่ซื้อจะถูกเก็บไว้ใน **📦 คลังเก็บของ** อัตโนมัติ *(ส่งให้เพื่อน / ใส่อั่งเปาได้ • ขายคืนร้านไม่ได้)*\n` +
        `👉 **กดเปิดที่ไหน?** กดปุ่ม **🎒 เปิดกล่องในคลัง** ด้านล่างนี้, หน้า **#ตรอกไดแอกอน**, หรือใน **📦 คลังเก็บของ** ได้เลย!\n\n` +
        `เลือกชนิดกล่องที่ต้องการซื้อเก็บด้านล่าง *(แถวบน: กล่องทั่วไป/SSR • แถวล่าง: ⚔️ กล่องตีบอส 400K / 700K / 1M)*`
    )
    .setColor(0x3498db);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:student_box")
      .setLabel(`นักเรียน (${fmt(GACHA_BOXES.student_box.price)} G)`)
      .setEmoji("📦")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < GACHA_BOXES.student_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:wizard_box")
      .setLabel(`พ่อมด (${fmt(GACHA_BOXES.wizard_box.price)} G)`)
      .setEmoji("🔮")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons < GACHA_BOXES.wizard_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:ssr_box")
      .setLabel(`หีบ SSR (${fmt(GACHA_BOXES.ssr_box.price)} G)`)
      .setEmoji("👑")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.ssr_box.price)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:boss_slayer_box")
      .setLabel("นักล่าบอส (400K)")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < GACHA_BOXES.boss_slayer_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:boss_overlord_box")
      .setLabel("ราชันย์บอส (700K)")
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.boss_overlord_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_pick:boss_emperor_box")
      .setLabel("จักรพรรดิ (1M)")
      .setEmoji("🌌")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.boss_emperor_box.price)
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:stash_open_menu")
      .setLabel(
        stored.total > 0
          ? `เปิดกล่องในคลัง (${stored.total})`
          : "เปิดกล่องในคลัง"
      )
      .setEmoji("🎁")
      .setStyle(stored.total > 0 ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("gacha:menu")
      .setLabel("กลับหน้ากล่องสุ่ม")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2, row3], files: [] };
}

function buildStashBuyQtyView(userId, boxKey, notice = "") {
  const box = GACHA_BOXES[boxKey];
  if (!box) return buildStashBuyMenuView(userId, "❌ ไม่พบกล่องสุ่มนี้");
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const owned = Math.max(0, Number(user.inventory?.[box.invKey]) || 0);
  const maxAfford = Math.min(MAX_STASH_BUY_QTY, Math.floor(user.galleons / box.price));
  const header = notice ? `${notice}\n\n` : "";

  const embed = new EmbedBuilder()
    .setTitle(`🛒 เลือกจำนวนซื้อเก็บ: ${box.emoji} ${box.name}`)
    .setDescription(
      `${header}💰 **ราคาต่อกล่อง:** **${fmt(box.price)} G** *(เงินสดของคุณ: **${fmt(user.galleons)} G**)*\n` +
        `🎒 **มีเก็บในคลังตอนนี้:** **×${owned} กล่อง**\n` +
        `🔢 **ซื้อได้สูงสุดตอนนี้:** **${maxAfford} กล่อง** *(สูงสุด ${MAX_STASH_BUY_QTY} กล่อง/ครั้ง)*\n\n` +
        `📦 *เมื่อซื้อแล้วกล่องจะถูกเก็บไว้ใน **คลังเก็บของ** — กดปุ่มสีเขียว **🎁 เปิดกล่องนี้เลย** ด้านล่าง หรือเปิดจาก **📦 คลังเก็บของ / หน้า #ตรอกไดแอกอน** ได้ทุกเมื่อ!*`
    )
    .setColor(0x2ecc71);

  const qtyRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gacha:stash_buy_qty:${boxKey}:1`)
      .setLabel(`ซื้อเก็บ ×1 (${fmt(box.price)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(maxAfford < 1),
    new ButtonBuilder()
      .setCustomId(`gacha:stash_buy_qty:${boxKey}:5`)
      .setLabel(`ซื้อเก็บ ×5 (${fmt(box.price * 5)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(maxAfford < 5),
    new ButtonBuilder()
      .setCustomId(`gacha:stash_buy_qty:${boxKey}:10`)
      .setLabel(`ซื้อเก็บ ×10 (${fmt(box.price * 10)} G)`)
      .setStyle(ButtonStyle.Success)
      .setDisabled(maxAfford < 10)
  );

  const ctrlRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gacha:stash_buy_modal:${boxKey}`)
      .setLabel("พิมพ์จำนวนเอง")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(maxAfford < 1),
    new ButtonBuilder()
      .setCustomId(`gacha:stash_open_single:${boxKey}`)
      .setLabel(owned > 0 ? `เปิดกล่องนี้เลย (×${owned})` : "เปิดกล่องนี้เลย")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success)
      .setDisabled(owned <= 0),
    new ButtonBuilder()
      .setCustomId("gacha:stash_open_menu")
      .setLabel("กล่องในคลังทั้งหมด")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("gacha:stash_buy_menu")
      .setLabel("เลือกกล่องอื่น")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [qtyRow, ctrlRow], files: [] };
}

function getBoxShortName(bk) {
  const map = {
    student_box: "นักเรียน",
    wizard_box: "พ่อมด",
    ssr_box: "หีบ SSR",
    boss_slayer_box: "นักล่าบอส",
    boss_overlord_box: "ราชันย์บอส",
    boss_emperor_box: "จักรพรรดิ",
    hallows_box: "หีบยมทูต",
  };
  return map[bk] || bk;
}

function buildStashOpenSingleBoxView(userId, boxKey, notice = "") {
  const box = GACHA_BOXES[boxKey];
  if (!box) return buildStashOpenMenuView(userId, "❌ ไม่พบกล่องสุ่มนี้");
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const qty = Math.max(0, Number(user.inventory?.[box.invKey]) || 0);
  if (qty <= 0) {
    return buildStashOpenMenuView(
      userId,
      notice || `❌ ไม่มี ${box.emoji} **${box.name}** เหลือในคลังแล้ว`
    );
  }
  const shortName = getBoxShortName(boxKey);
  const header = notice ? `${notice}\n\n` : "";

  const embed = new EmbedBuilder()
    .setTitle(`🎁 เปิดกล่องในคลัง: ${box.emoji} ${box.name}`)
    .setDescription(
      `${header}🎒 **จำนวนในคลัง:** **×${qty} กล่อง**\n` +
        `✨ ${box.desc}\n\n` +
        "เลือกจำนวนที่ต้องการเปิดด้านล่างได้เลยครับ!"
    )
    .setColor(0xf1c40f);

  const openRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gacha:stash_open:${boxKey}:1`)
      .setLabel(`เปิด ${shortName} ×1`)
      .setEmoji(box.emoji)
      .setStyle(ButtonStyle.Danger)
  );
  if (qty >= 5) {
    openRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`gacha:stash_open:${boxKey}:5`)
        .setLabel("เปิด ×5")
        .setStyle(ButtonStyle.Success)
    );
  }
  if (qty >= 10) {
    openRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`gacha:stash_open:${boxKey}:10`)
        .setLabel("เปิด ×10")
        .setStyle(ButtonStyle.Success)
    );
  } else if (qty >= 2 && qty !== 5) {
    openRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`gacha:stash_open:${boxKey}:${qty}`)
        .setLabel(`เปิดทั้งหมด (×${qty})`)
        .setStyle(ButtonStyle.Success)
    );
  }

  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:stash_open_menu")
      .setLabel("เลือกกล่องอื่นในคลัง")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [openRow, navRow], files: [] };
}

function buildStashOpenMenuView(userId, notice = "") {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const stored = getStoredBoxCounts(user);
  const header = notice ? `${notice}\n\n` : "";

  const lines = BOX_ORDER.map((bk) => {
    const b = GACHA_BOXES[bk];
    const qty = stored.counts[bk];
    return `${b.emoji} **${b.name}:** ${qty > 0 ? `**×${qty} กล่อง**` : "*ไม่มีในคลัง*"}`;
  });

  const embed = new EmbedBuilder()
    .setTitle("🎁 เปิดกล่องสุ่มที่เก็บไว้ในคลัง")
    .setDescription(
      `${header}🎯 Pity หีบต้องห้าม: **${user.gachaPity || 0}/${SSR_PITY_LIMIT}** | 💰 เงินสด: **${fmt(user.galleons)} G**\n\n` +
        `${lines.join("\n")}\n\n` +
        (stored.total > 0
          ? "กดเลือกเปิดทีละ **×1** *(มีอนิเมชันลุ้นเต็มรูปแบบ)* หรือเปิดรวดเดียว **×5 / ×10** ได้เลย!"
          : "ยังไม่มีกล่องสุ่มเก็บไว้ในคลังเลย! กด **🛒 ซื้อกล่องเก็บเข้าคลัง** เพื่อซื้อเก็บไว้ก่อนได้เลย")
    )
    .setColor(stored.total > 0 ? 0xf1c40f : 0x95a5a6);

  const ownedKeys = BOX_ORDER.filter((bk) => stored.counts[bk] > 0);
  const components = [];

  if (ownedKeys.length > 4) {
    // ถ้ามีกล่องมากกว่า 4 ชนิดพร้อมกัน ใช้ SelectMenu เพื่อไม่เกินลิมิต 5 ActionRow ของ Discord!
    const options = ownedKeys.map((bk) => {
      const b = GACHA_BOXES[bk];
      return {
        label: `${b.name} (มี ×${stored.counts[bk]} กล่อง)`.slice(0, 100),
        description: b.desc.slice(0, 100),
        value: bk,
        emoji: b.emoji,
      };
    });
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("gacha:stash_open_pick")
          .setPlaceholder("🎁 เลือกชนิดกล่องในคลังที่จะเปิด...")
          .addOptions(options)
      )
    );
  } else {
    for (const bk of ownedKeys) {
      const qty = stored.counts[bk];
      const b = GACHA_BOXES[bk];
      const shortName = getBoxShortName(bk);
      const isHighTier =
        bk === "ssr_box" ||
        bk === "hallows_box" ||
        bk.startsWith("boss_");
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`gacha:stash_open:${bk}:1`)
          .setLabel(`เปิด ${shortName} ×1`)
          .setEmoji(b.emoji)
          .setStyle(isHighTier ? ButtonStyle.Danger : ButtonStyle.Primary)
      );
      if (qty >= 5) {
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`gacha:stash_open:${bk}:5`)
            .setLabel("เปิด ×5")
            .setStyle(ButtonStyle.Success)
        );
      }
      if (qty >= 10) {
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`gacha:stash_open:${bk}:10`)
            .setLabel("เปิด ×10")
            .setStyle(ButtonStyle.Success)
        );
      } else if (qty >= 2 && qty !== 5) {
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`gacha:stash_open:${bk}:${qty}`)
            .setLabel(`เปิดทั้งหมด (×${qty})`)
            .setStyle(ButtonStyle.Success)
        );
      }
      components.push(row);
    }
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("gacha:stash_buy_menu")
        .setLabel("ซื้อกล่องเก็บเพิ่ม")
        .setEmoji("🛒")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("gacha:menu")
        .setLabel("หน้ากล่องสุ่ม")
        .setEmoji("🎁")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("vault:menu:open")
        .setLabel("คลังเก็บของ")
        .setEmoji("📦")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components, files: [] };
}

function buildGachaRatesView() {
  const fmtList = (keys) =>
    keys.map((k) => SHOP_ITEMS[k]?.name || k).join(" • ").slice(0, 1020);
  const ssrOnlyAll = [
    ...SSR_EXCLUSIVE_POOLS.mythic,
    ...SSR_EXCLUSIVE_POOLS.ssr,
  ];
  const hallowsAll = [
    ...HALLOWS_BOX_POOLS.mythic,
    ...HALLOWS_BOX_POOLS.ssr,
  ];

  const embed = new EmbedBuilder()
    .setTitle("📜 อัตราการออก & รายชื่อไอเทมกล่องสุ่มเวทมนตร์")
    .setDescription(
      `• 📦 **นักเรียน (\`${fmt(GACHA_BOXES.student_box.price)} G\`):** ⚪ 64% | 🔵 26% | 🟣 8% | 🌟 1.8% | 👑 0.2%\n` +
        `• 🔮 **พ่อมดชั้นสูง (\`${fmt(GACHA_BOXES.wizard_box.price)} G\`):** ⚪ 24% | 🔵 46% | 🟣 21% | 🌟 7.5% | 👑 1.5%\n` +
        `• 👑 **หีบต้องห้าม SSR (\`${fmt(GACHA_BOXES.ssr_box.price)} G\`):** 🟣 **76%** | 🌟 **20%** | 👑 **4%** *(Pity 30)*\n` +
        `• ⚔️ **หีบนักล่าบอส (\`400,000 G\`):** 🌟 **SSR 70%** | 👑 **MYTHIC 30%**\n` +
        `• 🔥 **หีบราชันย์สังหารบอส (\`700,000 G\`):** 🌟 **SSR 45%** | 👑 **MYTHIC 55%**\n` +
        `• 🌌 **หีบจักรพรรดิพิชิตอเวจี (\`1,000,000 G\`):** 🌟 **SSR 15%** | 👑 **MYTHIC+ 85%**\n` +
        `• ⚯ **หีบเครื่องรางยมทูต SSR (\`ดรอปบอสเท่านั้น!\`):** 🌟 **82%** | 👑 **18%**`
    )
    .addFields(
      { name: "🌌 เซตจักรพรรดิพิชิตอเวจี [MYTHIC+] (700K / 1M)", value: fmtList(BOSS_EMPEROR_POOLS.mythic) },
      { name: "🔥 เซตราชันย์สังหารบอส [MYTHIC] (400K / 700K)", value: fmtList(BOSS_SLAYER_POOLS.mythic) },
      { name: "⚔️ ของตีบอสระดับ [SSR] (400K / 700K / 1M)", value: fmtList(BOSS_OVERLORD_POOLS.ssr) },
      { name: "⚯ เฉพาะหีบเครื่องรางยมทูต SSR (ดรอปบอสเท่านั้น!)", value: fmtList(hallowsAll) },
      { name: "👑 เฉพาะหีบต้องห้าม SSR (100,000 G)", value: fmtList(ssrOnlyAll) },
      { name: "🟣🌟👑 ตู้หลัก (นักเรียน / พ่อมด / หีบ SSR)", value: fmtList([...LOOT_POOLS.mythic, ...LOOT_POOLS.ssr, ...LOOT_POOLS.epic]) }
    )
    .setColor(0xf1c40f);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:menu")
      .setLabel("กลับหน้าเปิดกล่องสุ่ม")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row], files: [] };
}

function makeRouletteStrip(highlightEmoji) {
  const icons = ["⚪", "🔵", "🟣", "🌟", "👑", "🛡️", "🪄", "🥚", "🪶", "🔮"];
  const pick = () => icons[randInt(0, icons.length - 1)];
  return `\`[ ${pick()} | ${pick()} | ▶ ${highlightEmoji} ◀ | ${pick()} | ${pick()} ]\``;
}

function isGachaCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!gacha" ||
    cmd === "!กล่องสุ่ม" ||
    cmd === "!สุ่มกล่อง" ||
    cmd === "!box" ||
    cmd === "!ปิดกล่องสุ่ม" ||
    cmd === "!เปิดกล่องสุ่ม"
  );
}

async function handleGachaCommand(message) {
  const parts = message.content.trim().toLowerCase().split(/\s+/);
  const cmd = parts[0];
  const sub = parts[1] || "";

  if (
    cmd === "!ปิดกล่องสุ่ม" ||
    (cmd === "!gacha" && (sub === "close" || sub === "lock" || sub === "off" || sub === "ปิด"))
  ) {
    if (!isGachaAdmin(message)) {
      await message.reply("❌ เฉพาะแอดมินเท่านั้นที่ปิด/เปิดระบบกล่องสุ่มได้นะเพื่อน");
      return;
    }
    setGachaLocked(true);
    await message.reply("🔒 **ปิดระบบกล่องสุ่มเวทมนตร์ชั่วคราวเรียบร้อยแล้ว!** *(ผู้เล่นจะกดเปิดกล่องไม่ได้จนกว่าจะพิมพ์ `!เปิดกล่องสุ่ม` หรือ `!gacha open`)*");
    return;
  }

  if (
    cmd === "!เปิดกล่องสุ่ม" ||
    (cmd === "!gacha" && (sub === "open" || sub === "unlock" || sub === "on" || sub === "เปิด"))
  ) {
    if (!isGachaAdmin(message)) {
      await message.reply("❌ เฉพาะแอดมินเท่านั้นที่ปิด/เปิดระบบกล่องสุ่มได้นะเพื่อน");
      return;
    }
    setGachaLocked(false);
    await message.reply("🔓 **เปิดระบบกล่องสุ่มเวทมนตร์เรียบร้อยแล้ว!** ผู้เล่นสามารถเปิดกล่องสุ่มได้ตามปกติเลย!");
    return;
  }

  if (isGachaLocked()) {
    await message.reply(GACHA_LOCKED_NOTICE);
    return;
  }
  await message.reply(buildGachaMenuView(message.author.id));
}

async function handleGachaInteraction(interaction, { fastMode = false } = {}) {
  if (!interaction.customId?.startsWith("gacha:")) return false;

  const userId = interaction.user.id;
  const parts = interaction.customId.split(":");
  const action = parts[1];

  // Modal Submit: พิมพ์จำนวนซื้อกล่องเก็บเข้าคลังเอง
  if (
    interaction.isModalSubmit() &&
    action === "stash_buy_modal_submit"
  ) {
    const boxKey = parts[2];
    const respond = async (payload) => {
      if (interaction.isFromMessage?.()) {
        await interaction.update({ ...payload, attachments: [] });
      } else {
        await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
      }
    };

    if (isGachaLocked()) {
      await respond({
        content: GACHA_LOCKED_NOTICE,
        embeds: [],
        components: [],
        files: [],
      });
      return true;
    }

    const raw = (interaction.fields.getTextInputValue("box_qty") || "").trim();
    const qty = parseInt(raw.replace(/,/g, ""), 10);
    const res = buyBoxToInventory(boxKey, userId, qty);
    if (!res.ok) {
      await respond(buildStashBuyQtyView(userId, boxKey, res.error));
      return true;
    }

    await respond(
      buildStashBuyQtyView(
        userId,
        boxKey,
        `✅ **ซื้อเก็บเข้าคลังสำเร็จ!!** ${res.box.emoji} **${res.box.name}** ×${res.qty} *(จ่าย -${fmt(res.totalCost)} G)*\n` +
          `📦 **เก็บไว้ที่:** **คลังเก็บของของคุณ** *(มีกล่องนี้ทั้งหมด ×${res.ownedNow} กล่อง)*\n` +
          `👉 **วิธีเปิด:** กดปุ่มสีเขียว **🎁 เปิดกล่องนี้เลย** ด้านล่าง หรือเข้า **📦 คลังเก็บของ → 🎒 เปิดกล่องในคลัง** / หน้า **#ตรอกไดแอกอน → 🎒 เปิดกล่องในคลัง** ได้ทุกเมื่อ!`
      )
    );
    return true;
  }

  // SelectMenu: เลือกชนิดกล่องในคลังที่จะเปิด (กรณีถือกล่องมากกว่า 4 ชนิดพร้อมกัน)
  if (
    interaction.isStringSelectMenu?.() &&
    action === "stash_open_pick"
  ) {
    if (isGachaLocked()) {
      await interaction.update({
        content: GACHA_LOCKED_NOTICE,
        embeds: [],
        components: [],
        files: [],
      });
      return true;
    }
    const chosenBoxKey = interaction.values?.[0];
    await interaction.update({
      ...buildStashOpenSingleBoxView(userId, chosenBoxKey),
      attachments: [],
    });
    return true;
  }

  if (!interaction.isButton()) return false;

  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  if (
    isGachaLocked() &&
    (action === "menu" ||
      action === "open" ||
      action === "stash_buy_menu" ||
      action === "stash_buy_pick" ||
      action === "stash_buy_qty" ||
      action === "stash_buy_modal" ||
      action === "stash_open_menu" ||
      action === "stash_open_single" ||
      action === "stash_open")
  ) {
    const lockedPayload = {
      content: GACHA_LOCKED_NOTICE,
      embeds: [],
      components: [],
      files: [],
      attachments: [],
    };
    if (isFromEphemeral) {
      await interaction.update(lockedPayload);
    } else {
      await interaction.reply({ content: GACHA_LOCKED_NOTICE, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "menu") {
    const payload = buildGachaMenuView(userId);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_buy_menu") {
    const payload = buildStashBuyMenuView(userId);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_buy_pick") {
    const boxKey = parts[2];
    const payload = buildStashBuyQtyView(userId, boxKey);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_buy_modal") {
    const boxKey = parts[2];
    const box = GACHA_BOXES[boxKey];
    if (!box) return true;
    const eco = loadEconomy();
    const user = getEconomyUser(eco, userId);
    const maxAfford = Math.min(
      MAX_STASH_BUY_QTY,
      Math.floor(user.galleons / box.price)
    );
    const modal = new ModalBuilder()
      .setCustomId(`gacha:stash_buy_modal_submit:${boxKey}`)
      .setTitle(`ซื้อ ${box.name}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("box_qty")
            .setLabel(`จำนวนที่ต้องการซื้อเก็บ (1 - ${Math.max(1, maxAfford)})`)
            .setPlaceholder(`กล่องละ ${fmt(box.price)} G (สูงสุด ${MAX_STASH_BUY_QTY} กล่อง)`)
            .setStyle(TextInputStyle.Short)
            .setMinLength(1)
            .setMaxLength(4)
            .setRequired(true)
        )
      );
    await interaction.showModal(modal);
    return true;
  }

  if (action === "stash_buy_qty") {
    const boxKey = parts[2];
    const qty = parseInt(parts[3], 10) || 1;
    const res = buyBoxToInventory(boxKey, userId, qty);
    const payload = res.ok
      ? buildStashBuyQtyView(
          userId,
          boxKey,
          `✅ **ซื้อเก็บเข้าคลังสำเร็จ!!** ${res.box.emoji} **${res.box.name}** ×${res.qty} *(จ่าย -${fmt(res.totalCost)} G)*\n` +
            `📦 **เก็บไว้ที่:** **คลังเก็บของของคุณ** *(มีกล่องนี้ทั้งหมด ×${res.ownedNow} กล่อง)*\n` +
            `👉 **วิธีเปิด:** กดปุ่มสีเขียว **🎁 เปิดกล่องนี้เลย** ด้านล่าง หรือเข้า **📦 คลังเก็บของ → 🎒 เปิดกล่องในคลัง** / หน้า **#ตรอกไดแอกอน → 🎒 เปิดกล่องในคลัง** ได้ทุกเมื่อ!`
        )
      : buildStashBuyQtyView(userId, boxKey, res.error);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_open_menu") {
    const payload = buildStashOpenMenuView(userId);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_open_single") {
    const boxKey = parts[2];
    const payload = buildStashOpenSingleBoxView(userId, boxKey);
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "stash_open") {
    const boxKey = parts[2];
    const qty = Math.max(1, parseInt(parts[3], 10) || 1);
    if (activeOpenLocks.has(userId)) {
      await interaction.reply({
        content: "⏳ รอกล่องเดิมเปิดเสร็จก่อนนะเพื่อน (อีก 1 วินาที)!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const res = openStoredBox(boxKey, userId, qty);
    if (!res.ok) {
      const errView = buildStashOpenMenuView(userId, res.error);
      if (isFromEphemeral) {
        await interaction.update({ ...errView, attachments: [] });
      } else {
        await interaction.reply({ ...errView, flags: MessageFlags.Ephemeral });
      }
      return true;
    }

    activeOpenLocks.add(userId);
    try {
      // เปิดทีละ 1 กล่อง -> ใช้อนิเมชันรูเล็ตลุ้นเต็มรูปแบบเหมือนซื้อเปิดสด!
      if (res.count === 1) {
        const pull = res.results[0];
        const rInfo = RARITIES[pull.rarity];
        const doFakeout =
          pull.rarity === "mythic" ||
          pull.rarity === "ssr" ||
          (pull.rarity === "epic" && Math.random() < 0.4);

        const frame1 = {
          embeds: [
            new EmbedBuilder()
              .setTitle(`${res.box.emoji} กำลังเปิด ${res.box.name} (จากคลัง)...`)
              .setDescription(
                `🎰 **รูเล็ตเวทมนตร์กำลังหมุน!**\n` +
                  `${makeRouletteStrip("❓")}\n\n` +
                  `${doFakeout ? RARITIES.rare.beam : rInfo.beam}`
              )
              .setColor(doFakeout ? RARITIES.rare.color : rInfo.color),
          ],
          components: [],
          attachments: [],
          files: [],
        };

        if (isFromEphemeral) {
          await interaction.update(frame1);
        } else {
          await interaction.reply({ ...frame1, flags: MessageFlags.Ephemeral });
        }

        if (!fastMode) {
          await sleep(850);
          const frame2Desc = doFakeout
            ? `🎰 **รูเล็ตชะลอความเร็ว... ทันใดนั้น!!**\n` +
              `${makeRouletteStrip(rInfo.emoji)}\n\n` +
              `⚡💥 **ลำแสงแตกพลิกล็อก!!** ${rInfo.beam}`
            : `🎰 **รูเล็ตกำลังจะหยุดลงแล้ว...**\n` +
              `${makeRouletteStrip(rInfo.emoji)}\n\n` +
              `${rInfo.beam}`;
          await interaction.editReply({
            embeds: [
              new EmbedBuilder()
                .setTitle(
                  `${res.box.emoji} ${doFakeout ? "⚡ พลิกล็อก!!" : "กำลังเผยรางวัล..."}`
                )
                .setDescription(frame2Desc)
                .setColor(rInfo.color),
            ],
            components: [],
          });
          await sleep(850);
        }

        const pityTag = pull.wasPity
          ? `\n🎯 **การันตี Pity ครบ ${SSR_PITY_LIMIT} ครั้งทำงาน!!**`
          : "";
        const revealEmbed = new EmbedBuilder()
          .setTitle(`${rInfo.emoji} [${rInfo.label}] เปิดได้: ${pull.item.name}!!`)
          .setDescription(
            `${makeRouletteStrip(rInfo.emoji)}\n\n` +
              `🎁 **รางวัล (เปิดจากคลัง):** **${pull.item.name}**\n` +
              `✨ **ความสามารถ:** ${pull.item.desc}${pityTag}\n\n` +
              `🎒 เหลือ ${res.box.emoji} **${res.box.name}** ในคลัง: **×${res.storedLeft} กล่อง**` +
              (res.box.usesPity
                ? ` • 🎯 Pity หีบต้องห้าม: **${res.pityNow}/${SSR_PITY_LIMIT}**`
                : "")
          )
          .setColor(rInfo.color);

        const actionRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`gacha:stash_open:${res.box.key}:1`)
            .setLabel(`เปิดจากคลังอีก ×1 (เหลือ ${res.storedLeft})`)
            .setEmoji(res.box.emoji)
            .setStyle(ButtonStyle.Danger)
            .setDisabled(res.storedLeft <= 0),
          new ButtonBuilder()
            .setCustomId("gacha:stash_open_menu")
            .setLabel("เลือกกล่องในคลัง")
            .setEmoji("🎁")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId("vault:menu:open")
            .setLabel("เปิดคลังเก็บของ")
            .setEmoji("📦")
            .setStyle(ButtonStyle.Secondary)
        );

        await interaction.editReply({
          embeds: [revealEmbed],
          components: [actionRow],
        });

        if (
          pull.rarity === "epic" ||
          pull.rarity === "ssr" ||
          pull.rarity === "mythic"
        ) {
          const crown =
            pull.rarity === "mythic"
              ? "👑🌈 **MYTHIC แตก!! ทั้งตรอกไดแอกอนสั่นสะเทือน!!**"
              : pull.rarity === "ssr"
                ? "🌟🔥 **SSR แตก!! ดวงโคตรเทพ!!**"
                : "🟣✨ **เปิดได้ของระดับ Epic!**";
          await interaction.channel
            ?.send(
              `${crown} <@${userId}> เปิด ${res.box.emoji} **${res.box.name}** *(จากคลัง)* ได้รับ **${pull.item.name}**!!`
            )
            .catch(() => {});
          if (onGachaPublicEvent) onGachaPublicEvent(interaction.channelId);
        }
        return true;
      }

      // เปิดรวดเดียวหลายกล่อง (×2 ถึง ×10) -> สรุปรางวัลเรียงจาก Mythic ลงมา!
      const rankOrder = { mythic: 0, ssr: 1, epic: 2, rare: 3, common: 4 };
      const sorted = [...res.results].sort(
        (a, b) => (rankOrder[a.rarity] ?? 9) - (rankOrder[b.rarity] ?? 9)
      );
      const bestRarity = sorted[0]?.rarity || "epic";
      const bestInfo = RARITIES[bestRarity] || RARITIES.epic;

      const lines = sorted.map((p, idx) => {
        const ri = RARITIES[p.rarity] || RARITIES.common;
        const pityNote = p.wasPity ? " 🎯*(Pity!)*" : "";
        return `${idx + 1}. ${ri.emoji} **[${ri.label}]** **${p.item?.name || p.itemKey}**${pityNote}`;
      });

      const batchEmbed = new EmbedBuilder()
        .setTitle(
          `${res.box.emoji} เปิดรวดเดียว ${res.box.name} ×${res.count} กล่อง!!`
        )
        .setDescription(
          `${bestInfo.beam}\n\n` +
            `${lines.join("\n")}\n\n` +
            `🎒 เหลือ ${res.box.emoji} **${res.box.name}** ในคลัง: **×${res.storedLeft} กล่อง**` +
            (res.box.usesPity
              ? ` • 🎯 Pity หีบต้องห้าม: **${res.pityNow}/${SSR_PITY_LIMIT}**`
              : "")
        )
        .setColor(bestInfo.color);

      const batchRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(
            `gacha:stash_open:${res.box.key}:${Math.min(res.count, Math.max(1, res.storedLeft))}`
          )
          .setLabel(
            res.storedLeft > 0
              ? `เปิดต่ออีก ×${Math.min(res.count, res.storedLeft)} (เหลือ ${res.storedLeft})`
              : "หมดกล่องในคลังแล้ว"
          )
          .setEmoji(res.box.emoji)
          .setStyle(ButtonStyle.Danger)
          .setDisabled(res.storedLeft <= 0),
        new ButtonBuilder()
          .setCustomId("gacha:stash_open_menu")
          .setLabel("เลือกกล่องในคลัง")
          .setEmoji("🎁")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("vault:menu:open")
          .setLabel("เปิดคลังเก็บของ")
          .setEmoji("📦")
          .setStyle(ButtonStyle.Secondary)
      );

      if (isFromEphemeral) {
        await interaction.update({
          embeds: [batchEmbed],
          components: [batchRow],
          attachments: [],
          files: [],
        });
      } else {
        await interaction.reply({
          embeds: [batchEmbed],
          components: [batchRow],
          flags: MessageFlags.Ephemeral,
        });
      }

      const highlights = sorted.filter(
        (p) => p.rarity === "mythic" || p.rarity === "ssr"
      );
      if (highlights.length > 0) {
        const hasMythic = highlights.some((p) => p.rarity === "mythic");
        const crown = hasMythic
          ? "👑🌈 **MYTHIC แตกจากการเปิดกล่องยกชุด!!**"
          : "🌟🔥 **SSR แตกจากการเปิดกล่องยกชุด!!**";
        const names = highlights
          .slice(0, 5)
          .map((p) => `${RARITIES[p.rarity].emoji} **${p.item?.name || p.itemKey}**`)
          .join(", ");
        await interaction.channel
          ?.send(
            `${crown} <@${userId}> เปิด ${res.box.emoji} **${res.box.name}** ×${res.count} *(จากคลัง)* ได้: ${names}!!`
          )
          .catch(() => {});
        if (onGachaPublicEvent) onGachaPublicEvent(interaction.channelId);
      }
      return true;
    } finally {
      activeOpenLocks.delete(userId);
    }
  }

  if (action === "rates") {
    const payload = buildGachaRatesView();
    if (isFromEphemeral) {
      await interaction.update({ ...payload, attachments: [] });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "open") {
    const boxKey = parts[2];
    if (activeOpenLocks.has(userId)) {
      await interaction.reply({
        content: "⏳ รอกล่องเดิมเปิดเสร็จก่อนนะเพื่อน (อีก 1 วินาที)!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const res = rollBoxItem(boxKey, userId);
    if (!res.ok) {
      const errView = buildGachaMenuView(userId, res.error);
      if (isFromEphemeral) {
        await interaction.update({ ...errView, attachments: [] });
      } else {
        await interaction.reply({ ...errView, flags: MessageFlags.Ephemeral });
      }
      return true;
    }

    activeOpenLocks.add(userId);
    try {
      const rInfo = RARITIES[res.rarity];
      const doFakeout =
        res.rarity === "mythic" ||
        res.rarity === "ssr" ||
        (res.rarity === "epic" && Math.random() < 0.4);

      const frame1 = {
        embeds: [
          new EmbedBuilder()
            .setTitle(`${res.box.emoji} กำลังเปิด ${res.box.name}...`)
            .setDescription(
              `🎰 **รูเล็ตเวทมนตร์กำลังหมุน!**\n` +
                `${makeRouletteStrip("❓")}\n\n` +
                `${doFakeout ? RARITIES.rare.beam : rInfo.beam}`
            )
            .setColor(doFakeout ? RARITIES.rare.color : rInfo.color),
        ],
        components: [],
        attachments: [],
        files: [],
      };

      if (isFromEphemeral) {
        await interaction.update(frame1);
      } else {
        await interaction.reply({ ...frame1, flags: MessageFlags.Ephemeral });
      }

      if (!fastMode) {
        await sleep(850);

        const frame2Desc = doFakeout
          ? `🎰 **รูเล็ตชะลอความเร็ว... ทันใดนั้น!!**\n` +
            `${makeRouletteStrip(rInfo.emoji)}\n\n` +
            `⚡💥 **ลำแสงแตกพลิกล็อก!!** ${rInfo.beam}`
          : `🎰 **รูเล็ตกำลังจะหยุดลงแล้ว...**\n` +
            `${makeRouletteStrip(rInfo.emoji)}\n\n` +
            `${rInfo.beam}`;

        await interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setTitle(`${res.box.emoji} ${doFakeout ? "⚡ พลิกล็อก!!" : "กำลังเผยรางวัล..."}`)
              .setDescription(frame2Desc)
              .setColor(rInfo.color),
          ],
          components: [],
        });

        await sleep(850);
      }

      const pityTag = res.wasPity
        ? `\n🎯 **การันตี Pity ครบ ${SSR_PITY_LIMIT} ครั้งทำงาน!!**`
        : "";
      const dupTag =
        res.hadBefore && (res.item.type === "wand" || res.item.type === "armor")
          ? "\n*(ได้ซ้ำ — เก็บไว้ส่งให้เพื่อนหรือขายคืน 50% ในคลังได้!)*"
          : "";
      const nextHint =
        res.item.type === "egg"
          ? "\n🥚 *ไปฟักไข่ได้ที่ห้อง **#สัตว์เลี้ยง** เลย!*"
          : res.item.type === "armor" || res.item.type === "wand"
            ? "\n🛡️ *กดปุ่ม **📦 เปิดคลังเก็บของ** เพื่อสวมใส่ได้ทันที!*"
            : "\n✨ *กดปุ่ม **📦 เปิดคลังเก็บของ** เพื่อกดใช้งานได้เลย!*";

      const revealEmbed = new EmbedBuilder()
        .setTitle(`${rInfo.emoji} [${rInfo.label}] เปิดได้: ${res.item.name}!!`)
        .setDescription(
          `${makeRouletteStrip(rInfo.emoji)}\n\n` +
            `🎁 **รางวัล:** **${res.item.name}**\n` +
            `✨ **ความสามารถ:** ${res.item.desc}${pityTag}${dupTag}${nextHint}\n\n` +
            `💰 เงินคงเหลือ: **${fmt(res.galleonsLeft)} G**` +
            (res.box.usesPity ? ` • 🎯 Pity หีบต้องห้าม: **${res.pityNow}/${SSR_PITY_LIMIT}**` : "")
        )
        .setColor(rInfo.color);

      const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`gacha:open:${res.box.key}`)
          .setLabel(`เปิดอีกครั้ง (${fmt(res.box.price)} G)`)
          .setEmoji(res.box.emoji)
          .setStyle(ButtonStyle.Danger)
          .setDisabled(res.galleonsLeft < res.box.price),
        new ButtonBuilder()
          .setCustomId("gacha:menu")
          .setLabel("เลือกกล่องอื่น")
          .setEmoji("🎁")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("vault:menu:open")
          .setLabel("เปิดคลังเก็บของ")
          .setEmoji("📦")
          .setStyle(ButtonStyle.Secondary)
      );

      await interaction.editReply({
        embeds: [revealEmbed],
        components: [actionRow],
      });

      // ประกาศอวดหน้าห้องเมื่อเปิดได้ Epic / SSR / Mythic!
      if (
        res.rarity === "epic" ||
        res.rarity === "ssr" ||
        res.rarity === "mythic"
      ) {
        const crown =
          res.rarity === "mythic"
            ? "👑🌈 **MYTHIC แตก!! ทั้งตรอกไดแอกอนสั่นสะเทือน!!**"
            : res.rarity === "ssr"
              ? "🌟🔥 **SSR แตก!! ดวงโคตรเทพ!!**"
              : "🟣✨ **เปิดได้ของระดับ Epic!**";
        await interaction.channel
          ?.send(
            `${crown} <@${userId}> เปิด ${res.box.emoji} **${res.box.name}** ได้รับ **${res.item.name}**!!`
          )
          .catch(() => {});
        if (onGachaPublicEvent) onGachaPublicEvent(interaction.channelId);
      }
    } finally {
      activeOpenLocks.delete(userId);
    }
    return true;
  }

  return false;
}

module.exports = {
  GACHA_BOXES,
  BOX_INV_KEYS,
  RARITIES,
  LOOT_POOLS,
  WIZARD_EXCLUSIVE_POOLS,
  SSR_EXCLUSIVE_POOLS,
  HALLOWS_BOX_POOLS,
  BOSS_SLAYER_POOLS,
  BOSS_OVERLORD_POOLS,
  BOSS_EMPEROR_POOLS,
  ALL_GACHA_ITEM_KEYS,
  SSR_PITY_LIMIT,
  isGachaLocked,
  setGachaLocked,
  rollBoxItem,
  rollFreeBoxDrop,
  buyBoxToInventory,
  openStoredBox,
  buildStashOpenMenuView,
  isGachaCommand,
  buildGachaMenuView,
  handleGachaCommand,
  handleGachaInteraction,
  setOnGachaPublicEvent,
};
