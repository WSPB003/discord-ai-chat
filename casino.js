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
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadCasinoStats,
  saveCasinoStats,
  getCasinoUser,
} = require("./storage");
const { getBalance, addMoney } = require("./bank");

const MIN_BET = 20;
const MAX_BET = 5000;
const QUICK_BETS = [50, 100, 300, 500, 1000];
const BANKRUPT_CURSE_CHANCE = 0.05; // โอกาส 5% เมื่อเล่นแพ้แล้วโดนคำสาปคาสิโนดูดเงินหมดตัวเหลือ 0 G
const SPIN_COOLDOWN_MS = 2500;
const BLACKJACK_TTL_MS = 5 * 60 * 1000;
const COINFLIP_TTL_MS = 2 * 60 * 1000;
const BJ_LOBBY_MAX_PLAYERS = 5;
const BJ_LOBBY_TTL_MS = 2 * 60 * 1000;
const BJ_TURN_TIMEOUT_MS = 15 * 1000;

const ASSETS_DIR = path.join(__dirname, "assets");
const CASINO_BANNER_FILE = path.join(ASSETS_DIR, "casino-banner.png");
const CASINO_BANNER_NAME = "casino-banner.png";

const activeBlackjack = new Map(); // userId -> session
const bjTables = new Map(); // tableId -> lobby/game table
const pendingCoinflips = new Map(); // flipId -> { id, creatorId, creatorName, bet, creatorSide, channelId, message, timeout }
const actionCooldowns = new Map(); // userId -> timestampMs
let flipSeq = 1;
let tableSeq = 1;
let onCasinoPublicEvent = null;

function setOnCasinoPublicEvent(cb) {
  onCasinoPublicEvent = typeof cb === "function" ? cb : null;
}

function hasActiveCasinoTableInChannel(channelId) {
  if (!channelId) return false;
  for (const t of bjTables.values()) {
    if (t.channelId === channelId) return true;
  }
  return false;
}

const DOOBBY_WIN_QUOTES = [
  "เออ วันนี้ดวงดีว่ะเพื่อน อย่าเพิ่งเหลิงล่ะ",
  "โห มือขึ้นเฉย ขอแบ่งสักร้อยดิ๊",
  "เจ้ามือแอบเหงื่อตกแล้วนะเพื่อน กดอีกตามั้ยล่ะ",
  "ดวงพ่อมดระดับตำนาน เดี๋ยวรอบหน้ากูเอาคืน",
];

const DOOBBY_LOSE_QUOTES = [
  "เรียบร้อย เหรียญเข้ากระเป๋ากูสบายใจเฉิบ 555",
  "ไม่เป็นไรเพื่อน ไปถอนแมนเดรกหาทุนใหม่นะ",
  "ทรงนี้ต้องกู้กริงกอตส์แล้วมั้งเพื่อน",
  "ใจเย็นนะเพื่อน แพ้แค่ตาเดียว (หรือหลายตาแล้ววะ)",
];

const DOOBBY_JACKPOT_QUOTES = [
  "เห้ย!! แตกยับเลยว่ะ เจ้ามือจะเจ๊งแล้วโว้ย!!",
  "โอ้โห น้ำยาโชคดีหมดขวดแน่ๆ รอบนี้!!",
];

function pickQuote(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function buildBannerAttachment() {
  if (!fs.existsSync(CASINO_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(CASINO_BANNER_FILE, {
      name: CASINO_BANNER_NAME,
    }),
    url: `attachment://${CASINO_BANNER_NAME}`,
  };
}

function isCasinoCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd === "!casino" || cmd === "!คาสิโน" || cmd === "!gamble";
}

function checkShortCooldown(userId) {
  const now = Date.now();
  const prev = actionCooldowns.get(userId) || 0;
  if (now - prev < SPIN_COOLDOWN_MS) {
    return Math.ceil((SPIN_COOLDOWN_MS - (now - prev)) / 1000);
  }
  actionCooldowns.set(userId, now);
  return 0;
}

function validateBet(raw, { allowAllIn = false } = {}) {
  const bet = Math.floor(Number(raw));
  if (Number.isNaN(bet) || bet < MIN_BET) {
    return { ok: false, error: `❌ เดิมพันขั้นต่ำ **${fmt(MIN_BET)} G** นะเพื่อน` };
  }
  if (!allowAllIn && bet > MAX_BET) {
    return {
      ok: false,
      error: `❌ เพดานเดิมพันสูงสุดรอบละ **${fmt(MAX_BET)} G** *(หรือกดปุ่ม **🔥 เทหมดหน้าตัก (All-in)** เพื่อทุ่มหมดตัวได้เลย!)*`,
    };
  }
  return { ok: true, bet };
}

// คำสาปคาสิโน: เวลาแพ้มีโอกาส 5% โดนดูดเงินที่เหลือทั้งหมดจนหมดตัวเหลือ 0 G!
function maybeTriggerBankruptCurse(userId) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  if (user.galleons <= 0) return { triggered: false, wiped: 0, balance: 0 };
  if (Math.random() >= BANKRUPT_CURSE_CHANCE) {
    return { triggered: false, wiped: 0, balance: user.galleons };
  }
  if (user.buffs?.casinoFate) {
    delete user.buffs.casinoFate;
    saveEconomy(eco);
    return { triggered: false, savedByFateCoin: true, wiped: 0, balance: user.galleons };
  }
  const wiped = user.galleons;
  user.galleons = 0;
  saveEconomy(eco);

  const stats = loadCasinoStats();
  const cUser = getCasinoUser(stats, userId);
  cUser.netProfit -= wiped;
  saveCasinoStats(stats);

  return { triggered: true, wiped, balance: 0 };
}

// หักเงินเดิมพันแบบ Atomic (เช็กยอดและหักในรอบเดียว)
function tryDebitBet(userId, bet) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  if (user.galleons < bet) {
    return { ok: false, galleons: user.galleons };
  }
  user.galleons -= bet;
  saveEconomy(eco);
  return { ok: true, galleons: user.galleons };
}

function recordCasinoResult(userId, wagered, payout, { isJackpot = false } = {}) {
  const stats = loadCasinoStats();
  const u = getCasinoUser(stats, userId);
  const net = payout - wagered;
  u.games += 1;
  u.wagered += wagered;
  u.netProfit += net;
  if (net > 0) {
    u.wins += 1;
    if (net > u.biggestWin) u.biggestWin = net;
  } else if (net < 0) {
    u.losses += 1;
  }
  if (isJackpot) u.jackpots += 1;
  saveCasinoStats(stats);
}

// ===== แผงหลักคาสิโน (Sticky Panel ใน #คาสิโน) =====
function buildCasinoPanelPayload() {
  const banner = buildBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🎰 คาสิโนพ่อมดฮอกวอตส์ | Wizarding Casino")
    .setDescription(
      "ยินดีต้อนรับสู่บ่อนลับหลังโรงเรียน! ใช้เหรียญ **Galleons** จากธนาคารกริงกอตส์วัดดวงได้เลย\n\n" +
        "• 🃏 **แบล็กแจ็ก 21 (เดี่ยว / โต๊ะเพื่อน 2–5 คน)** — รวมแต้มไพ่ให้ใกล้ **21** สู้เจ้ามือ `doobby` *(ห้ามเกิน 21 • ชนะ `×2` • ป๊อก 21 `×2.5`)*\n" +
        "• 🎰 **สล็อตเวทมนตร์** — หมุนลุ้น 3 สัญลักษณ์ *(แจ็กพอตสูงสุด `×25`!)*\n" +
        "• 🎲 **ไฮโลพ่อมด** — แทง `ต่ำ/สูง (×2)` • `11 ไฮโล (×7)` • `ตอง (×25)`\n" +
        "• 🪙 **โยนเหรียญท้าเพื่อน** — วางเดิมพันดวล 1v1 แย่งเงินกันสดๆ ในห้อง!\n\n" +
        `💵 *เดิมพันปกติ \`${fmt(MIN_BET)}–${fmt(MAX_BET)} G\` หรือกด **🔥 เทหมดหน้าตัก (All-in)**!*\n` +
        `💀 *คำเตือน: ทุกครั้งที่เล่นแพ้มีโอกาส **${Math.round(BANKRUPT_CURSE_CHANCE * 100)}%** โดนคำสาปคาสิโนยึดเงินหมดตัวเหลือ **0 G** ทันที!*`
    )
    .setColor(0xd4af37);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("casino:menu:bj")
      .setLabel("แบล็กแจ็ก (เดี่ยว)")
      .setEmoji("🃏")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("casino:menu:bj_lobby")
      .setLabel("โต๊ะแบล็กแจ็ก (เพื่อน)")
      .setEmoji("👥")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("casino:menu:slots")
      .setLabel("สล็อตเวทมนตร์")
      .setEmoji("🎰")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("casino:menu:hilo")
      .setLabel("ไฮโลพ่อมด")
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("casino:menu:cf")
      .setLabel("โยนเหรียญท้าเพื่อน")
      .setEmoji("🪙")
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("casino:stats")
      .setLabel("สถิติคาสิโน")
      .setEmoji("📊")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("casino:leaderboard")
      .setLabel("อันดับสายปั่น")
      .setEmoji("🏆")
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

// ===== หน้าต่างเลือกยอดเดิมพัน (ใช้ร่วมกันทั้ง Blackjack / Slots / Hi-Lo) =====
function buildBetPickerPayload(gameKey, userId) {
  const bal = getBalance(userId);
  const meta = {
    bj: {
      title: "🃏 แบล็กแจ็ก 21 — กติกา & เลือกยอดเดิมพัน",
      desc:
        "🎯 **เป้าหมาย:** รวมแต้มไพ่ให้ใกล้ **21** มากที่สุดและมากกว่าเจ้ามือ `doobby` *(ถ้าเกิน 21 แพ้ทันที!)*\n" +
        "🃏 **วิธีนับแต้ม:** `2–10` นับตามเลข • `J / Q / K` = **10** • `A` = **1 หรือ 11** *(ระบบปรับให้ดีที่สุดอัตโนมัติ)*\n" +
        "🎮 **วิธีเล่น:** กด **จั่วเพิ่ม (Hit)** ขอไพ่เพิ่ม • กด **อยู่ (Stand)** พอใจแต้มแล้วให้เจ้ามือเปิดไพ่ *(เจ้ามือต้องจั่วจนแต้ม ≥ 17)* • กด **เบิ้ล ×2** เพิ่มเดิมพัน 2 เท่าแล้วจั่วอีก 1 ใบจบ\n" +
        "💰 **อัตราจ่าย:** ชนะรับ **`×2`** • ป๊อก 21 ตั้งแต่ 2 ใบแรก (Blackjack) รับ **`×2.5`** • แต้มเท่ากัน **เสมอคืนทุน**",
      color: 0x3498db,
    },
    slots: {
      title: "🎰 สล็อตเวทมนตร์ — เลือกยอดเดิมพัน",
      desc:
        "👑👑👑 `×25` | 💎💎💎 `×15` | ⚡⚡⚡ `×10` | 🧪🧪🧪 `×6` | 🦉🦉🦉 `×4` | 🧹🧹🧹 `×3`\n" +
        "ออกคู่พรีเมียม (`⚡/💎/👑`) `×2` | ออกคู่ทั่วไป (`🧹/🦉/🧪`) `×1.4`",
      color: 0x2ecc71,
    },
    hilo: {
      title: "🎲 ไฮโลพ่อมด — เลือกยอดเดิมพัน",
      desc: "ทอยเต๋า 3 ลูก: `ต่ำ (4–10) ×2` | `สูง (11–17) ×2` | `11 ไฮโล ×7` | `ตอง ×25` *(ออกตอง ต่ำ/สูงแพ้)*",
      color: 0xe74c3c,
    },
  }[gameKey];

  const embed = new EmbedBuilder()
    .setTitle(meta.title)
    .setDescription(
      `${meta.desc}\n\n` +
        `💰 เงินในกระเป๋าตอนนี้: **${fmt(bal.galleons)} G**\n` +
        `เลือกชิปเดิมพันด้านล่าง หรือกด **✏️ กรอกยอดเอง** (\`${fmt(MIN_BET)}–${fmt(MAX_BET)} G\`)`
    )
    .setColor(meta.color);

  const chipRow = new ActionRowBuilder().addComponents(
    ...QUICK_BETS.map((amt) =>
      new ButtonBuilder()
        .setCustomId(`casino:bet:${gameKey}:${amt}`)
        .setLabel(`${fmt(amt)} G`)
        .setStyle(ButtonStyle.Primary)
        .setDisabled(bal.galleons < amt)
    )
  );

  const customRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:betmodal:${gameKey}`)
      .setLabel("กรอกยอดเอง...")
      .setEmoji("✏️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(bal.galleons < MIN_BET),
    new ButtonBuilder()
      .setCustomId(`casino:allin:${gameKey}`)
      .setLabel(`เทหมดหน้าตัก (${fmt(bal.galleons)} G)`)
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(bal.galleons < MIN_BET),
    ...(gameKey === "bj"
      ? [
          new ButtonBuilder()
            .setCustomId("casino:menu:bj_lobby")
            .setLabel("โต๊ะเพื่อน (2–5 คน)")
            .setEmoji("👥")
            .setStyle(ButtonStyle.Primary),
        ]
      : []),
    new ButtonBuilder()
      .setCustomId("casino:exit")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [chipRow, customRow] };
}

function buildCustomBetModal(gameKey) {
  const titles = {
    bj: "🃏 กรอกยอดเดิมพัน แบล็กแจ็ก 21",
    bj_lobby: "👥 เปิดโต๊ะแบล็กแจ็ก (ชวนเพื่อน)",
    slots: "🎰 กรอกยอดเดิมพัน สล็อตเวทมนตร์",
    hilo: "🎲 กรอกยอดเดิมพัน ไฮโลพ่อมด",
    cf_heads: "🪙 โยนเหรียญท้าเพื่อน (เลือกฝั่ง หัว 🐉)",
    cf_tails: "🪙 โยนเหรียญท้าเพื่อน (เลือกฝั่ง ก้อย 🏰)",
  };

  const modal = new ModalBuilder()
    .setCustomId(`casino:modal:${gameKey}`)
    .setTitle(titles[gameKey] || "กรอกยอดเดิมพัน");

  const input = new TextInputBuilder()
    .setCustomId("bet_amount")
    .setLabel(`จำนวนเงินเดิมพัน (${MIN_BET} - ${MAX_BET} G)`)
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("เช่น 250")
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

// =========================================================
// 1. เกมสล็อตเวทมนตร์ (Magic Slots)
// =========================================================
const SLOT_SYMBOLS = [
  { emoji: "🧹", name: "ไม้กวาด", weight: 30, tripleMult: 3, premium: false },
  { emoji: "🦉", name: "นกฮูก", weight: 24, tripleMult: 4, premium: false },
  { emoji: "🧪", name: "น้ำยา", weight: 18, tripleMult: 6, premium: false },
  { emoji: "⚡", name: "สายฟ้า", weight: 13, tripleMult: 10, premium: true },
  { emoji: "💎", name: "ศิลาอาถรรพ์", weight: 9, tripleMult: 15, premium: true },
  { emoji: "👑", name: "มงกุฎเรเวนคลอ", weight: 6, tripleMult: 25, premium: true },
];

function spinOneReel() {
  const total = SLOT_SYMBOLS.reduce((s, sym) => s + sym.weight, 0);
  let r = Math.random() * total;
  for (const sym of SLOT_SYMBOLS) {
    r -= sym.weight;
    if (r <= 0) return sym;
  }
  return SLOT_SYMBOLS[0];
}

function evaluateSlots(reels, bet) {
  const [a, b, c] = reels;
  if (a.emoji === b.emoji && b.emoji === c.emoji) {
    const payout = Math.floor(bet * a.tripleMult);
    const isJackpot = a.tripleMult >= 15;
    return {
      payout,
      mult: a.tripleMult,
      isJackpot,
      label: isJackpot
        ? `🌟 แจ็กพอตแตก!! ตอง ${a.name} (×${a.tripleMult})`
        : `🎉 เรียง 3 ช่อง! ตอง ${a.name} (×${a.tripleMult})`,
    };
  }

  let pairSym = null;
  if (a.emoji === b.emoji || a.emoji === c.emoji) pairSym = a;
  else if (b.emoji === c.emoji) pairSym = b;

  if (pairSym) {
    const mult = pairSym.premium ? 2 : 1.4;
    const payout = Math.floor(bet * mult);
    return {
      payout,
      mult,
      isJackpot: false,
      label: `✨ ออกคู่ ${pairSym.name} (×${mult})`,
    };
  }

  return {
    payout: 0,
    mult: 0,
    isJackpot: false,
    label: "💨 เกลือสนิท! ไม่ตรงกันเลย",
  };
}

async function runSlotsRound(
  interaction,
  bet,
  { isUpdate = false, isAllIn = false } = {}
) {
  const userId = interaction.user.id;
  const cd = checkShortCooldown(userId);
  if (cd > 0) {
    const msg = `⏳ ใจเย็นเพื่อน หมุนไวเกิ๊น รออีก **${cd} วิ**`;
    return interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
  }

  const debit = tryDebitBet(userId, bet);
  if (!debit.ok) {
    const msg = `❌ เงินไม่พอหมุนเพื่อน! ต้องการ **${fmt(bet)} G** (ตอนนี้มี **${fmt(debit.galleons)} G**)`;
    return interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
  }

  const reels = [spinOneReel(), spinOneReel(), spinOneReel()];
  const res = evaluateSlots(reels, bet);
  let newBalance = debit.galleons;
  if (res.payout > 0) {
    newBalance = addMoney(userId, res.payout);
  }
  const net = res.payout - bet;
  recordCasinoResult(userId, bet, res.payout, { isJackpot: res.isJackpot });

  // ถ้าแพ้มีโอกาส 5% โดนคำสาปคาสิโนดูดเงินหมดตัวเหลือ 0 G!
  let curse = { triggered: false, wiped: 0, balance: newBalance };
  if (res.payout === 0 && newBalance > 0) {
    curse = maybeTriggerBankruptCurse(userId);
    newBalance = curse.balance;
  }

  const reelDisplay = `╔═══╦═══╦═══╗\n║ ${reels[0].emoji} ║ ${reels[1].emoji} ║ ${reels[2].emoji} ║\n╚═══╩═══╩═══╝`;
  const quote = res.isJackpot
    ? pickQuote(DOOBBY_JACKPOT_QUOTES)
    : net > 0
      ? pickQuote(DOOBBY_WIN_QUOTES)
      : pickQuote(DOOBBY_LOSE_QUOTES);

  const moneyLine =
    res.payout > 0
      ? `💰 รับรางวัล: **+${fmt(res.payout)} G** *(กำไรสุทธิ **+${fmt(net)} G**)*`
      : curse.triggered
        ? `💀 **คำสาปคาสิโนทำงาน!!** เสียเดิมพัน **-${fmt(bet)} G** แถมโดนดูดเงินที่เหลืออีก **-${fmt(curse.wiped)} G** หมดตัวเหลือ **0 G**!!`
        : isAllIn && newBalance === 0
          ? `💀 **ALL-IN แตกยับ!!** เสียหมดหน้าตัก **-${fmt(bet)} G** หมดตัวเหลือ **0 G**!!`
          : `💸 เสียเดิมพัน: **-${fmt(bet)} G**`;

  const embed = new EmbedBuilder()
    .setTitle(
      isAllIn
        ? "🔥 สล็อตเวทมนตร์ (ALL-IN เทหมดหน้าตัก!)"
        : "🎰 สล็อตเวทมนตร์ | Magic Slots"
    )
    .setDescription(
      `\`\`\`\n${reelDisplay}\n\`\`\`\n` +
        `**${res.label}**\n` +
        `${moneyLine}\n` +
        `🏦 ยอดเงินคงเหลือ: **${fmt(newBalance)} G**\n\n` +
        `💬 *doobby: "${quote}"*`
    )
    .setColor(res.isJackpot ? 0xf1c40f : res.payout > 0 ? 0x2ecc71 : 0xe74c3c);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(isAllIn ? "casino:allin:slots" : `casino:bet:slots:${bet}`)
      .setLabel(isAllIn ? `All-in อีก (${fmt(newBalance)} G)` : `หมุนอีก (${fmt(bet)} G)`)
      .setEmoji(isAllIn ? "🔥" : "🎰")
      .setStyle(ButtonStyle.Success)
      .setDisabled(isAllIn ? newBalance < MIN_BET : newBalance < bet),
    new ButtonBuilder()
      .setCustomId("casino:menu:slots_switch")
      .setLabel("เปลี่ยนเดิมพัน")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("casino:exit")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger)
  );

  const payload = { content: "", embeds: [embed], components: [row] };
  if (isUpdate) {
    await interaction.update(payload);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }

  // ประกาศในห้องถ้าแตกแจ็กพอตใหญ่ หรือหมดตัว (All-in แพ้ / คำสาปคาสิโน)
  if (res.isJackpot) {
    await interaction.channel
      ?.send(
        `🎰🌟 **JACKPOT แตก!!** <@${userId}> ปั่นสล็อตออก **${reels[0].emoji}${reels[1].emoji}${reels[2].emoji}** (×${res.mult}) กวาดรางวัลไป **+${fmt(res.payout)} G**!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  } else if (curse.triggered) {
    await interaction.channel
      ?.send(
        `💀🔥 **คำสาปคาสิโนทำงาน!!** <@${userId}> ปั่นสล็อตแพ้แล้วซวยซ้ำซ้อน โดนดูดเงินหมดกระเป๋า **-${fmt(bet + curse.wiped)} G** เหลือ **0 G**!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  } else if (isAllIn && newBalance === 0) {
    await interaction.channel
      ?.send(
        `💀💸 **ALL-IN แตกยับ!!** <@${userId}> เทหมดหน้าตักสล็อต **-${fmt(bet)} G** หมดตัวเหลือ **0 G** แล้วเพื่อน!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  }
}

// =========================================================
// 2. เกมไฮโลพ่อมด (Wizarding Hi-Lo / 3 เต๋า)
// =========================================================
const DICE_FACES = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];

function buildHiLoChoicePayload(userId, bet, { isAllIn = false } = {}) {
  const bal = getBalance(userId);
  const flag = isAllIn ? ":allin" : "";
  const embed = new EmbedBuilder()
    .setTitle(
      isAllIn
        ? `🔥 ไฮโลพ่อมด (ALL-IN) — เดิมพันหมดหน้าตัก ${fmt(bet)} G`
        : `🎲 ไฮโลพ่อมด — เดิมพัน ${fmt(bet)} G`
    )
    .setDescription(
      "เลือกหน้าที่จะแทงด้านล่าง (ทอยลูกเต๋าเวทมนตร์ 3 ลูก):\n" +
        "• 🔽 **ต่ำ (แต้มรวม 4–10)** — ชนะจ่าย **`×2`** *(ถ้าออกตองเจ้ากิน)*\n" +
        "• 🔼 **สูง (แต้มรวม 11–17)** — ชนะจ่าย **`×2`** *(ถ้าออกตองเจ้ากิน)*\n" +
        "• 🎯 **11 ไฮโล (แต้มรวม 11 เป๊ะ)** — ชนะจ่าย **`×7`**\n" +
        "• ✨ **ตอง (หน้าเหมือนกันทั้ง 3 ลูก)** — ชนะจ่าย **`×25`**!\n\n" +
        `💰 เงินในกระเป๋า: **${fmt(bal.galleons)} G**`
    )
    .setColor(0xe74c3c);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:hilo:low:${bet}${flag}`)
      .setLabel("ต่ำ (4–10) ×2")
      .setEmoji("🔽")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(bal.galleons < bet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:high:${bet}${flag}`)
      .setLabel("สูง (11–17) ×2")
      .setEmoji("🔼")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(bal.galleons < bet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:11:${bet}${flag}`)
      .setLabel("11 ไฮโล ×7")
      .setEmoji("🎯")
      .setStyle(ButtonStyle.Success)
      .setDisabled(bal.galleons < bet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:triple:${bet}${flag}`)
      .setLabel("ตอง ×25")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(bal.galleons < bet)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("casino:menu:hilo_switch")
      .setLabel("เปลี่ยนยอดเดิมพัน")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("casino:exit")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger)
  );

  return { content: "", embeds: [embed], components: [row1, row2] };
}

async function runHiLoRound(interaction, choice, bet, { isAllIn = false } = {}) {
  const userId = interaction.user.id;
  const cd = checkShortCooldown(userId);
  if (cd > 0) {
    return interaction.reply({
      content: `⏳ ใจเย็นเพื่อน เขย่าเต๋าไวเกิ๊น รออีก **${cd} วิ**`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const debit = tryDebitBet(userId, bet);
  if (!debit.ok) {
    return interaction.reply({
      content: `❌ เงินไม่พอแทงเพื่อน! ต้องการ **${fmt(bet)} G** (ตอนนี้มี **${fmt(debit.galleons)} G**)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const d1 = Math.floor(Math.random() * 6) + 1;
  const d2 = Math.floor(Math.random() * 6) + 1;
  const d3 = Math.floor(Math.random() * 6) + 1;
  const sum = d1 + d2 + d3;
  const isTriple = d1 === d2 && d2 === d3;

  let won = false;
  let mult = 0;
  const choiceLabel = {
    low: "🔽 ต่ำ (4–10)",
    high: "🔼 สูง (11–17)",
    11: "🎯 11 ไฮโล",
    triple: "✨ ตอง",
  }[choice];

  if (choice === "low" && !isTriple && sum >= 4 && sum <= 10) {
    won = true;
    mult = 2;
  } else if (choice === "high" && !isTriple && sum >= 11 && sum <= 17) {
    won = true;
    mult = 2;
  } else if (choice === "11" && sum === 11) {
    won = true;
    mult = 7;
  } else if (choice === "triple" && isTriple) {
    won = true;
    mult = 25;
  }

  const payout = won ? Math.floor(bet * mult) : 0;
  let newBalance = payout > 0 ? addMoney(userId, payout) : debit.galleons;
  const net = payout - bet;
  const isJackpot = won && mult >= 25;
  recordCasinoResult(userId, bet, payout, { isJackpot });

  let curse = { triggered: false, wiped: 0, balance: newBalance };
  if (!won && newBalance > 0) {
    curse = maybeTriggerBankruptCurse(userId);
    newBalance = curse.balance;
  }

  const diceLine = `${DICE_FACES[d1]} **${d1}**  •  ${DICE_FACES[d2]} **${d2}**  •  ${DICE_FACES[d3]} **${d3}**  ➜  รวม **${sum}**${isTriple ? " 🔥 *(ตอง!)*" : sum === 11 ? " 🎯 *(11 ไฮโล!)*" : ""}`;
  const outcomeLine = won
    ? `✅ **แทงถูก!** (${choiceLabel}) รับเงิน **+${fmt(payout)} G** *(กำไร **+${fmt(net)} G**)*`
    : curse.triggered
      ? `💀 **คำสาปคาสิโนทำงาน!!** แพ้ไฮโล **-${fmt(bet)} G** แถมโดนดูดเงินหมดกระเป๋าอีก **-${fmt(curse.wiped)} G** เหลือ **0 G**!!`
      : isAllIn && newBalance === 0
        ? `💀 **ALL-IN แตกยับ!!** เทหมดหน้าตักไฮโลเสีย **-${fmt(bet)} G** หมดตัวเหลือ **0 G**!!`
        : `💥 **เจ้ากินเรียบ!** (แทง ${choiceLabel}) เสีย **-${fmt(bet)} G**`;
  const quote = isJackpot
    ? pickQuote(DOOBBY_JACKPOT_QUOTES)
    : won
      ? pickQuote(DOOBBY_WIN_QUOTES)
      : pickQuote(DOOBBY_LOSE_QUOTES);

  const embed = new EmbedBuilder()
    .setTitle(isAllIn ? "🔥 ไฮโลพ่อมด (ALL-IN) — ผลทอยลูกเต๋า" : "🎲 ไฮโลพ่อมด — ผลทอยลูกเต๋า")
    .setDescription(
      `${diceLine}\n\n` +
        `${outcomeLine}\n` +
        `🏦 ยอดเงินคงเหลือ: **${fmt(newBalance)} G**\n\n` +
        `💬 *doobby: "${quote}"*`
    )
    .setColor(isJackpot ? 0xf1c40f : won ? 0x2ecc71 : 0xe74c3c);

  const nextBet = Math.min(bet, MAX_BET);
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:hilo:low:${nextBet}`)
      .setLabel("ต่ำ ×2")
      .setEmoji("🔽")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(newBalance < nextBet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:high:${nextBet}`)
      .setLabel("สูง ×2")
      .setEmoji("🔼")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(newBalance < nextBet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:11:${nextBet}`)
      .setLabel("11 ×7")
      .setEmoji("🎯")
      .setStyle(ButtonStyle.Success)
      .setDisabled(newBalance < nextBet),
    new ButtonBuilder()
      .setCustomId(`casino:hilo:triple:${nextBet}`)
      .setLabel("ตอง ×25")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(newBalance < nextBet)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("casino:menu:hilo_switch")
      .setLabel("เปลี่ยนยอดเดิมพัน")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("casino:exit")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger)
  );

  await interaction.update({ content: "", embeds: [embed], components: [row1, row2] });

  if (isJackpot) {
    await interaction.channel
      ?.send(
        `🎲🔥 **ตองแตก!!** <@${userId}> แทงไฮโลตองออก **${d1}-${d2}-${d3}** (×25) กวาดเงินไป **+${fmt(payout)} G**!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  } else if (curse.triggered) {
    await interaction.channel
      ?.send(
        `💀🔥 **คำสาปคาสิโนทำงาน!!** <@${userId}> แทงไฮโลแพ้แล้วซวยซ้ำ โดนดูดเงินหมดกระเป๋า **-${fmt(bet + curse.wiped)} G** เหลือ **0 G**!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  } else if (isAllIn && newBalance === 0) {
    await interaction.channel
      ?.send(
        `💀💸 **ALL-IN แตกยับ!!** <@${userId}> เทหมดหน้าตักไฮโลเสีย **-${fmt(bet)} G** หมดตัวเหลือ **0 G**!!`
      )
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
  }
}

// =========================================================
// 3. เกมแบล็กแจ็ก 21 (Blackjack vs doobby)
// =========================================================
const SUITS = ["♠️", "♥️", "♦️", "♣️"];
const RANKS = [
  { label: "A", val: 11 },
  { label: "2", val: 2 },
  { label: "3", val: 3 },
  { label: "4", val: 4 },
  { label: "5", val: 5 },
  { label: "6", val: 6 },
  { label: "7", val: 7 },
  { label: "8", val: 8 },
  { label: "9", val: 9 },
  { label: "10", val: 10 },
  { label: "J", val: 10 },
  { label: "Q", val: 10 },
  { label: "K", val: 10 },
];

function createShuffledDeck() {
  const deck = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      deck.push({ label: `${r.label}${s}`, val: r.val, isAce: r.label === "A" });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function scoreHand(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    total += c.val;
    if (c.isAce) aces += 1;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

function formatHand(cards, hideSecond = false) {
  if (hideSecond && cards.length >= 2) {
    return `\`${cards[0].label}\` \`🂠 ?\``;
  }
  return cards.map((c) => `\`${c.label}\``).join(" ");
}

function buildBlackjackPayload(session, { finished = false, resultText = "", newBalance = null } = {}) {
  const pScore = scoreHand(session.player);
  const dScore = scoreHand(session.dealer);
  const balNow = newBalance !== null ? newBalance : getBalance(session.userId).galleons;

  const dealerText = finished
    ? `${formatHand(session.dealer)} *(แต้ม: **${dScore}**)*`
    : `${formatHand(session.dealer, true)} *(แต้มที่เห็น: **${session.dealer[0].val}**)*`;

  const embed = new EmbedBuilder()
    .setTitle(`🃏 แบล็กแจ็ก 21 — เดิมพัน ${fmt(session.bet)} G`)
    .setDescription(
      `🎩 **เจ้ามือ doobby:** ${dealerText}\n` +
        `🧙 **ไพ่ของคุณ:** ${formatHand(session.player)} *(แต้ม: **${pScore}**)*\n\n` +
        (finished
          ? `${resultText}\n🏦 ยอดเงินคงเหลือ: **${fmt(balNow)} G**`
          : "เลือกจั่วไพ่เพิ่ม, อยู่, หรือเบิ้ลเดิมพัน ×2 ด้านล่าง!")
    )
    .setColor(finished ? session.endColor || 0x3498db : 0x3498db)
    .setFooter({
      text: "กติกา: 2-10 ตามหน้าไพ่ • J/Q/K = 10 • A = 1 หรือ 11 • ห้ามเกิน 21 • เจ้ามือจั่วถึง 17",
    });

  if (!finished) {
    const canDouble = session.player.length === 2 && balNow >= session.bet;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("casino:bj:hit")
        .setLabel("จั่วเพิ่ม (Hit)")
        .setEmoji("🃏")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("casino:bj:stand")
        .setLabel("อยู่ (Stand)")
        .setEmoji("✋")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("casino:bj:double")
        .setLabel(`เบิ้ล ×2 (+${fmt(session.bet)} G)`)
        .setEmoji("💰")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(!canDouble)
    );
    return { content: "", embeds: [embed], components: [row] };
  }

  const baseBet = session.initialBet || session.bet;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:bet:bj:${baseBet}`)
      .setLabel(`เล่นต่อ (${fmt(baseBet)} G)`)
      .setEmoji("🔁")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(balNow < baseBet),
    new ButtonBuilder()
      .setCustomId("casino:menu:bj_switch")
      .setLabel("เปลี่ยนเดิมพัน")
      .setEmoji("💵")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("casino:exit")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger)
  );
  return { content: "", embeds: [embed], components: [row] };
}

function settleBlackjack(session) {
  activeBlackjack.delete(session.userId);
  const pScore = scoreHand(session.player);
  const dScore = scoreHand(session.dealer);
  const pNatural = session.player.length === 2 && pScore === 21;
  const dNatural = session.dealer.length === 2 && dScore === 21;

  let payout = 0;
  let resultText = "";
  let isJackpot = false;

  if (pScore > 21) {
    payout = 0;
    session.endColor = 0xe74c3c;
    resultText = `💥 **แต้มทะลุ 21 (Bust)!** เสีย **-${fmt(session.bet)} G**\n💬 *doobby: "${pickQuote(DOOBBY_LOSE_QUOTES)}"*`;
  } else if (pNatural && !dNatural) {
    payout = Math.floor(session.bet * 2.5);
    isJackpot = session.bet >= 1000;
    session.endColor = 0xf1c40f;
    resultText = `🌟 **BLACKJACK ป๊อก 21!!** ชนะรับ **+${fmt(payout)} G** *(กำไร **+${fmt(payout - session.bet)} G**)*\n💬 *doobby: "${pickQuote(DOOBBY_WIN_QUOTES)}"*`;
  } else if (dNatural && !pNatural) {
    payout = 0;
    session.endColor = 0xe74c3c;
    resultText = `😈 **เจ้ามือ doobby ป๊อก 21!** เสีย **-${fmt(session.bet)} G**\n💬 *doobby: "${pickQuote(DOOBBY_LOSE_QUOTES)}"*`;
  } else if (dScore > 21 || pScore > dScore) {
    payout = session.bet * 2;
    session.endColor = 0x2ecc71;
    resultText =
      dScore > 21
        ? `🎉 **เจ้ามือแต้มทะลุ!** คุณชนะรับ **+${fmt(payout)} G** *(กำไร **+${fmt(session.bet)} G**)*\n💬 *doobby: "${pickQuote(DOOBBY_WIN_QUOTES)}"*`
        : `✅ **คุณชนะ!** (${pScore} vs ${dScore}) รับ **+${fmt(payout)} G** *(กำไร **+${fmt(session.bet)} G**)*\n💬 *doobby: "${pickQuote(DOOBBY_WIN_QUOTES)}"*`;
  } else if (pScore === dScore) {
    payout = session.bet;
    session.endColor = 0x95a5a6;
    resultText = `🤝 **เสมอ (${pScore} เท่ากัน)!** คืนเงินเดิมพัน **${fmt(session.bet)} G**`;
  } else {
    payout = 0;
    session.endColor = 0xe74c3c;
    resultText = `💥 **เจ้ามือชนะ!** (${dScore} vs ${pScore}) เสีย **-${fmt(session.bet)} G**\n💬 *doobby: "${pickQuote(DOOBBY_LOSE_QUOTES)}"*`;
  }

  let newBalance =
    payout > 0 ? addMoney(session.userId, payout) : getBalance(session.userId).galleons;
  recordCasinoResult(session.userId, session.bet, payout, { isJackpot });

  // ถ้าแพ้แบล็กแจ็กมีโอกาส 5% โดนคำสาปคาสิโนดูดเงินหมดตัว!
  let bankruptNotice = "";
  if (payout === 0 && newBalance > 0) {
    const curse = maybeTriggerBankruptCurse(session.userId);
    if (curse.triggered) {
      newBalance = 0;
      resultText += `\n💀 **คำสาปคาสิโนทำงาน!!** โดนเจ้ามือยึดเงินที่เหลืออีก **-${fmt(curse.wiped)} G** หมดตัวเหลือ **0 G**!!`;
      bankruptNotice = `💀🔥 **คำสาปคาสิโนทำงาน!!** <@${session.userId}> แพ้แบล็กแจ็กแล้วซวยซ้ำ โดนยึดเงินหมดกระเป๋า **-${fmt(session.bet + curse.wiped)} G** เหลือ **0 G**!!`;
    }
  } else if (payout === 0 && session.isAllIn && newBalance === 0) {
    resultText += `\n💀 **ALL-IN แตกยับ!!** หมดตัวเหลือ **0 G** แล้วเพื่อน!!`;
    bankruptNotice = `💀💸 **ALL-IN แตกยับ!!** <@${session.userId}> เทหมดหน้าตักแบล็กแจ็ก **-${fmt(session.bet)} G** หมดตัวเหลือ **0 G**!!`;
  }

  const payload = buildBlackjackPayload(session, {
    finished: true,
    resultText,
    newBalance,
  });
  payload._bankruptNotice = bankruptNotice;
  return payload;
}

async function startBlackjackRound(
  interaction,
  bet,
  { isUpdate = false, isAllIn = false } = {}
) {
  const userId = interaction.user.id;
  const existing = activeBlackjack.get(userId);
  if (existing && Date.now() - existing.createdAt < BLACKJACK_TTL_MS) {
    const payload = buildBlackjackPayload(existing);
    if (isUpdate) return interaction.update(payload);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }
  activeBlackjack.delete(userId);

  const debit = tryDebitBet(userId, bet);
  if (!debit.ok) {
    return interaction.reply({
      content: `❌ เงินไม่พอลงโต๊ะเพื่อน! ต้องการ **${fmt(bet)} G** (ตอนนี้มี **${fmt(debit.galleons)} G**)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const deck = createShuffledDeck();
  const session = {
    userId,
    bet,
    initialBet: Math.min(bet, MAX_BET),
    isAllIn,
    deck,
    player: [deck.pop(), deck.pop()],
    dealer: [deck.pop(), deck.pop()],
    createdAt: Date.now(),
  };

  const pScore = scoreHand(session.player);
  const dScore = scoreHand(session.dealer);

  // ถ้าได้ป๊อก 21 ตั้งแต่แจกไพ่ จบตาทันที
  if (pScore === 21 || dScore === 21) {
    const payload = settleBlackjack(session);
    const bankruptNotice = payload._bankruptNotice;
    delete payload._bankruptNotice;
    if (isUpdate) await interaction.update(payload);
    else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    if (bankruptNotice) {
      await interaction.channel?.send(bankruptNotice).catch(() => {});
      if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
    }
    return;
  }

  activeBlackjack.set(userId, session);
  const payload = buildBlackjackPayload(session, { newBalance: debit.galleons });
  if (isUpdate) return interaction.update(payload);
  return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

// =========================================================
// 3B. โต๊ะแบล็กแจ็กเล่นกับเพื่อน (Multiplayer Lobby 2-5 คน vs doobby)
// =========================================================
function isUserInAnyBjTable(userId) {
  for (const t of bjTables.values()) {
    if (t.players.some((p) => p.id === userId)) return t;
  }
  return null;
}

function buildBjLobbyPayload(table) {
  const playerLines = table.players.map(
    (p, idx) => `${idx + 1}. <@${p.id}>${p.id === table.hostId ? " *(หัวโต๊ะ)*" : ""}`
  );

  const embed = new EmbedBuilder()
    .setTitle(`👥 โต๊ะแบล็กแจ็ก 21 (เล่นกับเพื่อน) — เดิมพัน ${fmt(table.bet)} G`)
    .setDescription(
      `🎩 **เจ้ามือ:** \`doobby\` | 💵 **เดิมพันต่อคน:** **${fmt(table.bet)} G**\n` +
        `🏆 ชนะรับ **×2** • ป๊อก 21 รับ **×2.5** • เสมอคืนทุน *(เวลาเลือกคิวละ 15 วิ)*\n\n` +
        `🪑 **ผู้เล่นในโต๊ะ (${table.players.length}/${BJ_LOBBY_MAX_PLAYERS}):**\n` +
        `${playerLines.join("\n")}\n\n` +
        "⏱️ *รอเพื่อนเข้าร่วมแล้วให้หัวโต๊ะกด **🚀 เริ่มแจกไพ่!** (หมดอายุใน 2 นาที)*"
    )
    .setColor(0x3498db)
    .setFooter({
      text: "กติกา: 2-10 ตามหน้าไพ่ • J/Q/K = 10 • A = 1 หรือ 11 • ห้ามเกิน 21 • เจ้ามือจั่วถึง 17",
    });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:bjl:join:${table.id}`)
      .setLabel(`เข้าร่วมโต๊ะ (${fmt(table.bet)} G)`)
      .setEmoji("🪑")
      .setStyle(ButtonStyle.Success)
      .setDisabled(table.players.length >= BJ_LOBBY_MAX_PLAYERS),
    new ButtonBuilder()
      .setCustomId(`casino:bjl:start:${table.id}`)
      .setLabel("เริ่มแจกไพ่!")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(table.players.length < 2),
    new ButtonBuilder()
      .setCustomId(`casino:bjl:leave:${table.id}`)
      .setLabel("ออกจากโต๊ะ")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`casino:bjl:cancel:${table.id}`)
      .setLabel("ยกเลิกโต๊ะ")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
  );

  return { content: "", embeds: [embed], components: [row] };
}

function buildBjTableGamePayload(table, { notice = "" } = {}) {
  const current = table.players[table.turnIndex];
  const dealerText = `${formatHand(table.dealer, true)} *(แต้มที่เห็น: **${table.dealer[0].val}**)*`;

  const lines = table.players.map((p, idx) => {
    const score = scoreHand(p.hand);
    let badge = "⏳ รอคิว";
    if (p.status === "blackjack") badge = "🌟 ป๊อก 21!";
    else if (p.status === "bust") badge = "💥 ทะลุ 21";
    else if (p.status === "stand") badge = "✋ อยู่แล้ว";
    else if (idx === table.turnIndex) badge = "👉 **ถึงคิวคุณ!**";
    const betTag = p.doubled ? ` *(เบิ้ล ${fmt(p.bet)} G)*` : "";
    return `${idx === table.turnIndex ? "▶ " : ""}<@${p.id}>${betTag} — ${formatHand(p.hand)} (**${score}**) • ${badge}`;
  });

  const headerNotice = notice ? `> ${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`🃏 โต๊ะแบล็กแจ็ก 21 (เพื่อน ${table.players.length} คน) — เดิมพัน ${fmt(table.bet)} G`)
    .setDescription(
      `${headerNotice}🎩 **เจ้ามือ doobby:** ${dealerText}\n\n` +
        `👉 **คิวตอนนี้:** <@${current.id}> *(มีเวลาเลือก **15 วิ** หมดเวลาอยู่ให้อัตโนมัติ)*\n\n` +
        `${lines.join("\n")}`
    )
    .setColor(0x3498db)
    .setFooter({
      text: "กติกา: 2-10 ตามหน้าไพ่ • J/Q/K = 10 • A = 1 หรือ 11 • ห้ามเกิน 21 • เจ้ามือจั่วถึง 17",
    });

  const curBal = getBalance(current.id).galleons;
  const canDouble = current.hand.length === 2 && !current.doubled && curBal >= current.bet;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:bjl:hit:${table.id}`)
      .setLabel("จั่วเพิ่ม (Hit)")
      .setEmoji("🃏")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`casino:bjl:stand:${table.id}`)
      .setLabel("อยู่ (Stand)")
      .setEmoji("✋")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`casino:bjl:double:${table.id}`)
      .setLabel(`เบิ้ล ×2 (+${fmt(current.bet)} G)`)
      .setEmoji("💰")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!canDouble)
  );

  return {
    content: `👉 ตาของ <@${current.id}> เลือกจั่วไพ่หรืออยู่ด้านล่าง!`,
    embeds: [embed],
    components: [row],
  };
}

function clearBjTableTimers(table) {
  if (table.lobbyTimeout) {
    clearTimeout(table.lobbyTimeout);
    table.lobbyTimeout = null;
  }
  if (table.turnTimeout) {
    clearTimeout(table.turnTimeout);
    table.turnTimeout = null;
  }
}

async function finishBjTableGame(table, interaction = null) {
  clearBjTableTimers(table);
  bjTables.delete(table.id);
  table.status = "finished";

  // เจ้ามือจั่วไพ่ถึง 17 เฉพาะเมื่อมีผู้เล่นที่ยังไม่ Bust และไม่ใช่ป๊อก 21 ทุกคน
  const needDealerDraw = table.players.some(
    (p) => p.status !== "bust" && p.status !== "blackjack"
  );
  if (needDealerDraw) {
    while (scoreHand(table.dealer) < 17) {
      table.dealer.push(table.deck.pop());
    }
  }

  const dScore = scoreHand(table.dealer);
  const dNatural = table.dealer.length === 2 && dScore === 21;

  const eco = loadEconomy();
  const resultLines = [];
  let anyWinner = false;

  for (const p of table.players) {
    const pScore = scoreHand(p.hand);
    const pNatural = p.hand.length === 2 && pScore === 21;
    let payout = 0;
    let statusStr = "";
    let isJackpot = false;

    if (pScore > 21) {
      payout = 0;
      statusStr = `💥 ทะลุ 21 (เสีย **-${fmt(p.bet)} G**)`;
    } else if (pNatural && !dNatural) {
      payout = Math.floor(p.bet * 2.5);
      isJackpot = p.bet >= 1000;
      anyWinner = true;
      statusStr = `🌟 **ป๊อก 21!** รับ **+${fmt(payout)} G** *(กำไร +${fmt(payout - p.bet)} G)*`;
    } else if (dNatural && !pNatural) {
      payout = 0;
      statusStr = `😈 เจ้ามือป๊อก 21 (เสีย **-${fmt(p.bet)} G**)`;
    } else if (dScore > 21 || pScore > dScore) {
      payout = p.bet * 2;
      anyWinner = true;
      statusStr = `✅ **ชนะ!** รับ **+${fmt(payout)} G** *(กำไร +${fmt(p.bet)} G)*`;
    } else if (pScore === dScore) {
      payout = p.bet;
      statusStr = `🤝 **เสมอ** (คืนทุน ${fmt(p.bet)} G)`;
    } else {
      payout = 0;
      statusStr = `❌ แพ้เจ้ามือ (เสีย **-${fmt(p.bet)} G**)`;
    }

    if (payout > 0) {
      const uEco = getEconomyUser(eco, p.id);
      uEco.galleons += payout;
    }
    recordCasinoResult(p.id, p.bet, payout, { isJackpot });
    resultLines.push(
      `• <@${p.id}> — ${formatHand(p.hand)} (**${pScore}**) ➜ ${statusStr}`
    );
  }
  saveEconomy(eco);

  const dealerBustNote = dScore > 21 ? " 💥 *(เจ้ามือแต้มทะลุ!)*" : dNatural ? " 😈 *(ป๊อก 21!)*" : "";
  const quote = anyWinner
    ? pickQuote(DOOBBY_WIN_QUOTES)
    : pickQuote(DOOBBY_LOSE_QUOTES);

  const embed = new EmbedBuilder()
    .setTitle(`🏆 สรุปผลโต๊ะแบล็กแจ็ก 21 — เดิมพัน ${fmt(table.bet)} G`)
    .setDescription(
      `🎩 **เจ้ามือ doobby:** ${formatHand(table.dealer)} *(แต้ม: **${dScore}**)*${dealerBustNote}\n\n` +
        `${resultLines.join("\n")}\n\n` +
        `💬 *doobby: "${quote}"*`
    )
    .setColor(anyWinner ? 0x2ecc71 : 0xe74c3c);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:bjl:rematch:${table.bet}`)
      .setLabel(`เปิดโต๊ะรอบใหม่ (${fmt(table.bet)} G)`)
      .setEmoji("🔁")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("casino:bjl:close")
      .setLabel("จบเกม")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger)
  );

  const payload = { content: "", embeds: [embed], components: [row] };
  if (interaction && !interaction.replied && !interaction.deferred) {
    await interaction.update(payload).catch(async () => {
      await table.message?.edit(payload).catch(() => {});
    });
  } else {
    await table.message?.edit(payload).catch(() => {});
  }

  if (onCasinoPublicEvent) onCasinoPublicEvent(table.channelId);
}

function scheduleBjTableTurnTimeout(table) {
  if (table.turnTimeout) clearTimeout(table.turnTimeout);
  const expectedTurn = table.turnIndex;
  const expectedPlayerId = table.players[expectedTurn]?.id;

  table.turnTimeout = setTimeout(async () => {
    const live = bjTables.get(table.id);
    if (!live || live.status !== "playing" || live.turnIndex !== expectedTurn) return;
    const p = live.players[expectedTurn];
    if (!p || p.id !== expectedPlayerId || p.status !== "playing") return;

    p.status = "stand";
    await advanceBjTableTurn(
      live,
      null,
      `⏱️ <@${p.id}> หมดเวลาเลือก (15 วิ) — ระบบกด **อยู่ (Stand)** ให้อัตโนมัติ`
    );
  }, BJ_TURN_TIMEOUT_MS);
  table.turnTimeout.unref?.();
}

async function advanceBjTableTurn(table, interaction = null, notice = "") {
  let nextIdx = -1;
  for (let i = 0; i < table.players.length; i++) {
    if (table.players[i].status === "playing") {
      nextIdx = i;
      break;
    }
  }

  if (nextIdx === -1) {
    await finishBjTableGame(table, interaction);
    return;
  }

  table.turnIndex = nextIdx;
  const payload = buildBjTableGamePayload(table, { notice });
  if (interaction && !interaction.replied && !interaction.deferred) {
    await interaction.update(payload).catch(async () => {
      await table.message?.edit(payload).catch(() => {});
    });
  } else {
    await table.message?.edit(payload).catch(() => {});
  }
  scheduleBjTableTurnTimeout(table);
}

async function createBjLobbyTable(interaction, bet) {
  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  if (isUserInAnyBjTable(userId)) {
    return interaction.reply({
      content: "⚠️ มึงนั่งอยู่ในโต๊ะแบล็กแจ็กอื่นอยู่แล้วเพื่อน เล่นให้จบหรือกดออกก่อนนะ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const bal = getBalance(userId);
  if (bal.galleons < bet) {
    return interaction.reply({
      content: `❌ เงินไม่พอเปิดโต๊ะเพื่อน! ต้องการ **${fmt(bet)} G** (ตอนนี้มี **${fmt(bal.galleons)} G**)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const tableId = `${Date.now()}_${tableSeq++}`;
  const table = {
    id: tableId,
    hostId: userId,
    bet,
    status: "lobby",
    players: [{ id: userId, name: displayName, bet, hand: [], status: "waiting", doubled: false }],
    dealer: [],
    deck: [],
    turnIndex: 0,
    channelId: interaction.channelId,
    message: null,
    lobbyTimeout: null,
    turnTimeout: null,
  };

  await interaction.reply({
    content: "✅ เปิดโต๊ะแบล็กแจ็กชวนเพื่อนในห้องแล้ว!",
    flags: MessageFlags.Ephemeral,
  });

  const sent = await interaction.channel?.send(buildBjLobbyPayload(table));
  if (!sent) return;
  table.message = sent;
  table.channelId = sent.channelId;

  table.lobbyTimeout = setTimeout(async () => {
    const live = bjTables.get(tableId);
    if (!live || live.status !== "lobby") return;
    bjTables.delete(tableId);
    await sent
      .edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("⌛ โต๊ะแบล็กแจ็กหมดเวลา")
            .setDescription(`ไม่มีใครเริ่มเกมภายใน 2 นาที ปิดโต๊ะของ <@${live.hostId}> แล้ว`)
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(sent.channelId);
  }, BJ_LOBBY_TTL_MS);
  table.lobbyTimeout.unref?.();

  bjTables.set(tableId, table);
}

// =========================================================
// 4. โยนเหรียญท้าเพื่อน (PvP Coinflip 1v1 ในห้อง #คาสิโน)
// =========================================================
function buildCoinflipSidePicker(userId) {
  const bal = getBalance(userId);
  const embed = new EmbedBuilder()
    .setTitle("🪙 โยนเหรียญท้าเพื่อน 1v1 (PvP Coinflip)")
    .setDescription(
      "เลือกฝั่งเหรียญที่คุณต้องการ จากนั้นกรอกยอดเดิมพันเพื่อเปิดโต๊ะท้าเพื่อนในห้อง!\n" +
        "• ผู้ชนะกวาดเงินกองกลางทั้งหมด (**×2** เต็มจำนวน ไม่มีหักภาษี!)\n" +
        `• 💰 เงินในกระเป๋าตอนนี้: **${fmt(bal.galleons)} G** *(เดิมพันได้ \`${fmt(MIN_BET)}–${fmt(MAX_BET)} G\`)*`
    )
    .setColor(0xf1c40f);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("casino:cf:pick:heads")
      .setLabel("เลือกฝั่ง หัว (มังกร)")
      .setEmoji("🐉")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(bal.galleons < MIN_BET),
    new ButtonBuilder()
      .setCustomId("casino:cf:pick:tails")
      .setLabel("เลือกฝั่ง ก้อย (ตราฮอกวอตส์)")
      .setEmoji("🏰")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(bal.galleons < MIN_BET)
  );

  return { embeds: [embed], components: [row] };
}

async function createCoinflipChallenge(interaction, side, bet) {
  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // เช็กว่ามีคำท้าเดิมค้างอยู่ไหม
  for (const flip of pendingCoinflips.values()) {
    if (flip.creatorId === userId) {
      return interaction.reply({
        content: "⚠️ มึงเปิดโต๊ะโยนเหรียญค้างไว้อยู่แล้วเพื่อน รอคนรับหรือกดยกเลิกโต๊ะเดิมก่อนนะ",
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  const bal = getBalance(userId);
  if (bal.galleons < bet) {
    return interaction.reply({
      content: `❌ เงินไม่พอวางเดิมพันเพื่อน! ต้องการ **${fmt(bet)} G** (ตอนนี้มี **${fmt(bal.galleons)} G**)`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const flipId = `${Date.now()}_${flipSeq++}`;
  const creatorSideText = side === "heads" ? "🐉 หัว (มังกร)" : "🏰 ก้อย (ตราฮอกวอตส์)";
  const oppSideText = side === "heads" ? "🏰 ก้อย (ตราฮอกวอตส์)" : "🐉 หัว (มังกร)";

  const embed = new EmbedBuilder()
    .setTitle(`🪙 เปิดโต๊ะโยนเหรียญ 1v1 — เดิมพัน ${fmt(bet)} G!`)
    .setDescription(
      `🧙 **เจ้าโต๊ะ:** <@${userId}> เลือกฝั่ง **${creatorSideText}**\n` +
        `⚔️ **ผู้ท้าชิง:** จะได้ฝั่ง **${oppSideText}**\n` +
        `💰 **เงินรางวัลกองกลาง:** **${fmt(bet * 2)} G** *(ผู้ชนะกินเรียบ!)*\n\n` +
        "⏱️ *คำท้าหมดอายุอัตโนมัติใน 2 นาที*"
    )
    .setColor(0xf1c40f);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:cf:accept:${flipId}`)
      .setLabel(`รับคำท้า! (วาง ${fmt(bet)} G)`)
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`casino:cf:cancel:${flipId}`)
      .setLabel("ยกเลิกโต๊ะ")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  await interaction.reply({
    content: "✅ เปิดโต๊ะโยนเหรียญในห้องแล้ว!",
    flags: MessageFlags.Ephemeral,
  });

  const sent = await interaction.channel?.send({
    embeds: [embed],
    components: [row],
  });
  if (!sent) return;

  const timeout = setTimeout(async () => {
    const f = pendingCoinflips.get(flipId);
    if (!f) return;
    pendingCoinflips.delete(flipId);
    await sent
      .edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("⌛ โต๊ะโยนเหรียญหมดเวลา")
            .setDescription(`ไม่มีใครกล้ารับคำท้า **${fmt(bet)} G** ของ <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
    if (onCasinoPublicEvent) onCasinoPublicEvent(sent.channelId);
  }, COINFLIP_TTL_MS);
  timeout.unref?.();

  pendingCoinflips.set(flipId, {
    id: flipId,
    creatorId: userId,
    creatorName: displayName,
    bet,
    creatorSide: side,
    channelId: sent.channelId,
    message: sent,
    timeout,
  });

  if (onCasinoPublicEvent) onCasinoPublicEvent(sent.channelId);
}

// =========================================================
// สถิติ & อันดับสายปั่น
// =========================================================
function buildCasinoStatsEmbed(userId, displayName) {
  const stats = loadCasinoStats();
  const u = getCasinoUser(stats, userId);
  const bal = getBalance(userId);
  const winRate = u.games > 0 ? Math.round((u.wins / u.games) * 100) : 0;
  const netStr =
    u.netProfit > 0
      ? `+${fmt(u.netProfit)} G 📈`
      : u.netProfit < 0
        ? `-${fmt(Math.abs(u.netProfit))} G 📉`
        : "0 G";

  return new EmbedBuilder()
    .setTitle(`📊 สถิติคาสิโนของ ${displayName}`)
    .setDescription(
      `💰 เงินในกระเป๋าตอนนี้: **${fmt(bal.galleons)} G**\n` +
        `🎲 เล่นทั้งหมด: **${fmt(u.games)}** ตา (ชนะ **${fmt(u.wins)}** | แพ้ **${fmt(u.losses)}** | Win Rate **${winRate}%**)\n` +
        `💵 ยอดหมุนเวียนเดิมพันรวม: **${fmt(u.wagered)} G**\n` +
        `💎 กำไร/ขาดทุนสุทธิ: **${netStr}**\n` +
        `🌟 กำไรสูงสุดต่อตา: **+${fmt(u.biggestWin)} G** | แจ็กพอตแตก: **${u.jackpots}** ครั้ง`
    )
    .setColor(0xd4af37);
}

function buildCasinoLeaderboardEmbed() {
  const stats = loadCasinoStats();
  const entries = Object.entries(stats)
    .filter(([, u]) => u && u.games > 0)
    .sort((a, b) => (b[1].netProfit || 0) - (a[1].netProfit || 0));

  if (entries.length === 0) {
    return new EmbedBuilder()
      .setTitle("🏆 อันดับสายปั่นประจำคาสิโน")
      .setDescription("ยังไม่มีใครกล้าลงเดิมพันเลยเพื่อน ลองประเดิมตาแรกดูมั้ยล่ะ!")
      .setColor(0xd4af37);
  }

  const medals = ["🥇", "🥈", "🥉"];
  const topLines = entries.slice(0, 10).map(([uid, u], idx) => {
    const rankIcon = medals[idx] || `**${idx + 1}.**`;
    const netText =
      u.netProfit >= 0
        ? `+${fmt(u.netProfit)} G`
        : `-${fmt(Math.abs(u.netProfit))} G`;
    return `${rankIcon} <@${uid}> — สุทธิ **${netText}** *(เล่น ${u.games} ตา • แจ็กพอต ${u.jackpots})*`;
  });

  return new EmbedBuilder()
    .setTitle("🏆 อันดับสายปั่นประจำคาสิโน (Top 10 กำไรสุทธิ)")
    .setDescription(topLines.join("\n"))
    .setColor(0xf1c40f);
}

// =========================================================
// Command & Interaction Handlers
// =========================================================
async function handleCasinoCommand(message) {
  return message.reply(buildCasinoPanelPayload());
}

async function handleCasinoInteraction(interaction) {
  if (!interaction.customId?.startsWith("casino:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ===== Modal Submit (กรอกยอดเดิมพันเอง / โยนเหรียญท้าเพื่อน) =====
  if (interaction.isModalSubmit()) {
    const parts = interaction.customId.split(":");
    const target = parts[2]; // bj, slots, hilo, cf_heads, cf_tails
    const rawVal = interaction.fields.getTextInputValue("bet_amount")?.trim();
    const check = validateBet(rawVal);
    if (!check.ok) {
      await interaction.reply({
        content: check.error,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (target === "slots") {
      await runSlotsRound(interaction, check.bet, { isUpdate: false });
      return true;
    }
    if (target === "bj") {
      await startBlackjackRound(interaction, check.bet, { isUpdate: false });
      return true;
    }
    if (target === "bj_lobby") {
      await createBjLobbyTable(interaction, check.bet);
      return true;
    }
    if (target === "hilo") {
      await interaction.reply({
        ...buildHiLoChoicePayload(userId, check.bet),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (target === "cf_heads" || target === "cf_tails") {
      const side = target === "cf_heads" ? "heads" : "tails";
      await createCoinflipChallenge(interaction, side, check.bet);
      return true;
    }
    return false;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  // ===== เมนูหลักบนแผงคาสิโน =====
  if (action === "menu") {
    const sub = parts[2];
    if (sub === "bj" || sub === "slots" || sub === "hilo") {
      // ถ้าแบล็กแจ็กมีตาค้างอยู่ ให้เปิดตาค้างขึ้นมาเล่นต่อเลย
      if (sub === "bj") {
        const existing = activeBlackjack.get(userId);
        if (existing && Date.now() - existing.createdAt < BLACKJACK_TTL_MS) {
          await interaction.reply({
            ...buildBlackjackPayload(existing),
            flags: MessageFlags.Ephemeral,
          });
          return true;
        }
      }
      await interaction.reply({
        ...buildBetPickerPayload(sub, userId),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (sub === "bj_switch" || sub === "slots_switch" || sub === "hilo_switch") {
      const gameKey = sub.replace("_switch", "");
      await interaction.update({
        content: "",
        ...buildBetPickerPayload(gameKey, userId),
      });
      return true;
    }
    if (sub === "bj_lobby") {
      if (isUserInAnyBjTable(userId)) {
        await interaction.reply({
          content: "⚠️ มึงนั่งอยู่ในโต๊ะแบล็กแจ็กอื่นอยู่แล้วเพื่อน เล่นให้จบหรือกดออกก่อนนะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      await interaction.showModal(buildCustomBetModal("bj_lobby"));
      return true;
    }
    if (sub === "cf") {
      await interaction.reply({
        ...buildCoinflipSidePicker(userId),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    return false;
  }

  // ===== ปุ่มจบเกม / ลุกจากโต๊ะ =====
  if (action === "exit") {
    const bal = getBalance(userId);
    await interaction.update({
      content: `🚪 จบเกมลุกจากโต๊ะเรียบร้อย! *(ยอดเงินคงเหลือตอนนี้: **${fmt(bal.galleons)} G**)*`,
      embeds: [],
      components: [],
    });
    return true;
  }

  // ===== สถิติ & อันดับ =====
  if (action === "stats") {
    await interaction.reply({
      embeds: [buildCasinoStatsEmbed(userId, displayName)],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "leaderboard") {
    await interaction.reply({
      embeds: [buildCasinoLeaderboardEmbed()],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ===== เปิด Modal กรอกยอดเดิมพันเอง =====
  if (action === "betmodal") {
    const gameKey = parts[2];
    await interaction.showModal(buildCustomBetModal(gameKey));
    return true;
  }

  // ===== ปุ่มเทหมดหน้าตัก (All-in) =====
  if (action === "allin") {
    const gameKey = parts[2];
    const bal = getBalance(userId);
    if (bal.galleons < MIN_BET) {
      await interaction.reply({
        content: `❌ เงินไม่พอ All-in เพื่อน! ต้องมีอย่างน้อย **${fmt(MIN_BET)} G** (ตอนนี้มี **${fmt(bal.galleons)} G**)`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const allBet = bal.galleons;
    if (gameKey === "slots") {
      await runSlotsRound(interaction, allBet, { isUpdate: true, isAllIn: true });
      return true;
    }
    if (gameKey === "bj") {
      await startBlackjackRound(interaction, allBet, {
        isUpdate: true,
        isAllIn: true,
      });
      return true;
    }
    if (gameKey === "hilo") {
      await interaction.update(
        buildHiLoChoicePayload(userId, allBet, { isAllIn: true })
      );
      return true;
    }
    return false;
  }

  // ===== เลือกชิปเดิมพัน (Slots / Blackjack / Hi-Lo) =====
  if (action === "bet") {
    const gameKey = parts[2];
    const check = validateBet(parts[3]);
    if (!check.ok) {
      await interaction.reply({
        content: check.error,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (gameKey === "slots") {
      await runSlotsRound(interaction, check.bet, { isUpdate: true });
      return true;
    }
    if (gameKey === "bj") {
      await startBlackjackRound(interaction, check.bet, { isUpdate: true });
      return true;
    }
    if (gameKey === "hilo") {
      await interaction.update(buildHiLoChoicePayload(userId, check.bet));
      return true;
    }
    return false;
  }

  // ===== แทงหน้าไฮโล =====
  if (action === "hilo") {
    const choice = parts[2];
    const isAllIn = parts[4] === "allin";
    const check = validateBet(parts[3], { allowAllIn: isAllIn });
    if (!check.ok) {
      await interaction.reply({
        content: check.error,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    await runHiLoRound(interaction, choice, check.bet, { isAllIn });
    return true;
  }

  // ===== ปุ่มเล่นแบล็กแจ็ก (Hit / Stand / Double) =====
  if (action === "bj") {
    const move = parts[2];
    const session = activeBlackjack.get(userId);
    if (!session || Date.now() - session.createdAt > BLACKJACK_TTL_MS) {
      activeBlackjack.delete(userId);
      await interaction.update({
        content: "⌛ ตาแบล็กแจ็กหมดเวลาแล้วเพื่อน กดเลือกเดิมพันใหม่ได้เลย",
        embeds: [],
        components: [],
      });
      return true;
    }

    const finalizeAndUpdate = async (settled) => {
      const bankruptNotice = settled._bankruptNotice;
      delete settled._bankruptNotice;
      await interaction.update(settled);
      if (bankruptNotice) {
        await interaction.channel?.send(bankruptNotice).catch(() => {});
        if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
      }
    };

    if (move === "hit") {
      session.player.push(session.deck.pop());
      const score = scoreHand(session.player);
      if (score >= 21) {
        if (score === 21) {
          while (scoreHand(session.dealer) < 17) {
            session.dealer.push(session.deck.pop());
          }
        }
        await finalizeAndUpdate(settleBlackjack(session));
      } else {
        await interaction.update(buildBlackjackPayload(session));
      }
      return true;
    }

    if (move === "stand") {
      while (scoreHand(session.dealer) < 17) {
        session.dealer.push(session.deck.pop());
      }
      await finalizeAndUpdate(settleBlackjack(session));
      return true;
    }

    if (move === "double") {
      if (session.player.length !== 2) {
        await interaction.reply({
          content: "❌ เบิ้ล ×2 ได้เฉพาะตอนมีไพ่ 2 ใบแรกเท่านั้นเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const extraDebit = tryDebitBet(userId, session.bet);
      if (!extraDebit.ok) {
        await interaction.reply({
          content: `❌ เงินไม่พอเบิ้ล ×2 เพื่อน (ต้องการอีก **${fmt(session.bet)} G** ตอนนี้มี **${fmt(extraDebit.galleons)} G**)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      session.bet *= 2;
      session.player.push(session.deck.pop());
      if (scoreHand(session.player) <= 21) {
        while (scoreHand(session.dealer) < 17) {
          session.dealer.push(session.deck.pop());
        }
      }
      await finalizeAndUpdate(settleBlackjack(session));
      return true;
    }
    return false;
  }

  // ===== โต๊ะแบล็กแจ็กเล่นกับเพื่อน (Lobby & Turn Actions) =====
  if (action === "bjl") {
    const sub = parts[2];

    if (sub === "close") {
      await interaction.update({ components: [] });
      if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
      return true;
    }

    if (sub === "rematch") {
      const check = validateBet(parts[3]);
      if (!check.ok) {
        await interaction.reply({ content: check.error, flags: MessageFlags.Ephemeral });
        return true;
      }
      await createBjLobbyTable(interaction, check.bet);
      return true;
    }

    const tableId = parts[3];
    const table = bjTables.get(tableId);
    if (!table) {
      await interaction.reply({
        content: "⌛ โต๊ะแบล็กแจ็กนี้จบเกมไปแล้วหรือหมดเวลาแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (sub === "join") {
      if (table.status !== "lobby") {
        await interaction.reply({
          content: "⚠️ โต๊ะนี้เริ่มแจกไพ่ไปแล้วเพื่อน รอตาหน้านะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (table.players.some((p) => p.id === userId)) {
        await interaction.reply({
          content: "🪑 มึงนั่งอยู่ในโต๊ะนี้อยู่แล้วเพื่อน รอหัวโต๊ะกดเริ่มได้เลย",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (isUserInAnyBjTable(userId)) {
        await interaction.reply({
          content: "⚠️ มึงติดอยู่ที่โต๊ะแบล็กแจ็กอื่นอยู่เพื่อน ออกจากโต๊ะเดิมก่อนนะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (table.players.length >= BJ_LOBBY_MAX_PLAYERS) {
        await interaction.reply({
          content: `❌ โต๊ะเต็มแล้ว (${BJ_LOBBY_MAX_PLAYERS}/${BJ_LOBBY_MAX_PLAYERS} คน)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const bal = getBalance(userId);
      if (bal.galleons < table.bet) {
        await interaction.reply({
          content: `❌ เงินไม่พอเข้าโต๊ะเพื่อน! ต้องการ **${fmt(table.bet)} G** (ตอนนี้มี **${fmt(bal.galleons)} G**)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      table.players.push({
        id: userId,
        name: displayName,
        bet: table.bet,
        hand: [],
        status: "waiting",
        doubled: false,
      });
      await interaction.update(buildBjLobbyPayload(table));
      return true;
    }

    if (sub === "leave") {
      if (table.status !== "lobby") {
        await interaction.reply({
          content: "⚠️ แจกไพ่ไปแล้ว ลุกหนีกลางเกมไม่ได้นะเพื่อน!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const idx = table.players.findIndex((p) => p.id === userId);
      if (idx === -1) {
        await interaction.reply({
          content: "❓ มึงไม่ได้นั่งอยู่ในโต๊ะนี้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      table.players.splice(idx, 1);
      if (table.players.length === 0) {
        clearBjTableTimers(table);
        bjTables.delete(table.id);
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ปิดโต๊ะแบล็กแจ็กแล้ว")
              .setDescription("ผู้เล่นออกจากโต๊ะหมดแล้ว")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
        if (onCasinoPublicEvent) onCasinoPublicEvent(table.channelId);
        return true;
      }
      if (table.hostId === userId) {
        table.hostId = table.players[0].id;
      }
      await interaction.update(buildBjLobbyPayload(table));
      return true;
    }

    if (sub === "cancel") {
      if (table.status !== "lobby") return true;
      if (table.hostId !== userId) {
        await interaction.reply({
          content: "❌ เฉพาะหัวโต๊ะเท่านั้นที่กดยกเลิกได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearBjTableTimers(table);
      bjTables.delete(table.id);
      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกโต๊ะแบล็กแจ็กแล้ว")
            .setDescription(`ยกเลิกโดย <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      if (onCasinoPublicEvent) onCasinoPublicEvent(table.channelId);
      return true;
    }

    if (sub === "start") {
      if (table.status !== "lobby") return true;
      if (table.hostId !== userId) {
        await interaction.reply({
          content: "❌ ให้หัวโต๊ะเป็นคนกด **🚀 เริ่มแจกไพ่!** นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (table.players.length < 2) {
        await interaction.reply({
          content: "⚠️ ต้องมีผู้เล่นอย่างน้อย **2 คน** ถึงจะเริ่มโต๊ะเพื่อนได้นะ (ถ้าจะเล่นคนเดียวกดปุ่ม **🃏 แบล็กแจ็ก (เดี่ยว)** ด้านบนได้เลย)",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // เช็กเงินทุกคนพร้อมกันแบบ Atomic ก่อนหัก
      const eco = loadEconomy();
      const brokeUsers = [];
      for (const p of table.players) {
        const uEco = getEconomyUser(eco, p.id);
        if (uEco.galleons < table.bet) {
          brokeUsers.push(p.id);
        }
      }
      if (brokeUsers.length > 0) {
        table.players = table.players.filter((p) => !brokeUsers.includes(p.id));
        if (table.players.length > 0 && !table.players.some((p) => p.id === table.hostId)) {
          table.hostId = table.players[0].id;
        }
        await interaction.reply({
          content: `❌ มีคนเงินไม่พอวางเดิมพัน **${fmt(table.bet)} G** (${brokeUsers.map((id) => `<@${id}>`).join(", ")}) ระบบคัดชื่อออกจากโต๊ะให้แล้ว`,
          flags: MessageFlags.Ephemeral,
        });
        if (table.players.length === 0) {
          clearBjTableTimers(table);
          bjTables.delete(table.id);
          await table.message?.edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("❌ ปิดโต๊ะแบล็กแจ็กอัตโนมัติ")
                .setDescription("ไม่มีผู้เล่นที่มีเงินพอวางเดิมพัน")
                .setColor(0xe74c3c),
            ],
            components: [],
          }).catch(() => {});
          if (onCasinoPublicEvent) onCasinoPublicEvent(table.channelId);
        } else {
          await table.message?.edit(buildBjLobbyPayload(table)).catch(() => {});
        }
        return true;
      }

      // หักเงินทุกคนพร้อมกันแล้วเริ่มแจกไพ่
      clearBjTableTimers(table);
      table.status = "playing";
      for (const p of table.players) {
        const uEco = getEconomyUser(eco, p.id);
        uEco.galleons -= table.bet;
      }
      saveEconomy(eco);

      table.deck = createShuffledDeck();
      table.dealer = [table.deck.pop(), table.deck.pop()];
      for (const p of table.players) {
        p.hand = [table.deck.pop(), table.deck.pop()];
        p.bet = table.bet;
        p.doubled = false;
        p.status = scoreHand(p.hand) === 21 ? "blackjack" : "playing";
      }

      // ถ้าเจ้ามือป๊อก 21 ตั้งแต่แรก จบเกมวัดผลทั้งโต๊ะทันที!
      if (scoreHand(table.dealer) === 21) {
        await finishBjTableGame(table, interaction);
        return true;
      }

      await advanceBjTableTurn(table, interaction, "🃏 แจกไพ่ครบทุกคนแล้ว! ลุยกันเลย!");
      return true;
    }

    // ปุ่มเล่นระหว่างเกม (Hit / Stand / Double)
    if (sub === "hit" || sub === "stand" || sub === "double") {
      if (table.status !== "playing") return true;
      const current = table.players[table.turnIndex];
      if (!current || current.id !== userId) {
        await interaction.reply({
          content: `⏳ ยังไม่ถึงคิวมึงเพื่อน ตอนนี้เป็นคิวของ <@${current?.id}>`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      if (sub === "hit") {
        current.hand.push(table.deck.pop());
        const sc = scoreHand(current.hand);
        if (sc > 21) {
          current.status = "bust";
          await advanceBjTableTurn(
            table,
            interaction,
            `💥 <@${userId}> จั่วได้ \`${current.hand[current.hand.length - 1].label}\` แต้มทะลุ **${sc}** (Bust)!`
          );
        } else if (sc === 21) {
          current.status = "stand";
          await advanceBjTableTurn(
            table,
            interaction,
            `✨ <@${userId}> จั่วครบ **21 แต้มเป๊ะ!**`
          );
        } else {
          const payload = buildBjTableGamePayload(table, {
            notice: `🃏 <@${userId}> จั่วได้ \`${current.hand[current.hand.length - 1].label}\` (รวม **${sc} แต้ม**)`,
          });
          await interaction.update(payload);
          scheduleBjTableTurnTimeout(table);
        }
        return true;
      }

      if (sub === "stand") {
        current.status = "stand";
        await advanceBjTableTurn(
          table,
          interaction,
          `✋ <@${userId}> เลือก **อยู่ (Stand)** ที่ **${scoreHand(current.hand)} แต้ม**`
        );
        return true;
      }

      if (sub === "double") {
        if (current.hand.length !== 2 || current.doubled) {
          await interaction.reply({
            content: "❌ เบิ้ล ×2 ได้เฉพาะตอนมีไพ่ 2 ใบแรกเท่านั้นเพื่อน",
            flags: MessageFlags.Ephemeral,
          });
          return true;
        }
        const extra = tryDebitBet(userId, current.bet);
        if (!extra.ok) {
          await interaction.reply({
            content: `❌ เงินไม่พอเบิ้ล ×2 เพื่อน (ต้องการอีก **${fmt(current.bet)} G** ตอนนี้มี **${fmt(extra.galleons)} G**)`,
            flags: MessageFlags.Ephemeral,
          });
          return true;
        }
        current.bet *= 2;
        current.doubled = true;
        current.hand.push(table.deck.pop());
        const sc = scoreHand(current.hand);
        current.status = sc > 21 ? "bust" : "stand";
        await advanceBjTableTurn(
          table,
          interaction,
          `💰 <@${userId}> **เบิ้ล ×2 (${fmt(current.bet)} G)** จั่วได้ \`${current.hand[current.hand.length - 1].label}\` รวม **${sc} แต้ม**${sc > 21 ? " 💥 (Bust!)" : ""}`
        );
        return true;
      }
    }
    return false;
  }

  // ===== โยนเหรียญท้าเพื่อน (เลือกฝั่ง / รับคำท้า / ยกเลิก) =====
  if (action === "cf") {
    const sub = parts[2];
    if (sub === "pick") {
      const side = parts[3]; // heads | tails
      await interaction.showModal(buildCustomBetModal(`cf_${side}`));
      return true;
    }

    const flipId = parts[3];
    const flip = pendingCoinflips.get(flipId);
    if (!flip) {
      await interaction.reply({
        content: "⌛ โต๊ะโยนเหรียญนี้จบไปแล้วหรือหมดเวลาแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (sub === "cancel") {
      if (flip.creatorId !== userId) {
        await interaction.reply({
          content: "❌ เฉพาะเจ้าของโต๊ะเท่านั้นที่กดยกเลิกได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearTimeout(flip.timeout);
      pendingCoinflips.delete(flipId);
      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกโต๊ะโยนเหรียญแล้ว")
            .setDescription(`ยกเลิกโดย <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
      return true;
    }

    if (sub === "accept") {
      if (flip.creatorId === userId) {
        await interaction.reply({
          content: "❌ จะโยนเหรียญกินเงินตัวเองเพื่ออะไรวะเพื่อน รอคนอื่นมากดรับดิ๊",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // เช็กเงินทั้ง 2 ฝ่ายพร้อมกันแบบ Atomic ก่อนปิดโต๊ะ
      const eco = loadEconomy();
      const creatorEco = getEconomyUser(eco, flip.creatorId);
      const challengerEco = getEconomyUser(eco, userId);

      if (challengerEco.galleons < flip.bet) {
        await interaction.reply({
          content: `❌ เงินไม่พอรับคำท้าเพื่อน! ต้องการ **${fmt(flip.bet)} G** (ตอนนี้มี **${fmt(challengerEco.galleons)} G**)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (creatorEco.galleons < flip.bet) {
        clearTimeout(flip.timeout);
        pendingCoinflips.delete(flipId);
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ยกเลิกโต๊ะโยนเหรียญอัตโนมัติ")
              .setDescription(
                `เจ้าโต๊ะ <@${flip.creatorId}> เงินไม่พอวางเดิมพัน **${fmt(flip.bet)} G** แล้ว!`
              )
              .setColor(0xe74c3c),
          ],
          components: [],
        });
        if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
        return true;
      }

      // ปิดโต๊ะก่อนโอนเงิน (กันกดรับพร้อมกัน 2 คน)
      clearTimeout(flip.timeout);
      pendingCoinflips.delete(flipId);

      const landed = Math.random() < 0.5 ? "heads" : "tails";
      const creatorWon = landed === flip.creatorSide;
      const winnerId = creatorWon ? flip.creatorId : userId;
      const loserId = creatorWon ? userId : flip.creatorId;

      creatorEco.galleons -= flip.bet;
      challengerEco.galleons -= flip.bet;
      const pot = flip.bet * 2;
      if (creatorWon) creatorEco.galleons += pot;
      else challengerEco.galleons += pot;
      saveEconomy(eco);

      recordCasinoResult(winnerId, flip.bet, pot);
      recordCasinoResult(loserId, flip.bet, 0);

      const landedText =
        landed === "heads" ? "🐉 หัว (มังกร)" : "🏰 ก้อย (ตราฮอกวอตส์)";

      const resultEmbed = new EmbedBuilder()
        .setTitle(`🪙 ผลโยนเหรียญ 1v1 — ออก ${landedText}!`)
        .setDescription(
          `🏆 **ผู้ชนะ:** <@${winnerId}> กวาดกองกลาง **+${fmt(pot)} G** *(กำไรสุทธิ **+${fmt(flip.bet)} G**)*\n` +
            `💸 **ผู้แพ้:** <@${loserId}> เสียเดิมพัน **-${fmt(flip.bet)} G**\n\n` +
            `💬 *doobby: "${pickQuote(DOOBBY_WIN_QUOTES)}"*`
        )
        .setColor(0x2ecc71);

      await interaction.update({
        embeds: [resultEmbed],
        components: [],
      });
      if (onCasinoPublicEvent) onCasinoPublicEvent(interaction.channelId);
      return true;
    }
  }

  return false;
}

async function cleanupCasinoOnShutdown() {
  for (const flip of pendingCoinflips.values()) {
    clearTimeout(flip.timeout);
    await flip.message
      ?.edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("🔄 ปิดโต๊ะโยนเหรียญชั่วคราว")
            .setDescription("บอทกำลังรีสตาร์ทอัปเดตระบบ เปิดโต๊ะใหม่ได้เลยหลังบอทออนไลน์!")
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  pendingCoinflips.clear();

  // คืนเงินเดิมพันให้ผู้เล่นในโต๊ะแบล็กแจ็กเพื่อนที่กำลังเล่นค้างตอนบอทรีสตาร์ท
  for (const table of bjTables.values()) {
    clearBjTableTimers(table);
    if (table.status === "playing") {
      const eco = loadEconomy();
      for (const p of table.players) {
        const uEco = getEconomyUser(eco, p.id);
        uEco.galleons += p.bet;
      }
      saveEconomy(eco);
    }
    await table.message
      ?.edit({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🔄 ปิดโต๊ะแบล็กแจ็กชั่วคราว")
            .setDescription(
              table.status === "playing"
                ? "บอทกำลังรีสตาร์ทอัปเดตระบบ คืนเงินเดิมพันให้ผู้เล่นทุกคนในโต๊ะเรียบร้อยแล้ว!"
                : "บอทกำลังรีสตาร์ทอัปเดตระบบ เปิดโต๊ะใหม่ได้เลยหลังบอทออนไลน์!"
            )
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  bjTables.clear();
  activeBlackjack.clear();
}

module.exports = {
  MIN_BET,
  MAX_BET,
  isCasinoCommand,
  buildCasinoPanelPayload,
  handleCasinoCommand,
  handleCasinoInteraction,
  setOnCasinoPublicEvent,
  hasActiveCasinoTableInChannel,
  cleanupCasinoOnShutdown,
};
