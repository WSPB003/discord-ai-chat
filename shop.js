const {
  ActionRowBuilder,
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
  START_GALLEONS,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");

const MAX_LOAN = 1000;
const DAILY_REWARD = 200;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const ADMIN_MONEY_COMMANDS = new Set([
  "!addmoney",
  "!add",
  "!removemoney",
  "!remove",
  "!setmoney",
]);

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
  ...ADMIN_MONEY_COMMANDS,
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
    name: "น้ำยาชูกำลัง",
    type: "consumable",
    price: 150,
    desc: "กดใช้ใน !duel: ฟื้นแรง +40 (ไม่เสียเทิร์น)",
  },
  episkey_kit: {
    name: "น้ำยาฟื้นฟู",
    type: "consumable",
    price: 200,
    desc: "กดใช้ใน !duel: ฟื้นเลือด +30 (ไม่เสียเทิร์น)",
  },
  felix_felicis: {
    name: "น้ำยานำโชค",
    type: "consumable",
    price: 450,
    desc: "กดใช้ใน !duel: โจมตีครั้งถัดไปคริติคอล 100%",
  },

  // ===== ม้วนคาถาต้องห้าม (type: 'scroll') =====
  sectum_scroll: {
    name: "ม้วนคาถา คมดาบโลหิต",
    type: "scroll",
    spellKey: "sectumsempra",
    price: 350,
    desc: "ร่าย คมดาบโลหิต ได้ทันทีใน !duel (ใช้ 55 แรง)",
  },
  crucio_scroll: {
    name: "ม้วนคาถา คำสาปกรีดแทง",
    type: "scroll",
    spellKey: "crucio",
    price: 500,
    desc: "ร่าย คำสาปกรีดแทง ทะลุเกราะทันทีใน !duel (ใช้ 65 แรง)",
  },
  imperio_scroll: {
    name: "ม้วนคาถา คำสาปสะกดใจ",
    type: "scroll",
    spellKey: "imperio",
    price: 500,
    desc: "ร่าย คำสาปสะกดใจ บังคับตีตัวเองทันทีใน !duel (ใช้ 60 แรง)",
  },
  avada_scroll: {
    name: "ม้วนคาถา คำสาปพิฆาต",
    type: "scroll",
    spellKey: "avada",
    price: 1000,
    desc: "ร่าย คำสาปพิฆาต ปิดฉากทันทีใน !duel (ใช้ 95 แรง)",
  },
};

function isShopCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return SHOP_COMMANDS.has(cmd);
}

function isAdminMoneyCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return ADMIN_MONEY_COMMANDS.has(cmd);
}

function isMoneyAdmin(message) {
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

function getMaxStamina(debt = 0) {
  const clampedDebt = Math.max(0, Math.min(MAX_LOAN, Number(debt) || 0));
  const penalty = (clampedDebt / MAX_LOAN) * 50; // กู้เต็ม 1,000 G -> ลด 50%
  return Math.round(100 - penalty); // ต่ำสุด 50, สูงสุด 100
}

// ===== เมนูปุ่มกดประจำห้องร้านค้า & ธนาคารกริงกอตส์ =====
function buildShopPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle("🦉 ตรอกไดแอกอน & ธนาคารกริงกอตส์")
    .setDescription(
      "กดปุ่มด้านล่างได้เลย ไม่ต้องจำคำสั่ง!\n" +
        `• ทุกคนเริ่มต้นมีเงิน **${START_GALLEONS} G** และกดรับเงินรายวันได้ **+${DAILY_REWARD} G** ทุก 24 ชม.\n` +
        "• ซื้อไม้กายสิทธิ์ (ใส่ถาวร), น้ำยา (กดใช้ฟรีในลานประลอง), และม้วนคาถาต้องห้าม\n" +
        `• ร้อนเงินกู้กริงกอตส์ได้สูงสุด **${MAX_LOAN} G** *(ยิ่งกู้เยอะ แรงเริ่มประลองยิ่งลด เต็ม 1,000 G เหลือ 50%)*\n\n` +
        "*(ถ้าเมนูเลื่อนขึ้นไปไกล พิมพ์ `!menu` เพื่อเรียกเมนูใหม่ด้านล่างได้)*"
    )
    .setColor(0xf1c40f);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("shop:menu:buy")
      .setLabel("ซื้อของ")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("shop:menu:bag")
      .setLabel("กระเป๋า / ใส่ไม้ / ขาย")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("shop:menu:daily")
      .setLabel(`รับเงินรายวัน (+${DAILY_REWARD} G)`)
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("shop:menu:bal")
      .setLabel("เช็กเงิน & หนี้")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("shop:menu:bank")
      .setLabel("ธนาคารกู้ / คืนหนี้")
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("shop:menu:pay")
      .setLabel("โอนเงินให้เพื่อน")
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

// ===== มุมมองร้านค้าส่วนตัว (Ephemeral) =====
function buildPersonalShopView(userId, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const maxSt = getMaxStamina(user.debt);
  const wands = Object.entries(SHOP_ITEMS).filter(([, i]) => i.type === "wand");
  const potions = Object.entries(SHOP_ITEMS).filter(
    ([, i]) => i.type === "consumable"
  );
  const scrolls = Object.entries(SHOP_ITEMS).filter(
    ([, i]) => i.type === "scroll"
  );

  const formatGroup = (entries) =>
    entries
      .map(([key, i]) => {
        const owned = user.inventory[key] || 0;
        const ownedTag =
          i.type === "wand"
            ? owned > 0
              ? " *(มีแล้ว)*"
              : ""
            : owned > 0
              ? ` *(มี ×${owned})*`
              : "";
        return `• **${i.name}** — \`${i.price} G\`${ownedTag}\n  ↳ ${i.desc}`;
      })
      .join("\n");

  const menu = new StringSelectMenuBuilder()
    .setCustomId("shop:panel_buy")
    .setPlaceholder("เลือกสินค้าที่ต้องการซื้อ...")
    .addOptions(
      Object.entries(SHOP_ITEMS).map(([key, item]) => ({
        label: `${item.name} (${item.price} G)`,
        description: item.desc.slice(0, 100),
        value: key,
      }))
    );

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🛒 ร้านค้าตรอกไดแอกอน & ตรอกน็อกเทิร์น")
    .setDescription(
      `${header}💰 เงินของคุณ: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 แรงเริ่มประลอง **${maxSt}/100**)`
    )
    .addFields(
      { name: "🪄 ไม้กายสิทธิ์ (สวมใส่ถาวร)", value: formatGroup(wands) },
      { name: "🧪 น้ำยา (กดใช้ในลานประลองไม่เสียเทิร์น)", value: formatGroup(potions) },
      { name: "📜 ม้วนคาถาต้องห้าม (กดร่ายในลานประลองได้ทันที)", value: formatGroup(scrolls) }
    )
    .setColor(0xf1c40f);

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

// ===== มุมมองกระเป๋า + สลับไม้ + ขายของแบบกดเลือก (Ephemeral) =====
function buildBagView(userId, displayName, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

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
          return `• **${item?.name || key}**${tag}`;
        })
        .join("\n")
    : "ยังไม่มีของในกระเป๋าเลยเพื่อน ลองไปกด **🛒 ซื้อของ** ดูสิ";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`🎒 กระเป๋าของ ${displayName}`)
    .setDescription(
      `${header}💰 เงิน: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 แรงเริ่มต้น **${maxSt}/100**)\n` +
        `🪄 ไม้ที่ถืออยู่: **${wandName}**\n\n` +
        `**รายการของในกระเป๋า:**\n${listText}`
    )
    .setColor(0x3498db);

  const components = [];

  // เมนูเลือกสวมใส่ / ถอดไม้กายสิทธิ์
  const ownedWands = entries.filter(([key]) => SHOP_ITEMS[key]?.type === "wand");
  if (ownedWands.length > 0) {
    const equipOptions = ownedWands.map(([key]) => {
      const item = SHOP_ITEMS[key];
      const equippedTag = user.equippedWand === key ? " [กำลังถือ]" : "";
      return {
        label: `${item.name}${equippedTag}`.slice(0, 100),
        description: item.desc.slice(0, 100),
        value: key,
      };
    });
    equipOptions.push({
      label: "ถอดไม้ (ใช้ไม้ฝึกหัดพื้นฐาน)",
      description: "กลับไปใช้ไม้ฝึกหัด ไม่มีโบนัส",
      value: "none",
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("shop:panel_equip")
          .setPlaceholder("🪄 เลือกไม้กายสิทธิ์ที่จะสวมใส่...")
          .addOptions(equipOptions)
      )
    );
  }

  // เมนูเลือกขายไอเทมคืนร้าน 50% (ทีละ 1 ชิ้น)
  if (entries.length > 0) {
    const sellOptions = entries.slice(0, 25).map(([key, qty]) => {
      const item = SHOP_ITEMS[key];
      const refund = item ? Math.floor(item.price * 0.5) : 0;
      return {
        label: `ขาย ${item?.name || key} (+${refund} G) [มี ${qty}]`.slice(0, 100),
        description: "ขายคืนร้าน 1 ชิ้น รับเงินคืน 50%",
        value: key,
      };
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("shop:panel_sell")
          .setPlaceholder("💸 เลือกไอเทมที่จะขายคืนร้าน (ได้คืน 50%)...")
          .addOptions(sellOptions)
      )
    );
  }

  return { embeds: [embed], components };
}

// ===== มุมมองธนาคารกริงกอตส์ กู้/คืนหนี้ แบบปุ่มกด (Ephemeral) =====
function buildBankView(userId, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const canBorrow = MAX_LOAN - user.debt;
  const maxSt = getMaxStamina(user.debt);
  const header = notice ? `${notice}\n\n` : "";

  const embed = new EmbedBuilder()
    .setTitle("🏦 ธนาคารกริงกอตส์ — กู้เงิน & ชำระหนี้")
    .setDescription(
      `${header}💰 เงินที่มีตอนนี้: **${user.galleons} G**\n` +
        `🏦 หนี้สะสม: **${user.debt}/${MAX_LOAN} G** *(กู้เพิ่มได้อีก **${canBorrow} G**)*\n` +
        `💧 เพดานแรงในลานประลอง: **${maxSt}/100**\n\n` +
        "⚠️ *ยิ่งกู้เยอะ แรงเริ่มประลองยิ่งลดลง (กู้เต็ม 1,000 G เหลือ 50/100) คืนหนี้แล้วแรงจะกลับมาเต็มทันที*"
    )
    .setColor(0xe67e22);

  const loanRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("shop:loan:200")
      .setLabel("กู้ +200 G")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow < 200),
    new ButtonBuilder()
      .setCustomId("shop:loan:500")
      .setLabel("กู้ +500 G")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow < 500),
    new ButtonBuilder()
      .setCustomId("shop:loan:max")
      .setLabel(`กู้เต็มวงเงิน (+${canBorrow} G)`)
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow <= 0),
    new ButtonBuilder()
      .setCustomId("shop:loan:modal")
      .setLabel("ระบุยอดกู้เอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(canBorrow <= 0)
  );

  const repayAllAmount = Math.min(user.debt, user.galleons);
  const repayRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("shop:repay:200")
      .setLabel("คืน 200 G")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.debt <= 0 || user.galleons < Math.min(200, user.debt)),
    new ButtonBuilder()
      .setCustomId("shop:repay:500")
      .setLabel("คืน 500 G")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.debt <= 0 || user.galleons < Math.min(500, user.debt)),
    new ButtonBuilder()
      .setCustomId("shop:repay:all")
      .setLabel(`คืนทั้งหมด (${repayAllAmount} G)`)
      .setEmoji("💎")
      .setStyle(ButtonStyle.Success)
      .setDisabled(repayAllAmount <= 0),
    new ButtonBuilder()
      .setCustomId("shop:repay:modal")
      .setLabel("ระบุยอดคืนเอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(user.debt <= 0 || user.galleons <= 0)
  );

  return { embeds: [embed], components: [loanRow, repayRow] };
}

// ===== ฟังก์ชันดำเนินการร่วม (ใช้ได้ทั้งปุ่มและคำสั่งพิมพ์) =====
function processDaily(userId) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  const diff = Date.now() - user.lastDaily;

  if (diff < DAILY_COOLDOWN_MS) {
    const remainingMs = DAILY_COOLDOWN_MS - diff;
    const hoursLeft = Math.floor(remainingMs / (60 * 60 * 1000));
    const minsLeft = Math.ceil(
      (remainingMs % (60 * 60 * 1000)) / (60 * 1000)
    );
    const timeText =
      hoursLeft > 0 ? `${hoursLeft} ชม. ${minsLeft} นาที` : `${minsLeft} นาที`;
    return {
      ok: false,
      message: `⏳ รับเงินรายวันไปแล้วเพื่อน อย่ารีบ รออีก **${timeText}**`,
    };
  }

  user.galleons += DAILY_REWARD;
  user.lastDaily = Date.now();
  saveEconomy(data);
  return {
    ok: true,
    message: `🎁 รับเงินรายวันสำเร็จ! ได้ไป **+${DAILY_REWARD} G** (ยอดรวม **${user.galleons} G**)`,
  };
}

function processPurchase(userId, itemKey) {
  const item = SHOP_ITEMS[itemKey];
  if (!item) return { ok: false, message: "❌ ไม่พบสินค้านี้" };

  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (item.type === "wand" && (user.inventory[itemKey] || 0) > 0) {
    return {
      ok: false,
      message: `⚠️ มี **${item.name}** อยู่แล้วเพื่อน (ไปกดเลือกสวมใส่ในปุ่ม **🎒 กระเป๋า** ได้เลย)`,
    };
  }

  if (user.galleons < item.price) {
    return {
      ok: false,
      message: `❌ เงินไม่พอซื้อเพื่อน ต้องใช้ **${item.price} G** (ตอนนี้มี **${user.galleons} G** — ร้อนเงินกดปุ่ม **🏦 ธนาคาร** กู้ได้นะ)`,
    };
  }

  user.galleons -= item.price;
  user.inventory[itemKey] = (user.inventory[itemKey] || 0) + 1;

  let extraMsg = `ในกระเป๋า: **×${user.inventory[itemKey]}**`;
  if (item.type === "wand") {
    user.equippedWand = itemKey;
    extraMsg = "🪄 **สวมใส่ไม้กายสิทธิ์ให้อัตโนมัติแล้ว!**";
  }

  saveEconomy(data);
  return {
    ok: true,
    message: `✅ ซื้อ **${item.name}** สำเร็จ! (คงเหลือ **${user.galleons} G** | ${extraMsg})`,
  };
}

function processLoan(userId, rawAmount) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  const canBorrow = MAX_LOAN - user.debt;

  if (canBorrow <= 0) {
    return {
      ok: false,
      message: `❌ กู้เต็มวงเงิน **${MAX_LOAN} G** แล้วเพื่อน คืนหนี้ก่อนนะ`,
    };
  }

  const amount = rawAmount === "max" ? canBorrow : parseInt(rawAmount, 10);
  if (Number.isNaN(amount) || amount <= 0) {
    return { ok: false, message: "❌ กรุณาระบุจำนวนเงินกู้ที่เป็นตัวเลขมากกว่า 0" };
  }
  if (amount > canBorrow) {
    return {
      ok: false,
      message: `❌ กู้เกินวงเงินเพื่อน ตอนนี้กู้เพิ่มได้สูงสุด **${canBorrow} G**`,
    };
  }

  user.debt += amount;
  user.galleons += amount;
  saveEconomy(data);

  const newMaxSt = getMaxStamina(user.debt);
  return {
    ok: true,
    amount,
    user,
    newMaxSt,
    message: `🏦 กู้เงิน **+${amount} G** สำเร็จ! (แรงเริ่มประลองตอนนี้เหลือ **${newMaxSt}/100**)`,
  };
}

function processRepay(userId, rawArg) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (user.debt <= 0) {
    return {
      ok: false,
      message: "✅ ไม่มีหนี้ค้างกับกริงกอตส์สักแดงเดียว แรงเต็ม **100/100**!",
    };
  }

  let amount =
    rawArg === "all"
      ? Math.min(user.debt, user.galleons)
      : parseInt(rawArg, 10);

  if (Number.isNaN(amount) || amount <= 0) {
    return { ok: false, message: "❌ กรุณาระบุจำนวนเงินคืนที่เป็นตัวเลขมากกว่า 0" };
  }
  if (amount > user.debt) amount = user.debt;
  if (user.galleons < amount) {
    return {
      ok: false,
      message: `❌ เงินไม่พอคืนหนี้เพื่อน ตอนนี้มีอยู่ **${user.galleons} G**`,
    };
  }

  user.galleons -= amount;
  user.debt -= amount;
  saveEconomy(data);

  const newMaxSt = getMaxStamina(user.debt);
  return {
    ok: true,
    amount,
    user,
    newMaxSt,
    message: `✅ ชำระหนี้ **${amount} G** เรียบร้อย! (แรงเริ่มประลองฟื้นเป็น **${newMaxSt}/100**)`,
  };
}

function processTransfer(senderId, targetId, amount) {
  if (Number.isNaN(amount) || amount <= 0) {
    return { ok: false, message: "❌ กรุณาใส่จำนวนเงินเป็นตัวเลขมากกว่า 0" };
  }
  if (senderId === targetId) {
    return { ok: false, message: "❌ โอนเงินให้ตัวเองเพื่ออะไรวะเพื่อน" };
  }

  const data = loadEconomy();
  const sender = getEconomyUser(data, senderId);
  if (sender.galleons < amount) {
    return {
      ok: false,
      message: `❌ เงินไม่พอโอนเพื่อน ตอนนี้มีอยู่ **${sender.galleons} G**`,
    };
  }

  const receiver = getEconomyUser(data, targetId);
  sender.galleons -= amount;
  receiver.galleons += amount;
  saveEconomy(data);

  return {
    ok: true,
    senderGalleons: sender.galleons,
    message: `🤝 <@${senderId}> โอน **${amount} G** ให้ <@${targetId}> เรียบร้อย!`,
  };
}

// ===== คำสั่งพิมพ์ (ยังรองรับครบเหมือนเดิม เผื่อคนถนัดพิมพ์) =====
async function handleShopCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (cmd === "!bal") {
    const data = loadEconomy();
    const target = message.mentions.users.first() || message.author;
    const targetUser = getEconomyUser(data, target.id);
    saveEconomy(data);
    const maxSt = getMaxStamina(targetUser.debt);
    return message.reply(
      `💰 <@${target.id}> มีเงิน **${targetUser.galleons} G**\n` +
        `🏦 หนี้กริงกอตส์: **${targetUser.debt}/${MAX_LOAN} G** | 💧 แรงเริ่มประลอง: **${maxSt}/100**`
    );
  }

  if (cmd === "!daily") {
    const res = processDaily(message.author.id);
    return message.reply(res.message);
  }

  if (cmd === "!bag") {
    const displayName =
      message.member?.displayName ||
      message.author.displayName ||
      message.author.username;
    const view = buildBagView(message.author.id, displayName);
    return message.reply({ embeds: view.embeds });
  }

  if (cmd === "!equip") {
    const data = loadEconomy();
    const user = getEconomyUser(data, message.author.id);
    const wandKey = args[1]?.toLowerCase();
    if (wandKey === "none" || wandKey === "off") {
      user.equippedWand = null;
      saveEconomy(data);
      return message.reply("🪄 ถอดไม้กายสิทธิ์กลับไปใช้ไม้ฝึกหัดแล้วเพื่อน");
    }
    const item = SHOP_ITEMS[wandKey];
    if (!item || item.type !== "wand") {
      return message.reply(
        "❓ กดปุ่ม **🎒 กระเป๋า / ใส่ไม้ / ขาย** ด้านบนได้เลย หรือพิมพ์ `!equip <รหัสไม้>`"
      );
    }
    if (!user.inventory[wandKey] || user.inventory[wandKey] <= 0) {
      return message.reply(
        `❌ ยังไม่มี **${item.name}** ในกระเป๋าเลยเพื่อน กด **🛒 ซื้อของ** ก่อน`
      );
    }
    user.equippedWand = wandKey;
    saveEconomy(data);
    return message.reply(`🪄 สวมใส่ **${item.name}** เรียบร้อย! (${item.desc})`);
  }

  if (cmd === "!sell") {
    const data = loadEconomy();
    const user = getEconomyUser(data, message.author.id);
    const itemKey = args[1]?.toLowerCase();
    const qty = Math.max(1, parseInt(args[2], 10) || 1);
    const item = SHOP_ITEMS[itemKey];

    if (!item) {
      return message.reply(
        "❓ กดปุ่ม **🎒 กระเป๋า / ใส่ไม้ / ขาย** ด้านบนได้เลย หรือพิมพ์ `!sell <รหัสไอเทม> [จำนวน]`"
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
    if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
    if (item.type === "wand" && user.equippedWand === itemKey) {
      user.equippedWand = null;
    }
    user.galleons += totalRefund;
    saveEconomy(data);

    return message.reply(
      `💸 ขาย **${item.name}** ×${qty} สำเร็จ! รับคืน **+${totalRefund} G** (ยอดรวม **${user.galleons} G**)`
    );
  }

  if (cmd === "!pay") {
    const target = message.mentions.users.first();
    const numericArg = content
      .replace(/<@!?\d+>/g, "")
      .trim()
      .split(/\s+/)[1];
    const amount = parseInt(numericArg, 10);

    if (!target || target.bot) {
      return message.reply(
        "❓ กดปุ่ม **🤝 โอนเงินให้เพื่อน** ด้านบนได้เลย หรือพิมพ์ `!pay @เพื่อน <จำนวนเงิน>`"
      );
    }
    const res = processTransfer(message.author.id, target.id, amount);
    if (!res.ok) return message.reply(res.message);
    return message.reply(
      `${res.message} (คงเหลือ **${res.senderGalleons} G**)`
    );
  }

  if (cmd === "!loan") {
    const res = processLoan(message.author.id, args[1]);
    if (!res.ok) return message.reply(res.message);
    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🏦 กู้เงินจากธนาคารกริงกอตส์สำเร็จ!")
          .setDescription(
            `ได้รับเงินเพิ่ม: **+${res.amount} G** (ยอดเงินรวม **${res.user.galleons} G**)\n` +
              `หนี้สะสมปัจจุบัน: **${res.user.debt}/${MAX_LOAN} G**\n` +
              `⚠️ **ผลกระทบ:** เพดานแรงใน \`!duel\` ของมึงลดเหลือ **${res.newMaxSt}/100**`
          )
          .setColor(0xe67e22),
      ],
    });
  }

  if (cmd === "!repay") {
    const res = processRepay(message.author.id, args[1]?.toLowerCase());
    if (!res.ok) return message.reply(res.message);
    return message.reply(
      `✅ ชำระหนี้ **${res.amount} G** เรียบร้อย!\n` +
        `💰 เงินคงเหลือ: **${res.user.galleons} G** | 🏦 หนี้คงเหลือ: **${res.user.debt}/${MAX_LOAN} G**\n` +
        `💧 เพดานแรงใน \`!duel\` ฟื้นกลับมาเป็น **${res.newMaxSt}/100**!`
    );
  }

  if (cmd === "!addmoney" || cmd === "!add" || cmd === "!removemoney" || cmd === "!remove" || cmd === "!setmoney") {
    if (!isMoneyAdmin(message)) {
      return message.reply(
        "❌ แอดมินเท่านั้นที่ใช้คำสั่งเสกเงินได้นะเพื่อน อย่าเนียน"
      );
    }

    const mentionedTarget = message.mentions.users.first();
    const target = mentionedTarget || message.author;
    if (target.bot) {
      return message.reply("❌ เสกเงินให้บอทไม่ได้เพื่อน");
    }

    const numericArg = content
      .replace(/<@!?\d+>/g, "")
      .trim()
      .split(/\s+/)[1];
    const amount = parseInt(numericArg, 10);

    if (cmd === "!setmoney") {
      if (Number.isNaN(amount) || amount < 0) {
        return message.reply("❓ วิธีใช้: `!setmoney [@เพื่อน] <จำนวนเงิน>` (เช่น `!setmoney @บอย 2000`)");
      }
      const data = loadEconomy();
      const targetUser = getEconomyUser(data, target.id);
      targetUser.galleons = amount;
      saveEconomy(data);
      return message.reply(
        `👑 ตั้งยอดเงินของ <@${target.id}> เป็น **${targetUser.galleons} G** เรียบร้อย!`
      );
    }

    if (Number.isNaN(amount) || amount <= 0) {
      const usage =
        cmd === "!removemoney" || cmd === "!remove"
          ? "`!removemoney [@เพื่อน] <จำนวนเงิน>` (เช่น `!removemoney @บอย 500`)"
          : "`!addmoney [@เพื่อน] <จำนวนเงิน>` หรือ `!add [@เพื่อน] <จำนวนเงิน>` (เช่น `!add @บอย 1000`)";
      return message.reply(`❓ วิธีใช้: ${usage}`);
    }

    const data = loadEconomy();
    const targetUser = getEconomyUser(data, target.id);

    if (cmd === "!removemoney" || cmd === "!remove") {
      const removed = Math.min(targetUser.galleons, amount);
      targetUser.galleons = Math.max(0, targetUser.galleons - amount);
      saveEconomy(data);
      return message.reply(
        `💸 หักเงิน <@${target.id}> ออก **-${removed} G** เรียบร้อย! (คงเหลือ **${targetUser.galleons} G**)`
      );
    }

    targetUser.galleons += amount;
    saveEconomy(data);
    return message.reply(
      `👑 เสกเงิน **+${amount} G** ให้ <@${target.id}> เรียบร้อย! (ยอดรวม **${targetUser.galleons} G**)`
    );
  }

  if (cmd === "!shop") {
    return message.reply(buildShopPanelPayload());
  }
}

// ===== จัดการปุ่มกด / เมนูเลือก / ป๊อปอัป (Modal) ทั้งหมดของร้านค้า =====
async function handleShopInteraction(interaction) {
  // 1. ปุ่มกดบน Panel และปุ่มธนาคาร
  if (interaction.isButton() && interaction.customId.startsWith("shop:")) {
    const parts = interaction.customId.split(":");
    const group = parts[1];
    const action = parts[2];

    if (group === "menu") {
      if (action === "buy") {
        await interaction.reply({
          ...buildPersonalShopView(interaction.user.id),
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (action === "bag") {
        const displayName =
          interaction.member?.displayName ||
          interaction.user.displayName ||
          interaction.user.username;
        await interaction.reply({
          ...buildBagView(interaction.user.id, displayName),
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (action === "daily") {
        const res = processDaily(interaction.user.id);
        await interaction.reply({
          content: res.message,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (action === "bal") {
        const data = loadEconomy();
        const user = getEconomyUser(data, interaction.user.id);
        saveEconomy(data);
        const maxSt = getMaxStamina(user.debt);
        await interaction.reply({
          content:
            `💰 เงินของคุณ: **${user.galleons} G**\n` +
            `🏦 หนี้กริงกอตส์: **${user.debt}/${MAX_LOAN} G** | 💧 แรงเริ่มประลอง: **${maxSt}/100**`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (action === "bank") {
        await interaction.reply({
          ...buildBankView(interaction.user.id),
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (action === "pay") {
        const row = new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder()
            .setCustomId("shop:pay_user")
            .setPlaceholder("เลือกเพื่อนที่จะโอนเงินให้...")
            .setMinValues(1)
            .setMaxValues(1)
        );
        await interaction.reply({
          content: "🤝 เลือกเพื่อนที่ต้องการโอนเงินให้จากเมนูด้านล่างเลย:",
          components: [row],
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
    }

    // ปุ่มกู้เงิน
    if (group === "loan") {
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("shop:modal:loan")
          .setTitle("กู้เงินธนาคารกริงกอตส์");
        const input = new TextInputBuilder()
          .setCustomId("amount")
          .setLabel("จำนวนเงินที่ต้องการกู้ (G)")
          .setPlaceholder("เช่น 300")
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }

      const res = processLoan(interaction.user.id, action);
      await interaction.update(buildBankView(interaction.user.id, res.message));
      return true;
    }

    // ปุ่มคืนหนี้
    if (group === "repay") {
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("shop:modal:repay")
          .setTitle("ชำระหนี้ธนาคารกริงกอตส์");
        const input = new TextInputBuilder()
          .setCustomId("amount")
          .setLabel("จำนวนเงินที่ต้องการคืน (G หรือ all)")
          .setPlaceholder("เช่น 300 หรือ all")
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }

      const res = processRepay(interaction.user.id, action);
      await interaction.update(buildBankView(interaction.user.id, res.message));
      return true;
    }
  }

  // 2. เมนูเลือกสินค้า / ใส่ไม้ / ขายของ
  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("shop:")
  ) {
    if (interaction.customId === "shop:panel_buy") {
      const itemKey = interaction.values[0];
      const res = processPurchase(interaction.user.id, itemKey);
      await interaction.update(
        buildPersonalShopView(interaction.user.id, res.message)
      );
      return true;
    }

    if (interaction.customId.startsWith("shop:buy:")) {
      const ownerId = interaction.customId.split(":")[2];
      if (interaction.user.id !== ownerId) {
        return interaction.reply({
          content: "กดปุ่ม **🛒 ซื้อของ** เพื่อเปิดหน้าร้านของตัวเองดิ๊เพื่อน",
          flags: MessageFlags.Ephemeral,
        });
      }
      const res = processPurchase(interaction.user.id, interaction.values[0]);
      await interaction.reply({
        content: res.message,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (interaction.customId === "shop:panel_equip") {
      const wandKey = interaction.values[0];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";

      if (wandKey === "none") {
        user.equippedWand = null;
        notice = "🪄 ถอดไม้กายสิทธิ์กลับไปใช้ไม้ฝึกหัดแล้ว!";
      } else {
        const item = SHOP_ITEMS[wandKey];
        if (!item || item.type !== "wand" || !(user.inventory[wandKey] > 0)) {
          notice = "❌ ไม่พบไม้กายสิทธิ์นี้ในกระเป๋า";
        } else {
          user.equippedWand = wandKey;
          notice = `🪄 สวมใส่ **${item.name}** เรียบร้อย!`;
        }
      }
      saveEconomy(data);

      const displayName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      await interaction.update(
        buildBagView(interaction.user.id, displayName, notice)
      );
      return true;
    }

    if (interaction.customId === "shop:panel_sell") {
      const itemKey = interaction.values[0];
      const item = SHOP_ITEMS[itemKey];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";

      if (!item || !(user.inventory[itemKey] > 0)) {
        notice = "❌ ไม่มีไอเทมนี้ในกระเป๋าแล้วเพื่อน";
      } else {
        const refund = Math.floor(item.price * 0.5);
        user.inventory[itemKey] -= 1;
        if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
        if (item.type === "wand" && user.equippedWand === itemKey) {
          user.equippedWand = null;
        }
        user.galleons += refund;
        saveEconomy(data);
        notice = `💸 ขาย **${item.name}** ×1 สำเร็จ! รับคืน **+${refund} G**`;
      }

      const displayName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      await interaction.update(
        buildBagView(interaction.user.id, displayName, notice)
      );
      return true;
    }
  }

  // 3. เมนูเลือกเพื่อนที่จะโอนเงิน -> เปิด Modal ใส่จำนวนเงิน
  if (
    interaction.isUserSelectMenu() &&
    interaction.customId === "shop:pay_user"
  ) {
    const target = interaction.users.first();
    if (!target || target.bot || target.id === interaction.user.id) {
      await interaction.reply({
        content: "❌ เลือกโอนให้ตัวเองหรือบอทไม่ได้นะเพื่อน เลือกคนอื่นดิ๊",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const targetName = (
      interaction.members.first()?.displayName ||
      target.displayName ||
      target.username
    ).slice(0, 22);

    const modal = new ModalBuilder()
      .setCustomId(`shop:modal:pay:${target.id}`)
      .setTitle(`โอนเงินให้ ${targetName}`);
    const input = new TextInputBuilder()
      .setCustomId("amount")
      .setLabel("จำนวนเงินที่ต้องการโอน (G)")
      .setPlaceholder("เช่น 200")
      .setStyle(TextInputStyle.Short)
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    return true;
  }

  // 4. ส่งค่าจาก Modal (กู้เงิน / คืนหนี้ / โอนเงิน)
  if (
    interaction.isModalSubmit() &&
    interaction.customId.startsWith("shop:modal:")
  ) {
    const parts = interaction.customId.split(":");
    const modalType = parts[2];
    const rawValue = interaction.fields.getTextInputValue("amount").trim();

    if (modalType === "loan") {
      const res = processLoan(interaction.user.id, rawValue);
      await interaction.reply({
        ...buildBankView(interaction.user.id, res.message),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (modalType === "repay") {
      const res = processRepay(interaction.user.id, rawValue.toLowerCase());
      await interaction.reply({
        ...buildBankView(interaction.user.id, res.message),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (modalType === "pay") {
      const targetId = parts[3];
      const amount = parseInt(rawValue, 10);
      const res = processTransfer(interaction.user.id, targetId, amount);
      if (!res.ok) {
        await interaction.reply({
          content: res.message,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // แจ้งโอนสำเร็จในห้องให้เพื่อนเห็น + แจ้งยอดคงเหลือส่วนตัว
      await interaction.channel?.send(res.message).catch(() => {});
      await interaction.reply({
        content: `✅ โอนเรียบร้อย! เงินคงเหลือของคุณ: **${res.senderGalleons} G**`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
  }

  return false;
}

module.exports = {
  START_GALLEONS,
  MAX_LOAN,
  SHOP_ITEMS,
  isShopCommand,
  isAdminMoneyCommand,
  buildShopPanelPayload,
  handleShopCommand,
  handleShopInteraction,
  getMaxStamina,
};
