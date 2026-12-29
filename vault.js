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
const { loadEconomy, saveEconomy, getEconomyUser } = require("./storage");
const { MAX_LOAN, getMaxStamina } = require("./bank");
const { SHOP_ITEMS } = require("./shop");
const { GEMS, GEM_ORDER, getWandEffectiveInfo } = require("./mining");

const MAX_VAULT_SLOTS = 20;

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
  const eqBonusParts = [];
  if (equippedInfo.totalDmg > 0) eqBonusParts.push(`ดาเมจ +${equippedInfo.totalDmg}`);
  if (equippedInfo.bonusCrit > 0) {
    eqBonusParts.push(`คริ +${Math.round(equippedInfo.bonusCrit * 100)}%`);
  }
  if (equippedInfo.bonusStamina > 0) {
    eqBonusParts.push(`แรงเริ่ม +${equippedInfo.bonusStamina}`);
  }
  const equippedLine = `**${equippedInfo.displayName}** *(${eqBonusParts.length > 0 ? eqBonusParts.join(" | ") : "พื้นฐาน"})*`;

  const wands = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "wand");
  const potions = shopEntries.filter(
    ([k]) => SHOP_ITEMS[k]?.type === "consumable"
  );
  const scrolls = shopEntries.filter(([k]) => SHOP_ITEMS[k]?.type === "scroll");

  const wandText = wands.length
    ? wands
        .map(([k]) => {
          const wInfo = getWandEffectiveInfo(user, k);
          const activeTag = user.equippedWand === k ? " **[กำลังถือ]**" : "";
          const bParts = [];
          if (wInfo.totalDmg > 0) bParts.push(`ดาเมจ +${wInfo.totalDmg}`);
          if (wInfo.bonusCrit > 0) {
            bParts.push(`คริ +${Math.round(wInfo.bonusCrit * 100)}%`);
          }
          if (wInfo.bonusStamina > 0) {
            bParts.push(`แรงเริ่ม +${wInfo.bonusStamina}`);
          }
          return `• **${wInfo.displayName}**${activeTag} — ${bParts.length > 0 ? bParts.join(" | ") : "พื้นฐาน"}`;
        })
        .join("\n")
    : "*ยังไม่มีไม้กายสิทธิ์จากร้านค้า*";

  const gemItems = GEM_ORDER.filter((gKey) => (user.gems?.[gKey] || 0) > 0);
  const gemText = gemItems.length
    ? gemItems
        .map((gKey) => {
          const g = GEMS[gKey];
          return `${g.emoji} **${g.name}** ×${user.gems[gKey]}`;
        })
        .join(" • ")
    : "*ยังไม่มีอัญมณี (ไปขุดที่ห้องเหมืองแร่!)*";

  const potionText = potions.length
    ? potions
        .map(([k, qty]) => {
          const item = SHOP_ITEMS[k];
          return `• **${item.name}** ×${qty} — ${item.desc.replace(/^กดใช้ใน !duel:\s*/i, "")}`;
        })
        .join("\n")
    : "*ยังไม่มีน้ำยา*";

  const scrollText = scrolls.length
    ? scrolls
        .map(([k, qty]) => {
          const item = SHOP_ITEMS[k];
          return `• **${item.name}** ×${qty} — ${item.desc.replace(/^ร่าย\s*/i, "")}`;
        })
        .join("\n")
    : "*ยังไม่มีม้วนคาถา*";

  const customText = customEntries.length
    ? customEntries.map(([name, qty]) => `• **${name}** ×${qty}`).join("\n")
    : "*ยังไม่มีไอเทมพิเศษ*";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`📦 คลังเก็บของของ ${displayName}`)
    .setDescription(
      `${header}` +
        `🪄 ไม้ที่ถืออยู่: ${equippedLine}\n` +
        `💰 เงิน: **${user.galleons} G** • 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** • 💧 แรงเริ่มประลอง: **${maxSt}/100**\n` +
        `📊 ความจุคลัง: **${usedSlots}/${MAX_VAULT_SLOTS} ช่อง**`
    )
    .addFields(
      { name: `🪄 ไม้กายสิทธิ์ (${wands.length})`, value: wandText },
      { name: `🧪 น้ำยา (${potions.length} ชนิด)`, value: potionText },
      {
        name: `📜 ม้วนคาถาต้องห้าม (${scrolls.length} ชนิด)`,
        value: scrollText,
      },
      {
        name: `🎁 ไอเทมพิเศษ / ของสะสม (${customEntries.length})`,
        value: customText,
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
    const equipOptions = wands.map(([key]) => {
      const item = SHOP_ITEMS[key];
      const tag = user.equippedWand === key ? " [กำลังถือ]" : "";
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

  // แถว 2: เมนูขายไอเทมจากร้านค้าคืน 50% (ทีละ 1 ชิ้น)
  if (shopEntries.length > 0) {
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
  }

  // 2. เลือกเพื่อนที่จะส่งของ -> โชว์ดรอปดาวน์เลือกไอเทมในคลัง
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

    const data = loadEconomy();
    const user = getEconomyUser(data, interaction.user.id);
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
    for (const [name, qty] of customEntries) {
      options.push({
        label: `🎁 ${name} [มี ${qty}]`.slice(0, 100),
        description: "ส่งไอเทมพิเศษให้เพื่อน 1 ชิ้น",
        value: `custom:${name.slice(0, 90)}`,
      });
    }

    if (options.length === 0) {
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

    const targetName =
      interaction.members.first()?.displayName ||
      target.displayName ||
      target.username;

    const selectRow = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`vault:gift_item:${target.id}`)
        .setPlaceholder(`เลือกไอเทมที่จะส่งให้ ${targetName}...`.slice(0, 100))
        .addOptions(options.slice(0, 25))
    );
    const backRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("vault:refresh")
        .setLabel("ยกเลิก / กลับหน้าคลัง")
        .setEmoji("⬅️")
        .setStyle(ButtonStyle.Secondary)
    );

    await interaction.update({
      content: `🎁 กำลังจะส่งของให้ **${targetName}** (<@${target.id}>) — เลือกไอเทมด้านล่างเลย:`,
      embeds: [],
      components: [selectRow, backRow],
    });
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
        if (item.type === "wand" && user.equippedWand === itemKey) {
          user.equippedWand = null;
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
          if (item.type === "wand" && sender.equippedWand === itemId) {
            sender.equippedWand = null;
          }
          receiver.inventory[itemId] = (receiver.inventory[itemId] || 0) + 1;
          saveEconomy(data);
          notice = `🎁 ส่ง **${item.name}** ×1 ให้ <@${targetId}> เรียบร้อย!`;
          publicMsg = `🎁 <@${interaction.user.id}> ส่ง **${item.name}** ×1 ให้ <@${targetId}>!`;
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
