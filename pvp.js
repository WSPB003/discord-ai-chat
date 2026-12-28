const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} = require("discord.js");

const STATS_FILE =
  process.env.STATS_FILE_PATH?.trim() || path.join(__dirname, "stats.json");
const PENDING_TIMEOUT_MS = 60_000;
const TURN_TIMEOUT_MS = 180_000; // 3 นาทีถ้าไม่เดินเทิร์นจะจบแมตช์กันผู้เล่นค้างในระบบ

const activeDuels = new Map();
const pendingDuels = new Map();
const playerInDuel = new Set();

// เพิ่ม weight (ค่ายิ่งมากยิ่งสุ่มออกบ่อย)
const SPELLS = {
  // โจมตี
  expelliarmus: {
    name: "Expelliarmus",
    cost: 15,
    minDmg: 12,
    maxDmg: 18,
    emoji: "⚡",
    style: ButtonStyle.Primary,
    weight: 22,
  },
  diffindo: {
    name: "Diffindo",
    cost: 20,
    minDmg: 16,
    maxDmg: 22,
    emoji: "🗡️",
    style: ButtonStyle.Primary,
    weight: 18,
  },
  incendio: {
    name: "Incendio",
    cost: 25,
    minDmg: 10,
    maxDmg: 15,
    emoji: "🔥",
    style: ButtonStyle.Danger,
    weight: 16,
  },
  stupefy: {
    name: "Stupefy",
    cost: 30,
    minDmg: 24,
    maxDmg: 32,
    emoji: "💥",
    style: ButtonStyle.Danger,
    weight: 16,
  },
  bombarda: {
    name: "Bombarda",
    cost: 45,
    minDmg: 34,
    maxDmg: 44,
    emoji: "💣",
    style: ButtonStyle.Danger,
    weight: 10,
  },

  // ป้องกัน / ฟื้นฟู (protego การันตีขึ้นมือทุกเทิร์น ไม่ใส่ในกองสุ่ม)
  protego: {
    name: "Protego",
    cost: -25,
    emoji: "🛡️",
    style: ButtonStyle.Success,
  },
  episkey: {
    name: "Episkey",
    cost: 20,
    emoji: "💚",
    style: ButtonStyle.Success,
    limit: 2,
    weight: 12,
  },
  patronum: {
    name: "Expecto Patronum",
    cost: -15,
    emoji: "🦌",
    style: ButtonStyle.Success,
    weight: 12,
  },

  // ป่วน / ดีบัฟ
  petrificus: {
    name: "Petrificus Totalus",
    cost: 40,
    minDmg: 8,
    maxDmg: 12,
    emoji: "🧊",
    style: ButtonStyle.Secondary,
    weight: 10,
  },
  confundo: {
    name: "Confundo",
    cost: 25,
    emoji: "🌀",
    style: ButtonStyle.Secondary,
    weight: 12,
  },

  // ศาสตร์มืด / คาถาต้องห้าม (เรทออกน้อยกว่า)
  sectumsempra: {
    name: "Sectumsempra",
    cost: 55,
    minDmg: 32,
    maxDmg: 42,
    emoji: "🩸",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 6,
  },
  crucio: {
    name: "Crucio",
    cost: 65,
    minDmg: 42,
    maxDmg: 52,
    emoji: "💀",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 5,
  },
  imperio: {
    name: "Imperio",
    cost: 60,
    minDmg: 20,
    maxDmg: 28,
    emoji: "🎭",
    style: ButtonStyle.Danger,
    limit: 1,
    weight: 5,
  },
  avada: {
    name: "Avada Kedavra",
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
  return cmd === "!duel" || cmd === "!stats";
}

// ===== ระบบสถิติ stats.json =====
function loadStats() {
  if (!fs.existsSync(STATS_FILE)) return {};
  try {
    const raw = fs.readFileSync(STATS_FILE, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    console.error("[PvP Stats Load Error]", err.message);
    return {};
  }
}

function saveStats(stats) {
  try {
    fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2));
  } catch (err) {
    console.error("[PvP Stats Save Error]", err.message);
  }
}

function recordDuelResult(winnerId, loserId) {
  const stats = loadStats();
  if (!stats[winnerId]) {
    stats[winnerId] = { wins: 0, losses: 0, streak: 0, bestStreak: 0 };
  }
  if (!stats[loserId]) {
    stats[loserId] = { wins: 0, losses: 0, streak: 0, bestStreak: 0 };
  }

  stats[winnerId].wins += 1;
  stats[winnerId].streak += 1;
  if (stats[winnerId].streak > stats[winnerId].bestStreak) {
    stats[winnerId].bestStreak = stats[winnerId].streak;
  }

  stats[loserId].losses += 1;
  stats[loserId].streak = 0;

  saveStats(stats);
  return { winner: stats[winnerId], loser: stats[loserId] };
}

// ===== ฟังก์ชันช่วย =====
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function makeBar(current, max, fillEmoji) {
  const filled = Math.max(0, Math.round((current / max) * 10));
  return fillEmoji.repeat(filled) + "⬜".repeat(10 - filled);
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

// สุ่มอีเวนต์สนามประลอง (โอกาสเกิด 20% ตอนเริ่มเทิร์น)
function rollTurnEvent(player) {
  if (Math.random() > 0.2) return null;

  const events = [
    () => {
      player.stamina = Math.min(100, player.stamina + 15);
      return `✨ **อีเวนต์สุ่ม:** ลมเวทมนตร์พัดผ่าน! <@${player.id}> ฟื้น **+15 Stamina**`;
    },
    () => {
      player.hp = Math.min(100, player.hp + 10);
      return `🧪 **อีเวนต์สุ่ม:** เจอขวดน้ำยาตกอยู่! <@${player.id}> ฟื้น **+10 HP**`;
    },
    () => {
      player.stamina = Math.max(0, player.stamina - 10);
      return `🌩️ **อีเวนต์สุ่ม:** พายุเวทมนตร์ปะทุ! <@${player.id}> เสีย **-10 Stamina**`;
    },
    () => {
      player.hp = Math.max(0, player.hp - 8);
      return `💥 **อีเวนต์สุ่ม:** เศษหินจากสนามประลองกระเด็นโดน! <@${player.id}> เสีย **-8 HP**`;
    },
  ];

  return events[randInt(0, events.length - 1)]();
}

function createPlayer(id, name) {
  return {
    id,
    name,
    hp: 100,
    stamina: 100,
    shield: false,
    burn: 0,
    bleed: 0,
    weaken: 0,
    stun: 0,
    confuse: 0,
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
  if (p.burn > 0) tags.push(`🔥 ไฟไหม้(${p.burn})`);
  if (p.bleed > 0) tags.push(`🩸 เลือดออก(${p.bleed})`);
  if (p.weaken > 0) tags.push(`⚡ อ่อนแรง(${p.weaken})`);
  if (p.stun > 0) tags.push("🧊 แข็งค้าง");
  if (p.confuse > 0) tags.push("🌀 สับสน");
  return tags.length > 0 ? ` • ${tags.join(" ")}` : "";
}

function buildDuelEmbed(duel, lastLog = "เริ่มการประลอง!") {
  const { p1, p2, turn, round } = duel;
  const current = turn === p1.id ? p1 : p2;

  return new EmbedBuilder()
    .setTitle(`⚡ สโมสรการประลองเวท — เทิร์นที่ ${round}`)
    .setDescription(
      `**ตาของ:** <@${current.id}> *(สุ่มคาถาขึ้นมือ 3 ใบ)*\n\n${lastLog}`
    )
    .addFields(
      {
        name: `${p1.name}${formatStatuses(p1)}`,
        value:
          `❤️ HP: ${makeBar(p1.hp, 100, "🟩")} **${p1.hp}/100**\n` +
          `💧 ST: ${makeBar(p1.stamina, 100, "🟦")} **${p1.stamina}/100**`,
      },
      {
        name: `${p2.name}${formatStatuses(p2)}`,
        value:
          `❤️ HP: ${makeBar(p2.hp, 100, "🟩")} **${p2.hp}/100**\n` +
          `💧 ST: ${makeBar(p2.stamina, 100, "🟦")} **${p2.stamina}/100**`,
      }
    )
    .setColor(0x9b59b6);
}

// 1 แถว 5 ปุ่ม: คาถาสุ่ม 3 ใบ + Protego (+25) + ยอมแพ้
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
      .setLabel("Protego (+25)")
      .setEmoji("🛡️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`duel:act:${duelId}:surrender`)
      .setLabel("ยอมแพ้")
      .setEmoji("🏳️")
      .setStyle(ButtonStyle.Secondary)
  );

  return [row];
}

function applyDamage(
  target,
  rawDmg,
  { pierce = "none", attacker = null, allowCrit = true } = {}
) {
  let dmg = rawDmg;
  let critNote = "";

  if (allowCrit && Math.random() < 0.15) {
    dmg = Math.round(dmg * 1.5);
    critNote = " **💥 คริติคอล!**";
  }

  if (attacker && attacker.weaken > 0) {
    dmg = Math.round(dmg * 0.7);
  }

  let shieldNote = "";
  if (target.shield) {
    target.shield = false;
    if (pierce === "full") {
      shieldNote = " *(ทะลุเกราะ!)*";
    } else if (pierce === "half") {
      dmg = Math.round(dmg * 0.75);
      shieldNote = " *(เจาะเกราะได้บางส่วน)*";
    } else {
      dmg = Math.round(dmg * 0.5);
      shieldNote = " *(ติดเกราะ ลดดาเมจ 50%)*";
    }
  }

  target.hp = Math.max(0, target.hp - dmg);
  return { dmg, shieldNote, critNote };
}

function applyDotOnTurnStart(player) {
  const logs = [];
  if (player.burn > 0) {
    player.hp = Math.max(0, player.hp - 7);
    player.burn -= 1;
    logs.push(`🔥 <@${player.id}> โดนไฟไหม้ **-7 HP**`);
  }
  if (player.bleed > 0) {
    player.hp = Math.max(0, player.hp - 10);
    player.bleed -= 1;
    logs.push(`🩸 <@${player.id}> เสียเลือด **-10 HP**`);
  }
  return logs;
}

function endDuel(duelId) {
  const duel = activeDuels.get(duelId);
  if (!duel) return;
  if (duel.turnTimer) clearTimeout(duel.turnTimer);
  playerInDuel.delete(duel.p1.id);
  playerInDuel.delete(duel.p2.id);
  activeDuels.delete(duelId);
}

function resetTurnTimeout(duelId, msg) {
  const duel = activeDuels.get(duelId);
  if (!duel) return;
  if (duel.turnTimer) clearTimeout(duel.turnTimer);

  duel.turnTimer = setTimeout(async () => {
    const currentDuel = activeDuels.get(duelId);
    if (!currentDuel) return;
    const afkId = currentDuel.turn;
    endDuel(duelId);
    try {
      await msg.edit({
        embeds: [
          new EmbedBuilder()
            .setTitle("⌛ หมดเวลาเดินเทิร์น!")
            .setDescription(
              `ยกเลิกแมตช์แล้ว เพราะ <@${afkId}> หายเงียบเกิน 3 นาที (สงสัยหนีไปนอน)`
            )
            .setColor(0x95a5a6),
        ],
        components: [],
      });
    } catch {}
  }, TURN_TIMEOUT_MS);
  duel.turnTimer.unref?.();
}

function resetPendingTimeout(duelId, msg) {
  const timer = setTimeout(async () => {
    const pending = pendingDuels.get(duelId);
    if (!pending) return;
    pendingDuels.delete(duelId);
    playerInDuel.delete(pending.challengerId);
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
  }, PENDING_TIMEOUT_MS);
  timer.unref?.();
  return timer;
}

async function finishMatch(interaction, duelId, winner, loser, summaryLog) {
  const result = recordDuelResult(winner.id, loser.id);
  endDuel(duelId);
  await interaction.update({
    embeds: [
      new EmbedBuilder()
        .setTitle(`🏆 จบการประลอง! ${winner.name} เป็นฝ่ายชนะ!`)
        .setDescription(
          `${summaryLog}\n\n` +
            `📊 สถิติ <@${winner.id}>: ชนะ **${result.winner.wins}** | แพ้ **${result.winner.losses}** | 🔥 Streak: **${result.winner.streak}**`
        )
        .setColor(0xf1c40f),
    ],
    components: [],
  });
}

// ===== คำสั่ง !duel และ !stats =====
async function handleDuelCommand(message) {
  const content = message.content.trim();
  const cmd = content.split(/\s+/)[0]?.toLowerCase();

  if (cmd === "!stats") {
    const target = message.mentions.users.first() || message.author;
    const targetName =
      message.guild?.members?.cache?.get(target.id)?.displayName ||
      target.displayName ||
      target.username;
    const stats = loadStats()[target.id] || {
      wins: 0,
      losses: 0,
      streak: 0,
      bestStreak: 0,
    };
    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`📊 สถิติการประลองของ ${targetName}`)
          .addFields(
            { name: "ชนะ", value: `**${stats.wins}**`, inline: true },
            { name: "แพ้", value: `**${stats.losses}**`, inline: true },
            {
              name: "Win Streak",
              value: `🔥 **${stats.streak}** (สูงสุด ${stats.bestStreak})`,
              inline: true,
            }
          )
          .setColor(0x3498db),
      ],
    });
  }

  if (cmd !== "!duel") return;

  const challenger = message.author;
  const challengerName =
    message.member?.displayName ||
    challenger.displayName ||
    challenger.username;
  const target = message.mentions.users.first() || null;

  if (playerInDuel.has(challenger.id)) {
    return message.reply(
      "⚠️ ใจเย็นเพื่อน มึงยังมีคำท้าหรือติดแมตช์ประลองค้างอยู่เลย"
    );
  }
  if (target) {
    if (target.bot) return message.reply("⚠️ ท้าบอทไม่ได้เพื่อน ไปหาคนจริงตีดิ๊");
    if (target.id === challenger.id) {
      return message.reply("⚠️ เหงาขนาดต้องท้าตัวเองตีเลยเหรอเพื่อน");
    }
    if (playerInDuel.has(target.id)) {
      return message.reply("⚠️ อีกฝ่ายกำลังติดพันอยู่กับแมตช์อื่น รอคิวก่อนนะ");
    }
  }

  const embed = new EmbedBuilder()
    .setTitle("⚔️ คำท้าประลองเวท!")
    .setDescription(
      target
        ? `<@${challenger.id}> ท้าประลอง <@${target.id}>!\nรอ <@${target.id}> กดรับคำท้าภายใน **60 วินาที**`
        : `<@${challenger.id}> เปิดลานประลองแบบ **ใครก็ได้!**\nกดปุ่มรับคำท้าด้านล่างภายใน **60 วินาที**`
    )
    .setColor(0xf1c40f);

  const msg = await message.reply({ embeds: [embed] });
  const duelId = msg.id;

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

  await msg.edit({ components: [row] });

  const pendingTimer = resetPendingTimeout(duelId, msg);
  pendingDuels.set(duelId, {
    challengerId: challenger.id,
    challengerName,
    targetId: target ? target.id : null,
    timer: pendingTimer,
  });
  playerInDuel.add(challenger.id);
}

// ===== จัดการปุ่มกดทั้งหมด =====
async function handleDuelInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("duel:")) return false;

  const parts = interaction.customId.split(":");
  const type = parts[1];
  const duelId = parts[2];

  if (type === "accept") {
    const pending = pendingDuels.get(duelId);
    if (!pending) {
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
    if (playerInDuel.has(interaction.user.id)) {
      return interaction.reply({
        content: "มึงยังติดอยู่ในแมตช์อื่นอยู่เลย ไปเคลียร์ก่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (pending.timer) clearTimeout(pending.timer);
    pendingDuels.delete(duelId);
    playerInDuel.add(interaction.user.id);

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
    };
    activeDuels.set(duelId, duel);

    await interaction.update({
      embeds: [
        buildDuelEmbed(duel, `🎲 สุ่มได้ <@${firstPlayer.id}> เริ่มเทิร์นแรก!`),
      ],
      components: buildHandRow(firstPlayer, duelId),
    });
    resetTurnTimeout(duelId, interaction.message);
    return true;
  }

  if (type === "cancel") {
    const pending = pendingDuels.get(duelId);
    if (!pending) {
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
    playerInDuel.delete(pending.challengerId);

    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle("❌ ยกเลิกคำท้าประลองแล้ว")
          .setDescription(`ดำเนินการโดย <@${interaction.user.id}>`)
          .setColor(0xe74c3c),
      ],
      components: [],
    });
    return true;
  }

  if (type === "act") {
    const action = parts[3];
    const duel = activeDuels.get(duelId);
    if (!duel) {
      return interaction.reply({
        content: "แมตช์นี้จบไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (interaction.user.id !== duel.turn) {
      return interaction.reply({
        content: "ใจเย็น ยังไม่ถึงเทิร์นของมึง!",
        flags: MessageFlags.Ephemeral,
      });
    }

    const attacker = duel.turn === duel.p1.id ? duel.p1 : duel.p2;
    const defender = duel.turn === duel.p1.id ? duel.p2 : duel.p1;

    if (action === "surrender") {
      await finishMatch(
        interaction,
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
        content: "Stamina ไม่พอแล้ว กด Protego ฟื้นแรงก่อนดิ๊",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (typeof spell.limit === "number" && attacker.usesLeft[action] <= 0) {
      return interaction.reply({
        content: "คาถานี้ใช้ครบโควตาของแมตช์นี้แล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    // หัก Stamina และโควตา
    if (spell.cost > 0) {
      attacker.stamina = Math.max(0, attacker.stamina - spell.cost);
    } else {
      attacker.stamina = Math.min(100, attacker.stamina + Math.abs(spell.cost));
    }
    if (typeof spell.limit === "number") {
      attacker.usesLeft[action] -= 1;
    }

    const logs = [];

    // เช็กสถานะสับสน (Confundo)
    let confusedFail = false;
    if (attacker.confuse > 0) {
      attacker.confuse -= 1;
      if (Math.random() < 0.5) {
        confusedFail = true;
        const selfDmg = randInt(8, 14);
        attacker.hp = Math.max(0, attacker.hp - selfDmg);
        logs.push(
          `🌀 <@${attacker.id}> ยังสับสน! ร่าย **${spell.name}** พลาดโดนตัวเอง **-${selfDmg} HP**`
        );
      }
    }

    if (!confusedFail) {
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
            extra = " + อีกฝ่ายติด **อ่อนแรง**!";
          }
          logs.push(
            `⚡ <@${attacker.id}> ร่าย **Expelliarmus** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote}${extra}`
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
            `🗡️ <@${attacker.id}> ร่าย **Diffindo** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote}`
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
            `🔥 <@${attacker.id}> ร่าย **Incendio** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote} + ติด **ไฟไหม้ 2 เทิร์น**`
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
            `💥 <@${attacker.id}> ร่าย **Stupefy** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote}`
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
            `💣 <@${attacker.id}> ร่าย **Bombarda** ระเบิดใส่ **${dmg} HP**${critNote}${shieldNote}`
          );
          break;
        }
        case "protego": {
          attacker.shield = true;
          logs.push(
            `🛡️ <@${attacker.id}> กาง **Protego** และฟื้น **+25 Stamina**`
          );
          break;
        }
        case "episkey": {
          const heal = randInt(18, 25);
          attacker.hp = Math.min(100, attacker.hp + heal);
          logs.push(
            `💚 <@${attacker.id}> ร่าย **Episkey** ฟื้นฟู **+${heal} HP**`
          );
          break;
        }
        case "patronum": {
          attacker.burn = 0;
          attacker.bleed = 0;
          attacker.weaken = 0;
          attacker.stun = 0;
          attacker.confuse = 0;
          attacker.hp = Math.min(100, attacker.hp + 10);
          logs.push(
            `🦌 <@${attacker.id}> เสก **Expecto Patronum** ล้างดีบัฟทั้งหมด ฟื้น **+10 HP** และ **+15 Stamina**`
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
            extra = " + อีกฝ่าย **แข็งค้างเสีย 1 เทิร์น**!";
          }
          logs.push(
            `🧊 <@${attacker.id}> ร่าย **Petrificus Totalus** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote}${extra}`
          );
          break;
        }
        case "confundo": {
          defender.confuse = 1;
          logs.push(
            `🌀 <@${attacker.id}> ร่าย **Confundo** ใส่ <@${defender.id}> (เทิร์นหน้ามีโอกาส 50% ร่ายพลาด!)`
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
            `🩸 <@${attacker.id}> ร่าย **Sectumsempra** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote} + ติด **เลือดออก 2 เทิร์น**`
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
            `💀 <@${attacker.id}> ร่ายคำสาปต้องห้าม **Crucio** ทำดาเมจ **${dmg} HP**${critNote}${shieldNote}`
          );
          break;
        }
        case "imperio": {
          const selfDmg = randInt(spell.minDmg, spell.maxDmg);
          defender.hp = Math.max(0, defender.hp - selfDmg);
          logs.push(
            `🎭 <@${attacker.id}> ร่าย **Imperio** บังคับให้ <@${defender.id}> โจมตีตัวเอง **-${selfDmg} HP**`
          );
          break;
        }
        case "avada": {
          if (defender.hp > 50 && Math.random() < 0.25) {
            logs.push(
              `☠️ <@${attacker.id}> ร่าย **Avada Kedavra**... แต่ **พลาดเป้า!** (หมดแรงไป 95 Stamina!)`
            );
          } else {
            const { dmg, shieldNote } = applyDamage(
              defender,
              randInt(spell.minDmg, spell.maxDmg),
              { pierce: "full", attacker, allowCrit: false }
            );
            logs.push(
              `☠️ <@${attacker.id}> ร่าย **Avada Kedavra** ปลิดชีพใส่ **${dmg} HP**${shieldNote}`
            );
          }
          break;
        }
      }
    }

    if (attacker.weaken > 0) attacker.weaken -= 1;

    if (defender.hp <= 0) {
      await finishMatch(
        interaction,
        duelId,
        attacker,
        defender,
        logs.join("\n")
      );
      return true;
    }
    if (attacker.hp <= 0) {
      await finishMatch(
        interaction,
        duelId,
        defender,
        attacker,
        logs.join("\n")
      );
      return true;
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
      await finishMatch(
        interaction,
        duelId,
        winner,
        nextPlayer,
        logs.join("\n")
      );
      return true;
    }

    // สุ่มคาถาชุดใหม่ 3 ใบให้คนที่ถึงตา
    duel.round += 1;
    duel.turn = nextPlayer.id;
    drawRandomSpells(nextPlayer, 3);

    await interaction.update({
      embeds: [buildDuelEmbed(duel, logs.join("\n"))],
      components: buildHandRow(nextPlayer, duelId),
    });
    resetTurnTimeout(duelId, interaction.message);
    return true;
  }

  return false;
}

module.exports = { isDuelCommand, handleDuelCommand, handleDuelInteraction };
