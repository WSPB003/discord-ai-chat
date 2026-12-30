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
const INTEREST_RATE = 0.02; // ดอกเบี้ยเงินฝาก 2% ทุก 24 ชม.
const INTEREST_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_INTEREST_PAYOUT = 2000; // เพดานดอกเบี้ยสูงสุดต่อรอบ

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
  "!deposit",
  "!dep",
  "!ฝาก",
  "!withdraw",
  "!wd",
  "!ถอน",
  "!interest",
  "!ดอกเบี้ย",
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
    bankBalance: user.bankBalance,
    totalWealth: user.galleons + user.bankBalance,
    debt: user.debt,
    maxStamina: getMaxStamina(user.debt),
  };
}

function fmtG(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function formatCooldownText(ms) {
  const hours = Math.floor(ms / (60 * 60 * 1000));
  const mins = Math.ceil((ms % (60 * 60 * 1000)) / (60 * 1000));
  return hours > 0 ? `${hours} ชม. ${mins} นาที` : `${mins} นาที`;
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
      "จัดการเงินสด ตู้นิรภัยฝากเงิน หนี้สิน และการโอนเงินทั้งหมดผ่านปุ่มด้านล่างได้เลย!\n" +
        `• 👛 เงินเริ่มต้น **${fmtG(START_GALLEONS)} G** | 🎁 รับเงินรายวัน **+${DAILY_REWARD} G** ทุก 24 ชม.\n` +
        `• 🔐 **ตู้นิรภัยฝากเงิน:** ฝากเก็บเงินอย่างปลอดภัย — **กันโดนล้วงกระเป๋ากวาดหมดตัว & กันคำสาปหมดตัวคาสิโน 100%** + รับดอกเบี้ย **+${Math.round(INTEREST_RATE * 100)}%** ทุก 24 ชม. *(สูงสุด ${fmtG(MAX_INTEREST_PAYOUT)} G/รอบ)*\n` +
        `• 🏦 วงเงินกู้สูงสุด **${fmtG(MAX_LOAN)} G** *(ยิ่งกู้เยอะ แรงเริ่มประลองในลานประลองยิ่งลด เต็ม 1,000 G เหลือ 50%)*\n\n` +
        "💬 *คำสั่งด่วน:* `!ฝาก <จำนวน/all>` • `!ถอน <จำนวน/all>` • `!ดอกเบี้ย` • `!menu`"
    )
    .setColor(0xe67e22);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:menu:bal")
      .setLabel("เช็กเงิน & ตู้นิรภัย")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bank:menu:vault_panel")
      .setLabel("ฝาก / ถอนเงิน")
      .setEmoji("🔐")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("bank:menu:daily")
      .setLabel(`รับเงินรายวัน (+${DAILY_REWARD} G)`)
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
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

  return { embeds: [embed], components: [row1, row2] };
}

// ===== มุมมองตู้นิรภัยฝาก/ถอนเงิน & ดอกเบี้ย (Ephemeral) =====
function buildSavingsView(userId, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const now = Date.now();
  const estInterest =
    user.bankBalance > 0
      ? Math.min(
          MAX_INTEREST_PAYOUT,
          Math.max(1, Math.floor(user.bankBalance * INTEREST_RATE))
        )
      : 0;
  const elapsed = user.lastInterestAt > 0 ? now - user.lastInterestAt : 0;
  const canClaimInterest =
    user.bankBalance > 0 &&
    user.lastInterestAt > 0 &&
    elapsed >= INTEREST_COOLDOWN_MS;
  const interestStatus =
    user.bankBalance <= 0
      ? "ฝากเงินก่อนเพื่อเริ่มนับรอบดอกเบี้ย 24 ชม."
      : canClaimInterest
      ? `✅ พร้อมรับดอกเบี้ย **+${fmtG(estInterest)} G** แล้ว!`
      : `⏳ อีก **${formatCooldownText(
          Math.max(1000, INTEREST_COOLDOWN_MS - elapsed)
        )}** จะรับได้ **+${fmtG(estInterest)} G**`;

  const header = notice ? `${notice}\n\n` : "";
  const total = user.galleons + user.bankBalance;

  const embed = new EmbedBuilder()
    .setTitle("🔐 ตู้นิรภัยฝากเงินกริงกอตส์ (Gringotts Vault)")
    .setDescription(
      `${header}👛 **เงินสดในกระเป๋า:** **${fmtG(user.galleons)} G**\n` +
        `🔐 **เงินฝากในตู้นิรภัย:** **${fmtG(user.bankBalance)} G**\n` +
        `💎 **ทรัพย์สินรวมทั้งหมด:** **${fmtG(total)} G**\n\n` +
        `📈 **ดอกเบี้ยเงินฝาก (+${Math.round(INTEREST_RATE * 100)}% / 24 ชม.):** ${interestStatus}\n` +
        "🛡️ *เงินในตู้นิรภัยปลอดภัย 100% — ไม่โดนล้วงกระเป๋ากวาดหมดตัวจาก `#ปล้น` และไม่โดนคำสาปหมดตัวใน `#คาสิโน`!*"
    )
    .setColor(0x2ecc71);

  const depRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:dep:200")
      .setLabel("ฝาก 200 G")
      .setEmoji("📥")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons < 200),
    new ButtonBuilder()
      .setCustomId("bank:dep:500")
      .setLabel("ฝาก 500 G")
      .setEmoji("📥")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons < 500),
    new ButtonBuilder()
      .setCustomId("bank:dep:all")
      .setLabel(`ฝากทั้งหมด (${fmtG(user.galleons)} G)`)
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Success)
      .setDisabled(user.galleons <= 0),
    new ButtonBuilder()
      .setCustomId("bank:dep:modal")
      .setLabel("ระบุยอดฝากเอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(user.galleons <= 0)
  );

  const wdRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:wd:200")
      .setLabel("ถอน 200 G")
      .setEmoji("📤")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.bankBalance < 200),
    new ButtonBuilder()
      .setCustomId("bank:wd:500")
      .setLabel("ถอน 500 G")
      .setEmoji("📤")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.bankBalance < 500),
    new ButtonBuilder()
      .setCustomId("bank:wd:all")
      .setLabel(`ถอนทั้งหมด (${fmtG(user.bankBalance)} G)`)
      .setEmoji("💸")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.bankBalance <= 0),
    new ButtonBuilder()
      .setCustomId("bank:wd:modal")
      .setLabel("ระบุยอดถอนเอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(user.bankBalance <= 0)
  );

  const interestRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:interest:claim")
      .setLabel(
        canClaimInterest
          ? `รับดอกเบี้ยเงินฝาก (+${fmtG(estInterest)} G)`
          : "รับดอกเบี้ยเงินฝาก (ยังไม่ครบรอบ 24 ชม.)"
      )
      .setEmoji("✨")
      .setStyle(canClaimInterest ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!canClaimInterest)
  );

  return { embeds: [embed], components: [depRow, wdRow, interestRow] };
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

function processDeposit(userId, rawArg) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (user.galleons <= 0) {
    return {
      ok: false,
      message: "❌ ไม่มีเงินสดในกระเป๋าให้ฝากเลยเพื่อน!",
    };
  }

  const arg = String(rawArg || "").trim().toLowerCase();
  const amount =
    arg === "all" || arg === "ทั้งหมด" ? user.galleons : parseInt(arg, 10);

  if (Number.isNaN(amount) || amount <= 0) {
    return {
      ok: false,
      message: "❌ กรุณาระบุจำนวนเงินฝากเป็นตัวเลขมากกว่า 0 (หรือพิมพ์ `all`)",
    };
  }
  if (amount > user.galleons) {
    return {
      ok: false,
      message: `❌ เงินสดในกระเป๋าไม่พอฝากเพื่อน ตอนนี้มีเงินสด **${fmtG(user.galleons)} G**`,
    };
  }

  const wasEmpty = user.bankBalance <= 0;
  user.galleons -= amount;
  user.bankBalance += amount;
  if (wasEmpty || user.lastInterestAt <= 0) {
    user.lastInterestAt = Date.now();
  }
  saveEconomy(data);

  return {
    ok: true,
    amount,
    user,
    message: `📥 ฝากเงินเข้าตู้นิรภัย **+${fmtG(amount)} G** สำเร็จ! *(ในตู้นิรภัย: **${fmtG(user.bankBalance)} G** | เงินสด: **${fmtG(user.galleons)} G**)*`,
  };
}

function processWithdraw(userId, rawArg) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (user.bankBalance <= 0) {
    return {
      ok: false,
      message: "❌ ไม่มีเงินฝากอยู่ในตู้นิรภัยเลยเพื่อน!",
    };
  }

  const arg = String(rawArg || "").trim().toLowerCase();
  const amount =
    arg === "all" || arg === "ทั้งหมด" ? user.bankBalance : parseInt(arg, 10);

  if (Number.isNaN(amount) || amount <= 0) {
    return {
      ok: false,
      message: "❌ กรุณาระบุจำนวนเงินถอนเป็นตัวเลขมากกว่า 0 (หรือพิมพ์ `all`)",
    };
  }
  if (amount > user.bankBalance) {
    return {
      ok: false,
      message: `❌ เงินในตู้นิรภัยไม่พอถอนเพื่อน ตอนนี้มีเงินฝาก **${fmtG(user.bankBalance)} G**`,
    };
  }

  user.bankBalance -= amount;
  user.galleons += amount;
  if (user.bankBalance <= 0) {
    user.lastInterestAt = 0;
  }
  saveEconomy(data);

  return {
    ok: true,
    amount,
    user,
    message: `📤 ถอนเงินจากตู้นิรภัย **+${fmtG(amount)} G** เข้ากระเป๋าแล้ว! *(เงินสด: **${fmtG(user.galleons)} G** | ในตู้นิรภัย: **${fmtG(user.bankBalance)} G**)*`,
  };
}

function processClaimInterest(userId) {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (user.bankBalance <= 0) {
    return {
      ok: false,
      message: "❌ ยังไม่มีเงินฝากในตู้นิรภัย ฝากเงินก่อนเพื่อรับดอกเบี้ย +2% ทุก 24 ชม. นะ!",
    };
  }

  const now = Date.now();
  if (user.lastInterestAt <= 0) {
    user.lastInterestAt = now;
    saveEconomy(data);
    return {
      ok: false,
      message: "⏳ เริ่มนับรอบดอกเบี้ยแล้ว รอครบ **24 ชม.** ค่อยมากดรับนะ!",
    };
  }

  const elapsed = now - user.lastInterestAt;
  if (elapsed < INTEREST_COOLDOWN_MS) {
    return {
      ok: false,
      message: `⏳ ยังไม่ครบรอบดอกเบี้ยเพื่อน รออีก **${formatCooldownText(INTEREST_COOLDOWN_MS - elapsed)}**`,
    };
  }

  const payout = Math.min(
    MAX_INTEREST_PAYOUT,
    Math.max(1, Math.floor(user.bankBalance * INTEREST_RATE))
  );
  user.bankBalance += payout;
  user.lastInterestAt = now;
  saveEconomy(data);

  return {
    ok: true,
    payout,
    user,
    message: `✨ รับดอกเบี้ยเงินฝาก (+${Math.round(INTEREST_RATE * 100)}%) สำเร็จ! ได้รับ **+${fmtG(payout)} G** ทบเข้าตู้นิรภัย *(ยอดฝากรวม **${fmtG(user.bankBalance)} G**)*`,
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
      `👛 <@${target.id}> เงินสดในกระเป๋า: **${fmtG(bal.galleons)} G**\n` +
        `🔐 เงินฝากในตู้นิรภัย: **${fmtG(bal.bankBalance)} G** *(รวมทั้งหมด **${fmtG(bal.totalWealth)} G**)*\n` +
        `🏦 หนี้กริงกอตส์: **${fmtG(bal.debt)}/${fmtG(MAX_LOAN)} G** | 💧 แรงเริ่มประลอง: **${bal.maxStamina}/100**`
    );
  }

  if (cmd === "!deposit" || cmd === "!dep" || cmd === "!ฝาก") {
    if (!args[1]) {
      return message.reply(
        "❓ วิธีใช้: `!ฝาก <จำนวนเงิน>` หรือ `!ฝาก all` *(หรือกดปุ่ม **🔐 ฝาก / ถอนเงิน** ที่แผงธนาคารได้เลย)*"
      );
    }
    const res = processDeposit(message.author.id, args[1]);
    return message.reply(res.message);
  }

  if (cmd === "!withdraw" || cmd === "!wd" || cmd === "!ถอน") {
    if (!args[1]) {
      return message.reply(
        "❓ วิธีใช้: `!ถอน <จำนวนเงิน>` หรือ `!ถอน all` *(หรือกดปุ่ม **🔐 ฝาก / ถอนเงิน** ที่แผงธนาคารได้เลย)*"
      );
    }
    const res = processWithdraw(message.author.id, args[1]);
    return message.reply(res.message);
  }

  if (cmd === "!interest" || cmd === "!ดอกเบี้ย") {
    const res = processClaimInterest(message.author.id);
    return message.reply(res.message);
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
          `👛 เงินสดในกระเป๋า: **${fmtG(bal.galleons)} G**\n` +
          `🔐 เงินฝากในตู้นิรภัย: **${fmtG(bal.bankBalance)} G** *(ทรัพย์สินรวม **${fmtG(bal.totalWealth)} G**)*\n` +
          `🏦 หนี้กริงกอตส์: **${fmtG(bal.debt)}/${fmtG(MAX_LOAN)} G** | 💧 แรงเริ่มประลอง: **${bal.maxStamina}/100**`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === "bank:menu:vault_panel") {
      await interaction.reply({
        ...buildSavingsView(interaction.user.id),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id.startsWith("bank:dep:")) {
      const action = id.split(":")[2];
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("bank:modal:dep")
          .setTitle("ฝากเงินเข้าตู้นิรภัยกริงกอตส์");
        const input = new TextInputBuilder()
          .setCustomId("amount")
          .setLabel("จำนวนเงินที่ต้องการฝาก (G หรือ all)")
          .setPlaceholder("เช่น 500 หรือ all")
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }
      const res = processDeposit(interaction.user.id, action);
      await interaction.update(buildSavingsView(interaction.user.id, res.message));
      return true;
    }

    if (id.startsWith("bank:wd:")) {
      const action = id.split(":")[2];
      if (action === "modal") {
        const modal = new ModalBuilder()
          .setCustomId("bank:modal:wd")
          .setTitle("ถอนเงินจากตู้นิรภัยกริงกอตส์");
        const input = new TextInputBuilder()
          .setCustomId("amount")
          .setLabel("จำนวนเงินที่ต้องการถอน (G หรือ all)")
          .setPlaceholder("เช่น 500 หรือ all")
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }
      const res = processWithdraw(interaction.user.id, action);
      await interaction.update(buildSavingsView(interaction.user.id, res.message));
      return true;
    }

    if (id === "bank:interest:claim") {
      const res = processClaimInterest(interaction.user.id);
      await interaction.update(buildSavingsView(interaction.user.id, res.message));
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

    if (modalType === "dep") {
      const res = processDeposit(interaction.user.id, rawValue);
      await interaction.reply({
        ...buildSavingsView(interaction.user.id, res.message),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (modalType === "wd") {
      const res = processWithdraw(interaction.user.id, rawValue);
      await interaction.reply({
        ...buildSavingsView(interaction.user.id, res.message),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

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
  INTEREST_RATE,
  MAX_INTEREST_PAYOUT,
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
  processDeposit,
  processWithdraw,
  processClaimInterest,
  buildBankPanelPayload,
  buildBankView,
  buildSavingsView,
  handleBankCommand,
  handleBankInteraction,
};
