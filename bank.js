const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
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

const BANK_COMMANDS = new Set([
  "!bank",
  "!bal",
  "!daily",
  "!pay",
  "!loan",
  "!repay",
  ...ADMIN_MONEY_COMMANDS,
]);

function isBankCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return BANK_COMMANDS.has(cmd);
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

// ===== คำนวณเพดานแรง (Stamina) ตามหนี้ธนาคาร =====
function getMaxStamina(debt = 0) {
  const clampedDebt = Math.max(0, Math.min(MAX_LOAN, Number(debt) || 0));
  const penalty = (clampedDebt / MAX_LOAN) * 50; // กู้เต็ม 1,000 G -> ลด 50%
  return Math.round(100 - penalty); // ต่ำสุด 50, สูงสุด 100
}

// ===== Core Banking API (ให้โมดูลอื่นเช่น pvp.js / shop.js / ระบบธนาคารในอนาคตเรียกใช้ร่วมกัน) =====
function getBalance(userId) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);
  return {
    galleons: user.galleons,
    debt: user.debt,
    maxStamina: getMaxStamina(user.debt),
  };
}

function addMoney(userId, amount) {
  const value = Math.floor(Number(amount));
  if (Number.isNaN(value) || value <= 0) return null;
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  user.galleons += value;
  saveEconomy(data);
  return user.galleons;
}

function removeMoney(userId, amount) {
  const value = Math.floor(Number(amount));
  if (Number.isNaN(value) || value <= 0) return null;
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  const removed = Math.min(user.galleons, value);
  user.galleons = Math.max(0, user.galleons - value);
  saveEconomy(data);
  return { removed, galleons: user.galleons };
}

function setMoney(userId, amount) {
  const value = Math.floor(Number(amount));
  if (Number.isNaN(value) || value < 0) return null;
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  user.galleons = value;
  saveEconomy(data);
  return user.galleons;
}

// ===== เมนูปุ่มกดสำหรับห้องธนาคารแยกในอนาคต (BANK_CHANNEL_ID) =====
function buildBankPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle("🏦 ธนาคารพ่อมดกริงกอตส์")
    .setDescription(
      "จัดการเงิน หนี้สิน และการโอนเงินทั้งหมดผ่านปุ่มด้านล่างได้เลย!\n" +
        `• เงินเริ่มต้น **${START_GALLEONS} G** | รับเงินรายวัน **+${DAILY_REWARD} G** ทุก 24 ชม.\n` +
        `• วงเงินกู้สูงสุด **${MAX_LOAN} G** *(ยิ่งกู้เยอะ แรงเริ่มประลองในลานประลองยิ่งลด เต็ม 1,000 G เหลือ 50%)*\n\n` +
        "*(ถ้าเมนูเลื่อนขึ้นไปไกล พิมพ์ `!menu` เพื่อเรียกแผงใหม่ด้านล่างได้)*"
    )
    .setColor(0xe67e22);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:menu:bal")
      .setLabel("เช็กเงิน & หนี้")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bank:menu:daily")
      .setLabel(`รับเงินรายวัน (+${DAILY_REWARD} G)`)
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("bank:menu:loan_panel")
      .setLabel("กู้เงิน / คืนหนี้")
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("bank:menu:pay")
      .setLabel("โอนเงินให้เพื่อน")
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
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
      .setCustomId("bank:loan:200")
      .setLabel("กู้ +200 G")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow < 200),
    new ButtonBuilder()
      .setCustomId("bank:loan:500")
      .setLabel("กู้ +500 G")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow < 500),
    new ButtonBuilder()
      .setCustomId("bank:loan:max")
      .setLabel(`กู้เต็มวงเงิน (+${canBorrow} G)`)
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(canBorrow <= 0),
    new ButtonBuilder()
      .setCustomId("bank:loan:modal")
      .setLabel("ระบุยอดกู้เอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(canBorrow <= 0)
  );

  const repayAllAmount = Math.min(user.debt, user.galleons);
  const repayRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:repay:200")
      .setLabel("คืน 200 G")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.debt <= 0 || user.galleons < Math.min(200, user.debt)),
    new ButtonBuilder()
      .setCustomId("bank:repay:500")
      .setLabel("คืน 500 G")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.debt <= 0 || user.galleons < Math.min(500, user.debt)),
    new ButtonBuilder()
      .setCustomId("bank:repay:all")
      .setLabel(`คืนทั้งหมด (${repayAllAmount} G)`)
      .setEmoji("💎")
      .setStyle(ButtonStyle.Success)
      .setDisabled(repayAllAmount <= 0),
    new ButtonBuilder()
      .setCustomId("bank:repay:modal")
      .setLabel("ระบุยอดคืนเอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(user.debt <= 0 || user.galleons <= 0)
  );

  return { embeds: [embed], components: [loanRow, repayRow] };
}

// ===== ฟังก์ชันดำเนินการหลัก =====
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
    return {
      ok: false,
      message: "❌ กรุณาระบุจำนวนเงินกู้ที่เป็นตัวเลขมากกว่า 0",
    };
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
    return {
      ok: false,
      message: "❌ กรุณาระบุจำนวนเงินคืนที่เป็นตัวเลขมากกว่า 0",
    };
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

// ===== คำสั่งพิมพ์ด้านการเงิน & ธนาคาร =====
async function handleBankCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (cmd === "!bank") {
    return message.reply(buildBankPanelPayload());
  }

  if (cmd === "!bal") {
    const target = message.mentions.users.first() || message.author;
    const bal = getBalance(target.id);
    return message.reply(
      `💰 <@${target.id}> มีเงิน **${bal.galleons} G**\n` +
        `🏦 หนี้กริงกอตส์: **${bal.debt}/${MAX_LOAN} G** | 💧 แรงเริ่มประลอง: **${bal.maxStamina}/100**`
    );
  }

  if (cmd === "!daily") {
    const res = processDaily(message.author.id);
    return message.reply(res.message);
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
        "❓ กดปุ่ม **🤝 โอนเงินให้เพื่อน** ได้เลย หรือพิมพ์ `!pay @เพื่อน <จำนวนเงิน>`"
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

  // ===== คำสั่งแอดมินจัดการเงิน (!addmoney / !add / !removemoney / !remove / !setmoney) =====
  if (ADMIN_MONEY_COMMANDS.has(cmd)) {
    if (!isMoneyAdmin(message)) {
      return message.reply(
        "❌ แอดมินเท่านั้นที่ใช้คำสั่งเสกเงินได้นะเพื่อน อย่าเนียน"
      );
    }

    const target = message.mentions.users.first() || message.author;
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
        return message.reply(
          "❓ วิธีใช้: `!setmoney [@เพื่อน] <จำนวนเงิน>` (เช่น `!setmoney @บอย 2000`)"
        );
      }
      const balance = setMoney(target.id, amount);
      return message.reply(
        `👑 ตั้งยอดเงินของ <@${target.id}> เป็น **${balance} G** เรียบร้อย!`
      );
    }

    if (Number.isNaN(amount) || amount <= 0) {
      const usage =
        cmd === "!removemoney" || cmd === "!remove"
          ? "`!removemoney [@เพื่อน] <จำนวนเงิน>` (เช่น `!removemoney @บอย 500`)"
          : "`!addmoney [@เพื่อน] <จำนวนเงิน>` หรือ `!add [@เพื่อน] <จำนวนเงิน>` (เช่น `!add @บอย 1000`)";
      return message.reply(`❓ วิธีใช้: ${usage}`);
    }

    if (cmd === "!removemoney" || cmd === "!remove") {
      const res = removeMoney(target.id, amount);
      return message.reply(
        `💸 หักเงิน <@${target.id}> ออก **-${res.removed} G** เรียบร้อย! (คงเหลือ **${res.galleons} G**)`
      );
    }

    const newBalance = addMoney(target.id, amount);
    return message.reply(
      `👑 เสกเงิน **+${amount} G** ให้ <@${target.id}> เรียบร้อย! (ยอดรวม **${newBalance} G**)`
    );
  }
}

// ===== จัดการปุ่มกด / เมนูเลือก / ป๊อปอัป (Modal) ของธนาคารทั้งหมด =====
async function handleBankInteraction(interaction) {
  // 1. ปุ่มกด (รองรับทั้ง prefix ใหม่ bank:* และปุ่มเก่าบน shop panel shop:menu:* / shop:loan:* / shop:repay:*)
  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id === "bank:menu:daily" || id === "shop:menu:daily") {
      const res = processDaily(interaction.user.id);
      await interaction.reply({
        content: res.message,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === "bank:menu:bal" || id === "shop:menu:bal") {
      const bal = getBalance(interaction.user.id);
      await interaction.reply({
        content:
          `💰 เงินของคุณ: **${bal.galleons} G**\n` +
          `🏦 หนี้กริงกอตส์: **${bal.debt}/${MAX_LOAN} G** | 💧 แรงเริ่มประลอง: **${bal.maxStamina}/100**`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === "bank:menu:loan_panel" || id === "shop:menu:bank") {
      await interaction.reply({
        ...buildBankView(interaction.user.id),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === "bank:menu:pay" || id === "shop:menu:pay") {
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId("bank:pay_user")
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

    if (id.startsWith("bank:loan:") || id.startsWith("shop:loan:")) {
      const action = id.split(":")[2];
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("bank:modal:loan")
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

    if (id.startsWith("bank:repay:") || id.startsWith("shop:repay:")) {
      const action = id.split(":")[2];
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("bank:modal:repay")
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

  // 2. เมนูเลือกเพื่อนที่จะโอนเงิน -> เปิด Modal กรอกจำนวนเงิน
  if (
    interaction.isUserSelectMenu() &&
    (interaction.customId === "bank:pay_user" ||
      interaction.customId === "shop:pay_user")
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
      .setCustomId(`bank:modal:pay:${target.id}`)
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

  // 3. ส่งค่าจาก Modal (กู้เงิน / คืนหนี้ / โอนเงิน)
  if (
    interaction.isModalSubmit() &&
    (interaction.customId.startsWith("bank:modal:") ||
      interaction.customId.startsWith("shop:modal:"))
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
  DAILY_REWARD,
  isBankCommand,
  isAdminMoneyCommand,
  getMaxStamina,
  getBalance,
  addMoney,
  removeMoney,
  setMoney,
  processDaily,
  processLoan,
  processRepay,
  processTransfer,
  buildBankPanelPayload,
  buildBankView,
  handleBankCommand,
  handleBankInteraction,
};
