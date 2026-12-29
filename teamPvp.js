const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} = require("discord.js");
const { SHOP_ITEMS } = require("./shop");
const { addMoney, removeMoney } = require("./bank");
const {
  loadPvpStats,
  savePvpStats,
  getPvpUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");
const {
  SPELLS,
  WIN_REWARD,
  LOSE_PENALTY,
  TURN_TIMEOUT_MS,
  MAX_MISSED_TURNS,
  inFlightCreates,
  generateMatchId,
  registerExternalBusyChecker,
  buildBusyReplyPayload,
  drawRandomSpells,
  rollTurnEvent,
  createPlayer,
  makeBar,
  formatStatuses,
  formatHandGuide,
  formatLogBlock,
  applyDotOnTurnStart,
  pickAutoSpell,
  executeSpellEffect,
} = require("./pvp");

const MAX_PER_TEAM = 3;
const LOBBY_TIMEOUT_MS = 120_000; // รอรวมทีม 2 นาที

const teamLobbies = new Map(); // lobbyId -> { hostId, hostName, teamA: [], teamB: [], message, timer }
const activeTeamBattles = new Map(); // matchId -> { teamA, teamB, activeTeamKey, idxA, idxB, turnPlayerId, targetId, round, turnTimer, turnToken, busy, message }
let onTeamActivityEnded = null;

function setOnTeamActivityEnded(cb) {
  onTeamActivityEnded = cb;
}

function hasActiveTeamInChannel(channelId) {
  for (const match of activeTeamBattles.values()) {
    if (!channelId || match.message?.channelId === channelId) return true;
  }
  for (const lobby of teamLobbies.values()) {
    if (!channelId || lobby.message?.channelId === channelId) return true;
  }
  return false;
}

function notifyTeamEnded(channelId) {
  if (typeof onTeamActivityEnded === "function") {
    Promise.resolve(onTeamActivityEnded(channelId)).catch(() => {});
  }
}

// ลงทะเบียนตัวเช็กสถานะสดของ Team PvP กับ pvp.js (ไม่มีทางค้าง Ghost Lock!)
registerExternalBusyChecker(
  (userId) => {
    for (const [id, match] of activeTeamBattles.entries()) {
      if (
        match.teamA.some((p) => p.id === userId) ||
        match.teamB.some((p) => p.id === userId)
      ) {
        return { type: "team_match", id, label: "ศึกแข่งทีม", canCancel: false };
      }
    }
    for (const [id, lobby] of teamLobbies.entries()) {
      if (
        lobby.teamA.some((m) => m.id === userId) ||
        lobby.teamB.some((m) => m.id === userId)
      ) {
        return {
          type: "team_lobby",
          id,
          label: "ห้องรอแข่งทีม",
          canCancel: true,
        };
      }
    }
    return null;
  },
  async (userId) => {
    let cleared = false;
    for (const [lobbyId, lobby] of teamLobbies.entries()) {
      const inLobby =
        lobby.teamA.some((m) => m.id === userId) ||
        lobby.teamB.some((m) => m.id === userId);
      if (!inLobby) continue;

      if (lobby.hostId === userId) {
        if (lobby.timer) clearTimeout(lobby.timer);
        teamLobbies.delete(lobbyId);
        if (lobby.message) {
          await lobby.message
            .edit({
              embeds: [
                new EmbedBuilder()
                  .setTitle("❌ ยกเลิกห้องแข่งทีมแล้ว")
                  .setDescription(`ยกเลิกโดย <@${userId}>`)
                  .setColor(0xe74c3c),
              ],
              components: [],
            })
            .catch(() => {});
          notifyTeamEnded(lobby.message.channelId);
        }
      } else {
        lobby.teamA = lobby.teamA.filter((m) => m.id !== userId);
        lobby.teamB = lobby.teamB.filter((m) => m.id !== userId);
        if (lobby.message) {
          await lobby.message
            .edit({
              embeds: [buildLobbyEmbed(lobby)],
              components: buildLobbyRow(lobby, lobbyId),
            })
            .catch(() => {});
        }
      }
      cleared = true;
    }
    return cleared;
  }
);

function isTeamCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd === "!team" || cmd === "!teamduel";
}

function getTeamLabel(teamKey) {
  return teamKey === "A" ? "🔴 ทีมแดง" : "🔵 ทีมน้ำเงิน";
}

function getTotalHp(team) {
  return team.reduce((sum, p) => sum + Math.max(0, p.hp), 0);
}

function getAliveMembers(team) {
  return team.filter((p) => p.hp > 0);
}

function findPlayerInMatch(match, userId) {
  return (
    match.teamA.find((p) => p.id === userId) ||
    match.teamB.find((p) => p.id === userId) ||
    null
  );
}

function recordTeamResult(winners, losers) {
  const pvpStats = loadPvpStats();
  const winnerSummaries = [];
  const loserSummaries = [];

  for (const w of winners) {
    const stats = getPvpUser(pvpStats, w.id);
    stats.wins += 1;
    stats.streak += 1;
    if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
    const balance = addMoney(w.id, WIN_REWARD);
    winnerSummaries.push(
      `• <@${w.id}> (**+${WIN_REWARD} G** | รวม **${balance} G** | 🔥 Streak ${stats.streak})`
    );
  }

  for (const l of losers) {
    const stats = getPvpUser(pvpStats, l.id);
    stats.losses += 1;
    stats.streak = 0;
    const moneyRes = removeMoney(l.id, LOSE_PENALTY);
    loserSummaries.push(
      `• <@${l.id}> (**-${moneyRes.removed} G** | คงเหลือ **${moneyRes.galleons} G**)`
    );
  }

  savePvpStats(pvpStats);
  return { winnerSummaries, loserSummaries };
}

// ===== สร้าง Lobby รวมทีม =====
function buildLobbyEmbed(lobby) {
  const formatList = (list) =>
    list.length > 0
      ? list.map((m, idx) => `${idx + 1}. <@${m.id}> (${m.name})`).join("\n")
      : "*ยังไม่มีผู้เล่น*";

  return new EmbedBuilder()
    .setTitle("👥 เปิดห้องประลองแบบทีม! (สูงสุดทีมละ 3 คน)")
    .setDescription(
      `หัวห้อง: <@${lobby.hostId}> • กดเลือกทีมด้านล่างได้เลย!\n` +
        `💰 **ชนะรับคนละ +${WIN_REWARD} G** | 💸 **แพ้เสียคนละ -${LOSE_PENALTY} G**\n` +
        `⏱️ เวลาเดินเทิร์นละ **${TURN_TIMEOUT_MS / 1000} วินาที** (ไม่กด 2 ตาติด ตัดสินจากผลรวมเลือดทั้งทีม!)`
    )
    .addFields(
      {
        name: `🔴 ทีมแดง (${lobby.teamA.length}/${MAX_PER_TEAM})`,
        value: formatList(lobby.teamA),
        inline: true,
      },
      {
        name: `🔵 ทีมน้ำเงิน (${lobby.teamB.length}/${MAX_PER_TEAM})`,
        value: formatList(lobby.teamB),
        inline: true,
      }
    )
    .setColor(0xe67e22);
}

function buildLobbyRow(lobby, lobbyId) {
  const canStart = lobby.teamA.length >= 1 && lobby.teamB.length >= 1;
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`team:join:${lobbyId}:A`)
        .setLabel("เข้าทีมแดง")
        .setEmoji("🔴")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(lobby.teamA.length >= MAX_PER_TEAM),
      new ButtonBuilder()
        .setCustomId(`team:join:${lobbyId}:B`)
        .setLabel("เข้าทีมน้ำเงิน")
        .setEmoji("🔵")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(lobby.teamB.length >= MAX_PER_TEAM),
      new ButtonBuilder()
        .setCustomId(`team:start:${lobbyId}`)
        .setLabel("เริ่มแข่ง!")
        .setEmoji("🚀")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!canStart),
      new ButtonBuilder()
        .setCustomId(`team:leave:${lobbyId}`)
        .setLabel("ออก")
        .setEmoji("🚪")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`team:cancel:${lobbyId}`)
        .setLabel("ยกเลิกห้อง")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Secondary)
    ),
  ];
}

async function createTeamLobby({ channel, replyMessage = null, host, hostName }) {
  const hostBusy = buildBusyReplyPayload(host.id);
  if (hostBusy) {
    return {
      ok: false,
      error: hostBusy.content,
      components: hostBusy.components,
    };
  }

  const lobbyId = generateMatchId();
  const lobby = {
    hostId: host.id,
    hostName,
    teamA: [{ id: host.id, name: hostName }],
    teamB: [],
    message: null,
    timer: null,
  };

  inFlightCreates.add(host.id);
  try {
    const payload = {
      embeds: [buildLobbyEmbed(lobby)],
      components: buildLobbyRow(lobby, lobbyId),
    };
    const sent = replyMessage
      ? await replyMessage.reply(payload)
      : await channel.send(payload);

    lobby.message = sent;
    lobby.timer = setTimeout(async () => {
      const expired = teamLobbies.get(lobbyId);
      if (!expired) return;
      teamLobbies.delete(lobbyId);
      try {
        await sent.edit({
          embeds: [
            new EmbedBuilder()
              .setTitle("⌛ ห้องแข่งทีมหมดเวลา")
              .setDescription("ไม่มีการกดเริ่มแข่งภายใน 2 นาที ปิดห้องให้แล้ว")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
      } catch {}
      notifyTeamEnded(sent.channelId);
    }, LOBBY_TIMEOUT_MS);
    lobby.timer.unref?.();

    teamLobbies.set(lobbyId, lobby);
    return { ok: true, msg: sent };
  } finally {
    inFlightCreates.delete(host.id);
  }
}

// ===== UI สนามประลองทีม (กระชับ อ่านง่าย ตาใครเด่นชัดเจน พร้อมหลอดเลือด/แรงแบบ 1v1) =====
function formatTeamField(team, currentTurnId, targetId) {
  return team
    .map((p) => {
      if (p.hp <= 0) {
        return `💀 ~~${p.name}~~`;
      }
      const marker =
        p.id === currentTurnId ? "👉 " : p.id === targetId ? "🎯 " : "• ";
      const status = formatStatuses(p);
      return (
        `${marker}**${p.name}**${status}\n` +
        `❤️ **${p.hp}**/100 ${makeBar(p.hp, 100, "🟩")}\n` +
        `💧 **${p.stamina}**/${p.maxStamina} ${makeBar(p.stamina, p.maxStamina, "🟦")}`
      );
    })
    .join("\n");
}

function buildTeamBattleEmbed(match, lastLog) {
  const current = findPlayerInMatch(match, match.turnPlayerId);
  const target = findPlayerInMatch(match, match.targetId);
  const teamTag = getTeamLabel(match.activeTeamKey);
  const totalHpA = getTotalHp(match.teamA);
  const totalHpB = getTotalHp(match.teamB);

  return new EmbedBuilder()
    .setTitle(`👥 ลานประลองทีม — เทิร์นที่ ${match.round}`)
    .setDescription(
      `## 👉 ${teamTag} ตาของ: <@${current.id}>\n` +
        `🎯 เป้าหมาย: **${target?.name || "-"}**\n\n` +
        `${formatLogBlock(lastLog)}`
    )
    .addFields(
      {
        name: `🔴 ทีมแดง (รวม ${totalHpA})`,
        value: formatTeamField(match.teamA, match.turnPlayerId, match.targetId),
        inline: true,
      },
      {
        name: `🔵 ทีมน้ำเงิน (รวม ${totalHpB})`,
        value: formatTeamField(match.teamB, match.turnPlayerId, match.targetId),
        inline: true,
      },
      {
        name: `🃏 คาถาของ ${current.name}`,
        value: formatHandGuide(current),
      }
    )
    .setFooter({
      text: `⏱️ เวลาเลือก ${TURN_TIMEOUT_MS / 1000} วิ • ไม่กดสุ่มท่าให้ • ไม่กด ${MAX_MISSED_TURNS} ตาติดตัดสินจากผลรวมเลือดทีม`,
    })
    .setColor(match.activeTeamKey === "A" ? 0xe74c3c : 0x3498db);
}

function buildTeamBattleComponents(match, matchId) {
  const player = findPlayerInMatch(match, match.turnPlayerId);
  const enemyTeam = match.activeTeamKey === "A" ? match.teamB : match.teamA;
  const aliveEnemies = getAliveMembers(enemyTeam);

  const economy = loadEconomy();
  const user = getEconomyUser(economy, player.id);
  const inv = user.inventory || {};

  // แถว 1: คาถาสุ่ม 3 ใบ + เกราะเวท (+25) + ยอมแพ้
  const handRow = new ActionRowBuilder();
  for (const key of player.hand) {
    const spell = SPELLS[key];
    const costLabel =
      spell.cost < 0 ? `+${Math.abs(spell.cost)}` : `-${spell.cost}`;
    const hasLimit = typeof spell.limit === "number";
    const label = hasLimit
      ? `${spell.name} (${costLabel}) [${player.usesLeft[key]}]`
      : `${spell.name} (${costLabel})`;

    handRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:act:${matchId}:${key}`)
        .setLabel(label)
        .setEmoji(spell.emoji)
        .setStyle(spell.style)
        .setDisabled(spell.cost > 0 && player.stamina < spell.cost)
    );
  }
  handRow.addComponents(
    new ButtonBuilder()
      .setCustomId(`team:act:${matchId}:protego`)
      .setLabel("เกราะเวท (+25)")
      .setEmoji("🛡️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`team:act:${matchId}:surrender`)
      .setLabel("ยอมแพ้")
      .setEmoji("🏳️")
      .setStyle(ButtonStyle.Secondary)
  );

  const rows = [handRow];

  // แถว 2: น้ำยาจากร้านค้า (ไม่เสียเทิร์น)
  const potionButtons = [];
  if ((inv.pepperup || 0) > 0) {
    potionButtons.push(
      new ButtonBuilder()
        .setCustomId(`team:item:${matchId}:pepperup`)
        .setLabel(`น้ำยาชูกำลัง +40 แรง [${inv.pepperup}]`)
        .setEmoji("🧪")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(player.stamina >= player.maxStamina)
    );
  }
  if ((inv.episkey_kit || 0) > 0) {
    potionButtons.push(
      new ButtonBuilder()
        .setCustomId(`team:item:${matchId}:episkey_kit`)
        .setLabel(`น้ำยาฟื้นฟู +30 เลือด [${inv.episkey_kit}]`)
        .setEmoji("💚")
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.hp >= 100)
    );
  }
  if ((inv.felix_felicis || 0) > 0) {
    potionButtons.push(
      new ButtonBuilder()
        .setCustomId(`team:item:${matchId}:felix_felicis`)
        .setLabel(`น้ำยานำโชค คริ 100% [${inv.felix_felicis}]`)
        .setEmoji("🍀")
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.luckyCrit)
    );
  }
  if (potionButtons.length > 0) {
    rows.push(new ActionRowBuilder().addComponents(potionButtons));
  }

  // แถว 3: ม้วนคาถาต้องห้ามจากร้านค้า
  const scrollKeys = [
    "sectum_scroll",
    "crucio_scroll",
    "imperio_scroll",
    "avada_scroll",
  ];
  const scrollButtons = [];
  for (const scrollKey of scrollKeys) {
    const qty = inv[scrollKey] || 0;
    if (qty <= 0) continue;
    const item = SHOP_ITEMS[scrollKey];
    const spell = SPELLS[item.spellKey];
    scrollButtons.push(
      new ButtonBuilder()
        .setCustomId(`team:scroll:${matchId}:${scrollKey}`)
        .setLabel(`ม้วน ${spell.name} (-${spell.cost}) [${qty}]`)
        .setEmoji("📜")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(player.stamina < spell.cost)
    );
  }
  if (scrollButtons.length > 0) {
    rows.push(new ActionRowBuilder().addComponents(scrollButtons));
  }

  // แถว 4: ปุ่มสลับเป้าหมาย (โผล่เมื่อศัตรูรอดอยู่ >= 2 คน กดฟรีไม่เสียเทิร์น)
  if (aliveEnemies.length >= 2) {
    const curIdx = aliveEnemies.findIndex((e) => e.id === match.targetId);
    const nextEnemy = aliveEnemies[(curIdx + 1) % aliveEnemies.length];
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`team:target:${matchId}`)
          .setLabel(`สลับเป้า → ${nextEnemy.name}`.slice(0, 80))
          .setEmoji("🎯")
          .setStyle(ButtonStyle.Secondary)
      )
    );
  }

  return rows;
}

// ===== จบแมตช์ทีม + ล้างผู้เล่น =====
function endTeamBattle(matchId) {
  const match = activeTeamBattles.get(matchId);
  if (!match) return;
  if (match.turnTimer) clearTimeout(match.turnTimer);
  activeTeamBattles.delete(matchId);
}

async function finishTeamMatch(updateUI, matchId, winningTeamKey, summaryLog) {
  const match = activeTeamBattles.get(matchId);
  if (!match) return;
  const channelId = match.message?.channelId || null;

  const winners = winningTeamKey === "A" ? match.teamA : match.teamB;
  const losers = winningTeamKey === "A" ? match.teamB : match.teamA;
  const { winnerSummaries, loserSummaries } = recordTeamResult(winners, losers);

  endTeamBattle(matchId);

  await updateUI({
    embeds: [
      new EmbedBuilder()
        .setTitle(`🏆 จบศึกแข่งทีม! ${getTeamLabel(winningTeamKey)} เป็นฝ่ายชนะ!`)
        .setDescription(
          `${summaryLog}\n\n` +
            `💰 **ฝั่งชนะ (+${WIN_REWARD} G/คน):**\n${winnerSummaries.join("\n")}\n\n` +
            `💸 **ฝั่งแพ้ (-${LOSE_PENALTY} G/คน):**\n${loserSummaries.join("\n")}`
        )
        .setColor(winningTeamKey === "A" ? 0xe74c3c : 0x3498db),
    ],
    components: [],
  });
  notifyTeamEnded(channelId);
}

// หาผู้เล่นคนถัดไปแบบสลับทีมแดง/น้ำเงิน (ข้ามคนหมดสติ และเช็กติดแข็งค้าง)
function pickNextTeamMember(match, teamKey) {
  const team = teamKey === "A" ? match.teamA : match.teamB;
  const idxProp = teamKey === "A" ? "idxA" : "idxB";

  for (let i = 0; i < team.length; i++) {
    const candidateIdx = (match[idxProp] + i) % team.length;
    if (team[candidateIdx].hp > 0) {
      match[idxProp] = (candidateIdx + 1) % team.length;
      return team[candidateIdx];
    }
  }
  return null;
}

function pickDefaultTarget(match, attackingTeamKey) {
  const enemyTeam = attackingTeamKey === "A" ? match.teamB : match.teamA;
  const alive = getAliveMembers(enemyTeam);
  return alive.length > 0 ? alive[0].id : null;
}

// ===== ระบบจับเวลาเทิร์นละ 6 วิ + ไม่กด 2 ตาติด ตัดสินจากผลรวมเลือดทีม =====
function resetTeamTurnTimeout(matchId, msg) {
  const match = activeTeamBattles.get(matchId);
  if (!match) return;
  if (match.turnTimer) clearTimeout(match.turnTimer);

  match.turnToken = (match.turnToken || 0) + 1;
  match.message = msg;
  const expectedToken = match.turnToken;

  match.turnTimer = setTimeout(async () => {
    const currentMatch = activeTeamBattles.get(matchId);
    if (
      !currentMatch ||
      currentMatch.busy ||
      currentMatch.turnToken !== expectedToken
    ) {
      return;
    }

    currentMatch.busy = true;
    try {
      const attacker = findPlayerInMatch(
        currentMatch,
        currentMatch.turnPlayerId
      );
      const defender = findPlayerInMatch(currentMatch, currentMatch.targetId);
      if (!attacker || !defender) {
        endTeamBattle(matchId);
        return;
      }

      attacker.missedTurns += 1;

      if (attacker.missedTurns >= MAX_MISSED_TURNS) {
        const hpA = getTotalHp(currentMatch.teamA);
        const hpB = getTotalHp(currentMatch.teamB);
        let winningTeamKey;
        let reason;

        if (hpA > hpB) {
          winningTeamKey = "A";
          reason = `ตัดสินจากผลรวมเลือดทั้งทีม (🔴 ทีมแดง **${hpA}** vs 🔵 ทีมน้ำเงิน **${hpB}**)`;
        } else if (hpB > hpA) {
          winningTeamKey = "B";
          reason = `ตัดสินจากผลรวมเลือดทั้งทีม (🔵 ทีมน้ำเงิน **${hpB}** vs 🔴 ทีมแดง **${hpA}**)`;
        } else {
          winningTeamKey = currentMatch.activeTeamKey === "A" ? "B" : "A";
          reason = `ผลรวมเลือดเท่ากัน (**${hpA} vs ${hpB}**) แต่ <@${attacker.id}> ไม่กดครบ ${MAX_MISSED_TURNS} ตา จึงให้ ${getTeamLabel(winningTeamKey)} ชนะ`;
        }

        const summary =
          `⌛ <@${attacker.id}> (${getTeamLabel(currentMatch.activeTeamKey)}) ไม่เลือกคาถาครบ **${MAX_MISSED_TURNS} ตาติดต่อกัน!**\n` +
          `⚖️ ${reason}`;

        await finishTeamMatch(
          (payload) => msg.edit(payload),
          matchId,
          winningTeamKey,
          summary
        );
        return;
      }

      const autoKey = pickAutoSpell(attacker);
      const autoSpell = SPELLS[autoKey];
      const autoNotice = `⏱️ หมดเวลา! สุ่มใช้ **${autoSpell.name}** แทน <@${attacker.id}> *(ไม่กด ${attacker.missedTurns}/${MAX_MISSED_TURNS})*`;

      await resolveTeamTurn(
        (payload) => msg.edit(payload),
        matchId,
        currentMatch,
        attacker,
        defender,
        autoKey,
        autoSpell,
        { autoNotice }
      );
    } catch (err) {
      console.error("[Team PvP Timeout Error]", err.message);
      endTeamBattle(matchId);
    } finally {
      const stillActive = activeTeamBattles.get(matchId);
      if (stillActive) stillActive.busy = false;
    }
  }, TURN_TIMEOUT_MS);
  match.turnTimer.unref?.();
}

async function advanceToNextTeamTurn(updateUI, matchId, match, logs) {
  // เช็กว่ามีทีมไหนหมดสติยกทีมหรือยัง
  if (getAliveMembers(match.teamA).length === 0) {
    await finishTeamMatch(updateUI, matchId, "B", logs.join("\n"));
    return;
  }
  if (getAliveMembers(match.teamB).length === 0) {
    await finishTeamMatch(updateUI, matchId, "A", logs.join("\n"));
    return;
  }

  // สลับไปยังอีกทีม (ถ้าติดแช่แข็ง ให้วนหาคนถัดไป)
  let nextTeamKey = match.activeTeamKey === "A" ? "B" : "A";
  let nextPlayer = null;

  for (let guard = 0; guard < 12; guard++) {
    const candidate = pickNextTeamMember(match, nextTeamKey);
    if (!candidate) break;

    if (candidate.stun > 0) {
      candidate.stun -= 1;
      logs.push(`🧊 <@${candidate.id}> ยังแข็งค้างขยับไม่ได้! ข้ามเทิร์น`);
      nextTeamKey = nextTeamKey === "A" ? "B" : "A";
      continue;
    }

    // ดาเมจต่อเนื่อง + อีเวนต์สุ่มตอนเริ่มเทิร์น
    logs.push(...applyDotOnTurnStart(candidate));
    const eventLog = rollTurnEvent(candidate);
    if (eventLog) logs.push(eventLog);

    if (candidate.hp <= 0) {
      logs.push(`💀 <@${candidate.id}> หมดสติจากดาเมจต้นเทิร์น!`);
      if (getAliveMembers(match.teamA).length === 0) {
        await finishTeamMatch(updateUI, matchId, "B", logs.join("\n"));
        return;
      }
      if (getAliveMembers(match.teamB).length === 0) {
        await finishTeamMatch(updateUI, matchId, "A", logs.join("\n"));
        return;
      }
      nextTeamKey = nextTeamKey === "A" ? "B" : "A";
      continue;
    }

    nextPlayer = candidate;
    break;
  }

  if (!nextPlayer) {
    const winKey = getTotalHp(match.teamA) >= getTotalHp(match.teamB) ? "A" : "B";
    await finishTeamMatch(updateUI, matchId, winKey, logs.join("\n"));
    return;
  }

  match.round += 1;
  match.activeTeamKey = nextTeamKey;
  match.turnPlayerId = nextPlayer.id;
  match.targetId = pickDefaultTarget(match, nextTeamKey);
  drawRandomSpells(nextPlayer, 3);

  await updateUI({
    embeds: [buildTeamBattleEmbed(match, logs.join("\n"))],
    components: buildTeamBattleComponents(match, matchId),
  });
  resetTeamTurnTimeout(matchId, match.message);
}

async function resolveTeamTurn(
  updateUI,
  matchId,
  match,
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
    logs.push(`💀 <@${defender.id}> หมดสติลงไปแล้ว!`);
  }
  if (attacker.hp <= 0) {
    logs.push(`💀 <@${attacker.id}> พลาดท่าหมดสติไปเอง!`);
  }

  await advanceToNextTeamTurn(updateUI, matchId, match, logs);
}

// ===== คำสั่งพิมพ์ !team / !teamduel =====
async function handleTeamCommand(message) {
  const hostName =
    message.member?.displayName ||
    message.author.displayName ||
    message.author.username;

  const result = await createTeamLobby({
    channel: message.channel,
    replyMessage: message,
    host: message.author,
    hostName,
  });

  if (!result.ok) {
    return message.reply({
      content: result.error,
      components: result.components || [],
    });
  }
}

// ===== จัดการปุ่มกดทั้งหมดของระบบแข่งทีม =====
async function handleTeamInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("team:")) return false;

  const parts = interaction.customId.split(":");
  const type = parts[1];
  const id = parts[2];

  // ปุ่มเปิดห้องแข่งทีมจาก PvP Panel
  if (type === "menu" && id === "create") {
    const hostName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    const result = await createTeamLobby({
      channel: interaction.channel,
      host: interaction.user,
      hostName,
    });
    await interaction.reply({
      content: result.ok
        ? "👥 เปิดห้องแข่งทีมให้แล้ว! ชวนเพื่อนมากดเลือกทีมแดง/น้ำเงินเลย"
        : result.error,
      components: result.ok ? [] : result.components || [],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ปุ่มใน Lobby: join / leave / cancel / start
  if (type === "join" || type === "leave" || type === "cancel" || type === "start") {
    const lobby = teamLobbies.get(id);
    if (!lobby) {
      await interaction.message?.edit({ components: [] }).catch(() => {});
      return interaction.reply({
        content: "ห้องแข่งทีมนี้ปิดหรือเริ่มไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    const userId = interaction.user.id;
    const displayName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;

    if (type === "join") {
      const targetTeam = parts[3]; // 'A' or 'B'
      const inA = lobby.teamA.some((m) => m.id === userId);
      const inB = lobby.teamB.some((m) => m.id === userId);
      const alreadyInThisLobby = inA || inB;

      if (!alreadyInThisLobby) {
        const busyPayload = buildBusyReplyPayload(userId);
        if (busyPayload) {
          return interaction.reply({
            ...busyPayload,
            flags: MessageFlags.Ephemeral,
          });
        }
      }

      if ((targetTeam === "A" && inA) || (targetTeam === "B" && inB)) {
        return interaction.reply({
          content: `มึงอยู่ใน ${getTeamLabel(targetTeam)} อยู่แล้วเพื่อน`,
          flags: MessageFlags.Ephemeral,
        });
      }

      const destList = targetTeam === "A" ? lobby.teamA : lobby.teamB;
      if (destList.length >= MAX_PER_TEAM) {
        return interaction.reply({
          content: `${getTeamLabel(targetTeam)} เต็มแล้ว (${MAX_PER_TEAM} คน)`,
          flags: MessageFlags.Ephemeral,
        });
      }

      // ย้ายทีมหรือเข้าใหม่
      lobby.teamA = lobby.teamA.filter((m) => m.id !== userId);
      lobby.teamB = lobby.teamB.filter((m) => m.id !== userId);
      if (targetTeam === "A") {
        lobby.teamA.push({ id: userId, name: displayName });
      } else {
        lobby.teamB.push({ id: userId, name: displayName });
      }

      await interaction.update({
        embeds: [buildLobbyEmbed(lobby)],
        components: buildLobbyRow(lobby, id),
      });
      return true;
    }

    if (type === "leave") {
      const inA = lobby.teamA.some((m) => m.id === userId);
      const inB = lobby.teamB.some((m) => m.id === userId);
      if (!inA && !inB) {
        return interaction.reply({
          content: "มึงยังไม่ได้เข้าห้องนี้เลย จะออกอะไรวะ",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (userId === lobby.hostId) {
        return interaction.reply({
          content: "มึงเป็นหัวห้อง ถ้าจะเลิกให้กดปุ่ม ❌ ยกเลิกห้อง แทนนะ",
          flags: MessageFlags.Ephemeral,
        });
      }

      lobby.teamA = lobby.teamA.filter((m) => m.id !== userId);
      lobby.teamB = lobby.teamB.filter((m) => m.id !== userId);

      await interaction.update({
        embeds: [buildLobbyEmbed(lobby)],
        components: buildLobbyRow(lobby, id),
      });
      return true;
    }

    if (type === "cancel") {
      if (userId !== lobby.hostId) {
        return interaction.reply({
          content: "เฉพาะหัวห้องเท่านั้นที่กดยกเลิกห้องได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (lobby.timer) clearTimeout(lobby.timer);
      teamLobbies.delete(id);

      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกห้องแข่งทีมแล้ว")
            .setDescription(`ยกเลิกโดย <@${userId}>`)
            .setColor(0xe74c3c),
        ],
        components: [],
      });
      notifyTeamEnded(interaction.channelId);
      return true;
    }

    if (type === "start") {
      if (userId !== lobby.hostId) {
        return interaction.reply({
          content: "รอหัวห้องกดเริ่มแข่งนะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
      }
      if (lobby.teamA.length < 1 || lobby.teamB.length < 1) {
        return interaction.reply({
          content: "ต้องมีผู้เล่นอย่างน้อยฝั่งละ 1 คนก่อนเริ่มแข่ง!",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (lobby.timer) clearTimeout(lobby.timer);
      teamLobbies.delete(id);

      const teamA = lobby.teamA.map((m) => createPlayer(m.id, m.name));
      const teamB = lobby.teamB.map((m) => createPlayer(m.id, m.name));
      const firstTeamKey = Math.random() < 0.5 ? "A" : "B";

      const match = {
        teamA,
        teamB,
        activeTeamKey: firstTeamKey,
        idxA: 0,
        idxB: 0,
        turnPlayerId: null,
        targetId: null,
        round: 1,
        turnTimer: null,
        turnToken: 0,
        busy: false,
        message: interaction.message,
      };

      const firstPlayer = pickNextTeamMember(match, firstTeamKey);
      match.turnPlayerId = firstPlayer.id;
      match.targetId = pickDefaultTarget(match, firstTeamKey);
      drawRandomSpells(firstPlayer, 3);

      activeTeamBattles.set(id, match);

      try {
        await interaction.update({
          embeds: [
            buildTeamBattleEmbed(
              match,
              `🎲 สุ่มได้ ${getTeamLabel(firstTeamKey)} (<@${firstPlayer.id}>) เปิดฉากก่อน!`
            ),
          ],
          components: buildTeamBattleComponents(match, id),
        });
        resetTeamTurnTimeout(id, interaction.message);
      } catch (err) {
        endTeamBattle(id);
        throw err;
      }
      return true;
    }
  }

  // ปุ่มในสนามแข่งทีม: target / item / scroll / act
  const match = activeTeamBattles.get(id);
  if (!match) {
    await interaction.message?.edit({ components: [] }).catch(() => {});
    return interaction.reply({
      content: "ศึกแข่งทีมนี้จบไปแล้ว (หรือบอทเพิ่งรีสตาร์ตอัปเดต) กดเปิดห้องใหม่ได้เลยเพื่อน",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (interaction.user.id !== match.turnPlayerId) {
    return interaction.reply({
      content: "ใจเย็น ยังไม่ถึงตาของมึง!",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (match.busy) {
    return interaction.reply({
      content: "⏳ ระบบกำลังเดินเทิร์นอยู่ รอแป๊บเพื่อน",
      flags: MessageFlags.Ephemeral,
    });
  }

  const attacker = findPlayerInMatch(match, match.turnPlayerId);
  const defender = findPlayerInMatch(match, match.targetId);

  // สลับเป้าหมาย (ฟรี ไม่เสียเทิร์น + รีเซ็ตเวลา 6 วิ)
  if (type === "target") {
    const enemyTeam = match.activeTeamKey === "A" ? match.teamB : match.teamA;
    const aliveEnemies = getAliveMembers(enemyTeam);
    if (aliveEnemies.length < 2) {
      return interaction.reply({
        content: "เหลือศัตรูคนเดียวแล้ว ไม่ต้องสลับเป้าเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      const curIdx = aliveEnemies.findIndex((e) => e.id === match.targetId);
      const nextEnemy = aliveEnemies[(curIdx + 1) % aliveEnemies.length];
      match.targetId = nextEnemy.id;

      await interaction.update({
        embeds: [
          buildTeamBattleEmbed(
            match,
            `🎯 <@${attacker.id}> เล็งเป้าเปลี่ยนไปที่ **${nextEnemy.name}**!`
          ),
        ],
        components: buildTeamBattleComponents(match, id),
      });
      resetTeamTurnTimeout(id, interaction.message);
    } finally {
      if (activeTeamBattles.has(id)) match.busy = false;
    }
    return true;
  }

  // กดใช้น้ำยา (ฟรี ไม่เสียเทิร์น)
  if (type === "item") {
    const itemKey = parts[3];
    const economy = loadEconomy();
    const user = getEconomyUser(economy, attacker.id);
    if (!user.inventory[itemKey] || user.inventory[itemKey] <= 0) {
      return interaction.reply({
        content: "ไม่มีไอเทมนี้ในกระเป๋าแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    let log = "";
    if (itemKey === "pepperup") {
      if (attacker.stamina >= attacker.maxStamina) {
        return interaction.reply({
          content: `แรงเต็มเพดาน (${attacker.maxStamina}) แล้ว จะกินเปลืองทำไม`,
          flags: MessageFlags.Ephemeral,
        });
      }
      attacker.stamina = Math.min(attacker.maxStamina, attacker.stamina + 40);
      log = `🧪 <@${attacker.id}> ดื่ม **น้ำยาชูกำลัง** ฟื้นแรง **+40**! *(ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "episkey_kit") {
      if (attacker.hp >= 100) {
        return interaction.reply({
          content: "เลือดเต็ม 100 แล้วเพื่อน เก็บไว้กินตอนใกล้ตุยเหอะ",
          flags: MessageFlags.Ephemeral,
        });
      }
      attacker.hp = Math.min(100, attacker.hp + 30);
      log = `💚 <@${attacker.id}> ดื่ม **น้ำยาฟื้นฟู** ฟื้นเลือด **+30**! *(ร่ายคาถาต่อได้เลย)*`;
    } else if (itemKey === "felix_felicis") {
      if (attacker.luckyCrit) {
        return interaction.reply({
          content: "บัฟนำโชคเปิดอยู่แล้วเพื่อน กดโจมตีได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
      }
      attacker.luckyCrit = true;
      log = `🍀 <@${attacker.id}> ดื่ม **น้ำยานำโชค** โจมตีครั้งถัดไป **คริติคอล 100%**! *(ร่ายคาถาต่อได้เลย)*`;
    } else {
      return false;
    }

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      user.inventory[itemKey] -= 1;
      if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
      saveEconomy(economy);

      await interaction.update({
        embeds: [buildTeamBattleEmbed(match, log)],
        components: buildTeamBattleComponents(match, id),
      });
      resetTeamTurnTimeout(id, interaction.message);
    } finally {
      if (activeTeamBattles.has(id)) match.busy = false;
    }
    return true;
  }

  // ใช้ม้วนคาถาต้องห้าม
  if (type === "scroll") {
    const scrollKey = parts[3];
    const item = SHOP_ITEMS[scrollKey];
    if (!item || item.type !== "scroll") return false;
    const spell = SPELLS[item.spellKey];
    if (!spell) return false;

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

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      user.inventory[scrollKey] -= 1;
      if (user.inventory[scrollKey] <= 0) delete user.inventory[scrollKey];
      saveEconomy(economy);

      await resolveTeamTurn(
        (payload) => interaction.update(payload),
        id,
        match,
        attacker,
        defender,
        item.spellKey,
        spell,
        { fromScroll: true }
      );
    } finally {
      if (activeTeamBattles.has(id)) match.busy = false;
    }
    return true;
  }

  // ร่ายคาถาปกติ / เกราะเวท / ยอมแพ้
  if (type === "act") {
    const action = parts[3];

    if (action === "surrender") {
      if (match.turnTimer) clearTimeout(match.turnTimer);
      match.turnToken += 1;
      match.busy = true;
      match.message = interaction.message;

      try {
        attacker.hp = 0;
        const logs = [`🏳️ <@${attacker.id}> กดยอมแพ้ออกจากการประลอง!`];
        await advanceToNextTeamTurn(
          (payload) => interaction.update(payload),
          id,
          match,
          logs
        );
      } finally {
        if (activeTeamBattles.has(id)) match.busy = false;
      }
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

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attacker.missedTurns = 0;
      await resolveTeamTurn(
        (payload) => interaction.update(payload),
        id,
        match,
        attacker,
        defender,
        action,
        spell
      );
    } finally {
      if (activeTeamBattles.has(id)) match.busy = false;
    }
    return true;
  }

  return false;
}

async function cleanupTeamBattlesOnShutdown() {
  const tasks = [];

  for (const [matchId, match] of activeTeamBattles.entries()) {
    if (match.turnTimer) clearTimeout(match.turnTimer);
    if (match.message) {
      tasks.push(
        match.message
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("🔄 ปิดศึกแข่งทีมชั่วคราว (บอทกำลังอัปเดตระบบ)")
                .setDescription(
                  "บอทกำลังรีสตาร์ตเพื่ออัปเดตโค้ดใหม่ ปิดห้องให้แล้ว กดเปิดห้องแข่งทีมใหม่ได้เลย!"
                )
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {})
      );
    }
    endTeamBattle(matchId);
  }

  for (const [lobbyId, lobby] of teamLobbies.entries()) {
    if (lobby.timer) clearTimeout(lobby.timer);
    if (lobby.message) {
      tasks.push(
        lobby.message
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("🔄 ปิดห้องรวมทีม (บอทกำลังอัปเดตระบบ)")
                .setDescription("บอทกำลังรีสตาร์ต กดเปิดห้องใหม่ได้เลย!")
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {})
      );
    }
    teamLobbies.delete(lobbyId);
  }

  await Promise.allSettled(tasks);
}

module.exports = {
  isTeamCommand,
  handleTeamCommand,
  handleTeamInteraction,
  cleanupTeamBattlesOnShutdown,
  setOnTeamActivityEnded,
  hasActiveTeamInChannel,
};
