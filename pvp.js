const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  UserSelectMenuBuilder,
} = require("discord.js");
const { SHOP_ITEMS, getArmorEffectiveInfo, getEquipmentBonusSummary } = require("./shop");
const { getWandEffectiveInfo } = require("./mining");
const {
  SKILLS,
  getSkillMiscastChance,
  getScrollMiscastChance,
  formatMiscastPct,
  getUserSkillSetup,
} = require("./skills");
const { sendToHospital, getHospitalChannelId } = require("./hospital");
const { formatChannelRefForGuild } = require("./channels");
const { MAX_LOAN, getMaxStamina, addMoney, removeMoney } = require("./bank");
const {
  loadPvpStats,
  savePvpStats,
  getPvpUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");

const PENDING_TIMEOUT_MS = 60_000;
const TURN_TIMEOUT_MS = 8_000; // 8 วินาทีถ้าไม่กดระบบจะเลือกคาถาให้เอง
const MAX_MISSED_TURNS = 2; // ไม่กดครบ 2 ตา ตัดสินให้คนเลือดเยอะกว่าชนะทันที
const WIN_REWARD = 200;
const LOSE_PENALTY = 100; // คนแพ้เสียเงิน 100 G (หักไม่ให้ติดลบ)

const activeDuels = new Map();
const pendingDuels = new Map();
const inFlightCreates = new Set(); // กันกดเบิ้ลระหว่างรอส่งข้อความ (เคลียร์ใน finally เสมอ)
const externalBusyCheckers = [];
const externalCancelWaitingHandlers = [];
let onPvpActivityEnded = null;

function registerExternalBusyChecker(checker, cancelWaitingHandler) {
  externalBusyCheckers.push(checker);
  if (typeof cancelWaitingHandler === "function") {
    externalCancelWaitingHandlers.push(cancelWaitingHandler);
  }
}

function getPlayerBusyInfo(userId) {
  if (inFlightCreates.has(userId)) {
    return { type: "creating", label: "กำลังสร้างห้องอยู่ แป๊บนึงเพื่อน", canCancel: false };
  }
  for (const [id, duel] of activeDuels.entries()) {
    if (duel.p1.id === userId || duel.p2.id === userId) {
      return { type: "duel", id, label: "แมตช์ประลอง 1v1", canCancel: false };
    }
  }
  for (const [id, pending] of pendingDuels.entries()) {
    if (pending.challengerId === userId) {
      return {
        type: "pending",
        id,
        label: "คำท้า 1v1 ที่ยังรอคนรับ",
        canCancel: true,
      };
    }
  }
  for (const checker of externalBusyCheckers) {
    const info = checker(userId);
    if (info) return info;
  }
  return null;
}

function isPlayerBusy(userId) {
  return Boolean(getPlayerBusyInfo(userId));
}

function buildBusyReplyPayload(userId, prefix = "⚠️ ใจเย็นเพื่อน") {
  const info = getPlayerBusyInfo(userId);
  if (!info) return null;

  const content = `${prefix} มึงยังติดอยู่ใน **${info.label}** อยู่เลย`;
  if (!info.canCancel) {
    return { content, components: [] };
  }

  return {
    content: `${content}\n*(ถ้าอยากยกเลิกอันเก่าแล้วสร้างใหม่ กดปุ่มด้านล่างได้เลย)*`,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("pvp:force_clear")
          .setLabel("ยกเลิกคำท้า / ออกจากห้องรอเก่า")
          .setEmoji("🔓")
          .setStyle(ButtonStyle.Danger)
      ),
    ],
  };
}

async function clearWaitingStateForUser(userId) {
  let cleared = false;

  for (const [duelId, pending] of pendingDuels.entries()) {
    if (pending.challengerId === userId) {
      if (pending.timer) clearTimeout(pending.timer);
      pendingDuels.delete(duelId);
      if (pending.message) {
        await pending.message
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("❌ ยกเลิกคำท้าประลองแล้ว")
                .setDescription(`ยกเลิกโดย <@${userId}>`)
                .setColor(0xe74c3c),
            ],
            components: [],
          })
          .catch(() => {});
        notifyPvpEnded(pending.message.channelId);
      }
      cleared = true;
    }
  }

  for (const handler of externalCancelWaitingHandlers) {
    const didClear = await handler(userId).catch(() => false);
    if (didClear) cleared = true;
  }

  return cleared;
}

function generateMatchId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function setOnPvpActivityEnded(cb) {
  onPvpActivityEnded = cb;
}

function hasActivePvpInChannel(channelId) {
  for (const duel of activeDuels.values()) {
    if (!channelId || duel.message?.channelId === channelId) return true;
  }
  for (const pending of pendingDuels.values()) {
    if (!channelId || pending.message?.channelId === channelId) return true;
  }
  return false;
}

function notifyPvpEnded(channelId) {
  if (typeof onPvpActivityEnded === "function") {
    Promise.resolve(onPvpActivityEnded(channelId)).catch(() => {});
  }
}

// เพิ่ม weight (ค่ายิ่งมากยิ่งสุ่มออกบ่อย) พร้อมชื่อและคำอธิบายสั้นกระชับภาษาไทย
const SPELLS = {
  // โจมตี
  expelliarmus: {
    name: "ปลดอาวุธ",
    desc: "12-18 ดาเมจ • อ่อนแรง 35%",
    cost: 15,
    minDmg: 12,
    maxDmg: 18,
    emoji: "⚡",
    style: ButtonStyle.Primary,
    weight: 22,
  },
  diffindo: {
    name: "เฉือนคมมีด",
    desc: "16-22 ดาเมจ • เจาะเกราะ",
    cost: 20,
    minDmg: 16,
    maxDmg: 22,
    emoji: "🗡️",
    style: ButtonStyle.Primary,
    weight: 18,
  },
  incendio: {
    name: "เพลิงผลาญ",
    desc: "10-15 ดาเมจ • เผา -7/เทิร์น (2 เทิร์น)",
    cost: 25,
    minDmg: 10,
    maxDmg: 15,
    emoji: "🔥",
    style: ButtonStyle.Danger,
    weight: 16,
  },
  stupefy: {
    name: "สะกดนิ่ง",
    desc: "24-32 ดาเมจ",
    cost: 30,
    minDmg: 24,
    maxDmg: 32,
    emoji: "💥",
    style: ButtonStyle.Danger,
    weight: 16,
  },
  bombarda: {
    name: "ระเบิดกัมปนาท",
    desc: "34-44 ดาเมจ",
    cost: 45,
    minDmg: 34,
    maxDmg: 44,
    emoji: "💣",
    style: ButtonStyle.Danger,
    weight: 10,
  },

  // ป้องกัน / ฟื้นฟู (protego การันตีขึ้นมือทุกเทิร์น ไม่ใส่ในกองสุ่ม)
  protego: {
    name: "เกราะเวท",
    desc: "ลดดาเมจ 50% + แรง +25",
    cost: -25,
    emoji: "🛡️",
    style: ButtonStyle.Success,
  },
  episkey: {
    name: "ฟื้นฟูบาดแผล",
    desc: "ฮีลเลือด +18-25",
    cost: 20,
    emoji: "💚",
    style: ButtonStyle.Success,
    limit: 2,
    weight: 12,
  },
  patronum: {
    name: "คาถาผู้พิทักษ์",
    desc: "ล้างดีบัฟ + ฮีล 10 + แรง +15",
    cost: -15,
    emoji: "🦌",
    style: ButtonStyle.Success,
    weight: 12,
  },

  // ป่วน / ดีบัฟ
  petrificus: {
    name: "แช่แข็งตัว",
    desc: "8-12 ดาเมจ • แช่แข็ง 45%",
    cost: 40,
    minDmg: 8,
    maxDmg: 12,
    emoji: "🧊",
    style: ButtonStyle.Secondary,
    weight: 10,
  },
  confundo: {
    name: "คาถางงงวย",
    desc: "สับสน 50% ตีตัวเอง",
    cost: 25,
    emoji: "🌀",
    style: ButtonStyle.Secondary,
    weight: 12,
  },

  // ศาสตร์มืด / คาถาต้องห้าม (เรทออกน้อยกว่า)
  sectumsempra: {
    name: "คมดาบโลหิต",
    desc: "32-42 ดาเมจ • เลือดออก -10/เทิร์น",
    cost: 55,
    minDmg: 32,
    maxDmg: 42,
    emoji: "🩸",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 6,
  },
  crucio: {
    name: "คำสาปกรีดแทง",
    desc: "42-52 ดาเมจ • ทะลุเกราะ",
    cost: 65,
    minDmg: 42,
    maxDmg: 52,
    emoji: "💀",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 5,
  },
  imperio: {
    name: "คำสาปสะกดใจ",
    desc: "บังคับตีตัวเอง 20-28",
    cost: 60,
    minDmg: 20,
    maxDmg: 28,
    emoji: "🎭",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 5,
  },
  avada: {
    name: "คำสาปพิฆาต",
    desc: "75-95 ทะลุเกราะ (พลาด 25% ถ้าเลือด >50)",
    cost: 95,
    minDmg: 75,
    maxDmg: 95,
    emoji: "☠️",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 3,
  },
};

function isDuelCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd === "!duel" || cmd === "!stats" || cmd === "!stat";
}

// ===== บันทึกผลการประลอง (pvp-stats.json) + แจก/หักเงิน (economy.json) แยกไฟล์กัน =====
function recordDuelResult(winnerId, loserId) {
  const pvpStats = loadPvpStats();
  const winnerStats = getPvpUser(pvpStats, winnerId);
  const loserStats = getPvpUser(pvpStats, loserId);

  winnerStats.wins += 1;
  winnerStats.streak += 1;
  if (winnerStats.streak > winnerStats.bestStreak) {
    winnerStats.bestStreak = winnerStats.streak;
  }

  loserStats.losses += 1;
  loserStats.streak = 0;
  savePvpStats(pvpStats);

  const winnerGalleons = addMoney(winnerId, WIN_REWARD);
  const loserMoney = removeMoney(loserId, LOSE_PENALTY);

  return {
    winner: { ...winnerStats, galleons: winnerGalleons },
    loser: {
      ...loserStats,
      lostGalleons: loserMoney.removed,
      galleons: loserMoney.galleons,
    },
  };
}

// ===== ฟังก์ชันช่วย =====
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function makeBar(current, max, fillEmoji, length = 7) {
  if (max <= 0) return "⬜".repeat(length);
  const filled = Math.max(
    0,
    Math.min(length, Math.round((current / max) * length))
  );
  return fillEmoji.repeat(filled) + "⬜".repeat(length - filled);
}

// สุ่มคาถาขึ้นมือ 3 ใบ (ไม่ซ้ำกันในเทิร์นเดียว)
function drawRandomSpells(player, count = 3) {
  const pool = Object.entries(SPELLS).filter(([key, spell]) => {
    if (key === "protego") return false;
    if (typeof spell.limit === "number" && player.usesLeft[key] <= 0) {
      return false;
    }
    return true;
  });

  const drawn = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    const totalWeight = pool.reduce((sum, [, s]) => sum + (s.weight || 10), 0);
    let r = Math.random() * totalWeight;
    let pickIndex = 0;
    for (let j = 0; j < pool.length; j++) {
      r -= pool[j][1].weight || 10;
      if (r <= 0) {
        pickIndex = j;
        break;
      }
    }
    drawn.push(pool[pickIndex][0]);
    pool.splice(pickIndex, 1);
  }

  player.hand = drawn;
  return drawn;
}

function getActorTag(actor) {
  return actor.casterTag || actor.displayTag || `<@${actor.id}>`;
}

function getTargetTag(actor) {
  return actor.displayTag || `<@${actor.id}>`;
}

// สุ่มอีเวนต์สนามประลอง (โอกาสเกิด 20% ตอนเริ่มเทิร์น)
function rollTurnEvent(player) {
  if (Math.random() > 0.2) return null;
  const tag = getTargetTag(player);
  const maxHp = player.maxHp || 100;

  const events = [
    () => {
      player.stamina = Math.min(player.maxStamina, player.stamina + 15);
      return `✨ **อีเวนต์สุ่ม:** ลมเวทมนตร์พัดผ่าน! ${tag} ฟื้นแรง **+15**`;
    },
    () => {
      player.hp = Math.min(maxHp, player.hp + 10);
      return `🧪 **อีเวนต์สุ่ม:** เจอขวดน้ำยาตกอยู่! ${tag} ฟื้นเลือด **+10**`;
    },
    () => {
      player.stamina = Math.max(0, player.stamina - 10);
      return `🌩️ **อีเวนต์สุ่ม:** พายุเวทมนตร์ปะทุ! ${tag} เสียแรง **-10**`;
    },
    () => {
      player.hp = Math.max(0, player.hp - 8);
      return `💥 **อีเวนต์สุ่ม:** เศษหินจากสนามประลองกระเด็นโดน! ${tag} เสียเลือด **-8**`;
    },
  ];

  return events[randInt(0, events.length - 1)]();
}

function createPlayer(id, name) {
  const economy = loadEconomy();
  const user = getEconomyUser(economy, id);

  let pierceRuneUsed = false;
  let antiHealUsed = false;
  let titanPowerUsed = false;
  if (user.buffs) {
    if (user.buffs.pierceRune) {
      delete user.buffs.pierceRune;
      pierceRuneUsed = true;
    }
    if (user.buffs.antiHeal) {
      delete user.buffs.antiHeal;
      antiHealUsed = true;
    }
    if (user.buffs.titanPower) {
      delete user.buffs.titanPower;
      titanPowerUsed = true;
    }
  }
  saveEconomy(economy);

  const wandInfo = getWandEffectiveInfo(user, user.equippedWand);
  const armorInfo = getArmorEffectiveInfo(user);
  const eq = getEquipmentBonusSummary(user);
  const skillSetup = getUserSkillSetup(id);
  const maxSt = getMaxStamina(user.debt) + wandInfo.bonusStamina + eq.bonusMp;
  const startHp = 100 + eq.bonusHp;

  return {
    id,
    name,
    wandName: wandInfo.displayName,
    wandDmg: wandInfo.totalDmg + eq.accBonusDmg,
    wandCrit: wandInfo.bonusCrit + eq.accBonusCrit + (titanPowerUsed ? 0.15 : 0),
    armorName: armorInfo.name,
    armorReduce: eq.dmgReduce,
    dmgMult: 1 + eq.dmgMult + (titanPowerUsed ? 0.45 : 0),
    armorPierce: eq.armorPierce || pierceRuneUsed,
    antiHeal: Math.max(eq.antiHeal, antiHealUsed ? 0.8 : 0),
    lifesteal: eq.lifesteal,
    mpRegen: eq.mpRegen,
    advLevel: skillSetup.level,
    sigSkill: skillSetup.pvpSignature,
    sigUsed: false,
    luckyCrit: false,
    hp: startHp,
    maxHp: startHp,
    stamina: maxSt,
    maxStamina: maxSt,
    shield: false,
    burn: 0,
    bleed: 0,
    weaken: 0,
    stun: 0,
    confuse: 0,
    missedTurns: 0,
    hand: [],
    usesLeft: {
      episkey: 2,
      sectumsempra: 1,
      crucio: 1,
      imperio: 1,
      avada: 1,
    },
  };
}

function formatStatuses(p) {
  const tags = [];
  if (p.shield) tags.push("🛡️ เกราะ");
  if (p.luckyCrit) tags.push("🍀 นำโชค(คริ 100%)");
  if (p.burn > 0) tags.push(`🔥 ไฟไหม้(${p.burn})`);
  if (p.bleed > 0) tags.push(`🩸 เลือดออก(${p.bleed})`);
  if (p.weaken > 0) tags.push(`⚡ อ่อนแรง(${p.weaken})`);
  if (p.stun > 0) tags.push("🧊 แข็งค้าง");
  if (p.confuse > 0) tags.push("🌀 สับสน");
  if (p.missedTurns > 0) tags.push(`⏱️ ไม่กด(${p.missedTurns}/${MAX_MISSED_TURNS})`);
  return tags.length > 0 ? ` • ${tags.join(" ")}` : "";
}

function formatHandGuide(player) {
  const lines = player.hand.map((key) => {
    const spell = SPELLS[key];
    const notEnough = spell.cost > 0 && player.stamina < spell.cost;
    const title = notEnough
      ? `~~${spell.name}~~ *(แรงไม่พอ)*`
      : `**${spell.name}**`;
    return `${spell.emoji} ${title} — ${spell.desc}`;
  });

  lines.push(
    `${SPELLS.protego.emoji} **${SPELLS.protego.name}** — ${SPELLS.protego.desc}`
  );

  if (player.wandDmg > 0 || player.wandCrit > 0) {
    const bonuses = [];
    if (player.wandDmg > 0) bonuses.push(`ดาเมจ +${player.wandDmg}`);
    if (player.wandCrit > 0) {
      bonuses.push(`คริ +${Math.round(player.wandCrit * 100)}%`);
    }
    lines.push(`🪄 *โบนัสไม้: ${bonuses.join(" | ")}*`);
  }

  return lines.join("\n");
}

function formatLogBlock(lastLog) {
  if (!lastLog) return "";
  return lastLog
    .split("\n")
    .filter(Boolean)
    .map((line) => `> ${line}`)
    .join("\n");
}

function buildDuelEmbed(duel, lastLog = "เริ่มการประลอง!") {
  const { p1, p2, turn, round } = duel;
  const current = turn === p1.id ? p1 : p2;
  const p1Turn = turn === p1.id ? "👉 " : "";
  const p2Turn = turn === p2.id ? "👉 " : "";

  return new EmbedBuilder()
    .setTitle(`⚡ ลานประลอง 1v1 — เทิร์นที่ ${round}`)
    .setDescription(
      `## 👉 ตาของ: <@${current.id}>\n${formatLogBlock(lastLog)}`
    )
    .addFields(
      {
        name: `${p1Turn}${p1.name}${formatStatuses(p1)}`,
        value:
          `❤️ **${p1.hp}**/100 ${makeBar(p1.hp, 100, "🟩")}\n` +
          `💧 **${p1.stamina}**/${p1.maxStamina} ${makeBar(p1.stamina, p1.maxStamina, "🟦")}`,
        inline: true,
      },
      {
        name: `${p2Turn}${p2.name}${formatStatuses(p2)}`,
        value:
          `❤️ **${p2.hp}**/100 ${makeBar(p2.hp, 100, "🟩")}\n` +
          `💧 **${p2.stamina}**/${p2.maxStamina} ${makeBar(p2.stamina, p2.maxStamina, "🟦")}`,
        inline: true,
      },
      {
        name: `🃏 คาถาของ ${current.name}`,
        value: formatHandGuide(current),
      }
    )
    .setFooter({
      text: `⏱️ เวลาเลือก ${TURN_TIMEOUT_MS / 1000} วิ • ไม่กดสุ่มท่าให้ • ไม่กด ${MAX_MISSED_TURNS} ตาติดตัดสินจากเลือด`,
    })
    .setColor(0x9b59b6);
}

// แถว 1: คาถาสุ่ม 3 ใบ + เกราะเวท (+25) + ยอมแพ้
function buildHandRow(player, duelId) {
  const row = new ActionRowBuilder();

  for (const key of player.hand) {
    const spell = SPELLS[key];
    const costLabel =
      spell.cost < 0 ? `+${Math.abs(spell.cost)}` : `-${spell.cost}`;
    const hasLimit = typeof spell.limit === "number";
    const label = hasLimit
      ? `${spell.name} (${costLabel}) [${player.usesLeft[key]}]`
      : `${spell.name} (${costLabel})`;

    const disabled = spell.cost > 0 && player.stamina < spell.cost;

    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`duel:act:${duelId}:${key}`)
        .setLabel(label)
        .setEmoji(spell.emoji)
        .setStyle(spell.style)
        .setDisabled(disabled)
    );
  }

  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`duel:act:${duelId}:protego`)
      .setLabel("เกราะเวท (+25)")
      .setEmoji("🛡️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`duel:act:${duelId}:surrender`)
      .setLabel("ยอมแพ้")
      .setEmoji("🏳️")
      .setStyle(ButtonStyle.Secondary)
  );

  return row;
}

// แถว 2: น้ำยาจากร้านค้า (กดใช้ฟรี ไม่เสียเทิร์น)
function buildPotionRow(player, duelId, inv) {
  const buttons = [];

  if ((inv.pepperup || 0) > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:item:${duelId}:pepperup`)
        .setLabel(`น้ำยาชูกำลัง +40 แรง [${inv.pepperup}]`)
        .setEmoji("🧪")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(player.stamina >= player.maxStamina)
    );
  }
  const maxHp = player.maxHp || 100;
  if ((inv.episkey_kit || 0) > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:item:${duelId}:episkey_kit`)
        .setLabel(`ฟื้นฟู +30 [${inv.episkey_kit}]`)
        .setEmoji("💚")
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.hp >= maxHp)
    );
  }
  if ((inv.heal_elixir || 0) > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:item:${duelId}:heal_elixir`)
        .setLabel(`ฟื้นฟู +100 [${inv.heal_elixir}]`)
        .setEmoji("❤️")
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.hp >= maxHp)
    );
  }
  if ((inv.mana_elixir || 0) > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:item:${duelId}:mana_elixir`)
        .setLabel(`น้ำยามานา +100 [${inv.mana_elixir}]`)
        .setEmoji("💧")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(player.stamina >= player.maxStamina)
    );
  }
  if ((inv.felix_felicis || 0) > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:item:${duelId}:felix_felicis`)
        .setLabel(`น้ำยานำโชค คริ 100% [${inv.felix_felicis}]`)
        .setEmoji("🍀")
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.luckyCrit)
    );
  }

  return buttons.length > 0 ? new ActionRowBuilder().addComponents(buttons) : null;
}

// แถว 3: ม้วนคาถาต้องห้ามจากร้านค้า (ร่ายได้ทันทีแม้มือสุ่มไม่ได้)
function buildScrollRow(player, duelId, inv) {
  const scrollKeys = [
    "sectum_scroll",
    "crucio_scroll",
    "imperio_scroll",
    "avada_scroll",
  ];
  const buttons = [];

  for (const scrollKey of scrollKeys) {
    const qty = inv[scrollKey] || 0;
    if (qty <= 0) continue;

    const item = SHOP_ITEMS[scrollKey];
    const spell = SPELLS[item.spellKey];
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`duel:scroll:${duelId}:${scrollKey}`)
        .setLabel(`ม้วน ${spell.name} (-${spell.cost}) [${qty}]`)
        .setEmoji("📜")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(player.stamina < spell.cost)
    );
  }

  return buttons.length > 0 ? new ActionRowBuilder().addComponents(buttons) : null;
}

function buildDuelComponents(player, duelId) {
  const economy = loadEconomy();
  const user = getEconomyUser(economy, player.id);
  const inv = user.inventory || {};

  const rows = [buildHandRow(player, duelId)];

  // แถวสกิลประจำตัว PvP (Signature Skill — 1 ครั้ง/แมตช์)
  const sig = player.sigSkill ? SKILLS[player.sigSkill] : null;
  if (sig && !player.sigUsed) {
    const costLabel =
      sig.pvpCost < 0 ? `+${Math.abs(sig.pvpCost)}` : `-${sig.pvpCost}`;
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`duel:sig:${duelId}`)
          .setLabel(`⭐ สกิลประจำตัว: ${sig.name} (${costLabel}) [1]`)
          .setEmoji(sig.emoji)
          .setStyle(ButtonStyle.Primary)
          .setDisabled(sig.pvpCost > 0 && player.stamina < sig.pvpCost)
      )
    );
  }

  const potionRow = buildPotionRow(player, duelId, inv);
  if (potionRow) rows.push(potionRow);
  const scrollRow = buildScrollRow(player, duelId, inv);
  if (scrollRow) rows.push(scrollRow);

  return rows;
}

// ===== เอฟเฟกต์สกิลประจำตัว PvP (ใช้ร่วมกันทั้ง 1v1 และแข่งทีม) =====
function executeSignatureSpellInPvp(skillKey, attacker, defender, logs) {
  const sig = SKILLS[skillKey];
  if (!sig || sig.dungeonOnly) return;

  const actorTag = getActorTag(attacker);
  const targetTag = getTargetTag(defender);
  const maxHp = attacker.maxHp || 100;

  if (sig.pvpCost > 0) {
    attacker.stamina = Math.max(0, attacker.stamina - sig.pvpCost);
  } else {
    attacker.stamina = Math.min(
      attacker.maxStamina,
      attacker.stamina + Math.abs(sig.pvpCost)
    );
  }

  // คาถาที่เรียนมามีโอกาสร่ายพลาดน้อยและยิ่งเลเวลสูงยิ่งแม่น (เกราะ/ฮีล และน้ำยานำโชคไม่พลาด 100%)
  const advLevel = attacker.advLevel || 1;
  const sigMissChance = getSkillMiscastChance(skillKey, advLevel);
  if (
    sigMissChance > 0 &&
    !attacker.luckyCrit &&
    Math.random() < sigMissChance
  ) {
    logs.push(
      `💨 ⭐ ${actorTag} ร่ายสกิลประจำตัว **${sig.name}** พลาด! *(ไม้พ่นควันฟู่ — โอกาสพลาด ${formatMiscastPct(sigMissChance)} ที่ Lv.${advLevel})*`
    );
    return;
  }

  if (skillKey === "shield") {
    attacker.shield = true;
    logs.push(
      `⭐🛡️ ${actorTag} ใช้สกิลประจำตัว **เกราะเวท** (ลดดาเมจ 50% + ฟื้นแรง +30)`
    );
    return;
  }
  if (skillKey === "mana_surge") {
    logs.push(
      `⭐💠 ${actorTag} ใช้สกิลประจำตัว **ธารามานา** ฟื้นแรงเวทเต็มพิกัด **+100**!`
    );
    return;
  }
  if (skillKey === "heal") {
    const healed = Math.min(maxHp - attacker.hp, 25);
    attacker.hp = Math.min(maxHp, attacker.hp + 25);
    logs.push(
      `⭐💚 ${actorTag} ใช้สกิลประจำตัว **ฟื้นฟูบาดแผล** ฮีลเลือด **+${healed}**!`
    );
    return;
  }
  if (skillKey === "patronum") {
    attacker.burn = 0;
    attacker.bleed = 0;
    attacker.weaken = 0;
    attacker.confuse = 0;
    const healed = Math.min(maxHp - attacker.hp, 15);
    attacker.hp = Math.min(maxHp, attacker.hp + 15);
    logs.push(
      `⭐🦌 ${actorTag} ใช้สกิลประจำตัว **คาถาผู้พิทักษ์** ล้างดีบัฟ + ฮีล **+${healed}** + ฟื้นแรง +20!`
    );
    return;
  }
  if (skillKey === "party_heal") {
    attacker.burn = 0;
    attacker.bleed = 0;
    const healed = Math.min(maxHp - attacker.hp, 32);
    attacker.hp = Math.min(maxHp, attacker.hp + 32);
    logs.push(
      `⭐✨ ${actorTag} ใช้สกิลประจำตัว **แสงฟื้นฟูหมู่** ล้างไฟไหม้/เลือดออก + ฮีลเลือด **+${healed}**!`
    );
    return;
  }
  if (skillKey === "party_shield") {
    attacker.shield = true;
    const healed = Math.min(maxHp - attacker.hp, 15);
    attacker.hp = Math.min(maxHp, attacker.hp + 15);
    attacker.stamina = Math.min(attacker.maxStamina, attacker.stamina + 15);
    logs.push(
      `⭐🏰 ${actorTag} ใช้สกิลประจำตัว **ม่านพลังฮอกวอตส์** กางเกราะ -50% + ฮีล **+${healed}** + ฟื้นแรง +15!`
    );
    return;
  }

  if (skillKey === "slash") {
    const r = applyDamage(defender, randInt(18, 24), {
      pierce: "full",
      attacker,
    });
    defender.bleed = Math.max(defender.bleed, 2);
    logs.push(
      `⭐🗡️ ${actorTag} ใช้สกิลประจำตัว **เฉือนคมมีด** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + เลือดออก 2 เทิร์น!`
    );
    return;
  }
  if (skillKey === "heavy") {
    const r = applyDamage(defender, randInt(16, 22), { attacker });
    defender.burn = Math.max(defender.burn, 2);
    logs.push(
      `⭐🔥 ${actorTag} ใช้สกิลประจำตัว **เพลิงผลาญ** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + ไฟไหม้!`
    );
    return;
  }
  if (skillKey === "freeze") {
    const r = applyDamage(defender, randInt(12, 18), { attacker });
    const froze = Math.random() < 0.55;
    if (froze) defender.stun = 1;
    logs.push(
      `⭐🧊 ${actorTag} ใช้สกิลประจำตัว **แช่แข็งตัว** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}${froze ? " ❄️ **แช่แข็งข้ามเทิร์น!**" : ""}`
    );
    return;
  }
  if (skillKey === "confundo") {
    const r = applyDamage(defender, randInt(10, 15), { attacker });
    defender.confuse = 1;
    logs.push(
      `⭐🌀 ${actorTag} ใช้สกิลประจำตัว **คาถางงงวย** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + ติดสับสน!`
    );
    return;
  }
  if (skillKey === "lightning") {
    const prevCrit = attacker.wandCrit;
    attacker.wandCrit = (prevCrit || 0) + 0.35;
    const r = applyDamage(defender, randInt(22, 30), { attacker });
    attacker.wandCrit = prevCrit;
    logs.push(
      `⭐⚡ ${actorTag} ใช้สกิลประจำตัว **พายุสายฟ้า** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}!`
    );
    return;
  }
  if (skillKey === "bombarda") {
    const r = applyDamage(defender, randInt(34, 44), { attacker });
    logs.push(
      `⭐💣 ${actorTag} ใช้สกิลประจำตัว **ระเบิดกัมปนาท** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}!`
    );
    return;
  }
  if (skillKey === "basilisk_venom") {
    const r = applyDamage(defender, randInt(16, 22), { attacker });
    defender.bleed = Math.max(defender.bleed, 2);
    logs.push(
      `⭐🐍 ${actorTag} ใช้สกิลประจำตัว **พิษบาซิลิสก์** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + พิษกัดกร่อน 2 เทิร์น!`
    );
    return;
  }
  if (skillKey === "life_drain") {
    const r = applyDamage(defender, randInt(24, 32), { attacker });
    const drain = Math.max(8, Math.round(r.dmg * 0.5));
    const healed = Math.min(maxHp - attacker.hp, drain);
    attacker.hp = Math.min(maxHp, attacker.hp + drain);
    logs.push(
      `⭐🩸 ${actorTag} ใช้สกิลประจำตัว **ดูดพลังชีวิต** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + ดูดเลือด **+${healed}**!`
    );
    return;
  }
  if (skillKey === "fiendfyre") {
    const r = applyDamage(defender, randInt(36, 46), {
      pierce: "full",
      attacker,
    });
    defender.burn = Math.max(defender.burn, 2);
    logs.push(
      `⭐☄️ ${actorTag} ใช้สกิลประจำตัว **เพลิงปีศาจ Fiendfyre** ใส่ ${targetTag} ทะลุเกราะ **${r.dmg}**${r.note} + ไฟไหม้!`
    );
    return;
  }
  if (skillKey === "reducto") {
    const r = applyDamage(defender, randInt(20, 28), {
      pierce: "full",
      attacker,
    });
    logs.push(
      `⭐💥 ${actorTag} ใช้สกิลประจำตัว **คาถาทำลายล้าง** ใส่ ${targetTag} เจาะเกราะ **${r.dmg}**${r.note}!`
    );
    return;
  }
  if (skillKey === "confringo") {
    const r = applyDamage(defender, randInt(30, 40), { attacker });
    defender.burn = Math.max(defender.burn, 2);
    defender.weaken = Math.max(defender.weaken, 1);
    logs.push(
      `⭐🌋 ${actorTag} ใช้สกิลประจำตัว **เพลิงระเบิด** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + ไฟไหม้ & อ่อนแรง!`
    );
    return;
  }
  if (skillKey === "meteor_hex") {
    const r = applyDamage(defender, randInt(40, 50), { attacker });
    logs.push(
      `⭐🌠 ${actorTag} ใช้สกิลประจำตัว **อุกกาบาตเวท** ถล่ม ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}!!`
    );
    return;
  }
  if (skillKey === "incarcerous") {
    const r = applyDamage(defender, randInt(16, 22), { attacker });
    defender.weaken = Math.max(defender.weaken, 2);
    defender.bleed = Math.max(defender.bleed, 2);
    logs.push(
      `⭐⛓️ ${actorTag} ใช้สกิลประจำตัว **โซ่ตรวนเวท** มัด ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + อ่อนแรง & เลือดออก!`
    );
    return;
  }
  if (skillKey === "time_freeze") {
    const r = applyDamage(defender, randInt(18, 24), { attacker });
    const froze = Math.random() < 0.75;
    if (froze) defender.stun = 1;
    logs.push(
      `⭐⏳ ${actorTag} ใช้สกิลประจำตัว **หยุดเวลา** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}${froze ? " ❄️ **หยุดเวลาข้ามเทิร์น!**" : ""}`
    );
    return;
  }
  if (skillKey === "phoenix_song") {
    attacker.burn = 0;
    attacker.bleed = 0;
    attacker.weaken = 0;
    attacker.confuse = 0;
    const healed = Math.min(maxHp - attacker.hp, 35);
    attacker.hp = Math.min(maxHp, attacker.hp + 35);
    attacker.shield = true;
    attacker.luckyCrit = true;
    logs.push(
      `⭐🐦 ${actorTag} ใช้สกิลประจำตัว **บทเพลงฟีนิกซ์** ล้างดีบัฟ + ฮีล **+${healed}** + กางเกราะ + คริ 100% รอบหน้า!`
    );
    return;
  }
  if (skillKey === "dark_bolt") {
    const r = applyDamage(defender, randInt(18, 25), { attacker });
    logs.push(
      `⭐🌑 ${actorTag} ใช้สกิลประจำตัว **ศรความมืด** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note}!`
    );
    return;
  }
  if (skillKey === "curse_weak") {
    const r = applyDamage(defender, randInt(16, 22), { attacker });
    defender.weaken = Math.max(defender.weaken, 2);
    defender.burn = Math.max(defender.burn, 2);
    logs.push(
      `⭐🕸️ ${actorTag} ใช้สกิลประจำตัว **คำสาปกัดกร่อน** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + อ่อนแรง & ไฟไหม้!`
    );
    return;
  }
  if (skillKey === "crucio_mastery") {
    const r = applyDamage(defender, randInt(38, 48), {
      pierce: "full",
      attacker,
    });
    defender.bleed = Math.max(defender.bleed, 2);
    logs.push(
      `⭐💀 ${actorTag} ใช้สกิลประจำตัว **กรีดแทงขั้นสุด** ใส่ ${targetTag} ทะลุเกราะ **${r.dmg}**${r.note} + เลือดออก!`
    );
    return;
  }
  if (skillKey === "avada_mastery") {
    const r = applyDamage(defender, randInt(46, 56), {
      pierce: "full",
      attacker,
    });
    logs.push(
      `⭐☠️ ${actorTag} ใช้สกิลประจำตัว **คำสาปพิฆาตต้องห้าม** ใส่ ${targetTag} ทะลุเกราะ **${r.dmg}**${r.note}!!`
    );
    return;
  }
  if (skillKey === "celestial_bolt") {
    const r = applyDamage(defender, randInt(52, 66), {
      pierce: "full",
      attacker,
    });
    logs.push(
      `⭐⚡ ${actorTag} อัญเชิญ **อัสนีบาตทลายสวรรค์** ฟาด ${targetTag} เจาะเกราะ **${r.dmg}**${r.note}!!`
    );
    return;
  }
  if (skillKey === "abyss_rend") {
    const r = applyDamage(defender, randInt(56, 70), {
      pierce: "full",
      attacker,
    });
    const rawDrain = Math.max(8, Math.round(r.dmg * 0.35));
    const antiCut = defender?.antiHeal > 0 ? 1 - defender.antiHeal : 1;
    const drain = Math.max(1, Math.round(rawDrain * antiCut));
    const healed = Math.min(maxHp - attacker.hp, drain);
    attacker.hp = Math.min(maxHp, attacker.hp + drain);
    logs.push(
      `⭐🩸 ${actorTag} ปลดปล่อย **คำสาปสูบวิญญาณอเวจี** ใส่ ${targetTag} ทะลุเกราะ **${r.dmg}**${r.note} + ดูดเลือด **+${healed}**!`
    );
    return;
  }
  if (skillKey === "phoenix_nova") {
    const r = applyDamage(defender, randInt(36, 46), { attacker });
    defender.burn = Math.max(defender.burn, 2);
    const antiCut = defender?.antiHeal > 0 ? 1 - defender.antiHeal : 1;
    const healAmt = Math.max(1, Math.round(30 * antiCut));
    const healed = Math.min(maxHp - attacker.hp, healAmt);
    attacker.hp = Math.min(maxHp, attacker.hp + healAmt);
    attacker.shield = true;
    logs.push(
      `⭐🌞 ${actorTag} ปลดปล่อย **สุริยันพิพากษาฟีนิกซ์** เผา ${targetTag} **${r.dmg}**${r.note} + ฮีล **+${healed}** + กางเกราะ!`
    );
    return;
  }
  if (skillKey === "silencio_maxima") {
    const r = applyDamage(defender, randInt(28, 36), { attacker });
    defender.weaken = Math.max(defender.weaken, 2);
    defender.stamina = Math.max(0, defender.stamina - 25);
    logs.push(
      `⭐🔇 ${actorTag} ร่าย **ปิดผนึกอาคมสูงสุด** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} + อ่อนแรง 2 ตา + สูบแรง -25!`
    );
    return;
  }
  if (skillKey === "chrono_lock") {
    const r = applyDamage(defender, randInt(32, 42), { attacker });
    defender.stun = 1;
    logs.push(
      `⭐⛓️ ${actorTag} ร่าย **ตรึงกาลอเวจี** ใส่ ${targetTag} ทำดาเมจ **${r.dmg}**${r.note} ❄️ **หยุดนิ่งข้ามเทิร์น 100%!**`
    );
    return;
  }
}

function applyDamage(
  target,
  rawDmg,
  { pierce = "none", attacker = null, allowCrit = true } = {}
) {
  let dmg = rawDmg + (attacker ? attacker.wandDmg : 0);
  if (attacker && attacker.dmgMult > 1.01) {
    dmg = Math.round(dmg * attacker.dmgMult);
  }
  let critNote = "";

  const critRate = 0.15 + (attacker ? attacker.wandCrit : 0);
  if (
    allowCrit &&
    ((attacker && attacker.luckyCrit) || Math.random() < critRate)
  ) {
    if (attacker && attacker.luckyCrit) {
      attacker.luckyCrit = false;
      critNote = " **🍀 คริติคอลนำโชค!**";
    } else {
      critNote = " **💥 คริติคอล!**";
    }
    dmg = Math.round(dmg * 1.5);
  }

  if (attacker && attacker.weaken > 0) {
    dmg = Math.round(dmg * 0.7);
  }

  const effectivePierce =
    attacker?.armorPierce && pierce !== "full" ? "full" : pierce;

  let shieldNote = "";
  if (target.shield) {
    target.shield = false;
    if (effectivePierce === "full") {
      shieldNote = " *(ทะลุเกราะ!)*";
    } else if (effectivePierce === "half") {
      dmg = Math.round(dmg * 0.75);
      shieldNote = " *(เจาะเกราะได้บางส่วน)*";
    } else {
      dmg = Math.round(dmg * 0.5);
      shieldNote = " *(ติดเกราะ ลดดาเมจ 50%)*";
    }
  }

  if (target.armorReduce > 0 && effectivePierce !== "full") {
    dmg = Math.max(1, Math.round(dmg * (1 - target.armorReduce)));
  }

  target.hp = Math.max(0, target.hp - dmg);

  let lsNote = "";
  if (attacker && attacker.lifesteal > 0 && dmg > 0 && attacker.hp > 0) {
    const antiCut = target?.antiHeal > 0 ? 1 - target.antiHeal : 1;
    const ls = Math.max(1, Math.round(dmg * attacker.lifesteal * antiCut));
    const maxHp = attacker.maxHp || 100;
    const actual = Math.min(maxHp - attacker.hp, ls);
    attacker.hp = Math.min(maxHp, attacker.hp + ls);
    if (actual > 0) lsNote = ` *(🩸ดูดเลือด +${actual})*`;
  }
  if (attacker && attacker.mpRegen > 0 && attacker.maxStamina) {
    attacker.stamina = Math.min(attacker.maxStamina, attacker.stamina + attacker.mpRegen);
  }

  return { dmg, shieldNote, critNote, note: `${critNote}${shieldNote}${lsNote}` };
}

function applyDotOnTurnStart(player) {
  const logs = [];
  const tag = getTargetTag(player);
  if (player.burn > 0) {
    player.hp = Math.max(0, player.hp - 7);
    player.burn -= 1;
    logs.push(`🔥 ${tag} โดนไฟไหม้ **-7 เลือด**`);
  }
  if (player.bleed > 0) {
    player.hp = Math.max(0, player.hp - 10);
    player.bleed -= 1;
    logs.push(`🩸 ${tag} เสียเลือด **-10 เลือด**`);
  }
  return logs;
}

function endDuel(duelId) {
  const duel = activeDuels.get(duelId);
  if (!duel) return;
  if (duel.turnTimer) clearTimeout(duel.turnTimer);
  activeDuels.delete(duelId);
}

function pickAutoSpell(player) {
  const playable = player.hand.filter((key) => {
    const spell = SPELLS[key];
    if (!spell) return false;
    if (spell.cost > 0 && player.stamina < spell.cost) return false;
    if (typeof spell.limit === "number" && player.usesLeft[key] <= 0) {
      return false;
    }
    return true;
  });

  if (playable.length > 0) {
    return playable[randInt(0, playable.length - 1)];
  }
  return "protego";
}

function resetTurnTimeout(duelId, msg) {
  const duel = activeDuels.get(duelId);
  if (!duel) return;
  if (duel.turnTimer) clearTimeout(duel.turnTimer);

  duel.turnToken = (duel.turnToken || 0) + 1;
  duel.message = msg;
  const expectedToken = duel.turnToken;

  duel.turnTimer = setTimeout(async () => {
    const currentDuel = activeDuels.get(duelId);
    if (
      !currentDuel ||
      currentDuel.busy ||
      currentDuel.turnToken !== expectedToken
    ) {
      return;
    }

    currentDuel.busy = true;
    try {
      const attacker =
        currentDuel.turn === currentDuel.p1.id
          ? currentDuel.p1
          : currentDuel.p2;
      const defender =
        currentDuel.turn === currentDuel.p1.id
          ? currentDuel.p2
          : currentDuel.p1;

      attacker.missedTurns += 1;

      // ถ้าไม่เลือกครบ 2 ตาติด -> จบแมตช์ทันที ให้คนเลือดเยอะกว่าชนะ
      if (attacker.missedTurns >= MAX_MISSED_TURNS) {
        let winner;
        let loser;
        let reason;

        if (currentDuel.p1.hp > currentDuel.p2.hp) {
          winner = currentDuel.p1;
          loser = currentDuel.p2;
          reason = `ตัดสินจากเลือดที่เหลือ (${winner.name} **${winner.hp} เลือด** vs ${loser.name} **${loser.hp} เลือด**)`;
        } else if (currentDuel.p2.hp > currentDuel.p1.hp) {
          winner = currentDuel.p2;
          loser = currentDuel.p1;
          reason = `ตัดสินจากเลือดที่เหลือ (${winner.name} **${winner.hp} เลือด** vs ${loser.name} **${loser.hp} เลือด**)`;
        } else {
          winner = defender;
          loser = attacker;
          reason = `เลือดเท่ากัน (**${winner.hp} vs ${loser.hp}**) แต่ <@${attacker.id}> ไม่กดครบ ${MAX_MISSED_TURNS} ตา จึงให้ <@${winner.id}> ชนะ`;
        }

        const summary =
          `⌛ <@${attacker.id}> ไม่เลือกคาถาครบ **${MAX_MISSED_TURNS} ตาติดต่อกัน!**\n` +
          `⚖️ ${reason}`;

        await finishMatch(
          (payload) => msg.edit(payload),
          duelId,
          winner,
          loser,
          summary
        );
        return;
      }

      // ถ้าหมดเวลา 6 วิ (ยังไม่ครบ 2 ตา) -> ระบบสุ่มเลือกคาถาที่ร่ายได้ให้แทนอัตโนมัติ
      const autoKey = pickAutoSpell(attacker);
      const autoSpell = SPELLS[autoKey];
      const autoNotice = `⏱️ หมดเวลา! สุ่มใช้ **${autoSpell.name}** แทน <@${attacker.id}> *(ไม่กด ${attacker.missedTurns}/${MAX_MISSED_TURNS})*`;

      await resolveSpellTurn(
        (payload) => msg.edit(payload),
        duelId,
        currentDuel,
        attacker,
        defender,
        autoKey,
        autoSpell,
        { autoNotice }
      );
    } catch (err) {
      console.error("[PvP Turn Timeout Error]", err.message);
      endDuel(duelId);
    } finally {
      const stillActive = activeDuels.get(duelId);
      if (stillActive) stillActive.busy = false;
    }
  }, TURN_TIMEOUT_MS);
  duel.turnTimer.unref?.();
}

function resetPendingTimeout(duelId, msg) {
  const timer = setTimeout(async () => {
    const pending = pendingDuels.get(duelId);
    if (!pending) return;
    pendingDuels.delete(duelId);
    try {
      await msg.edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("⌛ คำท้าประลองหมดเวลา")
            .setDescription("ไม่มีใครกล้ารับคำท้าภายใน 60 วินาทีเลยว่ะ")
            .setColor(0x95a5a6),
        ],
        components: [],
      });
    } catch {}
    notifyPvpEnded(msg.channelId);
  }, PENDING_TIMEOUT_MS);
  timer.unref?.();
  return timer;
}

async function finishMatch(updateUI, duelId, winner, loser, summaryLog) {
  const duel = activeDuels.get(duelId);
  const channelId = duel?.message?.channelId || null;
  const guildId = duel?.message?.guildId || null;
  const discordClient = duel?.message?.client || null;
  const result = recordDuelResult(winner.id, loser.id);
  endDuel(duelId);

  const severity = Math.random() < 0.25 ? "medium" : "light";
  const hospRes = await sendToHospital(discordClient, [loser.id], {
    severity,
    reason: `พ่ายแพ้การประลองเวท 1v1 ให้กับ ${winner.name}`,
    guildId,
  });

  const hospWhere = formatChannelRefForGuild(
    discordClient,
    getHospitalChannelId(),
    guildId,
    "ห้องพยาบาล"
  );
  const potNote =
    hospRes.tier.potionCost > 0
      ? ` หรือใช้ 🧪 น้ำยาฟื้นฟู ${hospRes.tier.potionCost} ขวดฟรี!`
      : "";

  await updateUI({
    embeds: [
      new EmbedBuilder()
        .setTitle(`🏆 จบการประลอง! ${winner.name} เป็นฝ่ายชนะ!`)
        .setDescription(
          `${summaryLog}\n\n` +
            `💰 ผู้ชนะ <@${winner.id}> รับรางวัล: **+${WIN_REWARD} G** (ยอดรวม **${result.winner.galleons} G**)\n` +
            `💸 ผู้แพ้ <@${loser.id}> เสียเงิน: **-${result.loser.lostGalleons} G** (คงเหลือ **${result.loser.galleons} G**)\n` +
            `${hospRes.tier.emoji} <@${loser.id}> **${hospRes.tier.label}** ถูกหามส่ง${hospWhere} พักฟื้น **${hospRes.minutes} นาที** *(รักษาด่วน ${hospRes.healCost} G${potNote})*\n` +
            `📊 สถิติผู้ชนะ: ชนะ **${result.winner.wins}** | แพ้ **${result.winner.losses}** | 🔥 Streak: **${result.winner.streak}**`
        )
        .setColor(0xf1c40f),
    ],
    components: [],
  });
  notifyPvpEnded(channelId);
}

function executeSpellEffect(
  action,
  spell,
  attacker,
  defender,
  logs,
  { fromScroll = false } = {}
) {
  // หักหรือฟื้น Stamina (ไม่เกิน maxStamina ตามหนี้)
  if (spell.cost > 0) {
    attacker.stamina = Math.max(0, attacker.stamina - spell.cost);
  } else {
    attacker.stamina = Math.min(
      attacker.maxStamina,
      attacker.stamina + Math.abs(spell.cost)
    );
  }

  if (!fromScroll && typeof spell.limit === "number") {
    attacker.usesLeft[action] -= 1;
  }

  const scrollPrefix = fromScroll ? "📜 *(ม้วนคาถา)* " : "";
  const atkTag = getActorTag(attacker);
  const defTag = getTargetTag(defender);
  const atkMaxHp = attacker.maxHp || 100;
  const defMaxHp = defender.maxHp || 100;

  // เช็กสถานะสับสน
  let confusedFail = false;
  if (attacker.confuse > 0) {
    attacker.confuse -= 1;
    if (Math.random() < 0.5) {
      confusedFail = true;
      const selfDmg = randInt(8, 14);
      attacker.hp = Math.max(0, attacker.hp - selfDmg);
      logs.push(
        `🌀 ${scrollPrefix}${atkTag} สับสน! ร่าย **${spell.name}** พลาดโดนฝั่งตัวเอง **-${selfDmg} เลือด**`
      );
    }
  }

  // ม้วนคาถาใช้ครั้งเดียวมีโอกาสร่ายพลาดเริ่ม 22% (ลดลงตามเลเวลนักผจญภัย ต่ำสุด 10% • น้ำยานำโชคไม่พลาด 100%)
  let scrollMiscast = false;
  const advLevel = attacker.advLevel || 1;
  const scrollMissChance = getScrollMiscastChance(advLevel);
  if (
    !confusedFail &&
    fromScroll &&
    !attacker.luckyCrit &&
    Math.random() < scrollMissChance
  ) {
    scrollMiscast = true;
    logs.push(
      `💨 ${scrollPrefix}${atkTag} อ่านม้วน **${spell.name}** เพี้ยน! ม้วนไหม้เป็นควันฟู่ — **ร่ายพลาด!** *(โอกาสพลาดม้วน ${formatMiscastPct(scrollMissChance)} ที่ Lv.${advLevel})*`
    );
  }

  if (!confusedFail && !scrollMiscast) {
    switch (action) {
      case "expelliarmus": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        let extra = "";
        if (Math.random() < 0.35) {
          defender.weaken = 1;
          extra = " + **อ่อนแรง**!";
        }
        logs.push(
          `⚡ ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}${extra}`
        );
        break;
      }
      case "diffindo": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { pierce: "half", attacker }
        );
        logs.push(
          `🗡️ ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}`
        );
        break;
      }
      case "incendio": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        defender.burn = 2;
        logs.push(
          `🔥 ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote} + **ไฟไหม้ 2 เทิร์น**`
        );
        break;
      }
      case "stupefy": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        logs.push(
          `💥 ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}`
        );
        break;
      }
      case "bombarda": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        logs.push(
          `💣 ${atkTag} ใช้ **${spell.name}** ระเบิดใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}`
        );
        break;
      }
      case "protego": {
        attacker.shield = true;
        logs.push(
          `🛡️ ${atkTag} กาง **${spell.name}** (ลดดาเมจ 50% + แรง +25)`
        );
        break;
      }
      case "episkey": {
        const heal = randInt(18, 25);
        attacker.hp = Math.min(atkMaxHp, attacker.hp + heal);
        logs.push(`💚 ${atkTag} ใช้ **${spell.name}** ฟื้นเลือด **+${heal}**`);
        break;
      }
      case "patronum": {
        attacker.burn = 0;
        attacker.bleed = 0;
        attacker.weaken = 0;
        attacker.stun = 0;
        attacker.confuse = 0;
        attacker.hp = Math.min(atkMaxHp, attacker.hp + 10);
        logs.push(
          `🦌 ${atkTag} เสก **${spell.name}** ล้างดีบัฟ + เลือด **+10** + แรง **+15**`
        );
        break;
      }
      case "petrificus": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        let extra = "";
        if (Math.random() < 0.45) {
          defender.stun = 1;
          extra = " + **แข็งค้าง 1 เทิร์น**!";
        }
        logs.push(
          `🧊 ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}${extra}`
        );
        break;
      }
      case "confundo": {
        defender.confuse = 1;
        logs.push(
          `🌀 ${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} *(โอกาส 50% ร่ายพลาด!)*`
        );
        break;
      }
      case "sectumsempra": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { attacker }
        );
        defender.bleed = 2;
        logs.push(
          `🩸 ${scrollPrefix}${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote} + **เลือดออก 2 เทิร์น**`
        );
        break;
      }
      case "crucio": {
        const { dmg, shieldNote, critNote } = applyDamage(
          defender,
          randInt(spell.minDmg, spell.maxDmg),
          { pierce: "full", attacker }
        );
        logs.push(
          `💀 ${scrollPrefix}${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${critNote}${shieldNote}`
        );
        break;
      }
      case "imperio": {
        const selfDmg = randInt(spell.minDmg, spell.maxDmg) + attacker.wandDmg;
        defender.hp = Math.max(0, defender.hp - selfDmg);
        logs.push(
          `🎭 ${scrollPrefix}${atkTag} ใช้ **${spell.name}** บังคับ ${defTag} ตีตัวเอง **-${selfDmg}**`
        );
        break;
      }
      case "avada": {
        if (defender.hp > defMaxHp * 0.5 && Math.random() < 0.25) {
          logs.push(
            `☠️ ${scrollPrefix}${atkTag} ใช้ **${spell.name}** ใส่ ${defTag}... **พลาดเป้า!**`
          );
        } else {
          const { dmg, shieldNote } = applyDamage(
            defender,
            randInt(spell.minDmg, spell.maxDmg),
            { pierce: "full", attacker, allowCrit: false }
          );
          logs.push(
            `☠️ ${scrollPrefix}${atkTag} ใช้ **${spell.name}** ใส่ ${defTag} **-${dmg}**${shieldNote}`
          );
        }
        break;
      }
    }
  }

  if (attacker.weaken > 0) attacker.weaken -= 1;
}

async function resolveSpellTurn(
  updateUI,
  duelId,
  duel,
  attacker,
  defender,
  action,
  spell,
  { fromScroll = false, autoNotice = "" } = {}
) {
  const logs = [];
  if (autoNotice) logs.push(autoNotice);

  executeSpellEffect(action, spell, attacker, defender, logs, { fromScroll });

  if (defender.hp <= 0) {
    await finishMatch(updateUI, duelId, attacker, defender, logs.join("\n"));
    return;
  }
  if (attacker.hp <= 0) {
    await finishMatch(updateUI, duelId, defender, attacker, logs.join("\n"));
    return;
  }

  // สลับเทิร์นไปยัง defender
  let nextPlayer = defender;
  if (defender.stun > 0) {
    defender.stun -= 1;
    logs.push(
      `🧊 <@${defender.id}> ยังแข็งค้างขยับไม่ได้! ข้ามเทิร์นกลับไปที่ <@${attacker.id}>`
    );
    nextPlayer = attacker;
  }

  // ดาเมจต่อเนื่องตอนเริ่มเทิร์น
  logs.push(...applyDotOnTurnStart(nextPlayer));
  // สุ่มอีเวนต์สนามประลอง
  const eventLog = rollTurnEvent(nextPlayer);
  if (eventLog) logs.push(eventLog);

  if (nextPlayer.hp <= 0) {
    const winner = nextPlayer.id === attacker.id ? defender : attacker;
    await finishMatch(updateUI, duelId, winner, nextPlayer, logs.join("\n"));
    return;
  }

  // สุ่มคาถาชุดใหม่ 3 ใบให้คนที่ถึงตา
  duel.round += 1;
  duel.turn = nextPlayer.id;
  drawRandomSpells(nextPlayer, 3);

  await updateUI({
    embeds: [buildDuelEmbed(duel, logs.join("\n"))],
    components: buildDuelComponents(nextPlayer, duelId),
  });
  resetTurnTimeout(duelId, duel.message);
}

// ===== เมนูปุ่มกดประจำห้องลานประลอง =====
function buildPvpPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle("⚡ ลานประลองเวทมนตร์")
    .setDescription(
      "กดปุ่มด้านล่างเพื่อท้าดวล 1v1, แข่งทีม 3v3, ศึกใหญ่ 5v5 หรือดูสถิติได้เลย!\n" +
        `• 💰 **1v1:** ชนะ **+${WIN_REWARD} G** / แพ้ **-${LOSE_PENALTY} G**\n` +
        `• 👥 **แข่งทีม (สูงสุด 3v3):** ชนะ **+300 G** / แพ้ **-${LOSE_PENALTY} G** ต่อคน\n` +
        "• 🔥 **ศึกใหญ่ 5v5:** ชนะ **+500 G** / แพ้ **-200 G** ต่อคน\n" +
        `• ⏱️ เวลาเลือกเทิร์นละ **${TURN_TIMEOUT_MS / 1000} วินาที** (ไม่กดสุ่มออกท่าให้ / ไม่กด **${MAX_MISSED_TURNS} ตาติด** ตัดสินจากเลือดทันที)\n\n` +
        "*(ถ้าเมนูเลื่อนขึ้นไปไกล พิมพ์ `!menu` เพื่อเรียกเมนูใหม่ด้านล่างได้)*"
    )
    .setColor(0x9b59b6);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("pvp:menu:open")
      .setLabel("เปิดลาน 1v1")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("pvp:menu:target")
      .setLabel("ท้า 1v1 เลือกคน")
      .setEmoji("🎯")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("team:menu:create:3")
      .setLabel("แข่งทีม (3v3)")
      .setEmoji("👥")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("team:menu:create:5")
      .setLabel("ศึกใหญ่ 5v5")
      .setEmoji("🔥")
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ / สลับไม้")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("skill:mybook")
      .setLabel("สกิลประจำตัว PvP")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("pvp:menu:stats")
      .setLabel("ดูสถิติ / ส่องเพื่อน")
      .setEmoji("📊")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

function buildStatsEmbed(targetUserId, targetName) {
  const pvpStats = loadPvpStats();
  const stats = getPvpUser(pvpStats, targetUserId);
  savePvpStats(pvpStats);

  const economy = loadEconomy();
  const eco = getEconomyUser(economy, targetUserId);
  saveEconomy(economy);

  const wandInfo = getWandEffectiveInfo(eco, eco.equippedWand);
  const maxSt = getMaxStamina(eco.debt) + wandInfo.bonusStamina;
  const bonusParts = [];
  if (wandInfo.totalDmg > 0) bonusParts.push(`ดาเมจ +${wandInfo.totalDmg}`);
  if (wandInfo.bonusCrit > 0) {
    bonusParts.push(`คริ +${Math.round(wandInfo.bonusCrit * 100)}%`);
  }
  if (wandInfo.bonusStamina > 0) {
    bonusParts.push(`แรงเริ่ม +${wandInfo.bonusStamina}`);
  }
  const wandBonusNote = bonusParts.length > 0 ? ` *(${bonusParts.join(" | ")})*` : "";

  return new EmbedBuilder()
    .setTitle(`📊 สถิติการประลองของ ${targetName}`)
    .setDescription(
      `🪄 ไม้ที่ถือ: **${wandInfo.displayName}**${wandBonusNote}\n` +
        `💰 เงิน: **${eco.galleons} G** | 🏦 หนี้: **${eco.debt}/${MAX_LOAN} G** | 💧 แรงเริ่มต้น: **${maxSt}**`
    )
    .addFields(
      { name: "ชนะ", value: `**${stats.wins}**`, inline: true },
      { name: "แพ้", value: `**${stats.losses}**`, inline: true },
      {
        name: "Win Streak",
        value: `🔥 **${stats.streak}** (สูงสุด ${stats.bestStreak})`,
        inline: true,
      }
    )
    .setColor(0x3498db);
}

async function createDuelChallenge({
  channel,
  replyMessage = null,
  challenger,
  challengerName,
  target = null,
}) {
  const challengerBusy = buildBusyReplyPayload(challenger.id);
  if (challengerBusy) {
    return {
      ok: false,
      error: challengerBusy.content,
      components: challengerBusy.components,
    };
  }
  if (target) {
    if (target.bot) {
      return { ok: false, error: "⚠️ ท้าบอทไม่ได้เพื่อน ไปหาคนจริงตีดิ๊" };
    }
    if (target.id === challenger.id) {
      return { ok: false, error: "⚠️ เหงาขนาดต้องท้าตัวเองตีเลยเหรอเพื่อน" };
    }
    const targetBusy = getPlayerBusyInfo(target.id);
    if (targetBusy) {
      return {
        ok: false,
        error: `⚠️ อีกฝ่ายกำลังติดอยู่ใน **${targetBusy.label}** รอคิวก่อนนะ`,
      };
    }
  }

  const duelId = generateMatchId();
  const embed = new EmbedBuilder()
    .setTitle("⚔️ คำท้าประลองเวท (1v1)!")
    .setDescription(
      target
        ? `<@${challenger.id}> ท้าประลอง <@${target.id}>! *(ชนะ **+${WIN_REWARD} G** | แพ้ **-${LOSE_PENALTY} G**)*\nรอ <@${target.id}> กดรับคำท้าภายใน **60 วินาที**`
        : `<@${challenger.id}> เปิดลานประลองแบบ **ใครก็ได้!** *(ชนะ **+${WIN_REWARD} G** | แพ้ **-${LOSE_PENALTY} G**)*\nกดปุ่มรับคำท้าด้านล่างภายใน **60 วินาที**`
    )
    .setColor(0xf1c40f);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`duel:accept:${duelId}`)
      .setLabel("รับคำท้า")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`duel:cancel:${duelId}`)
      .setLabel(target ? "ปฏิเสธ / ยกเลิก" : "ยกเลิกคำท้า")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
  );

  inFlightCreates.add(challenger.id);
  try {
    const msg = replyMessage
      ? await replyMessage.reply({ embeds: [embed], components: [row] })
      : await channel.send({
          content: target ? `<@${target.id}>` : undefined,
          embeds: [embed],
          components: [row],
        });

    const pendingTimer = resetPendingTimeout(duelId, msg);
    pendingDuels.set(duelId, {
      challengerId: challenger.id,
      challengerName,
      targetId: target ? target.id : null,
      timer: pendingTimer,
      message: msg,
    });

    return { ok: true, msg };
  } finally {
    inFlightCreates.delete(challenger.id);
  }
}

// ===== คำสั่ง !duel และ !stats / !stat =====
async function handleDuelCommand(message) {
  const content = message.content.trim();
  const cmd = content.split(/\s+/)[0]?.toLowerCase();

  if (cmd === "!stats" || cmd === "!stat") {
    const target = message.mentions.users.first() || message.author;
    const targetName =
      message.guild?.members?.cache?.get(target.id)?.displayName ||
      target.displayName ||
      target.username;

    return message.reply({
      embeds: [buildStatsEmbed(target.id, targetName)],
    });
  }

  if (cmd !== "!duel") return;

  const challenger = message.author;
  const challengerName =
    message.member?.displayName ||
    challenger.displayName ||
    challenger.username;
  const target = message.mentions.users.first() || null;

  const result = await createDuelChallenge({
    channel: message.channel,
    replyMessage: message,
    challenger,
    challengerName,
    target,
  });

  if (!result.ok) {
    return message.reply({
      content: result.error,
      components: result.components || [],
    });
  }
}

// ===== จัดการปุ่มกด & เมนูเลือกของลานประลองทั้งหมด =====
async function handleDuelInteraction(interaction) {
  // ปุ่มปลดล็อก / ยกเลิกคำท้าหรือห้องรอเก่าในคลิกเดียว
  if (interaction.isButton() && interaction.customId === "pvp:force_clear") {
    const cleared = await clearWaitingStateForUser(interaction.user.id);
    await interaction.update({
      content: cleared
        ? "✅ ยกเลิกคำท้า / ออกจากห้องรอเก่าให้เรียบร้อยแล้ว! กดเปิดลานใหม่ได้เลย"
        : "ℹ️ ตอนนี้มึงไม่ได้ติดห้องรอค้างแล้ว กดเปิดลานใหม่ได้เลยเพื่อน",
      components: [],
    });
    return true;
  }

  // ปุ่มบน PvP Panel (pvp:menu:...)
  if (interaction.isButton() && interaction.customId.startsWith("pvp:menu:")) {
    const action = interaction.customId.split(":")[2];
    const displayName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;

    if (action === "open") {
      const result = await createDuelChallenge({
        channel: interaction.channel,
        challenger: interaction.user,
        challengerName: displayName,
        target: null,
      });
      await interaction.reply({
        content: result.ok
          ? "⚔️ เปิดลานท้าประลองให้แล้วเพื่อน รอคนมากดรับคำท้าเลย!"
          : result.error,
        components: result.ok ? [] : result.components || [],
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (action === "target") {
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId("pvp:select_opponent")
          .setPlaceholder("เลือกคู่แข่งที่อยากท้าดวล...")
          .setMinValues(1)
          .setMaxValues(1)
      );
      await interaction.reply({
        content: "🎯 เลือกเพื่อนที่จะท้าประลองจากเมนูด้านล่างเลย:",
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (action === "stats") {
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId("pvp:select_stats_user")
          .setPlaceholder("เลือกเพื่อนเพื่อส่องสถิติคนอื่น...")
          .setMinValues(1)
          .setMaxValues(1)
      );
      await interaction.reply({
        embeds: [buildStatsEmbed(interaction.user.id, displayName)],
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
  }

  // เมนูเลือกคู่แข่ง / เลือกคนส่องสถิติ
  if (
    interaction.isUserSelectMenu() &&
    interaction.customId.startsWith("pvp:")
  ) {
    const target = interaction.users.first();
    if (!target) return false;

    if (interaction.customId === "pvp:select_opponent") {
      const challengerName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      const result = await createDuelChallenge({
        channel: interaction.channel,
        challenger: interaction.user,
        challengerName,
        target,
      });

      await interaction.update({
        content: result.ok
          ? `⚔️ ส่งคำท้าประลองไปหา <@${target.id}> เรียบร้อยแล้ว!`
          : result.error,
        components: result.ok ? [] : result.components || [],
      });
      return true;
    }

    if (interaction.customId === "pvp:select_stats_user") {
      const targetName =
        interaction.members.first()?.displayName ||
        target.displayName ||
        target.username;
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId("pvp:select_stats_user")
          .setPlaceholder("เลือกเพื่อนคนอื่นเพื่อส่องต่อ...")
          .setMinValues(1)
          .setMaxValues(1)
      );
      await interaction.update({
        embeds: [buildStatsEmbed(target.id, targetName)],
        components: [row],
      });
      return true;
    }
  }

  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("duel:")) return false;

  const parts = interaction.customId.split(":");
  const type = parts[1];
  const duelId = parts[2];

  if (type === "accept") {
    const pending = pendingDuels.get(duelId);
    if (!pending) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "คำท้านี้หมดเวลาหรือถูกยกเลิกไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id === pending.challengerId) {
      return interaction.reply({
        content: "กดรับคำท้าตัวเองไม่ได้ดิเพื่อน เหงาเกิ๊น",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (pending.targetId && interaction.user.id !== pending.targetId) {
      return interaction.reply({
        content: "เขาท้าคนอื่นไว้ อย่าเพิ่งเสียบแทนดิ๊เพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    const acceptorBusy = buildBusyReplyPayload(interaction.user.id);
    if (acceptorBusy) {
      return interaction.reply({
        ...acceptorBusy,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (pending.timer) clearTimeout(pending.timer);
    pendingDuels.delete(duelId);

    const p2Name =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    const p1 = createPlayer(pending.challengerId, pending.challengerName);
    const p2 = createPlayer(interaction.user.id, p2Name);

    // สุ่มคนเริ่มเทิร์นแรก
    const firstPlayer = Math.random() < 0.5 ? p1 : p2;
    drawRandomSpells(firstPlayer, 3);

    const duel = {
      p1,
      p2,
      turn: firstPlayer.id,
      round: 1,
      turnTimer: null,
      turnToken: 0,
      busy: false,
      message: interaction.message,
    };
    activeDuels.set(duelId, duel);

    try {
      await interaction.update({
        embeds: [
          buildDuelEmbed(
            duel,
            `🎲 สุ่มได้ <@${firstPlayer.id}> เริ่มเทิร์นแรก!`
          ),
        ],
        components: buildDuelComponents(firstPlayer, duelId),
      });
      resetTurnTimeout(duelId, interaction.message);
    } catch (err) {
      endDuel(duelId);
      throw err;
    }
    return true;
  }

  if (type === "cancel") {
    const pending = pendingDuels.get(duelId);
    if (!pending) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "คำท้านี้หมดเวลาไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    const isAllowed =
      interaction.user.id === pending.challengerId ||
      interaction.user.id === pending.targetId;
    if (!isAllowed) {
      return interaction.reply({
        content: "ไม่ได้มีชื่อในคำท้า จะมากดยกเลิกแทนเขาไม่ได้นะเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (pending.timer) clearTimeout(pending.timer);
    pendingDuels.delete(duelId);

    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle("❌ ยกเลิกคำท้าประลองแล้ว")
          .setDescription(`ดำเนินการโดย <@${interaction.user.id}>`)
          .setColor(0xe74c3c),
      ],
      components: [],
    });
    notifyPvpEnded(interaction.channelId);
    return true;
  }

  // ใช้ไอเทมน้ำยา (ไม่เสียเทิร์น)
  if (type === "item") {
    const itemKey = parts[3];
    const duel = activeDuels.get(duelId);
    if (!duel) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "แมตช์นี้จบไปแล้ว (หรือบอทเพิ่งรีสตาร์ตอัปเดต) กดเปิดลานใหม่ได้เลยเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id !== duel.turn) {
      return interaction.reply({
        content: "ใจเย็น ยังไม่ถึงเทิร์นของมึง!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (duel.busy) {
      return interaction.reply({
        content: "⏳ ระบบกำลังเดินเทิร์นอยู่ รอแป๊บเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    const player = duel.turn === duel.p1.id ? duel.p1 : duel.p2;
    const economy = loadEconomy();
    const user = getEconomyUser(economy, player.id);

    if (!user.inventory[itemKey] || user.inventory[itemKey] <= 0) {
      return interaction.reply({
        content: "ไม่มีไอเทมนี้ในกระเป๋าแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    let log = "";
    if (itemKey === "pepperup") {
      if (player.stamina >= player.maxStamina) {
        return interaction.reply({
          content: `แรงเต็มเพดาน (${player.maxStamina}) แล้ว จะกินเปลืองทำไม`,
          flags: MessageFlags.Ephemeral,
        });
      }
      player.stamina = Math.min(player.maxStamina, player.stamina + 40);
      log = `🧪 <@${player.id}> ดื่ม **น้ำยาชูกำลัง** ฟื้นแรง **+40**! *(ยังไม่จบเทิร์น ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "episkey_kit") {
      const maxHp = player.maxHp || 100;
      if (player.hp >= maxHp) {
        return interaction.reply({
          content: `เลือดเต็ม ${maxHp} แล้วเพื่อน เก็บไว้กินตอนใกล้ตุยเหอะ`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const healed = Math.min(maxHp - player.hp, 30);
      player.hp = Math.min(maxHp, player.hp + 30);
      log = `💚 <@${player.id}> ดื่ม **น้ำยาฟื้นฟู** ฟื้นเลือด **+${healed}**! *(ยังไม่จบเทิร์น ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "heal_elixir") {
      const maxHp = player.maxHp || 100;
      if (player.hp >= maxHp) {
        return interaction.reply({
          content: `เลือดเต็ม ${maxHp} แล้วเพื่อน เก็บไว้กินตอนใกล้ตุยเหอะ`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const healed = Math.min(maxHp - player.hp, 100);
      player.hp = Math.min(maxHp, player.hp + 100);
      log = `❤️ <@${player.id}> ดื่ม **น้ำยาฟื้นฟูขั้นสูง** ฟื้นเลือด **+${healed}**! *(ยังไม่จบเทิร์น ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "mana_elixir") {
      if (player.stamina >= player.maxStamina) {
        return interaction.reply({
          content: `แรง/มานาเต็มเพดาน (${player.maxStamina}) แล้ว จะกินเปลืองทำไม`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const gained = Math.min(player.maxStamina - player.stamina, 100);
      player.stamina = Math.min(player.maxStamina, player.stamina + 100);
      log = `💧 <@${player.id}> ดื่ม **น้ำยามานาบริสุทธิ์** ฟื้นแรง/มานา **+${gained}**! *(ยังไม่จบเทิร์น ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "felix_felicis") {
      if (player.luckyCrit) {
        return interaction.reply({
          content: "บัฟนำโชคเปิดอยู่แล้วเพื่อน กดโจมตีได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
      }
      player.luckyCrit = true;
      log = `🍀 <@${player.id}> ดื่ม **น้ำยานำโชค** โจมตีครั้งถัดไป **คริติคอล 100%**! *(ยังไม่จบเทิร์น ร่ายคาถาต่อได้เลย)*`;
    } else {
      return false;
    }

    if (duel.turnTimer) clearTimeout(duel.turnTimer);
    duel.turnToken += 1;
    duel.busy = true;
    duel.message = interaction.message;

    try {
      player.missedTurns = 0;
      user.inventory[itemKey] -= 1;
      if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
      saveEconomy(economy);

      await interaction.update({
        embeds: [buildDuelEmbed(duel, log)],
        components: buildDuelComponents(player, duelId),
      });
      resetTurnTimeout(duelId, interaction.message);
    } finally {
      if (activeDuels.has(duelId)) duel.busy = false;
    }
    return true;
  }

  // ใช้สกิลประจำตัว PvP (Signature Skill — 1 ครั้ง/แมตช์)
  if (type === "sig") {
    const duel = activeDuels.get(duelId);
    if (!duel) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "แมตช์นี้จบไปแล้ว กดเปิดลานใหม่ได้เลยเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id !== duel.turn) {
      return interaction.reply({
        content: "ใจเย็น ยังไม่ถึงเทิร์นของมึง!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (duel.busy) {
      return interaction.reply({
        content: "⏳ ระบบกำลังเดินเทิร์นอยู่ รอแป๊บเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    const attacker = duel.turn === duel.p1.id ? duel.p1 : duel.p2;
    const defender = duel.turn === duel.p1.id ? duel.p2 : duel.p1;
    const sig = attacker.sigSkill ? SKILLS[attacker.sigSkill] : null;
    if (!sig || attacker.sigUsed) {
      return interaction.reply({
        content: "❌ ใช้สกิลประจำตัวในแมตช์นี้ไปแล้วเพื่อน!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (sig.pvpCost > 0 && attacker.stamina < sig.pvpCost) {
      return interaction.reply({
        content: `แรงไม่พอใช้ **${sig.name}** (ต้องใช้ ${sig.pvpCost} แรง)`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (duel.turnTimer) clearTimeout(duel.turnTimer);
    duel.turnToken += 1;
    duel.busy = true;
    duel.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      attacker.sigUsed = true;
      const logs = [];
      executeSignatureSpellInPvp(attacker.sigSkill, attacker, defender, logs);

      if (defender.hp <= 0) {
        await finishMatch(
          (payload) => interaction.update(payload),
          duelId,
          attacker,
          defender,
          logs.join("\n")
        );
        return true;
      }

      if (defender.burn > 0) {
        defender.hp = Math.max(0, defender.hp - 7);
        defender.burn -= 1;
        logs.push(`🔥 <@${defender.id}> โดนไฟไหม้ **-7 เลือด**`);
      }
      if (defender.bleed > 0) {
        defender.hp = Math.max(0, defender.hp - 10);
        defender.bleed -= 1;
        logs.push(`🩸 <@${defender.id}> เสียเลือดต่อเนื่อง **-10 เลือด**`);
      }
      if (defender.hp <= 0) {
        await finishMatch(
          (payload) => interaction.update(payload),
          duelId,
          attacker,
          defender,
          logs.join("\n")
        );
        return true;
      }

      let nextPlayer = defender;
      if (defender.stun > 0) {
        defender.stun -= 1;
        logs.push(`🧊 <@${defender.id}> โดนแช่แข็ง! ข้ามเทิร์นทันที!`);
        nextPlayer = attacker;
      }
      duel.turn = nextPlayer.id;
      duel.turnCount += 1;
      drawRandomSpells(nextPlayer, 3);

      await interaction.update({
        embeds: [buildDuelEmbed(duel, logs.join("\n"))],
        components: buildDuelComponents(nextPlayer, duelId),
      });
      resetTurnTimeout(duelId, interaction.message);
    } finally {
      if (activeDuels.has(duelId)) duel.busy = false;
    }
    return true;
  }

  // ใช้ม้วนคาถาต้องห้ามจากกระเป๋า (จบเทิร์นเหมือนร่ายคาถาปกติ)
  if (type === "scroll") {
    const scrollKey = parts[3];
    const duel = activeDuels.get(duelId);
    if (!duel) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "แมตช์นี้จบไปแล้ว (หรือบอทเพิ่งรีสตาร์ตอัปเดต) กดเปิดลานใหม่ได้เลยเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id !== duel.turn) {
      return interaction.reply({
        content: "ใจเย็น ยังไม่ถึงเทิร์นของมึง!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (duel.busy) {
      return interaction.reply({
        content: "⏳ ระบบกำลังเดินเทิร์นอยู่ รอแป๊บเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    const item = SHOP_ITEMS[scrollKey];
    if (!item || item.type !== "scroll") return false;
    const spell = SPELLS[item.spellKey];
    if (!spell) return false;

    const attacker = duel.turn === duel.p1.id ? duel.p1 : duel.p2;
    const defender = duel.turn === duel.p1.id ? duel.p2 : duel.p1;

    if (attacker.stamina < spell.cost) {
      return interaction.reply({
        content: `แรงไม่พอร่ายม้วน **${spell.name}** (ต้องใช้ ${spell.cost} แรง)`,
        flags: MessageFlags.Ephemeral,
      });
    }

    const economy = loadEconomy();
    const user = getEconomyUser(economy, attacker.id);
    if (!user.inventory[scrollKey] || user.inventory[scrollKey] <= 0) {
      return interaction.reply({
        content: "ไม่มีม้วนคาถานี้ในกระเป๋าแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (duel.turnTimer) clearTimeout(duel.turnTimer);
    duel.turnToken += 1;
    duel.busy = true;
    duel.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      user.inventory[scrollKey] -= 1;
      if (user.inventory[scrollKey] <= 0) delete user.inventory[scrollKey];
      saveEconomy(economy);

      await resolveSpellTurn(
        (payload) => interaction.update(payload),
        duelId,
        duel,
        attacker,
        defender,
        item.spellKey,
        spell,
        { fromScroll: true }
      );
    } finally {
      if (activeDuels.has(duelId)) duel.busy = false;
    }
    return true;
  }

  // กดร่ายคาถาปกติ / เกราะเวท / ยอมแพ้
  if (type === "act") {
    const action = parts[3];
    const duel = activeDuels.get(duelId);
    if (!duel) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "แมตช์นี้จบไปแล้ว (หรือบอทเพิ่งรีสตาร์ตอัปเดต) กดเปิดลานใหม่ได้เลยเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id !== duel.turn) {
      return interaction.reply({
        content: "ใจเย็น ยังไม่ถึงเทิร์นของมึง!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (duel.busy) {
      return interaction.reply({
        content: "⏳ ระบบกำลังเดินเทิร์นอยู่ รอแป๊บเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    const attacker = duel.turn === duel.p1.id ? duel.p1 : duel.p2;
    const defender = duel.turn === duel.p1.id ? duel.p2 : duel.p1;

    if (action === "surrender") {
      if (duel.turnTimer) clearTimeout(duel.turnTimer);
      duel.turnToken += 1;
      duel.busy = true;
      await finishMatch(
        (payload) => interaction.update(payload),
        duelId,
        defender,
        attacker,
        `🏳️ <@${attacker.id}> กดยอมแพ้`
      );
      return true;
    }

    const spell = SPELLS[action];
    if (!spell) return false;

    if (action !== "protego" && !attacker.hand.includes(action)) {
      return interaction.reply({
        content: "คาถานี้ไม่ได้อยู่ในมือเทิร์นนี้เพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (spell.cost > 0 && attacker.stamina < spell.cost) {
      return interaction.reply({
        content: "แรงไม่พอแล้ว กด เกราะเวท (+25) ฟื้นแรงก่อนดิ๊",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (typeof spell.limit === "number" && attacker.usesLeft[action] <= 0) {
      return interaction.reply({
        content: "คาถานี้ใช้ครบโควตาของแมตช์นี้แล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (duel.turnTimer) clearTimeout(duel.turnTimer);
    duel.turnToken += 1;
    duel.busy = true;
    duel.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      await resolveSpellTurn(
        (payload) => interaction.update(payload),
        duelId,
        duel,
        attacker,
        defender,
        action,
        spell
      );
    } finally {
      if (activeDuels.has(duelId)) duel.busy = false;
    }
    return true;
  }

  return false;
}

// เคลียร์ปุ่มแมตช์ที่กำลังเล่นค้างอยู่ตอนบอทรีสตาร์ต/อัปเดตบน Railway เพื่อไม่ให้ปุ่มตายค้างในแชต
async function cleanupActiveDuelsOnShutdown() {
  const tasks = [];

  for (const [duelId, duel] of activeDuels.entries()) {
    if (duel.turnTimer) clearTimeout(duel.turnTimer);
    if (duel.message) {
      tasks.push(
        duel.message
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("🔄 ปิดแมตช์ชั่วคราว (บอทกำลังอัปเดตระบบ)")
                .setDescription(
                  `บอทกำลังรีสตาร์ตเพื่ออัปเดตโค้ดใหม่ ปิดแมตช์ค้างระหว่าง **${duel.p1.name}** vs **${duel.p2.name}** ให้แล้ว กดเปิดลานใหม่ได้เลย!`
                )
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {})
      );
    }
    activeDuels.delete(duelId);
  }

  for (const [duelId, pending] of pendingDuels.entries()) {
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.message) {
      tasks.push(
        pending.message
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("🔄 ยกเลิกคำท้า (บอทกำลังอัปเดตระบบ)")
                .setDescription("บอทกำลังรีสตาร์ต กดส่งคำท้าใหม่ได้เลย!")
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {})
      );
    }
    pendingDuels.delete(duelId);
  }

  inFlightCreates.clear();
  await Promise.allSettled(tasks);
}

module.exports = {
  SPELLS,
  WIN_REWARD,
  LOSE_PENALTY,
  TURN_TIMEOUT_MS,
  MAX_MISSED_TURNS,
  inFlightCreates,
  generateMatchId,
  registerExternalBusyChecker,
  getPlayerBusyInfo,
  isPlayerBusy,
  buildBusyReplyPayload,
  randInt,
  makeBar,
  drawRandomSpells,
  rollTurnEvent,
  createPlayer,
  formatStatuses,
  formatHandGuide,
  formatLogBlock,
  applyDotOnTurnStart,
  pickAutoSpell,
  executeSpellEffect,
  executeSignatureSpellInPvp,
  isDuelCommand,
  buildPvpPanelPayload,
  handleDuelCommand,
  handleDuelInteraction,
  cleanupActiveDuelsOnShutdown,
  setOnPvpActivityEnded,
  hasActivePvpInChannel,
};
