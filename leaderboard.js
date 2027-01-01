const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} = require("discord.js");
const {
  loadEconomy,
  loadRpgStats,
  loadPvpStats,
  loadCasinoStats,
  loadCrimeStats,
  loadWorkStats,
  loadMiningStats,
} = require("./storage");

const ASSETS_DIR = path.join(__dirname, "assets");
const LB_BANNER_FILE = path.join(ASSETS_DIR, "leaderboard-banner.png");
const LB_BANNER_NAME = "leaderboard-banner.png";

const AUTO_REFRESH_MS = 5 * 60 * 1000; // รีเฟรชกระดานอัตโนมัติทุก 5 นาที
const MANUAL_REFRESH_COOLDOWN_MS = 10 * 1000; // กันกดปุ่มรีเฟรชถี่เกิน 10 วิ
const GUILD_FETCH_TTL_MS = 2 * 60 * 1000;
const USER_NAME_TTL_MS = 10 * 60 * 1000;

// รายชื่อ User ID แอดมินที่ยกเว้นไม่ให้นำขึ้นกระดานอันดับ (เพิ่มผ่าน env LEADERBOARD_EXCLUDE_IDS ได้)
const DEFAULT_EXCLUDED_LB_IDS = ["534383658908385281"];

function getExcludedLeaderboardIds() {
  const extra = (process.env.LEADERBOARD_EXCLUDE_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_EXCLUDED_LB_IDS, ...extra]);
}

function isExcludedFromLeaderboard(uid) {
  if (!uid || String(uid).startsWith("__")) return true;
  return getExcludedLeaderboardIds().has(String(uid));
}

let autoRefreshTimer = null;
let lastManualRefreshAt = 0;
const guildFetchedAt = new Map(); // guildId -> timestamp
const resolvedNames = new Map(); // userId -> { name, updatedAt }

function escapeMd(text = "") {
  return String(text).replace(/([*_`~|\\])/g, "\\$1").trim();
}

function getTargetGuild(guild, client) {
  if (guild) return guild;
  return client?.guilds?.cache?.first() || null;
}

async function warmUserNames(userIds, { guild = null, client = null } = {}) {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return;

  const guildsToCheck = [];
  if (guild) guildsToCheck.push(guild);
  if (client?.guilds?.cache) {
    for (const g of client.guilds.cache.values()) {
      if (!guildsToCheck.some((x) => x.id === g.id)) guildsToCheck.push(g);
    }
  }

  const now = Date.now();
  for (const g of guildsToCheck) {
    const lastFetch = guildFetchedAt.get(g.id) || 0;
    const anyMissing = uniqueIds.some((id) => !resolvedNames.has(id) && !g.members.cache.has(id));
    if (anyMissing && now - lastFetch > GUILD_FETCH_TTL_MS) {
      guildFetchedAt.set(g.id, now);
      await g.members.fetch({ time: 6000 }).catch(() => {});
    }
    for (const id of uniqueIds) {
      if (resolvedNames.has(id) && now - resolvedNames.get(id).updatedAt < USER_NAME_TTL_MS) continue;
      const m = g.members.cache.get(id);
      if (m) {
        resolvedNames.set(id, {
          name: m.displayName || m.user?.globalName || m.user?.username || "",
          updatedAt: now,
        });
      }
    }
  }

  // Fallback สำหรับคนที่ไม่เจอในแคชสมาชิก (เช่น เคยเล่นแล้วออกเซิร์ฟไป หรือแคชยังไม่มา)
  if (client?.users) {
    let fetched = 0;
    for (const id of uniqueIds) {
      const cached = resolvedNames.get(id);
      if (cached && cached.name && now - cached.updatedAt < USER_NAME_TTL_MS) {
        continue;
      }
      if (fetched >= 15) break;
      fetched += 1;
      const u =
        client.users.cache.get(id) ||
        (await client.users.fetch(id).catch(() => null));
      if (u) {
        resolvedNames.set(id, {
          name: u.globalName || u.username || "",
          updatedAt: now,
        });
      }
    }
  }
}

function formatUserLabel(uid, { guild = null, client = null } = {}) {
  const targetGuild = getTargetGuild(guild, client);
  const member = targetGuild?.members?.cache?.get(uid);
  const rawName =
    member?.displayName ||
    resolvedNames.get(uid)?.name ||
    client?.users?.cache?.get(uid)?.globalName ||
    client?.users?.cache?.get(uid)?.username ||
    "";

  if (rawName) {
    return `**${escapeMd(rawName).slice(0, 32)}**`;
  }
  return `<@${uid}>`;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function fmtSigned(n) {
  const v = Math.floor(Number(n) || 0);
  return v >= 0 ? `+${v.toLocaleString()}` : v.toLocaleString();
}

function buildLeaderboardBannerAttachment() {
  if (!fs.existsSync(LB_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(LB_BANNER_FILE, {
      name: LB_BANNER_NAME,
    }),
    url: `attachment://${LB_BANNER_NAME}`,
  };
}

// ===== คำนวณอันดับครบทั้ง 7 หมวด =====
const CATEGORIES = {
  wealth: {
    key: "wealth",
    emoji: "💰",
    name: "มหาเศรษฐีฮอกวอตส์",
    short: "มหาเศรษฐี",
    color: 0xf1c40f,
    getRows() {
      const data = loadEconomy();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => {
          const cash = Number(u.galleons) || 0;
          const vault = Number(u.bankBalance) || 0;
          const total = cash + vault;
          return { uid, score: total, cash, vault, debt: Number(u.debt) || 0 };
        })
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score);
    },
    formatRow(r) {
      const vaultTag = r.vault > 0 ? ` *(สด ${fmt(r.cash)} • ฝาก ${fmt(r.vault)})*` : "";
      return `**${fmt(r.score)} G**${vaultTag}`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **${fmt(r.score)} G**`;
    },
  },

  dungeon: {
    key: "dungeon",
    emoji: "🏰",
    name: "ผู้พิชิตหอคอยฮอกวอตส์ (30 ชั้น)",
    short: "หอคอยฮอกวอตส์",
    color: 0x9b59b6,
    getRows() {
      const data = loadRpgStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          highest: Number(u.highestCleared) || 0,
          level: Number(u.level) || 1,
          bosses: Number(u.bossesKilled) || 0,
          runs: Number(u.clearedRuns) || 0,
        }))
        .filter((r) => r.highest > 0 || r.level > 1)
        .sort((a, b) => {
          if (b.highest !== a.highest) return b.highest - a.highest;
          if (b.level !== a.level) return b.level - a.level;
          return b.bosses - a.bosses;
        });
    },
    formatRow(r) {
      return `**ชั้น ${r.highest}/30** • **Lv.${r.level}** *(บอส ${r.bosses} ตัว)*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/30 • Lv.${r.level}**`;
    },
  },

  dungeon_de: {
    key: "dungeon_de",
    emoji: "☠️",
    name: "ผู้พิชิตป้อมผู้เสพความตาย (50 ชั้น)",
    short: "ป้อมผู้เสพความตาย",
    color: 0xc0392b,
    getRows() {
      const data = loadRpgStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          highest: Number(u.deHighestCleared) || 0,
          level: Number(u.level) || 1,
          bosses: Number(u.bossesKilled) || 0,
        }))
        .filter((r) => r.highest > 0)
        .sort((a, b) => {
          if (b.highest !== a.highest) return b.highest - a.highest;
          if (b.level !== a.level) return b.level - a.level;
          return b.bosses - a.bosses;
        });
    },
    formatRow(r) {
      return `**ชั้น ${r.highest}/50** • **Lv.${r.level}** *(บอส ${r.bosses} ตัว)*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/50 • Lv.${r.level}**`;
    },
  },

  dungeon_hl: {
    key: "dungeon_hl",
    emoji: "🕯️",
    name: "ผู้พิชิตเครื่องรางยมทูต (30 ชั้น)",
    short: "เครื่องรางยมทูต",
    color: 0x1abc9c,
    getRows() {
      const data = loadRpgStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          highest: Number(u.hlHighestCleared) || 0,
          level: Number(u.level) || 1,
          bosses: Number(u.bossesKilled) || 0,
        }))
        .filter((r) => r.highest > 0)
        .sort((a, b) => {
          if (b.highest !== a.highest) return b.highest - a.highest;
          if (b.level !== a.level) return b.level - a.level;
          return b.bosses - a.bosses;
        });
    },
    formatRow(r) {
      return `**ชั้น ${r.highest}/30** • **Lv.${r.level}** *(บอส ${r.bosses} ตัว)*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/30 • Lv.${r.level}**`;
    },
  },

  pvp: {
    key: "pvp",
    emoji: "⚔️",
    name: "ราชันย์ลานประลอง PvP",
    short: "ลานประลอง PvP",
    color: 0xe74c3c,
    getRows() {
      const data = loadPvpStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          wins: Number(u.wins) || 0,
          losses: Number(u.losses) || 0,
          streak: Number(u.streak) || 0,
          bestStreak: Number(u.bestStreak) || 0,
        }))
        .filter((r) => r.wins > 0 || r.losses > 0)
        .sort((a, b) => {
          if (b.wins !== a.wins) return b.wins - a.wins;
          if (b.bestStreak !== a.bestStreak) return b.bestStreak - a.bestStreak;
          return a.losses - b.losses;
        });
    },
    formatRow(r) {
      const total = r.wins + r.losses;
      const wr = total > 0 ? Math.round((r.wins / total) * 100) : 0;
      return `ชนะ **${r.wins}** / แพ้ ${r.losses} *(WR ${wr}% • 🔥 Best ${r.bestStreak})*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **ชนะ ${r.wins} ครั้ง** *(🔥 ${r.bestStreak})*`;
    },
  },

  casino: {
    key: "casino",
    emoji: "🎰",
    name: "เจ้าพ่อคาสิโนพ่อมด",
    short: "สายปั่นคาสิโน",
    color: 0x2ecc71,
    getRows() {
      const data = loadCasinoStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          netProfit: Number(u.netProfit) || 0,
          games: Number(u.games) || 0,
          biggestWin: Number(u.biggestWin) || 0,
          jackpots: Number(u.jackpots) || 0,
        }))
        .filter((r) => r.games > 0)
        .sort((a, b) => {
          if (b.netProfit !== a.netProfit) return b.netProfit - a.netProfit;
          return b.biggestWin - a.biggestWin;
        });
    },
    formatRow(r) {
      return `กำไรสุทธิ **${fmtSigned(r.netProfit)} G** *(เล่น ${r.games} ตา • แจ็กพอต ${r.jackpots})*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **${fmtSigned(r.netProfit)} G**`;
    },
  },

  heist: {
    key: "heist",
    emoji: "🥷",
    name: "โจรตัวพ่อกริงกอตส์",
    short: "โจรตัวพ่อ",
    color: 0xc0392b,
    getRows() {
      const data = loadCrimeStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          totalStolen: Number(u.totalStolen) || 0,
          heistsWon: Number(u.heistsWon) || 0,
          robsWon: Number(u.robsWon) || 0,
          timesJailed: Number(u.timesJailed) || 0,
        }))
        .filter((r) => r.totalStolen > 0)
        .sort((a, b) => b.totalStolen - a.totalStolen);
    },
    formatRow(r) {
      return `ปล้นรวม **${fmt(r.totalStolen)} G** *(สำเร็จ ${r.heistsWon + r.robsWon} • ติดคุก ${r.timesJailed})*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **${fmt(r.totalStolen)} G**`;
    },
  },

  work: {
    key: "work",
    emoji: "🌿",
    name: "ยอดพนักงานดีเด่นฮอกวอตส์",
    short: "ยอดพนักงาน",
    color: 0x27ae60,
    getRows() {
      const data = loadWorkStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          xp: Number(u.xp) || 0,
          level: Number(u.level) || 1,
          totalWorks: Number(u.totalWorks) || 0,
          successes: Number(u.successes) || 0,
        }))
        .filter((r) => r.totalWorks > 0 || r.xp > 0)
        .sort((a, b) => {
          if (b.xp !== a.xp) return b.xp - a.xp;
          return b.successes - a.successes;
        });
    },
    formatRow(r) {
      return `**Lv.${r.level}** • **${fmt(r.xp)} XP** *(ทำงาน ${r.totalWorks} ครั้ง)*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **Lv.${r.level} (${fmt(r.xp)} XP)**`;
    },
  },

  mine: {
    key: "mine",
    emoji: "⛏️",
    name: "ราชาเหมืองคริสตัล",
    short: "ราชาเหมือง",
    color: 0x1abc9c,
    getRows() {
      const data = loadMiningStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          gemsFound: Number(u.gemsFound) || 0,
          totalMines: Number(u.totalMines) || 0,
        }))
        .filter((r) => r.gemsFound > 0 || r.totalMines > 0)
        .sort((a, b) => {
          if (b.gemsFound !== a.gemsFound) return b.gemsFound - a.gemsFound;
          return b.totalMines - a.totalMines;
        });
    },
    formatRow(r) {
      return `ขุดเจอ **${fmt(r.gemsFound)} ชิ้น** *(ลงเหมือง ${fmt(r.totalMines)} รอบ)*`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **${fmt(r.gemsFound)} ชิ้น**`;
    },
  },

  hospital: {
    key: "hospital",
    emoji: "🏥",
    name: "ขาประจำห้องพยาบาล",
    short: "ขาประจำห้องพยาบาล",
    color: 0xe84393,
    getRows() {
      const data = loadRpgStats();
      return Object.entries(data)
        .filter(([uid, u]) => !isExcludedFromLeaderboard(uid) && u)
        .map(([uid, u]) => ({
          uid,
          visits: Number(u.hospitalVisits) || 0,
          paid: Number(u.hospitalPaid) || 0,
        }))
        .filter((r) => r.visits > 0)
        .sort((a, b) => {
          if (b.visits !== a.visits) return b.visits - a.visits;
          return b.paid - a.paid;
        });
    },
    formatRow(r) {
      const paidNote = r.paid > 0 ? ` *(จ่ายค่ารักษาแล้ว ${fmt(r.paid)} G)*` : "";
      return `โดนหามเข้า **${fmt(r.visits)} ครั้ง**${paidNote}`;
    },
    formatTop1(r, ctx) {
      return `${formatUserLabel(r.uid, ctx)} — **เข้า ${fmt(r.visits)} ครั้ง**`;
    },
  },
};

const CATEGORY_ORDER = [
  "wealth",
  "dungeon",
  "dungeon_de",
  "dungeon_hl",
  "pvp",
  "casino",
  "heist",
  "work",
  "mine",
  "hospital",
];

function buildCategorySelectRow(selectedKey = null) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("lb:select")
      .setPlaceholder("🏆 เลือกหมวดเพื่อดูตาราง Top 10 แบบละเอียด...")
      .addOptions(
        CATEGORY_ORDER.map((key) => {
          const c = CATEGORIES[key];
          return {
            label: `Top 10 ${c.name}`,
            description: `ดูอันดับ 1–10 หมวด${c.short}`,
            value: key,
            emoji: c.emoji,
            default: key === selectedKey,
          };
        })
      )
  );
}

// ===== แผง Dashboard หลักห้อง #หอเกียรติยศ =====
function buildLeaderboardPanelPayload(ctx = {}) {
  const banner = buildLeaderboardBannerAttachment();
  const medals = ["🥇", "🥈", "🥉", "`#4`", "`#5`"];

  // 1) แชมป์อันดับ 1 ของทุกหมวด (8 สาย)
  const champLines = CATEGORY_ORDER.map((key) => {
    const c = CATEGORIES[key];
    const rows = c.getRows();
    const top1 = rows[0] ? c.formatTop1(rows[0], ctx) : "*ยังไม่มีผู้ครองตำแหน่ง*";
    return `${c.emoji} **${c.short}:** ${top1}`;
  });

  // 2) Top 5 มหาเศรษฐี
  const wealthRows = CATEGORIES.wealth.getRows().slice(0, 5);
  const wealthText =
    wealthRows.length > 0
      ? wealthRows
          .map(
            (r, i) =>
              `${medals[i]} ${formatUserLabel(r.uid, ctx)} — **${fmt(r.score)} G**`
          )
          .join("\n")
      : "*ยังไม่มีข้อมูล*";

  // 3) Top 5 หอคอยฮอกวอตส์ (30 ชั้น)
  const dungeonRows = CATEGORIES.dungeon.getRows().slice(0, 5);
  const dungeonText =
    dungeonRows.length > 0
      ? dungeonRows
          .map(
            (r, i) =>
              `${medals[i]} ${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/30** (Lv.${r.level})`
          )
          .join("\n")
      : "*ยังไม่มีข้อมูล*";

  // 4) Top 5 ป้อมผู้เสพความตาย (50 ชั้น)
  const deRows = CATEGORIES.dungeon_de.getRows().slice(0, 5);
  const deText =
    deRows.length > 0
      ? deRows
          .map(
            (r, i) =>
              `${medals[i]} ${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/50** (Lv.${r.level})`
          )
          .join("\n")
      : "*ยังไม่มีผู้พิชิต*";

  // 5) Top 5 เครื่องรางยมทูต (30 ชั้น)
  const hlRows = CATEGORIES.dungeon_hl.getRows().slice(0, 5);
  const hlText =
    hlRows.length > 0
      ? hlRows
          .map(
            (r, i) =>
              `${medals[i]} ${formatUserLabel(r.uid, ctx)} — **ชั้น ${r.highest}/30** (Lv.${r.level})`
          )
          .join("\n")
      : "*ยังไม่มีผู้พิชิต*";

  const embed = new EmbedBuilder()
    .setTitle("🏆 หอเกียรติยศฮอกวอตส์ | Hogwarts Hall of Fame Dashboard")
    .setDescription(
      "กระดานจัดอันดับสดของพ่อมดแม่มดทั่วเซิร์ฟเวอร์ — เลือกหมวดจากเมนูด้านล่างเพื่อดู **Top 10** หรือกด **`🔍 อันดับของฉัน`** เพื่อเช็กอันดับตัวเองครบทุกสาย!\n\n" +
        `**👑 ทำเนียบแชมป์อันดับ 1 ประจำเซิร์ฟเวอร์ (${CATEGORY_ORDER.length} สาย):**\n` +
        champLines.join("\n")
    )
    .addFields(
      {
        name: "💰 Top 5 มหาเศรษฐี (ทรัพย์สินรวม)",
        value: wealthText,
        inline: true,
      },
      {
        name: "🏰 Top 5 หอคอยฮอกวอตส์ (30 ชั้น)",
        value: dungeonText,
        inline: true,
      },
      {
        name: "☠️ Top 5 ป้อมผู้เสพความตาย (50 ชั้น)",
        value: deText,
        inline: true,
      },
      {
        name: "🕯️ Top 5 เครื่องรางยมทูต (30 ชั้น)",
        value: hlText,
        inline: true,
      }
    )
    .setColor(0xf1c40f)
    .setTimestamp()
    .setFooter({
      text: "🏆 อัปเดตอัตโนมัติทุก 5 นาที • กดปุ่ม 🔄 รีเฟรชกระดาน หรือพิมพ์ !top / !rank ได้ทุกห้อง",
    });

  const files = [];
  if (banner) {
    embed.setImage(banner.url);
    files.push(banner.attachment);
  }

  const row1 = buildCategorySelectRow();
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("lb:myrank")
      .setLabel("อันดับของฉัน (My Rank)")
      .setEmoji("🔍")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("lb:cat:wealth")
      .setLabel("Top 10 เศรษฐี")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("lb:cat:dungeon")
      .setLabel("Top 10 ดันเจี้ยน")
      .setEmoji("🏰")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("lb:cat:pvp")
      .setLabel("Top 10 PvP")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("lb:refresh")
      .setLabel("รีเฟรชกระดาน")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2], files };
}

async function buildLeaderboardPanelPayloadResolved(ctx = {}) {
  const idsToWarm = [];
  for (const key of CATEGORY_ORDER) {
    const top1 = CATEGORIES[key].getRows()[0];
    if (top1) idsToWarm.push(top1.uid);
  }
  for (const r of CATEGORIES.wealth.getRows().slice(0, 5)) idsToWarm.push(r.uid);
  for (const r of CATEGORIES.dungeon.getRows().slice(0, 5)) idsToWarm.push(r.uid);
  for (const r of CATEGORIES.dungeon_de.getRows().slice(0, 5)) idsToWarm.push(r.uid);
  for (const r of CATEGORIES.dungeon_hl.getRows().slice(0, 5)) idsToWarm.push(r.uid);
  await warmUserNames(idsToWarm, ctx);
  return buildLeaderboardPanelPayload(ctx);
}

// ===== มุมมอง Top 10 แยกตามหมวด (Ephemeral หรือตอบคำสั่ง) =====
function buildCategoryLeaderboardPayload(catKey, viewerId = null, ctx = {}) {
  const cat = CATEGORIES[catKey] || CATEGORIES.wealth;
  const rows = cat.getRows();
  const medals = ["🥇", "🥈", "🥉"];

  let body;
  if (rows.length === 0) {
    body = "ยังไม่มีพ่อมดแม่มดติดอันดับในหมวดนี้เลยเพื่อน ลองประเดิมเป็นอันดับ 1 ดิ๊!";
  } else {
    body = rows
      .slice(0, 10)
      .map((r, idx) => {
        const icon = medals[idx] || `\`#${idx + 1}\``;
        const me = viewerId && r.uid === viewerId ? " ⬅️ *(คุณ)*" : "";
        return `${icon} ${formatUserLabel(r.uid, ctx)} — ${cat.formatRow(r)}${me}`;
      })
      .join("\n");

    if (viewerId) {
      const myIdx = rows.findIndex((r) => r.uid === viewerId);
      if (myIdx >= 10) {
        body += `\n\n📍 **อันดับของคุณ:** \`#${myIdx + 1}/${rows.length}\` — ${cat.formatRow(rows[myIdx])}`;
      } else if (myIdx === -1) {
        body += `\n\n📍 **อันดับของคุณ:** *ยังไม่มีสถิติในหมวดนี้*`;
      }
    }
  }

  const embed = new EmbedBuilder()
    .setTitle(`${cat.emoji} Top 10 ${cat.name}`)
    .setDescription(body)
    .setColor(cat.color)
    .setTimestamp()
    .setFooter({ text: `ผู้เล่นที่มีสถิติในหมวดนี้ทั้งหมด ${rows.length} คน` });

  const row1 = buildCategorySelectRow(cat.key);
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("lb:myrank")
      .setLabel("เช็กอันดับทุกสายของฉัน")
      .setEmoji("🔍")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

async function buildCategoryLeaderboardPayloadResolved(
  catKey,
  viewerId = null,
  ctx = {}
) {
  const cat = CATEGORIES[catKey] || CATEGORIES.wealth;
  const ids = cat
    .getRows()
    .slice(0, 10)
    .map((r) => r.uid);
  if (viewerId) ids.push(viewerId);
  await warmUserNames(ids, ctx);
  return buildCategoryLeaderboardPayload(catKey, viewerId, ctx);
}

// ===== มุมมอง "อันดับของฉัน" ครบทั้ง 7 หมวดในหน้าเดียว! =====
function buildUserRankCardPayload(targetId, displayName) {
  const excludedNote = isExcludedFromLeaderboard(targetId)
    ? "🛡️ *บัญชีแอดมินนี้ถูกยกเว้นไม่แสดงชื่อบนกระดานอันดับสาธารณะ*\n\n"
    : "";
  const lines = CATEGORY_ORDER.map((key) => {
    const c = CATEGORIES[key];
    const rows = c.getRows();
    const idx = rows.findIndex((r) => r.uid === targetId);
    if (idx === -1) {
      return `${c.emoji} **${c.short}:** *ยังไม่ติดอันดับ*`;
    }
    const medal = idx === 0 ? "🥇 " : idx === 1 ? "🥈 " : idx === 2 ? "🥉 " : "";
    return `${c.emoji} **${c.short}:** ${medal}**อันดับ #${idx + 1}** / ${rows.length} คน — ${c.formatRow(rows[idx])}`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`🔍 สรุปอันดับทุกสายของ ${displayName}`)
    .setDescription(`${excludedNote}${lines.join("\n")}`)
    .setColor(0x3498db)
    .setTimestamp()
    .setFooter({ text: "🏆 หอเกียรติยศฮอกวอตส์ • เลือกดู Top 10 ของแต่ละหมวดได้จากเมนูด้านล่าง" });

  return {
    embeds: [embed],
    components: [buildCategorySelectRow()],
  };
}

// ===== Auto-Refresh กระดานทุก 5 นาที =====
function startLeaderboardAutoRefresh(syncFn) {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = setInterval(async () => {
    try {
      await syncFn();
    } catch (err) {
      console.error("[Leaderboard Auto-Refresh Error]", err?.message || err);
    }
  }, AUTO_REFRESH_MS);
  autoRefreshTimer.unref?.();
}

function cleanupLeaderboardOnShutdown() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

// ===== Chat Commands (!top / !rank / !leaderboard / !อันดับ) =====
function isLeaderboardCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!top" ||
    cmd === "!leaderboard" ||
    cmd === "!lb" ||
    cmd === "!rank" ||
    cmd === "!myrank" ||
    cmd === "!อันดับ" ||
    cmd === "!อันดับฉัน"
  );
}

const CAT_ALIASES = {
  wealth: "wealth",
  money: "wealth",
  gold: "wealth",
  rich: "wealth",
  เงิน: "wealth",
  เศรษฐี: "wealth",
  dungeon: "dungeon",
  tower: "dungeon",
  level: "dungeon",
  lv: "dungeon",
  ดัน: "dungeon",
  ดันเจี้ยน: "dungeon",
  deatheater: "dungeon_de",
  de: "dungeon_de",
  ผู้เสพ: "dungeon_de",
  ป้อม: "dungeon_de",
  hallows: "dungeon_hl",
  hl: "dungeon_hl",
  ยมทูต: "dungeon_hl",
  เครื่องราง: "dungeon_hl",
  pvp: "pvp",
  duel: "pvp",
  ประลอง: "pvp",
  casino: "casino",
  คาสิโน: "casino",
  heist: "heist",
  rob: "heist",
  crime: "heist",
  ปล้น: "heist",
  โจร: "heist",
  work: "work",
  job: "work",
  ทำงาน: "work",
  mine: "mine",
  mining: "mine",
  เหมือง: "mine",
  ขุดแร่: "mine",
  hospital: "hospital",
  hosp: "hospital",
  heal: "hospital",
  พยาบาล: "hospital",
  ห้องพยาบาล: "hospital",
  เจ็บ: "hospital",
};

async function handleLeaderboardCommand(message) {
  const parts = message.content.trim().split(/\s+/);
  const cmd = parts[0]?.toLowerCase();
  const arg = (parts[1] || "").toLowerCase();
  const ctx = { guild: message.guild, client: message.client };

  if (cmd === "!rank" || cmd === "!myrank" || cmd === "!อันดับฉัน") {
    const target = message.mentions.users.first() || message.author;
    const member = message.guild?.members?.cache?.get(target.id);
    const name = member?.displayName || target.displayName || target.username;
    return message.reply(buildUserRankCardPayload(target.id, name));
  }

  const matchedCat = CAT_ALIASES[arg];
  if (matchedCat) {
    const payload = await buildCategoryLeaderboardPayloadResolved(
      matchedCat,
      message.author.id,
      ctx
    );
    return message.reply(payload);
  }

  const payload = await buildLeaderboardPanelPayloadResolved(ctx);
  return message.reply(payload);
}

// ===== Interaction Handler =====
async function handleLeaderboardInteraction(interaction) {
  const cid = interaction.customId || "";
  if (!cid.startsWith("lb:")) return false;

  const userId = interaction.user.id;
  const ctx = { guild: interaction.guild, client: interaction.client };
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;
  const isFromEphemeral = interaction.message?.flags?.has(
    MessageFlags.Ephemeral
  );

  if (interaction.isStringSelectMenu() && cid === "lb:select") {
    const catKey = interaction.values[0];
    if (isFromEphemeral) {
      await interaction.deferUpdate();
      const payload = await buildCategoryLeaderboardPayloadResolved(
        catKey,
        userId,
        ctx
      );
      await interaction.editReply(payload);
    } else {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const payload = await buildCategoryLeaderboardPayloadResolved(
        catKey,
        userId,
        ctx
      );
      await interaction.editReply(payload);
    }
    return true;
  }

  if (!interaction.isButton()) return false;

  const parts = cid.split(":");
  const action = parts[1];

  if (action === "myrank") {
    const payload = buildUserRankCardPayload(userId, displayName);
    if (isFromEphemeral) {
      await interaction.update(payload);
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (action === "cat") {
    const catKey = parts[2];
    if (isFromEphemeral) {
      await interaction.deferUpdate();
      const payload = await buildCategoryLeaderboardPayloadResolved(
        catKey,
        userId,
        ctx
      );
      await interaction.editReply(payload);
    } else {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const payload = await buildCategoryLeaderboardPayloadResolved(
        catKey,
        userId,
        ctx
      );
      await interaction.editReply(payload);
    }
    return true;
  }

  if (action === "refresh") {
    const now = Date.now();
    if (now - lastManualRefreshAt < MANUAL_REFRESH_COOLDOWN_MS) {
      const waitSec = Math.ceil(
        (MANUAL_REFRESH_COOLDOWN_MS - (now - lastManualRefreshAt)) / 1000
      );
      await interaction.reply({
        content: `⏳ กระดานเพิ่งอัปเดตไปหยกๆ รออีก **${waitSec} วิ** ค่อยกดรีเฟรชใหม่นะเพื่อน`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    lastManualRefreshAt = now;
    await interaction.deferUpdate();
    const fresh = await buildLeaderboardPanelPayloadResolved(ctx);
    const editPayload =
      fresh.files && fresh.files.length > 0
        ? { ...fresh, attachments: [] }
        : fresh;
    await interaction.editReply(editPayload);
    return true;
  }

  return false;
}

module.exports = {
  CATEGORIES,
  CATEGORY_ORDER,
  isExcludedFromLeaderboard,
  isLeaderboardCommand,
  buildLeaderboardPanelPayload,
  buildLeaderboardPanelPayloadResolved,
  buildCategoryLeaderboardPayload,
  buildCategoryLeaderboardPayloadResolved,
  buildUserRankCardPayload,
  handleLeaderboardCommand,
  handleLeaderboardInteraction,
  startLeaderboardAutoRefresh,
  cleanupLeaderboardOnShutdown,
};
