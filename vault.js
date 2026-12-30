const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadRpgStats,
  saveRpgStats,
  getRpgUser,
  loadCrimeStats,
  saveCrimeStats,
  getCrimeUser,
  loadWorkStats,
  saveWorkStats,
  getWorkUser,
  loadMiningStats,
  saveMiningStats,
  getMiningUser,
} = require("./storage");
const { MAX_LOAN, getMaxStamina } = require("./bank");
const { SHOP_ITEMS, getArmorEffectiveInfo, getEquipmentBonusSummary } = require("./shop");
const { GEMS, GEM_ORDER, getWandEffectiveInfo } = require("./mining");
const { MAX_ENERGY, restoreEnergy } = require("./stamina");

const MAX_VAULT_SLOTS = 40;

const ADMIN_ITEM_COMMANDS = new Set(["!additem", "!removeitem"]);
const VAULT_COMMANDS = new Set([
  "!vault",
  "!คลัง",
  "!bag",
  ...ADMIN_ITEM_COMMANDS,
]);

function isVaultCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return VAULT_COMMANDS.has(cmd);
}

function isAdminItemCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return ADMIN_ITEM_COMMANDS.has(cmd);
}

function isVaultAdmin(message) {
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

function formatWandBonus(item) {
  if (!item) return "";
  const parts = [];
  if (item.bonusDmg > 0) parts.push(`ดาเมจ +${item.bonusDmg}`);
  if (item.bonusCrit > 0) {
    parts.push(`คริ +${Math.round(item.bonusCrit * 100)}%`);
  }
  return parts.length > 0 ? parts.join(" | ") : "พื้นฐาน";
}

function getVaultEntries(user) {
  const shopEntries = Object.entries(user.inventory || {}).filter(
    ([, qty]) => qty > 0
  );
  const customEntries = Object.entries(user.customItems || {}).filter(
    ([, qty]) => qty > 0
  );
  return { shopEntries, customEntries };
}

function truncateField(text, max = 1000) {
  if (!text) return "-";
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function formatActiveBuffsLine(buffs = {}) {
  const tags = [];
  if (buffs.upgradeStone100) tags.push("💎 ตีบวก 100%");
  if (buffs.mineMagnet) tags.push("🧲 แม่เหล็กแร่");
  if (buffs.expDouble) tags.push("🕯️ EXP×2");
  if (buffs.workDouble) tags.push("💰 งาน×2");
  if (buffs.merlinCharm) tags.push("🛡️ กันพยาบาล");
  if (buffs.casinoFate) tags.push("🎲 กันคำสาปคาสิโน");
  if (buffs.skillCoupon50) tags.push("🎟️ ลดค่าเรียน 50%");
  if (buffs.dragonBlood) tags.push("🩸 เลือดมังกร");
  if (buffs.pierceRune) tags.push("🗡️ เจาะเกราะ 100%");
  if (buffs.antiHeal) tags.push("🩸 ตัดดูดเลือด -80%");
  if (buffs.titanPower) tags.push("💥 ตีแรง +45% & คริ +15%");
  return tags.length > 0 ? `\n✨ **บัฟที่เปิดใช้อยู่:** ${tags.join(" • ")}` : "";
}

function useActiveItemFromVault(userId, itemKey) {
  const item = SHOP_ITEMS[itemKey];
  if (!item || item.type !== "active") {
    return { ok: false, notice: "❌ ไอเทมนี้กดใช้จากคลังไม่ได้" };
  }

  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  if (!(user.inventory[itemKey] > 0)) {
    return { ok: false, notice: `❌ ไม่มี **${item.name}** ในคลังแล้วเพื่อน` };
  }

  if (itemKey === "phoenix_feather") {
    return {
      ok: false,
      notice:
        "🪶 **ขนนกฟีนิกซ์ชุบชีวิต** แค่พกไว้ในคลังก็ทำงานอัตโนมัติในดันเจี้ยนเดี่ยว, กดปุ่มชุบเพื่อนในตี้ดันเจี้ยน, หรือเอาไปชุบชีวิตสัตว์เลี้ยงใน `#สัตว์เลี้ยง` ได้เลย!",
    };
  }

  const consumeOne = () => {
    user.inventory[itemKey] -= 1;
    if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
  };

  const randInt = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

  // บัฟต่างๆ (กันกดซ้ำเมื่อบัฟค้างอยู่แล้ว)
  const buffMap = {
    upgrade_stone_100: {
      field: "upgradeStone100",
      msg: "💎 เปิดใช้ **อัญมณีตีบวกติด 100%** แล้ว! การตีบวกไม้ครั้งถัดไปการันตีติด **100% ไม่แตก!**",
    },
    pierce_rune: {
      field: "pierceRune",
      msg: "🗡️ เปิดใช้ **รูนเจาะเกราะสมบูรณ์** แล้ว! ลงดันเจี้ยน / PvP รอบหน้า **ทุกการโจมตีเจาะเกราะ 100%!**",
    },
    anti_heal_vial: {
      field: "antiHeal",
      msg: "🩸 เปิดใช้ **ขวดคำสาปตัดดูดเลือด** แล้ว! ลงดันเจี้ยน / PvP รอบหน้า **ตัดดูดเลือด & ตัดฮีลศัตรู -80%!**",
    },
    titan_elixir: {
      field: "titanPower",
      msg: "💥 ดื่ม **น้ำยาพลังมหาประลัย** แล้ว! ลงดันเจี้ยน / PvP รอบหน้า **โจมตีแรงมาก +45% + คริ +15%!**",
    },
    mine_magnet: {
      field: "mineMagnet",
      msg: "🧲 เปิดใช้ **แม่เหล็กดูดอัญมณี** แล้ว! ขุดเหมืองรอบหน้าได้แร่เพิ่ม **+2 ชิ้น** + โอกาสแร่หายากพุ่ง!",
    },
    exp_candle: {
      field: "expDouble",
      msg: "🕯️ จุด **เทียนแห่งปัญญา** แล้ว! เคลียร์ดันเจี้ยนรอบหน้าได้ **EXP ×2**!",
    },
    leprechaun_coin: {
      field: "workDouble",
      msg: "💰 เปิดใช้ **เหรียญเลเปรอคอน** แล้ว! ทำงานรอบหน้าได้เงินรางวัล **×2**!",
    },
    merlin_charm: {
      field: "merlinCharm",
      msg: "🛡️ สวม **ยันต์คุ้มครองเมอร์ลิน** แล้ว! หากแพ้ดันเจี้ยนครั้งถัดไปจะ **ไม่เข้าห้องพยาบาล** (รอดค่ารักษาฟรี 1 ครั้ง!)",
    },
    casino_fate_coin: {
      field: "casinoFate",
      msg: "🎲 เปิดใช้ **เหรียญชะตาคาสิโน** แล้ว! ป้องกันคำสาปหมดตัวในคาสิโนได้ 1 ครั้ง!",
    },
    skill_coupon_50: {
      field: "skillCoupon50",
      msg: "🎟️ เปิดใช้ **คูปองลดค่าเรียนคาถา 50%** แล้ว! ลงเรียนคาถาครั้งถัดไปลดราคาครึ่งหนึ่ง!",
    },
    dragon_blood: {
      field: "dragonBlood",
      msg: "🩸 ดื่ม **เลือดมังกรเสริมพลัง** แล้ว! ลงดันเจี้ยนรอบหน้าได้ **+50 Max HP & โจมตีแรงขึ้น +20%**!",
    },
  };

  if (buffMap[itemKey]) {
    const cfg = buffMap[itemKey];
    if (user.buffs[cfg.field]) {
      return { ok: false, notice: `⚠️ บัฟของ **${item.name}** เปิดใช้อยู่แล้วเพื่อน ใช้ให้หมดก่อนนะ!` };
    }
    consumeOne();
    user.buffs[cfg.field] = true;
    saveEconomy(eco);
    return { ok: true, notice: `✅ ${cfg.msg}` };
  }

  // ฟื้นสเตมิน่า
  if (itemKey === "choc_frog" || itemKey === "butterbeer_gold" || itemKey === "elixir_stamina") {
    const gain = itemKey === "choc_frog" ? 30 : itemKey === "butterbeer_gold" ? 60 : MAX_ENERGY;
    consumeOne();
    saveEconomy(eco);
    const res = restoreEnergy(userId, gain);
    return {
      ok: true,
      notice: `✅ ใช้ **${item.name}** สำเร็จ! ฟื้นสเตมิน่าเป็น **${res.stamina}/${res.maxStamina} ⚡**`,
    };
  }

  // แหกคุกทันที
  if (itemKey === "jail_key") {
    const cStats = loadCrimeStats();
    const cu = getCrimeUser(cStats, userId);
    if (cu.jailUntil <= Date.now()) {
      return { ok: false, notice: "🗝️ มึงไม่ได้ติดคุกอยู่เพื่อน เก็บกุญแจไว้ใช้ตอนโดนจับนะ!" };
    }
    consumeOne();
    saveEconomy(eco);
    cu.jailUntil = 0;
    cu.jailReason = "";
    saveCrimeStats(cStats);
    return { ok: true, notice: "🗝️ ไข **กุญแจแหกคุกอัซคาบัน** หลุดออกจากคุกเป็นอิสระทันทีฟรี!!" };
  }

  // รักษาโคม่า / น้ำตาฟีนิกซ์
  if (itemKey === "coma_cure" || itemKey === "phoenix_tear") {
    const rStats = loadRpgStats();
    const ru = getRpgUser(rStats, userId);
    const wasInjured = ru.injuredUntil > Date.now();
    if (itemKey === "coma_cure" && !wasInjured) {
      return { ok: false, notice: "💉 ตอนนี้ร่างกายแข็งแรงดีไม่ได้นอนห้องพยาบาล เก็บเซรุ่มไว้ใช้ตอนบาดเจ็บหนักนะเพื่อน!" };
    }
    consumeOne();
    saveEconomy(eco);
    if (wasInjured) {
      ru.injuredUntil = 0;
      ru.injurySeverity = null;
      ru.injuryReason = "";
      ru.healCost = 0;
      saveRpgStats(rStats);
    }
    if (itemKey === "phoenix_tear") {
      restoreEnergy(userId, MAX_ENERGY);
      return {
        ok: true,
        notice: `💧 ใช้ **น้ำตาฟีนิกซ์** สำเร็จ! ${wasInjured ? "หายป่วยออกจากห้องพยาบาลทันที + " : ""}ฟื้นสเตมิน่าเต็ม **100/100 ⚡**!`,
      };
    }
    return {
      ok: true,
      notice: "💉 ฉีด **เซรุ่มฟื้นฟูโคม่า** สำเร็จ! หายป่วยออกจากห้องพยาบาลทันทีฟรี (ไม่ต้องจ่ายค่ารักษา!)",
    };
  }

  // ผ้าคลุมกันล้วงกระเป๋า 2 ชม.
  if (itemKey === "rob_cloak") {
    const cStats = loadCrimeStats();
    const cu = getCrimeUser(cStats, userId);
    consumeOne();
    saveEconomy(eco);
    cu.robShieldUntil = Math.max(Date.now(), cu.robShieldUntil || 0) + 2 * 60 * 60 * 1000;
    saveCrimeStats(cStats);
    return {
      ok: true,
      notice: "🧥 สวม **ผ้าคลุมกันล้วงกระเป๋า** สำเร็จ! ป้องกันเพื่อนล้วงกระเป๋าเพิ่ม **+2 ชั่วโมง**!",
    };
  }

  // นาฬิกาทรายล้างคูลดาวน์
  if (itemKey === "time_hourglass") {
    consumeOne();
    saveEconomy(eco);
    const wStats = loadWorkStats();
    const wu = getWorkUser(wStats, userId);
    wu.lastWork = 0;
    wu.cooldowns = {};
    saveWorkStats(wStats);

    const mStats = loadMiningStats();
    const mu = getMiningUser(mStats, userId);
    mu.lastMine = 0;
    saveMiningStats(mStats);

    const cStats = loadCrimeStats();
    const cu = getCrimeUser(cStats, userId);
    cu.lastHeist = 0;
    cu.lastRob = 0;
    saveCrimeStats(cStats);
    return {
      ok: true,
      notice: "⏳ หมุน **นาฬิกาทรายล้างคูลดาวน์** สำเร็จ! รีเซ็ตคูลดาวน์ทำงาน + ขุดเหมือง + ปล้นทั้งหมดเป็น 0 ทันที!",
    };
  }

  // ถุงเงิน / หีบเงิน (ปรับเรตสมราคากล่อง 10k / 30k / 100k G!)
  if (itemKey === "gold_pouch_s" || itemKey === "gold_pouch_l") {
    const gained = itemKey === "gold_pouch_s" ? randInt(2000, 5000) : randInt(15000, 35000);
    consumeOne();
    user.galleons += gained;
    saveEconomy(eco);
    return {
      ok: true,
      notice: `💰 เปิด **${item.name}** รับเงินเข้ากระเป๋าทันที **+${gained.toLocaleString()} G** *(คงเหลือ **${user.galleons.toLocaleString()} G**)*!`,
    };
  }

  // ห่ออัญมณีรวมมิตร
  if (itemKey === "gem_bundle") {
    consumeOne();
    const count = randInt(4, 6);
    const pool = ["quartz", "emerald", "emerald", "sapphire", "sapphire", "amethyst", "ruby"];
    const got = {};
    for (let i = 0; i < count; i++) {
      const gk = pool[randInt(0, pool.length - 1)];
      got[gk] = (got[gk] || 0) + 1;
      user.gems[gk] = (user.gems[gk] || 0) + 1;
    }
    saveEconomy(eco);
    const summary = Object.entries(got)
      .map(([k, q]) => `${GEMS[k].emoji} ${GEMS[k].name} ×${q}`)
      .join(" • ");
    return { ok: true, notice: `💎 เปิด **ห่ออัญมณีรวมมิตร** ได้รับ: ${summary}!` };
  }

  // เศษศิลาอาถรรพ์ (Mythic!)
  if (itemKey === "philosopher_shard") {
    consumeOne();
    user.galleons += 60000;
    user.gems.ruby = (user.gems.ruby || 0) + 3;
    user.gems.amethyst = (user.gems.amethyst || 0) + 3;
    saveEconomy(eco);
    restoreEnergy(userId, MAX_ENERGY);
    return {
      ok: true,
      notice: `🌟 ปลดปล่อย **เศษศิลาอาถรรพ์!!** รับทันที **+60,000 G** + 🔴 ทับทิม ×3 + 🟣 อเมทิสต์ ×3 + สเตมิน่าเต็ม **100/100 ⚡**!!`,
    };
  }

  return { ok: false, notice: "❌ ยังไม่รองรับการกดใช้ไอเทมนี้" };
}

// ===== แผงปุ่มกดสำหรับกรณีแยกห้อง #คลังเก็บของ (VAULT_CHANNEL_ID) =====
function buildVaultPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle("📦 คลังเก็บของส่วนตัว")
    .setDescription(
      "กดปุ่มด้านล่างเพื่อเปิดดูคลังเก็บของตัวเอง (เห็นเฉพาะคุณเท่านั้น)\n" +
        "• ดูไม้กายสิทธิ์ น้ำยา ม้วนคาถาต้องห้าม และไอเทมพิเศษ/ของสะสม\n" +
        "• กดสลับไม้กายสิทธิ์, ส่งของให้เพื่อน หรือขายของคืนร้านได้ในหน้าเดียว\n\n" +
        "*(ถ้าเมนูเลื่อนขึ้นไปไกล พิมพ์ `!menu` เพื่อเรียกแผงใหม่ด้านล่างได้)*"
    )
    .setColor(0x3498db);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("เปิดคลังเก็บของฉัน")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

// ===== มุมมองคลังเก็บของส่วนตัว (Ephemeral) =====
function buildVaultView(userId, displayName, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const { shopEntries, customEntries } = getVaultEntries(user);
  const usedSlots = shopEntries.length + customEntries.length;
  const maxSt = getMaxStamina(user.debt);

  const equippedInfo = getWandEffectiveInfo(user, user.equippedWand);
  const eqSum = getEquipmentBonusSummary(user);
  const eqBonusParts = [];
  if (equippedInfo.totalDmg > 0) eqBonusParts.push(`ดาเมจ +${equippedInfo.totalDmg}`);
  if (equippedInfo.bonusCrit > 0) {
    eqBonusParts.push(`คริ +${Math.round(equippedInfo.bonusCrit * 100)}%`);
  }
  if (equippedInfo.bonusStamina > 0) {
    eqBonusParts.push(`แรงเริ่ม +${equippedInfo.bonusStamina}`);
  }
  const wandRaw = user.equippedWand ? SHOP_ITEMS[user.equippedWand] : null;
  if (wandRaw?.dmgMult) eqBonusParts.push(`ตีแรง +${Math.round(wandRaw.dmgMult * 100)}%`);
  if (wandRaw?.armorPierce) eqBonusParts.push("เจาะเกราะ 100%");
  if (wandRaw?.lifesteal) eqBonusParts.push(`ดูดเลือด ${Math.round(wandRaw.lifesteal * 100)}%`);
  const equippedLine = `**${equippedInfo.displayName}** *(${eqBonusParts.length > 0 ? eqBonusParts.join(" | ") : "พื้นฐาน"})*`;

  const armorLine = eqSum.armor ? `**${eqSum.armor.name}**` : "*ยังไม่ได้สวม*";
  const ringLine = eqSum.ring ? `**${eqSum.ring.name}**` : "*ว่าง*";
  const neckLine = eqSum.necklace ? `**${eqSum.necklace.name}**` : "*ว่าง*";
  const braceLine = eqSum.bracelet ? `**${eqSum.bracelet.name}**` : "*ว่าง*";

  const totalGearTags = [];
  if (eqSum.bonusHp > 0) totalGearTags.push(`HP +${eqSum.bonusHp}`);
  if (eqSum.bonusMp > 0) totalGearTags.push(`Max MP +${eqSum.bonusMp}`);
  if (eqSum.mpRegen > 0) totalGearTags.push(`ฟื้น +${eqSum.mpRegen} MP/ตา`);
  if (eqSum.dmgReduce > 0) totalGearTags.push(`ลดดาเมจ -${Math.round(eqSum.dmgReduce * 100)}%`);
  if (eqSum.dmgMult > 0) totalGearTags.push(`ตีแรง +${Math.round(eqSum.dmgMult * 100)}%`);
  if (eqSum.armorPierce) totalGearTags.push("เจาะเกราะ 100%");
  if (eqSum.antiHeal > 0) totalGearTags.push(`ตัดดูดเลือด -${Math.round(eqSum.antiHeal * 100)}%`);
  if (eqSum.lifesteal > 0) totalGearTags.push(`ดูดเลือด ${Math.round(eqSum.lifesteal * 100)}%`);
  const totalGearLine = totalGearTags.length
    ? `\n⚡ **โบนัสอุปกรณ์รวม:** ${totalGearTags.join(" • ")}`
    : "";

  const GEAR_TYPES = new Set(["armor", "ring", "necklace", "bracelet"]);
  const wands = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "wand");
  const gearEntries = shopEntries.filter(([k]) => GEAR_TYPES.has(SHOP_ITEMS[k]?.type));
  const actives = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "active");
  const eggs = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "egg");
  const foods = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "pet_food");
  const potions = shopEntries.filter(
    ([k]) => SHOP_ITEMS[k]?.type === "consumable"
  );
  const scrolls = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "scroll");

  const wandText = wands.length
    ? truncateField(
        wands
          .map(([k]) => {
            const wInfo = getWandEffectiveInfo(user, k);
            const activeTag = user.equippedWand === k ? " **[ถือ]**" : "";
            const bParts = [];
            if (wInfo.totalDmg > 0) bParts.push(`ดาเมจ +${wInfo.totalDmg}`);
            if (wInfo.bonusCrit > 0) {
              bParts.push(`คริ +${Math.round(wInfo.bonusCrit * 100)}%`);
            }
            if (wInfo.bonusStamina > 0) {
              bParts.push(`แรง +${wInfo.bonusStamina}`);
            }
            return `• **${wInfo.displayName}**${activeTag} — ${bParts.length > 0 ? bParts.join(" | ") : "พื้นฐาน"}`;
          })
          .join("\n")
      )
    : "*ยังไม่มีไม้กายสิทธิ์*";

  const isGearEquipped = (k, it) =>
    (it.type === "armor" && user.equippedArmor === k) ||
    (it.type === "ring" && user.equippedRing === k) ||
    (it.type === "necklace" && user.equippedNecklace === k) ||
    (it.type === "bracelet" && user.equippedBracelet === k);

  const armorText = gearEntries.length
    ? truncateField(
        gearEntries
          .map(([k, qty]) => {
            const it = SHOP_ITEMS[k];
            const eqTag = isGearEquipped(k, it) ? " **[สวมใส่]**" : "";
            return `• **${it.name}**${eqTag}${qty > 1 ? ` ×${qty}` : ""}`;
          })
          .join("\n")
      )
    : "*ยังไม่มีชุดเกราะ / แหวน / สร้อย / กำไล (เปิดหาได้จาก 🎁 กล่องสุ่ม!)*";

  const activeEggLines = [
    ...actives.map(([k, qty]) => `• **${SHOP_ITEMS[k].name}** ×${qty}`),
    ...eggs.map(([k, qty]) => `• **${SHOP_ITEMS[k].name}** ×${qty} *(ฟักใน #สัตว์เลี้ยง!)*`),
    ...foods.map(([k, qty]) => `• **${SHOP_ITEMS[k].name}** ×${qty}`),
  ];
  const activeText = activeEggLines.length
    ? truncateField(activeEggLines.join("\n"))
    : "*ยังไม่มีไอเทมพิเศษ / ไข่สัตว์ / อาหารสัตว์*";

  const gemItems = GEM_ORDER.filter((gKey) => (user.gems?.[gKey] || 0) > 0);
  const gemText = gemItems.length
    ? gemItems
        .map((gKey) => {
          const g = GEMS[gKey];
          return `${g.emoji} **${g.name}** ×${user.gems[gKey]}`;
        })
        .join(" • ")
    : "*ยังไม่มีอัญมณี*";

  const potionScrollLines = [
    ...potions.map(([k, qty]) => `• **${SHOP_ITEMS[k].name}** ×${qty}`),
    ...scrolls.map(([k, qty]) => `• **${SHOP_ITEMS[k].name}** ×${qty}`),
    ...customEntries.map(([name, qty]) => `• 🏆 **${name}** ×${qty}`),
  ];
  const suppliesText = potionScrollLines.length
    ? truncateField(potionScrollLines.join("\n"))
    : "*ยังไม่มีน้ำยา / ม้วนคาถา / ของสะสม*";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`📦 คลังเก็บของของ ${displayName}`)
    .setDescription(
      `${header}` +
        `🪄 ไม้: ${equippedLine}\n` +
        `🛡️ เกราะ: ${armorLine} | 💍 แหวน: ${ringLine}\n` +
        `📿 สร้อย: ${neckLine} | 🪬 กำไล: ${braceLine}${totalGearLine}\n` +
        `💰 เงินสด: **${user.galleons.toLocaleString()} G** • 🔐 ฝากธนาคาร: **${(user.bankBalance || 0).toLocaleString()} G** • 💧 แรงเริ่ม: **${maxSt}/100**` +
        `${formatActiveBuffsLine(user.buffs)}\n` +
        `📊 ความจุคลัง: **${usedSlots}/${MAX_VAULT_SLOTS} ช่อง**`
    )
    .addFields(
      { name: `🪄 ไม้กายสิทธิ์ (${wands.length})`, value: wandText },
      { name: `🛡️💍 เกราะ & เครื่องประดับ (${gearEntries.length})`, value: armorText },
      {
        name: `✨ ไอเทมกดใช้ / ไข่สัตว์ / อาหาร (${activeEggLines.length})`,
        value: activeText,
      },
      {
        name: `🧪 น้ำยา / ม้วนคาถา / ของสะสม (${potionScrollLines.length})`,
        value: suppliesText,
      },
      {
        name: `💎 อัญมณีจากเหมือง (${gemItems.length} ชนิด)`,
        value: gemText,
      }
    )
    .setColor(0x3498db);

  const components = [];

  // แถว 1: เมนูสลับไม้กายสิทธิ์ (ถ้ามีไม้)
  if (wands.length > 0) {
    const equipOptions = wands.slice(0, 24).map(([key]) => {
      const item = SHOP_ITEMS[key];
      const tag = user.equippedWand === key ? " [ถือ]" : "";
      return {
        label: `${item.name}${tag}`.slice(0, 100),
        description: formatWandBonus(item).slice(0, 100),
        value: key,
      };
    });
    equipOptions.push({
      label: "ถอดไม้ (ใช้ไม้ฝึกหัดพื้นฐาน)",
      description: "กลับไปใช้ไม้ฝึกหัด ไม่มีโบนัส",
      value: "none",
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("vault:equip")
          .setPlaceholder("🪄 เลือกสลับไม้กายสิทธิ์...")
          .addOptions(equipOptions)
      )
    );
  }

  // แถว 2: เมนูสวมใส่ / ถอด ชุดเกราะ + แหวน + สร้อย + กำไล (รวมทุกช่องในเมนูเดียว!)
  if (gearEntries.length > 0) {
    const gearOptions = gearEntries.slice(0, 21).map(([key]) => {
      const item = SHOP_ITEMS[key];
      const tag = isGearEquipped(key, item) ? " [สวมอยู่]" : "";
      return {
        label: `${item.name}${tag}`.slice(0, 100),
        description: item.desc.slice(0, 100),
        value: key,
      };
    });
    if (user.equippedArmor) gearOptions.push({ label: "ถอด 🛡️ ชุดเกราะ", description: "ถอดชุดเกราะออก", value: "none:armor" });
    if (user.equippedRing) gearOptions.push({ label: "ถอด 💍 แหวน", description: "ถอดแหวนออก", value: "none:ring" });
    if (user.equippedNecklace) gearOptions.push({ label: "ถอด 📿 สร้อย", description: "ถอดสร้อยออก", value: "none:necklace" });
    if (user.equippedBracelet) gearOptions.push({ label: "ถอด 🪬 กำไล", description: "ถอดกำไลออก", value: "none:bracelet" });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("vault:equip_armor")
          .setPlaceholder("🛡️💍 สวมใส่ / ถอด เกราะ • แหวน • สร้อย • กำไล...")
          .addOptions(gearOptions.slice(0, 25))
      )
    );
  }

  // แถว 3: เมนูกดใช้ไอเทมพิเศษ (21 ไอเทมจากกล่องสุ่ม!)
  if (actives.length > 0) {
    const useOptions = actives.slice(0, 25).map(([key, qty]) => {
      const item = SHOP_ITEMS[key];
      return {
        label: `ใช้ ${item.name} [×${qty}]`.slice(0, 100),
        description: item.desc.slice(0, 100),
        value: key,
      };
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("vault:use_active")
          .setPlaceholder("✨ กดใช้ไอเทมพิเศษ / บัฟ / เปิดถุงรางวัล...")
          .addOptions(useOptions)
      )
    );
  }

  // แถว 4: เมนูขายไอเทมคืนร้าน 50% (ใส่เมื่อยังมีช่อง ActionRow เหลือ)
  if (shopEntries.length > 0 && components.length < 4) {
    const sellOptions = shopEntries.slice(0, 25).map(([key, qty]) => {
      const item = SHOP_ITEMS[key];
      const refund = item ? Math.floor(item.price * 0.5) : 0;
      return {
        label: `ขาย ${item?.name || key} (+${refund} G) [มี ${qty}]`.slice(
          0,
          100
        ),
        description: "ขายคืนร้าน 1 ชิ้น รับเงินคืน 50%",
        value: key,
      };
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("vault:sell")
          .setPlaceholder("💸 ขายไอเทมคืนร้าน 1 ชิ้น (ได้คืน 50%)...")
          .addOptions(sellOptions)
      )
    );
  }

  // แถว 3: ปุ่มส่งของให้เพื่อน + รีเฟรช
  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("vault:gift_start")
      .setLabel("ส่งของให้เพื่อน")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success)
      .setDisabled(usedSlots === 0),
    new ButtonBuilder()
      .setCustomId("vault:refresh")
      .setLabel("รีเฟรชคลัง")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );
  components.push(actionRow);

  return { embeds: [embed], components };
}

// ===== คำสั่งพิมพ์ (!vault / !คลัง / !bag / !additem / !removeitem) =====
async function handleVaultCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (cmd === "!vault" || cmd === "!คลัง" || cmd === "!bag") {
    const displayName =
      message.member?.displayName ||
      message.author.displayName ||
      message.author.username;
    const view = buildVaultView(message.author.id, displayName);
    return message.reply({
      embeds: view.embeds,
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("vault:menu:open")
            .setLabel("เปิดคลังแบบจัดการได้ (ส่วนตัว)")
            .setEmoji("📦")
            .setStyle(ButtonStyle.Primary)
        ),
      ],
    });
  }

  // ===== คำสั่งแอดมินเสก/ลบไอเทม (!additem / !removeitem) =====
  if (cmd === "!additem" || cmd === "!removeitem") {
    if (!isVaultAdmin(message)) {
      return message.reply(
        "❌ แอดมินเท่านั้นที่ใช้คำสั่งเสกหรือลบไอเทมได้นะเพื่อน"
      );
    }

    const target = message.mentions.users.first() || message.author;
    if (target.bot) {
      return message.reply("❌ เสกไอเทมให้บอทไม่ได้เพื่อน");
    }

    const restTokens = content
      .replace(/<@!?\d+>/g, "")
      .trim()
      .split(/\s+/)
      .slice(1);

    if (restTokens.length === 0) {
      return message.reply(
        cmd === "!additem"
          ? "❓ วิธีใช้: `!additem [@เพื่อน] <รหัสของในร้าน หรือ ชื่อไอเทมพิเศษ> [จำนวน]`\nเช่น `!additem @บอย pepperup 3` หรือ `!additem @บอย ถ้วยรางวัล 1`"
          : "❓ วิธีใช้: `!removeitem [@เพื่อน] <รหัสของในร้าน หรือ ชื่อไอเทมพิเศษ> [จำนวน]`"
      );
    }

    let qty = 1;
    if (restTokens.length >= 2 && /^\d+$/.test(restTokens[restTokens.length - 1])) {
      qty = Math.max(1, parseInt(restTokens.pop(), 10));
    }

    const rawName = restTokens.join(" ").trim();
    const lowerKey = rawName.toLowerCase();
    const shopItem = SHOP_ITEMS[lowerKey];

    const data = loadEconomy();
    const targetUser = getEconomyUser(data, target.id);

    if (cmd === "!additem") {
      if (shopItem) {
        if (shopItem.type === "wand") {
          targetUser.inventory[lowerKey] = 1;
          saveEconomy(data);
          return message.reply(
            `👑 เสก **${shopItem.name}** เข้าคลังให้ <@${target.id}> เรียบร้อย!`
          );
        }
        targetUser.inventory[lowerKey] =
          (targetUser.inventory[lowerKey] || 0) + qty;
        saveEconomy(data);
        return message.reply(
          `👑 เสก **${shopItem.name}** ×${qty} เข้าคลังให้ <@${target.id}> เรียบร้อย! (รวม ×${targetUser.inventory[lowerKey]})`
        );
      }

      // ไอเทมพิเศษ / ของสะสมแบบกำหนดชื่อเอง
      targetUser.customItems[rawName] =
        (targetUser.customItems[rawName] || 0) + qty;
      saveEconomy(data);
      return message.reply(
        `👑 เสกไอเทมพิเศษ **${rawName}** ×${qty} เข้าคลังให้ <@${target.id}> เรียบร้อย! (รวม ×${targetUser.customItems[rawName]})`
      );
    }

    // !removeitem
    if (shopItem) {
      const owned = targetUser.inventory[lowerKey] || 0;
      if (owned <= 0) {
        return message.reply(`❌ <@${target.id}> ไม่มี **${shopItem.name}** ในคลัง`);
      }
      const removed = Math.min(owned, qty);
      targetUser.inventory[lowerKey] -= removed;
      if (targetUser.inventory[lowerKey] <= 0) {
        delete targetUser.inventory[lowerKey];
        if (shopItem.type === "wand" && targetUser.equippedWand === lowerKey) {
          targetUser.equippedWand = null;
        }
      }
      saveEconomy(data);
      return message.reply(
        `🗑️ ลบ **${shopItem.name}** ×${removed} ออกจากคลังของ <@${target.id}> เรียบร้อย!`
      );
    }

    const customOwned = targetUser.customItems[rawName] || 0;
    if (customOwned <= 0) {
      return message.reply(`❌ <@${target.id}> ไม่มีไอเทมพิเศษ **${rawName}** ในคลัง`);
    }
    const removed = Math.min(customOwned, qty);
    targetUser.customItems[rawName] -= removed;
    if (targetUser.customItems[rawName] <= 0) {
      delete targetUser.customItems[rawName];
    }
    saveEconomy(data);
    return message.reply(
      `🗑️ ลบไอเทมพิเศษ **${rawName}** ×${removed} ออกจากคลังของ <@${target.id}> เรียบร้อย!`
    );
  }
}

function buildGiftItemPickerView(senderId, targetId, targetName, page = 0) {
  const data = loadEconomy();
  const user = getEconomyUser(data, senderId);
  const { shopEntries, customEntries } = getVaultEntries(user);

  const options = [];
  for (const [key, qty] of shopEntries) {
    const item = SHOP_ITEMS[key];
    options.push({
      label: `${item?.name || key} [มี ${qty}]`.slice(0, 100),
      description: "ส่งให้เพื่อน 1 ชิ้น",
      value: `shop:${key}`,
    });
  }
  for (const gKey of GEM_ORDER) {
    const qty = user.gems?.[gKey] || 0;
    if (qty > 0 && GEMS[gKey]) {
      const g = GEMS[gKey];
      options.push({
        label: `${g.emoji} ${g.name} [มี ${qty}]`.slice(0, 100),
        description: "ส่งอัญมณีให้เพื่อน 1 เม็ด",
        value: `gem:${gKey}`,
      });
    }
  }
  for (const [name, qty] of customEntries) {
    options.push({
      label: `🎁 ${name} [มี ${qty}]`.slice(0, 100),
      description: "ส่งไอเทมพิเศษให้เพื่อน 1 ชิ้น",
      value: `custom:${name.slice(0, 90)}`,
    });
  }

  if (options.length === 0) {
    return { empty: true };
  }

  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(options.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(Number(page) || 0, totalPages - 1));
  const start = safePage * PAGE_SIZE;
  const pageOptions = options.slice(start, start + PAGE_SIZE);

  const displayTarget = targetName
    ? `**${targetName}** (<@${targetId}>)`
    : `<@${targetId}>`;
  const pageHint =
    totalPages > 1
      ? ` — **หน้า ${safePage + 1}/${totalPages}** *(ทั้งหมด ${options.length} รายการ)*`
      : ` *(ทั้งหมด ${options.length} รายการ)*`;

  const selectRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`vault:gift_item:${targetId}`)
      .setPlaceholder(
        `เลือกไอเทมที่จะส่ง${totalPages > 1 ? ` (หน้า ${safePage + 1}/${totalPages})` : ""}...`.slice(
          0,
          100
        )
      )
      .addOptions(pageOptions)
  );

  const navRow = new ActionRowBuilder();
  if (totalPages > 1) {
    navRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`vault:gift_page:${targetId}:${safePage - 1}`)
        .setLabel("หน้าก่อน")
        .setEmoji("◀️")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage <= 0),
      new ButtonBuilder()
        .setCustomId(`vault:gift_page_info:${safePage}`)
        .setLabel(`หน้า ${safePage + 1}/${totalPages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`vault:gift_page:${targetId}:${safePage + 1}`)
        .setLabel("หน้าถัดไป")
        .setEmoji("▶️")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage >= totalPages - 1)
    );
  }
  navRow.addComponents(
    new ButtonBuilder()
      .setCustomId("vault:refresh")
      .setLabel("ยกเลิก / กลับหน้าคลัง")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    empty: false,
    payload: {
      content: `🎁 กำลังจะส่งของให้ ${displayTarget}${pageHint}\nเลือกไอเทมจากเมนูด้านล่างเลย:`,
      embeds: [],
      components: [selectRow, navRow],
    },
  };
}

// ===== จัดการปุ่มและดรอปดาวน์ทั้งหมดของคลังเก็บของ =====
async function handleVaultInteraction(interaction) {
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // 1. ปุ่มเปิดคลัง / รีเฟรช / เริ่มส่งของ (รองรับปุ่มเก่า shop:menu:bag ด้วย!)
  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id === "vault:menu:open" || id === "shop:menu:bag") {
      await interaction.reply({
        ...buildVaultView(interaction.user.id, displayName),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === "vault:refresh") {
      await interaction.update(
        buildVaultView(interaction.user.id, displayName, "🔄 อัปเดตข้อมูลคลังล่าสุดแล้ว")
      );
      return true;
    }

    if (id === "vault:gift_start") {
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId("vault:gift_user")
          .setPlaceholder("เลือกเพื่อนที่จะส่งของให้...")
          .setMinValues(1)
          .setMaxValues(1)
      );
      const backRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("vault:refresh")
          .setLabel("กลับหน้าคลัง")
          .setEmoji("⬅️")
          .setStyle(ButtonStyle.Secondary)
      );
      await interaction.update({
        content: "🎁 เลือกเพื่อนที่ต้องการส่งของให้จากเมนูด้านล่างเลย:",
        embeds: [],
        components: [row, backRow],
      });
      return true;
    }

    if (id.startsWith("vault:gift_page:")) {
      const [, , targetId, pageStr] = id.split(":");
      const page = parseInt(pageStr, 10) || 0;
      const view = buildGiftItemPickerView(interaction.user.id, targetId, "", page);
      if (view.empty) {
        await interaction.update({
          content: "",
          ...buildVaultView(
            interaction.user.id,
            displayName,
            "❌ คลังว่างเปล่า ไม่มีของให้ส่งเพื่อนเลย"
          ),
        });
        return true;
      }
      await interaction.update(view.payload);
      return true;
    }
  }

  // 2. เลือกเพื่อนที่จะส่งของ -> โชว์ดรอปดาวน์เลือกไอเทมในคลัง (แบ่งหน้าครบทุกชิ้น!)
  if (
    interaction.isUserSelectMenu() &&
    interaction.customId === "vault:gift_user"
  ) {
    const target = interaction.users.first();
    if (!target || target.bot || target.id === interaction.user.id) {
      await interaction.update({
        content: "",
        ...buildVaultView(
          interaction.user.id,
          displayName,
          "❌ ส่งของให้ตัวเองหรือบอทไม่ได้นะเพื่อน เลือกคนอื่นดิ๊"
        ),
      });
      return true;
    }

    const targetName =
      interaction.members.first()?.displayName ||
      target.displayName ||
      target.username;

    const view = buildGiftItemPickerView(
      interaction.user.id,
      target.id,
      targetName,
      0
    );

    if (view.empty) {
      await interaction.update({
        content: "",
        ...buildVaultView(
          interaction.user.id,
          displayName,
          "❌ คลังว่างเปล่า ไม่มีของให้ส่งเพื่อนเลย"
        ),
      });
      return true;
    }

    await interaction.update(view.payload);
    return true;
  }

  // 3. ดรอปดาวน์สลับไม้ / ขายของ / ส่งของให้เพื่อน
  if (
    interaction.isStringSelectMenu() &&
    (interaction.customId.startsWith("vault:") ||
      interaction.customId === "shop:panel_equip" ||
      interaction.customId === "shop:panel_sell")
  ) {
    // สลับไม้กายสิทธิ์
    if (
      interaction.customId === "vault:equip" ||
      interaction.customId === "shop:panel_equip"
    ) {
      const wandKey = interaction.values[0];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";

      if (wandKey === "none") {
        user.equippedWand = null;
        notice = "🪄 ถอดไม้กายสิทธิ์กลับไปใช้ไม้ฝึกหัดแล้ว!";
      } else {
        const item = SHOP_ITEMS[wandKey];
        if (!item || item.type !== "wand" || !(user.inventory[wandKey] > 0)) {
          notice = "❌ ไม่พบไม้กายสิทธิ์นี้ในคลัง";
        } else {
          user.equippedWand = wandKey;
          notice = `🪄 สวมใส่ **${item.name}** เรียบร้อย!`;
        }
      }
      saveEconomy(data);

      await interaction.update({
        content: "",
        ...buildVaultView(interaction.user.id, displayName, notice),
      });
      return true;
    }

    // สวมใส่ / ถอด ชุดเกราะ + แหวน + สร้อย + กำไล
    if (interaction.customId === "vault:equip_armor") {
      const gearKey = interaction.values[0];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";
      const slotMap = {
        armor: { field: "equippedArmor", label: "🛡️ ชุดเกราะ" },
        ring: { field: "equippedRing", label: "💍 แหวน" },
        necklace: { field: "equippedNecklace", label: "📿 สร้อย" },
        bracelet: { field: "equippedBracelet", label: "🪬 กำไล" },
      };

      if (gearKey === "none" || gearKey.startsWith("none:")) {
        const slotType = gearKey.includes(":") ? gearKey.split(":")[1] : "armor";
        const cfg = slotMap[slotType] || slotMap.armor;
        user[cfg.field] = null;
        notice = `${cfg.label} ถอดออกเรียบร้อยแล้ว`;
      } else {
        const item = SHOP_ITEMS[gearKey];
        const cfg = item ? slotMap[item.type] : null;
        if (!item || !cfg || !(user.inventory[gearKey] > 0)) {
          notice = "❌ ไม่พบอุปกรณ์นี้ในคลัง";
        } else {
          user[cfg.field] = gearKey;
          notice = `✅ สวมใส่ **${item.name}** เรียบร้อย! *(${item.desc})*`;
        }
      }
      saveEconomy(data);
      await interaction.update({
        content: "",
        ...buildVaultView(interaction.user.id, displayName, notice),
      });
      return true;
    }

    // กดใช้ไอเทมพิเศษ (21 ไอเทมจากกล่องสุ่ม!)
    if (interaction.customId === "vault:use_active") {
      const itemKey = interaction.values[0];
      const res = useActiveItemFromVault(interaction.user.id, itemKey);
      await interaction.update({
        content: "",
        ...buildVaultView(interaction.user.id, displayName, res.notice),
      });
      return true;
    }

    // ขายไอเทมคืนร้าน 50%
    if (
      interaction.customId === "vault:sell" ||
      interaction.customId === "shop:panel_sell"
    ) {
      const itemKey = interaction.values[0];
      const item = SHOP_ITEMS[itemKey];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";

      if (!item || !(user.inventory[itemKey] > 0)) {
        notice = "❌ ไม่มีไอเทมนี้ในคลังแล้วเพื่อน";
      } else {
        const refund = Math.floor(item.price * 0.5);
        user.inventory[itemKey] -= 1;
        if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
        if (item.type === "wand" && user.equippedWand === itemKey && !(user.inventory[itemKey] > 0)) {
          user.equippedWand = null;
        }
        if (item.type === "armor" && user.equippedArmor === itemKey && !(user.inventory[itemKey] > 0)) {
          user.equippedArmor = null;
        }
        if (item.type === "ring" && user.equippedRing === itemKey && !(user.inventory[itemKey] > 0)) {
          user.equippedRing = null;
        }
        if (item.type === "necklace" && user.equippedNecklace === itemKey && !(user.inventory[itemKey] > 0)) {
          user.equippedNecklace = null;
        }
        if (item.type === "bracelet" && user.equippedBracelet === itemKey && !(user.inventory[itemKey] > 0)) {
          user.equippedBracelet = null;
        }
        user.galleons += refund;
        saveEconomy(data);
        notice = `💸 ขาย **${item.name}** ×1 สำเร็จ! รับคืน **+${refund} G**`;
      }

      await interaction.update({
        content: "",
        ...buildVaultView(interaction.user.id, displayName, notice),
      });
      return true;
    }

    // ส่งไอเทมให้เพื่อน
    if (interaction.customId.startsWith("vault:gift_item:")) {
      const targetId = interaction.customId.split(":")[2];
      const selected = interaction.values[0];
      const sepIdx = selected.indexOf(":");
      const kind = selected.slice(0, sepIdx);
      const itemId = selected.slice(sepIdx + 1);

      const data = loadEconomy();
      const sender = getEconomyUser(data, interaction.user.id);
      const receiver = getEconomyUser(data, targetId);
      let notice = "";
      let publicMsg = "";

      if (kind === "shop") {
        const item = SHOP_ITEMS[itemId];
        if (!item || !(sender.inventory[itemId] > 0)) {
          notice = "❌ ไม่มีไอเทมนี้ในคลังแล้วเพื่อน";
        } else if (item.type === "wand" && (receiver.inventory[itemId] || 0) > 0) {
          notice = `⚠️ เพื่อนมี **${item.name}** อยู่แล้ว ส่งซ้ำไม่ได้นะ`;
        } else {
          sender.inventory[itemId] -= 1;
          if (sender.inventory[itemId] <= 0) delete sender.inventory[itemId];
          if (item.type === "wand" && sender.equippedWand === itemId && !(sender.inventory[itemId] > 0)) {
            sender.equippedWand = null;
          }
          if (item.type === "armor" && sender.equippedArmor === itemId && !(sender.inventory[itemId] > 0)) {
            sender.equippedArmor = null;
          }
          if (item.type === "ring" && sender.equippedRing === itemId && !(sender.inventory[itemId] > 0)) {
            sender.equippedRing = null;
          }
          if (item.type === "necklace" && sender.equippedNecklace === itemId && !(sender.inventory[itemId] > 0)) {
            sender.equippedNecklace = null;
          }
          if (item.type === "bracelet" && sender.equippedBracelet === itemId && !(sender.inventory[itemId] > 0)) {
            sender.equippedBracelet = null;
          }
          receiver.inventory[itemId] = (receiver.inventory[itemId] || 0) + 1;
          saveEconomy(data);
          notice = `🎁 ส่ง **${item.name}** ×1 ให้ <@${targetId}> เรียบร้อย!`;
          publicMsg = `🎁 <@${interaction.user.id}> ส่ง **${item.name}** ×1 ให้ <@${targetId}>!`;
        }
      } else if (kind === "gem") {
        const gem = GEMS[itemId];
        if (!gem || !(sender.gems?.[itemId] > 0)) {
          notice = "❌ ไม่มีอัญมณีชนิดนี้ในคลังแล้วเพื่อน";
        } else {
          sender.gems[itemId] -= 1;
          if (sender.gems[itemId] <= 0) delete sender.gems[itemId];
          if (!receiver.gems || typeof receiver.gems !== "object") receiver.gems = {};
          receiver.gems[itemId] = (receiver.gems[itemId] || 0) + 1;
          saveEconomy(data);
          notice = `🎁 ส่ง ${gem.emoji} **${gem.name}** ×1 ให้ <@${targetId}> เรียบร้อย!`;
          publicMsg = `🎁 <@${interaction.user.id}> ส่ง ${gem.emoji} **${gem.name}** ×1 ให้ <@${targetId}>!`;
        }
      } else if (kind === "custom") {
        if (!(sender.customItems[itemId] > 0)) {
          notice = "❌ ไม่มีไอเทมพิเศษนี้ในคลังแล้วเพื่อน";
        } else {
          sender.customItems[itemId] -= 1;
          if (sender.customItems[itemId] <= 0) delete sender.customItems[itemId];
          receiver.customItems[itemId] =
            (receiver.customItems[itemId] || 0) + 1;
          saveEconomy(data);
          notice = `🎁 ส่งไอเทมพิเศษ **${itemId}** ×1 ให้ <@${targetId}> เรียบร้อย!`;
          publicMsg = `🎁 <@${interaction.user.id}> ส่งไอเทมพิเศษ **${itemId}** ×1 ให้ <@${targetId}>!`;
        }
      }

      if (publicMsg) {
        await interaction.channel?.send(publicMsg).catch(() => {});
      }

      await interaction.update({
        content: "",
        ...buildVaultView(interaction.user.id, displayName, notice),
      });
      return true;
    }
  }

  return false;
}

module.exports = {
  MAX_VAULT_SLOTS,
  isVaultCommand,
  isAdminItemCommand,
  buildVaultPanelPayload,
  buildVaultView,
  handleVaultCommand,
  handleVaultInteraction,
};
