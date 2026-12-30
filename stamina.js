const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require("discord.js");
const { loadEconomy, saveEconomy, getEconomyUser } = require("./storage");

const MAX_ENERGY = 100;
const REGEN_AMOUNT = 3; // ฟื้น +3 สเตมิน่า
const REGEN_INTERVAL_MS = 5 * 60 * 1000; // ทุก 5 นาที
const REGEN_INTERVAL_MINUTES = 5;
const PEPPERUP_RESTORE = 50; // ดื่มน้ำยาชูกำลังฟื้น +50 สเตมิน่า

function makeEnergyBar(current, max = MAX_ENERGY, length = 7) {
  const ratio = Math.max(0, Math.min(1, current / max));
  const filled = Math.round(ratio * length);
  return "🟨".repeat(filled) + "⬛".repeat(length - filled);
}

function formatWait(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours} ชม. ${mins} นาที`;
  }
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

// คำนวณฟื้นฟูสเตมิน่าอัตโนมัติ (Lazy Regen) บน object user
function applyEnergyRegen(user, now = Date.now()) {
  if (typeof user.stamina !== "number") user.stamina = MAX_ENERGY;
  if (typeof user.staminaUpdatedAt !== "number") user.staminaUpdatedAt = now;

  if (user.stamina >= MAX_ENERGY) {
    user.stamina = MAX_ENERGY;
    user.staminaUpdatedAt = now;
    return false;
  }

  const elapsed = Math.max(0, now - user.staminaUpdatedAt);
  const ticks = Math.floor(elapsed / REGEN_INTERVAL_MS);
  if (ticks <= 0) return false;

  const gained = ticks * REGEN_AMOUNT;
  user.stamina = Math.min(MAX_ENERGY, user.stamina + gained);
  if (user.stamina >= MAX_ENERGY) {
    user.staminaUpdatedAt = now;
  } else {
    user.staminaUpdatedAt += ticks * REGEN_INTERVAL_MS;
  }
  return true;
}

function getEnergyState(userId) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const now = Date.now();
  const changed = applyEnergyRegen(user, now);
  if (changed) saveEconomy(eco);

  const missing = MAX_ENERGY - user.stamina;
  let msUntilFull = 0;
  if (missing > 0) {
    const ticksNeeded = Math.ceil(missing / REGEN_AMOUNT);
    const elapsedSinceLastTick = Math.max(0, now - user.staminaUpdatedAt);
    msUntilFull = Math.max(
      0,
      ticksNeeded * REGEN_INTERVAL_MS - elapsedSinceLastTick
    );
  }

  return {
    stamina: user.stamina,
    maxStamina: MAX_ENERGY,
    bar: makeEnergyBar(user.stamina, MAX_ENERGY),
    msUntilFull,
    pepperupQty: user.inventory?.pepperup || 0,
  };
}

function estimateWaitForEnergy(user, targetEnergy, now = Date.now()) {
  const deficit = Math.max(0, targetEnergy - user.stamina);
  if (deficit <= 0) return 0;
  const ticksNeeded = Math.ceil(deficit / REGEN_AMOUNT);
  const elapsed = Math.max(0, now - user.staminaUpdatedAt);
  return Math.max(1000, ticksNeeded * REGEN_INTERVAL_MS - elapsed);
}

function checkEnergyEnough(userId, cost) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const now = Date.now();
  const changed = applyEnergyRegen(user, now);
  if (changed) saveEconomy(eco);

  if (user.stamina < cost) {
    return {
      ok: false,
      stamina: user.stamina,
      maxStamina: MAX_ENERGY,
      cost,
      waitMs: estimateWaitForEnergy(user, cost, now),
      pepperupQty: user.inventory?.pepperup || 0,
    };
  }
  return {
    ok: true,
    stamina: user.stamina,
    maxStamina: MAX_ENERGY,
    cost,
    pepperupQty: user.inventory?.pepperup || 0,
  };
}

function consumeEnergy(userId, cost) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const now = Date.now();
  applyEnergyRegen(user, now);

  if (user.stamina < cost) {
    saveEconomy(eco);
    return {
      ok: false,
      stamina: user.stamina,
      maxStamina: MAX_ENERGY,
      cost,
      waitMs: estimateWaitForEnergy(user, cost, now),
      pepperupQty: user.inventory?.pepperup || 0,
    };
  }

  const wasFull = user.stamina >= MAX_ENERGY;
  user.stamina -= cost;
  if (wasFull) {
    user.staminaUpdatedAt = now;
  }
  saveEconomy(eco);

  return {
    ok: true,
    stamina: user.stamina,
    maxStamina: MAX_ENERGY,
    cost,
    bar: makeEnergyBar(user.stamina, MAX_ENERGY),
    pepperupQty: user.inventory?.pepperup || 0,
  };
}

function restoreEnergy(userId, amount) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const now = Date.now();
  applyEnergyRegen(user, now);

  const before = user.stamina;
  user.stamina = Math.min(MAX_ENERGY, user.stamina + Math.max(0, amount));
  if (user.stamina >= MAX_ENERGY) {
    user.staminaUpdatedAt = now;
  }
  saveEconomy(eco);

  return {
    restored: user.stamina - before,
    stamina: user.stamina,
    maxStamina: MAX_ENERGY,
    bar: makeEnergyBar(user.stamina, MAX_ENERGY),
  };
}

function buildLowEnergyReply(check) {
  const drinkHint =
    check.pepperupQty > 0
      ? `หรือกดปุ่ม **🧪 ดื่มน้ำยาชูกำลัง (+${PEPPERUP_RESTORE} ⚡)** ด้านล่างได้ทันที!`
      : `*(ซื้อ **🧪 น้ำยาชูกำลัง** จากร้านค้าตรอกไดแอกอนมาดื่มฟื้น +${PEPPERUP_RESTORE} ⚡ ได้!)*`;

  const components =
    check.pepperupQty > 0
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId("stamina:drink_pepperup")
              .setLabel(`ดื่มน้ำยาชูกำลัง (+${PEPPERUP_RESTORE} ⚡) [มี ${check.pepperupQty}]`)
              .setEmoji("🧪")
              .setStyle(ButtonStyle.Success)
          ),
        ]
      : [];

  return {
    content:
      `⚡ **สเตมิน่าไม่พอเพื่อน!** ต้องการ **${check.cost} ⚡** *(ตอนนี้มี **${check.stamina}/${check.maxStamina} ⚡**)*\n` +
      `⏳ พักฟื้นอัตโนมัติอีก **${formatWait(check.waitMs)}** *(ฟื้น +${REGEN_AMOUNT} ⚡ / ${REGEN_INTERVAL_MINUTES} นาที)* ${drinkHint}`,
    components,
    flags: MessageFlags.Ephemeral,
  };
}

async function handleStaminaInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (interaction.customId !== "stamina:drink_pepperup") return false;

  const userId = interaction.user.id;
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);
  const now = Date.now();
  applyEnergyRegen(user, now);

  if ((user.inventory?.pepperup || 0) <= 0) {
    await interaction.reply({
      content: "❌ ไม่มี **🧪 น้ำยาชูกำลัง** ในคลังเลยเพื่อน ไปซื้อที่ร้านค้าตรอกไดแอกอนก่อนนะ!",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (user.stamina >= MAX_ENERGY) {
    await interaction.reply({
      content: `⚡ สเตมิน่าเต็ม **${MAX_ENERGY}/${MAX_ENERGY}** อยู่แล้วเพื่อน เก็บน้ำยาไว้ก่อนเถอะ!`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  user.inventory.pepperup -= 1;
  if (user.inventory.pepperup <= 0) delete user.inventory.pepperup;

  const before = user.stamina;
  user.stamina = Math.min(MAX_ENERGY, user.stamina + PEPPERUP_RESTORE);
  if (user.stamina >= MAX_ENERGY) user.staminaUpdatedAt = now;
  const leftQty = user.inventory.pepperup || 0;
  saveEconomy(eco);

  await interaction.reply({
    content:
      `🧪 ซด **น้ำยาชูกำลัง** สดชื่นขึ้นทันตา! ฟื้นสเตมิน่า **+${user.stamina - before} ⚡**\n` +
      `⚡ สเตมิน่าตอนนี้: **${user.stamina}/${MAX_ENERGY}** ${makeEnergyBar(user.stamina)} *(เหลือน้ำยาชูกำลังอีก ${leftQty} ขวด)*`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

module.exports = {
  MAX_ENERGY,
  REGEN_AMOUNT,
  REGEN_INTERVAL_MS,
  REGEN_INTERVAL_MINUTES,
  PEPPERUP_RESTORE,
  makeEnergyBar,
  formatWait,
  getEnergyState,
  checkEnergyEnough,
  consumeEnergy,
  restoreEnergy,
  buildLowEnergyReply,
  handleStaminaInteraction,
};
