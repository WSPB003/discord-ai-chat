const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const {
  DATA_DIR,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadPetStats,
  savePetStats,
  getPetUser,
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
  flushAllCaches,
} = require("./storage");
const { addMoney, removeMoney, setMoney } = require("./bank");
const { ALL_GACHA_ITEM_KEYS, setGachaLocked } = require("./gacha");
const { SHOP_ITEMS, unequipItemIfDepleted } = require("./shop");
const { GEMS } = require("./mining");
const {
  PET_SPECIES,
  FOOD_KEYS,
  BARN_UPGRADE_COSTS,
  getPetDisplayName,
  getPetPower,
  syncAllUserPets,
  setPetsLocked,
} = require("./pets");

const GACHA_ITEM_KEYS = new Set(ALL_GACHA_ITEM_KEYS);
const GACHA_WAND_KEYS = new Set(
  [...GACHA_ITEM_KEYS].filter((k) => SHOP_ITEMS[k]?.type === "wand")
);

const PET_FOOD_KEY_SET = new Set(FOOD_KEYS || []);
const PET_EGG_KEY_SET = new Set(
  Object.entries(SHOP_ITEMS)
    .filter(([, it]) => it?.type === "egg")
    .map(([k]) => k)
);

function executeResetAllPets({ dryRun = false } = {}) {
  const eco = loadEconomy();
  const petStats = loadPetStats();

  const allUserIds = new Set([
    ...Object.keys(eco || {}),
    ...Object.keys(petStats || {}),
  ]);

  const affected = [];
  let totalPetsRemoved = 0;
  let totalFoodsRemoved = 0;
  let totalEggsRemoved = 0;
  let totalBarnsReset = 0;
  let totalRefunded = 0;

  for (const uid of allUserIds) {
    const u = eco[uid];
    const pUser = petStats[uid];
    if (!u && !pUser) continue;

    const removedPets = [];
    let petRefund = 0;
    if (pUser && Array.isArray(pUser.pets) && pUser.pets.length > 0) {
      for (const pet of pUser.pets) {
        const sp = PET_SPECIES[pet.species];
        const price = Number(sp?.shopPrice) || 0;
        petRefund += price;
        removedPets.push({
          name: getPetDisplayName(pet),
          species: sp?.name || pet.species,
          price,
        });
      }
    }

    const prevBarnSlots = Number(pUser?.barnSlots) || 3;
    let barnRefund = 0;
    if (prevBarnSlots > 3) {
      for (let s = 4; s <= prevBarnSlots; s++) {
        barnRefund += BARN_UPGRADE_COSTS[s] || 0;
      }
    }

    const removedFoods = [];
    let foodRefund = 0;
    const removedEggs = [];
    if (u?.inventory && typeof u.inventory === "object") {
      for (const [k, qty] of Object.entries(u.inventory)) {
        if (qty <= 0) continue;
        if (PET_FOOD_KEY_SET.has(k)) {
          const item = SHOP_ITEMS[k];
          const cost = (Number(item?.price) || 0) * qty;
          foodRefund += cost;
          removedFoods.push({ key: k, name: item?.name || k, qty, cost });
        } else if (PET_EGG_KEY_SET.has(k)) {
          const item = SHOP_ITEMS[k];
          removedEggs.push({ key: k, name: item?.name || k, qty });
        }
      }
    }

    if (
      removedPets.length === 0 &&
      barnRefund === 0 &&
      removedFoods.length === 0 &&
      removedEggs.length === 0
    ) {
      continue;
    }

    const refund = petRefund + barnRefund + foodRefund;
    totalRefunded += refund;
    totalPetsRemoved += removedPets.length;
    totalFoodsRemoved += removedFoods.reduce((s, f) => s + f.qty, 0);
    totalEggsRemoved += removedEggs.reduce((s, e) => s + e.qty, 0);
    if (prevBarnSlots > 3) totalBarnsReset += 1;

    if (!dryRun) {
      const targetEco = u || getEconomyUser(eco, uid);
      for (const f of removedFoods) delete targetEco.inventory[f.key];
      for (const e of removedEggs) delete targetEco.inventory[e.key];
      targetEco.galleons = (Number(targetEco.galleons) || 0) + refund;

      if (pUser) {
        pUser.pets = [];
        pUser.activeCompanionId = null;
        pUser.showcasePetId = null;
        pUser.barnSlots = 3;
      }
    }

    const curWallet = Number(u?.galleons) || 0;
    affected.push({
      userId: uid,
      petsRemoved: removedPets.map((p) => p.name),
      petRefund,
      prevBarnSlots,
      barnRefund,
      foodsRemoved: removedFoods.map((f) => `${f.name}×${f.qty}`),
      foodRefund,
      eggsRemoved: removedEggs.map((e) => `${e.name}×${e.qty}`),
      refund,
      newWallet: dryRun ? curWallet + refund : (Number(eco[uid]?.galleons) || 0),
    });
  }

  if (!dryRun) {
    saveEconomy(eco);
    savePetStats(petStats);
    flushAllCaches();
    console.log(
      `[Admin CLI] RESET ALL PETS: ${affected.length} users, -${totalPetsRemoved} pets, -${totalFoodsRemoved} foods, -${totalEggsRemoved} eggs, ${totalBarnsReset} barns reset, +${totalRefunded} G refunded`
    );
  }

  return {
    ok: true,
    action: "resetpets",
    dryRun,
    usersCount: affected.length,
    totalPetsRemoved,
    totalFoodsRemoved,
    totalEggsRemoved,
    totalBarnsReset,
    totalRefunded,
    affected,
  };
}

function executeGachaRollback({ refundPerPull = 2500, dryRun = false } = {}) {
  const rate = Math.max(0, Math.floor(Number(refundPerPull) || 0));
  const eco = loadEconomy();
  const petStats = loadPetStats();

  const allUserIds = new Set([
    ...Object.keys(eco || {}),
    ...Object.keys(petStats || {}),
  ]);

  const affected = [];
  let totalRefunded = 0;
  let totalItemsRemoved = 0;
  let totalPetsRemoved = 0;
  let totalBarnsReset = 0;

  for (const uid of allUserIds) {
    const u = eco[uid];
    const pUser = petStats[uid];
    if (!u && !pUser) continue;

    const pulls = Number(u?.gachaPulls) || 0;
    const removedItems = [];
    if (u?.inventory && typeof u.inventory === "object") {
      for (const [k, qty] of Object.entries(u.inventory)) {
        if (GACHA_ITEM_KEYS.has(k) && qty > 0) {
          removedItems.push({ key: k, name: SHOP_ITEMS[k]?.name || k, qty });
        }
      }
    }

    const hadArmor = Boolean(u?.equippedArmor || (u?.equippedArmors?.length > 0));
    const hadAcc = Boolean(
      u?.equippedRing ||
        u?.equippedNecklace ||
        u?.equippedBracelet ||
        (u?.equippedRings?.length > 0) ||
        (u?.equippedNecklaces?.length > 0) ||
        (u?.equippedBracelets?.length > 0)
    );
    const hadGachaWand = Boolean(u?.equippedWand && GACHA_WAND_KEYS.has(u.equippedWand));
    const hadBuffs = Boolean(u?.buffs && Object.keys(u.buffs).length > 0);

    const removedPets = [];
    if (pUser && Array.isArray(pUser.pets)) {
      for (const pet of pUser.pets) {
        const sp = PET_SPECIES[pet.species];
        if (sp && sp.rarity !== "common") {
          removedPets.push({ id: pet.id, species: pet.species, name: pet.customName || sp.name });
        }
      }
    }

    const prevBarnSlots = Number(pUser?.barnSlots) || 3;
    let barnRefund = 0;
    if (prevBarnSlots > 3) {
      for (let s = 4; s <= prevBarnSlots; s++) {
        barnRefund += BARN_UPGRADE_COSTS[s] || 0;
      }
    }

    if (
      pulls === 0 &&
      removedItems.length === 0 &&
      !hadArmor &&
      !hadAcc &&
      !hadGachaWand &&
      !hadBuffs &&
      removedPets.length === 0 &&
      barnRefund === 0
    ) {
      continue;
    }

    const gachaRefund = pulls * rate;
    const refund = gachaRefund + barnRefund;
    totalRefunded += refund;
    const itemCount = removedItems.reduce((s, it) => s + it.qty, 0);
    totalItemsRemoved += itemCount;
    totalPetsRemoved += removedPets.length;
    if (prevBarnSlots > 3) totalBarnsReset += 1;

    if (!dryRun) {
      const targetEco = u || getEconomyUser(eco, uid);
      for (const it of removedItems) {
        delete targetEco.inventory[it.key];
      }
      if (hadArmor) {
        targetEco.equippedArmor = null;
        targetEco.equippedArmors = [];
      }
      if (hadAcc) {
        targetEco.equippedRing = null;
        targetEco.equippedNecklace = null;
        targetEco.equippedBracelet = null;
        targetEco.equippedRings = [];
        targetEco.equippedNecklaces = [];
        targetEco.equippedBracelets = [];
      }
      if (hadGachaWand) targetEco.equippedWand = null;
      if (targetEco.wandUpgrades && typeof targetEco.wandUpgrades === "object") {
        for (const wk of GACHA_WAND_KEYS) {
          delete targetEco.wandUpgrades[wk];
        }
      }
      targetEco.buffs = {};
      targetEco.gachaPity = 0;
      targetEco.gachaPulls = 0;
      targetEco.galleons = (Number(targetEco.galleons) || 0) + refund;

      if (pUser) {
        if (Array.isArray(pUser.pets) && removedPets.length > 0) {
          const rmIds = new Set(removedPets.map((p) => p.id));
          pUser.pets = pUser.pets.filter((p) => !rmIds.has(p.id));
          if (rmIds.has(pUser.activeCompanionId)) pUser.activeCompanionId = null;
          if (rmIds.has(pUser.showcasePetId)) {
            pUser.showcasePetId = pUser.pets[0]?.id || null;
          }
        }
        if (prevBarnSlots > 3) {
          pUser.barnSlots = 3;
        }
      }
    }

    const curWallet = Number(u?.galleons) || 0;
    affected.push({
      userId: uid,
      pulls,
      gachaRefund,
      barnRefund,
      prevBarnSlots,
      refund,
      itemsRemoved: itemCount,
      itemNames: removedItems.map((it) => `${it.name}×${it.qty}`),
      petsRemoved: removedPets.map((p) => p.name),
      newWallet: dryRun ? curWallet + refund : (Number(eco[uid]?.galleons) || 0),
    });
  }

  if (!dryRun) {
    saveEconomy(eco);
    savePetStats(petStats);
    flushAllCaches();
    console.log(
      `[Admin CLI] ROLLBACK GACHA: ${affected.length} users, -${totalItemsRemoved} items, -${totalPetsRemoved} pets, ${totalBarnsReset} barns reset, +${totalRefunded} G refunded`
    );
  }

  return {
    ok: true,
    action: "rollbackgacha",
    dryRun,
    refundPerPull: rate,
    usersCount: affected.length,
    totalItemsRemoved,
    totalPetsRemoved,
    totalBarnsReset,
    totalRefunded,
    affected,
  };
}

const BRIDGE_STATE_FILE = path.join(DATA_DIR, ".admin-cli.json");
let bridgeServer = null;

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function handleAdminAction(payload) {
  const action = String(payload?.action || "").toLowerCase();

  if (action === "gachaclose") {
    setGachaLocked(true);
    flushAllCaches();
    console.log("[Admin CLI] LOCKED Gacha system");
    return { status: 200, body: { ok: true, action: "gachaclose", locked: true } };
  }

  if (action === "gachaopen") {
    setGachaLocked(false);
    flushAllCaches();
    console.log("[Admin CLI] UNLOCKED Gacha system");
    return { status: 200, body: { ok: true, action: "gachaopen", locked: false } };
  }

  if (action === "petsclose") {
    setPetsLocked(true);
    flushAllCaches();
    console.log("[Admin CLI] LOCKED Pets system");
    return { status: 200, body: { ok: true, action: "petsclose", locked: true } };
  }

  if (action === "petsopen") {
    setPetsLocked(false);
    flushAllCaches();
    console.log("[Admin CLI] UNLOCKED Pets system");
    return { status: 200, body: { ok: true, action: "petsopen", locked: false } };
  }

  if (action === "pets") {
    const petStats = loadPetStats();
    const targetId = String(payload?.userId || "").trim();

    const formatUserPets = (uid, pUser) => {
      syncAllUserPets(pUser);
      const pets = (pUser.pets || []).map((p) => {
        const sp = PET_SPECIES[p.species];
        const mode = p.dead
          ? "dead"
          : pUser.activeCompanionId === p.id
            ? "companion"
            : "barn";
        return {
          id: p.id,
          name: getPetDisplayName(p),
          species: sp?.name || p.species,
          rarity: sp?.rarityLabel || sp?.rarity || "common",
          level: p.level || 1,
          power: getPetPower(p),
          hunger: Math.round(p.hunger ?? 100),
          mode,
        };
      });
      return {
        userId: uid,
        barnSlots: pUser.barnSlots || 3,
        count: pets.length,
        pets,
      };
    };

    if (targetId) {
      if (!/^\d{15,22}$/.test(targetId)) {
        return { status: 400, body: { ok: false, error: "Invalid Discord userId (must be 15-22 digits)" } };
      }
      const pUser = getPetUser(petStats, targetId);
      return {
        status: 200,
        body: { ok: true, action: "pets", single: true, users: [formatUserPets(targetId, pUser)] },
      };
    }

    const users = [];
    for (const [uid, pUser] of Object.entries(petStats || {})) {
      if (!pUser || typeof pUser !== "object") continue;
      if ((pUser.pets?.length || 0) === 0 && (pUser.barnSlots || 3) <= 3) continue;
      users.push(formatUserPets(uid, pUser));
    }
    return {
      status: 200,
      body: { ok: true, action: "pets", single: false, users },
    };
  }

  if (action === "resetpets") {
    const res = executeResetAllPets({ dryRun: Boolean(payload?.dryRun) });
    return { status: 200, body: res };
  }

  if (action === "rollbackgacha") {
    const res = executeGachaRollback({
      refundPerPull: payload?.refundPerPull ?? 2500,
      dryRun: Boolean(payload?.dryRun),
    });
    return { status: 200, body: res };
  }

  const userId = String(payload?.userId || "").trim();
  const amount = Math.floor(Number(payload?.amount));

  if (!/^\d{15,22}$/.test(userId)) {
    return { status: 400, body: { ok: false, error: "Invalid Discord userId (must be 15-22 digits)" } };
  }

  if (action === "bal") {
    const eco = loadEconomy();
    const u = getEconomyUser(eco, userId);
    const r = getRpgUser(loadRpgStats(), userId);
    return {
      status: 200,
      body: {
        ok: true,
        action: "bal",
        userId,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
        debt: u.debt,
        total: u.galleons + u.bankBalance,
        level: r.level,
        maxFloor: r.maxFloor,
      },
    };
  }

  if (action === "setlv") {
    if (!Number.isFinite(amount) || amount < 1 || amount > 999) {
      return { status: 400, body: { ok: false, error: "level must be an integer between 1 and 999" } };
    }
    const rpg = loadRpgStats();
    const r = getRpgUser(rpg, userId);
    const prevLevel = r.level;
    r.level = amount;
    saveRpgStats(rpg);
    flushAllCaches();
    console.log(`[Admin CLI] setlv ${prevLevel} -> ${r.level} (${userId})`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "setlv",
        userId,
        prevLevel,
        level: r.level,
        maxFloor: r.maxFloor,
      },
    };
  }

  if (action === "addlv") {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { status: 400, body: { ok: false, error: "amount must be a positive integer" } };
    }
    const rpg = loadRpgStats();
    const r = getRpgUser(rpg, userId);
    const prevLevel = r.level;
    r.level = Math.min(999, r.level + amount);
    saveRpgStats(rpg);
    flushAllCaches();
    console.log(`[Admin CLI] addlv +${amount} (${prevLevel} -> ${r.level}) (${userId})`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "addlv",
        userId,
        prevLevel,
        delta: amount,
        level: r.level,
        maxFloor: r.maxFloor,
      },
    };
  }

  if (action === "setfloor") {
    if (!Number.isFinite(amount) || amount < 1 || amount > 30) {
      return { status: 400, body: { ok: false, error: "floor must be an integer between 1 and 30" } };
    }
    const rpg = loadRpgStats();
    const r = getRpgUser(rpg, userId);
    r.maxFloor = amount;
    r.highestCleared = Math.max(0, amount - 1);
    saveRpgStats(rpg);
    flushAllCaches();
    console.log(`[Admin CLI] setfloor ${r.maxFloor} (cleared ${r.highestCleared}) (${userId})`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "setfloor",
        userId,
        maxFloor: r.maxFloor,
        highestCleared: r.highestCleared,
        level: r.level,
      },
    };
  }

  if (action === "add") {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { status: 400, body: { ok: false, error: "amount must be a positive integer" } };
    }
    const newBal = addMoney(userId, amount);
    flushAllCaches();
    const u = getEconomyUser(loadEconomy(), userId);
    console.log(`[Admin CLI] +${amount} G -> ${userId} (wallet: ${newBal} G)`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "add",
        userId,
        delta: amount,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "addbank") {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { status: 400, body: { ok: false, error: "amount must be a positive integer" } };
    }
    const eco = loadEconomy();
    const u = getEconomyUser(eco, userId);
    u.bankBalance += amount;
    if (u.lastInterestAt <= 0) u.lastInterestAt = Date.now();
    saveEconomy(eco);
    flushAllCaches();
    console.log(`[Admin CLI] +${amount} G (bank) -> ${userId} (bank: ${u.bankBalance} G)`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "addbank",
        userId,
        delta: amount,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "remove") {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { status: 400, body: { ok: false, error: "amount must be a positive integer" } };
    }
    const res = removeMoney(userId, amount);
    flushAllCaches();
    const u = getEconomyUser(loadEconomy(), userId);
    console.log(`[Admin CLI] -${res.removed} G -> ${userId} (wallet: ${u.galleons} G)`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "remove",
        userId,
        removed: res.removed,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "set") {
    if (!Number.isFinite(amount) || amount < 0) {
      return { status: 400, body: { ok: false, error: "amount must be >= 0" } };
    }
    const newBal = setMoney(userId, amount);
    flushAllCaches();
    const u = getEconomyUser(loadEconomy(), userId);
    console.log(`[Admin CLI] set ${newBal} G -> ${userId}`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "set",
        userId,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "tobank") {
    const isAll = String(payload?.amount || "").trim().toLowerCase() === "all";
    const eco = loadEconomy();
    const u = getEconomyUser(eco, userId);
    const move = isAll ? u.galleons : amount;
    if (!Number.isFinite(move) || move <= 0) {
      return {
        status: 400,
        body: { ok: false, error: isAll ? "Wallet is already 0 G" : "amount must be a positive integer or 'all'" },
      };
    }
    const actual = Math.min(u.galleons, move);
    if (actual <= 0) {
      return { status: 400, body: { ok: false, error: "Wallet is already 0 G" } };
    }
    u.galleons -= actual;
    u.bankBalance += actual;
    if (u.lastInterestAt <= 0) u.lastInterestAt = Date.now();
    saveEconomy(eco);
    flushAllCaches();
    console.log(`[Admin CLI] tobank ${actual} G (${userId}) -> wallet=${u.galleons}, bank=${u.bankBalance}`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "tobank",
        userId,
        moved: actual,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "towallet") {
    const isAll = String(payload?.amount || "").trim().toLowerCase() === "all";
    const eco = loadEconomy();
    const u = getEconomyUser(eco, userId);
    const move = isAll ? u.bankBalance : amount;
    if (!Number.isFinite(move) || move <= 0) {
      return {
        status: 400,
        body: { ok: false, error: isAll ? "Bank balance is already 0 G" : "amount must be a positive integer or 'all'" },
      };
    }
    const actual = Math.min(u.bankBalance, move);
    if (actual <= 0) {
      return { status: 400, body: { ok: false, error: "Bank balance is already 0 G" } };
    }
    u.bankBalance -= actual;
    u.galleons += actual;
    saveEconomy(eco);
    flushAllCaches();
    console.log(`[Admin CLI] towallet ${actual} G (${userId}) -> wallet=${u.galleons}, bank=${u.bankBalance}`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "towallet",
        userId,
        moved: actual,
        galleons: u.galleons,
        bankBalance: u.bankBalance,
      },
    };
  }

  if (action === "additem" || action === "removeitem") {
    const rawItem = String(payload?.itemKey || "").trim();
    if (!rawItem) {
      return { status: 400, body: { ok: false, error: "itemKey is required" } };
    }
    const isAll = String(payload?.qty || "").trim().toLowerCase() === "all";
    const qty = isAll
      ? Infinity
      : Math.max(1, Math.floor(Number(payload?.qty) || 1));

    const lowerKey = rawItem.toLowerCase();
    const shopItem = SHOP_ITEMS[lowerKey];
    const gemItem = GEMS[lowerKey];
    const eco = loadEconomy();
    const u = getEconomyUser(eco, userId);

    if (action === "additem") {
      if (!Number.isFinite(qty) || qty <= 0) {
        return { status: 400, body: { ok: false, error: "qty must be a positive integer" } };
      }
      let itemName = rawItem;
      let newQty = 0;
      if (shopItem) {
        u.inventory[lowerKey] = (u.inventory[lowerKey] || 0) + qty;
        newQty = u.inventory[lowerKey];
        itemName = shopItem.name;
      } else if (gemItem) {
        if (!u.gems || typeof u.gems !== "object") u.gems = {};
        u.gems[lowerKey] = (u.gems[lowerKey] || 0) + qty;
        newQty = u.gems[lowerKey];
        itemName = `${gemItem.emoji} ${gemItem.name}`;
      } else {
        u.customItems[rawItem] = (u.customItems[rawItem] || 0) + qty;
        newQty = u.customItems[rawItem];
      }
      saveEconomy(eco);
      flushAllCaches();
      console.log(`[Admin CLI] additem ${rawItem} x${qty} (${userId}) -> total=${newQty}`);
      return {
        status: 200,
        body: { ok: true, action: "additem", userId, itemKey: rawItem, itemName, delta: qty, newQty },
      };
    }

    // removeitem
    let itemName = rawItem;
    let removed = 0;
    let newQty = 0;
    if (shopItem) {
      const owned = u.inventory[lowerKey] || 0;
      removed = isAll ? owned : Math.min(owned, qty);
      u.inventory[lowerKey] = owned - removed;
      if (u.inventory[lowerKey] <= 0) delete u.inventory[lowerKey];
      unequipItemIfDepleted(u, lowerKey);
      newQty = u.inventory[lowerKey] || 0;
      itemName = shopItem.name;
    } else if (gemItem) {
      const owned = u.gems?.[lowerKey] || 0;
      removed = isAll ? owned : Math.min(owned, qty);
      if (u.gems) {
        u.gems[lowerKey] = owned - removed;
        if (u.gems[lowerKey] <= 0) delete u.gems[lowerKey];
      }
      newQty = u.gems?.[lowerKey] || 0;
      itemName = `${gemItem.emoji} ${gemItem.name}`;
    } else {
      const owned = u.customItems[rawItem] || 0;
      removed = isAll ? owned : Math.min(owned, qty);
      u.customItems[rawItem] = owned - removed;
      if (u.customItems[rawItem] <= 0) delete u.customItems[rawItem];
      newQty = u.customItems[rawItem] || 0;
    }
    saveEconomy(eco);
    flushAllCaches();
    console.log(`[Admin CLI] removeitem ${rawItem} x${removed} (${userId}) -> left=${newQty}`);
    return {
      status: 200,
      body: { ok: true, action: "removeitem", userId, itemKey: rawItem, itemName, delta: removed, newQty },
    };
  }

  return { status: 400, body: { ok: false, error: `Unknown action: ${action}` } };
}

function startAdminBridge() {
  if (bridgeServer) return bridgeServer;
  const token = crypto.randomBytes(32).toString("hex");

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/admin") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
      return;
    }

    const authHeader = req.headers.authorization || "";
    const providedToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (!safeEqual(providedToken, token)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
      return;
    }

    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 16_384) req.destroy();
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(raw || "{}");
        const result = handleAdminAction(parsed);
        res.writeHead(result.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.body));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  });

  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    if (!addr || typeof addr === "string") return;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(
        BRIDGE_STATE_FILE,
        JSON.stringify({ port: addr.port, token, pid: process.pid }),
        { mode: 0o600 }
      );
      console.log(`[Admin CLI] Localhost bridge พร้อมใช้งาน (127.0.0.1:${addr.port})`);
    } catch (err) {
      console.error("[Admin CLI] ไม่สามารถเขียนไฟล์ state:", err.message);
    }
  });

  server.unref?.();
  bridgeServer = server;
  return server;
}

function stopAdminBridge() {
  if (bridgeServer) {
    try {
      bridgeServer.close();
    } catch {}
    bridgeServer = null;
  }
  try {
    if (fs.existsSync(BRIDGE_STATE_FILE)) fs.unlinkSync(BRIDGE_STATE_FILE);
  } catch {}
}

module.exports = {
  BRIDGE_STATE_FILE,
  startAdminBridge,
  stopAdminBridge,
};
