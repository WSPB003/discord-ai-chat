const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadRpgStats,
  getRpgUser,
} = require("./storage");
const { getScrollMiscastChance, formatMiscastPct } = require("./skills");
const {
  START_GALLEONS,
  MAX_LOAN,
  DAILY_REWARD,
  getMaxStamina,
} = require("./bank");

const SHOP_COMMANDS = new Set(["!shop", "!equip", "!sell"]);

const SHOP_ITEMS = {
  // ===== ไม้กายสิทธิ์ (type: 'wand') =====
  wand_holly: {
    name: "ไม้ฮอลลี่ (ขนนกฟีนิกซ์)",
    type: "wand",
    price: 600,
    bonusDmg: 3,
    bonusCrit: 0,
    desc: "ถาวร: ดาเมจคาถา +3 ใน !duel",
  },
  wand_oak: {
    name: "ไม้โอ๊ก (เอ็นหัวใจมังกร)",
    type: "wand",
    price: 1200,
    bonusDmg: 6,
    bonusCrit: 0,
    desc: "ถาวร: ดาเมจคาถา +6 ใน !duel",
  },
  wand_walnut: {
    name: "ไม้วอลนัต (ขนหางยูนิคอร์น)",
    type: "wand",
    price: 2200,
    bonusDmg: 9,
    bonusCrit: 0.05,
    desc: "ถาวร: ดาเมจ +9 | คริติคอล +5%",
  },
  wand_elder: {
    name: "ไม้เอลเดอร์ (Elder Wand)",
    type: "wand",
    price: 5000,
    bonusDmg: 14,
    bonusCrit: 0.1,
    desc: "ถาวร: ดาเมจ +14 | คริติคอล +10%",
  },

  // ===== น้ำยา (type: 'consumable') =====
  pepperup: {
    name: "น้ำยาชูกำลัง",
    type: "consumable",
    price: 150,
    desc: "กดใช้ใน !duel: ฟื้นแรง +40 (ไม่เสียเทิร์น)",
  },
  episkey_kit: {
    name: "น้ำยาฟื้นฟู",
    type: "consumable",
    price: 200,
    desc: "กดใช้ใน !duel / ดันเจี้ยน: ฟื้นเลือด +30/+45 (ไม่เสียเทิร์น)",
  },
  heal_elixir: {
    name: "น้ำยาฟื้นฟูขั้นสูง (+100 HP)",
    type: "consumable",
    price: 400,
    desc: "กดใช้ในดันเจี้ยน / PvP: ฟื้นเลือดทันที +100 HP (ไม่เสียเทิร์น)",
  },
  mana_elixir: {
    name: "น้ำยามานาบริสุทธิ์ (+100 MP)",
    type: "consumable",
    price: 300,
    desc: "กดใช้ในดันเจี้ยน / PvP: ฟื้นมานา/แรงเต็มพิกัด +100 MP (ไม่เสียเทิร์น)",
  },
  felix_felicis: {
    name: "น้ำยานำโชค",
    type: "consumable",
    price: 450,
    desc: "กดใช้ใน !duel: โจมตีครั้งถัดไปคริติคอล 100%",
  },

  // ===== ม้วนคาถาใช้ครั้งเดียว (ขายเฉพาะ 📙 ระดับกลาง & 📕 ระดับสูง • โอกาสพลาด 22%!) =====
  sectum_scroll: {
    name: "ม้วนคาถา คมดาบโลหิต [📙กลาง]",
    type: "scroll",
    spellKey: "sectumsempra",
    price: 350,
    desc: "ใช้ 1 ครั้งใน PvP/ดัน (⚠️ พลาด 22% — ระดับกลาง)",
  },
  crucio_scroll: {
    name: "ม้วนคาถา คำสาปกรีดแทง [📕สูง]",
    type: "scroll",
    spellKey: "crucio",
    price: 500,
    desc: "ใช้ 1 ครั้ง ทะลุเกราะ (⚠️ พลาด 22% — ระดับสูง)",
  },
  imperio_scroll: {
    name: "ม้วนคาถา คำสาปสะกดใจ [📕สูง]",
    type: "scroll",
    spellKey: "imperio",
    price: 500,
    desc: "ใช้ 1 ครั้ง บังคับตีตัวเอง (⚠️ พลาด 22% — ระดับสูง)",
  },
  avada_scroll: {
    name: "ม้วนคาถา คำสาปพิฆาต [👑ต้องห้าม]",
    type: "scroll",
    spellKey: "avada",
    shopHidden: true, // ❌ ระดับต้องห้ามไม่มีขายในร้าน! ต้องเรียนที่ #ศูนย์เรียนคาถา หรือดรอปจากบอสโหมดนรก
    price: 1000,
    desc: "ใช้ 1 ครั้ง ปิดฉาก (⚠️ พลาด 22% — ไม่มีขายในร้าน)",
  },

  // ===== 🪄 ไม้กายสิทธิ์ลิมิเต็ดจากกล่องสุ่ม (ไม่มีขายในร้าน • ตีบวก +1..+10 ต่อได้!) =====
  wand_willow: {
    name: "🌿 ไม้กิ่งวิลโลว์จอมซน [Common]",
    type: "wand",
    shopHidden: true,
    rarity: "common",
    price: 5500,
    bonusDmg: 16,
    bonusCrit: 0.11,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +16 | คริ +11% (แรงกว่าไม้ร้านทุกด้าม • ตีบวก +10 ได้)",
  },
  wand_frost: {
    name: "❄️ ไม้ผลึกเหมันต์ [Rare]",
    type: "wand",
    shopHidden: true,
    rarity: "rare",
    price: 6500,
    bonusDmg: 18,
    bonusCrit: 0.12,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +18 | คริ +12% (ตีบวก +10 ได้)",
  },
  wand_merfolk: {
    name: "🌊 ไม้แกนเกล็ดเงือก [Rare]",
    type: "wand",
    shopHidden: true,
    rarity: "rare",
    price: 7500,
    bonusDmg: 19,
    bonusCrit: 0.12,
    mpRegen: 4,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +19 | คริ +12% | ฟื้น +4 MP/ตา (ตีบวก +10 ได้)",
  },
  wand_thunder: {
    name: "⚡ ไม้แกนพายุสายฟ้า [Epic]",
    type: "wand",
    shopHidden: true,
    rarity: "epic",
    price: 9000,
    bonusDmg: 21,
    bonusCrit: 0.13,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +21 | คริ +13% (ตีบวก +10 ได้)",
  },
  wand_bloodmoon: {
    name: "🩸 ไม้จันทราสีเลือด [Epic]",
    type: "wand",
    shopHidden: true,
    rarity: "epic",
    price: 10500,
    bonusDmg: 22,
    bonusCrit: 0.14,
    lifesteal: 0.05,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +22 | คริ +14% | ดูดเลือด 5% (ตีบวก +10 ได้)",
  },
  wand_slytherin_fang: {
    name: "🐍 ไม้เขี้ยวสลิธีริน [Epic]",
    type: "wand",
    shopHidden: true,
    rarity: "epic",
    price: 11500,
    bonusDmg: 23,
    bonusCrit: 0.14,
    antiHeal: 0.5,
    desc: "ลิมิเต็ดกล่องสุ่ม: ดาเมจ +23 | คริ +14% | ตัดดูดเลือดศัตรู -50%!",
  },
  wand_phoenix_gold: {
    name: "🐦 ไม้ทองคำฟีนิกซ์ [SSR]",
    type: "wand",
    shopHidden: true,
    rarity: "ssr",
    price: 14000,
    bonusDmg: 25,
    bonusCrit: 0.15,
    dmgMult: 0.08,
    desc: "ลิมิเต็ดกล่องสุ่ม SSR: ดาเมจ +25 | คริ +15% | ตีแรงขึ้น +8%!",
  },
  wand_gryffindor_lion: {
    name: "🦁 ไม้ราชสีห์กริฟฟินดอร์ [SSR]",
    type: "wand",
    shopHidden: true,
    rarity: "ssr",
    price: 16500,
    bonusDmg: 27,
    bonusCrit: 0.16,
    dmgMult: 0.12,
    desc: "ลิมิเต็ดกล่องสุ่ม SSR: ดาเมจ +27 | คริ +16% | ตีแรงขึ้น +12%!",
  },
  wand_galaxy: {
    name: "💫 ไม้ดาราจักรนิรันดร์ [Mythic]",
    type: "wand",
    shopHidden: true,
    rarity: "mythic",
    price: 26000,
    bonusDmg: 34,
    bonusCrit: 0.2,
    dmgMult: 0.2,
    mpRegen: 6,
    desc: "สุดยอดไม้ Mythic: ดาเมจ +34 | คริ +20% | ตีแรง +20% | ฟื้น +6 MP/ตา!",
  },

  // ===== 🪄 ไม้กายสิทธิ์สายตีแรงโคตร (Exclusive เฉพาะ 👑 หีบต้องห้าม SSR 100,000 G!) =====
  wand_dark_phoenix: {
    name: "🔥 ไม้เพลิงโลกันตร์ฟีนิกซ์ดำ [SSR]",
    type: "wand",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "ssr",
    price: 19000,
    bonusDmg: 29,
    bonusCrit: 0.17,
    dmgMult: 0.15,
    desc: "หีบ SSR เท่านั้น: ดาเมจ +29 | คริ +17% | ตีแรงขึ้น +15% (ตีบวก +10 ได้)",
  },
  wand_nebula: {
    name: "🌌 ไม้เนบิวลาอาถรรพ์ [SSR]",
    type: "wand",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "ssr",
    price: 23000,
    bonusDmg: 31,
    bonusCrit: 0.18,
    dmgMult: 0.18,
    mpRegen: 8,
    desc: "หีบ SSR เท่านั้น: ดาเมจ +31 | คริ +18% | ตีแรง +18% + ฟื้น +8 MP/ตา!",
  },
  wand_merlin_bolt: {
    name: "⚡ ไม้สายฟ้าเมอร์ลินโบราณ [Mythic]",
    type: "wand",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 34000,
    bonusDmg: 37,
    bonusCrit: 0.22,
    dmgMult: 0.25,
    armorPierce: true,
    desc: "หีบ SSR เท่านั้น: ดาเมจ +37 | คริ +22% | ตีแรง +25% + เจาะเกราะ 100%!",
  },
  wand_ancient_dragon: {
    name: "🐉 ไม้หัวใจมังกรบรรพกาล [Mythic]",
    type: "wand",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 44000,
    bonusDmg: 40,
    bonusCrit: 0.24,
    dmgMult: 0.3,
    armorPierce: true,
    antiHeal: 0.75,
    desc: "หีบ SSR เท่านั้น: ดาเมจ +40 | คริ +24% | ตีแรง +30% + เจาะเกราะ 100% + ตัดดูดเลือด -75%!",
  },
  wand_death_elder: {
    name: "☠️ ไม้เอลเดอร์แห่งยมทูต [Mythic]",
    type: "wand",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 55000,
    bonusDmg: 45,
    bonusCrit: 0.25,
    dmgMult: 0.35,
    armorPierce: true,
    lifesteal: 0.15,
    desc: "ท็อปสุดในเกม (หีบ SSR): ดาเมจ +45 | คริ +25% | ตีแรง +35% + เจาะเกราะ 100% + ดูดเลือด 15%!",
  },

  // ===== 🛡️ 12 เสื้อคลุม & ชุดเกราะเวทมนตร์จากกล่องสุ่ม =====
  armor_robe: {
    name: "🧥 เสื้อคลุมนักเรียนเสริมเวท [Common]",
    type: "armor",
    shopHidden: true,
    rarity: "common",
    price: 500,
    bonusHp: 15,
    bonusMp: 0,
    dmgReduce: 0,
    desc: "เกราะถาวร: Max HP +15 ในดันเจี้ยน & PvP",
  },
  armor_house_cloak: {
    name: "🧣 เสื้อคลุมบ้านฮอกวอตส์ [Common]",
    type: "armor",
    shopHidden: true,
    rarity: "common",
    price: 900,
    bonusHp: 15,
    bonusMp: 10,
    dmgReduce: 0,
    desc: "เสื้อคลุมถาวร: Max HP +15 | Max MP +10",
  },
  armor_shadow: {
    name: "🦇 ผ้าคลุมเงารัตติกาล [Rare]",
    type: "armor",
    shopHidden: true,
    rarity: "rare",
    price: 1200,
    bonusHp: 20,
    bonusMp: 0,
    dmgReduce: 0.03,
    desc: "เกราะถาวร: Max HP +20 | ลดดาเมจที่โดน -3%",
  },
  armor_seer_cloak: {
    name: "🦉 เสื้อคลุมนักพยากรณ์ [Rare]",
    type: "armor",
    shopHidden: true,
    rarity: "rare",
    price: 1800,
    bonusHp: 25,
    bonusMp: 15,
    dmgReduce: 0.03,
    desc: "เสื้อคลุมถาวร: Max HP +25 | Max MP +15 | ลดดาเมจ -3%",
  },
  armor_auror: {
    name: "🛡️ เกราะมือปราบมาร [Rare]",
    type: "armor",
    shopHidden: true,
    rarity: "rare",
    price: 2000,
    bonusHp: 30,
    bonusMp: 0,
    dmgReduce: 0.05,
    desc: "เกราะถาวร: Max HP +30 | ลดดาเมจที่โดน -5%",
  },
  armor_moon_cloak: {
    name: "🌙 ผ้าคลุมจันทราสีเงิน [Epic]",
    type: "armor",
    shopHidden: true,
    rarity: "epic",
    price: 5000,
    bonusHp: 40,
    bonusMp: 25,
    mpRegen: 5,
    dmgReduce: 0.07,
    desc: "เสื้อคลุม Epic: Max HP +40 | Max MP +25 | ฟื้น +5 MP/ตา | ลดดาเมจ -7%",
  },
  armor_dragon: {
    name: "🐉 เกราะเกล็ดมังกร [Epic]",
    type: "armor",
    shopHidden: true,
    rarity: "epic",
    price: 4500,
    bonusHp: 45,
    bonusMp: 15,
    dmgReduce: 0.08,
    desc: "เกราะถาวร: Max HP +45 | Max MP +15 | ลดดาเมจ -8%",
  },
  armor_order_cloak: {
    name: "⚔️ เสื้อคลุมภาคีนกฟีนิกซ์ [Epic]",
    type: "armor",
    shopHidden: true,
    rarity: "epic",
    price: 6000,
    bonusHp: 50,
    bonusMp: 20,
    dmgReduce: 0.09,
    dmgMult: 0.08,
    desc: "เสื้อคลุม Epic: Max HP +50 | Max MP +20 | ลดดาเมจ -9% | ตีแรง +8%!",
  },
  armor_phoenix: {
    name: "🔥 เสื้อคลุมขนฟีนิกซ์ [SSR]",
    type: "armor",
    shopHidden: true,
    rarity: "ssr",
    price: 10000,
    bonusHp: 60,
    bonusMp: 30,
    dmgReduce: 0.11,
    desc: "เกราะ SSR ถาวร: Max HP +60 | Max MP +30 | ลดดาเมจ -11%",
  },
  armor_merlin_robe: {
    name: "🦅 เสื้อคลุมมหาจอมเวทเมอร์ลิน [SSR]",
    type: "armor",
    shopHidden: true,
    rarity: "ssr",
    price: 14000,
    bonusHp: 65,
    bonusMp: 45,
    mpRegen: 8,
    dmgReduce: 0.12,
    desc: "เสื้อคลุม SSR: Max HP +65 | Max MP +45 | ฟื้น +8 MP/ตา | ลดดาเมจ -12%!",
  },
  armor_hogwarts: {
    name: "👑 ผ้าคลุมผู้พิทักษ์ฮอกวอตส์ [Mythic]",
    type: "armor",
    shopHidden: true,
    rarity: "mythic",
    price: 20000,
    bonusHp: 80,
    bonusMp: 50,
    dmgReduce: 0.15,
    desc: "เกราะ Mythic ถาวร: Max HP +80 | Max MP +50 | ลดดาเมจ -15%",
  },
  armor_death_cloak: {
    name: "👻 ผ้าคลุมล่องหนยมทูต [Mythic]",
    type: "armor",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 45000,
    bonusHp: 95,
    bonusMp: 65,
    dmgReduce: 0.18,
    bonusCrit: 0.1,
    dmgMult: 0.15,
    desc: "เสื้อคลุม Mythic (หีบ SSR): HP +95 | Max MP +65 | ลดดาเมจ -18% | คริ +10% | ตีแรง +15%!",
  },

  // ===== 💍📿🪬 9 เครื่องประดับถาวร (+Max MP • เจาะเกราะ • ตัดดูดเลือด • ตีแรง! Exclusive หีบ SSR 100k!) =====
  ring_ravenclaw: {
    name: "💍 แหวนอัญมณีเรเวนคลอ [Epic]",
    type: "ring",
    shopHidden: true,
    rarity: "epic",
    price: 8000,
    bonusMp: 25,
    bonusDmg: 5,
    bonusCrit: 0.04,
    desc: "แหวน (ออกได้ทั้ง 3 กล่อง): Max MP +25 | ดาเมจ +5 | คริ +4%",
  },
  ring_armor_pierce: {
    name: "💍 แหวนเขี้ยวบาซิลิสก์เจาะเกราะ [SSR]",
    type: "ring",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "ssr",
    price: 18000,
    bonusMp: 35,
    bonusDmg: 10,
    armorPierce: true,
    desc: "แหวน SSR (หีบ SSR): Max MP +35 | ดาเมจ +10 | โจมตีเจาะเกราะ 100%!",
  },
  ring_resurrection: {
    name: "💍 แหวนศิลาชุบวิญญาณ [Mythic]",
    type: "ring",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 36000,
    bonusMp: 55,
    bonusDmg: 16,
    bonusCrit: 0.1,
    armorPierce: true,
    desc: "แหวน Mythic (หีบ SSR): Max MP +55 | ดาเมจ +16 | คริ +10% | เจาะเกราะ 100%!",
  },
  neck_time: {
    name: "📿 สร้อยนาฬิกาย้อนเวลา [Epic]",
    type: "necklace",
    shopHidden: true,
    rarity: "epic",
    price: 8500,
    bonusMp: 30,
    mpRegen: 6,
    desc: "สร้อย (ออกได้ทั้ง 3 กล่อง): Max MP +30 | ฟื้น MP อัตโนมัติ +6/เทิร์น",
  },
  neck_anti_heal: {
    name: "📿 สร้อยคำสาปตัดโลหิต [SSR]",
    type: "necklace",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "ssr",
    price: 19000,
    bonusMp: 40,
    mpRegen: 8,
    antiHeal: 0.7,
    desc: "สร้อย SSR (หีบ SSR): Max MP +40 | ฟื้น +8 MP/เทิร์น | ตัดดูดเลือด & ฮีลศัตรู -70%!",
  },
  neck_slytherin: {
    name: "📿 ล็อกเก็ตซัลลาซาร์ [Mythic]",
    type: "necklace",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 38000,
    bonusMp: 60,
    mpRegen: 12,
    bonusDmg: 12,
    antiHeal: 0.85,
    desc: "สร้อย Mythic (หีบ SSR): Max MP +60 | ฟื้น +12 MP/เทิร์น | ดาเมจ +12 | ตัดดูดเลือด & ฮีล -85%!",
  },
  brace_dragon: {
    name: "🪬 กำไลเกล็ดมังกร [Epic]",
    type: "bracelet",
    shopHidden: true,
    rarity: "epic",
    price: 8500,
    bonusMp: 25,
    bonusHp: 25,
    dmgMult: 0.12,
    desc: "กำไล (ออกได้ทั้ง 3 กล่อง): Max MP +25 | Max HP +25 | โจมตีแรงขึ้น +12%",
  },
  brace_berserk: {
    name: "🪬 กำไลเพลิงโลกันตร์ [SSR]",
    type: "bracelet",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "ssr",
    price: 20000,
    bonusMp: 35,
    bonusHp: 35,
    bonusDmg: 12,
    dmgMult: 0.25,
    desc: "กำไล SSR (หีบ SSR): Max MP +35 | HP +35 | ดาเมจ +12 | โจมตีแรงมาก +25%!",
  },
  brace_phoenix: {
    name: "🪬 กำไลเทพฟีนิกซ์สุริยัน [Mythic]",
    type: "bracelet",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 40000,
    bonusMp: 50,
    bonusHp: 50,
    bonusDmg: 18,
    bonusCrit: 0.08,
    dmgMult: 0.4,
    desc: "กำไล Mythic (หีบ SSR): Max MP +50 | HP +50 | ดาเมจ +18 | คริ +8% | ตีแรงโคตร +40%!",
  },

  // ===== ✨ 21 ไอเทมกดใช้จริง / บัฟ / ชุบชีวิต (ไม่มีขายในร้าน — หาจากกล่องสุ่ม & ผลผลิตสัตว์!) =====
  phoenix_feather: {
    name: "🪶 ขนนกฟีนิกซ์ชุบชีวิต [SSR]",
    type: "active",
    shopHidden: true,
    rarity: "ssr",
    price: 2400,
    desc: "ชุบชีวิตอัตโนมัติในดันเจี้ยนเดี่ยว / ชุบเพื่อนในตี้ / ใช้ชุบชีวิตสัตว์เลี้ยง!",
  },
  phoenix_tear: {
    name: "💧 น้ำตาฟีนิกซ์ [SSR]",
    type: "active",
    shopHidden: true,
    rarity: "ssr",
    price: 2200,
    desc: "ใช้ชุบชีวิตสัตว์เลี้ยง หรือกดใช้รักษาห้องพยาบาลทุกระดับ + ฟื้น ⚡100%!",
  },
  upgrade_stone_100: {
    name: "💎 อัญมณีตีบวกติด 100% [Epic]",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 8000,
    desc: "กดใช้บัฟ: ตีบวกไม้ครั้งถัดไปติด 100% ไม่แตกแน่นอน! (ออกได้ทั้ง 3 กล่อง)",
  },
  pierce_rune: {
    name: "🗡️ รูนเจาะเกราะสมบูรณ์ [Epic]",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 4500,
    desc: "กดใช้บัฟ: ลงดันเจี้ยน / PvP รอบหน้า ทุกการโจมตีเจาะเกราะ 100%!",
  },
  anti_heal_vial: {
    name: "🩸 ขวดคำสาปตัดดูดเลือด [Epic]",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 4500,
    desc: "กดใช้บัฟ: ลงดันเจี้ยน / PvP รอบหน้า ตัดดูดเลือด & ตัดฮีลศัตรู -80%!",
  },
  titan_elixir: {
    name: "💥 น้ำยาพลังมหาประลัย [SSR]",
    type: "active",
    shopHidden: true,
    rarity: "ssr",
    price: 9000,
    desc: "กดใช้บัฟ: ลงดันเจี้ยน / PvP รอบหน้า โจมตีแรงมาก +45% + คริ +15%!",
  },
  choc_frog: {
    name: "🍫 ช็อกโกแลตกบวิเศษ",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 120,
    desc: "กดใช้: ฟื้นสเตมิน่าทันที +30 ⚡",
  },
  butterbeer_gold: {
    name: "🍺 บัตเตอร์เบียร์ทองคำ",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 240,
    desc: "กดใช้: ฟื้นสเตมิน่าทันที +60 ⚡",
  },
  elixir_stamina: {
    name: "⚡ น้ำอมฤตพลังไร้ขีด",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 420,
    desc: "กดใช้: ฟื้นสเตมิน่าเต็ม 100/100 ⚡ ทันที!",
  },
  mine_magnet: {
    name: "🧲 แม่เหล็กดูดอัญมณี",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 220,
    desc: "กดใช้บัฟ: ขุดเหมืองรอบหน้าได้แร่เพิ่ม +2 ชิ้น + โอกาสแร่หายากพุ่ง!",
  },
  exp_candle: {
    name: "🕯️ เทียนแห่งปัญญา (EXP×2)",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 280,
    desc: "กดใช้บัฟ: เคลียร์ดันเจี้ยนรอบหน้าได้ EXP ×2!",
  },
  leprechaun_coin: {
    name: "💰 เหรียญเลเปรอคอน (งาน×2)",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 360,
    desc: "กดใช้บัฟ: ทำงานรอบหน้าได้เงินรางวัล ×2!",
  },
  merlin_charm: {
    name: "🛡️ ยันต์คุ้มครองเมอร์ลิน",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 900,
    desc: "กดใช้บัฟ: กันเข้าห้องพยาบาล 1 ครั้งเมื่อแพ้ดันเจี้ยน (ประหยัดค่ารักษา!)",
  },
  casino_fate_coin: {
    name: "🎲 เหรียญชะตาคาสิโน",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 600,
    desc: "กดใช้บัฟ: ป้องกันคำสาปหมดตัวในคาสิโนได้ 1 ครั้ง!",
  },
  skill_coupon_50: {
    name: "🎟️ คูปองลดค่าเรียนคาถา 50%",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 800,
    desc: "กดใช้บัฟ: ลดค่าเล่าเรียนคาถาครั้งถัดไป 50%!",
  },
  jail_key: {
    name: "🗝️ กุญแจแหกคุกอัซคาบัน",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 550,
    desc: "กดใช้: หลุดออกจากคุกอัซคาบันทันทีฟรี!",
  },
  coma_cure: {
    name: "💉 เซรุ่มฟื้นฟูโคม่า",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 1500,
    desc: "กดใช้: หายป่วยออกจากห้องพยาบาลทันที (รวมบาดเจ็บหนัก 25,000 G!)",
  },
  rob_cloak: {
    name: "🧥 ผ้าคลุมกันล้วงกระเป๋า (2 ชม.)",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 250,
    desc: "กดใช้: เปิดโล่กันเพื่อนล้วงกระเป๋าเพิ่มทันที 2 ชั่วโมง!",
  },
  dragon_blood: {
    name: "🩸 เลือดมังกรเสริมพลัง",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 1100,
    desc: "กดใช้บัฟ: ลงดันเจี้ยนรอบหน้าได้ Max HP +50 & โจมตีแรงขึ้น +20%!",
  },
  time_hourglass: {
    name: "⏳ นาฬิกาทรายล้างคูลดาวน์",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 450,
    desc: "กดใช้: ล้างคูลดาวน์ทำงาน + ขุดเหมือง + ปล้นธนาคารทั้งหมดทันที!",
  },
  gold_pouch_s: {
    name: "👝 ถุงเกลเลียนลับ",
    type: "active",
    shopHidden: true,
    rarity: "common",
    price: 2500,
    desc: "กดเปิดรับเงินทันที 2,000–5,000 G!",
  },
  gold_pouch_l: {
    name: "💰 หีบเกลเลียนกริงกอตส์",
    type: "active",
    shopHidden: true,
    rarity: "epic",
    price: 18000,
    desc: "กดเปิดรับเงินทันที 15,000–35,000 G!",
  },
  gem_bundle: {
    name: "💎 ห่ออัญมณีรวมมิตร",
    type: "active",
    shopHidden: true,
    rarity: "rare",
    price: 3500,
    desc: "กดเปิดรับอัญมณีสุ่ม 4–6 เม็ดเข้ากระเป๋า (มีลุ้นทับทิม/อเมทิสต์!)",
  },
  philosopher_shard: {
    name: "🌟 เศษศิลาอาถรรพ์ [Mythic]",
    type: "active",
    shopHidden: true,
    rarity: "mythic",
    price: 45000,
    desc: "กดเปิดรับ +60,000 G + ทับทิม×3 + อเมทิสต์×3 + ฟื้นสเตมิน่า 100%!",
  },

  // ===== 🥚 7 ไข่สัตว์หายาก & ไข่สัตว์ในตำนาน (ฟักใน #สัตว์เลี้ยง หรือกดฟักจากคลัง!) =====
  egg_niffler: {
    name: "🥚 ไข่สัตว์หายาก: นิฟเฟลอร์ [Rare]",
    type: "egg",
    petSpecies: "niffler",
    shopHidden: true,
    rarity: "rare",
    price: 1200,
    desc: "กดฟักเป็น 🦦 นิฟเฟลอร์นักล่าทอง (หาได้จากกล่องสุ่มเท่านั้น!)",
  },
  egg_hippogriff: {
    name: "🥚 ไข่สัตว์หายาก: ฮิปโปกริฟฟ์ [Rare]",
    type: "egg",
    petSpecies: "hippogriff",
    shopHidden: true,
    rarity: "rare",
    price: 1500,
    desc: "กดฟักเป็น 🦅 ฮิปโปกริฟฟ์บัคบีค (หาได้จากกล่องสุ่มเท่านั้น!)",
  },
  egg_wolf: {
    name: "🥚 ไข่สัตว์หายาก: หมาป่าจันทรา [Rare]",
    type: "egg",
    petSpecies: "wolf",
    shopHidden: true,
    rarity: "rare",
    price: 1600,
    desc: "กดฟักเป็น 🐺 หมาป่าจันทรา (หาได้จากกล่องสุ่มเท่านั้น!)",
  },
  egg_unicorn: {
    name: "🥚 ไข่สัตว์หายาก: ยูนิคอร์น [Epic]",
    type: "egg",
    petSpecies: "unicorn",
    shopHidden: true,
    rarity: "epic",
    price: 2200,
    desc: "กดฟักเป็น 🦄 ยูนิคอร์นป่าต้องห้าม (หาได้จากกล่องสุ่มเท่านั้น!)",
  },
  egg_phoenix: {
    name: "🌟 ไข่ในตำนาน: นกฟีนิกซ์ฟอกส์ [SSR]",
    type: "egg",
    petSpecies: "phoenix",
    shopHidden: true,
    rarity: "ssr",
    price: 5500,
    desc: "กดฟักเป็น 🐦 นกฟีนิกซ์ฟอกส์ (ผลิตน้ำตาฟีนิกซ์ชุบชีวิตได้!)",
  },
  egg_basilisk: {
    name: "🌟 ไข่ในตำนาน: บาซิลิสก์จิ๋ว [SSR]",
    type: "egg",
    petSpecies: "basilisk",
    shopHidden: true,
    rarity: "ssr",
    price: 6000,
    desc: "กดฟักเป็น 🐍 บาซิลิสก์จิ๋ว (ช่วยกัดพิษทำบอสเปราะ + ลุ้นทับทิม!)",
  },
  egg_dragon: {
    name: "🌟 ไข่ในตำนาน: มังกรหางหนาม [Mythic]",
    type: "egg",
    petSpecies: "dragon",
    shopHidden: true,
    rarity: "mythic",
    price: 8500,
    desc: "กดฟักเป็น 🐉 มังกรหางหนามฮังการี (สุดยอดสัตว์ตำนานพ่นไฟถล่มบอส!)",
  },
  egg_emperor_dragon: {
    name: "👑 ไข่จักรพรรดิ: มังกรจักรพรรดิ [Mythic]",
    type: "egg",
    petSpecies: "emperor_dragon",
    shopHidden: true,
    ssrBoxOnly: true,
    rarity: "mythic",
    price: 35000,
    desc: "หีบ SSR เท่านั้น! กดฟักเป็น 🐉 มังกรจักรพรรดิ (ตีบอสแรงมหาศาล + กางเกราะป้องกันทั้งทีม!)",
  },

  // ===== ⚯ ของ Exclusive เฉพาะหีบเครื่องรางยมทูต [SSR] (ซื้อไม่ได้ • ดรอปจากบอสดันเจี้ยนเครื่องรางยมทูตเท่านั้น!) =====
  wand_true_elder: {
    name: "🪄 ไม้เอลเดอร์แห่งมัจจุราช (True Elder) [Mythic]",
    type: "wand",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "mythic",
    price: 120000,
    bonusDmg: 55,
    bonusCrit: 0.3,
    bonusStamina: 35,
    dmgMult: 0.45,
    armorPierce: true,
    lifesteal: 0.18,
    desc: "เครื่องรางยมทูตแท้! ดาเมจ +55 • คริ +30% • ตีแรง +45% • เจาะเกราะ 100% • ดูดเลือด 18%",
  },
  armor_true_cloak: {
    name: "👻 ผ้าคลุมล่องหนแท้เพฟเวอเรลล์ [Mythic]",
    type: "armor",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "mythic",
    price: 110000,
    bonusHp: 130,
    bonusMp: 90,
    dmgReduce: 0.24,
    dmgMult: 0.2,
    mpRegen: 15,
    desc: "เครื่องรางยมทูตแท้! Max HP +130 • Max MP +90 • ลดดาเมจ -24% • ตีแรง +20% • ฟื้น +15 MP/ตา",
  },
  ring_true_resurrection: {
    name: "💍 หินชุบวิญญาณแห่งมัจจุราช [Mythic]",
    type: "ring",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "mythic",
    price: 115000,
    bonusHp: 60,
    bonusMp: 180,
    dmgMult: 0.25,
    armorPierce: true,
    antiHeal: 0.9,
    mpRegen: 25,
    desc: "เครื่องรางยมทูตแท้! Max MP +180 • HP +60 • ตีแรง +25% • เจาะเกราะ 100% • ตัดฮีล 90% • ฟื้น +25 MP/ตา",
  },
  neck_erised_mind: {
    name: "📿 สร้อยจิตนิรันดร์แอริเซด [SSR]",
    type: "necklace",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "ssr",
    price: 45000,
    bonusMp: 140,
    dmgMult: 0.18,
    dmgReduce: 0.08,
    mpRegen: 15,
    desc: "หีบเครื่องรางยมทูต! Max MP +140 • ตีแรง +18% • ลดดาเมจ -8% • ฟื้น +15 MP/ตา",
  },
  brace_hallows_unbind: {
    name: "🪬 กำไลตัดพันธนาการยมทูต [SSR]",
    type: "bracelet",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "ssr",
    price: 45000,
    bonusMp: 120,
    bonusDmg: 25,
    bonusCrit: 0.15,
    lifesteal: 0.12,
    desc: "หีบเครื่องรางยมทูต! Max MP +120 • ดาเมจ +25 • คริ +15% • ดูดเลือด 12%",
  },
  mind_ward_charm: {
    name: "🕯️ ยันต์สกัดใจสมบูรณ์ [SSR]",
    type: "active",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "ssr",
    price: 25000,
    desc: "กดใช้บัฟ: กันโดนบอสครอบงำจิตใจ 100% ตลอด 1 ดันเจี้ยน + ตีแรงขึ้น +30%!",
  },
  hallows_mass_feather: {
    name: "🪶 ขนนกยมทูตคืนชีพหมู่ [SSR]",
    type: "consumable",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "ssr",
    price: 30000,
    desc: "ใช้ในดันเจี้ยน: ชุบชีวิตเพื่อนที่หมดสติทั้งตี้พร้อมกัน + ฟื้นเลือด 70% HP (ไม่เสียเทิร์น)!",
  },
  upgrade_stone_pack: {
    name: "💎 แพ็กอัญมณีตีบวก 100% ×2 [SSR]",
    type: "active",
    shopHidden: true,
    hallowsBoxOnly: true,
    rarity: "ssr",
    price: 22000,
    desc: "กดเปิดรับ 💎 อัญมณีตีบวกติด 100% ทันที 2 เม็ดเข้าคลัง!",
  },

  // ===== ⚔️ ของ Exclusive กล่องตีบอสระดับสูง 3 กล่อง (400K / 700K / 1M — ดรอปของตีบอสโหดกว่าเดิมทั้งหมด!) =====
  // --- 🌟 SSR Boss-Slayer Pool (400K / 700K / 1M) ---
  wand_slayer_crimson: {
    name: "🗡️ ไม้โลหิตสังหารบอส [SSR]",
    type: "wand",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 85000,
    bonusDmg: 50,
    bonusCrit: 0.26,
    bonusStamina: 25,
    dmgMult: 0.4,
    armorPierce: true,
    lifesteal: 0.16,
    desc: "กล่องตีบอส 400K+: ดาเมจ +50 • คริ +26% • ตีแรง +40% • เจาะเกราะ 100% • ดูดเลือด 16%",
  },
  armor_slayer_aegis: {
    name: "🛡️ เกราะปราการพิชิตบอส [SSR]",
    type: "armor",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 80000,
    bonusHp: 120,
    bonusMp: 80,
    dmgReduce: 0.22,
    dmgMult: 0.18,
    mpRegen: 12,
    desc: "กล่องตีบอส 400K+: Max HP +120 • Max MP +80 • ลดดาเมจ -22% • ตีแรง +18% • ฟื้น +12 MP/ตา",
  },
  ring_slayer_fang: {
    name: "💍 แหวนเขี้ยวสยบบอส [SSR]",
    type: "ring",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 75000,
    bonusMp: 85,
    bonusDmg: 22,
    bonusCrit: 0.14,
    armorPierce: true,
    dmgMult: 0.18,
    desc: "กล่องตีบอส 400K+: Max MP +85 • ดาเมจ +22 • คริ +14% • ตีแรง +18% • เจาะเกราะ 100%",
  },
  neck_slayer_curse: {
    name: "📿 สร้อยผนึกโลหิตบอส [SSR]",
    type: "necklace",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 75000,
    bonusMp: 100,
    mpRegen: 18,
    bonusDmg: 18,
    antiHeal: 0.9,
    dmgReduce: 0.08,
    desc: "กล่องตีบอส 400K+: Max MP +100 • ฟื้น +18 MP/ตา • ดาเมจ +18 • ตัดฮีลบอส -90% • ลดดาเมจ -8%",
  },
  brace_slayer_fury: {
    name: "🪬 กำไลคลั่งสังหารบอส [SSR]",
    type: "bracelet",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 80000,
    bonusMp: 90,
    bonusHp: 80,
    bonusDmg: 24,
    bonusCrit: 0.12,
    dmgMult: 0.48,
    lifesteal: 0.12,
    desc: "กล่องตีบอส 400K+: Max MP +90 • HP +80 • ดาเมจ +24 • คริ +12% • ตีแรง +48% • ดูดเลือด 12%",
  },
  boss_slayer_elixir: {
    name: "🔥 น้ำยาคลั่งสังหารบอส (+75% DMG) [SSR]",
    type: "active",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 45000,
    desc: "กดใช้บัฟตีบอส: ลงดันเจี้ยนรอบหน้า Max HP +200 • ตีแรง +75% • คริ +20% • เจาะเกราะ 100%!",
  },
  boss_god_blessing: {
    name: "🌌 ตราเทพพิชิตอเวจี (+110% DMG • กันจิต) [SSR]",
    type: "active",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "ssr",
    price: 75000,
    desc: "กดใช้บัฟเทพตีบอส: ลงดันเจี้ยนรอบหน้า Max HP +350 • ตีแรง +110% • คริ +25% • เจาะเกราะ • ตัดฮีล -90% • กันครอบงำ 100%!",
  },

  // --- 👑 MYTHIC Overlord Boss-Slayer Set (400K / 700K) ---
  wand_overlord_abyss: {
    name: "🔥 ไม้ราชันย์เพลิงอเวจี [Mythic]",
    type: "wand",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 160000,
    bonusDmg: 65,
    bonusCrit: 0.32,
    bonusStamina: 35,
    dmgMult: 0.55,
    armorPierce: true,
    lifesteal: 0.2,
    antiHeal: 0.85,
    desc: "กล่องตีบอส 400K–700K: ดาเมจ +65 • คริ +32% • ตีแรง +55% • เจาะเกราะ • ดูดเลือด 20% • ตัดฮีล -85%",
  },
  armor_overlord_dragon: {
    name: "🐉 เกราะราชันย์มังกรอเวจี [Mythic]",
    type: "armor",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 150000,
    bonusHp: 170,
    bonusMp: 110,
    dmgReduce: 0.28,
    dmgMult: 0.25,
    mpRegen: 18,
    bonusCrit: 0.1,
    desc: "กล่องตีบอส 400K–700K: HP +170 • MP +110 • ลดดาเมจ -28% • ตีแรง +25% • คริ +10% • ฟื้น +18 MP/ตา",
  },
  ring_overlord_ruin: {
    name: "💍 แหวนราชันย์ทำลายล้าง [Mythic]",
    type: "ring",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 145000,
    bonusMp: 130,
    bonusHp: 60,
    bonusDmg: 30,
    bonusCrit: 0.18,
    armorPierce: true,
    dmgMult: 0.28,
    desc: "กล่องตีบอส 400K–700K: MP +130 • HP +60 • ดาเมจ +30 • คริ +18% • ตีแรง +28% • เจาะเกราะ 100%",
  },
  neck_overlord_soul: {
    name: "📿 สร้อยวิญญาณราชันย์ [Mythic]",
    type: "necklace",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 145000,
    bonusMp: 150,
    bonusHp: 70,
    mpRegen: 24,
    bonusDmg: 26,
    antiHeal: 0.9,
    dmgReduce: 0.1,
    desc: "กล่องตีบอส 400K–700K: MP +150 • HP +70 • ฟื้น +24 MP/ตา • ดาเมจ +26 • ตัดฮีล -90% • ลดดาเมจ -10%",
  },
  brace_overlord_titan: {
    name: "🪬 กำไลไททันทลายฟ้า [Mythic]",
    type: "bracelet",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 155000,
    bonusMp: 130,
    bonusHp: 110,
    bonusDmg: 32,
    bonusCrit: 0.15,
    dmgMult: 0.6,
    lifesteal: 0.16,
    desc: "กล่องตีบอส 400K–700K: MP +130 • HP +110 • ดาเมจ +32 • คริ +15% • ตีแรง +60% • ดูดเลือด 16%",
  },

  // --- 🌌 MYTHIC+ Emperor Apex Boss-Slayer Set (700K ลุ้น / 1,000,000 G เรต 85%!) ---
  wand_emperor_cosmos: {
    name: "🌌 ไม้จักรพรรดิทลายดารา [Mythic+]",
    type: "wand",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 300000,
    bonusDmg: 85,
    bonusCrit: 0.38,
    bonusStamina: 45,
    dmgMult: 0.75,
    armorPierce: true,
    lifesteal: 0.25,
    antiHeal: 0.9,
    desc: "สุดยอดไม้ตีบอส (กล่อง 1M): ดาเมจ +85 • คริ +38% • ตีแรง +75% • เจาะเกราะ • ดูดเลือด 25% • ตัดฮีล -90%",
  },
  armor_emperor_eclipse: {
    name: "👑 ผ้าคลุมจักรพรรดิสุริยคราส [Mythic+]",
    type: "armor",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 280000,
    bonusHp: 240,
    bonusMp: 160,
    dmgReduce: 0.34,
    dmgMult: 0.35,
    mpRegen: 26,
    bonusCrit: 0.15,
    desc: "สุดยอดเกราะตีบอส (กล่อง 1M): HP +240 • MP +160 • ลดดาเมจ -34% • ตีแรง +35% • คริ +15% • ฟื้น +26 MP/ตา",
  },
  ring_emperor_infinity: {
    name: "💍 แหวนจักรพรรดิอนันต์ [Mythic+]",
    type: "ring",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 260000,
    bonusMp: 200,
    bonusHp: 100,
    bonusDmg: 42,
    bonusCrit: 0.22,
    armorPierce: true,
    dmgMult: 0.4,
    lifesteal: 0.15,
    desc: "สุดยอดแหวนตีบอส (กล่อง 1M): MP +200 • HP +100 • ดาเมจ +42 • คริ +22% • ตีแรง +40% • เจาะเกราะ • ดูดเลือด 15%",
  },
  neck_emperor_god: {
    name: "📿 สร้อยเทวะพิชิตอเวจี [Mythic+]",
    type: "necklace",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 260000,
    bonusMp: 220,
    bonusHp: 110,
    mpRegen: 35,
    bonusDmg: 38,
    antiHeal: 0.9,
    dmgReduce: 0.14,
    dmgMult: 0.25,
    desc: "สุดยอดสร้อยตีบอส (กล่อง 1M): MP +220 • HP +110 • ฟื้น +35 MP/ตา • ดาเมจ +38 • ตีแรง +25% • ตัดฮีล -90% • ลดดาเมจ -14%",
  },
  brace_emperor_apocalypse: {
    name: "🪬 กำไลจักรพรรดิพิพากษา [Mythic+]",
    type: "bracelet",
    shopHidden: true,
    bossBoxOnly: true,
    rarity: "mythic",
    price: 280000,
    bonusMp: 180,
    bonusHp: 160,
    bonusDmg: 45,
    bonusCrit: 0.2,
    dmgMult: 0.8,
    lifesteal: 0.22,
    desc: "สุดยอดกำไลตีบอส (กล่อง 1M): MP +180 • HP +160 • ดาเมจ +45 • คริ +20% • ตีแรง +80% • ดูดเลือด 22%",
  },

  // ===== 🎁 กล่องสุ่มเวทมนตร์แบบซื้อเก็บเข้าคลัง (ส่งให้เพื่อน / ใส่อั่งเปา / เปิดภายหลังได้ • ขายคืนร้านไม่ได้) =====
  box_student: {
    name: "📦 กล่องนักเรียนฮอกวอตส์ (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "student_box",
    shopHidden: true,
    noSell: true,
    price: 4000,
    desc: "เปิดลุ้นของได้จากคลังหรือหน้ากล่องสุ่ม! (ส่งให้เพื่อน / ใส่อั่งเปาได้ • ขายคืนร้านไม่ได้)",
  },
  box_wizard: {
    name: "🔮 กล่องพ่อมดชั้นสูง (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "wizard_box",
    shopHidden: true,
    noSell: true,
    price: 10000,
    desc: "เปิดลุ้นของได้จากคลังหรือหน้ากล่องสุ่ม! (ส่งให้เพื่อน / ใส่อั่งเปาได้ • ขายคืนร้านไม่ได้)",
  },
  box_ssr: {
    name: "👑 หีบต้องห้าม SSR (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "ssr_box",
    shopHidden: true,
    noSell: true,
    price: 100000,
    desc: "การันตี Epic+ • เปิดลุ้นของได้จากคลังหรือหน้ากล่องสุ่ม! (ส่งให้เพื่อน / ใส่อั่งเปาได้ • ขายคืนร้านไม่ได้)",
  },
  box_boss_slayer: {
    name: "⚔️ หีบนักล่าบอส [400K] (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "boss_slayer_box",
    shopHidden: true,
    noSell: true,
    price: 400000,
    desc: "กล่องตีบอส! การันตี 🌟 SSR 70% / 👑 MYTHIC 30% (ชุดเกียร์ & บัฟสังหารบอส • ขายคืนร้านไม่ได้)",
  },
  box_boss_overlord: {
    name: "🔥 หีบราชันย์สังหารบอส [700K] (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "boss_overlord_box",
    shopHidden: true,
    noSell: true,
    price: 700000,
    desc: "กล่องตีบอสขั้นสูง! การันตี 🌟 SSR 45% / 👑 MYTHIC 55% (ลุ้นเซตราชันย์ & จักรพรรดิ • ขายคืนร้านไม่ได้)",
  },
  box_boss_emperor: {
    name: "🌌 หีบจักรพรรดิพิชิตอเวจี [1M] (กล่องเก็บ)",
    type: "gacha_box",
    boxKey: "boss_emperor_box",
    shopHidden: true,
    noSell: true,
    price: 1000000,
    desc: "สุดยอดกล่องตีบอส! การันตี 👑 MYTHIC+ 85% / 🌟 SSR 15% (เซตจักรพรรดิแรงสุดในเกม • ขายคืนร้านไม่ได้)",
  },
  box_hallows: {
    name: "⚯ หีบเครื่องรางยมทูต [SSR]",
    type: "gacha_box",
    boxKey: "hallows_box",
    shopHidden: true,
    noSell: true,
    dropOnly: true,
    price: 250000,
    desc: "ซื้อไม่ได้! ดรอปเฉพาะบอสดันเจี้ยนเครื่องรางยมทูต • การันตี 🌟 SSR 82% / 👑 MYTHIC 18% (ลุ้น 3 เครื่องรางยมทูตแท้!)",
  },

  // ===== 🍖 อาหารสัตว์เลี้ยง 3 เกรด (ซื้อได้ที่เมนูสัตว์ใน #ตรอกไดแอกอน เท่านั้น!) =====
  food_basic: {
    name: "🌾 ขนมสัตว์วิเศษ",
    type: "pet_food",
    shopHidden: true,
    price: 30,
    hungerRestore: 35,
    xpGain: 15,
    harvestReduceMin: 0,
    desc: "อาหารสัตว์: เพิ่มอิ่ม +35% • +15 EXP สัตว์",
  },
  food_premium: {
    name: "🥩 เนื้อเวทมนตร์พรีเมียม",
    type: "pet_food",
    shopHidden: true,
    price: 90,
    hungerRestore: 70,
    xpGain: 40,
    harvestReduceMin: 0,
    desc: "อาหารสัตว์เกรดดี: เพิ่มอิ่ม +70% • +40 EXP สัตว์",
  },
  food_nectar: {
    name: "✨ น้ำหวานฟีนิกซ์",
    type: "pet_food",
    shopHidden: true,
    price: 200,
    hungerRestore: 100,
    xpGain: 80,
    harvestReduceMin: 30,
    desc: "อาหารสัตว์สุดหรู: อิ่ม 100% • +80 EXP • เร่งเวลาผลผลิต -30 นาที!",
  },
};

const EQUIP_SLOT_CONFIG = {
  armor: {
    arrayField: "equippedArmors",
    legacyField: "equippedArmor",
    max: 1,
    label: "🛡️ เกราะ/เสื้อคลุม",
  },
  ring: {
    arrayField: "equippedRings",
    legacyField: "equippedRing",
    max: 1,
    label: "💍 แหวน",
  },
  necklace: {
    arrayField: "equippedNecklaces",
    legacyField: "equippedNecklace",
    max: 1,
    label: "📿 สร้อย",
  },
  bracelet: {
    arrayField: "equippedBracelets",
    legacyField: "equippedBracelet",
    max: 1,
    label: "🪬 กำไล",
  },
};

function getEquippedSlotKeys(economyUser, slotType) {
  const cfg = EQUIP_SLOT_CONFIG[slotType];
  if (!cfg || !economyUser) return [];
  const rawList = Array.isArray(economyUser[cfg.arrayField])
    ? economyUser[cfg.arrayField]
    : economyUser[cfg.legacyField]
      ? [economyUser[cfg.legacyField]]
      : [];
  const seen = new Set();
  const valid = [];
  for (const k of rawList) {
    if (!k || seen.has(k)) continue;
    if (!(economyUser.inventory?.[k] > 0)) continue;
    const item = SHOP_ITEMS[k];
    if (!item || item.type !== slotType) continue;
    seen.add(k);
    valid.push(k);
    if (valid.length >= cfg.max) break;
  }
  return valid;
}

function syncEquippedSlot(economyUser, slotType, keys) {
  const cfg = EQUIP_SLOT_CONFIG[slotType];
  if (!cfg || !economyUser) return [];
  const seen = new Set();
  const clean = [];
  for (const k of keys || []) {
    if (!k || seen.has(k)) continue;
    if (!(economyUser.inventory?.[k] > 0)) continue;
    const item = SHOP_ITEMS[k];
    if (!item || item.type !== slotType) continue;
    seen.add(k);
    clean.push(k);
    if (clean.length >= cfg.max) break;
  }
  economyUser[cfg.arrayField] = clean;
  economyUser[cfg.legacyField] = clean[0] || null;
  return clean;
}

function unequipItemIfDepleted(economyUser, itemKey) {
  if (!economyUser || !itemKey) return;
  if ((economyUser.inventory?.[itemKey] || 0) > 0) return;
  if (economyUser.equippedWand === itemKey) {
    economyUser.equippedWand = null;
  }
  for (const slotType of Object.keys(EQUIP_SLOT_CONFIG)) {
    const cfg = EQUIP_SLOT_CONFIG[slotType];
    const current = getEquippedSlotKeys(economyUser, slotType).filter(
      (k) => k !== itemKey
    );
    economyUser[cfg.arrayField] = current;
    economyUser[cfg.legacyField] = current[0] || null;
  }
}

function getArmorEffectiveInfo(economyUser) {
  const keys = getEquippedSlotKeys(economyUser, "armor");
  if (keys.length === 0) {
    return { key: null, keys: [], name: "ไม่มีเกราะ (ชุดธรรมดา)", bonusHp: 0, bonusMp: 0, dmgReduce: 0 };
  }
  const items = keys.map((k) => ({ key: k, ...SHOP_ITEMS[k] }));
  return {
    key: keys[0],
    keys,
    name: items.map((it) => it.name).join(" + "),
    bonusHp: items.reduce((s, it) => s + (it.bonusHp || 0), 0),
    bonusMp: items.reduce((s, it) => s + (it.bonusMp || 0), 0),
    dmgReduce: Math.min(0.55, items.reduce((s, it) => s + (it.dmgReduce || 0), 0)),
  };
}

function getSlotItem(economyUser, fieldName, expectedType) {
  const key = economyUser?.[fieldName] || null;
  if (!key || !(economyUser?.inventory?.[key] > 0)) return null;
  const item = SHOP_ITEMS[key];
  if (!item || item.type !== expectedType) return null;
  return { key, ...item };
}

function getSlotItems(economyUser, slotType) {
  return getEquippedSlotKeys(economyUser, slotType).map((key) => ({
    key,
    ...SHOP_ITEMS[key],
  }));
}

// รวมโบนัสจากทุกช่องสวมใส่ถาวร (ไม้พาสซีฟ + เกราะ×2 + แหวน×2 + สร้อย×2 + กำไล×2!)
function getEquipmentBonusSummary(economyUser) {
  const wand = getSlotItem(economyUser, "equippedWand", "wand");
  const armors = getSlotItems(economyUser, "armor");
  const rings = getSlotItems(economyUser, "ring");
  const necklaces = getSlotItems(economyUser, "necklace");
  const bracelets = getSlotItems(economyUser, "bracelet");

  const gearList = [...armors, ...rings, ...necklaces, ...bracelets];
  let bonusHp = 0;
  let bonusMp = 0;
  let mpRegen = wand?.mpRegen || 0;
  let dmgReduce = 0;
  let accBonusDmg = 0;
  let accBonusCrit = 0;
  let dmgMult = wand?.dmgMult || 0;
  let armorPierce = Boolean(wand?.armorPierce);
  let antiHeal = wand?.antiHeal || 0;
  let lifesteal = wand?.lifesteal || 0;

  for (const g of gearList) {
    bonusHp += g.bonusHp || 0;
    bonusMp += g.bonusMp || 0;
    mpRegen += g.mpRegen || 0;
    dmgReduce += g.dmgReduce || 0;
    accBonusDmg += g.bonusDmg || 0;
    accBonusCrit += g.bonusCrit || 0;
    dmgMult += g.dmgMult || 0;
    if (g.armorPierce) armorPierce = true;
    if ((g.antiHeal || 0) > antiHeal) antiHeal = g.antiHeal;
    lifesteal += g.lifesteal || 0;
  }

  return {
    armor: armors[0] || null,
    ring: rings[0] || null,
    necklace: necklaces[0] || null,
    bracelet: bracelets[0] || null,
    armors,
    rings,
    necklaces,
    bracelets,
    bonusHp,
    bonusMp,
    mpRegen,
    dmgReduce: Math.min(0.55, dmgReduce),
    accBonusDmg,
    accBonusCrit,
    dmgMult,
    armorPierce,
    antiHeal: Math.min(0.9, antiHeal),
    lifesteal: Math.min(0.4, lifesteal),
  };
}

function isShopCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return SHOP_COMMANDS.has(cmd);
}

// ===== เมนูปุ่มกดประจำห้องร้านค้า (ถ้ายังไม่ได้แยกห้องธนาคาร จะมีปุ่มธนาคารติดไว้ด้วยครบ) =====
function buildShopPanelPayload({ includeBankButtons = true } = {}) {
  const embed = new EmbedBuilder()
    .setTitle(
      includeBankButtons
        ? "🦉 ตรอกไดแอกอน & ธนาคารกริงกอตส์"
        : "🦉 ร้านค้าตรอกไดแอกอน & ตรอกน็อกเทิร์น"
    )
    .setDescription(
      "กดปุ่มด้านล่างได้เลย ไม่ต้องจำคำสั่ง!\n" +
        `• ทุกคนเริ่มต้นมีเงิน **${START_GALLEONS} G** และกดรับเงินรายวันได้ **+${DAILY_REWARD} G** ทุก 24 ชม.\n` +
        "• ซื้อไม้กายสิทธิ์ (ใส่ถาวร), น้ำยา, และ **ม้วนคาถาใช้ครั้งเดียว** *(ขายเฉพาะ 📙 ระดับกลาง & 📕 ระดับสูง)*\n" +
        "• 🎁 **กล่องสุ่มเวทมนตร์:** เปิดลุ้น **🛡️ ชุดเกราะเวทมนตร์ • 🪄 ไม้ลิมิเต็ด • ⚔️ เซตตีบอส 400K–1M • 🥚 ไข่สัตว์หายาก/ตำนาน!**\n" +
        "• 🎒 **เปิดกล่องในคลัง:** กล่องที่ซื้อเก็บไว้ หรือดรอปจากบอสดันเจี้ยน จะเก็บใน **📦 คลังเก็บของ** — กดปุ่ม **🎒 เปิดกล่องในคลัง** ด้านล่างนี้ หรือในคลังเพื่อเปิดได้เลย!\n" +
        "• 🦉 **ร้านสัตว์วิเศษ:** ซื้อสัตว์ธรรมดา 4 ชนิด, อาหารสัตว์ 3 เกรด และขยายคอก *(ซื้อได้ที่นี่เท่านั้น!)*\n" +
        "• ⚠️ **คำเตือนม้วนคาถา:** ซื้อม้วนใช้ได้ครั้งเดียวและ **มีโอกาสร่ายพลาดสูง 22%** *(ลดลงตามเลเวลนักผจญภัย เหลือต่ำสุด 10% • อยากใช้ถาวร + แม่นกว่า หรืออยากได้คาถา 👑 ระดับต้องห้าม ให้ไปเข้าเรียนสอบที่ `#ศูนย์เรียนคาถา`!)*\n" +
        (includeBankButtons
          ? `• ร้อนเงินกู้กริงกอตส์ได้สูงสุด **${MAX_LOAN} G** *(ยิ่งกู้เยอะ แรงเริ่มประลองยิ่งลด เต็ม 1,000 G เหลือ 50%)*\n\n`
          : "\n") +
        "*(ถ้าเมนูเลื่อนขึ้นไปไกล พิมพ์ `!menu` เพื่อเรียกเมนูใหม่ด้านล่างได้)*"
    )
    .setColor(0xf1c40f);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("shop:menu:buy")
      .setLabel("ซื้อของ")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("gacha:menu")
      .setLabel("ซื้อ/เปิดกล่องสุ่ม")
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("gacha:stash_open_menu")
      .setLabel("เปิดกล่องในคลัง")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("pets:shop")
      .setLabel("สัตว์ & อาหาร")
      .setEmoji("🦉")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("vault:menu:open")
      .setLabel("คลังเก็บของ")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );

  if (!includeBankButtons) {
    return { embeds: [embed], components: [row1] };
  }

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bank:menu:daily")
      .setLabel(`รับเงินรายวัน (+${DAILY_REWARD} G)`)
      .setEmoji("🎁")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("bank:menu:bal")
      .setLabel("เช็กเงิน & หนี้")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bank:menu:loan_panel")
      .setLabel("ธนาคารกู้ / คืนหนี้")
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("bank:menu:pay")
      .setLabel("โอนเงินให้เพื่อน")
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

// ===== มุมมองร้านค้าส่วนตัว (Ephemeral) =====
function buildPersonalShopView(userId, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const maxSt = getMaxStamina(user.debt);
  const advLevel = getRpgUser(loadRpgStats(), userId).level;
  const scrollMissText = formatMiscastPct(getScrollMiscastChance(advLevel));
  const buyableEntries = Object.entries(SHOP_ITEMS).filter(
    ([, i]) => !i.shopHidden
  );
  const wands = buyableEntries.filter(([, i]) => i.type === "wand");
  const potions = buyableEntries.filter(([, i]) => i.type === "consumable");
  const scrolls = buyableEntries.filter(([, i]) => i.type === "scroll");

  const formatGroup = (entries) =>
    entries
      .map(([key, i]) => {
        const owned = user.inventory[key] || 0;
        const ownedTag =
          i.type === "wand"
            ? owned > 0
              ? " *(มีแล้ว)*"
              : ""
            : owned > 0
              ? ` *(มี ×${owned})*`
              : "";
        return `• **${i.name}** — \`${i.price} G\`${ownedTag}\n  ↳ ${i.desc}`;
      })
      .join("\n");

  const menu = new StringSelectMenuBuilder()
    .setCustomId("shop:panel_buy")
    .setPlaceholder("เลือกสินค้าที่ต้องการซื้อ...")
    .addOptions(
      buyableEntries.map(([key, item]) => ({
        label: `${item.name} (${item.price} G)`.slice(0, 100),
        description: item.desc.slice(0, 100),
        value: key,
      }))
    );

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle("🛒 ร้านค้าตรอกไดแอกอน & ตรอกน็อกเทิร์น")
    .setDescription(
      `${header}💰 เงินของคุณ: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 แรงเริ่มประลอง **${maxSt}/100**)\n` +
        `⚠️ *ม้วนคาถาขายเฉพาะ **📙 ระดับกลาง & 📕 ระดับสูง** ใช้ได้ครั้งเดียว มีโอกาสร่ายพลาด **${scrollMissText}** (ที่ Lv.${advLevel} • ยิ่งเวลนักผจญภัยเยอะยิ่งพลาดน้อย ต่ำสุด 10%)*`
    )
    .addFields(
      { name: "🪄 ไม้กายสิทธิ์ (สวมใส่ถาวร)", value: formatGroup(wands) },
      { name: "🧪 น้ำยา (กดใช้ไม่เสียเทิร์น)", value: formatGroup(potions) },
      {
        name: "📜 ม้วนคาถาใช้ครั้งเดียว (📙กลาง & 📕สูง • ⚠️ พลาด 22%!)",
        value: formatGroup(scrolls),
      }
    )
    .setColor(0xf1c40f);

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

// ===== มุมมองกระเป๋า + สลับไม้ + ขายของแบบกดเลือก (Ephemeral) =====
function buildBagView(userId, displayName, notice = "") {
  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  saveEconomy(data);

  const wandName = user.equippedWand
    ? SHOP_ITEMS[user.equippedWand]?.name
    : "ไม้กายสิทธิ์ฝึกหัด (พื้นฐาน)";
  const maxSt = getMaxStamina(user.debt);
  const entries = Object.entries(user.inventory).filter(([, qty]) => qty > 0);
  const listText = entries.length
    ? entries
        .map(([key, qty]) => {
          const item = SHOP_ITEMS[key];
          const tag = item?.type === "wand" ? " *(ถาวร)*" : ` ×${qty}`;
          return `• **${item?.name || key}**${tag}`;
        })
        .join("\n")
    : "ยังไม่มีของในกระเป๋าเลยเพื่อน ลองไปกด **🛒 ซื้อของ** ดูสิ";

  const header = notice ? `${notice}\n\n` : "";
  const embed = new EmbedBuilder()
    .setTitle(`🎒 กระเป๋าของ ${displayName}`)
    .setDescription(
      `${header}💰 เงิน: **${user.galleons} G** | 🏦 หนี้: **${user.debt}/${MAX_LOAN} G** (💧 แรงเริ่มต้น **${maxSt}/100**)\n` +
        `🪄 ไม้ที่ถืออยู่: **${wandName}**\n\n` +
        `**รายการของในกระเป๋า:**\n${listText}`
    )
    .setColor(0x3498db);

  const components = [];

  // เมนูเลือกสวมใส่ / ถอดไม้กายสิทธิ์
  const ownedWands = entries.filter(([key]) => SHOP_ITEMS[key]?.type === "wand");
  if (ownedWands.length > 0) {
    const equipOptions = ownedWands.map(([key]) => {
      const item = SHOP_ITEMS[key];
      const equippedTag = user.equippedWand === key ? " [กำลังถือ]" : "";
      return {
        label: `${item.name}${equippedTag}`.slice(0, 100),
        description: item.desc.slice(0, 100),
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
          .setCustomId("shop:panel_equip")
          .setPlaceholder("🪄 เลือกไม้กายสิทธิ์ที่จะสวมใส่...")
          .addOptions(equipOptions)
      )
    );
  }

  // เมนูเลือกขายไอเทมคืนร้าน 50% (ทีละ 1 ชิ้น • ไม่รวมไอเทมที่ห้ามขายคืน)
  const sellableEntries = entries.filter(([k]) => !SHOP_ITEMS[k]?.noSell);
  if (sellableEntries.length > 0) {
    const sellOptions = sellableEntries.slice(0, 25).map(([key, qty]) => {
      const item = SHOP_ITEMS[key];
      const refund = item ? Math.floor(item.price * 0.5) : 0;
      return {
        label: `ขาย ${item?.name || key} (+${refund} G) [มี ${qty}]`.slice(0, 100),
        description: "ขายคืนร้าน 1 ชิ้น รับเงินคืน 50%",
        value: key,
      };
    });

    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("shop:panel_sell")
          .setPlaceholder("💸 เลือกไอเทมที่จะขายคืนร้าน (ได้คืน 50%)...")
          .addOptions(sellOptions)
      )
    );
  }

  return { embeds: [embed], components };
}

function buildQuantityPickerView(userId, itemKey) {
  const item = SHOP_ITEMS[itemKey];
  if (!item || item.shopHidden) {
    return buildPersonalShopView(
      userId,
      "❌ คาถาระดับนี้ไม่มีขายในร้าน ต้องไปเข้าเรียนสอบที่ `#ศูนย์เรียนคาถา` เท่านั้น!"
    );
  }

  const data = loadEconomy();
  const user = getEconomyUser(data, userId);
  const owned = user.inventory[itemKey] || 0;
  const maxAfford = Math.min(99, Math.floor(user.galleons / item.price));
  const fmt = (n) => Math.floor(Number(n) || 0).toLocaleString();

  let warningLine = "";
  if (item.type === "scroll") {
    const advLevel = getRpgUser(loadRpgStats(), userId).level;
    const scrollMissText = formatMiscastPct(getScrollMiscastChance(advLevel));
    warningLine = `\n⚠️ *ม้วนคาถาใช้ได้ครั้งเดียว และมีโอกาสร่ายพลาด **${scrollMissText}** (ที่ Lv.${advLevel})*`;
  }

  const embed = new EmbedBuilder()
    .setTitle(`🛒 เลือกจำนวนที่จะซื้อ — ${item.name}`)
    .setDescription(
      `📝 ${item.desc}${warningLine}\n\n` +
        `🏷️ **ราคาต่อชิ้น:** \`${fmt(item.price)} G\`\n` +
        `🎒 **มีในกระเป๋าตอนนี้:** **×${fmt(owned)}**\n` +
        `💰 **เงินของคุณ:** **${fmt(user.galleons)} G** *(ซื้อได้สูงสุด **${maxAfford} ชิ้น**)*\n\n` +
        `เลือกจำนวนที่ต้องการซื้อจากปุ่มด้านล่าง หรือกด **⌨️ ระบุจำนวนเอง** ได้เลย!`
    )
    .setColor(0xf1c40f);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`shop:buyqty:${itemKey}:1`)
      .setLabel(`×1 (${fmt(item.price)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < item.price),
    new ButtonBuilder()
      .setCustomId(`shop:buyqty:${itemKey}:5`)
      .setLabel(`×5 (${fmt(item.price * 5)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < item.price * 5),
    new ButtonBuilder()
      .setCustomId(`shop:buyqty:${itemKey}:10`)
      .setLabel(`×10 (${fmt(item.price * 10)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < item.price * 10),
    new ButtonBuilder()
      .setCustomId(`shop:buyqty:${itemKey}:20`)
      .setLabel(`×20 (${fmt(item.price * 20)} G)`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(user.galleons < item.price * 20),
    new ButtonBuilder()
      .setCustomId(`shop:buyqty_custom:${itemKey}`)
      .setLabel("ระบุจำนวนเอง")
      .setEmoji("⌨️")
      .setStyle(ButtonStyle.Success)
      .setDisabled(maxAfford <= 0)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`shop:buyqty_max:${itemKey}:${Math.max(1, maxAfford)}`)
      .setLabel(
        maxAfford > 0
          ? `ซื้อสูงสุด ×${maxAfford} (${fmt(item.price * maxAfford)} G)`
          : "เงินไม่พอซื้อ"
      )
      .setEmoji("💰")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(maxAfford <= 0),
    new ButtonBuilder()
      .setCustomId("shop:qty_back")
      .setLabel("กลับหน้าร้านค้า")
      .setEmoji("⬅️")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

function processPurchase(userId, itemKey, rawQty = 1) {
  const item = SHOP_ITEMS[itemKey];
  if (!item || item.shopHidden) {
    return {
      ok: false,
      message: "❌ คาถาระดับนี้ไม่มีขายในร้าน ต้องไปเข้าเรียนสอบที่ `#ศูนย์เรียนคาถา` เท่านั้น!",
    };
  }

  const qty = item.type === "wand" ? 1 : Math.floor(Number(rawQty));
  if (!Number.isFinite(qty) || qty < 1 || qty > 99) {
    return {
      ok: false,
      message: "❌ กรุณาระบุจำนวนเป็นตัวเลขระหว่าง **1–99 ชิ้น** นะเพื่อน!",
    };
  }

  const data = loadEconomy();
  const user = getEconomyUser(data, userId);

  if (item.type === "wand" && (user.inventory[itemKey] || 0) > 0) {
    return {
      ok: false,
      message: `⚠️ มี **${item.name}** อยู่แล้วเพื่อน (ไปกดเลือกสวมใส่ในปุ่ม **📦 คลังเก็บของ** ได้เลย)`,
    };
  }

  const totalCost = item.price * qty;
  const fmt = (n) => Math.floor(Number(n) || 0).toLocaleString();
  if (user.galleons < totalCost) {
    return {
      ok: false,
      message: `❌ เงินไม่พอซื้อ **${item.name} ×${qty}** ต้องใช้ **${fmt(totalCost)} G** (ตอนนี้มี **${fmt(user.galleons)} G** — ร้อนเงินกดปุ่ม **🏦 ธนาคาร** กู้ได้นะ)`,
    };
  }

  user.galleons -= totalCost;
  user.inventory[itemKey] = (user.inventory[itemKey] || 0) + qty;

  let extraMsg = `ในกระเป๋า: **×${fmt(user.inventory[itemKey])}**`;
  if (item.type === "wand") {
    user.equippedWand = itemKey;
    extraMsg = "🪄 **สวมใส่ไม้กายสิทธิ์ให้อัตโนมัติแล้ว!**";
  } else if (item.type === "scroll") {
    const advLevel = getRpgUser(loadRpgStats(), userId).level;
    const scrollMissText = formatMiscastPct(getScrollMiscastChance(advLevel));
    extraMsg += ` • ⚠️ *ใช้ได้ครั้งเดียว & โอกาสร่ายพลาด ${scrollMissText} (ที่ Lv.${advLevel})*`;
  }

  saveEconomy(data);
  const qtyTag = item.type === "wand" ? "" : ` ×${qty}`;
  return {
    ok: true,
    message: `✅ ซื้อ **${item.name}${qtyTag}** สำเร็จ! *(จ่าย ${fmt(totalCost)} G • คงเหลือ **${fmt(user.galleons)} G** | ${extraMsg})*`,
  };
}

// ===== คำสั่งพิมพ์ของร้านค้า (!shop / !bag / !equip / !sell) =====
async function handleShopCommand(message) {
  const content = message.content.trim();
  const args = content.split(/\s+/);
  const cmd = args[0]?.toLowerCase();

  if (cmd === "!bag") {
    const displayName =
      message.member?.displayName ||
      message.author.displayName ||
      message.author.username;
    const view = buildBagView(message.author.id, displayName);
    return message.reply({ embeds: view.embeds });
  }

  if (cmd === "!equip") {
    const data = loadEconomy();
    const user = getEconomyUser(data, message.author.id);
    const wandKey = args[1]?.toLowerCase();
    if (wandKey === "none" || wandKey === "off") {
      user.equippedWand = null;
      saveEconomy(data);
      return message.reply("🪄 ถอดไม้กายสิทธิ์กลับไปใช้ไม้ฝึกหัดแล้วเพื่อน");
    }
    const item = SHOP_ITEMS[wandKey];
    if (!item || item.type !== "wand") {
      return message.reply(
        "❓ กดปุ่ม **🎒 กระเป๋า / ใส่ไม้ / ขาย** ด้านบนได้เลย หรือพิมพ์ `!equip <รหัสไม้>`"
      );
    }
    if (!user.inventory[wandKey] || user.inventory[wandKey] <= 0) {
      return message.reply(
        `❌ ยังไม่มี **${item.name}** ในกระเป๋าเลยเพื่อน กด **🛒 ซื้อของ** ก่อน`
      );
    }
    user.equippedWand = wandKey;
    saveEconomy(data);
    return message.reply(`🪄 สวมใส่ **${item.name}** เรียบร้อย! (${item.desc})`);
  }

  if (cmd === "!sell") {
    const data = loadEconomy();
    const user = getEconomyUser(data, message.author.id);
    const itemKey = args[1]?.toLowerCase();
    const qty = Math.max(1, parseInt(args[2], 10) || 1);
    const item = SHOP_ITEMS[itemKey];

    if (!item) {
      return message.reply(
        "❓ กดปุ่ม **🎒 กระเป๋า / ใส่ไม้ / ขาย** ด้านบนได้เลย หรือพิมพ์ `!sell <รหัสไอเทม> [จำนวน]`"
      );
    }
    if (item.noSell) {
      return message.reply(
        `❌ **${item.name}** ขายคืนร้านไม่ได้ครับ *(เปิดลุ้นรางวัล ส่งให้เพื่อน หรือใส่อั่งเปาได้เลย!)*`
      );
    }
    const owned = user.inventory[itemKey] || 0;
    if (owned < qty) {
      return message.reply(
        `❌ มึงมี **${item.name}** แค่ **${owned}** ชิ้นเอง จะขายเกินทำไม`
      );
    }

    const totalRefund = Math.floor(item.price * 0.5) * qty;
    user.inventory[itemKey] -= qty;
    if (user.inventory[itemKey] <= 0) delete user.inventory[itemKey];
    if (item.type === "wand" && user.equippedWand === itemKey) {
      user.equippedWand = null;
    }
    user.galleons += totalRefund;
    saveEconomy(data);

    return message.reply(
      `💸 ขาย **${item.name}** ×${qty} สำเร็จ! รับคืน **+${totalRefund} G** (ยอดรวม **${user.galleons} G**)`
    );
  }

  if (cmd === "!shop") {
    const hasDedicatedBank = Boolean(process.env.BANK_CHANNEL_ID?.trim());
    return message.reply(
      buildShopPanelPayload({ includeBankButtons: !hasDedicatedBank })
    );
  }
}

// ===== จัดการปุ่มกดและเมนูเลือกของร้านค้า & กระเป๋า =====
async function handleShopInteraction(interaction) {
  // ===== Modal Submit: ระบุจำนวนซื้อเอง (1-99 ชิ้น) =====
  if (
    interaction.isModalSubmit() &&
    interaction.customId.startsWith("shop:buyqty_modal:")
  ) {
    const itemKey = interaction.customId.split(":")[2];
    const rawQty = (interaction.fields.getTextInputValue("buy_qty") || "").trim();
    const res = processPurchase(interaction.user.id, itemKey, rawQty);
    const view = buildPersonalShopView(interaction.user.id, res.message);
    if (interaction.isFromMessage()) {
      await interaction.update(view);
    } else {
      await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (interaction.isButton()) {
    if (interaction.customId === "shop:menu:buy") {
      await interaction.reply({
        ...buildPersonalShopView(interaction.user.id),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (interaction.customId === "shop:qty_back") {
      await interaction.update(buildPersonalShopView(interaction.user.id));
      return true;
    }

    if (interaction.customId.startsWith("shop:buyqty_custom:")) {
      const itemKey = interaction.customId.split(":")[2];
      const item = SHOP_ITEMS[itemKey];
      if (!item || item.shopHidden || item.type === "wand") {
        await interaction.update(
          buildPersonalShopView(interaction.user.id, "❌ ไม่พบสินค้านี้ในร้าน")
        );
        return true;
      }
      const user = getEconomyUser(loadEconomy(), interaction.user.id);
      const maxAfford = Math.min(99, Math.floor(user.galleons / item.price));
      const modal = new ModalBuilder()
        .setCustomId(`shop:buyqty_modal:${itemKey}`)
        .setTitle(`ซื้อ ${item.name}`.slice(0, 45));
      const qtyInput = new TextInputBuilder()
        .setCustomId("buy_qty")
        .setLabel(
          `ระบุจำนวน (1–${Math.max(1, maxAfford)} ชิ้น • ${item.price} G/ชิ้น)`.slice(0, 45)
        )
        .setPlaceholder(`เช่น 3, 15, หรือ ${Math.max(1, maxAfford)}`)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(2);
      modal.addComponents(new ActionRowBuilder().addComponents(qtyInput));
      await interaction.showModal(modal);
      return true;
    }

    if (
      interaction.customId.startsWith("shop:buyqty:") ||
      interaction.customId.startsWith("shop:buyqty_max:")
    ) {
      const parts = interaction.customId.split(":");
      const itemKey = parts[2];
      const qty = parseInt(parts[3], 10) || 1;
      const res = processPurchase(interaction.user.id, itemKey, qty);
      await interaction.update(
        buildPersonalShopView(interaction.user.id, res.message)
      );
      return true;
    }

    if (interaction.customId === "shop:menu:bag") {
      const displayName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      await interaction.reply({
        ...buildBagView(interaction.user.id, displayName),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
  }

  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("shop:")
  ) {
    if (interaction.customId === "shop:panel_buy") {
      const itemKey = interaction.values[0];
      const item = SHOP_ITEMS[itemKey];
      // ไม้กายสิทธิ์ซื้อครั้งเดียวถาวร -> ซื้อเลย; น้ำยา & ม้วนคาถา -> เด้งหน้าเลือกจำนวนชิ้น!
      if (item && !item.shopHidden && item.type !== "wand") {
        await interaction.update(
          buildQuantityPickerView(interaction.user.id, itemKey)
        );
        return true;
      }
      const res = processPurchase(interaction.user.id, itemKey, 1);
      await interaction.update(
        buildPersonalShopView(interaction.user.id, res.message)
      );
      return true;
    }

    if (interaction.customId.startsWith("shop:buy:")) {
      const ownerId = interaction.customId.split(":")[2];
      if (interaction.user.id !== ownerId) {
        return interaction.reply({
          content: "กดปุ่ม **🛒 ซื้อของ** เพื่อเปิดหน้าร้านของตัวเองดิ๊เพื่อน",
          flags: MessageFlags.Ephemeral,
        });
      }
      const res = processPurchase(interaction.user.id, interaction.values[0]);
      await interaction.reply({
        content: res.message,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (interaction.customId === "shop:panel_equip") {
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
          notice = "❌ ไม่พบไม้กายสิทธิ์นี้ในกระเป๋า";
        } else {
          user.equippedWand = wandKey;
          notice = `🪄 สวมใส่ **${item.name}** เรียบร้อย!`;
        }
      }
      saveEconomy(data);

      const displayName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      await interaction.update(
        buildBagView(interaction.user.id, displayName, notice)
      );
      return true;
    }

    if (interaction.customId === "shop:panel_sell") {
      const itemKey = interaction.values[0];
      const item = SHOP_ITEMS[itemKey];
      const data = loadEconomy();
      const user = getEconomyUser(data, interaction.user.id);
      let notice = "";

      if (!item || !(user.inventory[itemKey] > 0)) {
        notice = "❌ ไม่มีไอเทมนี้ในกระเป๋าแล้วเพื่อน";
      } else if (item.noSell) {
        notice = `❌ **${item.name}** ขายคืนร้านไม่ได้ครับ *(เปิดลุ้นรางวัล ส่งให้เพื่อน หรือใส่อั่งเปาได้เลย!)*`;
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

      const displayName =
        interaction.member?.displayName ||
        interaction.user.displayName ||
        interaction.user.username;
      await interaction.update(
        buildBagView(interaction.user.id, displayName, notice)
      );
      return true;
    }
  }

  return false;
}

module.exports = {
  SHOP_ITEMS,
  EQUIP_SLOT_CONFIG,
  getEquippedSlotKeys,
  syncEquippedSlot,
  unequipItemIfDepleted,
  getArmorEffectiveInfo,
  getEquipmentBonusSummary,
  isShopCommand,
  buildShopPanelPayload,
  handleShopCommand,
  handleShopInteraction,
};
