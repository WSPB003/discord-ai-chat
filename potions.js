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
const { loadEconomy, saveEconomy, getEconomyUser } = require("./storage");
const { SHOP_ITEMS } = require("./shop");
const {
  checkEnergyEnough,
  consumeEnergy,
  formatWait,
  buildLowEnergyPayload,
} = require("./stamina");

const ASSETS_DIR = path.join(__dirname, "assets");
const POTIONS_BANNER_FILE = path.join(ASSETS_DIR, "potions-banner.png");
const POTIONS_BANNER_NAME = "potions-banner.png";

const BREW_COST = 150; // ค่าวัตถุดิบปรุงยา 1 รอบ (Galleons)
const BREW_STAMINA = 10; // สเตมิน่าต่อการปรุงยา 1 รอบ
const BREW_YIELD = 3; // ปรุงสำเร็จได้ยา 3 ขวด!
const BREW_COOLDOWN_MS = 5 * 60 * 1000; // คูลดาวน์ 5 นาทีต่อรอบ
const STAGE_TIMEOUT_MS = 15 * 1000; // เวลาตัดสินใจ 15 วินาทีต่อด่าน
const TOTAL_STAGES = 3;

// ยาทั้ง 5 ชนิดเหมือนในร้านค้าตรอกไดแอกอน (type === "consumable")
const POTION_POOL = [
  {
    key: "pepperup",
    emoji: "⚡",
    colorName: "สีอำพันเปล่งประกาย (ควันพวยพุ่งออกจากหู)",
    weight: 24,
    rare: false,
  },
  {
    key: "episkey_kit",
    emoji: "💚",
    colorName: "สีเขียวมรกตใส (กลิ่นสมุนไพรสดชื่น)",
    weight: 24,
    rare: false,
  },
  {
    key: "mana_elixir",
    emoji: "💠",
    colorName: "สีฟ้าไพลินเรืองแสง (ประกายมานาลอยวน)",
    weight: 22,
    rare: false,
  },
  {
    key: "heal_elixir",
    emoji: "❤️‍🩹",
    colorName: "สีแดงทับทิมเข้มข้น (ไอร้อนบริสุทธิ์)",
    weight: 18,
    rare: true,
  },
  {
    key: "felix_felicis",
    emoji: "🍀",
    colorName: "สีทองคำหลอมเหลว (ฟองทองกระโดดระยิบระยับ)",
    weight: 12,
    rare: true,
  },
];

const POTION_MAP = Object.fromEntries(POTION_POOL.map((p) => [p.key, p]));

// ===== คลังคำถามมินิเกมปรุงยา (ธีมห้องปรุงยาศาสตราจารย์สเนป • 3 ด่าน × 4 ตัวเลือกสุ่มสลับทุกครั้ง) =====
const STAGE1_PREP_SCENARIOS = [
  {
    prompt:
      "🌿 **วัตถุดิบ:** เมล็ดถั่วโซโปฟอรัส (Sopophorous Bean) แข็งและลื่นมาก ตามตำราเจ้าชายเลือดผสมควรคั้นน้ำยังไง?",
    correct: "ใช้ด้านแบนของมีดเงินกดบดให้น้ำไหลออก",
    wrongs: [
      "หั่นเป็นชิ้นลูกเต๋าด้วยมีดเหล็ก",
      "โยนลงหม้อทั้งเมล็ดโดยไม่บด",
      "ปิ้งบนไฟแรงจนเมล็ดแตกเปรี๊ยะ",
    ],
  },
  {
    prompt:
      "🧪 **วัตถุดิบ:** ศาสตราจารย์สเนปถามว่า หากจะสกัดยาถอนพิษฉุกเฉิน ควรหยิบ **หินบีซัวร์ (Bezoar)** จากขวดไหน?",
    correct: "หินจากกระเพาะแพะ",
    wrongs: [
      "เขี้ยวมังกรบดละเอียด",
      "เกล็ดบาซิลิสก์ตากแห้ง",
      "รากแมนเดรกดองเกลือ",
    ],
  },
  {
    prompt:
      "🌼 **วัตถุดิบ:** ในสูตรมี **ผงรากแอสโฟเดล + น้ำสกัดเวิร์มวูด** ควรเตรียมลำดับยังไงไม่ให้เกิดควันพิษ?",
    correct: "โรยผงรากแอสโฟเดลช้าๆ ลงในน้ำสกัดเวิร์มวูด",
    wrongs: [
      "เทผงทั้งหมดลงหม้อแห้งก่อนจุดไฟแรง",
      "เขย่ารวมกับน้ำส้มสายชูแล้วเทพรวดเดียว",
      "จุดไฟเผาผงแอสโฟเดลให้เป็นขี้เถ้าก่อน",
    ],
  },
  {
    prompt:
      "🌙 **วัตถุดิบ:** **ผงหินพระจันทร์ (Moonstone)** จับตัวเป็นก้อนแข็ง ต้องเตรียมแบบไหนก่อนใส่หม้อ?",
    correct: "บดในครกหินจนละเอียดเป็นผงสีเงินเนียน",
    wrongs: [
      "แช่น้ำเดือดจัด 5 นาทีแล้วเททั้งก้อน",
      "ทุบพอแตกหยาบๆ 2-3 ชิ้นแล้วโยนลงไป",
      "คลุกกับน้ำตาลทรายแล้วคั่วบนกระทะ",
    ],
  },
  {
    prompt:
      "🦎 **วัตถุดิบ:** สูตรต้องการ **เลือดซาลาแมนเดอร์บริสุทธิ์ 3 หยด** แต่หลอดหยดกำลังสั่น ควรทำยังไง?",
    correct: "ใช้หลอดแก้วตวงหยดทีละหยดช้าๆ ตรงกลางหม้อ",
    wrongs: [
      "เทจากขวดตรงๆ กะเอาด้วยสายตา",
      "หยดใส่ขอบหม้อที่ร้อนจัดให้ไหลลงเอง",
      "ผสมน้ำเปล่าเจือจางก่อนแล้วเทหมดแก้ว",
    ],
  },
  {
    prompt:
      "🌿 **วัตถุดิบ:** **ใบดิตทานี (Dittany)** ที่ใช้สมานแผล ควรใส่ลงหม้อในสภาพไหนถึงจะคงฤทธิ์เวทสูงสุด?",
    correct: "เด็ดใบสดสะอาดแล้วฉีกเบาๆ ก่อนหย่อนลงหม้อ",
    wrongs: [
      "ตากแดดจนกรอบไหม้เป็นผงสีดำ",
      "ต้มแยกในน้ำเกลือเข้มข้นจนเปื่อยเละ",
      "แช่แข็งเป็นก้อนน้ำแข็งแล้วทุบลงหม้อ",
    ],
  },
  {
    prompt:
      "🦄 **วัตถุดิบ:** **ขนหางยูนิคอร์นสีเงิน** มีพลังเวทแรงมาก ควรตัดเตรียมก่อนใส่หม้อยาอย่างไร?",
    correct: "ใช้กรรไกรเงินตัดเป็นเส้นสั้นเท่าๆ กัน",
    wrongs: [
      "ดึงขาดด้วยมือเปล่าแล้วขยำเป็นก้อนกลม",
      "เผาปลายให้ไหม้เกรียมเพื่อกระตุ้นพลัง",
      "มัดเป็นปมแน่นๆ ใส่ลงไปทั้งเส้นยาว",
    ],
  },
  {
    prompt:
      "🍄 **วัตถุดิบ:** **เห็ดเรืองแสงป่าต้องห้าม** มีสปอร์ไวไฟ ต้องเตรียมก่อนต้มยังไง?",
    correct: "ปัดสปอร์ออกเบาๆ ด้วยพู่กันขนนกแล้วฝานบาง",
    wrongs: [
      "ล้างน้ำเดือดจัดจนเห็ดเปลี่ยนเป็นสีดำ",
      "บีบขยี้แรงๆ ให้สปอร์ฟุ้งทั่วโต๊ะ",
      "ย่างบนเปลวไฟตรงๆ ก่อนสับละเอียด",
    ],
  },
];

const STAGE2_CONTROL_SCENARIOS = [
  {
    prompt:
      "🔥 **คุมหม้อ:** น้ำยาเริ่มเดือดพล่าน ฟองสีม่วงกำลังจะล้นขอบหม้อปรุงยา! ต้องทำยังไงทันที?",
    correct: "ลดไฟลงอ่อนทันที + คนทวนเข็มนาฬิกาช้าๆ 3 รอบ",
    wrongs: [
      "เร่งไฟแรงสุดเพื่อให้ฟองยุบเร็วขึ้น",
      "ปิดฝาหม้อทับไว้แน่นๆ แล้วกดไว้",
      "สาดน้ำเย็นหนึ่งถังลงกลางหม้อ",
    ],
  },
  {
    prompt:
      "🌀 **คุมหม้อ:** น้ำยาเริ่มจับตัวเหนียวหนืดติดก้นหม้อดีบุกและมีกลิ่นไหม้อ่อนๆ!",
    correct: "หรี่ไฟเป็นไฟอ่อน + เติมน้ำบริสุทธิ์ 1 ทัพพีแล้วคนให้เข้ากัน",
    wrongs: [
      "ปล่อยทิ้งไว้เฉยๆ เดี๋ยวมันละลายเอง",
      "ใช้ไม้กายสิทธิ์กระแทกก้นหม้อแรงๆ",
      "โยนผงกำมะถันเพิ่มเข้าไปดับกลิ่น",
    ],
  },
  {
    prompt:
      "💨 **คุมหม้อ:** ควันสีเขียวเข้มพุ่งขึ้นเป็นเส้นตรง แสดงว่าอุณหภูมิสูงเกินสูตรไปเล็กน้อย!",
    correct: "ยกหม้อพักจากไฟ 3 วินาที แล้วปรับไฟระดับกลาง",
    wrongs: [
      "เติมถ่านเวทมนตร์เพิ่มใต้เตาอีก 2 ก้อน",
      "เป่าควันแรงๆ ใส่หน้าหม้อให้ควันหาย",
      "เทน้ำยาครึ่งหม้อทิ้งแล้วเติมน้ำใหม่",
    ],
  },
  {
    prompt:
      "✨ **คุมหม้อ:** ตำราระบุว่าต้องคนด้วย **ทัพพีไม้แอช** จนกว่าน้ำยาจะเปลี่ยนเป็นสีมุก แต่ตอนนี้ยังขุ่นอยู่!",
    correct: "คนสม่ำเสมอด้วยจังหวะคงที่จนน้ำยาใสเป็นประกาย",
    wrongs: [
      "เปลี่ยนไปใช้ช้อนเหล็กคนแรงๆ จนน้ำกระเด็น",
      "หยุดคนทันทีแล้วเขย่าหม้อไปมาแทน",
      "เติมสีผสมอาหารสีขาวลงไปหลอกสายตา",
    ],
  },
  {
    prompt:
      "❄️ **คุมหม้อ:** จู่ๆ เปลวไฟเวทสีฟ้าใต้หม้อริบหรี่ใกล้ดับ ทำให้น้ำยากำลังจะแยกชั้น!",
    correct: "ร่าย Incendio เบาๆ เร่งไฟกลับระดับกลางแล้วคนตามเข็ม",
    wrongs: [
      "ร่าย Bombarda ใต้เตาเพื่อจุดไฟให้แรงสะใจ",
      "ปล่อยให้เย็นสนิทแล้วค่อยมาต้มใหม่พรุ่งนี้",
      "ตักฟองด้านบนทิ้งให้หมดแล้วไม่ต้องต้มต่อ",
    ],
  },
  {
    prompt:
      "🫧 **คุมหม้อ:** เกิดฟองอากาศสีดำผุดขึ้นมา 2 ฟองกลางหม้อ สัญญาณของสิ่งเจือปน!",
    correct: "ตักฟองดำออกเบาๆ ด้วยช้อนเงินแล้วโรยผงมูนสโตน 1 หยิบมือ",
    wrongs: [
      "ตีฟองดำให้แตกกระจายละลายกลับลงหม้อ",
      "เติมเกลือทะเล 3 กำมือกลบฟอง",
      "คนย้อนศรแรงๆ 20 รอบติดต่อกัน",
    ],
  },
];

const STAGE3_FINISH_SCENARIOS = [
  {
    prompt:
      "🪄 **ปิดผนึกขวด:** น้ำยาพร้อมบรรจุแล้ว! ขั้นตอนสุดท้ายก่อนรินลงขวดแก้วคริสตัลคืออะไร?",
    correct: "โบกไม้กายสิทธิ์เป็นเลข 8 เหนือหม้อเพื่อผนึกพลังเวท",
    wrongs: [
      "จุ่มปลายไม้กายสิทธิ์ลงไปคนในน้ำยาเดือดๆ",
      "ร่ายคาถา Stupefy ใส่หม้อเพื่อหยุดความร้อน",
      "รีบเทตอนเดือดพล่านลงขวดเย็นจัดทันที",
    ],
  },
  {
    prompt:
      "🍾 **ปิดผนึกขวด:** ต้องบรรจุน้ำยาให้ได้เต็ม **3 ขวด** คุณภาพเท่ากันทุกขวด ควรตักแบ่งยังไง?",
    correct: "ดับไฟพัก 5 วินาที แล้วใช้กรวยแก้วรินแบ่งทีละขวดอย่างเท่ากัน",
    wrongs: [
      "เทพรวดเดียวจากหม้อลง 3 ขวดพร้อมกัน",
      "ตักด้วยแก้วพลาสติกแล้วเทใส่ขวดไม่มีฝา",
      "เขย่าหม้อแรงๆ ก่อนสาดลงขวด",
    ],
  },
  {
    prompt:
      "🔖 **ปิดผนึกขวด:** หลังรินน้ำยาลงขวดคริสตัลทั้ง 3 ขวดแล้ว ควรปิดจุกแบบไหนไม่ให้พลังเวทระเหย?",
    correct: "ปิดจุกไม้ก๊อกเคลือบขี้ผึ้งเวทมนตร์ให้สนิท",
    wrongs: [
      "เปิดฝาทิ้งไว้ให้ไอน้ำระเหยออกให้หมด",
      "ใช้กระดาษหนังสือพิมพ์ยัดอุดปากขวดแทน",
      "แช่ทั้งขวดที่ยังไม่ปิดฝาลงในน้ำเย็น",
    ],
  },
  {
    prompt:
      "✨ **ปิดผนึกขวด:** น้ำยาในหม้อส่งกลิ่นหอมและมีไอเวทหมุนเป็นเกลียวขึ้นข้างบน สเนปพยักหน้าเบาๆ — ขั้นตอนปิดท้ายคือ?",
    correct: "ดับไฟใต้หม้อ เคาะขอบหม้อด้วยไม้กายสิทธิ์ 1 ครั้งแล้วกรอกขวด",
    wrongs: [
      "ต้มต่อไปอีก 1 ชั่วโมงจนแห้งติดก้นหม้อ",
      "เติมน้ำส้มสายชู 1 ช้อนเพื่อให้เก็บได้นานขึ้น",
      "ร่าย Aguamenti เติมน้ำเพิ่มให้ได้ 10 ขวด",
    ],
  },
  {
    prompt:
      "🌟 **ปิดผนึกขวด:** ขวดแก้วใบที่ 3 มีฝุ่นเวทเกาะอยู่ด้านในก่อนรินน้ำยา ควรจัดการยังไง?",
    correct: "ร่าย Scourgify ทำความสะอาดขวดให้ใสวิ้งก่อนริน",
    wrongs: [
      "ช่างมัน ฝุ่นนิดเดียวเดี๋ยวน้ำยากลืนเอง",
      "เอานิ้วล้วงเช็ดแล้วเป่าลมเข้าไป",
      "ใช้ขวดเก่าที่ยังมีคราบน้ำยาอื่นค้างอยู่แทน",
    ],
  },
];

const brewCooldowns = new Map(); // userId -> readyAtMs
const activeBrews = new Map(); // userId -> session
let onPotionPublicEvent = null;

function setOnPotionPublicEvent(cb) {
  onPotionPublicEvent = typeof cb === "function" ? cb : null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickRandomPotion() {
  const total = POTION_POOL.reduce((sum, p) => sum + p.weight, 0);
  let roll = Math.random() * total;
  for (const entry of POTION_POOL) {
    roll -= entry.weight;
    if (roll <= 0) return entry;
  }
  return POTION_POOL[0];
}

function buildDynamicStage2Scenario() {
  // สุ่มสูตรคำนวณรอบคนหม้อ หรือ อุณหภูมิ ทุกครั้งไม่ให้จำคำตอบตายตัว!
  if (Math.random() < 0.5) {
    const ccw = randInt(4, 9);
    const cw = randInt(1, 3);
    const total = ccw + cw;
    const correct = `รวม ${total} รอบ (จบทวนเข็ม? ไม่ — จบตามเข็ม ${cw} รอบ)`;
    // ทำให้คำตอบอ่านง่าย ชัดเจน กระชับบนปุ่ม Discord (<= 80 chars)
    const cleanCorrect = `รวม ${total} รอบ • จบตามเข็ม`;
    const candidates = new Set([cleanCorrect]);
    const wrongPool = [
      `รวม ${total} รอบ • จบทวนเข็ม`,
      `รวม ${Math.max(2, total - 1)} รอบ • จบตามเข็ม`,
      `รวม ${total + 2} รอบ • จบตามเข็ม`,
      `รวม ${ccw} รอบ • จบทวนเข็ม`,
      `รวม ${total + 1} รอบ • จบทวนเข็ม`,
    ];
    const wrongs = [];
    for (const w of shuffle(wrongPool)) {
      if (!candidates.has(w) && wrongs.length < 3) {
        candidates.add(w);
        wrongs.push(w);
      }
    }
    return {
      prompt:
        `🌀 **สูตรเจ้าชายเลือดผสม:** ตำราเขียนไว้ว่า *"คนทวนเข็มนาฬิกา **${ccw} รอบ** แล้วตบท้ายตามเข็มนาฬิกา **${cw} รอบ**"* — สรุปต้องคนทั้งหมดกี่รอบและจบด้วยทิศไหน?`,
      correct: cleanCorrect,
      wrongs,
    };
  }

  const startTemp = randInt(45, 75);
  const targetTemp = randInt(85, 115);
  const diff = targetTemp - startTemp;
  const cleanCorrect = `เร่งไฟเพิ่ม +${diff}°C`;
  const wrongNums = new Set([diff]);
  const wrongs = [];
  for (const delta of shuffle([-10, -5, 5, 10, 15, -15])) {
    const candidate = Math.max(5, diff + delta);
    if (!wrongNums.has(candidate) && wrongs.length < 2) {
      wrongNums.add(candidate);
      wrongs.push(`เร่งไฟเพิ่ม +${candidate}°C`);
    }
  }
  wrongs.push(`ลดไฟลง -${diff}°C`);

  return {
    prompt:
      `🌡️ **คุมอุณหภูมิหม้อ:** ตอนนี้น้ำยาอยู่ที่ **${startTemp}°C** แต่สูตรต้องการความร้อนพอดีที่ **${targetTemp}°C** — ต้องปรับไฟยังไง?`,
    correct: cleanCorrect,
    wrongs: wrongs.slice(0, 3),
  };
}

function buildDynamicStage3ColorCheck(targetPotion) {
  const otherColors = shuffle(
    POTION_POOL.filter((p) => p.key !== targetPotion.key).map((p) => p.colorName)
  ).slice(0, 3);
  const itemName = SHOP_ITEMS[targetPotion.key]?.name || targetPotion.key;
  return {
    prompt:
      `🔍 **ตรวจคุณภาพก่อนกรอกขวด:** คุณกำลังปรุง **${targetPotion.emoji} ${itemName}** — สีและลักษณะที่ถูกต้องของน้ำยานี้ต้องเป็นแบบไหน?`,
    correct: targetPotion.colorName,
    wrongs: otherColors,
  };
}

function generateBrewStages(targetPotion) {
  const s1 =
    STAGE1_PREP_SCENARIOS[
      Math.floor(Math.random() * STAGE1_PREP_SCENARIOS.length)
    ];

  // ด่าน 2: 50% สุ่มโจทย์คำนวณสด / 50% สถานการณ์คุมหม้อ
  const s2 =
    Math.random() < 0.5
      ? buildDynamicStage2Scenario()
      : STAGE2_CONTROL_SCENARIOS[
          Math.floor(Math.random() * STAGE2_CONTROL_SCENARIOS.length)
        ];

  // ด่าน 3: 35% ตรวจสีของยาที่กำลังปรุง / 65% ขั้นตอนปิดผนึกขวด
  const s3 =
    Math.random() < 0.35
      ? buildDynamicStage3ColorCheck(targetPotion)
      : STAGE3_FINISH_SCENARIOS[
          Math.floor(Math.random() * STAGE3_FINISH_SCENARIOS.length)
        ];

  return [s1, s2, s3].map((raw) => {
    const choices = shuffle([
      { label: raw.correct, isCorrect: true },
      ...raw.wrongs.slice(0, 3).map((w) => ({ label: w, isCorrect: false })),
    ]);
    return {
      prompt: raw.prompt,
      choices,
    };
  });
}

function ensurePotionsStats(ecoUser) {
  if (!ecoUser.potionsStats || typeof ecoUser.potionsStats !== "object") {
    ecoUser.potionsStats = { attempted: 0, succeeded: 0, totalBottles: 0 };
  }
  return ecoUser.potionsStats;
}

// ===== ตรวจคำสั่งพิมพ์ =====
function isPotionCommand(content) {
  if (!content) return false;
  const cmd = content.trim().split(/\s+/)[0].toLowerCase();
  return [
    "!ปรุงยา",
    "!ยา",
    "!ห้องปรุงยา",
    "!potion",
    "!potions",
    "!brew",
  ].includes(cmd);
}

// ===== แผงปุ่มกดหลักประจำ #ห้องปรุงยา =====
function buildPotionsPanelPayload() {
  const hasBanner = fs.existsSync(POTIONS_BANNER_FILE);
  const potionLines = POTION_POOL.map((p) => {
    const item = SHOP_ITEMS[p.key];
    return `• ${p.emoji} **${item.name}** *(โอกาสสุ่ม ${p.weight}% • ปรุงติดได้ **×${BREW_YIELD} ขวด** มูลค่า ${fmt(item.price * BREW_YIELD)} G)*`;
  }).join("\n");

  const embed = new EmbedBuilder()
    .setTitle("🧪 ห้องปรุงยาฮอกวอตส์ | Potions Classroom")
    .setDescription(
      `ยินดีต้อนรับสู่ห้องใต้ดินปรุงยาของศาสตราจารย์สเนป!\n` +
        `สุ่มปรุงยาเหมือนในร้านค้าตรอกไดแอกอนผ่าน **มินิเกมคุมหม้อ 3 ด่าน** — **ปรุงสำเร็จรับทันที ×${BREW_YIELD} ขวด!!**\n\n` +
        `⚗️ **รายการยาที่สุ่มปรุงได้ (เหมือนในร้านค้าครบ 5 ชนิด):**\n` +
        `${potionLines}\n\n` +
        `💰 **ค่าวัตถุดิบ:** \`${fmt(BREW_COST)} G\` + **⚡ ${BREW_STAMINA} สเตมิน่า** *(คูลดาวน์ ${Math.round(BREW_COOLDOWN_MS / 60000)} นาที)*\n` +
        `🎯 **กติกามินิเกม (3 ด่าน • ด่านละ ${Math.round(STAGE_TIMEOUT_MS / 1000)} วิ):**\n` +
        `• ผ่าน **3/3 ด่าน:** การันตีสำเร็จ **100%** รับ **×${BREW_YIELD} ขวด!**\n` +
        `• ผ่าน **2/3 ด่าน:** โอกาสสำเร็จ **70%** รับ **×${BREW_YIELD} ขวด!**\n` +
        `• ผ่าน **0–1/3 ด่าน:** 💥 หม้อระเบิด ควันโขมง ไม่ได้ยา!`
    )
    .setColor(0x1abc9c)
    .setFooter({
      text: "กดปุ่มด้านล่างเพื่อเริ่มสุ่มปรุงยา หรือดูตำราและกระเป๋ายาของคุณ",
    });

  const files = [];
  if (hasBanner) {
    embed.setImage(`attachment://${POTIONS_BANNER_NAME}`);
    files.push(
      new AttachmentBuilder(POTIONS_BANNER_FILE, { name: POTIONS_BANNER_NAME })
    );
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("potion:start")
      .setLabel(`สุ่มปรุงยา (${fmt(BREW_COST)} G • ⚡${BREW_STAMINA})`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("potion:book")
      .setLabel("ตำราปรุงยา")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("potion:bag")
      .setLabel("กระเป๋ายาของฉัน")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("stamina:check")
      .setLabel("เช็คสเตมิน่า")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row], files };
}

function buildRecipeBookView() {
  const lines = POTION_POOL.map((p) => {
    const item = SHOP_ITEMS[p.key];
    return (
      `${p.emoji} **${item.name}** *(โอกาสสุ่ม **${p.weight}%**)*\n` +
      `> 💵 ราคาร้าน: **${fmt(item.price)} G/ขวด** *(ปรุงติด ×${BREW_YIELD} = **${fmt(item.price * BREW_YIELD)} G**)*\n` +
      `> 🎨 สีน้ำยาตามสูตร: *${p.colorName}*\n` +
      `> ✨ ผลลัพธ์: ${item.desc}`
    );
  }).join("\n\n");

  const embed = new EmbedBuilder()
    .setTitle("📖 ตำราปรุงยาเจ้าชายเลือดผสม | Recipe Book")
    .setDescription(
      `จำสีของน้ำยาและวิธีเตรียมวัตถุดิบไว้ให้ดี จะช่วยให้ผ่านมินิเกม 3/3 ด่านได้ 100%!\n\n${lines}`
    )
    .setColor(0x9b59b6)
    .setFooter({ text: `ปรุงสำเร็จ 1 ครั้ง = รับยาเข้ากระเป๋าทันที ×${BREW_YIELD} ขวด` });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("potion:start")
      .setLabel(`เริ่มสุ่มปรุงยาเลย (${fmt(BREW_COST)} G)`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [row] };
}

function buildPotionBagView(userId) {
  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, userId);
  const stats = ensurePotionsStats(ecoUser);

  const lines = POTION_POOL.map((p) => {
    const item = SHOP_ITEMS[p.key];
    const qty = ecoUser.inventory?.[p.key] || 0;
    return `${p.emoji} **${item.name}** — มี **×${fmt(qty)} ขวด** *(มูลค่า ${fmt(qty * item.price)} G)*`;
  }).join("\n");

  const winRate =
    stats.attempted > 0
      ? Math.round((stats.succeeded / stats.attempted) * 100)
      : 0;

  const embed = new EmbedBuilder()
    .setTitle("🎒 กระเป๋ายาเวทมนตร์ของคุณ")
    .setDescription(
      `💰 เงินสดในตัว: **${fmt(ecoUser.galleons)} G**\n\n` +
        `🧪 **น้ำยาที่มีในกระเป๋าตอนนี้:**\n${lines}\n\n` +
        `📊 **สถิติห้องปรุงยา:** ปรุงไปแล้ว **${fmt(stats.attempted)} ครั้ง** • สำเร็จ **${fmt(stats.succeeded)} ครั้ง** (${winRate}%) • ได้ยาสะสม **${fmt(stats.totalBottles)} ขวด**`
    )
    .setColor(0x3498db)
    .setFooter({ text: "น้ำยาทั้งหมดกดใช้ได้ฟรี (ไม่เสียเทิร์น) ในดันเจี้ยน และ PvP!" });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("potion:start")
      .setLabel(`สุ่มปรุงยาเพิ่ม (${fmt(BREW_COST)} G)`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("potion:book")
      .setLabel("เปิดตำราปรุงยา")
      .setEmoji("📖")
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

function buildStageView(session) {
  const stageIdx = session.stageIndex;
  const stage = session.stages[stageIdx];
  const item = SHOP_ITEMS[session.potion.key];
  const deadlineUnix = Math.floor(session.stageDeadline / 1000);

  const progressDots = Array.from({ length: TOTAL_STAGES }, (_, i) => {
    if (i < session.results.length) {
      return session.results[i] ? "✅" : "❌";
    }
    if (i === stageIdx) return "🔥";
    return "⬜";
  }).join(" ");

  const historyLines =
    session.logs.length > 0 ? `\n\n📜 **บันทึกหม้อปรุงยา:**\n${session.logs.join("\n")}` : "";

  const embed = new EmbedBuilder()
    .setTitle(`🧪 กำลังปรุงยา — ด่านที่ ${stageIdx + 1}/${TOTAL_STAGES}`)
    .setDescription(
      `🎯 **สูตรที่สุ่มได้:** ${session.potion.emoji} **${item.name}** *(ถ้าสำเร็จรับ **×${BREW_YIELD} ขวด**!)*\n` +
        `📊 **ความคืบหน้า:** ${progressDots} *(ผ่านแล้ว ${session.correctCount}/${stageIdx})*\n` +
        `⏱️ **เวลาตัดสินใจ:** หมดเวลา <t:${deadlineUnix}:R>\n\n` +
        `${stage.prompt}${historyLines}`
    )
    .setColor(0xf39c12)
    .setFooter({ text: "เลือกคำตอบที่ถูกต้องให้ทันก่อนหม้อจะไหม้!" });

  const labels = ["A", "B", "C", "D"];
  const row1 = new ActionRowBuilder();
  const row2 = new ActionRowBuilder();

  stage.choices.forEach((choice, idx) => {
    const btn = new ButtonBuilder()
      .setCustomId(`potion:ans:${session.id}:${stageIdx}:${idx}`)
      .setLabel(`${labels[idx]}. ${choice.label}`.slice(0, 80))
      .setStyle(ButtonStyle.Primary);
    if (idx < 2) row1.addComponents(btn);
    else row2.addComponents(btn);
  });

  return { embeds: [embed], components: [row1, row2] };
}

function clearSessionTimer(session) {
  if (session?.timer) {
    clearTimeout(session.timer);
    session.timer = null;
  }
}

async function finalizeBrewSession(session, interaction, { timedOut = false } = {}) {
  clearSessionTimer(session);
  if (session.finished) return;
  session.finished = true;
  activeBrews.delete(session.userId);

  const item = SHOP_ITEMS[session.potion.key];
  let succeeded = false;
  let resultGrade = "fail"; // "perfect" | "good" | "fail" | "timeout"

  if (timedOut) {
    succeeded = false;
    resultGrade = "timeout";
  } else if (session.correctCount >= TOTAL_STAGES) {
    succeeded = true;
    resultGrade = "perfect";
  } else if (session.correctCount === 2) {
    succeeded = Math.random() < 0.7;
    resultGrade = succeeded ? "good" : "fail";
  } else {
    succeeded = false;
    resultGrade = "fail";
  }

  const eco = loadEconomy();
  const ecoUser = getEconomyUser(eco, session.userId);
  const stats = ensurePotionsStats(ecoUser);
  stats.attempted += 1;

  let newQty = ecoUser.inventory?.[session.potion.key] || 0;
  if (succeeded) {
    ecoUser.inventory[session.potion.key] = newQty + BREW_YIELD;
    newQty = ecoUser.inventory[session.potion.key];
    stats.succeeded += 1;
    stats.totalBottles += BREW_YIELD;
  }
  saveEconomy(eco);

  const progressDots = Array.from({ length: TOTAL_STAGES }, (_, i) =>
    session.results[i] ? "✅" : "❌"
  ).join(" ");

  let title = "";
  let headline = "";
  let color = 0xe74c3c;

  if (resultGrade === "perfect") {
    title = `🌟 ปรุงยาสมบูรณ์แบบ!! (3/3 ด่าน)`;
    headline =
      `✨ ศาสตราจารย์สเนปพยักหน้าอย่างหาดูได้ยาก! น้ำยาเปล่งประกายไร้ที่ติ!\n` +
      `🎁 **ได้รับ:** ${session.potion.emoji} **${item.name} ×${BREW_YIELD} ขวด** *(มูลค่าร้าน ${fmt(item.price * BREW_YIELD)} G)*\n` +
      `🎒 **ในกระเป๋าตอนนี้:** **×${fmt(newQty)} ขวด**`;
    color = 0x2ecc71;
  } else if (resultGrade === "good") {
    title = `🧪 ปรุงยาสำเร็จ! (2/3 ด่าน — โชคดีติด 70%)`;
    headline =
      `🫧 แม้จะพลาดเล็กน้อยกลางทาง แต่น้ำยายังเซตตัวได้ทันก่อนหม้อจะไหม้!\n` +
      `🎁 **ได้รับ:** ${session.potion.emoji} **${item.name} ×${BREW_YIELD} ขวด** *(มูลค่าร้าน ${fmt(item.price * BREW_YIELD)} G)*\n` +
      `🎒 **ในกระเป๋าตอนนี้:** **×${fmt(newQty)} ขวด**`;
    color = 0x1abc9c;
  } else if (resultGrade === "timeout") {
    title = `⏰ หมดเวลา! หม้อปรุงยาไหม้เกรียม!!`;
    headline =
      `🔥 คุณปล่อยหม้อทิ้งไว้เกิน ${Math.round(STAGE_TIMEOUT_MS / 1000)} วินาทีจนน้ำยา **${session.potion.emoji} ${item.name}** เดือดแห้งติดก้นหม้อ!\n` +
      `💨 *เสียค่าวัตถุดิบ ${fmt(BREW_COST)} G และ ⚡${BREW_STAMINA} สเตมิน่าไปฟรีๆ*`;
    color = 0x95a5a6;
  } else {
    title = `💥 หม้อปรุงยาระเบิดควันโขมง!! (${session.correctCount}/${TOTAL_STAGES} ด่าน)`;
    headline =
      `💨 **ตู้ม!!** ควันสีเขียวคลุ้งเต็มห้องใต้ดิน น้ำยา **${session.potion.emoji} ${item.name}** พังไม่เป็นท่า!\n` +
      `😒 *สเนปพูดเสียงเย็นชา: "น่าสมเพช... เสียวัตถุดิบ ${fmt(BREW_COST)} G ไปเปล่าๆ ไปอ่านตำราใหม่ซะ!"*`;
    color = 0xe74c3c;
  }

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(
      `${headline}\n\n` +
        `📊 **ผลแต่ละด่าน:** ${progressDots}\n` +
        `${session.logs.join("\n")}`
    )
    .setColor(color)
    .setFooter({
      text: `คูลดาวน์รอบถัดไป ${Math.round(BREW_COOLDOWN_MS / 60000)} นาที • เงินคงเหลือ ${fmt(ecoUser.galleons)} G`,
    });

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("potion:start")
      .setLabel(`ปรุงรอบถัดไป (${fmt(BREW_COST)} G)`)
      .setEmoji("🧪")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("potion:bag")
      .setLabel("ดูกระเป๋ายา")
      .setEmoji("🎒")
      .setStyle(ButtonStyle.Secondary)
  );

  const finalPayload = { embeds: [embed], components: [actionRow] };

  if (interaction) {
    await interaction.update(finalPayload).catch(async () => {
      await session.originInteraction?.editReply(finalPayload).catch(() => {});
    });
  } else {
    await session.originInteraction?.editReply(finalPayload).catch(() => {});
  }

  // ประกาศสั้นๆ ในห้องปรุงยา
  const channel = interaction?.channel || session.channel;
  if (channel) {
    const publicMsg = succeeded
      ? resultGrade === "perfect"
        ? `🧪✨ **ปรุงสมบูรณ์แบบ!!** <@${session.userId}> ปรุง ${session.potion.emoji} **${item.name} ×${BREW_YIELD} ขวด** สำเร็จ *(3/3 ด่าน)*!`
        : `🧪 <@${session.userId}> ปรุง ${session.potion.emoji} **${item.name} ×${BREW_YIELD} ขวด** สำเร็จ!`
      : `💥💨 หม้อปรุงยาของ <@${session.userId}> ระเบิดควันโขมงกลางห้อง! *(ปรุง ${session.potion.emoji} ${item.name} พลาด)*`;
    await channel.send(publicMsg).catch(() => {});
    if (onPotionPublicEvent) onPotionPublicEvent(session.channelId);
  }
}

function scheduleStageTimeout(session) {
  clearSessionTimer(session);
  session.stageDeadline = Date.now() + STAGE_TIMEOUT_MS;
  session.timer = setTimeout(() => {
    if (session.finished) return;
    session.logs.push(
      `❌ ด่าน ${session.stageIndex + 1}: หมดเวลา! หม้อเดือดไหม้คาเตา`
    );
    while (session.results.length < TOTAL_STAGES) {
      session.results.push(false);
    }
    finalizeBrewSession(session, null, { timedOut: true }).catch(() => {});
  }, STAGE_TIMEOUT_MS);
  if (session.timer.unref) session.timer.unref();
}

// ===== คำสั่งพิมพ์ !ปรุงยา =====
async function handlePotionCommand(message) {
  return message.reply(buildPotionsPanelPayload());
}

// ===== จัดการปุ่มกดทั้งหมดของห้องปรุงยา =====
async function handlePotionInteraction(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith("potion:")) {
    return false;
  }

  const parts = interaction.customId.split(":");
  const action = parts[1];
  const userId = interaction.user.id;

  const replyOrUpdateEphemeral = async (payload) => {
    const isEphemeralMsg = interaction.message?.flags?.has(
      MessageFlags.Ephemeral
    );
    if (isEphemeralMsg) {
      await interaction.update(payload);
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
  };

  if (action === "book") {
    await replyOrUpdateEphemeral(buildRecipeBookView());
    return true;
  }

  if (action === "bag") {
    await replyOrUpdateEphemeral(buildPotionBagView(userId));
    return true;
  }

  if (action === "start") {
    // เช็คว่ากำลังปรุงคาอยู่ไหม
    if (activeBrews.has(userId)) {
      await interaction.reply({
        content: "🧪 คุณกำลังปรุงยาอยู่หม้อนึงแล้วเพื่อน! รีบทำให้จบก่อนเดี๋ยวหม้อไหม้!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // เช็คคูลดาวน์
    const now = Date.now();
    const readyAt = brewCooldowns.get(userId) || 0;
    if (readyAt > now) {
      await interaction.reply({
        content: `⏳ หม้อปรุงยายังร้อนจัดอยู่เลย! รอให้หม้อเย็นอีก **${formatWait(readyAt - now)}** นะเพื่อน`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // เช็คเงินค่าวัตถุดิบ
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);
    if (ecoUser.galleons < BREW_COST) {
      await interaction.reply({
        content: `💸 เงินไม่พอซื้อวัตถุดิบปรุงยา! ต้องใช้ **${fmt(BREW_COST)} G** *(คุณมี ${fmt(ecoUser.galleons)} G)*`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // เช็คสเตมิน่า
    const stCheck = checkEnergyEnough(userId, BREW_STAMINA);
    if (!stCheck.ok) {
      await interaction.reply({
        ...buildLowEnergyPayload(stCheck, "ปรุงยา"),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // หักค่าวัตถุดิบ + สเตมิน่า + ตั้งคูลดาวน์
    const stRes = consumeEnergy(userId, BREW_STAMINA);
    if (!stRes.ok) {
      await interaction.reply({
        ...buildLowEnergyPayload(stRes, "ปรุงยา"),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const ecoPay = loadEconomy();
    const payUser = getEconomyUser(ecoPay, userId);
    payUser.galleons = Math.max(0, payUser.galleons - BREW_COST);
    saveEconomy(ecoPay);

    brewCooldowns.set(userId, Date.now() + BREW_COOLDOWN_MS);

    const potion = pickRandomPotion();
    const stages = generateBrewStages(potion);
    const session = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      userId,
      channelId: interaction.channelId,
      channel: interaction.channel,
      originInteraction: interaction,
      potion,
      stages,
      stageIndex: 0,
      correctCount: 0,
      results: [],
      logs: [],
      stageDeadline: 0,
      timer: null,
      finished: false,
    };

    activeBrews.set(userId, session);
    scheduleStageTimeout(session);

    await replyOrUpdateEphemeral(buildStageView(session));
    return true;
  }

  if (action === "ans") {
    const sessionId = parts[2];
    const stageIdx = Number(parts[3]);
    const choiceIdx = Number(parts[4]);

    const session = activeBrews.get(userId);
    if (!session || session.id !== sessionId || session.finished) {
      await interaction.reply({
        content: "⏰ หม้อปรุงยารอบนี้จบไปแล้วเพื่อน กด **🧪 สุ่มปรุงยา** เพื่อเริ่มหม้อใหม่ได้เลย!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (stageIdx !== session.stageIndex) {
      await interaction.deferUpdate().catch(() => {});
      return true;
    }

    const stage = session.stages[stageIdx];
    const choice = stage?.choices?.[choiceIdx];
    if (!choice) return true;

    clearSessionTimer(session);
    session.originInteraction = interaction;

    if (choice.isCorrect) {
      session.correctCount += 1;
      session.results.push(true);
      session.logs.push(`✅ ด่าน ${stageIdx + 1}: ถูกต้อง! (*${choice.label}*)`);
    } else {
      session.results.push(false);
      const rightAnswer = stage.choices.find((c) => c.isCorrect)?.label || "";
      session.logs.push(
        `❌ ด่าน ${stageIdx + 1}: พลาด! *(ที่ถูกคือ: ${rightAnswer})*`
      );
    }

    session.stageIndex += 1;

    if (session.stageIndex >= TOTAL_STAGES) {
      await finalizeBrewSession(session, interaction, { timedOut: false });
      return true;
    }

    scheduleStageTimeout(session);
    await interaction.update(buildStageView(session));
    return true;
  }

  return false;
}

function cleanupPotionsOnShutdown() {
  for (const session of activeBrews.values()) {
    clearSessionTimer(session);
    session.finished = true;
  }
  activeBrews.clear();
}

module.exports = {
  BREW_COST,
  BREW_STAMINA,
  BREW_YIELD,
  BREW_COOLDOWN_MS,
  POTION_POOL,
  POTION_MAP,
  isPotionCommand,
  buildPotionsPanelPayload,
  handlePotionCommand,
  handlePotionInteraction,
  setOnPotionPublicEvent,
  cleanupPotionsOnShutdown,
};
