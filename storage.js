const fs = require("fs");
const path = require("path");

const START_GALLEONS = 1000;

// แยกโฟลเดอร์เก็บข้อมูลออกจากโค้ด (บน Railway ตั้ง DATA_DIR=/data ผูกกับ Volume ได้เลย ข้อมูลจะไม่หายตอนอัปเดตโค้ด)
const DATA_DIR =
  process.env.DATA_DIR?.trim() || path.join(__dirname, "data");
const PVP_STATS_FILE = path.join(DATA_DIR, "pvp-stats.json");
const ECONOMY_FILE = path.join(DATA_DIR, "economy.json");
const WORK_STATS_FILE = path.join(DATA_DIR, "work-stats.json");
const CASINO_STATS_FILE = path.join(DATA_DIR, "casino-stats.json");
const MINING_STATS_FILE = path.join(DATA_DIR, "mining-stats.json");
const CRIME_STATS_FILE = path.join(DATA_DIR, "crime-stats.json");
const RPG_STATS_FILE = path.join(DATA_DIR, "rpg-stats.json");
const PETS_FILE = path.join(DATA_DIR, "pets-stats.json");
const ANGPAO_FILE = path.join(DATA_DIR, "angpao.json");
const PANELS_FILE = path.join(DATA_DIR, "panels.json");

const FLUSH_DEBOUNCE_MS = 1200; // รวมรอบเขียนไฟล์ภายใน 1.2 วิ ลด Disk I/O บน Railway
const FLUSH_MAX_WAIT_MS = 4000; // บังคับเขียนอย่างน้อยทุก 4 วิแม้มีคนกดรัวต่อเนื่อง

const jsonCache = new Map(); // filePath -> parsed object (In-Memory Read Cache)
const dirtyFiles = new Set(); // filePath ที่มีการแก้ไขและรอเขียนลงดิสก์
const flushTimers = new Map(); // filePath -> debounce timer
const firstDirtyAt = new Map(); // filePath -> timestamp แรกที่เริ่ม dirty
const cacheMetrics = {
  hits: 0,
  diskReads: 0,
  saveCalls: 0,
  diskWrites: 0,
};

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getBackupPath(filePath) {
  return filePath.replace(/\.json$/i, ".bak.json");
}

function readJsonFromDisk(filePath) {
  cacheMetrics.diskReads += 1;
  const backupPath = getBackupPath(filePath);

  for (const target of [filePath, backupPath]) {
    if (!fs.existsSync(target)) continue;
    try {
      const raw = fs.readFileSync(target, "utf8");
      if (!raw.trim()) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        if (target === backupPath) {
          console.warn(
            `[Storage] ไฟล์หลักเสียหาย กู้คืนข้อมูลจากไฟล์สำรอง: ${path.basename(backupPath)}`
          );
        }
        return parsed;
      }
    } catch (err) {
      console.error(`[Storage Read Error] ${path.basename(target)}:`, err.message);
    }
  }

  return {};
}

function readJsonSafe(filePath) {
  if (jsonCache.has(filePath)) {
    cacheMetrics.hits += 1;
    return jsonCache.get(filePath);
  }
  const parsed = readJsonFromDisk(filePath);
  jsonCache.set(filePath, parsed);
  return parsed;
}

// เขียนไฟล์แบบ Atomic (เขียน .tmp แล้วค่อยสลับชื่อ) + สำรองไฟล์เก่าอัตโนมัติ กันไฟล์พังหรือถูกเขียนทับไม่สมบูรณ์
function writeJsonAtomic(filePath, data) {
  try {
    ensureDataDir();
    const tmpPath = `${filePath}.tmp`;
    const backupPath = getBackupPath(filePath);
    const serialized = JSON.stringify(data, null, 2);

    if (fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, backupPath);
      } catch {}
    }

    fs.writeFileSync(tmpPath, serialized, "utf8");
    fs.renameSync(tmpPath, filePath);
    cacheMetrics.diskWrites += 1;
  } catch (err) {
    console.error(`[Storage Write Error] ${path.basename(filePath)}:`, err.message);
  }
}

function flushFileNow(filePath) {
  const timer = flushTimers.get(filePath);
  if (timer) {
    clearTimeout(timer);
    flushTimers.delete(filePath);
  }
  firstDirtyAt.delete(filePath);
  if (!dirtyFiles.delete(filePath)) return false;
  if (!jsonCache.has(filePath)) return false;
  writeJsonAtomic(filePath, jsonCache.get(filePath));
  return true;
}

function saveJsonCached(filePath, data, { immediate = false } = {}) {
  cacheMetrics.saveCalls += 1;
  jsonCache.set(filePath, data);
  dirtyFiles.add(filePath);

  if (immediate) {
    flushFileNow(filePath);
    return;
  }

  const now = Date.now();
  if (!firstDirtyAt.has(filePath)) {
    firstDirtyAt.set(filePath, now);
  }
  const elapsed = now - firstDirtyAt.get(filePath);
  if (elapsed >= FLUSH_MAX_WAIT_MS) {
    flushFileNow(filePath);
    return;
  }

  const oldTimer = flushTimers.get(filePath);
  if (oldTimer) clearTimeout(oldTimer);
  const waitMs = Math.min(FLUSH_DEBOUNCE_MS, FLUSH_MAX_WAIT_MS - elapsed);
  const timer = setTimeout(() => {
    flushFileNow(filePath);
  }, Math.max(50, waitMs));
  timer.unref?.();
  flushTimers.set(filePath, timer);
}

// บังคับเขียนทุกไฟล์ที่ค้างอยู่ใน Cache ลงดิสก์ทันที (เรียกตอนปิดบอท / รีสตาร์ท / รีเฟรช)
function flushAllCaches() {
  let flushed = 0;
  for (const filePath of [...dirtyFiles]) {
    if (flushFileNow(filePath)) flushed += 1;
  }
  return flushed;
}

function getCacheStats() {
  return {
    cachedFiles: jsonCache.size,
    dirtyFiles: dirtyFiles.size,
    hits: cacheMetrics.hits,
    diskReads: cacheMetrics.diskReads,
    saveCalls: cacheMetrics.saveCalls,
    diskWrites: cacheMetrics.diskWrites,
  };
}

process.on("beforeExit", () => {
  flushAllCaches();
});

process.on("exit", () => {
  flushAllCaches();
});

// ย้ายข้อมูลจาก stats.json เวอร์ชันเก่าอัตโนมัติ (รันครั้งเดียวถ้ามีไฟล์เก่าอยู่)
function migrateLegacyStatsIfNeeded() {
  const legacyPath =
    process.env.STATS_FILE_PATH?.trim() || path.join(__dirname, "stats.json");
  if (!fs.existsSync(legacyPath)) return;
  if (fs.existsSync(PVP_STATS_FILE) || fs.existsSync(ECONOMY_FILE)) return;

  try {
    const raw = fs.readFileSync(legacyPath, "utf8");
    if (!raw.trim()) return;
    const legacy = JSON.parse(raw);
    if (!legacy || typeof legacy !== "object") return;

    const pvpStats = {};
    const economy = {};

    for (const [userId, entry] of Object.entries(legacy)) {
      if (!entry || typeof entry !== "object") continue;
      pvpStats[userId] = {
        wins: typeof entry.wins === "number" ? entry.wins : 0,
        losses: typeof entry.losses === "number" ? entry.losses : 0,
        streak: typeof entry.streak === "number" ? entry.streak : 0,
        bestStreak: typeof entry.bestStreak === "number" ? entry.bestStreak : 0,
      };
      economy[userId] = {
        galleons:
          typeof entry.galleons === "number" ? entry.galleons : START_GALLEONS,
        debt: typeof entry.debt === "number" ? entry.debt : 0,
        lastDaily: typeof entry.lastDaily === "number" ? entry.lastDaily : 0,
        equippedWand: entry.equippedWand ?? null,
        inventory:
          entry.inventory && typeof entry.inventory === "object"
            ? entry.inventory
            : {},
      };
    }

    writeJsonAtomic(PVP_STATS_FILE, pvpStats);
    writeJsonAtomic(ECONOMY_FILE, economy);
    fs.renameSync(legacyPath, `${legacyPath}.migrated`);
    console.log(
      `[Storage] ย้ายข้อมูลจาก stats.json เก่าไปที่ ${DATA_DIR} เรียบร้อยแล้ว`
    );
  } catch (err) {
    console.error("[Storage Migration Error]", err.message);
  }
}

migrateLegacyStatsIfNeeded();

// ===== PvP Stats (data/pvp-stats.json) =====
function loadPvpStats() {
  return readJsonSafe(PVP_STATS_FILE);
}

function savePvpStats(stats) {
  saveJsonCached(PVP_STATS_FILE, stats);
}

function getPvpUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = { wins: 0, losses: 0, streak: 0, bestStreak: 0 };
  }
  const u = stats[userId];
  if (typeof u.wins !== "number") u.wins = 0;
  if (typeof u.losses !== "number") u.losses = 0;
  if (typeof u.streak !== "number") u.streak = 0;
  if (typeof u.bestStreak !== "number") u.bestStreak = 0;
  return u;
}

// ===== Economy / Shop / Gringotts Bank (data/economy.json) =====
function loadEconomy() {
  return readJsonSafe(ECONOMY_FILE);
}

function saveEconomy(economy) {
  saveJsonCached(ECONOMY_FILE, economy);
}

function getEconomyUser(economy, userId) {
  if (!economy[userId] || typeof economy[userId] !== "object") {
    economy[userId] = {
      galleons: START_GALLEONS,
      bankBalance: 0,
      lastInterestAt: 0,
      debt: 0,
      lastDaily: 0,
      equippedWand: null,
      equippedArmor: null,
      equippedRing: null,
      equippedNecklace: null,
      equippedBracelet: null,
      equippedArmors: [],
      equippedRings: [],
      equippedNecklaces: [],
      equippedBracelets: [],
      gachaPity: 0,
      gachaPulls: 0,
      buffs: {},
      inventory: {},
      customItems: {},
      gems: {},
      wandUpgrades: {},
      stamina: 100,
      staminaUpdatedAt: Date.now(),
    };
  }
  const u = economy[userId];
  if (typeof u.galleons !== "number") u.galleons = START_GALLEONS;
  if (typeof u.bankBalance !== "number" || u.bankBalance < 0) u.bankBalance = 0;
  if (typeof u.lastInterestAt !== "number") u.lastInterestAt = 0;
  if (typeof u.debt !== "number") u.debt = 0;
  if (typeof u.lastDaily !== "number") u.lastDaily = 0;
  if (u.equippedWand === undefined) u.equippedWand = null;
  if (u.equippedArmor === undefined) u.equippedArmor = null;
  if (u.equippedRing === undefined) u.equippedRing = null;
  if (u.equippedNecklace === undefined) u.equippedNecklace = null;
  if (u.equippedBracelet === undefined) u.equippedBracelet = null;
  if (!Array.isArray(u.equippedArmors)) {
    u.equippedArmors = u.equippedArmor ? [u.equippedArmor] : [];
  }
  if (!Array.isArray(u.equippedRings)) {
    u.equippedRings = u.equippedRing ? [u.equippedRing] : [];
  }
  if (!Array.isArray(u.equippedNecklaces)) {
    u.equippedNecklaces = u.equippedNecklace ? [u.equippedNecklace] : [];
  }
  if (!Array.isArray(u.equippedBracelets)) {
    u.equippedBracelets = u.equippedBracelet ? [u.equippedBracelet] : [];
  }
  if (typeof u.gachaPity !== "number" || u.gachaPity < 0) u.gachaPity = 0;
  if (typeof u.gachaPulls !== "number" || u.gachaPulls < 0) u.gachaPulls = 0;
  if (!u.buffs || typeof u.buffs !== "object") u.buffs = {};
  if (!u.inventory || typeof u.inventory !== "object") u.inventory = {};
  if (!u.customItems || typeof u.customItems !== "object") u.customItems = {};
  if (!u.gems || typeof u.gems !== "object") u.gems = {};
  if (!u.wandUpgrades || typeof u.wandUpgrades !== "object") u.wandUpgrades = {};
  if (typeof u.stamina !== "number") u.stamina = 100;
  if (typeof u.staminaUpdatedAt !== "number") u.staminaUpdatedAt = Date.now();
  return u;
}

// ===== Work / Career Stats (data/work-stats.json) =====
function loadWorkStats() {
  return readJsonSafe(WORK_STATS_FILE);
}

function saveWorkStats(stats) {
  saveJsonCached(WORK_STATS_FILE, stats);
}

function getWorkUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      xp: 0,
      level: 1,
      totalWorks: 0,
      successes: 0,
      lastWork: 0,
      cooldowns: {},
    };
  }
  const u = stats[userId];
  if (typeof u.xp !== "number") u.xp = 0;
  if (typeof u.level !== "number" || u.level < 1) u.level = 1;
  if (typeof u.totalWorks !== "number") u.totalWorks = 0;
  if (typeof u.successes !== "number") u.successes = 0;
  if (typeof u.lastWork !== "number") u.lastWork = 0;
  if (!u.cooldowns || typeof u.cooldowns !== "object") u.cooldowns = {};
  return u;
}

// ===== Casino Stats (data/casino-stats.json) =====
function loadCasinoStats() {
  return readJsonSafe(CASINO_STATS_FILE);
}

function saveCasinoStats(stats) {
  saveJsonCached(CASINO_STATS_FILE, stats);
}

function getCasinoUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      games: 0,
      wins: 0,
      losses: 0,
      wagered: 0,
      netProfit: 0,
      biggestWin: 0,
      jackpots: 0,
    };
  }
  const u = stats[userId];
  if (typeof u.games !== "number") u.games = 0;
  if (typeof u.wins !== "number") u.wins = 0;
  if (typeof u.losses !== "number") u.losses = 0;
  if (typeof u.wagered !== "number") u.wagered = 0;
  if (typeof u.netProfit !== "number") u.netProfit = 0;
  if (typeof u.biggestWin !== "number") u.biggestWin = 0;
  if (typeof u.jackpots !== "number") u.jackpots = 0;
  return u;
}

// ===== Mining Stats (data/mining-stats.json) =====
function loadMiningStats() {
  return readJsonSafe(MINING_STATS_FILE);
}

function saveMiningStats(stats) {
  saveJsonCached(MINING_STATS_FILE, stats);
}

function getMiningUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      pickaxe: null,
      lastMine: 0,
      totalMines: 0,
      gemsFound: 0,
      upgradesAttempted: 0,
      upgradesSucceeded: 0,
    };
  }
  const u = stats[userId];
  if (u.pickaxe === undefined) u.pickaxe = null;
  if (typeof u.lastMine !== "number") u.lastMine = 0;
  if (typeof u.totalMines !== "number") u.totalMines = 0;
  if (typeof u.gemsFound !== "number") u.gemsFound = 0;
  if (typeof u.upgradesAttempted !== "number") u.upgradesAttempted = 0;
  if (typeof u.upgradesSucceeded !== "number") u.upgradesSucceeded = 0;
  return u;
}

// ===== Crime & Jail Stats (data/crime-stats.json) =====
function loadCrimeStats() {
  return readJsonSafe(CRIME_STATS_FILE);
}

function saveCrimeStats(stats) {
  saveJsonCached(CRIME_STATS_FILE, stats);
}

function getCrimeUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      jailUntil: 0,
      jailReason: "",
      bailCost: 0,
      lastEscapeAttempt: 0,
      lastHeist: 0,
      lastRob: 0,
      robShieldUntil: 0,
      heistsTotal: 0,
      heistsWon: 0,
      robsTotal: 0,
      robsWon: 0,
      timesJailed: 0,
      escapesWon: 0,
      totalStolen: 0,
    };
  }
  const u = stats[userId];
  if (typeof u.jailUntil !== "number") u.jailUntil = 0;
  if (typeof u.jailReason !== "string") u.jailReason = "";
  if (typeof u.bailCost !== "number") u.bailCost = 0;
  if (typeof u.lastEscapeAttempt !== "number") u.lastEscapeAttempt = 0;
  if (typeof u.lastHeist !== "number") u.lastHeist = 0;
  if (typeof u.lastRob !== "number") u.lastRob = 0;
  if (typeof u.robShieldUntil !== "number") u.robShieldUntil = 0;
  if (typeof u.heistsTotal !== "number") u.heistsTotal = 0;
  if (typeof u.heistsWon !== "number") u.heistsWon = 0;
  if (typeof u.robsTotal !== "number") u.robsTotal = 0;
  if (typeof u.robsWon !== "number") u.robsWon = 0;
  if (typeof u.timesJailed !== "number") u.timesJailed = 0;
  if (typeof u.escapesWon !== "number") u.escapesWon = 0;
  if (typeof u.totalStolen !== "number") u.totalStolen = 0;
  return u;
}

// ===== RPG Dungeon & Hospital Stats (data/rpg-stats.json) =====
function loadRpgStats() {
  return readJsonSafe(RPG_STATS_FILE);
}

function saveRpgStats(stats) {
  saveJsonCached(RPG_STATS_FILE, stats);
}

function getRpgUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      level: 1,
      xp: 0,
      maxFloor: 1,
      highestCleared: 0,
      deMaxFloor: 1,
      deHighestCleared: 0,
      hlMaxFloor: 1,
      hlHighestCleared: 0,
      specialty: null,
      skillUpgrades: {},
      clearedRuns: 0,
      bossesKilled: 0,
      injuredUntil: 0,
      injurySeverity: null,
      injuryReason: "",
      healCost: 0,
      hospitalVisits: 0,
      hospitalPaid: 0,
      visitedBy: {},
      hpBuff: 0,
      lastFreeNap: 0,
      learnedSkills: ["slash", "heavy", "shield", "heal"],
      dungeonLoadout: ["slash", "heavy", "shield", "heal"],
      pvpSignature: "slash",
    };
  }
  const u = stats[userId];
  if (typeof u.level !== "number" || u.level < 1) u.level = 1;
  if (typeof u.xp !== "number" || u.xp < 0) u.xp = 0;
  if (typeof u.maxFloor !== "number" || u.maxFloor < 1) u.maxFloor = 1;
  if (typeof u.highestCleared !== "number") u.highestCleared = 0;
  if (typeof u.deMaxFloor !== "number" || u.deMaxFloor < 1) u.deMaxFloor = 1;
  if (typeof u.deHighestCleared !== "number" || u.deHighestCleared < 0) u.deHighestCleared = 0;
  if (typeof u.hlMaxFloor !== "number" || u.hlMaxFloor < 1) u.hlMaxFloor = 1;
  if (typeof u.hlHighestCleared !== "number" || u.hlHighestCleared < 0) u.hlHighestCleared = 0;
  if (typeof u.specialty !== "string") u.specialty = null;
  if (!u.skillUpgrades || typeof u.skillUpgrades !== "object") u.skillUpgrades = {};
  if (typeof u.clearedRuns !== "number") u.clearedRuns = 0;
  if (typeof u.bossesKilled !== "number") u.bossesKilled = 0;
  if (typeof u.injuredUntil !== "number") u.injuredUntil = 0;
  if (u.injurySeverity === undefined) u.injurySeverity = null;
  if (typeof u.injuryReason !== "string") u.injuryReason = "";
  if (typeof u.healCost !== "number") u.healCost = 0;
  if (typeof u.hospitalVisits !== "number") u.hospitalVisits = 0;
  if (typeof u.hospitalPaid !== "number") u.hospitalPaid = 0;
  if (!u.visitedBy || typeof u.visitedBy !== "object") u.visitedBy = {};
  if (typeof u.hpBuff !== "number") u.hpBuff = 0;
  if (typeof u.lastFreeNap !== "number") u.lastFreeNap = 0;
  if (!Array.isArray(u.learnedSkills) || u.learnedSkills.length === 0) {
    u.learnedSkills = ["slash", "heavy", "shield", "heal"];
  }
  if (!Array.isArray(u.dungeonLoadout) || u.dungeonLoadout.length === 0) {
    u.dungeonLoadout = ["slash", "heavy", "shield", "heal"];
  }
  if (typeof u.pvpSignature !== "string" || !u.pvpSignature) {
    u.pvpSignature = "slash";
  }
  return u;
}

// ===== Magical Creatures / Pets Stats (data/pets-stats.json) =====
function loadPetStats() {
  return readJsonSafe(PETS_FILE);
}

function savePetStats(stats) {
  saveJsonCached(PETS_FILE, stats);
}

function getPetUser(stats, userId) {
  if (!stats[userId] || typeof stats[userId] !== "object") {
    stats[userId] = {
      barnSlots: 3,
      pets: [],
      activeCompanionId: null,
      showcasePetId: null,
      arenaWins: 0,
      arenaLosses: 0,
      totalHarvests: 0,
      petSeq: 1,
    };
  }
  const u = stats[userId];
  if (typeof u.barnSlots !== "number" || u.barnSlots < 3) u.barnSlots = 3;
  if (!Array.isArray(u.pets)) u.pets = [];
  if (u.activeCompanionId === undefined) u.activeCompanionId = null;
  if (u.showcasePetId === undefined) u.showcasePetId = null;
  if (typeof u.arenaWins !== "number") u.arenaWins = 0;
  if (typeof u.arenaLosses !== "number") u.arenaLosses = 0;
  if (typeof u.totalHarvests !== "number") u.totalHarvests = 0;
  if (typeof u.petSeq !== "number" || u.petSeq < 1) u.petSeq = u.pets.length + 1;
  return u;
}

// ===== Admin Reset Helpers (ไม่ลบ panels.json เพื่อไม่ให้แผงปุ่มกดทุกห้องพัง) =====
function resetAllPlayerData({ includeStats = true } = {}) {
  saveJsonCached(ECONOMY_FILE, {}, { immediate: true });
  if (includeStats) {
    saveJsonCached(PVP_STATS_FILE, {}, { immediate: true });
    saveJsonCached(WORK_STATS_FILE, {}, { immediate: true });
    saveJsonCached(CASINO_STATS_FILE, {}, { immediate: true });
    saveJsonCached(MINING_STATS_FILE, {}, { immediate: true });
    saveJsonCached(CRIME_STATS_FILE, {}, { immediate: true });
    saveJsonCached(RPG_STATS_FILE, {}, { immediate: true });
    saveJsonCached(PETS_FILE, {}, { immediate: true });
  }
}

function resetUserData(userId, { includeStats = true } = {}) {
  const eco = loadEconomy();
  delete eco[userId];
  saveJsonCached(ECONOMY_FILE, eco, { immediate: true });

  if (includeStats) {
    const pvp = loadPvpStats();
    delete pvp[userId];
    saveJsonCached(PVP_STATS_FILE, pvp, { immediate: true });

    const work = loadWorkStats();
    delete work[userId];
    saveJsonCached(WORK_STATS_FILE, work, { immediate: true });

    const casino = loadCasinoStats();
    delete casino[userId];
    saveJsonCached(CASINO_STATS_FILE, casino, { immediate: true });

    const mining = loadMiningStats();
    delete mining[userId];
    saveJsonCached(MINING_STATS_FILE, mining, { immediate: true });

    const crime = loadCrimeStats();
    delete crime[userId];
    saveJsonCached(CRIME_STATS_FILE, crime, { immediate: true });

    const rpg = loadRpgStats();
    delete rpg[userId];
    saveJsonCached(RPG_STATS_FILE, rpg, { immediate: true });

    const pets = loadPetStats();
    delete pets[userId];
    saveJsonCached(PETS_FILE, pets, { immediate: true });
  }
}

// ===== ระบบอั่งเปา (data/angpao.json) =====
function loadAngpaos() {
  return readJsonSafe(ANGPAO_FILE);
}

function saveAngpaos(data) {
  saveJsonCached(ANGPAO_FILE, data);
}

// ===== UI Panels Message IDs (data/panels.json) =====
function loadPanels() {
  return readJsonSafe(PANELS_FILE);
}

function savePanels(panels) {
  saveJsonCached(PANELS_FILE, panels, { immediate: true });
}

module.exports = {
  DATA_DIR,
  PVP_STATS_FILE,
  ECONOMY_FILE,
  WORK_STATS_FILE,
  CASINO_STATS_FILE,
  MINING_STATS_FILE,
  CRIME_STATS_FILE,
  RPG_STATS_FILE,
  PETS_FILE,
  ANGPAO_FILE,
  PANELS_FILE,
  START_GALLEONS,
  flushAllCaches,
  getCacheStats,
  loadPvpStats,
  savePvpStats,
  getPvpUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadWorkStats,
  saveWorkStats,
  getWorkUser,
  loadCasinoStats,
  saveCasinoStats,
  getCasinoUser,
  loadMiningStats,
  saveMiningStats,
  getMiningUser,
  loadCrimeStats,
  saveCrimeStats,
  getCrimeUser,
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
  loadPetStats,
  savePetStats,
  getPetUser,
  loadAngpaos,
  saveAngpaos,
  resetAllPlayerData,
  resetUserData,
  loadPanels,
  savePanels,
};
