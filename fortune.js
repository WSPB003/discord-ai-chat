const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  UserSelectMenuBuilder,
} = require("discord.js");
const { loadEconomy, saveEconomy, getEconomyUser } = require("./storage");
const { restoreEnergy } = require("./stamina");

const ASSETS_DIR = path.join(__dirname, "assets");
const FORTUNE_BANNER_FILE = path.join(ASSETS_DIR, "fortune-banner.png");
const FORTUNE_BANNER_NAME = "fortune-banner.png";

const MINI_COOLDOWN_MS = 60 * 1000; // คูลดาวน์จับไพ่/เซียมซี/สมพงษ์ 1 นาที
const miniCooldowns = new Map(); // `${userId}:${kind}` -> readyAtMs
let onFortunePublicEvent = null;

function setOnFortunePublicEvent(cb) {
  onFortunePublicEvent = typeof cb === "function" ? cb : null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickOne(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function getBangkokDateKey(now = Date.now()) {
  const bkk = new Date(now + 7 * 60 * 60 * 1000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, "0");
  const d = String(bkk.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatWait(ms) {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return `${s} วินาที`;
}

// ===== ระดับดวงประจำวัน 5 ระดับ =====
const DAILY_TIERS = [
  {
    key: "S+",
    weight: 12,
    emoji: "🌟",
    label: "ดวงมหาเทพ S+ (เฟลิกซ์ เฟลิซิสเข้าสิง!)",
    color: 0xf1c40f,
    goldReward: 500,
    staminaReward: 30,
    itemReward: null,
    summary: "วันนี้ทำอะไรก็ขึ้น! เปิดกล่องสุ่ม ตีบวก ลงดัน หรือเล่นคาสิโนมีลุ้นแตกยับ!",
  },
  {
    key: "A",
    weight: 26,
    emoji: "✨",
    label: "ดวงพุ่งแรง A (ดาวพฤหัสส่องแสง)",
    color: 0x2ecc71,
    goldReward: 250,
    staminaReward: 15,
    itemReward: null,
    summary: "พลังเวทไหลลื่นเป็นพิเศษ มีเกณฑ์ได้ลาภลอยและเจอข่าวดีแบบไม่ทันตั้งตัว!",
  },
  {
    key: "B",
    weight: 34,
    emoji: "🌤️",
    label: "ดวงปานกลาง B (สงบราบรื่น)",
    color: 0x3498db,
    goldReward: 100,
    staminaReward: 0,
    itemReward: null,
    summary: "เรื่อยๆ มาเรียงๆ ไม่หวือหวาแต่ปลอดภัย เน้นฟาร์มเก็บเงินชัวร์ๆ จะปังกว่า!",
  },
  {
    key: "C",
    weight: 18,
    emoji: "🌧️",
    label: "ดวงแอบซวย C (เมฆหมอกบังลูกแก้ว)",
    color: 0x95a5a6,
    goldReward: 0,
    staminaReward: 10,
    itemReward: null,
    summary: "ระวังมือลั่น! อย่าเพิ่งเทหมดหน้าตักในคาสิโนหรือไปปล้นคนดวงแข็งกว่าเด็ดขาด!",
  },
  {
    key: "GRIM",
    weight: 10,
    emoji: "💀",
    label: "เจอหมาดำกริม!! (The Grim!)",
    color: 0x8e44ad,
    goldReward: 0,
    staminaReward: 0,
    itemReward: "choc_frog",
    summary: "ศาสตราจารย์ทรีลอว์นีย์กรี๊ดลั่นห้อง! ใบชาเป็นรูปหมาดำกริม — วันนี้ฝากเงินเข้าธนาคารด่วน! (แต่แถม 🍫 ช็อกโกแลตกบปลอบขวัญ 1 ชิ้น!)",
  },
];

const LUCKY_COLORS = [
  "💛 สีทองคำกริฟฟินดอร์",
  "💚 สีเขียวมรกตสลิธีริน",
  "💙 สีน้ำเงินไพลินเรเวนคลอ",
  "🧡 สีอำพันฮัฟเฟิลพัฟ",
  "💜 สีม่วงอเมทิสต์ต้องห้าม",
  "❤️ สีแดงทับทิมศิลาอาถรรพ์",
  "🤍 สีเงินขนยูนิคอร์น",
  "🖤 สีดำผ้าคลุมล่องหน",
];

const LUCKY_CHARMS = [
  "🪙 เหรียญเกลเลียนก้นกระเป๋า",
  "🪶 ขนนกฟีนิกซ์นำโชค",
  "🍀 น้ำยาเฟลิกซ์ เฟลิซิสพกติดตัว",
  "🔮 ลูกแก้วเตือนความจำ",
  "🦉 ขนนกฮูกสีเงิน",
  "⏳ นาฬิกาย้อนเวลา",
  "💎 หินควอตซ์เหมืองแร่",
  "🍫 ช็อกโกแลตกบการ์ดดัมเบิลดอร์",
];

const MONEY_FORTUNES = [
  "เงินทองไหลมาเทมา ระวังเพื่อนจ้องมายืมตังค์หรือแอบล้วงกระเป๋า!",
  "มีเกณฑ์รับทรัพย์ก้อนโตจากงานหรือดันเจี้ยน แต่ได้มาแล้วรีบฝากธนาคาร!",
  "รายจ่ายจุกจิกเยอะ อย่าเผลอกดเปิดกล่องสุ่มเพลินจนหมดตัว!",
  "ดวงโชคลาภมาแรงในรอบดึก ลองเสี่ยงเบาๆ พอหอมปากหอมคอจะปังมาก!",
  "เก็บเงินเก่งขึ้น วันนี้เหมาะแก่การขุดแร่และเก็บผลผลิตสัตว์เลี้ยงแบบชิลๆ",
  "มีคนแอบจะแจกอั่งเปาหรือเปย์ของให้ รอจ้องห้องให้ดีๆ ล่ะ!",
];

const WORK_FORTUNES = [
  "ลุยดันเจี้ยนหรือทำงานวันนี้มือขึ้นเป็นพิเศษ คริติคอลออกบ่อย!",
  "มีเพื่อนร่วมตี้ดีคอยแบก ถ้าชวนแก๊งไปลงดันหรือปล้นจะราบรื่นมาก",
  "งานหนักหน่อยแต่ผลตอบแทนคุ้มเหนื่อย อย่าลืมเช็คสเตมิน่าก่อนลุย!",
  "ระวังใจร้อนกดพลาดในมินิเกม ตั้งสติอ่านโจทย์ดีๆ แล้วจะผ่านฉลุย",
  "ไอเดียบรรเจิด ศาสตราจารย์ชมไม่ขาดปาก เหมาะกับการลงเรียนสอบคาถาใหม่!",
];

const LOVE_FORTUNES = [
  "เสน่ห์แรงแบบไม่รู้ตัว มีคนแอบส่องโปรไฟล์หรือรอทักแชตอยู่!",
  "คนมีคู่หวานฉ่ำจนเพื่อนในดิสอิจฉา คนโสดมีเกณฑ์ได้คุยถูกคอกับคนใกล้ตัว",
  "ช่วงนี้คุยกับใครให้ใจเย็นๆ อย่าเพิ่งช็อตฟีลเขาแรงเกินไปเดี๋ยวเขางอน!",
  "เพื่อนสนิทคิดไม่ซื่อ? ลองกดดูดวงสมพงษ์กับคนที่แอบเล็งดูสิ!",
  "ความรักเรื่อยๆ สบายใจ ไม่ดราม่า อยู่คนเดียวก็แฮปปี้ อยู่กับเพื่อนก็เฮฮา",
  "มีเกณฑ์โดนป้ายยาหรือโดนชวนเล่นเกมยาวๆ กับคนพิเศษทั้งคืน!",
];

// ===== ไพ่ทาโรต์ 22 ใบ (Major Arcana ธีมฮอกวอตส์ — Upright & Reversed) =====
const TAROT_DECK = [
  { num: "0", name: "The Fool (นักเดินทางผู้กล้า)", up: "การเริ่มต้นใหม่สุดตื่นเต้น! กล้าลองสิ่งใหม่แล้วโชคจะเข้าข้างแบบคาดไม่ถึง", rev: "ระวังความประมาทหรือตัดสินใจไวเกินไป ลองคิดทบทวนอีกนิดก่อนลงมือ" },
  { num: "I", name: "The Magician (จอมเวทผู้เนรมิต)", up: "พลังและโอกาสอยู่ในมือคุณครบแล้ว! ลงมือตอนนี้สำเร็จดังใจหวังแน่นอน", rev: "ยังดึงศักยภาพออกมาไม่สุด หรือมีเรื่องกั๊กไว้ ลองโฟกัสทีละอย่าง" },
  { num: "II", name: "The High Priestess (นักพยากรณ์จันทรา)", up: "ลางสังหรณ์วันนี้แม่นมาก! เชื่อสัญชาตญาณแรกของตัวเองแล้วจะรอดทุกด่าน", rev: "มีความลับบางอย่างที่ยังไม่เปิดเผย อย่าเพิ่งเชื่อคำพูดใครง่ายๆ" },
  { num: "III", name: "The Empress (จักรพรรดินีแห่งความอุดมสมบูรณ์)", up: "อุดมสมบูรณ์ทั้งเงินทองและความรัก มีคนเอ็นดูคอยช่วยเหลือไม่ขาด", rev: "ช่วงนี้อย่าตามใจตัวเองจนเปย์เพลิน หันกลับมาดูแลตัวเองบ้างนะ" },
  { num: "IV", name: "The Emperor (จักรพรรดิผู้คุมเกม)", up: "มั่นคง แข็งแกร่ง คุณคือคนที่คุมสถานการณ์ทั้งหมดไว้ได้อยู่หมัด!", rev: "ระวังความดื้อรั้นหรือตึงเครียดเกินไป ลองผ่อนปรนบ้างจะดีขึ้น" },
  { num: "V", name: "The Hierophant (อาจารย์ใหญ่ผู้ทรงปัญญา)", up: "มีผู้ใหญ่หรือเพื่อนเก่งๆ คอยชี้แนะ ทำตามแผนอย่างเป็นขั้นเป็นตอนแล้วปัง!", rev: "ถึงเวลาแหกกฎเดิมๆ ลองวิธีใหม่นอกกรอบดูบ้างอาจเจอทางลัด!" },
  { num: "VI", name: "The Lovers (คู่แห่งโชคชะตา)", up: "เคมีเข้ากันสุดๆ! มีเกณฑ์สมหวังเรื่องความรักหรือได้พาร์ทเนอร์คู่ใจ", rev: "กำลังลังเลตัดสินใจเลือกทางแยก ถามใจตัวเองดีๆ ว่าต้องการอะไรกันแน่" },
  { num: "VII", name: "The Chariot (ราชรถแห่งชัยชนะ)", up: "พุ่งชนเป้าหมายแล้วชนะขาด! ไม่ว่าอุปสรรคไหนก็ขวางคุณไม่อยู่", rev: "เร่งเครื่องแรงไปหน่อยจนคุมทิศลำบาก ผ่อนคันเร่งตั้งหลักสักครู่" },
  { num: "VIII", name: "Strength (พลังแห่งราชสีห์กริฟฟินดอร์)", up: "ใจนิ่งสยบทุกปัญหา! ความอดทนและความอ่อนโยนจะทำให้คุณชนะใจทุกคน", rev: "แอบเหนื่อยล้าหรือหมดไฟเบาๆ พักเติมพลังแล้วค่อยกลับมาลุยใหม่" },
  { num: "IX", name: "The Hermit (ผู้แสวงหาแสงตะเกียง)", up: "ได้คำตอบที่ตามหาจากการอยู่กับตัวเองเงียบๆ ช่วงนี้เหมาะกับการวางแผนลับ", rev: "อย่าเก็บตัวเงียบคนเดียวนานเกินไป ออกมาคุยเล่นกับเพื่อนบ้าง!" },
  { num: "X", name: "Wheel of Fortune (กงล้อแห่งโชคชะตา)", up: "ดวงพลิกขาขึ้นแบบฉับพลัน!! โชคลาภและจังหวะทองกำลังหมุนมาหาคุณ!", rev: "จังหวะชีวิตแอบเหวี่ยงขึ้นลง อย่าเพิ่งเสี่ยงหนัก รอจังหวะนิ่งก่อน" },
  { num: "XI", name: "Justice (ตราชั่งแห่งความยุติธรรม)", up: "ทำดีได้ดี ทุ่มเทเท่าไหร่ได้คืนเต็มเม็ดเต็มหน่วย ยุติธรรมและชัดเจน", rev: "ระวังความลำเอียงหรือตัดสินเรื่องบางอย่างเร็วเกินไป เช็กข้อมูลให้ครบ" },
  { num: "XII", name: "The Hanged Man (มุมมองกลับหัว)", up: "ลองมองปัญหาจากมุมใหม่แล้วจะเจอทางออกเจ๋งๆ ที่คนอื่นมองข้าม!", rev: "อย่ามัวลังเลติดหล่มอยู่กับที่ ถึงเวลาขยับตัวเปลี่ยนแปลงได้แล้ว" },
  { num: "XIII", name: "Death (การผลัดใบสู่ร่างใหม่)", up: "จบเรื่องเก่าที่ถ่วงชีวิต เพื่อเปิดประตูรับสิ่งใหม่ที่ดีกว่าเดิมหลายเท่า!", rev: "ยังยึดติดกับอดีตหรือเรื่องเดิมๆ ปล่อยวางแล้วชีวิตจะเบาขึ้นเยอะ" },
  { num: "XIV", name: "Temperance (นักปรุงยาแห่งความสมดุล)", up: "ทุกอย่างลงตัวพอดีเป๊ะ! ผสมผสานงาน-เงิน-พักผ่อนได้อย่างกลมกลืน", rev: "ชีวิตแอบเอียงสุดโต่งไปด้านใดด้านหนึ่ง ปรับบาลานซ์ด่วน!" },
  { num: "XV", name: "The Devil (สิ่งยั่วยวนแห่งตรอกน็อกเทิร์น)", up: "เสน่ห์ดึงดูดแรงมาก แต่อย่าเผลอติดกับดักกิเลสหรือทุ่มหมดตัวในคาสิโน!", rev: "หลุดพ้นจากความกังวลหรือนิสัยเดิมๆ ที่ผูกมัดคุณไว้ได้แล้ว!" },
  { num: "XVI", name: "The Tower (หอคอยสายฟ้าฟาด)", up: "เกิดเรื่องเซอร์ไพรส์พลิกผันกะทันหัน! พังของเก่าเพื่อสร้างใหม่ให้แกร่งกว่าเดิม", rev: "เกือบโดนพายุใหญ่แต่รอดหวุดหวิด! เตรียมแผนสำรองไว้แล้วจะปลอดภัย" },
  { num: "XVII", name: "The Star (แสงดาวแห่งความหวัง)", up: "พรสวรรค์และความหวังเปล่งประกาย! สิ่งที่อธิษฐานไว้กำลังเข้าใกล้ความจริง!", rev: "อย่าเพิ่งหมดกำลังใจ แสงสว่างอยู่ใกล้แค่เอื้อม เชื่อมั่นในตัวเองเข้าไว้" },
  { num: "XVIII", name: "The Moon (จันทราลึกลับ)", up: "จินตนาการพุ่งพล่าน มีเรื่องลึกลับน่าค้นหา แต่อย่าคิดมากไปเองล่วงหน้า", rev: "หมอกความสับสนกำลังจางลง ความจริงที่สงสัยจะค่อยๆ กระจ่างชัด" },
  { num: "XIX", name: "The Sun (สุริยันแห่งความสำเร็จ)", up: "ปังที่สุดในสำรับ!! ความสุข ความสำเร็จ ชัยชนะ และความสดใสเต็มร้อย!", rev: "ความสำเร็จมาถึงแน่แต่อาจดีเลย์นิดหน่อย อย่าเพิ่งนอยด์ไปก่อน" },
  { num: "XX", name: "Judgement (เสียงแตรปลุกพลัง)", up: "ได้รับข่าวดีหรือผลลัพธ์ที่รอคอยมานาน เป็นจุดเปลี่ยนสำคัญในทางที่ดี!", rev: "อย่าโทษตัวเองเรื่องเก่าๆ ให้อภัยตัวเองแล้วเดินหน้าต่อได้เลย" },
  { num: "XXI", name: "The World (จักรวาลสมบูรณ์แบบ)", up: "ปิดจ็อบอย่างสวยงามสมบูรณ์แบบ! ทุกอย่างที่ตั้งใจไว้บรรลุเป้าหมายครบถ้วน!", rev: "เหลืออีกแค่นิดเดียวก็จะถึงเส้นชัยแล้ว เก็บรายละเอียดสุดท้ายให้ครบ!" },
];

// ===== เซียมซีฮอกวอตส์ 28 ใบ =====
const ESIIMSI_STICKS = [
  { num: 1, grade: "🌟 ดีเยี่ยม", poem: "ใบที่หนึ่งเปรียบดั่งฟีนิกซ์เหินฟ้า ทำสิ่งใดไร้ผู้ต้านพานพบแต่ลาภใหญ่ เงินทองไหลเข้ามิขาดสาย!" },
  { num: 2, grade: "✨ ดีมาก", poem: "ใบที่สองดั่งแสงจันทร์ส่องตรอกไดแอกอน มีมิตรแท้คอยหนุนหลัง ความรักเบ่งบานน่าอิจฉา" },
  { num: 3, grade: "🌤️ ปานกลาง", poem: "ใบที่สามพายเรือตามน้ำอย่าเพิ่งรีบร้อน ค่อยเป็นค่อยไปจะได้ผลดีกว่าใจร้อนวู่วาม" },
  { num: 4, grade: "✨ ดี", poem: "ใบที่สี่ขยันขุดย่อมเจอทับทิมเม็ดงาม น้ำพักน้ำแรงวันนี้จะออกดอกออกผลในไม่ช้า" },
  { num: 5, grade: "🌧️ ระวัง", poem: "ใบที่ห้าระวังคำพูดและการพนัน อย่าทุ่มจนหมดหน้าตัก เก็บเงินไว้ในธนาคารจะปลอดภัย" },
  { num: 6, grade: "🌟 ดีเยี่ยม", poem: "ใบที่หกโชคใหญ่หล่นทับแบบไม่ทันตั้งตัว ของหายจะได้คืน คนที่รอจะทักมาหา!" },
  { num: 7, grade: "✨ ดีมาก", poem: "ใบที่เจ็ดเลขมงคลเวทมนตร์ มีเกณฑ์ชนะศึกประลองและผ่านด่านยากได้ฉลุย" },
  { num: 8, grade: "🌟 ดีเยี่ยม", poem: "ใบที่แปดทรัพย์สินพอกพูนไม่รู้จบ ดวงเปิดรับทรัพย์ทุกทิศ คิดการใหญ่สำเร็จดั่งหมาย!" },
  { num: 9, grade: "✨ ดีมาก", poem: "ใบที่เก้าก้าวหน้าไม่หยุดยั้ง เรื่องที่ติดขัดมานานจะคลี่คลายด้วยมือของผู้หวังดี" },
  { num: 10, grade: "🌤️ ปานกลาง", poem: "ใบที่สิบสงบสุขร่มเย็น แม้ไม่หวือหวาแต่ไร้เคราะห์ภัย มีเวลาพักผ่อนสบายใจ" },
  { num: 11, grade: "✨ ดี", poem: "ใบที่สิบเอ็ดมีเสน่ห์ต่อคนรอบข้าง เจรจาเรื่องใดคนก็เมตตาเอ็นดู" },
  { num: 12, grade: "🌧️ ระวัง", poem: "ใบที่สิบสองระวังคนมือไวจ้องฉวยโอกาส เก็บของมีค่าให้มิดชิดแล้วจะแคล้วคลาด" },
  { num: 13, grade: "🌧️ ระวัง", poem: "ใบที่สิบสามเจอเมฆครึ้มชั่วคราว อย่าฝืนดวงในวันนี้ พักเติมพลังแล้วพรุ่งนี้จะพลิกกลับมาปัง!" },
  { num: 14, grade: "✨ ดี", poem: "ใบที่สิบสี่ได้ข่าวดีจากแดนไกล หรือได้ของขวัญถูกใจจากเพื่อนร่วมบ้าน" },
  { num: 15, grade: "🌟 ดีเยี่ยม", poem: "ใบที่สิบห้าพระจันทร์เต็มดวงส่องโชค ความรักสมหวัง การเงินลื่นไหล ไร้เรื่องกวนใจ!" },
  { num: 16, grade: "🌤️ ปานกลาง", poem: "ใบที่สิบหกทางสองแพร่งให้ใช้สติ อย่าตัดสินใจตามอารมณ์แล้วจะเลือกถูกทาง" },
  { num: 17, grade: "✨ ดีมาก", poem: "ใบที่สิบเจ็ดมังกรตื่นจากนิทรา พลังเต็มเปี่ยม ลุยงานหรือสู้บอสวันนี้ได้รางวัลคุ้มค่า!" },
  { num: 18, grade: "✨ ดี", poem: "ใบที่สิบแปดมิตรภาพนำพาโชคลาภ ไปกันเป็นกลุ่มจะเฮงกว่าลุยเดี่ยว" },
  { num: 19, grade: "🌟 ดีเยี่ยม", poem: "ใบที่สิบเก้าดาวนำโชคโคจรตรงตัว! อธิษฐานสิ่งใดไว้เตรียมตัวเฮได้เลย!" },
  { num: 20, grade: "🌤️ ปานกลาง", poem: "ใบที่ยี่สิบเหนื่อยหน่อยแต่ไม่เสียเปล่า อดทนอีกนิดจะเห็นแสงสว่างที่ปลายอุโมงค์" },
  { num: 21, grade: "✨ ดีมาก", poem: "ใบที่ยี่สิบเอ็ดชัยชนะอยู่แค่เอื้อม ความพยายามที่สั่งสมมาจะตอบแทนอย่างงดงาม" },
  { num: 22, grade: "🌧️ ระวัง", poem: "ใบที่ยี่สิบสองอย่าเชื่อข่าวลือหรือคำยั่วยุ ตั้งมั่นในแผนของตัวเองแล้วจะไม่พลาดท่า" },
  { num: 23, grade: "✨ ดี", poem: "ใบที่ยี่สิบสามดวงอุปถัมภ์เด่น มีคนยื่นมือช่วยในจังหวะคับขันพอดีเป๊ะ" },
  { num: 24, grade: "🌟 ดีเยี่ยม", poem: "ใบที่ยี่สิบสี่เปิดหีบเจอทองคำแท้! เป็นวันแห่งความเฮงทั้งการเงินและมิตรภาพ!" },
  { num: 25, grade: "🌤️ ปานกลาง", poem: "ใบที่ยี่สิบห้ารักษามาตรฐานเดิมไว้ให้ดี อย่าเพิ่งเสี่ยงของใหญ่เกินตัว" },
  { num: 26, grade: "✨ ดีมาก", poem: "ใบที่ยี่สิบหกหัวใจพองโต มีโมเมนต์น่ารักๆ ให้ยิ้มได้ทั้งวัน เงินทองก็คล่องมือ" },
  { num: 27, grade: "🌧️ ระวัง", poem: "ใบที่ยี่สิบเจ็ดระวังของตกหล่นหรือหลงลืม เช็คความพร้อมก่อนกดปุ่มทุกครั้งนะ!" },
  { num: 28, grade: "🌟 ดีเยี่ยม", poem: "ใบที่ยี่สิบแปดยอดเซียมซีแห่งฮอกวอตส์! ฟ้าเปิดทางให้ครบทุกด้าน เฮงยืนหนึ่งของวัน!!" },
];

function rollDailyTier() {
  const total = DAILY_TIERS.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  for (const t of DAILY_TIERS) {
    r -= t.weight;
    if (r <= 0) return t;
  }
  return DAILY_TIERS[2];
}

function hashPairDailyScore(idA, idB, dateKey) {
  const pair = [String(idA), String(idB)].sort().join(":");
  const str = `${pair}:${dateKey}:hogwarts-love`;
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 101; // 0 - 100
}

function makeHeartBar(pct) {
  const filled = Math.round(pct / 10);
  return "💖".repeat(filled) + "🖤".repeat(10 - filled);
}

function describeLoveMatch(pct) {
  if (pct >= 90) {
    return {
      title: "💘 เนื้อคู่พรหมลิขิตแห่งฮอกวอตส์!!",
      desc: "ระดับน้ำยาลุ่มหลงอะมอร์เทนเทียยังสู้ไม่ได้! มองตาก็รู้ใจ ชงคู่กันทั้งเซิร์ฟแน่นอน!",
      color: 0xff4d88,
    };
  }
  if (pct >= 75) {
    return {
      title: "💕 คู่หวานเคมีตรงกันสุดๆ!",
      desc: "คุยกันถูกคอ อยู่ด้วยกันแล้วมีแต่รอยยิ้ม มีลุ้นพัฒนาความสัมพันธ์แบบพุ่งกระฉูด!",
      color: 0xe84393,
    };
  }
  if (pct >= 55) {
    return {
      title: "💗 เพื่อนซี้มีใจ (แอบหวั่นไหว)",
      desc: "เข้าขากันได้ดีมาก! ลองชวนกันไปลงดันเจี้ยนหรือปล้นด้วยกันบ่อยๆ เดี๋ยวเปอร์เซ็นต์พุ่ง!",
      color: 0xfd79a8,
    };
  }
  if (pct >= 35) {
    return {
      title: "🤝 คู่กัดสายฮา (ตีกันแต่รักกัน)",
      desc: "ชอบแซวชอบปั่นกันไปมา แต่เวลาอีกฝ่ายลำบากก็ยังแอบเป็นห่วงอยู่นะ!",
      color: 0xf39c12,
    };
  }
  return {
    title: "💀 เคมีขั้วตรงข้าม (กริฟฟินดอร์ vs สลิธีริน!)",
    desc: "เจอกันทีไรมีแววเปิดศึกประลองเวททุกที! แต่ระวังนะ... เกลียดอะไรได้อย่างนั้น!",
    color: 0x95a5a6,
  };
}

// ===== ตรวจคำสั่งพิมพ์ =====
function isFortuneCommand(content) {
  if (!content) return false;
  const cmd = content.trim().split(/\s+/)[0].toLowerCase();
  return [
    "!ดูดวง",
    "!ดวง",
    "!ทำนาย",
    "!เซียมซี",
    "!ไพ่",
    "!ทาโรต์",
    "!fortune",
    "!horoscope",
    "!tarot",
    "!divination",
  ].includes(cmd);
}

// ===== แผงปุ่มกดหลักประจำ #ดูดวง =====
function buildFortunePanelPayload() {
  const hasBanner = fs.existsSync(FORTUNE_BANNER_FILE);

  const embed = new EmbedBuilder()
    .setTitle("🔮 หอคอยพยากรณ์ฮอกวอตส์ | Divination & Fortune")
    .setDescription(
      "ยินดีต้อนรับสู่ห้องพยากรณ์ของศาสตราจารย์ทรีลอว์นีย์!\n" +
        "มาส่องลูกแก้วคริสตัล เช็กดวงวันนี้ จับไพ่ทาโรต์ เขย่าเซียมซี หรือวัดดวงสมพงษ์ความรักกับเพื่อนได้เลย!\n\n" +
        "• 🔮 **ดูดวงประจำวัน (ฟรีวันละ 1 ครั้ง!):** เช็กระดับดวง (`S+` ถึง `💀 หมาดำกริม`) + การเงิน/งาน/รัก/สีมงคล/เลขเด็ด **+ รับพรเกลเลียน/สเตมิน่า/ของปลอบขวัญจริงทุกวัน!**\n" +
        "• 🃏 **จับไพ่ทาโรต์เวทมนตร์ (22 ใบ • ตั้งตรง/กลับหัว):** เลือกหัวข้อที่อยากรู้แล้วเปิดไพ่ทำนายทันที\n" +
        "• 🎋 **เสี่ยงเซียมซีฮอกวอตส์ (28 ใบ):** เขย่ากระบอกไม้ไผ่รับคำทำนายพร้อมเลขเด็ด\n" +
        "• 💕 **ดูดวงสมพงษ์ความรัก:** เลือกเพื่อนมาวัดเคมีคู่กันประจำวัน (`0–100%`)!"
    )
    .setColor(0x9b59b6)
    .setFooter({ text: "ดูดวงประจำวันรีเซ็ตทุกเที่ยงคืนเวลาไทย • เล่นฟรีทุกโหมด!" });

  const files = [];
  if (hasBanner) {
    embed.setImage(`attachment://${FORTUNE_BANNER_NAME}`);
    files.push(
      new AttachmentBuilder(FORTUNE_BANNER_FILE, { name: FORTUNE_BANNER_NAME })
    );
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("fortune:daily")
      .setLabel("ดูดวงประจำวัน")
      .setEmoji("🔮")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("fortune:tarot_menu")
      .setLabel("จับไพ่ทาโรต์")
      .setEmoji("🃏")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("fortune:esiimsi")
      .setLabel("เสี่ยงเซียมซี")
      .setEmoji("🎋")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("fortune:love_menu")
      .setLabel("ดวงสมพงษ์ความรัก")
      .setEmoji("💕")
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [embed], components: [row], files };
}

function buildDailyFortuneEmbed(saved, displayName, isRepeat = false) {
  const repeatTag = isRepeat
    ? "*(คุณดูดวงของวันนี้ไปแล้ว — นี่คือคำทำนายประจำวันของคุณครับ!)*\n\n"
    : "";

  return new EmbedBuilder()
    .setTitle(`🔮 คำทำนายประจำวันของ ${displayName} (${saved.date})`)
    .setDescription(
      `${repeatTag}` +
        `## ${saved.tierEmoji} ${saved.tierLabel}\n` +
        `> ${saved.summary}\n\n` +
        `💰 **การเงิน & โชคลาภ:** ${saved.money}\n` +
        `⚔️ **การงาน & ดันเจี้ยน:** ${saved.work}\n` +
        `💕 **ความรัก & มิตรภาพ:** ${saved.love}\n\n` +
        `🎨 **สีมงคล:** ${saved.luckyColor}\n` +
        `🔢 **เลขนำโชควันนี้:** \`${saved.luckyNum}\` | 🍀 **เครื่องราง:** ${saved.charm}\n` +
        `🎁 **พรประจำวันที่ได้รับ:** ${saved.rewardText}`
    )
    .setColor(saved.color || 0x9b59b6)
    .setFooter({ text: "ดูดวงประจำวันรอบใหม่ได้อีกทีหลังเที่ยงคืน (เวลาไทย)" });
}

function buildTarotTopicView() {
  const embed = new EmbedBuilder()
    .setTitle("🃏 จับไพ่ทาโรต์เวทมนตร์ (Major Arcana 22 ใบ)")
    .setDescription(
      "ตั้งจิตอธิษฐานถึงเรื่องที่อยากรู้ แล้วกดเลือกหมวดคำถามด้านล่างเพื่อเปิดไพ่ 1 ใบครับ!"
    )
    .setColor(0x8e44ad);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("fortune:tarot_draw:love")
      .setLabel("ความรัก")
      .setEmoji("💘")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("fortune:tarot_draw:money")
      .setLabel("การเงิน")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("fortune:tarot_draw:work")
      .setLabel("การงาน/เรียน")
      .setEmoji("⚔️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("fortune:tarot_draw:general")
      .setLabel("ภาพรวมชีวิต")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

function checkMiniCooldown(userId, kind) {
  const key = `${userId}:${kind}`;
  const now = Date.now();
  const readyAt = miniCooldowns.get(key) || 0;
  if (readyAt > now) {
    return { ok: false, waitMs: readyAt - now };
  }
  miniCooldowns.set(key, now + MINI_COOLDOWN_MS);
  return { ok: true };
}

// ===== คำสั่งพิมพ์ !ดูดวง =====
async function handleFortuneCommand(message) {
  return message.reply(buildFortunePanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของห้องดูดวง =====
async function handleFortuneInteraction(interaction) {
  if (!interaction.customId?.startsWith("fortune:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ===== UserSelectMenu: ดวงสมพงษ์ความรัก =====
  if (
    interaction.isUserSelectMenu() &&
    interaction.customId === "fortune:love_select"
  ) {
    const target = interaction.users.first();
    if (!target || target.bot || target.id === userId) {
      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("💕 ดูดวงสมพงษ์ความรัก")
            .setDescription("❌ เลือกเพื่อนที่เป็นคนจริงและไม่ใช่ตัวเองนะเพื่อน! (แอบหลงตัวเองอยู่เหรอเราอะ)")
            .setColor(0xe74c3c),
        ],
        components: [],
      });
      return true;
    }

    const cd = checkMiniCooldown(userId, "love");
    if (!cd.ok) {
      await interaction.reply({
        content: `⏳ เพิ่งเช็กดวงสมพงษ์ไปหยกๆ รออีก **${formatWait(cd.waitMs)}** ค่อยเช็กคู่ใหม่นะเพื่อน!`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const dateKey = getBangkokDateKey();
    const pct = hashPairDailyScore(userId, target.id, dateKey);
    const info = describeLoveMatch(pct);
    const bar = makeHeartBar(pct);

    const embed = new EmbedBuilder()
      .setTitle(`💕 ผลดวงสมพงษ์ความรัก (${dateKey})`)
      .setDescription(
        `🔮 <@${userId}> ❤️ <@${target.id}>\n\n` +
          `## 💘 ความเข้ากันวันนี้: **${pct}%**\n` +
          `${bar}\n\n` +
          `**${info.title}**\n` +
          `> ${info.desc}`
      )
      .setColor(info.color)
      .setFooter({ text: "ผลสมพงษ์ของแต่ละคู่จะอัปเดตใหม่ทุกวันเวลาเที่ยงคืน!" });

    await interaction.update({ content: "", embeds: [embed], components: [] });

    await interaction.channel
      ?.send(
        `💕🔮 **ผลดวงสมพงษ์!** <@${userId}> ❤️ <@${target.id}> เข้ากัน **${pct}%** — **${info.title}**`
      )
      .catch(() => {});
    if (onFortunePublicEvent) onFortunePublicEvent(interaction.channelId);
    return true;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];
  const isEphemeralMsg = interaction.message?.flags?.has(MessageFlags.Ephemeral);

  const respondEphemeral = async (payload) => {
    if (isEphemeralMsg) {
      await interaction.update(payload);
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
  };

  // ===== 1. ดูดวงประจำวัน (ฟรีวันละ 1 ครั้ง + แจกพรจริง!) =====
  if (action === "daily") {
    const today = getBangkokDateKey();
    const eco = loadEconomy();
    const ecoUser = getEconomyUser(eco, userId);

    if (ecoUser.lastFortuneDate === today && ecoUser.lastFortuneResult) {
      await respondEphemeral({
        embeds: [
          buildDailyFortuneEmbed(ecoUser.lastFortuneResult, displayName, true),
        ],
        components: [],
      });
      return true;
    }

    const tier = rollDailyTier();
    const luckyNum = String(randInt(0, 99)).padStart(2, "0");
    const luckyColor = pickOne(LUCKY_COLORS);
    const charm = pickOne(LUCKY_CHARMS);
    const rewardParts = [];

    if (tier.goldReward > 0) {
      ecoUser.galleons += tier.goldReward;
      rewardParts.push(`💰 **+${fmt(tier.goldReward)} G**`);
    }
    if (tier.itemReward) {
      ecoUser.inventory[tier.itemReward] =
        (ecoUser.inventory[tier.itemReward] || 0) + 1;
      rewardParts.push("🍫 **ช็อกโกแลตกบวิเศษ ×1** *(ปลอบขวัญ!)*");
    }
    if (tier.staminaReward > 0) {
      rewardParts.push(`⚡ **+${tier.staminaReward} สเตมิน่า**`);
    }

    const saved = {
      date: today,
      tierKey: tier.key,
      tierEmoji: tier.emoji,
      tierLabel: tier.label,
      color: tier.color,
      summary: tier.summary,
      money: pickOne(MONEY_FORTUNES),
      work: pickOne(WORK_FORTUNES),
      love: pickOne(LOVE_FORTUNES),
      luckyColor,
      luckyNum,
      charm,
      rewardText: rewardParts.join(" • ") || "✨ พลังใจเต็มเปี่ยม",
    };

    ecoUser.lastFortuneDate = today;
    ecoUser.lastFortuneResult = saved;
    saveEconomy(eco);

    if (tier.staminaReward > 0) {
      restoreEnergy(userId, tier.staminaReward);
    }

    await respondEphemeral({
      embeds: [buildDailyFortuneEmbed(saved, displayName, false)],
      components: [],
    });

    const publicLine =
      tier.key === "GRIM"
        ? `🔮💀 **กรี๊ดลั่นหอคอยพยากรณ์!!** <@${userId}> ดูดวงวันนี้เจอ **หมาดำกริม (The Grim!)** *(เลขเด็ด \`${luckyNum}\` • แถม 🍫 ช็อกโกแลตกบปลอบขวัญ!)*`
        : tier.key === "S+"
          ? `🔮🌟 **ดวงมหาเทพจุติ!!** <@${userId}> ดูดวงวันนี้ได้ **${tier.label}** *(เลขเด็ด \`${luckyNum}\` • ${luckyColor} • รับพร ${saved.rewardText})*`
          : `🔮 ${tier.emoji} <@${userId}> ดูดวงประจำวันได้ **${tier.label}** *(เลขเด็ด \`${luckyNum}\` • ${luckyColor})*`;
    await interaction.channel?.send(publicLine).catch(() => {});
    if (onFortunePublicEvent) onFortunePublicEvent(interaction.channelId);
    return true;
  }

  // ===== 2. จับไพ่ทาโรต์ =====
  if (action === "tarot_menu") {
    await respondEphemeral(buildTarotTopicView());
    return true;
  }

  if (action === "tarot_draw") {
    const cd = checkMiniCooldown(userId, "tarot");
    if (!cd.ok) {
      await interaction.reply({
        content: `⏳ สำรับไพ่กำลังสับพลังเวทอยู่ รออีก **${formatWait(cd.waitMs)}** ค่อยจับใบใหม่นะเพื่อน!`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const topicMap = {
      love: "💘 ความรัก",
      money: "💰 การเงิน & โชคลาภ",
      work: "⚔️ การงาน / การเรียน",
      general: "✨ ภาพรวมชีวิต",
    };
    const topicLabel = topicMap[parts[2]] || "✨ ภาพรวมชีวิต";
    const card = pickOne(TAROT_DECK);
    const reversed = Math.random() < 0.35;
    const posTag = reversed ? "🔄 กลับหัว (Reversed)" : "⬆️ ตั้งตรง (Upright)";
    const meaning = reversed ? card.rev : card.up;

    const embed = new EmbedBuilder()
      .setTitle(`🃏 ไพ่ทาโรต์ของคุณ — หมวด${topicLabel}`)
      .setDescription(
        `## 🎴 ${card.num}. ${card.name}\n` +
          `**ตำแหน่งไพ่:** ${posTag}\n\n` +
          `🔮 **คำทำนาย:**\n> ${meaning}`
      )
      .setColor(reversed ? 0xe67e22 : 0x9b59b6)
      .setFooter({ text: "จับไพ่ใบใหม่ได้ทุก 1 นาที" });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("fortune:tarot_menu")
        .setLabel("เลือกหมวดจับไพ่ใหม่")
        .setEmoji("🃏")
        .setStyle(ButtonStyle.Secondary)
    );

    await respondEphemeral({ embeds: [embed], components: [row] });
    return true;
  }

  // ===== 3. เสี่ยงเซียมซี 28 ใบ =====
  if (action === "esiimsi") {
    const cd = checkMiniCooldown(userId, "esiimsi");
    if (!cd.ok) {
      await interaction.reply({
        content: `⏳ เพิ่งเขย่ากระบอกเซียมซีไปหยกๆ รออีก **${formatWait(cd.waitMs)}** ค่อยเสี่ยงใบใหม่นะเพื่อน!`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const stick = pickOne(ESIIMSI_STICKS);
    const luckyPair = `${String(stick.num).padStart(2, "0")}, ${String(randInt(0, 99)).padStart(2, "0")}`;

    const embed = new EmbedBuilder()
      .setTitle(`🎋 เซียมซีฮอกวอตส์ — ใบที่ ${stick.num}`)
      .setDescription(
        `## ${stick.grade}\n` +
          `> "${stick.poem}"\n\n` +
          `🔢 **เลขเสี่ยงโชคจากใบเซียมซี:** \`${luckyPair}\``
      )
      .setColor(stick.grade.includes("ดีเยี่ยม") ? 0xf1c40f : stick.grade.includes("ระวัง") ? 0xe74c3c : 0x2ecc71)
      .setFooter({ text: "เสี่ยงเซียมซีใบใหม่ได้ทุก 1 นาที" });

    await respondEphemeral({ embeds: [embed], components: [] });

    if (stick.grade.includes("ดีเยี่ยม")) {
      await interaction.channel
        ?.send(
          `🎋🌟 <@${userId}> เขย่าเซียมซีได้ **ใบที่ ${stick.num} (${stick.grade})**! เลขเด็ด \`${luckyPair}\``
        )
        .catch(() => {});
      if (onFortunePublicEvent) onFortunePublicEvent(interaction.channelId);
    }
    return true;
  }

  // ===== 4. เมนูเลือกเพื่อนดูดวงสมพงษ์ =====
  if (action === "love_menu") {
    const embed = new EmbedBuilder()
      .setTitle("💕 ดูดวงสมพงษ์ความรักประจำวัน")
      .setDescription(
        "เลือกเพื่อนที่อยากวัดเคมีคู่กันจากรายชื่อด้านล่างได้เลย! *(ผลจะถูกประกาศให้เพื่อนๆ เห็นด้วยนะ เตรียมเขินได้เลย!)*"
      )
      .setColor(0xe84393);

    const row = new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId("fortune:love_select")
        .setPlaceholder("เลือกคนที่อยากดูดวงสมพงษ์ด้วย...")
        .setMinValues(1)
        .setMaxValues(1)
    );

    await respondEphemeral({ embeds: [embed], components: [row] });
    return true;
  }

  return false;
}

module.exports = {
  isFortuneCommand,
  buildFortunePanelPayload,
  handleFortuneCommand,
  handleFortuneInteraction,
  setOnFortunePublicEvent,
};
