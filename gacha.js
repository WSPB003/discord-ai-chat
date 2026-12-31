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
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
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

function getPoolForBoxRarity(boxKey, rarity) {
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
  ]),
];

const GACHA_BOXES = {
  student_box: {
    key: "student_box",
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
    emoji: "👑",
    name: "หีบต้องห้าม SSR",
    price: 100000,
    usesPity: true,
    rates: [
      { rarity: "epic", weight: 76 },
      { rarity: "ssr", weight: 20 },
      { rarity: "mythic", weight: 4 },
    ],
    desc: "การันตีขั้นต่ำ 🟣 Epic+ (ไม่มี Common/Rare!) • Pity 30 • ☠️ ไม้เอลเดอร์ยมทูต + 👑 มังกรจักรพรรดิ!",
  },
};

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

  const embed = new EmbedBuilder()
    .setTitle("🎁 คลังกล่องสุ่มเวทมนตร์ตรอกไดแอกอน | Hogwarts Mystery Vault")
    .setDescription(
      `${header}💰 เงินสดของคุณ: **${fmt(user.galleons)} G** | 🎯 Pity หีบต้องห้าม: **${user.gachaPity}/${SSR_PITY_LIMIT}** *(เปิดไปแล้ว ${fmt(user.gachaPulls)} ครั้ง)*\n\n` +
        `• 📦 **กล่องนักเรียน (\`${fmt(GACHA_BOXES.student_box.price)} G\`):** ${GACHA_BOXES.student_box.desc}\n` +
        `• 🔮 **กล่องพ่อมดชั้นสูง (\`${fmt(GACHA_BOXES.wizard_box.price)} G\`):** ${GACHA_BOXES.wizard_box.desc}\n` +
        `• 👑 **หีบต้องห้าม SSR (\`${fmt(GACHA_BOXES.ssr_box.price)} G\`):** ${GACHA_BOXES.ssr_box.desc}\n\n` +
        `✨ **ของรางวัลลิมิเต็ดที่มีเอฟเฟกต์จริงทุกชิ้น:**\n` +
        `• 💍📿🪬 **9 เครื่องประดับถาวร (+Max MP!):** ระดับ Epic ออกได้ทั้ง 3 กล่อง • ระดับ SSR/Mythic เฉพาะหีบแสน!\n` +
        `• 🪄 **14 ไม้กายสิทธิ์ลิมิเต็ด** *(ตั้งแต่ Common ยัน ☠️ ไม้เอลเดอร์แห่งยมทูต +42 ดาเมจ +35% เจาะเกราะ + ดูดเลือด!)*\n` +
        `• 🛡️ **12 เสื้อคลุม & ชุดเกราะเวทมนตร์** *(สูงสุด 👻 ผ้าคลุมล่องหนยมทูต +95 HP +65 MP ลดดาเมจ -18% ตีแรง +15%!)*\n` +
        `• 💎 **อัญมณีตีบวกติด 100% (ออกได้ทั้ง 3 กล่อง!)** • 🗡️ **รูนเจาะเกราะ** • 🩸 **ขวดตัดดูดเลือด** • 💥 **น้ำยาตีแรง +45%!**\n` +
        `• 🥚 **ไข่สัตว์หายาก 4 ชนิด & ไข่สัตว์ในตำนาน 3 ชนิด** *(ฟีนิกซ์ / บาซิลิสก์ / มังกร!)*`
    )
    .setColor(0x9b59b6);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:open:student_box")
      .setLabel(`กล่องนักเรียน (${fmt(GACHA_BOXES.student_box.price)} G)`)
      .setEmoji("📦")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < GACHA_BOXES.student_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:wizard_box")
      .setLabel(`กล่องพ่อมด (${fmt(GACHA_BOXES.wizard_box.price)} G)`)
      .setEmoji("🔮")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons < GACHA_BOXES.wizard_box.price),
    new ButtonBuilder()
      .setCustomId("gacha:open:ssr_box")
      .setLabel(`หีบต้องห้าม SSR (${fmt(GACHA_BOXES.ssr_box.price)} G)`)
      .setEmoji("👑")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(user.galleons < GACHA_BOXES.ssr_box.price)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("gacha:rates")
      .setLabel("ดูอัตราออก & รายชื่อของ")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("เปิดคลังเก็บของ")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2],
    files: banner ? [banner.attachment] : [],
  };
}

function buildGachaRatesView() {
  const fmtList = (keys) =>
    keys.map((k) => SHOP_ITEMS[k]?.name || k).join(" • ").slice(0, 1020);
  const ssrOnlyAll = [
    ...SSR_EXCLUSIVE_POOLS.mythic,
    ...SSR_EXCLUSIVE_POOLS.ssr,
  ];

  const embed = new EmbedBuilder()
    .setTitle("📜 อัตราการออก & รายชื่อไอเทมกล่องสุ่มเวทมนตร์")
    .setDescription(
      `• 📦 **กล่องนักเรียน (\`${fmt(GACHA_BOXES.student_box.price)} G\`):** ⚪ 64% | 🔵 26% | 🟣 8% | 🌟 1.8% | 👑 0.2%\n` +
        `• 🔮 **กล่องพ่อมดชั้นสูง (\`${fmt(GACHA_BOXES.wizard_box.price)} G\`):** ⚪ 24% | 🔵 46% | 🟣 21% | 🌟 7.5% | 👑 1.5%\n` +
        `• 👑 **หีบต้องห้าม SSR (\`${fmt(GACHA_BOXES.ssr_box.price)} G\`):** ~~⚪ 0%~~ | ~~🔵 0%~~ | 🟣 **76%** | 🌟 **20%** | 👑 **4%** *(ไม่มี Common/Rare! • การันตี 🌟/👑 ทุก 30 ครั้ง • +13 ของเทพเฉพาะหีบแสน!)*`
    )
    .addFields(
      { name: "👑 เฉพาะหีบต้องห้าม SSR (100,000 G)", value: fmtList(ssrOnlyAll) },
      { name: "👑 MYTHIC (ตู้หลักทั้ง 3 กล่อง)", value: fmtList(LOOT_POOLS.mythic) },
      { name: "🌟 SSR (ตู้หลักทั้ง 3 กล่อง)", value: fmtList(LOOT_POOLS.ssr) },
      { name: "🟣 EPIC (ตู้หลักทั้ง 3 กล่อง • มี +MP & ตีบวก 100%!)", value: fmtList(LOOT_POOLS.epic) },
      { name: "🔵 RARE & ⚪ COMMON", value: fmtList([...LOOT_POOLS.rare, ...LOOT_POOLS.common]) }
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
  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("gacha:")) return false;

  const userId = interaction.user.id;
  const parts = interaction.customId.split(":");
  const action = parts[1];
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  if (isGachaLocked() && (action === "menu" || action === "open")) {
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
  RARITIES,
  LOOT_POOLS,
  WIZARD_EXCLUSIVE_POOLS,
  SSR_EXCLUSIVE_POOLS,
  ALL_GACHA_ITEM_KEYS,
  SSR_PITY_LIMIT,
  isGachaLocked,
  setGachaLocked,
  rollBoxItem,
  rollFreeBoxDrop,
  isGachaCommand,
  buildGachaMenuView,
  handleGachaCommand,
  handleGachaInteraction,
  setOnGachaPublicEvent,
};
