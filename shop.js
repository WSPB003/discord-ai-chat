const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} = require("discord.js");

const DATA_FILE =
  process.env.STATS_FILE_PATH?.trim() || path.join(__dirname, "stats.json");

const START_GALLEONS = 1000;
const MAX_LOAN = 1000;
const DAILY_REWARD = 200;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const SHOP_COMMANDS = new Set([
  "!shop",
  "!bal",
  "!daily",
  "!bag",
  "!equip",
  "!sell",
  "!pay",
  "!loan",
  "!repay",
]);

const SHOP_ITEMS = {
  // ===== ไม้กายสิทธิ์ (type: 'wand') =====
  wand_holly: {
    name: "ไม้ฮอลลี่ (ขนนกฟีนิกซ์)",
    type: "wand",
    price: 600,
    bonusDmg: 3,
    bonusCrit: 0,
    desc: "ถาวร: ดาเมจคาถา +3 ใน !duel",
  },
  wand_oak: {
    name: "ไม้โอ๊ก (เอ็นหัวใจมังกร)",
    type: "wand",
    price: 1200,
    bonusDmg: 6,
    bonusCrit: 0,
    desc: "ถาวร: ดาเมจคาถา +6 ใน !duel",
  },
  wand_walnut: {
    name: "ไม้วอลนัต (ขนหางยูนิคอร์น)",
    type: "wand",
    price: 2200,
    bonusDmg: 9,
    bonusCrit: 0.05,
    desc: "ถาวร: ดาเมจ +9 | คริติคอล +5%",
  },
  wand_elder: {
    name: "ไม้เอลเดอร์ (Elder Wand)",
    type: "wand",
    price: 5000,
    bonusDmg: 14,
    bonusCrit: 0.1,
    desc: "ถาวร: ดาเมจ +14 | คริติคอล +10%",
  },

  // ===== น้ำยา (type: 'consumable') =====
  pepperup: {
    name: "น้ำยาชูกำลัง (Pepperup)",
    type: "consumable",
    price: 150,
    desc: "กดใช้ใน !duel: ฟื้น Stamina +40 (ไม่เสียเทิร์น)",
  },
  episkey_kit: {
    name: "น้ำยาฟื้นฟู (Wiggenweld)",
    type: "consumable",
    price: 200,
    desc: "กดใช้ใน !duel: ฟื้น HP +30 (ไม่เสียเทิร์น)",
  },
  felix_felicis: {
    name: "น้ำยานำโชค (Felix Felicis)",
    type: "consumable",
    price: 450,
    desc: "กดใช้ใน !duel: โจมตีครั้งถัดไปคริติคอล 100%",
  },

  // ===== ม้วนคาถาต้องห้าม (type: 'scroll') =====
  sectum_scroll: {
    name: "ม้วนคาถา Sectumsempra",
    type: "scroll",
    spellKey: "sectumsempra",
    price: 350,
    desc: "ร่าย Sectumsempra ได้ทันทีใน !duel (55 ST)",
  },
  crucio_scroll: {
    name: "ม้วนคาถา Crucio",
    type: "scroll",
    spellKey: "crucio",
    price: 500,
    desc: "ร่าย Crucio ทะลุเกราะทันทีใน !duel (65 ST)",
  },
  imperio_scroll: {
    name: "ม้วนคาถา Imperio",
    type: "scroll",
    spellKey: "imperio",
    price: 500,
    desc: "ร่าย Imperio บังคับตีตัวเองทันทีใน !duel (60 ST)",
  },
  avada_scroll: {
    name: "ม้วนคาถา Avada Kedavra",
    type: "scroll",
    spellKey: "avada",
    price: 1000,
    desc: "ร่าย Avada Kedavra ทันทีใน !duel (95 ST)",
  },
};

function isShopCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return SHOP_COMMANDS.has(cmd);
}

function getMaxStamina(debt = 0) {
  const clampedDebt = Math.max(0, Math.min(MAX_LOAN, Number(debt) || 0));
  const penalty = (clampedDebt / MAX_LOAN) * 50; // กู้เต็ม 1,000 G -> ลด 50%
  return Math.round(100 - penalty); // ต่ำสุด 50, สูงสุด 100
}

function loadData() {
  if (!fs.existsSync(DATA_FILE)) return {};
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    console.error("[Data Load Error]", err.message);
    return {};
  }
}

function saveData(data) {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("[Data Save Error]", err.message);
  }
}

function getUser(data, userId) {
  if (!data[userId]) {
    data[userId] = {
      wins: 0,
      losses: 0,
      streak: 0,
      bestStreak: 0,
      galleons: START_GALLEONS,
      debt: 0,
      lastDaily: 0,
      equippedWand: null,
      inventory: {},
    };
  }
  const u = data[userId];
  if (typeof u.wins !== "number") u.wins = 0;
  if (typeof u.losses !== "number") u.losses = 0;
  if (typeof u.streak !== "number") u.streak = 0;
  if (typeof u.bestStreak !== "number") u.bestStreak = 0;
  if (typeof u.galleons !== "number") u.galleons = START_GALLEONS;
  if (typeof u.debt !== "number") u.debt = 0;
  if (!u.inventory || typeof u.inventory !== "object") u.inventory = {};
  if (typeof u.lastDaily !== "number") u.lastDaily = 0;
  if (u.equippedWand === undefined) u.equippedWand = null;
  return u;
}

// ===== คำสั่งร้านค้าและธนาคารกริงกอตส์ =====
async function handleShopCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  const data = loadData();
  const user = getUser(data, message.author.id);

  // !bal [@เพื่อน] — เช็กเงิน หนี้ และสเตมิน่าเริ่มต้น
  if (cmd === "!bal") {
    const target = message.mentions.users.first() || message.author;
    const targetUser = getUser(data, target.id);
    saveData(data);
    const maxSt = getMaxStamina(targetUser.debt);
    return message.reply(
      `💰 <@${target.id}> มีเงิน **${targetUser.galleons} G**\n` +
        `🏦 หนี้กริงกอตส์: **${targetUser.debt}/${MAX_LOAN} G** | 💧 สเตมิน่าเริ่มประลอง: **${maxSt}/100**`
    );
  }

  // !daily — รับเงินรายวัน (+200 G / 24 ชม.)
  if (cmd === "!daily") {
    const diff = Date.now() - user.lastDaily;
    if (diff < DAILY_COOLDOWN_MS) {
      const remainingMs = DAILY_COOLDOWN_MS - diff;
      const hoursLeft = Math.floor(remainingMs / (60 * 60 * 1000));
      const minsLeft = Math.ceil(
        (remainingMs % (60 * 60 * 1000)) / (60 * 1000)
      );
      const timeText =
        hoursLeft > 0
          ? `${hoursLeft} ชม. ${minsLeft} นาที`
          : `${minsLeft} นาที`;
      return message.reply(
        `⏳ รับเงินรายวันไปแล้วเพื่อน อย่ารีบ รออีก **${timeText}**`
      );
    }

    user.galleons += DAILY_REWARD;
    user.lastDaily = Date.now();
    saveData(data);
    return message.reply(
      `🎁 รับเงินรายวันสำเร็จ! ได้ไป **+${DAILY_REWARD} G** (ยอดรวม **${user.galleons} G**)`
    );
  }

  // !bag — เช็กกระเป๋า ไม้ที่ถือ หนี้ และไอเทมทั้งหมด
  if (cmd === "!bag") {
    const wandName = user.equippedWand
      ? SHOP_ITEMS[user.equippedWand]?.name
      : "ไม้กายสิทธิ์ฝึกหัด (พื้นฐาน)";
    const maxSt = getMaxStamina(user.debt);
    const entries = Object.entries(user.inventory).filter(([, qty]) => qty > 0);
    const listText = entries.length
      ? entries
          .map(([key, qty]) => {
            const item = SHOP_ITEMS[key];
            const tag = item?.type === "wand" ? " *(ถาวร)*" : ` ×${qty}`;
            return `• **${item?.name || key}** (\`${key}\`)${tag}`;
          })
          .join("\n")
      : "ยังไม่มีของในกระเป๋าเลยเพื่อน โล่งจัด";

    const displayName =
      message.member?.displayName ||
      message.author.displayName ||
      message.author.username;

    saveData(data);
    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`🎒 กระเป๋าของ ${displayName}`)
          .setDescription(
            `💰 เงิน: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 ST เริ่มต้น **${maxSt}/100**)\n` +
              `🪄 ไม้ที่ถืออยู่: **${wandName}**\n\n` +
              `**รายการของในกระเป๋า:**\n${listText}`
          )
          .setColor(0x3498db),
      ],
    });
  }

  // !equip <รหัสไม้ | none> — สลับไม้กายสิทธิ์ที่ถือ
  if (cmd === "!equip") {
    const wandKey = args[1]?.toLowerCase();
    if (wandKey === "none" || wandKey === "off") {
      user.equippedWand = null;
      saveData(data);
      return message.reply("🪄 ถอดไม้กายสิทธิ์กลับไปใช้ไม้ฝึกหัดแล้วเพื่อน");
    }

    const item = SHOP_ITEMS[wandKey];
    if (!item || item.type !== "wand") {
      return message.reply(
        "❓ วิธีใช้: `!equip <รหัสไม้>` (ดูรหัสไม้ใน `!bag` เช่น `!equip wand_oak` หรือ `!equip none` เพื่อถอด)"
      );
    }
    if (!user.inventory[wandKey] || user.inventory[wandKey] <= 0) {
      return message.reply(
        `❌ ยังไม่มี **${item.name}** ในกระเป๋าเลยเพื่อน ไปซื้อใน \`!shop\` ก่อน`
      );
    }
    user.equippedWand = wandKey;
    saveData(data);
    return message.reply(
      `🪄 สวมใส่ **${item.name}** เรียบร้อย! (${item.desc})`
    );
  }

  // !sell <รหัสไอเทม> [จำนวน] — ขายคืนร้าน 50%
  if (cmd === "!sell") {
    const itemKey = args[1]?.toLowerCase();
    const qty = Math.max(1, parseInt(args[2], 10) || 1);
    const item = SHOP_ITEMS[itemKey];

    if (!item) {
      return message.reply(
        "❓ วิธีใช้: `!sell <รหัสไอเทม> [จำนวน]` (ดูรหัสไอเทมได้จาก `!bag`)"
      );
    }
    const owned = user.inventory[itemKey] || 0;
    if (owned < qty) {
      return message.reply(
        `❌ มึงมี **${item.name}** แค่ **${owned}** ชิ้นเอง จะขายเกินทำไม`
      );
    }

    const totalRefund = Math.floor(item.price * 0.5) * qty;
    user.inventory[itemKey] -= qty;
    if (user.inventory[itemKey] <= 0) {
      delete user.inventory[itemKey];
    }
    if (item.type === "wand" && user.equippedWand === itemKey) {
      user.equippedWand = null;
    }
    user.galleons += totalRefund;
    saveData(data);

    return message.reply(
      `💸 ขาย **${item.name}** ×${qty} สำเร็จ! รับคืน **+${totalRefund} G** (ยอดรวม **${user.galleons} G**)`
    );
  }

  // !pay @เพื่อน <จำนวนเงิน> — โอนเงินให้เพื่อน
  if (cmd === "!pay") {
    const target = message.mentions.users.first();
    const numericArg = content
      .replace(/<@!?\d+>/g, "")
      .trim()
      .split(/\s+/)[1];
    const amount = parseInt(numericArg, 10);

    if (
      !target ||
      target.bot ||
      target.id === message.author.id ||
      Number.isNaN(amount) ||
      amount <= 0
    ) {
      return message.reply("❓ วิธีใช้: `!pay @เพื่อน <จำนวนเงิน>`");
    }
    if (user.galleons < amount) {
      return message.reply(
        `❌ เงินไม่พอโอนเพื่อน ตอนนี้มีอยู่ **${user.galleons} G**`
      );
    }

    const targetUser = getUser(data, target.id);
    user.galleons -= amount;
    targetUser.galleons += amount;
    saveData(data);
    return message.reply(
      `🤝 โอน **${amount} G** ให้ <@${target.id}> เรียบร้อย! (คงเหลือ **${user.galleons} G**)`
    );
  }

  // !loan <จำนวนเงิน> — กู้เงินธนาคารกริงกอตส์ (สูงสุด 1,000 G แลกลด Stamina เหลือต่ำสุด 50%)
  if (cmd === "!loan") {
    const amount = parseInt(args[1], 10);
    const canBorrow = MAX_LOAN - user.debt;

    if (canBorrow <= 0) {
      return message.reply(
        `❌ กู้เต็มวงเงิน **${MAX_LOAN} G** แล้วเพื่อน หาเงินมาคืนก่อนด้วย \`!repay <จำนวน>\``
      );
    }
    if (Number.isNaN(amount) || amount <= 0) {
      return message.reply(
        `🏦 **ธนาคารกริงกอตส์**\n` +
          `วิธีใช้: \`!loan <จำนวนเงิน>\` *(กู้ได้อีกสูงสุด **${canBorrow} G**)*\n` +
          `⚠️ ยิ่งกู้เยอะ เพดาน Stamina ใน \`!duel\` ยิ่งลดลง (กู้เต็ม 1,000 G เหลือ 50%)`
      );
    }
    if (amount > canBorrow) {
      return message.reply(
        `❌ กู้เกินวงเงินเพื่อน ตอนนี้กู้เพิ่มได้สูงสุด **${canBorrow} G** (หนี้ปัจจุบัน **${user.debt}/${MAX_LOAN} G**)`
      );
    }

    user.debt += amount;
    user.galleons += amount;
    saveData(data);

    const newMaxSt = getMaxStamina(user.debt);
    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🏦 กู้เงินจากธนาคารกริงกอตส์สำเร็จ!")
          .setDescription(
            `ได้รับเงินเพิ่ม: **+${amount} G** (ยอดเงินรวม **${user.galleons} G**)\n` +
              `หนี้สะสมปัจจุบัน: **${user.debt}/${MAX_LOAN} G**\n` +
              `⚠️ **ผลกระทบ:** เพดาน Stamina ใน \`!duel\` ของมึงลดเหลือ **${newMaxSt}/100**`
          )
          .setColor(0xe67e22),
      ],
    });
  }

  // !repay <จำนวนเงิน | all> — คืนหนี้ปลดล็อก Stamina คืน
  if (cmd === "!repay") {
    const arg = args[1]?.toLowerCase();
    if (user.debt <= 0) {
      return message.reply(
        "✅ ไม่มีหนี้ค้างกับกริงกอตส์สักแดงเดียว สเตมิน่าเต็ม **100/100** สบายตัว!"
      );
    }

    let amount =
      arg === "all" ? Math.min(user.debt, user.galleons) : parseInt(arg, 10);
    if (Number.isNaN(amount) || amount <= 0) {
      return message.reply(
        `❓ วิธีใช้: \`!repay <จำนวนเงิน>\` หรือ \`!repay all\` (หนี้คงเหลือ **${user.debt} G**)`
      );
    }
    if (amount > user.debt) amount = user.debt;
    if (user.galleons < amount) {
      return message.reply(
        `❌ เงินไม่พอคืนหนี้เพื่อน ตอนนี้มีอยู่ **${user.galleons} G**`
      );
    }

    user.galleons -= amount;
    user.debt -= amount;
    saveData(data);

    const newMaxSt = getMaxStamina(user.debt);
    return message.reply(
      `✅ ชำระหนี้ **${amount} G** เรียบร้อย!\n` +
        `💰 เงินคงเหลือ: **${user.galleons} G** | 🏦 หนี้คงเหลือ: **${user.debt}/${MAX_LOAN} G**\n` +
        `💧 เพดาน Stamina ใน \`!duel\` ฟื้นกลับมาเป็น **${newMaxSt}/100**!`
    );
  }

  // !shop — เปิดหน้าร้านค้าตรอกไดแอกอน & ตรอกน็อกเทิร์น
  if (cmd === "!shop") {
    saveData(data);
    const maxSt = getMaxStamina(user.debt);
    const wands = Object.entries(SHOP_ITEMS).filter(
      ([, i]) => i.type === "wand"
    );
    const potions = Object.entries(SHOP_ITEMS).filter(
      ([, i]) => i.type === "consumable"
    );
    const scrolls = Object.entries(SHOP_ITEMS).filter(
      ([, i]) => i.type === "scroll"
    );

    const formatGroup = (entries) =>
      entries
        .map(([, i]) => `• **${i.name}** — \`${i.price} G\`\n  ↳ ${i.desc}`)
        .join("\n");

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`shop:buy:${message.author.id}`)
      .setPlaceholder("เลือกสินค้าที่ต้องการซื้อ...")
      .addOptions(
        Object.entries(SHOP_ITEMS).map(([key, item]) => ({
          label: `${item.name} (${item.price} G)`,
          description: item.desc.slice(0, 100),
          value: key,
        }))
      );

    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🦉 ร้านค้าตรอกไดแอกอน & ตรอกน็อกเทิร์น")
          .setDescription(
            `💰 เงินของคุณ: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 ST **${maxSt}/100**)\n` +
              `*(คำสั่งเสริม: \`!bal\`, \`!daily\`, \`!bag\`, \`!equip\`, \`!sell\`, \`!pay\`, \`!loan\`, \`!repay\`)*`
          )
          .addFields(
            { name: "🪄 ไม้กายสิทธิ์ (สวมใส่ถาวร)", value: formatGroup(wands) },
            { name: "🧪 น้ำยา (กดใช้ใน !duel ไม่เสียเทิร์น)", value: formatGroup(potions) },
            { name: "📜 ม้วนคาถาต้องห้าม (กดร่ายใน !duel ได้ทันที)", value: formatGroup(scrolls) }
          )
          .setColor(0xf1c40f),
      ],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
  }
}

async function handleShopInteraction(interaction) {
  if (!interaction.isStringSelectMenu()) return false;
  if (!interaction.customId.startsWith("shop:buy:")) return false;

  const ownerId = interaction.customId.split(":")[2];
  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "พิมพ์ `!shop` เปิดหน้าร้านของตัวเองดิ๊เพื่อน อย่าแอบกดของคนอื่น",
      flags: MessageFlags.Ephemeral,
    });
  }

  const itemKey = interaction.values[0];
  const item = SHOP_ITEMS[itemKey];
  if (!item) return false;

  const data = loadData();
  const user = getUser(data, interaction.user.id);

  // กันซื้อไม้กายสิทธิ์ซ้ำ (เพราะเป็นของถาวร)
  if (item.type === "wand" && (user.inventory[itemKey] || 0) > 0) {
    return interaction.reply({
      content: `⚠️ มี **${item.name}** อยู่แล้วเพื่อน (พิมพ์ \`!equip ${itemKey}\` เพื่อสวมใส่)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (user.galleons < item.price) {
    return interaction.reply({
      content: `❌ เงินไม่พอซื้อเพื่อน ต้องใช้ **${item.price} G** (ตอนนี้มี **${user.galleons} G** — ร้อนเงินก็ไป \`!loan\` ได้นะ)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  user.galleons -= item.price;
  user.inventory[itemKey] = (user.inventory[itemKey] || 0) + 1;

  let extraMsg = `ในกระเป๋า: **×${user.inventory[itemKey]}**`;
  if (item.type === "wand") {
    user.equippedWand = itemKey;
    extraMsg = "🪄 **สวมใส่ไม้กายสิทธิ์ให้อัตโนมัติแล้ว!**";
  }

  saveData(data);

  await interaction.reply({
    content: `✅ ซื้อ **${item.name}** สำเร็จ! (คงเหลือ **${user.galleons} G** | ${extraMsg})`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

module.exports = {
  START_GALLEONS,
  MAX_LOAN,
  SHOP_ITEMS,
  isShopCommand,
  handleShopCommand,
  handleShopInteraction,
  loadData,
  saveData,
  getUser,
  getMaxStamina,
};
