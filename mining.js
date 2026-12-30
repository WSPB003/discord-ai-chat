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
  loadMiningStats,
  saveMiningStats,
  getMiningUser,
} = require("./storage");
const { SHOP_ITEMS } = require("./shop");
const { consumeEnergy, buildLowEnergyReply } = require("./stamina");
const {
  parseChannelIds,
  hasChannelId,
  findCachedChannelIdForGuild,
} = require("./channels");

const MINE_COOLDOWN_MS = 5 * 1000; // คูลดาวน์ขุดแร่ 5 วินาที
const TRAINING_WAND_KEY = "wand_training";

const ASSETS_DIR = path.join(__dirname, "assets");
const MINE_BANNER_FILE = path.join(ASSETS_DIR, "mine-banner.png");
const MINE_BANNER_NAME = "mine-banner.png";
const UPGRADE_BANNER_FILE = path.join(ASSETS_DIR, "upgrade-banner.png");
const UPGRADE_BANNER_NAME = "upgrade-banner.png";

let onMiningPublicEvent = null;
let onUpgradePublicEvent = null;

function setOnMiningPublicEvent(cb) {
  onMiningPublicEvent = typeof cb === "function" ? cb : null;
}

function setOnUpgradePublicEvent(cb) {
  onUpgradePublicEvent = typeof cb === "function" ? cb : null;
}

function getUpgradeChannelId() {
  return process.env.UPGRADE_CHANNEL_ID?.trim() || "";
}

function getMineChannelId() {
  return process.env.MINE_CHANNEL_ID?.trim() || "";
}

// ===== อัญมณี 5 ระดับ =====
const GEMS = {
  quartz: {
    key: "quartz",
    emoji: "🪨",
    name: "หินควอตซ์เวท",
    rarity: "ธรรมดา",
    sellPrice: 25,
    weight: 45,
    rare: false,
  },
  emerald: {
    key: "emerald",
    emoji: "🟢",
    name: "มรกตเรือนกระจก",
    rarity: "ไม่ธรรมดา",
    sellPrice: 60,
    weight: 28,
    rare: false,
  },
  sapphire: {
    key: "sapphire",
    emoji: "🔵",
    name: "ไพลินจันทรา",
    rarity: "หายาก",
    sellPrice: 140,
    weight: 16,
    rare: false,
  },
  amethyst: {
    key: "amethyst",
    emoji: "🟣",
    name: "อเมทิสต์ต้องห้าม",
    rarity: "ระดับสูง",
    sellPrice: 320,
    weight: 8,
    rare: false,
  },
  ruby: {
    key: "ruby",
    emoji: "🔴",
    name: "ทับทิมศิลาอาถรรพ์",
    rarity: "ตำนาน",
    sellPrice: 800,
    weight: 3,
    rare: true,
  },
};

const GEM_ORDER = ["quartz", "emerald", "sapphire", "amethyst", "ruby"];

// ===== ที่ขุดแร่ (Pickaxes — ต้องซื้อก่อนถึงจะขุดแร่ได้! ยิ่งอัปสูงยิ่งประหยัดสเตมิน่า) =====
const PICKAXES = {
  wood: {
    key: "wood",
    tier: 1,
    emoji: "🪵",
    name: "อีเต้อไม้เวทมนตร์",
    price: 200,
    staminaCost: 8,
    minDrops: 1,
    maxDrops: 2,
    rareBoost: 1.0,
    desc: "ขุดได้ 1–2 ชิ้น/รอบ • ใช้ ⚡8/ครั้ง • ระดับเริ่มต้นสำหรับเข้าเหมือง",
  },
  iron: {
    key: "iron",
    tier: 2,
    emoji: "⛏️",
    name: "อีเต้อเหล็กกล้า",
    price: 600,
    staminaCost: 6,
    minDrops: 2,
    maxDrops: 2,
    rareBoost: 1.2,
    desc: "ขุดได้ 2 ชิ้น/รอบ • ใช้ ⚡6/ครั้ง • เพิ่มโอกาสแร่หายาก +20%",
  },
  silver: {
    key: "silver",
    tier: 3,
    emoji: "🥈",
    name: "อีเต้อเงินเวทมนตร์",
    price: 1500,
    staminaCost: 4,
    minDrops: 2,
    maxDrops: 3,
    rareBoost: 1.45,
    desc: "ขุดได้ 2–3 ชิ้น/รอบ • ใช้ ⚡4/ครั้ง • เพิ่มโอกาสแร่หายาก +45%",
  },
  goblin: {
    key: "goblin",
    tier: 4,
    emoji: "👑",
    name: "อีเต้อก็อบลินกริงกอตส์",
    price: 3500,
    staminaCost: 2,
    minDrops: 3,
    maxDrops: 3,
    rareBoost: 1.85,
    desc: "ขุดได้ 3 ชิ้น/รอบ • ใช้ ⚡2/ครั้ง (ประหยัดสุด!) • เพิ่มโอกาสแร่หายาก +85%",
  },
};

const PICKAXE_ORDER = ["wood", "iron", "silver", "goblin"];

// ===== ตารางตีบวกอัปเกรดไม้กายสิทธิ์ (+1 ถึง +10) =====
// failWeights: สัดส่วนเมื่อตีบวกพลาด -> stay (อยู่ที่เดิม) / drop (ลดลง 1 ขั้น) / reset (ไม้แตกกลับ +0 — ไม้ไม่หายจากคลัง!)
const WAND_UPGRADE_LEVELS = {
  1: {
    level: 1,
    bonusDmg: 2,
    bonusStamina: 0,
    goldCost: 100,
    gems: { quartz: 3 },
    chance: 1.0,
    failWeights: { stay: 100, drop: 0, reset: 0 },
  },
  2: {
    level: 2,
    bonusDmg: 4,
    bonusStamina: 0,
    goldCost: 200,
    gems: { emerald: 3 },
    chance: 0.85,
    failWeights: { stay: 50, drop: 35, reset: 15 },
  },
  3: {
    level: 3,
    bonusDmg: 6,
    bonusStamina: 0,
    goldCost: 400,
    gems: { sapphire: 3 },
    chance: 0.7,
    failWeights: { stay: 50, drop: 35, reset: 15 },
  },
  4: {
    level: 4,
    bonusDmg: 9,
    bonusStamina: 0,
    goldCost: 700,
    gems: { amethyst: 2, sapphire: 2 },
    chance: 0.5,
    failWeights: { stay: 50, drop: 35, reset: 15 },
  },
  5: {
    level: 5,
    bonusDmg: 12,
    bonusStamina: 5,
    goldCost: 1200,
    gems: { ruby: 2, amethyst: 2 },
    chance: 0.35,
    failWeights: { stay: 35, drop: 40, reset: 25 },
  },
  6: {
    level: 6,
    bonusDmg: 16,
    bonusStamina: 6,
    goldCost: 1800,
    gems: { ruby: 2, amethyst: 3 },
    chance: 0.28,
    failWeights: { stay: 35, drop: 40, reset: 25 },
  },
  7: {
    level: 7,
    bonusDmg: 20,
    bonusStamina: 8,
    goldCost: 2600,
    gems: { ruby: 3, amethyst: 3 },
    chance: 0.22,
    failWeights: { stay: 35, drop: 40, reset: 25 },
  },
  8: {
    level: 8,
    bonusDmg: 25,
    bonusStamina: 10,
    goldCost: 3600,
    gems: { ruby: 4, amethyst: 3 },
    chance: 0.16,
    failWeights: { stay: 20, drop: 40, reset: 40 },
  },
  9: {
    level: 9,
    bonusDmg: 31,
    bonusStamina: 12,
    goldCost: 5000,
    gems: { ruby: 5, amethyst: 4 },
    chance: 0.12,
    failWeights: { stay: 20, drop: 40, reset: 40 },
  },
  10: {
    level: 10,
    bonusDmg: 38,
    bonusStamina: 15,
    goldCost: 7500,
    gems: { ruby: 6, amethyst: 5 },
    chance: 0.08,
    failWeights: { stay: 20, drop: 40, reset: 40 },
  },
};

const MAX_WAND_UPGRADE = 10;

function rollUpgradeFailOutcome(cfg) {
  const fw = cfg?.failWeights || { stay: 35, drop: 40, reset: 25 };
  const total = fw.stay + fw.drop + fw.reset;
  const r = Math.random() * total;
  if (r < fw.stay) return "stay";
  if (r < fw.stay + fw.drop) return "drop";
  return "reset";
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function formatCooldownRemaining(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

function buildMineBannerAttachment() {
  if (!fs.existsSync(MINE_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(MINE_BANNER_FILE, {
      name: MINE_BANNER_NAME,
    }),
    url: `attachment://${MINE_BANNER_NAME}`,
  };
}

function buildUpgradeBannerAttachment() {
  if (!fs.existsSync(UPGRADE_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(UPGRADE_BANNER_FILE, {
      name: UPGRADE_BANNER_NAME,
    }),
    url: `attachment://${UPGRADE_BANNER_NAME}`,
  };
}

// ===== Shared Wand Upgrade Helpers (ใช้ร่วมกันทั้ง pvp.js, teamPvp.js, vault.js, mining.js) =====
function getWandUpgradeLevel(economyUser, wandKey) {
  const effectiveKey = wandKey || TRAINING_WAND_KEY;
  const raw = Number(economyUser?.wandUpgrades?.[effectiveKey]) || 0;
  return Math.max(0, Math.min(MAX_WAND_UPGRADE, Math.floor(raw)));
}

function getWandUpgradeBonus(level) {
  const cfg = WAND_UPGRADE_LEVELS[level];
  if (!cfg) return { bonusDmg: 0, bonusStamina: 0 };
  return { bonusDmg: cfg.bonusDmg, bonusStamina: cfg.bonusStamina };
}

function getWandEffectiveInfo(economyUser, wandKey) {
  const effectiveKey = wandKey || TRAINING_WAND_KEY;
  const shopWand = wandKey ? SHOP_ITEMS[wandKey] : null;
  const baseName = shopWand ? shopWand.name : "ไม้ฝึกหัด";
  const baseDmg = shopWand ? shopWand.bonusDmg : 0;
  const baseCrit = shopWand ? shopWand.bonusCrit : 0;

  const upgradeLevel = getWandUpgradeLevel(economyUser, effectiveKey);
  const upg = getWandUpgradeBonus(upgradeLevel);

  return {
    key: effectiveKey,
    baseName,
    displayName: upgradeLevel > 0 ? `${baseName} (+${upgradeLevel})` : baseName,
    upgradeLevel,
    baseDmg,
    upgradeDmg: upg.bonusDmg,
    totalDmg: baseDmg + upg.bonusDmg,
    bonusCrit: baseCrit,
    bonusStamina: upg.bonusStamina,
  };
}

function isMineCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd === "!mine" || cmd === "!ขุด" || cmd === "!ขุดแร่" || cmd === "!เหมือง";
}

function isUpgradeCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!upgrade" ||
    cmd === "!ตีบวก" ||
    cmd === "!อัปเกรด" ||
    cmd === "!อัพเกรด" ||
    cmd === "!forge"
  );
}

function rollOneGem(pickaxe) {
  const boost = pickaxe?.rareBoost || 1.0;
  // เพิ่มน้ำหนักให้กับแร่ระดับหายากขึ้นไปตามระดับอีเต้อ
  const weighted = GEM_ORDER.map((key) => {
    const g = GEMS[key];
    let w = g.weight;
    if (key === "sapphire") w = w * (1 + (boost - 1) * 0.6);
    else if (key === "amethyst") w = w * boost;
    else if (key === "ruby") w = w * boost;
    return { gem: g, weight: w };
  });

  const total = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  let r = Math.random() * total;
  for (const entry of weighted) {
    r -= entry.weight;
    if (r <= 0) return entry.gem;
  }
  return GEMS.quartz;
}

function formatGemRequirements(gemsReq, userGems) {
  return Object.entries(gemsReq)
    .map(([gKey, need]) => {
      const g = GEMS[gKey];
      const have = userGems[gKey] || 0;
      const ok = have >= need ? "✅" : "❌";
      return `${ok} ${g.emoji} **${g.name}** (${have}/${need})`;
    })
    .join(" • ");
}

function hasEnoughGems(userGems, gemsReq) {
  return Object.entries(gemsReq).every(
    ([gKey, need]) => (userGems[gKey] || 0) >= need
  );
}

function getUserOwnedWands(user) {
  const owned = [
    {
      key: TRAINING_WAND_KEY,
      equipped: !user.equippedWand,
    },
  ];
  for (const [key, qty] of Object.entries(user.inventory || {})) {
    if (qty > 0 && SHOP_ITEMS[key]?.type === "wand") {
      owned.push({
        key,
        equipped: user.equippedWand === key,
      });
    }
  }
  return owned;
}

// ===== แผงหลักห้อง #เหมืองแร่ =====
function buildMinePanelPayload({ upgradeChannelId } = {}) {
  const banner = buildMineBannerAttachment();
  const upgChId =
    upgradeChannelId !== undefined
      ? upgradeChannelId
      : parseChannelIds(getUpgradeChannelId())[0] || "";
  const upgradeWhere = upgChId
    ? `ห้อง <#${upgChId}>`
    : "ปุ่ม **🛠️ ซื้อ/อัปเกรดที่ขุด** และ **✨ ตีบวกไม้กายสิทธิ์**";

  const embed = new EmbedBuilder()
    .setTitle("⛏️ เหมืองคริสตัลต้องห้าม | Forbidden Crystal Mine")
    .setDescription(
      `ขุดหาอัญมณีเวทมนตร์เพื่อนำไป **💰 ขายแลกเหรียญ Galleons** หรือเอาไปตีบวกไม้กายสิทธิ์ที่${upgradeWhere}!\n\n` +
        `⚠️ **เงื่อนไขเข้าเหมือง:** ต้องซื้อ **ที่ขุดแร่ (อีเต้อ)** ก่อนเริ่มขุด *(เริ่มต้น \`200 G\` ซื้อได้ที่${upgradeWhere})*\n` +
        "• 🪨 ควอตซ์ (`25 G`) • 🟢 มรกต (`60 G`) • 🔵 ไพลิน (`140 G`) • 🟣 อเมทิสต์ (`320 G`) • 🔴 ทับทิม (`800 G`)\n" +
        "⚡ **สเตมิน่าขุดแร่ตามระดับอีเต้อ:** 🪵 ไม้ (`⚡8`) → ⛏️ เหล็ก (`⚡6`) → 🥈 เงิน (`⚡4`) → 👑 ก็อบลิน (`⚡2`)\n\n" +
        "⏱️ *คูลดาวน์ขุดแร่ **5 วินาที/รอบ** • อีเต้อยิ่งดี ยิ่งประหยัดสเตมิน่า ขุดได้เยอะ และเจอแร่ตำนานบ่อยขึ้น!*"
    )
    .setColor(0x1abc9c);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("mine:dig")
      .setLabel("ขุดแร่")
      .setEmoji("⛏️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("mine:sell_menu")
      .setLabel("ขายอัญมณี")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("mine:bag")
      .setLabel("กระเป๋าอัญมณี")
      .setEmoji("💎")
      .setStyle(ButtonStyle.Secondary)
  );

  // ถ้ายังไม่ได้ตั้ง UPGRADE_CHANNEL_ID แยกห้อง ให้ยังคงปุ่มตีบวกและซื้อที่ขุดไว้ในห้องเหมือง
  if (!upgChId) {
    row1.addComponents(
      new ButtonBuilder()
        .setCustomId("mine:upgrade_menu")
        .setLabel("ตีบวกไม้กายสิทธิ์")
        .setEmoji("✨")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("mine:pickaxe_menu")
        .setLabel("ซื้อ/อัปเกรดที่ขุด")
        .setEmoji("🛠️")
        .setStyle(ButtonStyle.Secondary)
    );
  }

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ")
      .setEmoji("📦")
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

// ===== แผงหลักห้อง #ร้านค้าอัปเกรด (UPGRADE_CHANNEL_ID) =====
function buildUpgradeShopPanelPayload() {
  const banner = buildUpgradeBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("⚒️ ร้านค้าอัปเกรด & แท่นตีบวกฮอกวอตส์ | Hogwarts Upgrade Forge")
    .setDescription(
      "ศูนย์รวมอัปเกรดอุปกรณ์พ่อมดแม่มด — ซื้อ/อัปเกรด **🛠️ ที่ขุดแร่** และ **✨ ตีบวกไม้กายสิทธิ์ (`+1` ถึง `+10`)** ที่นี่ที่เดียว!\n\n" +
        "**✨ ตีบวกไม้กายสิทธิ์ (`+1` ➜ `+10` • ไม้ไม่หายจากคลัง แต่พลาดมีโอกาสคงเดิม / ลด -1 / แตกกลับ `+0`!):**\n" +
        "• `+1` (100%): 🪨×3 + `100 G` ➜ ดาเมจ **+2**\n" +
        "• `+2` (85%): 🟢×3 + `200 G` ➜ ดาเมจ **+4**\n" +
        "• `+3` (70%): 🔵×3 + `400 G` ➜ ดาเมจ **+6**\n" +
        "• `+4` (50%): 🟣×2 🔵×2 + `700 G` ➜ ดาเมจ **+9**\n" +
        "• `+5` (35%): 🔴×2 🟣×2 + `1,200 G` ➜ ดาเมจ **+12** + แรงเริ่ม **+5**\n" +
        "• `+6` (28%): 🔴×2 🟣×3 + `1,800 G` ➜ ดาเมจ **+16** + แรงเริ่ม **+6**\n" +
        "• `+7` (22%): 🔴×3 🟣×3 + `2,600 G` ➜ ดาเมจ **+20** + แรงเริ่ม **+8**\n" +
        "• `+8` (16%): 🔴×4 🟣×3 + `3,600 G` ➜ ดาเมจ **+25** + แรงเริ่ม **+10**\n" +
        "• `+9` (12%): 🔴×5 🟣×4 + `5,000 G` ➜ ดาเมจ **+31** + แรงเริ่ม **+12**\n" +
        "• `+10` (8% 👑 MAX): 🔴×6 🟣×5 + `7,500 G` ➜ ดาเมจ **+38** + แรงเริ่ม **+15**\n" +
        "⚠️ *ตั้งแต่ `+5` ขึ้นไปโอกาสติดลดลงเรื่อยๆ — เมื่อพลาดสุ่ม 3 แบบ: 🛡️ คงเดิม / 📉 ลด -1 ขั้น / 💥 แตกกลับ `+0` (ไม้ไม่หาย!)*\n\n" +
        "**🛠️ ซื้อ & อัปเกรดที่ขุดแร่ (4 ระดับ — ยิ่งสูงยิ่งประหยัดสเตมิน่า!):**\n" +
        "• 🪵 ไม้ (`200 G` • `⚡8`) → ⛏️ เหล็ก (`600 G` • `⚡6`) → 🥈 เงิน (`1,500 G` • `⚡4`) → 👑 ก็อบลิน (`3,500 G` • `⚡2`)"
    )
    .setColor(0x9b59b6);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("mine:upgrade_menu")
      .setLabel("ตีบวกไม้กายสิทธิ์")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("mine:pickaxe_menu")
      .setLabel("ซื้อ / อัปเกรดที่ขุดแร่")
      .setEmoji("🛠️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("mine:bag")
      .setLabel("ดูอัญมณีที่มี")
      .setEmoji("💎")
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ / สลับไม้")
      .setEmoji("📦")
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

// ===== มุมมองร้านซื้อ/อัปเกรดที่ขุดแร่ =====
function buildPickaxeShopView(userId, notice = "", { inMineChannel = true } = {}) {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const mStats = loadMiningStats();
  const mUser = getMiningUser(mStats, userId);

  const currentPick = mUser.pickaxe ? PICKAXES[mUser.pickaxe] : null;
  const currentTier = currentPick ? currentPick.tier : 0;

  const pickLines = PICKAXE_ORDER.map((k) => {
    const p = PICKAXES[k];
    const tag =
      currentTier === p.tier
        ? " **[กำลังใช้อยู่ ✅]**"
        : currentTier > p.tier
          ? " *(ผ่านขั้นนี้แล้ว)*"
          : "";
    return `${p.emoji} **${p.name}**${tag} — \`${fmt(p.price)} G\`\n└ ${p.desc}`;
  });

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🛠️ ร้านช่างตีเหล็ก — ซื้อ & อัปเกรดที่ขุดแร่")
    .setDescription(
      `${header}💰 เงินในกระเป๋าตอนนี้: **${fmt(ecoUser.galleons)} G**\n` +
        `⛏️ ที่ขุดปัจจุบัน: ${currentPick ? `${currentPick.emoji} **${currentPick.name}**` : "❌ **ยังไม่มีที่ขุด (ต้องซื้อก่อนถึงจะขุดแร่ได้!)**"}\n\n` +
        `${pickLines.join("\n\n")}`
    )
    .setColor(0xe67e22);

  const buyRow = new ActionRowBuilder().addComponents(
    ...PICKAXE_ORDER.map((k) => {
      const p = PICKAXES[k];
      const ownedOrLower = currentTier >= p.tier;
      return new ButtonBuilder()
        .setCustomId(`mine:buy_pickaxe:${k}`)
        .setLabel(
          currentTier === p.tier
            ? `${p.name.replace("อีเต้อ", "")} (ใช้อยู่)`
            : `${p.name.replace("อีเต้อ", "")} (${fmt(p.price)} G)`
        )
        .setEmoji(p.emoji)
        .setStyle(currentTier === p.tier ? ButtonStyle.Success : ButtonStyle.Primary)
        .setDisabled(ownedOrLower || ecoUser.galleons < p.price);
    })
  );

  const actionButtons = [];
  if (inMineChannel) {
    actionButtons.push(
      new ButtonBuilder()
        .setCustomId("mine:dig")
        .setLabel("ไปขุดแร่เลย!")
        .setEmoji("⛏️")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!currentPick)
    );
  }
  actionButtons.push(
    new ButtonBuilder()
      .setCustomId("mine:upgrade_menu")
      .setLabel("ตีบวกไม้กายสิทธิ์")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("mine:bag")
      .setLabel("กระเป๋าอัญมณี")
      .setEmoji("💎")
      .setStyle(ButtonStyle.Secondary)
  );
  const actionRow = new ActionRowBuilder().addComponents(actionButtons);

  return { embeds: [embed], components: [buyRow, actionRow] };
}

// ===== มุมมองกระเป๋าอัญมณี & สถิติขุดแร่ =====
function buildGemBagView(
  userId,
  displayName,
  notice = "",
  { inMineChannel = true } = {}
) {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const mStats = loadMiningStats();
  const mUser = getMiningUser(mStats, userId);

  const currentPick = mUser.pickaxe ? PICKAXES[mUser.pickaxe] : null;
  let totalValue = 0;
  const gemLines = GEM_ORDER.map((k) => {
    const g = GEMS[k];
    const qty = ecoUser.gems[k] || 0;
    const val = qty * g.sellPrice;
    totalValue += val;
    return `${g.emoji} **${g.name}** *(ขาย ${fmt(g.sellPrice)} G)* — มี **×${qty}** *(มูลค่า ${fmt(val)} G)*`;
  });

  const cdLeft = MINE_COOLDOWN_MS - (Date.now() - mUser.lastMine);
  const cdText = !currentPick
    ? "❌ ยังไม่มีที่ขุดแร่ *(กดซื้อด้านล่างก่อน!)*"
    : cdLeft > 0
      ? `⏳ เหลืออีก **${formatCooldownRemaining(cdLeft)}**`
      : "✅ **พร้อมขุดแร่แล้ว!**";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`💎 กระเป๋าอัญมณีของ ${displayName}`)
    .setDescription(
      `${header}` +
        `⛏️ ที่ขุดปัจจุบัน: ${currentPick ? `${currentPick.emoji} **${currentPick.name}**` : "❌ **ยังไม่มีที่ขุด**"}\n` +
        `⏱️ สถานะขุดแร่: ${cdText}\n` +
        `💰 เงินคงเหลือ: **${fmt(ecoUser.galleons)} G** • 📊 ขุดไปแล้ว **${mUser.totalMines}** รอบ (ได้แร่รวม ${mUser.gemsFound} ชิ้น)\n\n` +
        `${gemLines.join("\n")}\n\n` +
        `💵 **มูลค่าอัญมณีรวมทั้งหมด:** **${fmt(totalValue)} G**`
    )
    .setColor(0x1abc9c);

  const rowButtons = [];
  if (inMineChannel) {
    rowButtons.push(
      new ButtonBuilder()
        .setCustomId("mine:dig")
        .setLabel("ขุดแร่")
        .setEmoji("⛏️")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!currentPick || cdLeft > 0)
    );
  }
  rowButtons.push(
    new ButtonBuilder()
      .setCustomId("mine:sell_menu")
      .setLabel("ขายอัญมณี")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(totalValue <= 0),
    new ButtonBuilder()
      .setCustomId("mine:upgrade_menu")
      .setLabel("ตีบวกไม้กายสิทธิ์")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("mine:pickaxe_menu")
      .setLabel("ซื้อ/อัปเกรดที่ขุด")
      .setEmoji("🛠️")
      .setStyle(ButtonStyle.Secondary)
  );
  const row = new ActionRowBuilder().addComponents(rowButtons);

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองขายอัญมณี =====
function buildSellGemsView(userId, notice = "") {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);

  let totalValue = 0;
  let totalCount = 0;
  const sellableOptions = [];

  const lines = GEM_ORDER.map((k) => {
    const g = GEMS[k];
    const qty = ecoUser.gems[k] || 0;
    const val = qty * g.sellPrice;
    totalValue += val;
    totalCount += qty;
    if (qty > 0) {
      sellableOptions.push({
        label: `ขาย ${g.name} ทั้งหมด (×${qty} = +${fmt(val)} G)`,
        description: `ชิ้นละ ${fmt(g.sellPrice)} G`,
        value: k,
        emoji: g.emoji,
      });
    }
    return `${g.emoji} **${g.name}** — มี **×${qty}** *(ขายได้ ${fmt(val)} G)*`;
  });

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("💰 ตลาดรับซื้ออัญมณีเวทมนตร์")
    .setDescription(
      `${header}💰 เงินในกระเป๋า: **${fmt(ecoUser.galleons)} G**\n\n` +
        `${lines.join("\n")}\n\n` +
        `💵 **ขายทั้งหมดรับทันที:** **+${fmt(totalValue)} G**`
    )
    .setColor(0xf1c40f);

  const components = [];
  if (sellableOptions.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("mine:sell_select")
          .setPlaceholder("เลือกชนิดอัญมณีที่ต้องการขาย...")
          .addOptions(sellableOptions)
      )
    );
  }

  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("mine:sell_all")
        .setLabel(`ขายทั้งหมด (+${fmt(totalValue)} G)`)
        .setEmoji("💎")
        .setStyle(ButtonStyle.Success)
        .setDisabled(totalCount <= 0),
      new ButtonBuilder()
        .setCustomId("mine:upgrade_menu")
        .setLabel("เก็บไว้ตีบวกไม้")
        .setEmoji("✨")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("mine:bag")
        .setLabel("กลับกระเป๋าอัญมณี")
        .setEmoji("◀️")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { embeds: [embed], components };
}

// ===== มุมมองตีบวกไม้กายสิทธิ์ =====
function buildUpgradeWandView(userId, selectedWandKey = null, notice = "") {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const ownedWands = getUserOwnedWands(ecoUser);

  const targetKey =
    selectedWandKey && ownedWands.some((w) => w.key === selectedWandKey)
      ? selectedWandKey
      : ecoUser.equippedWand || TRAINING_WAND_KEY;

  const info = getWandEffectiveInfo(
    ecoUser,
    targetKey === TRAINING_WAND_KEY ? null : targetKey
  );
  const nextLvl = info.upgradeLevel + 1;
  const nextCfg = WAND_UPGRADE_LEVELS[nextLvl];

  const header = notice ? `${notice}\n\n` : "";
  let upgradeDetails = "";
  let canUpgrade = false;

  const stone100Qty = ecoUser.inventory?.upgrade_stone_100 || 0;
  const hasStone100 = Boolean(ecoUser.buffs?.upgradeStone100);
  let canUpgrade100 = false;

  if (!nextCfg) {
    upgradeDetails =
      `🏆 **ไม้นี้ตีบวกเต็มระดับสูงสุด (+${MAX_WAND_UPGRADE} MAX) แล้ว!**\n` +
      `✨ พลังรวมในลานประลอง: **ดาเมจ +${info.totalDmg}**` +
      (info.bonusCrit > 0
        ? ` | **คริ +${Math.round(info.bonusCrit * 100)}%**`
        : "") +
      (info.bonusStamina > 0 ? ` | **แรงเริ่ม +${info.bonusStamina}**` : "");
  } else {
    const enoughGold = ecoUser.galleons >= nextCfg.goldCost;
    const enoughGems = hasEnoughGems(ecoUser.gems, nextCfg.gems);
    canUpgrade = hasStone100 ? enoughGold : enoughGold && enoughGems;
    canUpgrade100 = stone100Qty > 0 && enoughGold;

    const nextTotalDmg = info.baseDmg + nextCfg.bonusDmg;
    const stNote =
      nextCfg.bonusStamina > 0 ? ` + **แรงเริ่ม +${nextCfg.bonusStamina}**` : "";

    const fw = nextCfg.failWeights;
    const riskNote =
      hasStone100
        ? "💎 **บัฟอัญมณีตีบวกติด 100% พร้อมทำงาน! การันตีติดแน่นอน ไม่ต้องใช้แร่เหมือง!**"
        : nextCfg.chance >= 1
          ? "การันตีติด 100%!"
          : `⚠️ ถ้าพลาดสุ่ม: 🛡️ คงเดิม **${fw.stay}%** • 📉 ลด -1 **${fw.drop}%** • 💥 แตกกลับ \`+0\` **${fw.reset}%** *(ไม้ไม่หาย!)*`;
    upgradeDetails =
      `🔮 **ตีบวกขึ้นระดับ \`+${nextLvl}\`** *(โอกาสสำเร็จ **${hasStone100 ? 100 : Math.round(nextCfg.chance * 100)}%**)*\n` +
      `${riskNote}\n` +
      `📈 พลังที่จะได้: ดาเมจ **+${info.totalDmg} ➜ +${nextTotalDmg}**${stNote}\n\n` +
      `📦 **วัตถุดิบที่ต้องใช้ (ตีบวกปกติ):**\n` +
      `${formatGemRequirements(nextCfg.gems, ecoUser.gems)}\n` +
      `${enoughGold ? "✅" : "❌"} 💰 ค่าช่างตีบวก: **${fmt(nextCfg.goldCost)} G** *(มี ${fmt(ecoUser.galleons)} G)*\n` +
      `${stone100Qty > 0 || hasStone100 ? "✅" : "ℹ️"} 💎 **อัญมณีตีบวกติด 100%:** มี **×${stone100Qty}** เม็ด *(กดปุ่มเขียวด้านล่างเพื่อตีบวกติด 100% ทันทีโดยไม่ต้องใช้แร่เหมือง!)*`;
  }

  const embed = new EmbedBuilder()
    .setTitle("✨ แท่นตีบวกไม้กายสิทธิ์ | Wand Forge")
    .setDescription(
      `${header}` +
        `🪄 **ไม้ที่เลือก:** **${info.displayName}**` +
        `${(ecoUser.equippedWand || TRAINING_WAND_KEY) === targetKey ? " *(กำลังถืออยู่)*" : ""}\n` +
        `⚡ พลังปัจจุบัน: ดาเมจ **+${info.totalDmg}**` +
        (info.bonusCrit > 0
          ? ` | คริ **+${Math.round(info.bonusCrit * 100)}%**`
          : "") +
        (info.bonusStamina > 0 ? ` | แรงเริ่ม **+${info.bonusStamina}**` : "") +
        `\n\n${upgradeDetails}`
    )
    .setColor(nextCfg ? 0x9b59b6 : 0xf1c40f);

  const components = [];

  if (ownedWands.length > 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("mine:upgrade_select")
          .setPlaceholder("เลือกไม้กายสิทธิ์ที่จะตีบวก...")
          .addOptions(
            ownedWands.slice(0, 25).map((w) => {
              const wInfo = getWandEffectiveInfo(
                ecoUser,
                w.key === TRAINING_WAND_KEY ? null : w.key
              );
              return {
                label: `${wInfo.displayName}${w.equipped ? " (กำลังถือ)" : ""}`.slice(0, 100),
                description: `ดาเมจรวม +${wInfo.totalDmg}${wInfo.upgradeLevel >= MAX_WAND_UPGRADE ? " • MAX" : ` • ตีบวกได้อีกถึง +${MAX_WAND_UPGRADE}`}`.slice(0, 100),
                value: w.key,
                default: w.key === targetKey,
                emoji: "🪄",
              };
            })
          )
      )
    );
  }

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mine:do_upgrade:${targetKey}`)
      .setLabel(
        nextCfg
          ? `ตีบวกขึ้น +${nextLvl} (${hasStone100 ? 100 : Math.round(nextCfg.chance * 100)}%)`
          : "ตีบวกเต็ม MAX แล้ว"
      )
      .setEmoji(hasStone100 ? "💎" : "✨")
      .setStyle(hasStone100 ? ButtonStyle.Success : ButtonStyle.Danger)
      .setDisabled(!canUpgrade)
  );

  if (nextCfg && !hasStone100) {
    actionRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`mine:do_upgrade_100:${targetKey}`)
        .setLabel(`ใช้ 💎 ตีบวก 100% [×${stone100Qty}]`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(!canUpgrade100)
    );
  }

  actionRow.addComponents(
    new ButtonBuilder()
      .setCustomId("mine:bag")
      .setLabel("กระเป๋าอัญมณี")
      .setEmoji("💎")
      .setStyle(ButtonStyle.Secondary)
  );

  components.push(actionRow);

  return { embeds: [embed], components };
}

// ===== คำสั่งพิมพ์ !mine / !ขุดแร่ และ !upgrade / !ตีบวก =====
async function handleMineCommand(message) {
  return message.reply(buildMinePanelPayload());
}

async function handleUpgradeCommand(message) {
  return message.reply(buildUpgradeShopPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของระบบขุดแร่ & ตีบวกไม้ =====
async function handleMineInteraction(interaction) {
  if (!interaction.customId?.startsWith("mine:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ===== String Select Menus =====
  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === "mine:sell_select") {
      const gemKey = interaction.values[0];
      const gem = GEMS[gemKey];
      if (!gem) return false;

      const eco = loadEconomy();
      const ecoUser = getEconomyUser(eco, userId);
      const qty = ecoUser.gems[gemKey] || 0;
      if (qty <= 0) {
        await interaction.update(
          buildSellGemsView(userId, `❌ ไม่มี ${gem.emoji} **${gem.name}** เหลือให้ขายแล้ว`)
        );
        return true;
      }

      const earned = qty * gem.sellPrice;
      ecoUser.gems[gemKey] = 0;
      ecoUser.galleons += earned;
      saveEconomy(eco);

      await interaction.update(
        buildSellGemsView(
          userId,
          `✅ ขาย ${gem.emoji} **${gem.name} ×${qty}** สำเร็จ! รับเงิน **+${fmt(earned)} G** *(รวม ${fmt(ecoUser.galleons)} G)*`
        )
      );
      return true;
    }

    if (interaction.customId === "mine:upgrade_select") {
      const selectedKey = interaction.values[0];
      await interaction.update(buildUpgradeWandView(userId, selectedKey));
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];
  const mineRaw = getMineChannelId();
  const mineChIdForGuild =
    findCachedChannelIdForGuild(interaction.client, mineRaw, interaction.guildId) ||
    parseChannelIds(mineRaw)[0] ||
    "";
  const inMineChannel =
    parseChannelIds(mineRaw).length === 0 ||
    hasChannelId(mineRaw, interaction.channelId);

  // ===== เปิดหน้าต่างจากแผงหลัก หรือสลับหน้าใน Ephemeral =====
  const respondEphemeralOrUpdate = async (payload) => {
    const isFromEphemeral = interaction.message?.flags?.has(
      MessageFlags.Ephemeral
    );
    if (isFromEphemeral) {
      await interaction.update(payload);
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
  };

  if (action === "pickaxe_menu") {
    await respondEphemeralOrUpdate(
      buildPickaxeShopView(userId, "", { inMineChannel })
    );
    return true;
  }

  if (action === "bag") {
    await respondEphemeralOrUpdate(
      buildGemBagView(userId, displayName, "", { inMineChannel })
    );
    return true;
  }

  if (action === "sell_menu") {
    await respondEphemeralOrUpdate(buildSellGemsView(userId));
    return true;
  }

  if (action === "upgrade_menu") {
    await respondEphemeralOrUpdate(buildUpgradeWandView(userId));
    return true;
  }

  // ===== ซื้อ / อัปเกรดที่ขุดแร่ =====
  if (action === "buy_pickaxe") {
    const pickKey = parts[2];
    const pick = PICKAXES[pickKey];
    if (!pick) return false;

    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    const mStats = loadMiningStats();
    const mUser = getMiningUser(mStats, userId);
    const currentTier = mUser.pickaxe ? PICKAXES[mUser.pickaxe]?.tier || 0 : 0;

    if (currentTier >= pick.tier) {
      await interaction.update(
        buildPickaxeShopView(
          userId,
          `⚠️ มึงมีที่ขุดระดับนี้หรือสูงกว่าอยู่แล้วเพื่อน`,
          { inMineChannel }
        )
      );
      return true;
    }
    if (ecoUser.galleons < pick.price) {
      await interaction.update(
        buildPickaxeShopView(
          userId,
          `❌ เงินไม่พอซื้อ ${pick.emoji} **${pick.name}** *(ต้องการ ${fmt(pick.price)} G มี ${fmt(ecoUser.galleons)} G)*`,
          { inMineChannel }
        )
      );
      return true;
    }

    ecoUser.galleons -= pick.price;
    mUser.pickaxe = pick.key;
    saveEconomy(eco);
    saveMiningStats(mStats);

    const nextHint = inMineChannel
      ? "กดปุ่ม **⛏️ ไปขุดแร่เลย!** ด้านล่างได้ทันที"
      : mineChIdForGuild
        ? `ไปลงเหมืองขุดแร่ได้ที่ห้อง <#${mineChIdForGuild}> เลย!`
        : "ไปลงเหมืองขุดแร่ได้เลย!";
    await interaction.update(
      buildPickaxeShopView(
        userId,
        `✅ ซื้อ ${pick.emoji} **${pick.name}** สำเร็จ! *(หัก ${fmt(pick.price)} G • ${nextHint})*`,
        { inMineChannel }
      )
    );
    return true;
  }

  // ===== ขุดแร่ (ล็อกให้ขุดได้เฉพาะห้อง #เหมืองแร่ และบังคับต้องซื้อที่ขุดก่อน!) =====
  if (action === "dig") {
    if (!inMineChannel) {
      await interaction.reply({
        content: `⛏️ จะขุดแร่ต้องไปกดที่ห้อง <#${mineChId}> นู่นเพื่อน! *(ห้องนี้สำหรับตีบวกและอัปเกรดอุปกรณ์)*`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const mStats = loadMiningStats();
    const mUser = getMiningUser(mStats, userId);
    const currentPick = mUser.pickaxe ? PICKAXES[mUser.pickaxe] : null;

    if (!currentPick) {
      const upgChId = getUpgradeChannelId();
      const whereHint = upgChId ? ` *(หรือไปที่ห้อง <#${upgChId}>)*` : "";
      await respondEphemeralOrUpdate(
        buildPickaxeShopView(
          userId,
          `⚠️ **ยังไม่มีที่ขุดแร่เพื่อน!** ซื้อที่ขุดก่อนถึงจะลงเหมืองได้ *(เริ่มต้นแค่ **200 G** กดซื้อด้านล่างได้เลย${whereHint}!)*`
        )
      );
      return true;
    }

    const cdLeft = MINE_COOLDOWN_MS - (Date.now() - mUser.lastMine);
    if (cdLeft > 0) {
      const msg = `⏳ เพิ่งขุดแร่ไปหยกๆ เหนื่อยก่อนเพื่อน รออีก **${formatCooldownRemaining(cdLeft)}**`;
      await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
      return true;
    }

    // เช็กและหักสเตมิน่าตามระดับที่ขุดแร่ (ไม้ 8 / เหล็ก 6 / เงิน 4 / ก็อบลิน 2)
    const energyRes = consumeEnergy(userId, currentPick.staminaCost);
    if (!energyRes.ok) {
      await interaction.reply(buildLowEnergyReply(energyRes));
      return true;
    }

    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);

    const usedMagnet = Boolean(ecoUser.buffs?.mineMagnet);
    if (usedMagnet) {
      delete ecoUser.buffs.mineMagnet;
    }
    const effectivePick = usedMagnet
      ? { ...currentPick, rareBoost: (currentPick.rareBoost || 1) + 0.6 }
      : currentPick;
    const dropCount =
      randInt(currentPick.minDrops, currentPick.maxDrops) + (usedMagnet ? 2 : 0);
    const foundMap = {};
    const foundRare = [];

    for (let i = 0; i < dropCount; i++) {
      const gem = rollOneGem(effectivePick);
      foundMap[gem.key] = (foundMap[gem.key] || 0) + 1;
      ecoUser.gems[gem.key] = (ecoUser.gems[gem.key] || 0) + 1;
      if (gem.rare) foundRare.push(gem);
    }

    mUser.lastMine = Date.now();
    mUser.totalMines += 1;
    mUser.gemsFound += dropCount;
    saveEconomy(eco);
    saveMiningStats(mStats);

    let estVal = 0;
    const foundLines = Object.entries(foundMap).map(([gKey, qty]) => {
      const g = GEMS[gKey];
      estVal += g.sellPrice * qty;
      const nowHave = ecoUser.gems[gKey] || 0;
      return `• ${g.emoji} **${g.name}** *(ระดับ${g.rarity})* **+${qty}** *(มูลค่า ${fmt(g.sellPrice * qty)} G • มีในกระเป๋า ${nowHave})*`;
    });

    const summaryInline = Object.entries(foundMap)
      .map(([gKey, qty]) => `${GEMS[gKey].emoji} **${GEMS[gKey].name}** ×${qty}`)
      .join(", ");

    const embed = new EmbedBuilder()
      .setTitle(
        `⛏️ ขุดแร่สำเร็จ! (รอบที่ ${mUser.totalMines} • ${currentPick.emoji} ${currentPick.name})`
      )
      .setDescription(
        `คุณเหวี่ยงอีเต้อลงไปในเหมืองคริสตัลต้องห้ามและขุดได้:\n\n` +
          `${foundLines.join("\n")}\n\n` +
          `💵 มูลค่ารวมรอบนี้: **~${fmt(estVal)} G** *(เก็บเข้ากระเป๋าอัญมณีแล้ว!)*\n` +
          `⚡ สเตมิน่าคงเหลือ: **${energyRes.stamina}/${energyRes.maxStamina}** ${energyRes.bar} *(ใช้ไป -${currentPick.staminaCost} ⚡)*\n` +
          `⏱️ คูลดาวน์ขุดรอบถัดไป: **5 วินาที**`
      )
      .setColor(foundRare.length > 0 ? 0xe74c3c : 0x2ecc71);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("mine:dig")
        .setLabel("ขุดต่อ")
        .setEmoji("⛏️")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("mine:sell_menu")
        .setLabel("ขายอัญมณี")
        .setEmoji("💰")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("mine:upgrade_menu")
        .setLabel("ตีบวกไม้กายสิทธิ์")
        .setEmoji("✨")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId("mine:bag")
        .setLabel("กระเป๋าอัญมณี")
        .setEmoji("💎")
        .setStyle(ButtonStyle.Secondary)
    );

    await respondEphemeralOrUpdate({ embeds: [embed], components: [row] });

    // โพสต์บอกในห้องว่าขุดได้อะไร (ถ้าเจอแร่ระดับตำนานจะไฮไลต์พิเศษ!)
    const publicLine =
      foundRare.length > 0
        ? `💎🔥 **ดวงโคตรดี!!** <@${userId}> ขุดได้ ${summaryInline} *(มูลค่า ~${fmt(estVal)} G)*`
        : `⛏️ <@${userId}> ขุดแร่ได้ ${summaryInline} *(~${fmt(estVal)} G)*`;
    await interaction.channel?.send(publicLine).catch(() => {});
    if (onMiningPublicEvent) onMiningPublicEvent(interaction.channelId);
    return true;
  }

  // ===== ขายอัญมณีทั้งหมด =====
  if (action === "sell_all") {
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);

    let earned = 0;
    let totalSold = 0;
    for (const k of GEM_ORDER) {
      const qty = ecoUser.gems[k] || 0;
      if (qty > 0) {
        earned += qty * GEMS[k].sellPrice;
        totalSold += qty;
        ecoUser.gems[k] = 0;
      }
    }

    if (totalSold <= 0) {
      await interaction.update(
        buildSellGemsView(userId, "❌ ไม่มีอัญมณีในกระเป๋าให้ขายเลยเพื่อน ไปขุดก่อน!")
      );
      return true;
    }

    ecoUser.galleons += earned;
    saveEconomy(eco);

    await interaction.update(
      buildSellGemsView(
        userId,
        `✅ ขายอัญมณีทั้งหมด **${totalSold} ชิ้น** สำเร็จ! รับเงินเข้าธนาคาร **+${fmt(earned)} G** *(รวม **${fmt(ecoUser.galleons)} G**)*`
      )
    );
    return true;
  }

  // ===== กดตีบวกไม้กายสิทธิ์ (ปกติ หรือ ใช้ 💎 อัญมณีตีบวกติด 100% โดยตรง!) =====
  if (action === "do_upgrade" || action === "do_upgrade_100") {
    const targetKey = parts[2];
    const directStone100 = action === "do_upgrade_100";
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    const ownedWands = getUserOwnedWands(ecoUser);

    if (!ownedWands.some((w) => w.key === targetKey)) {
      await interaction.update(
        buildUpgradeWandView(userId, null, "❌ ไม่พบไม้กายสิทธิ์ด้ามนี้ในคลังของคุณ")
      );
      return true;
    }

    const curLvl = getWandUpgradeLevel(ecoUser, targetKey);
    const nextLvl = curLvl + 1;
    const cfg = WAND_UPGRADE_LEVELS[nextLvl];

    if (!cfg) {
      await interaction.update(
        buildUpgradeWandView(
          userId,
          targetKey,
          `🏆 ไม้ด้ามนี้ตีบวกเต็ม +${MAX_WAND_UPGRADE} แล้ว!`
        )
      );
      return true;
    }

    const hasBuff100 = Boolean(ecoUser.buffs?.upgradeStone100);
    const using100 = directStone100 || hasBuff100;

    if (directStone100 && !hasBuff100 && !(ecoUser.inventory?.upgrade_stone_100 > 0)) {
      await interaction.update(
        buildUpgradeWandView(
          userId,
          targetKey,
          "❌ ไม่มี **💎 อัญมณีตีบวกติด 100%** ในคลังเลยเพื่อน! *(เปิดหาได้จาก 🎁 กล่องสุ่มทั้ง 3 ระดับ)*"
        )
      );
      return true;
    }

    if (ecoUser.galleons < cfg.goldCost || (!using100 && !hasEnoughGems(ecoUser.gems, cfg.gems))) {
      await interaction.update(
        buildUpgradeWandView(
          userId,
          targetKey,
          "❌ อัญมณีหรือเงินยังไม่พอตีบวกขึ้นระดับนี้เพื่อน!"
        )
      );
      return true;
    }

    // หักค่าช่าง + วัตถุดิบ (ถ้าใช้อัญมณี 100% ไม่ต้องเสียแร่เหมือง!)
    ecoUser.galleons -= cfg.goldCost;
    if (hasBuff100) {
      delete ecoUser.buffs.upgradeStone100;
    } else if (directStone100) {
      ecoUser.inventory.upgrade_stone_100 -= 1;
      if (ecoUser.inventory.upgrade_stone_100 <= 0) {
        delete ecoUser.inventory.upgrade_stone_100;
      }
    } else {
      for (const [gKey, need] of Object.entries(cfg.gems)) {
        ecoUser.gems[gKey] = Math.max(0, (ecoUser.gems[gKey] || 0) - need);
      }
    }

    const mStats = loadMiningStats();
    const mUser = getMiningUser(mStats, userId);
    mUser.upgradesAttempted += 1;

    const usedStone100 = using100;

    const succeeded = usedStone100 || Math.random() <= cfg.chance;
    let failOutcome = null; // "stay" | "drop" | "reset"
    if (succeeded) {
      ecoUser.wandUpgrades[targetKey] = nextLvl;
      mUser.upgradesSucceeded += 1;
    } else {
      failOutcome = rollUpgradeFailOutcome(cfg);
      if (failOutcome === "reset") {
        // 💥 ไม้แตก! รีเซ็ตกลับเป็น +0 (ไม้ไม่หายจากคลัง)
        ecoUser.wandUpgrades[targetKey] = 0;
      } else if (failOutcome === "drop") {
        // 📉 พลังร้าว! ลดลง 1 ขั้น
        ecoUser.wandUpgrades[targetKey] = Math.max(0, curLvl - 1);
      }
      // "stay" -> คงระดับเดิมไว้ไม่เปลี่ยนแปลง
    }

    saveEconomy(eco);
    saveMiningStats(mStats);

    const updatedInfo = getWandEffectiveInfo(
      ecoUser,
      targetKey === TRAINING_WAND_KEY ? null : targetKey
    );

    let notice = "";
    if (succeeded) {
      const maxBadge = nextLvl >= MAX_WAND_UPGRADE ? " 👑 **MAX!!**" : "";
      const stoneBadge = usedStone100 ? " *(ใช้ 💎 อัญมณีตีบวกติด 100%!)*" : "";
      notice = `🎉 **ตีบวกสำเร็จ!!** **${updatedInfo.displayName}**${maxBadge}${stoneBadge} เปล่งประกายพลังเวท! *(ดาเมจรวม **+${updatedInfo.totalDmg}**${updatedInfo.bonusStamina > 0 ? ` | แรงเริ่ม **+${updatedInfo.bonusStamina}**` : ""})*`;
    } else if (failOutcome === "stay") {
      notice = `🛡️ **ตีบวกขึ้น +${nextLvl} พลาด — แต่รอดหวุดหวิด!** อัญมณีสลายไป แต่ **${updatedInfo.displayName}** **ยังคงอยู่ที่ระดับ \`+${curLvl}\` เหมือนเดิม!**`;
    } else if (failOutcome === "drop") {
      notice = `📉 **ตีบวกขึ้น +${nextLvl} พลาด — พลังเวทร้าว!** ระดับตีบวกของ **${updatedInfo.baseName}** **ลดลง 1 ขั้น** จาก \`+${curLvl}\` เหลือ **\`+${updatedInfo.upgradeLevel}\`**! *(ไม้ไม่หายจากคลัง)*`;
    } else {
      notice = `💥💔 **ไม้แตก!! ตีบวกขึ้น +${nextLvl} พลาด!** พลังเวทแตกสลาย อัญมณีหายหมด และ **${updatedInfo.baseName}** *(เดิม +${curLvl})* ถูกรีเซ็ตกลับเป็น **\`+0\`**! *(ไม้ไม่หายจากคลัง — เริ่มตีบวกใหม่ตั้งแต่ +0 ได้เลยเพื่อน!)*`;
    }

    await interaction.update(buildUpgradeWandView(userId, targetKey, notice));

    // ประกาศทั้งห้องเมื่อตีบวกติด +5 ขึ้นไป หรือเมื่อพลาดจนไม้แตกกลับ +0 / ลดขั้นระดับสูง!
    if (succeeded && nextLvl >= 5) {
      const crown =
        nextLvl >= MAX_WAND_UPGRADE
          ? "👑🌌 **ตำนานจุติ!! ตีบวกเต็ม +10 MAX!!**"
          : nextLvl >= 8
            ? "🔥✨ **ตีบวกระดับตำนานติด!!**"
            : "✨🔥 **ตีบวกติดระดับสูง!!**";
      await interaction.channel
        ?.send(
          `${crown} <@${userId}> อัปเกรด **${updatedInfo.displayName}** สำเร็จ! *(ดาเมจรวม +${updatedInfo.totalDmg}${updatedInfo.bonusStamina > 0 ? ` | แรงเริ่ม +${updatedInfo.bonusStamina}` : ""})*`
        )
        .catch(() => {});
      if (onUpgradePublicEvent) onUpgradePublicEvent(interaction.channelId);
      if (onMiningPublicEvent) onMiningPublicEvent(interaction.channelId);
    } else if (!succeeded && curLvl >= 1 && failOutcome === "reset") {
      await interaction.channel
        ?.send(
          `💥💔 **เสียงไม้แตกดังลั่นร้าน!!** <@${userId}> ตีบวก **${updatedInfo.baseName}** (\`+${curLvl} ➜ +${nextLvl}\`) พลาด! ไม้ไม่หายแต่พลังรีเซ็ตกลับเป็น **+0** แล้ว!`
        )
        .catch(() => {});
      if (onUpgradePublicEvent) onUpgradePublicEvent(interaction.channelId);
      if (onMiningPublicEvent) onMiningPublicEvent(interaction.channelId);
    } else if (!succeeded && curLvl >= 5 && failOutcome === "drop") {
      await interaction.channel
        ?.send(
          `📉😬 **พลังเวทร้าว!** <@${userId}> ตีบวก **${updatedInfo.baseName}** (\`+${curLvl} ➜ +${nextLvl}\`) พลาด! ระดับลดลงเหลือ **+${updatedInfo.upgradeLevel}**!`
        )
        .catch(() => {});
      if (onUpgradePublicEvent) onUpgradePublicEvent(interaction.channelId);
      if (onMiningPublicEvent) onMiningPublicEvent(interaction.channelId);
    }
    return true;
  }

  return false;
}

module.exports = {
  MINE_COOLDOWN_MS,
  TRAINING_WAND_KEY,
  GEMS,
  GEM_ORDER,
  PICKAXES,
  PICKAXE_ORDER,
  WAND_UPGRADE_LEVELS,
  MAX_WAND_UPGRADE,
  getWandUpgradeLevel,
  getWandUpgradeBonus,
  getWandEffectiveInfo,
  isMineCommand,
  isUpgradeCommand,
  buildMinePanelPayload,
  buildUpgradeShopPanelPayload,
  handleMineCommand,
  handleUpgradeCommand,
  handleMineInteraction,
  setOnMiningPublicEvent,
  setOnUpgradePublicEvent,
};
