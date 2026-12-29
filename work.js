const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} = require("discord.js");
const {
  loadWorkStats,
  saveWorkStats,
  getWorkUser,
  loadEconomy,
  saveEconomy,
  getEconomyUser,
} = require("./storage");
const { addMoney, removeMoney } = require("./bank");
const { SHOP_ITEMS } = require("./shop");
const {
  REGEN_AMOUNT,
  PEPPERUP_RESTORE,
  formatWait,
  getEnergyState,
  checkEnergyEnough,
  consumeEnergy,
  buildLowEnergyReply,
} = require("./stamina");

const WORK_COOLDOWN_MS = 10 * 60 * 1000; // คูลดาวน์งานทั่วไป 10 นาที (แยกแต่ละงาน)
const FOREST_COOLDOWN_MS = 60 * 60 * 1000; // คูลดาวน์ล่าสมบัติป่าต้องห้าม 1 ชั่วโมง
const SESSION_TTL_MS = 2 * 60 * 1000; // มินิเกมหมดอายุใน 2 นาทีถ้าไม่กด

const ASSETS_DIR = path.join(__dirname, "assets");
const BANNER_FILES = {
  board: {
    file: path.join(ASSETS_DIR, "work-banner.png"),
    name: "work-banner.png",
  },
  success: {
    file: path.join(ASSETS_DIR, "work-success.png"),
    name: "work-success.png",
  },
  fail: {
    file: path.join(ASSETS_DIR, "work-fail.png"),
    name: "work-fail.png",
  },
};

const activeWorkSessions = new Map(); // userId -> { jobKey, scenarioIndex, createdAt }
let onWorkPublicAnnouncement = null;

function setOnWorkPublicAnnouncement(cb) {
  onWorkPublicAnnouncement = typeof cb === "function" ? cb : null;
}

// ===== ระบบยศอาชีพ & โบนัสค่าแรงตามเลเวล =====
const WORK_RANKS = [
  { level: 1, minXp: 0, title: "ฝึกหัด", bonusPct: 0 },
  { level: 2, minXp: 100, title: "คล่องมือ", bonusPct: 10 },
  { level: 3, minXp: 260, title: "มืออาชีพ", bonusPct: 20 },
  { level: 4, minXp: 500, title: "ผู้เชี่ยวชาญ", bonusPct: 30 },
  { level: 5, minXp: 850, title: "ปรมาจารย์", bonusPct: 40 },
];

function getRankForXp(xp) {
  let current = WORK_RANKS[0];
  for (const r of WORK_RANKS) {
    if (xp >= r.minXp) current = r;
  }
  return current;
}

function getNextRank(level) {
  return WORK_RANKS.find((r) => r.level === level + 1) || null;
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildImageAttachment(kind) {
  const info = BANNER_FILES[kind];
  if (!info || !fs.existsSync(info.file)) return null;
  return {
    attachment: new AttachmentBuilder(info.file, { name: info.name }),
    url: `attachment://${info.name}`,
  };
}

// ===== ข้อมูล 4 สายงาน + คลังโจทย์มินิเกม 16 เหตุการณ์ =====
const JOBS = {
  greenhouse: {
    key: "greenhouse",
    label: "ถอนแมนเดรก (Greenhouse)",
    shortTitle: "🌿 ดูแลเรือนกระจก",
    emoji: "🌿",
    style: ButtonStyle.Success,
    cooldownMs: WORK_COOLDOWN_MS,
    cooldownLabel: "10 นาที",
    staminaCost: 10,
    minPay: 60,
    maxPay: 100,
    failMinPay: 55,
    failMaxPay: 70,
    failPenaltyMin: 0,
    failPenaltyMax: 0,
    guaranteed: true,
    xpSuccess: 30,
    xpFail: 20,
    dropChance: 0.15,
    dropPool: [
      { kind: "shop", key: "pepperup", weight: 50 },
      { kind: "shop", key: "episkey_kit", weight: 30 },
      { kind: "custom", name: "ใบแมนเดรกทองคำ", weight: 20, rare: true },
    ],
    scenarios: [
      {
        prompt:
          "ต้นแมนเดรกโตเต็มที่แล้ว! ศาสตราจารย์สเปราต์เตือนว่าเสียงร้องมันทำสลบได้ ก่อนถอนควรทำอะไรก่อน?",
        choices: [
          { label: "🎧 สวมที่ครอบหูก่อนถอน", correct: true },
          { label: "🗣️ ตะโกนแข่งกับมัน", correct: false },
          { label: "💧 เอาน้ำแข็งราดหัวมัน", correct: false },
        ],
        successText: "สวมที่ครอบหูแล้วถอนเปลี่ยนกระถางได้เนียนกริบ ศาสตราจารย์ชมไม่หยุด!",
        failText: "ลืมใส่ที่ครอบหูจนหูอื้อไปพักใหญ่ แต่ยังช่วยย้ายกระถางเสร็จได้ค่าแรงพื้นฐาน",
      },
      {
        prompt:
          "ต้นกับดักมาร (Devil's Snare) กำลังเลื้อยพันแขนเพื่อนร่วมงาน! ต้องแก้อย่างไรให้มันคลายตัว?",
        choices: [
          { label: "✨ เสกแสงสว่างไล่มัน", correct: true },
          { label: "💦 รดน้ำเพิ่มให้มันอิ่ม", correct: false },
          { label: "💪 ดึงสู้สุดแรงเกิด", correct: false },
        ],
        successText: "แสงสว่างทำกับดักมารหดตัวหนีทันที ช่วยงานเรือนกระจกไว้ได้หวุดหวิด!",
        failText: "ดิ้นสู้จนเหนื่อยฟรี กว่าอาจารย์จะมาช่วยได้เหงื่อท่วม แต่ก็ยังได้ค่าแรงปลอบใจ",
      },
      {
        prompt:
          "ฝักมีมบูลัส มีมเบิลโทเนียกำลังพองเหมือนจะพ่นยางเหม็น ต้องดูแลแบบไหน?",
        choices: [
          { label: "🧤 ใช้ถุงมือหนังมังกรค่อยๆ ลูบ", correct: true },
          { label: "📌 เอาเข็มจิ้มให้แฟบ", correct: false },
          { label: "🔥 ลนไฟให้แห้ง", correct: false },
        ],
        successText: "เก็บยางสะอาดเอี่ยมไม่เลอะสักหยด ฝีมือดูแลสมุนไพรระดับโปร!",
        failText: "โดนยางเหม็นพุ่งใส่เต็มหน้า! เหม็นทั้งวันแต่ก็ได้ค่าแรงพื้นฐานกลับบ้าน",
      },
      {
        prompt:
          "ดินปลูกสมุนไพรเรือนกระจกแห้งแตก ต้องเลือกปุ๋ยแบบไหนให้ต้นเวทโตไว?",
        choices: [
          { label: "🐉 ปุ๋ยมูลมังกร", correct: true },
          { label: "🧂 เกลือแกงจากห้องครัว", correct: false },
          { label: "🪨 กรวดแม่น้ำล้วนๆ", correct: false },
        ],
        successText: "ต้นไม้เวทมนตร์งอกงามทันตาเห็น รับค่าแรงเต็มกระเป๋า!",
        failText: "ใส่ผิดสูตรจนใบเหี่ยวไปสองต้น แต่ยังช่วยพรวนดินต่อจนได้ค่าแรงขั้นต่ำ",
      },
    ],
  },

  owlpost: {
    key: "owlpost",
    label: "ส่งนกฮูก (Owl Post)",
    shortTitle: "🦉 ส่งจดหมายนกฮูก",
    emoji: "🦉",
    style: ButtonStyle.Primary,
    cooldownMs: WORK_COOLDOWN_MS,
    cooldownLabel: "10 นาที",
    staminaCost: 10,
    minPay: 100,
    maxPay: 160,
    failMinPay: 45,
    failMaxPay: 70,
    failPenaltyMin: 0,
    failPenaltyMax: 0,
    tipChance: 0.35,
    tipMin: 30,
    tipMax: 60,
    xpSuccess: 38,
    xpFail: 18,
    dropChance: 0.22,
    dropPool: [
      { kind: "shop", key: "pepperup", weight: 45 },
      { kind: "shop", key: "episkey_kit", weight: 35 },
      { kind: "custom", name: "ตราประทับนกฮูกทอง", weight: 20, rare: true },
    ],
    scenarios: [
      {
        prompt:
          "มีจดหมายด่วนต้องส่งข้ามภูเขาตอนพายุฝนฟ้าคะนอง คุณจะเลือกส่งแบบไหนให้ถึงไวและไม่เปียก?",
        choices: [
          { label: "📜 ร่ายคาถากันน้ำใส่ซองก่อนผูกขา", correct: true },
          { label: "📄 พับเครื่องบินกระดาษปาไปเอง", correct: false },
          { label: "🐌 ฝากทากวิเศษเดินไปส่ง", correct: false },
        ],
        successText: "จดหมายถึงมือผู้รับแห้งกริบตรงเวลาเป๊ะ เจ้าของซองประทับใจสุดๆ!",
        failText: "ซองเปียกเละจนหมึกจางไปครึ่งหน้า โดนหักค่าจ้างเหลือแค่ค่าเหนื่อย",
      },
      {
        prompt:
          "นกฮูกตัวเก่งงอแงไม่ยอมบินออกจากหอคอยเพราะหิวจัด ต้องรับมือยังไง?",
        choices: [
          { label: "🍪 ให้ขนมนกฮูกแล้วลูบขนเบาๆ", correct: true },
          { label: "📣 ตะโกนไล่ให้รีบบิน", correct: false },
          { label: "🧹 เอาไม้กวาดเขี่ยมันตกคอน", correct: false },
        ],
        successText: "นกฮูกอารมณ์ดีบินฉิวส่งครบทุกบ้านไวกว่ากำหนด!",
        failText: "โดนมันจิกมือไปสองที แถมบินอ้อมโลกจนส่งช้า ได้ค่าแรงลดลง",
      },
      {
        prompt:
          "เจอจดหมายกัมปนาท (Howler) ซองสีแดงกำลังสั่นและมีควันออก! คุณจะจัดการยังไง?",
        choices: [
          { label: "⚡ รีบแยกใส่กล่องเก็บเสียงแล้วส่งด่วน", correct: true },
          { label: "👀 แอบแกะอ่านดูข้างในก่อน", correct: false },
          { label: "🛋️ วางทับไว้ใต้กองจดหมายอื่น", correct: false },
        ],
        successText: "ส่งถึงมือผู้รับก่อนมันระเบิดพอดี หอคอยนกฮูกรอดพ้นความวุ่นวาย!",
        failText: "มันระเบิดตะโกนลั่นหอคอยจนนกฮูกบินหนีกระเจิง โดนหักค่าจ้างไปตามระเบียบ",
      },
      {
        prompt:
          "พัสดุไม้กวาดรุ่นใหม่หนักเกินนกฮูกตัวเดียวจะหิ้วไหว คุณจะจัดส่งยังไงดี?",
        choices: [
          { label: "🦉 ใช้ทีมนกฮูก 3 ตัวช่วยกันหิ้ว", correct: true },
          { label: "🔨 หักครึ่งจะได้เบาลง", correct: false },
          { label: "🌊 ลอยน้ำไปตามแม่น้ำ", correct: false },
        ],
        successText: "ทีมนกฮูกบินประสานงานส่งพัสดุถึงหน้าประตูอย่างสง่างาม!",
        failText: "พัสดุหล่นกลางทางจนต้องวิ่งไปเก็บเอง โดนตัดค่าแรงไปเกือบครึ่ง",
      },
    ],
  },

  potions: {
    key: "potions",
    label: "ปรุงยา (Potions)",
    shortTitle: "🧪 ปรุงยาให้ศาสตราจารย์",
    emoji: "🧪",
    style: ButtonStyle.Primary,
    cooldownMs: WORK_COOLDOWN_MS,
    cooldownLabel: "10 นาที",
    staminaCost: 15,
    minPay: 160,
    maxPay: 250,
    failMinPay: 0,
    failMaxPay: 0,
    failPenaltyMin: 40,
    failPenaltyMax: 40, // หม้อระเบิดเสียค่าหม้อนิดหน่อย
    xpSuccess: 48,
    xpFail: 15,
    dropChance: 0.3,
    dropPool: [
      { kind: "shop", key: "episkey_kit", weight: 35 },
      { kind: "shop", key: "pepperup", weight: 35 },
      { kind: "shop", key: "felix_felicis", weight: 10, rare: true },
      { kind: "custom", name: "น้ำยานอนหลับ (Sleeping Draught)", weight: 20, rare: true },
    ],
    scenarios: [
      {
        prompt:
          "หม้อปรุงยากำลังเดือดปุดๆ! ศาสตราจารย์สั่งให้ใส่ส่วนผสมสุดท้ายเพื่อฟื้นฟูและรักษาสีน้ำยาสีทองให้คงที่ จะใส่อะไรดี?",
        choices: [
          { label: "💧 น้ำตาฟีนิกซ์ (Phoenix Tears)", correct: true },
          { label: "🔴 ผงกระดูกมังกรดิบ", correct: false },
          { label: "🌶️ พริกขี้หนูบด", correct: false },
        ],
        successText: "หยดน้ำตาฟีนิกซ์ได้แม่นยำเป๊ะ! น้ำยาเปล่งแสงสีทองสมบูรณ์แบบ ศาสตราจารย์พยักหน้าชม!",
        failText: "หม้อระเบิดตูม! ควันม่วงฟุ้งเต็มคุกใต้ดิน โดนหักค่าหม้อปรุงยาไปตามระเบียบ",
      },
      {
        prompt:
          "สูตรน้ำยาชูกำลัง (Pepperup) กำลังสีซีด ต้องคนหม้อแบบไหนตามตำราปรุงยาชั้นสูง?",
        choices: [
          { label: "🥄 คนทวนเข็มนาฬิกา 7 รอบช้าๆ", correct: true },
          { label: "🌀 ปั่นแรงๆ จนน้ำกระเด็น", correct: false },
          { label: "🔥 เร่งไฟแรงสุดแล้วทิ้งไว้", correct: false },
        ],
        successText: "ไอน้ำอุ่นหอมกรุ่นลอยขึ้นพอดีเป๊ะ น้ำยาชูกำลังเกรดพรีเมียมพร้อมบรรจุขวด!",
        failText: "น้ำยาไหม้ติดก้นหม้อจนทะลุ! ศาสตราจารย์หักเงินค่าซ่อมหม้อทันที",
      },
      {
        prompt:
          "กำลังเคี่ยวน้ำยาสรรพรส (Polyjuice) ต้องคั้นน้ำจากถั่วโซโปฟอรัสให้ได้เยอะที่สุด ตำราเจ้าชายเลือดผสมบอกว่าให้ทำยังไง?",
        choices: [
          { label: "🔪 ใช้ด้านแบนของมีดเงินกดบดเบาๆ", correct: true },
          { label: "🪓 สับละเอียดด้วยอีโต้", correct: false },
          { label: "🔨 เอาค้อนทุบให้แหลก", correct: false },
        ],
        successText: "น้ำถั่วไหลออกมาใสกริบครบทุกหยด ฝีมือปรุงยาระดับท็อปคลาส!",
        failText: "ถั่วกระเด็นหายไปทั้งห้องแถมน้ำยาจับตัวเป็นก้อนเหนียว โดนหักค่าวัตถุดิบ",
      },
      {
        prompt:
          "หม้อต้มยาแก้พิษเริ่มส่งกลิ่นฉุนและเปลี่ยนเป็นสีดำเข้ม คุณต้องรีบเติมสิ่งใดลงไปถอนพิษทันที?",
        choices: [
          { label: "🪨 บีซัวร์ (Bezoar)", correct: true },
          { label: "🕷️ ใยแมงมุมแห้ง", correct: false },
          { label: "🍋 น้ำมะนาวคั้นสด", correct: false },
        ],
        successText: "บีซัวร์ดูดซับพิษหมดเกลี้ยง น้ำยากลับมาใสบริสุทธิ์ทันที!",
        failText: "หม้อฟู่ทะลักท่วมโต๊ะจนต้องขัดห้องใต้ดิน โดนหักเงินค่าเสียหาย",
      },
    ],
  },

  forest: {
    key: "forest",
    label: "ป่าต้องห้าม (Forest)",
    shortTitle: "🐉 ล่าสมบัติป่าต้องห้าม",
    emoji: "🐉",
    style: ButtonStyle.Danger,
    cooldownMs: FOREST_COOLDOWN_MS,
    cooldownLabel: "1 ชั่วโมง",
    staminaCost: 25,
    minPay: 500,
    maxPay: 1000,
    failMinPay: 0,
    failMaxPay: 0,
    failPenaltyMin: 200,
    failPenaltyMax: 500, // พลาดในป่าต้องห้ามเสีย 200-500 G
    ambushFailChance: 0.3, // แม้ตอบถูกยังมีโอกาส 30% เจอเหตุไม่คาดฝันในป่าต้องห้าม
    ambushFailText:
      "เกือบคว้าสมบัติได้แล้ว! แต่ระหว่างทางกลับดันซวยเจอสัตว์วิเศษดักซุ่มโจมตี จนทำเหรียญหล่นและต้องเสียค่ารักษาตัว!",
    xpSuccess: 75,
    xpFail: 25,
    dropChance: 0.45,
    dropPool: [
      { kind: "shop", key: "pepperup", weight: 25 },
      { kind: "shop", key: "episkey_kit", weight: 25 },
      { kind: "shop", key: "felix_felicis", weight: 15, rare: true },
      { kind: "shop", key: "sectum_scroll", weight: 10, rare: true },
      { kind: "custom", name: "ขนนกฟีนิกซ์สีเพลิง", weight: 15, rare: true },
      { kind: "custom", name: "เขี้ยวมังกรฮังการี", weight: 10, rare: true },
    ],
    scenarios: [
      {
        prompt:
          "คุณเจอกริฟฟิน/ฮิปโปกริฟฟ์เฝ้าหีบสมบัติอยู่กลางป่าต้องห้าม! ต้องเข้าหายังไงไม่ให้โดนตะปบ?",
        choices: [
          { label: "🙇 โค้งคำนับช้าๆ แล้วสบตารอมันโค้งกลับ", correct: true },
          { label: "🏃 วิ่งพุ่งเข้าไปคว้าหีบทันที", correct: false },
          { label: "💥 ยิงคาถาระเบิดขู่มัน", correct: false },
        ],
        successText: "ฮิปโปกริฟฟ์โค้งคำนับกลับอย่างสง่างาม ยอมให้เปิดหีบสมบัติโบราณแบบชิลๆ!",
        failText: "โดนมันไล่กวดวิ่งป่าราบจนทำเหรียญหล่นระหว่างทาง!",
      },
      {
        prompt:
          "ฝูงแมงมุมยักษ์อะโครแมนทูล่าโผล่ล้อมรอบต้นไม้! จะเปิดทางหนีพร้อมหอบสมบัติยังไง?",
        choices: [
          { label: "✨ ร่ายคาถาขับไล่แมงมุม (Arania Exumai)", correct: true },
          { label: "🥾 ถอดรองเท้าขว้างใส่มัน", correct: false },
          { label: "😴 แกล้งนอนหลับนิ่งๆ", correct: false },
        ],
        successText: "แสงคาถาสาดกระจายจนฝูงแมงมุมแตกฮือ คว้าสมบัติกลับปราสาทได้อย่างเท่!",
        failText: "โดนใยพันขาเกือบเอาตัวไม่รอด ต้องจ่ายค่ายารักษาที่ห้องพยาบาล",
      },
      {
        prompt:
          "เจอทางแยกในหมอกทึบ: ซ้ายมีรอยเท้าเซนทอร์พร้อมแสงดาว, กลางมีเสียงคำรามมังกร, ขวามีหล่มโคลนดูด เลือกทางไหน?",
        choices: [
          { label: "⭐ เดินตามแสงดาวและขอทางเซนทอร์อย่างสุภาพ", correct: true },
          { label: "🐉 เดินตรงเข้าหามังกรตัวเปล่า", correct: false },
          { label: "🕳️ กระโดดข้ามหล่มโคลนดูด", correct: false },
        ],
        successText: "เซนทอร์ชี้ทางไปเจอถ้ำคริสตัลลับ เก็บเหรียญและของวิเศษกลับเต็มมือ!",
        failText: "หลงทางเจ็บตัวออกจากป่ามือเปล่า แถมเสียค่ารักษาไปอีก!",
      },
      {
        prompt:
          "พบผู้คุมวิญญาณ (Dementor) ลอยเข้ามาทำให้อากาศเย็นยะเยือกรอบหีบสมบัติ! ต้องทำอะไร?",
        choices: [
          { label: "🦌 นึกถึงความสุขที่สุดแล้วเสกผู้พิทักษ์", correct: true },
          { label: "🧥 ใส่เสื้อกันหนาวทับสองชั้น", correct: false },
          { label: "🔦 ส่องไฟฉายธรรมดาใส่มัน", correct: false },
        ],
        successText: "ผู้พิทักษ์สีเงินพุ่งไล่ความมืดกระเจิง คว้าขุมทรัพย์กลางป่าได้สำเร็จ!",
        failText: "หนาวสั่นจนเป็นลม กว่าอาจารย์จะลากกลับมาป้อนช็อกโกแลตก็เสียเงินค่ารักษาไปแล้ว!",
      },
    ],
  },
};

function isWorkCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd === "!work" || cmd === "!ทำงาน" || cmd === "!job";
}

function rollDrop(job) {
  if (Math.random() > job.dropChance) return null;
  const totalWeight = job.dropPool.reduce((s, item) => s + item.weight, 0);
  let r = Math.random() * totalWeight;
  for (const entry of job.dropPool) {
    r -= entry.weight;
    if (r <= 0) return entry;
  }
  return job.dropPool[0];
}

function grantDropItem(userId, drop) {
  const eco = loadEconomy();
  const user = getEconomyUser(eco, userId);

  if (drop.kind === "shop") {
    const item = SHOP_ITEMS[drop.key];
    user.inventory[drop.key] = (user.inventory[drop.key] || 0) + 1;
    saveEconomy(eco);
    return { name: item?.name || drop.key, rare: Boolean(drop.rare) };
  }

  user.customItems[drop.name] = (user.customItems[drop.name] || 0) + 1;
  saveEconomy(eco);
  return { name: drop.name, rare: Boolean(drop.rare) };
}

function formatCooldownRemaining(ms) {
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

function getJobCooldownRemaining(workUser, jobKey) {
  const job = JOBS[jobKey];
  if (!job) return 0;
  const lastAt = Number(workUser.cooldowns?.[jobKey]) || 0;
  const remaining = job.cooldownMs - (Date.now() - lastAt);
  return remaining > 0 ? remaining : 0;
}

// ===== ขั้นตอนที่ 1: แผงรับงาน (Job Board Embed) =====
function buildWorkPanelPayload() {
  const banner = buildImageAttachment("board");

  const embed = new EmbedBuilder()
    .setTitle("🌿 ศูนย์จัดหางานฮอกวอตส์ | Hogwarts Job Center")
    .setDescription(
      "เลือกงานที่ต้องการทำเพื่อรับเหรียญ **Galleons** และลุ้นรับไอเทมเข้า **📦 คลังเก็บของ**!\n\n" +
        `• 🌿 **ดูแลเรือนกระจก** (\`60–100 G\` • การันตี 100% • \`⚡10\` • คูลดาวน์ \`10 นาที\`)\n` +
        `• 🦉 **ส่งจดหมายนกฮูก** (\`100–160 G\` • มีลุ้นทิป • \`⚡10\` • คูลดาวน์ \`10 นาที\`)\n` +
        `• 🧪 **ปรุงยาให้ศาสตราจารย์** (\`160–250 G\` • พลาดเสีย \`40 G\` • \`⚡15\` • คูลดาวน์ \`10 นาที\`)\n` +
        `• 🐉 **ล่าสมบัติป่าต้องห้าม** (\`500–1,000 G\` • ลุ้นของแรร์ / เสี่ยงเสีย \`200–500 G\` • \`⚡25\` • คูลดาวน์ \`1 ชม.\`)\n\n` +
        `⚡ *สเตมิน่าเต็ม 100 ฟื้นอัตโนมัติ **+${REGEN_AMOUNT} ⚡/นาที** (หรือดื่ม **🧪 น้ำยาชูกำลัง** ฟื้น **+${PEPPERUP_RESTORE} ⚡** ทันที!)*\n` +
        "⏱️ *คูลดาวน์แยกแต่ละงาน กดทำได้ครบทุกงาน! • ยศยิ่งสูง ค่าแรงยิ่งเพิ่มสูงสุด +40%!*"
    )
    .setColor(0x8e44ad);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("work:start:greenhouse")
      .setLabel("ถอนแมนเดรก (Greenhouse)")
      .setEmoji("🌿")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("work:start:owlpost")
      .setLabel("ส่งนกฮูก (Owl Post)")
      .setEmoji("🦉")
      .setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("work:start:potions")
      .setLabel("ปรุงยา (Potions)")
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("work:start:forest")
      .setLabel("ป่าต้องห้าม (Forest)")
      .setEmoji("🐉")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("work:profile")
      .setLabel("โปรไฟล์งาน")
      .setEmoji("⭐")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2],
    files: banner ? [banner.attachment] : [],
  };
}

function buildWorkProfileEmbed(userId, displayName) {
  const stats = loadWorkStats();
  const u = getWorkUser(stats, userId);
  saveWorkStats(stats);

  const rank = getRankForXp(u.xp);
  const nextRank = getNextRank(rank.level);
  const energy = getEnergyState(userId);
  const fullNote =
    energy.msUntilFull > 0
      ? ` *(เต็มใน ${formatWait(energy.msUntilFull)})*`
      : " *(เต็มแล้ว!)*";

  const cdLines = Object.values(JOBS).map((job) => {
    const rem = getJobCooldownRemaining(u, job.key);
    return rem > 0
      ? `• ${job.shortTitle} (\`⚡${job.staminaCost}\`): ⏳ เหลือ **${formatCooldownRemaining(rem)}**`
      : `• ${job.shortTitle} (\`⚡${job.staminaCost}\`): ✅ **พร้อมทำ**`;
  });

  const nextText = nextRank
    ? `อีก **${nextRank.minXp - u.xp} XP** ขึ้นระดับ **${nextRank.title}** (โบนัส +${nextRank.bonusPct}%)`
    : "🏆 ระดับสูงสุดแล้ว!";

  return new EmbedBuilder()
    .setTitle(`⭐ โปรไฟล์การทำงานของ ${displayName}`)
    .setDescription(
      `⚡ สเตมิน่า: **${energy.stamina}/${energy.maxStamina}** ${energy.bar}${fullNote}\n` +
        `🏅 ระดับอาชีพ: **Lv.${rank.level} ${rank.title}** *(โบนัสค่าแรง +${rank.bonusPct}%)*\n` +
        `✨ ประสบการณ์: **${u.xp} XP** — ${nextText}\n` +
        `📋 ทำงานทั้งหมด: **${u.totalWorks}** ครั้ง (สำเร็จ **${u.successes}** ครั้ง)\n\n` +
        `⏱️ **สถานะคูลดาวน์แต่ละงาน:**\n${cdLines.join("\n")}`
    )
    .setColor(0xf1c40f);
}

// ===== คำสั่งพิมพ์ !work / !ทำงาน =====
async function handleWorkCommand(message) {
  return message.reply(buildWorkPanelPayload());
}

// ===== จัดการปุ่มกดทั้งหมดของระบบทำงาน =====
async function handleWorkInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId.startsWith("work:")) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];
  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ดูโปรไฟล์งาน
  if (action === "profile") {
    const energy = getEnergyState(userId);
    await interaction.reply({
      embeds: [buildWorkProfileEmbed(userId, displayName)],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("stamina:drink_pepperup")
            .setLabel(
              `ดื่มน้ำยาชูกำลัง (+${PEPPERUP_RESTORE} ⚡) [มี ${energy.pepperupQty}]`
            )
            .setEmoji("🧪")
            .setStyle(ButtonStyle.Success)
            .setDisabled(
              energy.pepperupQty <= 0 || energy.stamina >= energy.maxStamina
            ),
          new ButtonBuilder()
            .setCustomId("vault:menu:open")
            .setLabel("เปิดคลังเก็บของ")
            .setEmoji("📦")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId("bank:menu:bal")
            .setLabel("เช็กบัญชีธนาคาร")
            .setEmoji("🏦")
            .setStyle(ButtonStyle.Secondary)
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ขั้นตอนที่ 2: กดเลือกสายงาน -> เด้งมินิเกม 3 ช้อยส์แบบสุ่มลำดับปุ่ม
  if (action === "start") {
    const jobKey = parts[2];
    const job = JOBS[jobKey];
    if (!job) return false;

    const stats = loadWorkStats();
    const u = getWorkUser(stats, userId);
    const remainingMs = getJobCooldownRemaining(u, jobKey);
    if (remainingMs > 0) {
      await interaction.reply({
        content: `⏳ งาน **${job.shortTitle}** ยังติดคูลดาวน์อยู่อีก **${formatCooldownRemaining(remainingMs)}** *(ไปกดทำงานอื่นรอได้เลย!)*`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // เช็กสเตมิน่าก่อนเริ่มทำงาน
    const energyCheck = checkEnergyEnough(userId, job.staminaCost);
    if (!energyCheck.ok) {
      await interaction.reply(buildLowEnergyReply(energyCheck));
      return true;
    }

    const scenarioIndex = randInt(0, job.scenarios.length - 1);
    const scenario = job.scenarios[scenarioIndex];

    // สับลำดับช้อยส์ไม่ให้คำตอบถูกอยู่ปุ่มแรกเสมอ
    const shuffled = scenario.choices
      .map((c, origIdx) => ({ ...c, origIdx }))
      .sort(() => Math.random() - 0.5);

    activeWorkSessions.set(userId, {
      jobKey,
      scenarioIndex,
      choices: shuffled,
      createdAt: Date.now(),
    });

    const riskHint =
      job.failPenaltyMax > 0
        ? job.failPenaltyMin === job.failPenaltyMax
          ? ` • พลาดเสีย **${job.failPenaltyMax} G**`
          : ` • เสี่ยงพลาดเสีย **${job.failPenaltyMin}–${job.failPenaltyMax} G**`
        : "";

    const embed = new EmbedBuilder()
      .setTitle(`${job.emoji} [มินิเกม] ${job.shortTitle}`)
      .setDescription(
        `${scenario.prompt}\n\n` +
          `💰 รางวัล: **${job.minPay.toLocaleString()}–${job.maxPay.toLocaleString()} G**${riskHint} • ⚡ ใช้สเตมิน่า: **${job.staminaCost}** *(มี ${energyCheck.stamina}/${energyCheck.maxStamina})*\n` +
          `*(เลือกคำตอบที่ถูกต้องด้านล่างเพื่อลุ้นรับรางวัล!)*`
      )
      .setColor(0x9b59b6);

    const choiceRows = shuffled.map((choice, idx) =>
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`work:pick:${idx}`)
          .setLabel(choice.label)
          .setStyle(ButtonStyle.Primary)
      )
    );

    choiceRows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("work:cancel")
          .setLabel("ยกเลิกงาน")
          .setEmoji("❌")
          .setStyle(ButtonStyle.Danger)
      )
    );

    await interaction.reply({
      embeds: [embed],
      components: choiceRows,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ยกเลิกงาน (ไม่ติดคูลดาวน์)
  if (action === "cancel") {
    activeWorkSessions.delete(userId);
    await interaction.update({
      content: "❌ ยกเลิกงานเรียบร้อยแล้ว (ไม่เสียคูลดาวน์ เลือกงานใหม่ได้เลย)",
      embeds: [],
      components: [],
      files: [],
    });
    return true;
  }

  // ขั้นตอนที่ 3: เลือกคำตอบมินิเกม -> สรุปผลลัพธ์ & แจกรางวัล
  if (action === "pick") {
    const pickIdx = parseInt(parts[2], 10);
    const session = activeWorkSessions.get(userId);

    if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
      activeWorkSessions.delete(userId);
      await interaction.update({
        content: "⌛ มินิเกมหมดเวลาแล้วเพื่อน กดรับงานใหม่จากแผงได้เลย",
        embeds: [],
        components: [],
        files: [],
      });
      return true;
    }

    activeWorkSessions.delete(userId);
    const job = JOBS[session.jobKey];
    const scenario = job.scenarios[session.scenarioIndex];
    const picked = session.choices[pickIdx];
    if (!picked) return false;

    const stats = loadWorkStats();
    const u = getWorkUser(stats, userId);

    // กันกรณีเปิด 2 หน้าต่างพร้อมกันเพื่อกดเบิ้ลข้ามคูลดาวน์ของงานเดียวกัน
    const remainingMs = getJobCooldownRemaining(u, job.key);
    if (remainingMs > 0) {
      await interaction.update({
        content: `⏳ งาน **${job.shortTitle}** ยังติดคูลดาวน์อยู่อีก **${formatCooldownRemaining(remainingMs)}** *(ไปกดทำงานอื่นรอได้เลย!)*`,
        embeds: [],
        components: [],
        files: [],
      });
      return true;
    }

    // หักสเตมิน่าจริงตอนทำงานเสร็จ (กันเปิดหลายหน้าต่างกดเบิ้ลสเตมิน่า)
    const energyRes = consumeEnergy(userId, job.staminaCost);
    if (!energyRes.ok) {
      const lowReply = buildLowEnergyReply(energyRes);
      await interaction.update({
        content: lowReply.content,
        embeds: [],
        components: lowReply.components,
        files: [],
      });
      return true;
    }

    const oldRank = getRankForXp(u.xp);
    const now = Date.now();
    u.lastWork = now;
    u.cooldowns[job.key] = now;
    u.totalWorks += 1;

    // งานเสี่ยงสูง (เช่น ป่าต้องห้าม) มีโอกาสซวยเจอเหตุไม่คาดฝันแม้จะเลือกช้อยส์ถูก
    const hitAmbush =
      picked.correct &&
      job.ambushFailChance &&
      Math.random() < job.ambushFailChance;
    const isSuccess = picked.correct && !hitAmbush;

    let payText = "";
    let dropText = "";
    let droppedRareInfo = null;
    let gainedXp = 0;

    if (isSuccess) {
      u.successes += 1;
      const basePay = randInt(job.minPay, job.maxPay);
      const rankBonus = Math.round(basePay * (oldRank.bonusPct / 100));
      let tip = 0;
      if (job.tipChance && Math.random() < job.tipChance) {
        tip = randInt(job.tipMin, job.tipMax);
      }
      const totalEarned = basePay + rankBonus + tip;
      const newBalance = addMoney(userId, totalEarned);

      const bonusParts = [];
      if (rankBonus > 0) bonusParts.push(`โบนัสยศ +${rankBonus}`);
      if (tip > 0) bonusParts.push(`ทิป +${tip}`);
      const extraNote =
        bonusParts.length > 0 ? ` *(${bonusParts.join(", ")})*` : "";
      payText = `💰 ค่าแรง: **+${totalEarned.toLocaleString()} G**${extraNote} *(รวม **${newBalance.toLocaleString()} G**)*`;

      gainedXp = job.xpSuccess;

      // สุ่มดรอปไอเทมเข้าคลังส่วนตัว (vault.js)
      const drop = rollDrop(job);
      if (drop) {
        const granted = grantDropItem(userId, drop);
        dropText = `\n📦 ไอเทมดรอป: **1× ${granted.name}** *(เก็บเข้าคลังเก็บของแล้ว!)*`;
        if (granted.rare) droppedRareInfo = granted.name;
      }
    } else {
      gainedXp = job.xpFail;
      if (job.failPenaltyMax > 0) {
        const penalty = randInt(job.failPenaltyMin, job.failPenaltyMax);
        const res = removeMoney(userId, penalty);
        payText = `💸 พลาดท่า! เสียเงิน **-${res.removed.toLocaleString()} G** *(คงเหลือ **${res.galleons.toLocaleString()} G**)*`;
      } else {
        const consolation = randInt(job.failMinPay, job.failMaxPay);
        const newBalance = addMoney(userId, consolation);
        payText = `💰 ได้ค่าเหนื่อยพื้นฐาน: **+${consolation.toLocaleString()} G** *(รวม **${newBalance.toLocaleString()} G**)*`;
      }
    }

    u.xp += gainedXp;
    const newRank = getRankForXp(u.xp);
    const leveledUp = newRank.level > oldRank.level;
    u.level = newRank.level;
    saveWorkStats(stats);

    const xpLine = leveledUp
      ? `⭐ ค่าประสบการณ์: **+${gainedXp} XP** 🎉 *(เลเวลอัป! Lv.${newRank.level} **${newRank.title}** โบนัสค่าแรง +${newRank.bonusPct}%)*`
      : `⭐ ค่าประสบการณ์: **+${gainedXp} XP** *(รวม ${u.xp} XP • Lv.${newRank.level} ${newRank.title})*`;

    const outcomeStory = isSuccess
      ? scenario.successText
      : hitAmbush
        ? job.ambushFailText
        : scenario.failText;

    const banner = buildImageAttachment(isSuccess ? "success" : "fail");
    const resultEmbed = new EmbedBuilder()
      .setTitle(
        isSuccess
          ? `✅ ทำงานสำเร็จ! ${job.shortTitle}`
          : `💥 พลาดท่า! ${job.shortTitle}`
      )
      .setDescription(
        `${outcomeStory}\n\n` +
          `${payText}${dropText}\n` +
          `${xpLine}\n` +
          `⚡ สเตมิน่าคงเหลือ: **${energyRes.stamina}/${energyRes.maxStamina}** ${energyRes.bar} *(ใช้ไป -${job.staminaCost} ⚡)*\n` +
          `⏱️ คูลดาวน์งานนี้: **${job.cooldownLabel}** *(งานอื่นที่ยังไม่ติดคูลดาวน์กดทำต่อได้เลย!)*`
      )
      .setColor(isSuccess ? 0x2ecc71 : 0xe74c3c);

    if (banner) {
      resultEmbed.setImage(banner.url);
    }

    const shortcutRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("vault:menu:open")
        .setLabel("เปิดคลังเก็บของ")
        .setEmoji("📦")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("bank:menu:bal")
        .setLabel("เช็กบัญชีธนาคาร")
        .setEmoji("🏦")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("work:profile")
        .setLabel("โปรไฟล์งาน")
        .setEmoji("⭐")
        .setStyle(ButtonStyle.Secondary)
    );

    await interaction.update({
      content: "",
      embeds: [resultEmbed],
      components: [shortcutRow],
      files: banner ? [banner.attachment] : [],
    });

    // ประกาศอวดในห้องเฉพาะตอนดรอปของแรร์หรือเลเวลอัป (ห้องไม่รก!)
    if (droppedRareInfo || leveledUp) {
      const announcements = [];
      if (droppedRareInfo) {
        announcements.push(
          `✨ <@${userId}> ทำงาน **${job.shortTitle}** แล้วโชคดีดรอปของแรร์ **${droppedRareInfo}** เข้าคลัง!`
        );
      }
      if (leveledUp) {
        announcements.push(
          `🎉 <@${userId}> เลื่อนระดับอาชีพเป็น **Lv.${newRank.level} ${newRank.title}** (โบนัสค่าแรง +${newRank.bonusPct}%)!`
        );
      }
      await interaction.channel?.send(announcements.join("\n")).catch(() => {});
      if (onWorkPublicAnnouncement) {
        onWorkPublicAnnouncement(interaction.channelId);
      }
    }

    return true;
  }

  return false;
}

module.exports = {
  WORK_COOLDOWN_MS,
  FOREST_COOLDOWN_MS,
  JOBS,
  isWorkCommand,
  buildWorkPanelPayload,
  handleWorkCommand,
  handleWorkInteraction,
  setOnWorkPublicAnnouncement,
};
