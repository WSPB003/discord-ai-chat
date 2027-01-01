const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} = require("discord.js");
const { SHOP_ITEMS } = require("./shop");
const { SKILLS } = require("./skills");
const { sendToHospital, getHospitalChannelId } = require("./hospital");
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
  PVP_MAX_POTIONS,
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
  executeSignatureSpellInPvp,
} = require("./pvp");

const LOBBY_TIMEOUT_MS = 120_000; // รอรวมทีม 2 นาที

const TEAM_MODES = {
  3: {
    key: "3",
    maxPerTeam: 3,
    winReward: 300,
    losePenalty: 100,
    title: "👥 แข่งทีม (สูงสุด 3v3)",
    battleTitle: "👥 ลานประลองทีม",
    curseUses: 1,
  },
  5: {
    key: "5",
    maxPerTeam: 5,
    winReward: 500,
    losePenalty: 200,
    title: "🔥 ศึกใหญ่ 5v5 (สูงสุดทีมละ 5 คน)",
    battleTitle: "🔥 ลานประลองศึกใหญ่ 5v5",
    curseUses: 2,
  },
};

function getTeamMode(modeKey) {
  return String(modeKey) === "5" ? TEAM_MODES[5] : TEAM_MODES[3];
}

const teamLobbies = new Map(); // lobbyId -> { hostId, hostName, teamA: [], teamB: [], message, timer }
const activeTeamBattles = new Map(); // matchId -> { teamA, teamB, activeTeamKey, turnPlayerId, round, turnTimer, turnToken, busy, message }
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
        match.teamA.members.some((m) => m.id === userId) ||
        match.teamB.members.some((m) => m.id === userId)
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
  return (
    cmd === "!team" ||
    cmd === "!teamduel" ||
    cmd === "!team5" ||
    cmd === "!5v5"
  );
}

function getTeamLabel(teamKey) {
  return teamKey === "A" ? "🔴 ทีมแดง" : "🔵 ทีมน้ำเงิน";
}

// สร้างทีมแบบ "หลอดเลือด & หลอดแรงรวมทั้งทีม"
function createTeamEntity(teamKey, rawMembers, mode) {
  const members = rawMembers.map((m) => {
    const profile = createPlayer(m.id, m.name);
    return {
      id: profile.id,
      name: profile.name,
      wandName: profile.wandName,
      wandDmg: profile.wandDmg,
      wandCrit: profile.wandCrit,
      dmgMult: profile.dmgMult || 1.0,
      armorPierce: Boolean(profile.armorPierce),
      antiHeal: profile.antiHeal || 0,
      lifesteal: profile.lifesteal || 0,
      mpRegen: profile.mpRegen || 0,
      advLevel: profile.advLevel || 1,
      sigSkill: profile.sigSkill,
      sigUsed: false,
      maxStamina: profile.maxStamina,
    };
  });

  const maxHp = 100 * members.length;
  const maxStamina = members.reduce((sum, m) => sum + m.maxStamina, 0);
  const curseUses = mode?.curseUses || 1;

  return {
    key: teamKey,
    name: getTeamLabel(teamKey),
    displayTag: `**${getTeamLabel(teamKey)}**`,
    casterTag: null,
    members,
    nextMemberIdx: 0,
    hp: maxHp,
    maxHp,
    stamina: maxStamina,
    maxStamina,
    potionsUsed: 0,
    maxPotions: (PVP_MAX_POTIONS || 2) * members.length,
    isUnderdog: false,
    underdogDmgMult: 1.0,
    underdogShield: false,
    underdogStaminaRegen: 0,
    wandDmg: 0,
    wandCrit: 0,
    dmgMult: 1.0,
    armorPierce: false,
    antiHeal: 0,
    lifesteal: 0,
    mpRegen: 0,
    advLevel: 1,
    shield: false,
    luckyCrit: false,
    burn: 0,
    bleed: 0,
    weaken: 0,
    stun: 0,
    confuse: 0,
    missedTurns: 0,
    hand: [],
    usesLeft: {
      episkey: 2 * members.length,
      sectumsempra: curseUses,
      crucio: curseUses,
      imperio: curseUses,
      avada: curseUses,
    },
  };
}

function pickNextMember(team) {
  const member = team.members[team.nextMemberIdx % team.members.length];
  team.nextMemberIdx = (team.nextMemberIdx + 1) % team.members.length;
  team.wandName = member.wandName;
  team.wandDmg = member.wandDmg || 0;
  team.wandCrit = member.wandCrit || 0;
  team.dmgMult = member.dmgMult || 1.0;
  team.armorPierce = Boolean(member.armorPierce);
  team.antiHeal = member.antiHeal || 0;
  team.lifesteal = member.lifesteal || 0;
  team.mpRegen = member.mpRegen || 0;
  team.advLevel = member.advLevel || 1;
  team.casterTag = `<@${member.id}>`;
  return member;
}

function getActiveMember(match) {
  const team = match.activeTeamKey === "A" ? match.teamA : match.teamB;
  return (
    team.members.find((m) => m.id === match.turnPlayerId) || team.members[0]
  );
}

function recordTeamResult(winnerMembers, loserMembers, mode) {
  const pvpStats = loadPvpStats();
  const winnerSummaries = [];
  const loserSummaries = [];

  for (const w of winnerMembers) {
    const stats = getPvpUser(pvpStats, w.id);
    stats.wins += 1;
    stats.streak += 1;
    if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
    const balance = addMoney(w.id, mode.winReward);
    winnerSummaries.push(
      `• <@${w.id}> (**+${mode.winReward} G** | รวม **${balance} G** | 🔥 Streak ${stats.streak})`
    );
  }

  for (const l of loserMembers) {
    const stats = getPvpUser(pvpStats, l.id);
    stats.losses += 1;
    stats.streak = 0;
    const moneyRes = removeMoney(l.id, mode.losePenalty);
    loserSummaries.push(
      `• <@${l.id}> (**-${moneyRes.removed} G** | คงเหลือ **${moneyRes.galleons} G**)`
    );
  }

  savePvpStats(pvpStats);
  return { winnerSummaries, loserSummaries };
}

// ===== สร้าง Lobby รวมทีม =====
function buildLobbyEmbed(lobby) {
  const { mode } = lobby;
  const formatList = (list) =>
    list.length > 0
      ? list.map((m, idx) => `${idx + 1}. <@${m.id}> (${m.name})`).join("\n")
      : "*ยังไม่มีผู้เล่น*";

  return new EmbedBuilder()
    .setTitle(`${mode.title} — หลอดเลือด-แรงรวมทั้งทีม`)
    .setDescription(
      `หัวห้อง: <@${lobby.hostId}> • กดเลือกทีมด้านล่างได้เลย!\n` +
        `💰 **ชนะรับคนละ +${mode.winReward} G** | 💸 **แพ้เสียคนละ -${mode.losePenalty} G**\n` +
        `⏱️ เวลาเดินเทิร์นละ **${TURN_TIMEOUT_MS / 1000} วินาที** (ไม่กด 2 ตาติด ตัดสินจากเลือดทีมทันที!)`
    )
    .addFields(
      {
        name: `🔴 ทีมแดง (${lobby.teamA.length}/${mode.maxPerTeam})`,
        value: formatList(lobby.teamA),
        inline: true,
      },
      {
        name: `🔵 ทีมน้ำเงิน (${lobby.teamB.length}/${mode.maxPerTeam})`,
        value: formatList(lobby.teamB),
        inline: true,
      }
    )
    .setColor(mode.maxPerTeam === 5 ? 0xe74c3c : 0xe67e22);
}

function buildLobbyRow(lobby, lobbyId) {
  const { mode } = lobby;
  const canStart = lobby.teamA.length >= 1 && lobby.teamB.length >= 1;
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`team:join:${lobbyId}:A`)
        .setLabel("เข้าทีมแดง")
        .setEmoji("🔴")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(lobby.teamA.length >= mode.maxPerTeam),
      new ButtonBuilder()
        .setCustomId(`team:join:${lobbyId}:B`)
        .setLabel("เข้าทีมน้ำเงิน")
        .setEmoji("🔵")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(lobby.teamB.length >= mode.maxPerTeam),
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

async function createTeamLobby({
  channel,
  replyMessage = null,
  host,
  hostName,
  modeKey = "3",
}) {
  const hostBusy = buildBusyReplyPayload(host.id);
  if (hostBusy) {
    return {
      ok: false,
      error: hostBusy.content,
      components: hostBusy.components,
    };
  }

  const mode = getTeamMode(modeKey);
  const lobbyId = generateMatchId();
  const lobby = {
    mode,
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

// ===== UI สนามประลองทีม (หลอดเลือด-หลอดแรงรวมทั้งทีม สวยกระชับเหมือน 1v1!) =====
function formatSharedTeamField(team, currentTurnId) {
  const roster = team.members
    .map((m) =>
      m.id === currentTurnId
        ? `👉 **${m.name}** *(${m.wandName})*`
        : `• ${m.name}`
    )
    .join("\n");

  const underdogLine = team.isUnderdog
    ? `\n⚡ *บัฟทีมคนน้อย: +${Math.round((team.underdogDmgMult - 1) * 100)}% ดาเมจ • เกราะ 60% • +${team.underdogStaminaRegen} แรง/ตา*`
    : "";

  return (
    `❤️ **${team.hp}**/${team.maxHp}\n` +
    `💧 **${team.stamina}**/${team.maxStamina} ${makeBar(team.stamina, team.maxStamina, "🟦")}${underdogLine}\n` +
    roster
  );
}

function buildTeamBattleEmbed(match, lastLog) {
  const activeTeam = match.activeTeamKey === "A" ? match.teamA : match.teamB;
  const activeMember = getActiveMember(match);
  const teamTag = getTeamLabel(match.activeTeamKey);
  const aTurn = match.activeTeamKey === "A" ? "👉 " : "";
  const bTurn = match.activeTeamKey === "B" ? "👉 " : "";

  return new EmbedBuilder()
    .setTitle(`${match.mode.battleTitle} — เทิร์นที่ ${match.round}`)
    .setDescription(
      `## 👉 ${teamTag} ตาของ: <@${activeMember.id}>\n${formatLogBlock(lastLog)}`
    )
    .addFields(
      {
        name: `${aTurn}🔴 ทีมแดง${formatStatuses(match.teamA)}`,
        value: formatSharedTeamField(match.teamA, match.turnPlayerId),
        inline: true,
      },
      {
        name: `${bTurn}🔵 ทีมน้ำเงิน${formatStatuses(match.teamB)}`,
        value: formatSharedTeamField(match.teamB, match.turnPlayerId),
        inline: true,
      },
      {
        name: `🃏 คาถาของ ${activeMember.name}`,
        value: formatHandGuide(activeTeam),
      }
    )
    .setFooter({
      text: `🪄 เปิดเฉพาะไม้กายสิทธิ์ (ไม่นับเกราะ/เครื่องประดับ/ม้วนคาถา • ใช้ยาได้ ${PVP_MAX_POTIONS || 2} ขวด/คน) • เวลาคิด ${TURN_TIMEOUT_MS / 1000} วิ`,
    })
    .setColor(match.activeTeamKey === "A" ? 0xe74c3c : 0x3498db);
}

function buildTeamBattleComponents(match, matchId) {
  const activeTeam = match.activeTeamKey === "A" ? match.teamA : match.teamB;
  const activeMember = getActiveMember(match);

  const economy = loadEconomy();
  const user = getEconomyUser(economy, activeMember.id);
  const inv = user.inventory || {};

  // แถว 1: คาถาสุ่ม 3 ใบ + เกราะเวท (+25) + ยอมแพ้
  const handRow = new ActionRowBuilder();
  for (const key of activeTeam.hand) {
    const spell = SPELLS[key];
    const costLabel =
      spell.cost < 0 ? `+${Math.abs(spell.cost)}` : `-${spell.cost}`;
    const hasLimit = typeof spell.limit === "number";
    const label = hasLimit
      ? `${spell.name} (${costLabel}) [${activeTeam.usesLeft[key]}]`
      : `${spell.name} (${costLabel})`;

    handRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`team:act:${matchId}:${key}`)
        .setLabel(label)
        .setEmoji(spell.emoji)
        .setStyle(spell.style)
        .setDisabled(spell.cost > 0 && activeTeam.stamina < spell.cost)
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

  // แถวสกิลประจำตัว PvP ของคนถึงตา (Signature Skill — คนละ 1 ครั้ง/แมตช์)
  const sig = activeMember.sigSkill ? SKILLS[activeMember.sigSkill] : null;
  if (sig && !activeMember.sigUsed) {
    const costLabel =
      sig.pvpCost < 0 ? `+${Math.abs(sig.pvpCost)}` : `-${sig.pvpCost}`;
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`team:sig:${matchId}`)
          .setLabel(`⭐ สกิลประจำตัว: ${sig.name} (${costLabel}) [1]`)
          .setEmoji(sig.emoji)
          .setStyle(ButtonStyle.Primary)
          .setDisabled(sig.pvpCost > 0 && activeTeam.stamina < sig.pvpCost)
      )
    );
  }

  // แถว 2: น้ำยาจากกระเป๋าของคนถึงตา (ปรับสมดุลใน PvP + จำกัดโควตายา • ห้ามใช้ม้วนคาถา/อุปกรณ์!)
  const teamPotUsed = activeTeam.potionsUsed || 0;
  const teamPotMax = activeTeam.maxPotions || (PVP_MAX_POTIONS || 2) * activeTeam.members.length;
  const potionButtons = [];
  if (teamPotUsed < teamPotMax) {
    if ((inv.pepperup || 0) > 0) {
      potionButtons.push(
        new ButtonBuilder()
          .setCustomId(`team:item:${matchId}:pepperup`)
          .setLabel(`ชูกำลัง +25 แรง [${inv.pepperup}]`)
          .setEmoji("🧪")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(activeTeam.stamina >= activeTeam.maxStamina)
      );
    }
    if ((inv.episkey_kit || 0) > 0) {
      potionButtons.push(
        new ButtonBuilder()
          .setCustomId(`team:item:${matchId}:episkey_kit`)
          .setLabel(`ฟื้นฟู +20 [${inv.episkey_kit}]`)
          .setEmoji("💚")
          .setStyle(ButtonStyle.Success)
          .setDisabled(activeTeam.hp >= activeTeam.maxHp)
      );
    }
    if ((inv.heal_elixir || 0) > 0) {
      potionButtons.push(
        new ButtonBuilder()
          .setCustomId(`team:item:${matchId}:heal_elixir`)
          .setLabel(`ฟื้นฟูขั้นสูง +35 [${inv.heal_elixir}]`)
          .setEmoji("❤️")
          .setStyle(ButtonStyle.Success)
          .setDisabled(activeTeam.hp >= activeTeam.maxHp)
      );
    }
    if ((inv.mana_elixir || 0) > 0) {
      potionButtons.push(
        new ButtonBuilder()
          .setCustomId(`team:item:${matchId}:mana_elixir`)
          .setLabel(`มานา +40 แรง [${inv.mana_elixir}]`)
          .setEmoji("💧")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(activeTeam.stamina >= activeTeam.maxStamina)
      );
    }
    if ((inv.felix_felicis || 0) > 0) {
      potionButtons.push(
        new ButtonBuilder()
          .setCustomId(`team:item:${matchId}:felix_felicis`)
          .setLabel(`นำโชค คริ×1.35 [${inv.felix_felicis}]`)
          .setEmoji("🍀")
          .setStyle(ButtonStyle.Success)
          .setDisabled(activeTeam.luckyCrit)
      );
    }
  }
  if (potionButtons.length > 0) {
    rows.push(new ActionRowBuilder().addComponents(potionButtons));
  }

  return rows;
}

// ===== จบแมตช์ทีม =====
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
  const discordClient = match.message?.client || null;
  const { mode } = match;

  const winners =
    winningTeamKey === "A" ? match.teamA.members : match.teamB.members;
  const losers =
    winningTeamKey === "A" ? match.teamB.members : match.teamA.members;
  const { winnerSummaries, loserSummaries } = recordTeamResult(
    winners,
    losers,
    mode
  );

  endTeamBattle(matchId);

  const isBig5v5 = (mode.maxPerTeam || 3) >= 5;
  const severity = isBig5v5 ? "heavy" : "medium";
  const hospRes = await sendToHospital(
    discordClient,
    losers.map((m) => m.id),
    {
      severity,
      reason: `พ่ายแพ้ศึกแข่งทีม (${mode.label || "PvP ทีม"}) ให้กับ ${getTeamLabel(winningTeamKey)}`,
    }
  );

  const hospChId = getHospitalChannelId();
  const hospWhere = hospChId ? `<#${hospChId}>` : "ห้องพยาบาล";
  const potNote =
    hospRes.tier.potionCost > 0
      ? ` หรือใช้ 🧪 น้ำยาฟื้นฟู ${hospRes.tier.potionCost} ขวดฟรี!`
      : " — ❌ บาดเจ็บหนัก น้ำยาเอาไม่อยู่!";

  await updateUI({
    embeds: [
      new EmbedBuilder()
        .setTitle(`🏆 จบศึกแข่งทีม! ${getTeamLabel(winningTeamKey)} เป็นฝ่ายชนะ!`)
        .setDescription(
          `${summaryLog}\n\n` +
            `💰 **ฝั่งชนะ (+${mode.winReward} G/คน):**\n${winnerSummaries.join("\n")}\n\n` +
            `💸 **ฝั่งแพ้ (-${mode.losePenalty} G/คน):**\n${loserSummaries.join("\n")}\n\n` +
            `${hospRes.tier.emoji} **ฝั่งแพ้ ${hospRes.tier.label} ยกทีม!** ถูกหามส่ง${hospWhere} พักฟื้น **${hospRes.minutes} นาที** *(รักษาด่วน ${hospRes.healCost} G/คน${potNote})*`
        )
        .setColor(winningTeamKey === "A" ? 0xe74c3c : 0x3498db),
    ],
    components: [],
  });
  notifyTeamEnded(channelId);
}

// ===== ระบบจับเวลา 8 วิ + ไม่กด 2 ตาติดตัดสินจากเลือดทีม =====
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
      const attackerTeam =
        currentMatch.activeTeamKey === "A"
          ? currentMatch.teamA
          : currentMatch.teamB;
      const defenderTeam =
        currentMatch.activeTeamKey === "A"
          ? currentMatch.teamB
          : currentMatch.teamA;
      const activeMember = getActiveMember(currentMatch);

      attackerTeam.missedTurns += 1;

      if (attackerTeam.missedTurns >= MAX_MISSED_TURNS) {
        const hpA = currentMatch.teamA.hp;
        const hpB = currentMatch.teamB.hp;
        let winningTeamKey;
        let reason;

        if (hpA > hpB) {
          winningTeamKey = "A";
          reason = `ตัดสินจากเลือดทีม (🔴 ทีมแดง **${hpA}** vs 🔵 ทีมน้ำเงิน **${hpB}**)`;
        } else if (hpB > hpA) {
          winningTeamKey = "B";
          reason = `ตัดสินจากเลือดทีม (🔵 ทีมน้ำเงิน **${hpB}** vs 🔴 ทีมแดง **${hpA}**)`;
        } else {
          winningTeamKey = currentMatch.activeTeamKey === "A" ? "B" : "A";
          reason = `เลือดทีมเท่ากัน (**${hpA} vs ${hpB}**) แต่ฝั่ง ${attackerTeam.displayTag} ไม่กดครบ ${MAX_MISSED_TURNS} ตา`;
        }

        const summary =
          `⌛ ${attackerTeam.displayTag} (<@${activeMember.id}>) ไม่กดครบ **${MAX_MISSED_TURNS} ตาติด!**\n` +
          `⚖️ ${reason}`;

        await finishTeamMatch(
          (payload) => msg.edit(payload),
          matchId,
          winningTeamKey,
          summary
        );
        return;
      }

      const autoKey = pickAutoSpell(attackerTeam);
      const autoSpell = SPELLS[autoKey];
      const autoNotice = `⏱️ หมดเวลา! สุ่มใช้ **${autoSpell.name}** แทน <@${activeMember.id}> *(ไม่กด ${attackerTeam.missedTurns}/${MAX_MISSED_TURNS})*`;

      await resolveTeamTurn(
        (payload) => msg.edit(payload),
        matchId,
        currentMatch,
        attackerTeam,
        defenderTeam,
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

async function resolveTeamTurn(
  updateUI,
  matchId,
  match,
  attackerTeam,
  defenderTeam,
  action,
  spell,
  { fromScroll = false, autoNotice = "" } = {}
) {
  const logs = [];
  if (autoNotice) logs.push(autoNotice);

  executeSpellEffect(action, spell, attackerTeam, defenderTeam, logs, {
    fromScroll,
  });

  if (defenderTeam.hp <= 0) {
    await finishTeamMatch(updateUI, matchId, attackerTeam.key, logs.join("\n"));
    return;
  }
  if (attackerTeam.hp <= 0) {
    await finishTeamMatch(updateUI, matchId, defenderTeam.key, logs.join("\n"));
    return;
  }

  // สลับเทิร์นไปยังอีกทีม (เช็กสถานะแข็งค้าง)
  let nextTeam = defenderTeam;
  if (defenderTeam.stun > 0) {
    defenderTeam.stun -= 1;
    logs.push(`🧊 ${defenderTeam.displayTag} แข็งค้างขยับไม่ได้! ข้ามเทิร์น`);
    nextTeam = attackerTeam;
  }

  // ฟื้นแรงเวทอัตโนมัติให้ทีมคนน้อยกว่า (Underdog Tactical Regen)
  if (nextTeam.underdogStaminaRegen > 0) {
    nextTeam.stamina = Math.min(
      nextTeam.maxStamina,
      nextTeam.stamina + nextTeam.underdogStaminaRegen
    );
  }

  // ดาเมจต่อเนื่อง + อีเวนต์สุ่มต้นเทิร์นของทีมที่กำลังจะเล่น
  logs.push(...applyDotOnTurnStart(nextTeam));
  const eventLog = rollTurnEvent(nextTeam);
  if (eventLog) logs.push(eventLog);

  if (nextTeam.hp <= 0) {
    const winKey = nextTeam.key === "A" ? "B" : "A";
    await finishTeamMatch(updateUI, matchId, winKey, logs.join("\n"));
    return;
  }

  match.round += 1;
  match.activeTeamKey = nextTeam.key;
  const nextMember = pickNextMember(nextTeam);
  match.turnPlayerId = nextMember.id;
  drawRandomSpells(nextTeam, 3);

  await updateUI({
    embeds: [buildTeamBattleEmbed(match, logs.join("\n"))],
    components: buildTeamBattleComponents(match, matchId),
  });
  resetTeamTurnTimeout(matchId, match.message);
}

// ===== คำสั่งพิมพ์ !team / !teamduel / !5v5 / !team5 =====
async function handleTeamCommand(message) {
  const cmd = message.content.trim().split(/\s+/)[0]?.toLowerCase();
  const modeKey = cmd === "!5v5" || cmd === "!team5" ? "5" : "3";
  const hostName =
    message.member?.displayName ||
    message.author.displayName ||
    message.author.username;

  const result = await createTeamLobby({
    channel: message.channel,
    replyMessage: message,
    host: message.author,
    hostName,
    modeKey,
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

  // ปุ่มเปิดห้องแข่งทีมจาก PvP Panel (team:menu:create / team:menu:create:3 / team:menu:create:5)
  if (type === "menu" && id === "create") {
    const modeKey = parts[3] || "3";
    const mode = getTeamMode(modeKey);
    const hostName =
      interaction.member?.displayName ||
      interaction.user.displayName ||
      interaction.user.username;
    const result = await createTeamLobby({
      channel: interaction.channel,
      host: interaction.user,
      hostName,
      modeKey,
    });
    await interaction.reply({
      content: result.ok
        ? `${mode.title} เปิดห้องให้แล้ว! ชวนเพื่อนมากดเลือกทีมแดง/น้ำเงินเลย`
        : result.error,
      components: result.ok ? [] : result.components || [],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ปุ่มใน Lobby: join / leave / cancel / start
  if (
    type === "join" ||
    type === "leave" ||
    type === "cancel" ||
    type === "start"
  ) {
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
      const targetTeam = parts[3];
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
      if (destList.length >= lobby.mode.maxPerTeam) {
        return interaction.reply({
          content: `${getTeamLabel(targetTeam)} เต็มแล้ว (${lobby.mode.maxPerTeam} คน)`,
          flags: MessageFlags.Ephemeral,
        });
      }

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

      const teamA = createTeamEntity("A", lobby.teamA, lobby.mode);
      const teamB = createTeamEntity("B", lobby.teamB, lobby.mode);

      // ⚖️ ระบบสมดุลทีมคนไม่เท่ากัน (เช่น 2v3): ให้ทีมคนน้อยกว่ามีบัฟวางแผนสู้ชนะได้จริง!
      let balanceNote = "";
      if (teamA.members.length !== teamB.members.length) {
        const small = teamA.members.length < teamB.members.length ? teamA : teamB;
        const big = small === teamA ? teamB : teamA;
        const diff = big.members.length - small.members.length;
        const hpBoost = Math.round((big.maxHp - small.maxHp) * 0.5);
        const stBoost = Math.round((big.maxStamina - small.maxStamina) * 0.5);

        small.maxHp += hpBoost;
        small.hp = small.maxHp;
        small.maxStamina += stBoost;
        small.stamina = small.maxStamina;
        small.isUnderdog = true;
        small.underdogDmgMult = Math.min(1.35, 1 + diff * 0.15);
        small.underdogShield = true;
        small.underdogStaminaRegen = Math.min(15, diff * 8);
        // โควตาน้ำยาเท่ากันทั้ง 2 ทีม (อิงตามฝั่งคนน้อย) เพื่อไม่ให้ฝั่งคนเยอะชนะด้วยขวดยา!
        big.maxPotions = small.maxPotions;

        balanceNote = `\n⚖️ **สมดุลทีมคนน้อย (${small.members.length}v${big.members.length}):** ${small.displayTag} ได้เลือด **${small.maxHp} HP**, ดาเมจ **+${Math.round((small.underdogDmgMult - 1) * 100)}%**, เกราะเวท **60%**, ฟื้นแรง **+${small.underdogStaminaRegen}/ตา** และโควตายาเท่ากัน **${small.maxPotions} ขวด**!`;
      }

      const firstTeamKey = Math.random() < 0.5 ? "A" : "B";
      const firstTeam = firstTeamKey === "A" ? teamA : teamB;
      const firstMember = pickNextMember(firstTeam);
      drawRandomSpells(firstTeam, 3);

      const match = {
        mode: lobby.mode,
        teamA,
        teamB,
        activeTeamKey: firstTeamKey,
        turnPlayerId: firstMember.id,
        round: 1,
        turnTimer: null,
        turnToken: 0,
        busy: false,
        message: interaction.message,
      };

      activeTeamBattles.set(id, match);

      try {
        await interaction.update({
          embeds: [
            buildTeamBattleEmbed(
              match,
              `🎲 สุ่มได้ ${getTeamLabel(firstTeamKey)} (<@${firstMember.id}>) เปิดฉากก่อน!${balanceNote}`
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

  // ปุ่มในสนามแข่งทีม: item / scroll / act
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

  const attackerTeam = match.activeTeamKey === "A" ? match.teamA : match.teamB;
  const defenderTeam = match.activeTeamKey === "A" ? match.teamB : match.teamA;
  const activeMember = getActiveMember(match);

  // กดใช้น้ำยาจากกระเป๋าของคนถึงตา -> เติมให้ทีม (จำกัดโควตา + ปรับค่าสมดุล • ไม่เสียเทิร์น)
  if (type === "item") {
    const teamPotMax =
      attackerTeam.maxPotions || (PVP_MAX_POTIONS || 2) * attackerTeam.members.length;
    if ((attackerTeam.potionsUsed || 0) >= teamPotMax) {
      return interaction.reply({
        content: `❌ ทีมใช้โควตาน้ำยาครบ **${teamPotMax}/${teamPotMax} ขวด** สำหรับแมตช์นี้แล้วเพื่อน!`,
        flags: MessageFlags.Ephemeral,
      });
    }

    const itemKey = parts[3];
    const economy = loadEconomy();
    const user = getEconomyUser(economy, activeMember.id);
    if (!user.inventory[itemKey] || user.inventory[itemKey] <= 0) {
      return interaction.reply({
        content: "ไม่มีไอเทมนี้ในกระเป๋าแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    let log = "";
    const potTag = `*(โควตายาทีม ${(attackerTeam.potionsUsed || 0) + 1}/${teamPotMax})*`;
    if (itemKey === "pepperup") {
      if (attackerTeam.stamina >= attackerTeam.maxStamina) {
        return interaction.reply({
          content: `แรงทีมเต็มเพดาน (${attackerTeam.maxStamina}) แล้ว จะกินเปลืองทำไม`,
          flags: MessageFlags.Ephemeral,
        });
      }
      attackerTeam.stamina = Math.min(
        attackerTeam.maxStamina,
        attackerTeam.stamina + 25
      );
      log = `🧪 <@${activeMember.id}> ใช้ **น้ำยาชูกำลัง** เติมแรงทีม **+25**! ${potTag}`;
    } else if (itemKey === "episkey_kit") {
      if (attackerTeam.hp >= attackerTeam.maxHp) {
        return interaction.reply({
          content: `เลือดทีมเต็ม ${attackerTeam.maxHp} แล้วเพื่อน เก็บไว้กินตอนใกล้ตุยเหอะ`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const healed = Math.min(attackerTeam.maxHp - attackerTeam.hp, 20);
      attackerTeam.hp = Math.min(attackerTeam.maxHp, attackerTeam.hp + 20);
      log = `💚 <@${activeMember.id}> ใช้ **น้ำยาฟื้นฟู** ฮีลเลือดทีม **+${healed}**! ${potTag}`;
    } else if (itemKey === "heal_elixir") {
      if (attackerTeam.hp >= attackerTeam.maxHp) {
        return interaction.reply({
          content: `เลือดทีมเต็ม ${attackerTeam.maxHp} แล้วเพื่อน เก็บไว้กินตอนใกล้ตุยเหอะ`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const healed = Math.min(attackerTeam.maxHp - attackerTeam.hp, 35);
      attackerTeam.hp = Math.min(attackerTeam.maxHp, attackerTeam.hp + 35);
      log = `❤️ <@${activeMember.id}> ใช้ **น้ำยาฟื้นฟูขั้นสูง** ฮีลเลือดทีม **+${healed}**! ${potTag}`;
    } else if (itemKey === "mana_elixir") {
      if (attackerTeam.stamina >= attackerTeam.maxStamina) {
        return interaction.reply({
          content: `แรง/มานาทีมเต็มเพดาน (${attackerTeam.maxStamina}) แล้ว จะกินเปลืองทำไม`,
          flags: MessageFlags.Ephemeral,
        });
      }
      const gained = Math.min(attackerTeam.maxStamina - attackerTeam.stamina, 40);
      attackerTeam.stamina = Math.min(
        attackerTeam.maxStamina,
        attackerTeam.stamina + 40
      );
      log = `💧 <@${activeMember.id}> ใช้ **น้ำยามานาบริสุทธิ์** เติมแรงทีม **+${gained}**! ${potTag}`;
    } else if (itemKey === "felix_felicis") {
      if (attackerTeam.luckyCrit) {
        return interaction.reply({
          content: "บัฟนำโชคเปิดอยู่แล้วเพื่อน กดโจมตีได้เลย!",
          flags: MessageFlags.Ephemeral,
        });
      }
      attackerTeam.luckyCrit = true;
      log = `🍀 <@${activeMember.id}> ใช้ **น้ำยานำโชค** โจมตีครั้งถัดไป **คริติคอล ×1.35**! ${potTag}`;
    } else {
      return false;
    }

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attackerTeam.missedTurns = 0;
      attackerTeam.potionsUsed = (attackerTeam.potionsUsed || 0) + 1;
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

  // ใช้สกิลประจำตัว PvP ของสมาชิกที่ถึงตา (คนละ 1 ครั้ง/แมตช์)
  if (type === "sig") {
    const sig = activeMember.sigSkill ? SKILLS[activeMember.sigSkill] : null;
    if (!sig || activeMember.sigUsed) {
      return interaction.reply({
        content: "❌ มึงใช้สกิลประจำตัวในแมตช์นี้ไปแล้วเพื่อน!",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (sig.pvpCost > 0 && attackerTeam.stamina < sig.pvpCost) {
      return interaction.reply({
        content: `แรงทีมไม่พอใช้ **${sig.name}** (ต้องใช้ ${sig.pvpCost} แรง)`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attackerTeam.missedTurns = 0;
      activeMember.sigUsed = true;
      const logs = [];
      executeSignatureSpellInPvp(
        activeMember.sigSkill,
        attackerTeam,
        defenderTeam,
        logs
      );

      if (defenderTeam.hp <= 0) {
        await finishTeamMatch(
          (payload) => interaction.update(payload),
          id,
          attackerTeam.key,
          logs.join("\n")
        );
        return true;
      }

      if (defenderTeam.burn > 0) {
        defenderTeam.hp = Math.max(0, defenderTeam.hp - 5);
        defenderTeam.burn -= 1;
        logs.push(`🔥 ${defenderTeam.name} โดนไฟไหม้ **-5 เลือด**`);
      }
      if (defenderTeam.bleed > 0) {
        defenderTeam.hp = Math.max(0, defenderTeam.hp - 6);
        defenderTeam.bleed -= 1;
        logs.push(`🩸 ${defenderTeam.name} เสียเลือดต่อเนื่อง **-6 เลือด**`);
      }
      if (defenderTeam.hp <= 0) {
        await finishTeamMatch(
          (payload) => interaction.update(payload),
          id,
          attackerTeam.key,
          logs.join("\n")
        );
        return true;
      }

      let nextTeamKey = defenderTeam.key;
      if (defenderTeam.stun > 0) {
        defenderTeam.stun -= 1;
        logs.push(`🧊 ${defenderTeam.name} โดนแช่แข็ง! ข้ามเทิร์นทันที!`);
        nextTeamKey = attackerTeam.key;
      }
      const nextTeam = nextTeamKey === "A" ? match.teamA : match.teamB;
      if (nextTeam.underdogStaminaRegen > 0) {
        nextTeam.stamina = Math.min(
          nextTeam.maxStamina,
          nextTeam.stamina + nextTeam.underdogStaminaRegen
        );
      }
      match.round += 1;
      match.activeTeamKey = nextTeamKey;
      const nextMember = pickNextMember(nextTeam);
      match.turnPlayerId = nextMember.id;
      drawRandomSpells(nextTeam, 3);

      await interaction.update({
        embeds: [buildTeamBattleEmbed(match, logs.join("\n"))],
        components: buildTeamBattleComponents(match, id),
      });
      resetTeamTurnTimeout(id, interaction.message);
    } finally {
      if (activeTeamBattles.has(id)) match.busy = false;
    }
    return true;
  }

  // ห้ามใช้ม้วนคาถาต้องห้ามในโหมด PvP วางแผน!
  if (type === "scroll") {
    return interaction.reply({
      content: "❌ โหมด PvP วางแผนห้ามใช้ม้วนคาถาต้องห้ามและอุปกรณ์ครับ *(ใช้ได้เฉพาะคาถาและน้ำยาเท่านั้น!)*",
      flags: MessageFlags.Ephemeral,
    });
  }

  // ร่ายคาถาปกติ / เกราะเวท / ยอมแพ้
  if (type === "act") {
    const action = parts[3];

    if (action === "surrender") {
      if (match.turnTimer) clearTimeout(match.turnTimer);
      match.turnToken += 1;
      match.busy = true;
      await finishTeamMatch(
        (payload) => interaction.update(payload),
        id,
        defenderTeam.key,
        `🏳️ <@${activeMember.id}> กดยอมแพ้แทน ${attackerTeam.displayTag}!`
      );
      return true;
    }

    const spell = SPELLS[action];
    if (!spell) return false;

    if (action !== "protego" && !attackerTeam.hand.includes(action)) {
      return interaction.reply({
        content: "คาถานี้ไม่ได้อยู่ในมือเทิร์นนี้เพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (spell.cost > 0 && attackerTeam.stamina < spell.cost) {
      return interaction.reply({
        content: "แรงทีมไม่พอแล้ว กด เกราะเวท (+25) ฟื้นแรงก่อนดิ๊",
        flags: MessageFlags.Ephemeral,
      });
    }
    if (typeof spell.limit === "number" && attackerTeam.usesLeft[action] <= 0) {
      return interaction.reply({
        content: "คาถานี้ทีมใช้ครบโควตาของแมตช์นี้แล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (match.turnTimer) clearTimeout(match.turnTimer);
    match.turnToken += 1;
    match.busy = true;
    match.message = interaction.message;

    try {
      attackerTeam.missedTurns = 0;
      await resolveTeamTurn(
        (payload) => interaction.update(payload),
        id,
        match,
        attackerTeam,
        defenderTeam,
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
