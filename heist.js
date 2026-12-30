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
const {
  loadEconomy,
  saveEconomy,
  getEconomyUser,
  loadCrimeStats,
  saveCrimeStats,
  getCrimeUser,
} = require("./storage");
const { removeMoney } = require("./bank");
const {
  formatMinutesLabel,
  getJailStatus,
  sendToJail,
  sendGroupToJail,
} = require("./jail");

const HEIST_COOLDOWN_MS = 10 * 60 * 1000; // คูลดาวน์ปล้นธนาคาร 10 นาที
const ROB_COOLDOWN_MS = 15 * 60 * 1000; // คูลดาวน์ล้วงกระเป๋าเพื่อน 15 นาที
const ROB_SHIELD_MS = 30 * 60 * 1000; // โล่กันโดนเพื่อนปล้นซ้ำ 30 นาที
const ROB_MIN_TARGET_GOLD = 500; // เหยื่อต้องมีเงินติดตัว (ไม่รวมเงินฝากธนาคาร) อย่างน้อย 500 G ถึงจะโดนปล้นได้
const ROB_WIPEOUT_CHANCE = 0.15; // โอกาส 15% เมื่อล้วงสำเร็จที่จะกวาดเงินติดตัวเหยื่อหายหมด 100%! (เงินฝากธนาคารปลอดภัย 100%)
const GANG_MAX_MEMBERS = 4;
const GANG_LOBBY_TTL_MS = 2 * 60 * 1000;
const GANG_STAGE_TIMEOUT_MS = 15 * 1000; // เวลาตัดสินใจแต่ละด่านของแก๊ง 15 วิ
const SOLO_SESSION_TTL_MS = 2 * 60 * 1000; // มินิเกมปล้นเดี่ยว/ล้วงกระเป๋าหมดอายุใน 2 นาที

const ASSETS_DIR = path.join(__dirname, "assets");
const HEIST_BANNER_FILE = path.join(ASSETS_DIR, "heist-banner.png");
const HEIST_BANNER_NAME = "heist-banner.png";

const gangLobbies = new Map(); // lobbyId -> { id, hostId, members: [{id, name}], channelId, message, timeout }
const soloHeistSessions = new Map(); // userId -> { kind: "solo"|"rob", ... , createdAt }
let gangSeq = 1;
let onHeistPublicEvent = null;

function setOnHeistPublicEvent(cb) {
  onHeistPublicEvent = typeof cb === "function" ? cb : null;
}

function hasActiveHeistLobbyInChannel(channelId) {
  if (!channelId) return false;
  for (const lobby of gangLobbies.values()) {
    if (lobby.channelId === channelId) return true;
  }
  return false;
}

function isUserInAnyGangLobby(userId) {
  for (const lobby of gangLobbies.values()) {
    if (lobby.members.some((m) => m.id === userId)) return lobby;
  }
  return null;
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString();
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffleArray(items) {
  const arr = items.map((c) => ({ ...c }));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const lastScenarioKeyByUser = new Map(); // `${userId}:${poolId}` -> index

function pickScenarioAndChoices(scenarios, poolKey = "") {
  let idx = randInt(0, scenarios.length - 1);
  if (poolKey && scenarios.length > 1) {
    const prevIdx = lastScenarioKeyByUser.get(poolKey);
    if (prevIdx === idx) {
      idx = (idx + randInt(1, scenarios.length - 1)) % scenarios.length;
    }
    lastScenarioKeyByUser.set(poolKey, idx);
    if (lastScenarioKeyByUser.size > 500) {
      const oldest = lastScenarioKeyByUser.keys().next().value;
      if (oldest) lastScenarioKeyByUser.delete(oldest);
    }
  }
  const entry = scenarios[idx];
  const scenario = typeof entry === "function" ? entry() : entry;
  return {
    scenario,
    choices: shuffleArray(scenario.choices),
  };
}

function makeUniqueWrongNumbers(correct, offsets) {
  const used = new Set([correct]);
  const wrongs = [];
  for (const off of offsets) {
    const cand = correct + off;
    if (cand > 0 && !used.has(cand)) {
      used.add(cand);
      wrongs.push(cand);
      if (wrongs.length === 3) break;
    }
  }
  let bump = 1;
  while (wrongs.length < 3) {
    const cand = correct + bump;
    if (!used.has(cand)) {
      used.add(cand);
      wrongs.push(cand);
    }
    bump += 1;
  }
  return wrongs;
}

// ===== มินิเกมรหัสเซฟแบบสุ่มเลขใหม่ทุกรอบ (จำไม่ได้แน่นอน!) =====
function makeVaultSumPuzzle(bonusLabel = "+15% ทอง") {
  const a = randInt(12, 39);
  const b = randInt(11, 29);
  const c = randInt(4, 15);
  const ans = a + b - c;
  const wrongs = makeUniqueWrongNumbers(ans, [2, -2, 10, -10, 4, -4]);
  return {
    prompt: `กลอนตัวเลขก็อบลินสุ่มรหัสใหม่! จงกดเลขผลลัพธ์ของ **(${a} + ${b}) - ${c}** เพื่อปลดล็อก!`,
    choices: [
      { label: `🔢 กดรหัสเวทเลข ${ans}`, correct: true },
      ...wrongs.map((w) => ({ label: `🔢 กดรหัสเวทเลข ${w}`, correct: false })),
    ],
    passText: `กดรหัส ${ans} ถูกเป๊ะ! กลอนเซฟคลายล็อกทันที (${bonusLabel})!`,
    failText: `กดรหัสพลาด (คำตอบคือ ${ans}) เสียงสัญญาณดังลั่นจนพลาดหีบโบนัส!`,
  };
}

function makeRuneSequencePuzzle(bonusLabel = "+15% ทอง") {
  const start = randInt(3, 18);
  const step = randInt(3, 9);
  const n1 = start;
  const n2 = start + step;
  const n3 = start + step * 2;
  const n4 = start + step * 3;
  const ans = start + step * 4;
  const wrongs = makeUniqueWrongNumbers(ans, [step, -1, 2, -2, 3, -3]);
  return {
    prompt: `วงแหวนอักษรรูนหน้าตู้เซฟแสดงลำดับ **${n1} → ${n2} → ${n3} → ${n4} → ?** ต้องหมุนไปเลขใด?`,
    choices: [
      { label: `🔮 หมุนวงรูนไปที่เลข ${ans}`, correct: true },
      ...wrongs.map((w) => ({ label: `🔮 หมุนวงรูนไปที่เลข ${w}`, correct: false })),
    ],
    passText: `หมุนวงรูนเลข ${ans} ตรงจังหวะ! เซฟเปิดกว้าง (${bonusLabel})!`,
    failText: `หมุนรูนผิดตำแหน่ง (ต้องเป็น ${ans}) กลไกดีดกลับส่งเสียงเตือน!`,
  };
}

function formatDuration(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0
    ? `${mins} นาที ${secs < 10 ? "0" : ""}${secs} วิ`
    : `${secs} วินาที`;
}

function buildHeistBannerAttachment() {
  if (!fs.existsSync(HEIST_BANNER_FILE)) return null;
  return {
    attachment: new AttachmentBuilder(HEIST_BANNER_FILE, {
      name: HEIST_BANNER_NAME,
    }),
    url: `attachment://${HEIST_BANNER_NAME}`,
  };
}

function isHeistCommand(content = "") {
  const cmd = content.trim().split(/\s+/)[0]?.toLowerCase();
  return (
    cmd === "!heist" ||
    cmd === "!ปล้น" ||
    cmd === "!rob" ||
    cmd === "!ปล้นธนาคาร"
  );
}

// ===== ข้อมูลแผนปล้นธนาคารกริงกอตส์ =====
const SOLO_HEISTS = {
  quick: {
    key: "quick",
    title: "⚡ ฉกเหรียญหน้าเคาน์เตอร์ (ด่วน)",
    noMinigame: true, // ไม่ต้องเล่นมินิเกม กดแล้ววัดดวงทันที!
    successChance: 0.7,
    minLoot: 100,
    maxLoot: 220,
    fine: 100,
    jailMinutes: 60, // จำคุก 1 ชั่วโมง
    bailCost: 500,
    reason: "แอบฉกเหรียญหน้าเคาน์เตอร์ธนาคารกริงกอตส์",
    plans: [
      { id: "grab", label: "⚡ ฉวยจังหวะก็อบลินก้มนับเหรียญแล้วคว้าหนี" },
      { id: "accio", label: "🪄 แอบร่ายแอ็กซีโอดึงถุงเหรียญจากโต๊ะเคาน์เตอร์" },
      { id: "smoke", label: "💨 โยนระเบิดควันจิ๋วแล้วกวาดเหรียญใส่กระเป๋า" },
      { id: "decoy", label: "🪙 ปล่อยเหรียญปลอมกลิ้งล่อตาแล้วสอยถุงจริง" },
      { id: "niffler", label: "🦡 แกล้งปล่อยนิฟเฟลอร์จำลองวิ่งผ่านโต๊ะแลกเงิน" },
      { id: "confund", label: "🌀 กระซิบคาถาสับสนเบาๆ ตอนก็อบลินกำลังทอนเหรียญ" },
    ],
  },
  shallow: {
    key: "shallow",
    title: "🔦 ปล้นตู้นิรภัยชั้นตื้น",
    noMinigame: false,
    baseChancePct: 50, // มินิเกม 1 ด่าน: ถูก +25% (=75%) / ผิด -15% (=35%)
    passBonusPct: 25,
    failPenaltyPct: 15,
    minLoot: 300,
    maxLoot: 600,
    fine: 200,
    jailMinutes: 60, // จำคุก 1 ชั่วโมง
    bailCost: 1000,
    reason: "แอบบุกตู้นิรภัยชั้นตื้นของธนาคารกริงกอตส์",
    stages: [
      {
        title: "🔦 ด่าน 1/1: แอบเปิดตู้นิรภัยชั้นตื้น",
        scenarios: [
          {
            prompt: "ก็อบลินยามถือตะเกียงกำลังเดินตรวจหน้าตู้ชั้นตื้นพอดี! คุณจะผ่านไปยังไง?",
            choices: [
              { label: "🧥 คลุมผ้าคลุมล่องหนแล้วยืนนิ่งชิดกำแพง", correct: true },
              { label: "💡 ร่ายลูมอสส่องหน้าตะเกียงให้แสงกลบเงา", correct: false },
              { label: "🪄 ร่ายสะกดนิ่งใส่ยามจากระยะไกลกลางโถง", correct: false },
              { label: "🏃 วิ่งสับขาผ่านหน้ามันไปให้ไวที่สุด", correct: false },
            ],
            passText: "ย่องผ่านยามมาหน้าตู้เซฟได้แบบเนียนกริบ!",
            failText: "ทำเสียงและแสงผิดสังเกตจนก็อบลินหันขวับมาเป่านกหวีด!",
          },
          {
            prompt: "แม่กุญแจเวทหน้าตู้นิรภัยชั้นตื้นมีสายฟ้าแลบอ่อนๆ กันคนสะเดาะ!",
            choices: [
              { label: "🔑 ร่ายไฟไนต์ถอนมนตร์ก่อนแล้วค่อยสะเดาะด้วย Alohomora", correct: true },
              { label: "🔓 ร่าย Alohomora ซ้ำรัวๆ ทับสายฟ้าโดยตรง", correct: false },
              { label: "💧 เสกน้ำราดแม่กุญแจเพื่อดับประจุสายฟ้า", correct: false },
              { label: "🧊 เสกน้ำแข็งคลุมแม่กุญแจแล้วทุบให้แตก", correct: false },
            ],
            passText: "ถอนมนตร์แล้วเปิดประตูเซฟออกได้ไร้เสียงเตือนภัย!",
            failText: "โดนไฟฟ้าเวทดีดสะดุ้งจนเสียงเตือนภัยเบาๆ เริ่มดัง!",
          },
          {
            prompt: "คว้าถุงเหรียญได้แล้ว แต่พื้นหน้าทางออกมีแผ่นกระดานส่งเสียงร้อง!",
            choices: [
              { label: "🪶 ร่ายคาถาตัวเบาแล้วก้าวเหยียบเฉพาะขอบหิน", correct: true },
              { label: "🔇 ร่ายคาถาปิดเสียงใส่หูตัวเองแล้ววิ่งข้าม", correct: false },
              { label: "🔥 เผาแผ่นกระดานให้ไหม้ก่อนเดินผ่าน", correct: false },
              { label: "🦘 กระโดดตึงตังข้ามแผ่นกระดานไปเลย", correct: false },
            ],
            passText: "ย่องผ่านแผ่นกับดักออกมาได้อย่างเงียบเชียบ!",
            failText: "กระดานกับดักร้องลั่นโถง ยามชั้นตื้นเริ่มวิ่งกรูมาดู!",
          },
          {
            prompt: "รูปภาพพ่อมดเฝ้าทางเดินหน้าตู้ชั้นตื้นกำลังจะหันมาเห็นเงาของคุณ!",
            choices: [
              { label: "🌫️ โยนผงมืดเปรูบังกรอบรูปชั่วคราวแล้วรีบย่องหลบมุม", correct: true },
              { label: "🖼️ พูดจาติดสินบนรูปภาพด้วยเหรียญเกลเลียนปลอม", correct: false },
              { label: "✂️ ร่ายคาถาตัดผ้าใบกรอบรูปให้ขาดครึ่ง", correct: false },
              { label: "🔦 ส่องไฟใส่ตาในกรอบรูปให้มันหลับตา", correct: false },
            ],
            passText: "รูปภาพมองไม่เห็นในความมืด คุณย่องผ่านเข้าหน้าเซฟได้สบาย!",
            failText: "รูปภาพตะโกนฟ้องก็อบลินยามลั่นทางเดิน!",
          },
          {
            prompt: "ประตูตู้เซฟชั้นตื้นขึ้นหมอกสีเงินตรวจจับความร้อนร่างกายผู้บุกรุก!",
            choices: [
              { label: "❄️ ร่ายคาถาพรางอุณหภูมิรอบตัวก่อนเอื้อมมือไขกลอน", correct: true },
              { label: "🔥 จุดคบไฟใกล้ประตูเพื่อกลบความร้อนตัว", correct: false },
              { label: "🧤 สวมถุงมือขนแกะหนาๆ แล้ววิ่งฝ่าหมอกเข้าไป", correct: false },
              { label: "💨 ร่ายคาถาลมพัดหมอกให้กระจายทั่วโถง", correct: false },
            ],
            passText: "หมอกตรวจจับไม่ทำงาน! คุณไขกลอนคว้าถุงเหรียญได้เรียบ!",
            failText: "หมอกเปลี่ยนเป็นสีแดงฉานส่งสัญญาณเตือนถึงห้องยาม!",
          },
          {
            prompt: "ลูกบิดตู้เซฟมีผงสีเรืองแสงเคลือบไว้ ถ้าแตะตรงๆ มือจะติดสีฟ้องยาม!",
            choices: [
              { label: "🪄 ใช้คาถาวิงการ์เดียม เลวิโอซ่าหมุนลูกบิดและดึงถุงทองออก", correct: true },
              { label: "💦 ล้างผงสีออกด้วยคาถาเสกน้ำ Aguamenti", correct: false },
              { label: "🧥 ใช้ชายเสื้อคลุมจับลูกบิดแล้วรีบซุกเข้ากระเป๋า", correct: false },
              { label: "🔥 เป่าไฟไล่ผงเรืองแสงออกจากลูกบิด", correct: false },
            ],
            passText: "หมุนกลอนและลอยถุงเหรียญออกมาได้แบบไม่เปื้อนผงสีสักนิด!",
            failText: "ผงเรืองแสงฟุ้งติดเสื้อคลุมสว่างจ้าจนยามมองเห็นแต่ไกล!",
          },
          {
            prompt: "มีกริ่งเวทมนตร์แขวนอยู่หลังบานประตูเซฟ ถ้าเปิดประตูแรงกริ่งจะสั่นทันที!",
            choices: [
              { label: "🔕 ร่ายคาถา Silencio ใส่ตัวกริ่งผ่านช่องประตูแล้วค่อยแง้มออก", correct: true },
              { label: "⚡ ยิงคาถา Stupefy ใส่บานประตูให้เปิดผางทีเดียว", correct: false },
              { label: "🧲 ร่าย Accio กระชากกริ่งให้หลุดออกจากประตู", correct: false },
              { label: "🔨 เอาหินขัดบานพับแล้วค่อยๆ งัดประตูให้หัก", correct: false },
            ],
            passText: "กริ่งเงียบสนิทแม้ประตูจะแง้มเปิด กวาดทองออกมาได้ชิลๆ!",
            failText: "กริ่งสั่นกราวเสียงดังก้องทั่วชั้นตื้น!",
          },
          {
            prompt: "ได้ถุงเหรียญแล้ว แต่เสียงฝีเท้ายามก็อบลินดังใกล้เข้ามาจากทางบันไดหลัก!",
            choices: [
              { label: "🪙 ดีดเหรียญปลอมไปทางโถงฝั่งตรงข้ามล่อยาม แล้วมุดช่องส่งเอกสารออก", correct: true },
              { label: "🎭 แกล้งนอนหมดสติอยู่กลางโถงรอให้ยามเดินข้ามไป", correct: false },
              { label: "🧪 ซดน้ำยาเพิ่มความเร็วแล้ววิ่งสวนยามขึ้นบันไดหลัก", correct: false },
              { label: "📦 มุดเข้าไปซ่อนในตู้เซฟที่เพิ่งงัดจนถึงเช้า", correct: false },
            ],
            passText: "ยามหลงกลวิ่งไปอีกฝั่ง คุณมุดช่องลับหนีพร้อมถุงเหรียญสำเร็จ!",
            failText: "ยามไม่หลงกลแถมหันมาเจอตัวคุณจังๆ กลางทางออก!",
          },
        ],
      },
    ],
  },
  goblin: {
    key: "goblin",
    title: "💣 เจาะตู้เซฟก็อบลินชั้นลึก",
    noMinigame: false,
    baseChancePct: 35, // มินิเกม 2 ด่าน: ถูก +20% ต่อด่าน (สูงสุด 75% + โบนัสทอง 15%!) / ผิด -10%
    passBonusPct: 20,
    failPenaltyPct: 10,
    minLoot: 800,
    maxLoot: 1500,
    fine: 400,
    jailMinutes: 90, // จำคุก 1 ชั่วโมง 30 นาที
    bailCost: 2000,
    reason: "เจาะตู้เซฟก็อบลินชั้นลึกของธนาคารกริงกอตส์",
    stages: [
      {
        title: "🚪 ด่าน 1/2: ลอบลงรถรางชั้นลึกกริงกอตส์",
        scenarios: [
          {
            prompt: "ก่อนลงรถรางชั้นลึก ก็อบลินตรวจบัตรประจำตัวลูกค้าอย่างเข้มงวด!",
            choices: [
              { label: "🧪 ซดน้ำยาสรรพรสปลอมตัว + ร่ายคาถาสับสนเบาๆ", correct: true },
              { label: "📜 ยื่นใบเสร็จร้านไม้กายสิทธิ์แกล้งทำเป็นบัตร VIP", correct: false },
              { label: "😎 เดินเชิดหน้าเบ่งว่าตัวเองเป็นเจ้าหน้าที่กระทรวง", correct: false },
              { label: "⚡ ร่ายคาถาปลดอาวุธใส่ก็อบลินแล้วรีบโดดขึ้นรถราง", correct: false },
            ],
            passText: "ผ่านด่านตรวจลงรถรางมาได้แบบไม่เป็นที่สงสัย!",
            failText: "ก็อบลินจับพิรุธได้บางส่วน รีบส่งสัญญาณให้ยามชั้นล่าง!",
          },
          {
            prompt: "ทางแยกรางรถไฟใต้ดินมี 3 ราง ต้องเลือกทางไหนไปห้องเซฟชั้นลึก?",
            choices: [
              { label: "🧭 ร่ายคาถาชี้ทิศและสังเกตรอยคบเพลิงสีทองของก็อบลิน", correct: true },
              { label: "🔥 เลือกรางที่มืดที่สุดเพราะคิดว่าเป็นทางลับ", correct: false },
              { label: "👂 เอาหูแนบรางฟังเสียงรถรางแล้วสับคันโยกตามเสียงดังสุด", correct: false },
              { label: "🎲 สับคันโยกสุ่มรางกลางแล้วเร่งคันเร่งเต็มสปีด", correct: false },
            ],
            passText: "เลี้ยวเข้ารางลับถึงหน้าห้องเซฟชั้นลึกอย่างแม่นยำ!",
            failText: "รถรางวิ่งผิดโค้งชนไม้กั้นเสียงดังสนั่น!",
          },
          {
            prompt: "คนขับรถรางก็อบลินเริ่มสงสัยว่าคุณไม่ใช่เจ้าของตู้ตัวจริงและเอื้อมมือไปจับคันเบรกฉุกเฉิน!",
            choices: [
              { label: "🌀 ร่าย Confundo ระดับต่ำให้มันหลงว่าตรวจสอบรหัสครบแล้ว", correct: true },
              { label: "💰 ยัดถุงเหรียญติดสินบนให้คนขับต่อหน้ากล้องเวท", correct: false },
              { label: "🥊 ผลักคนขับออกแล้วแย่งคันโยกขับรถรางเอง", correct: false },
              { label: "💨 โยนระเบิดควันเต็มรถรางขณะกำลังลงทางลาดชัน", correct: false },
            ],
            passText: "คนขับพยักหน้ามึนๆ แล้วพารถรางจอดเทียบหน้าห้องเซฟให้แบบเรียบร้อย!",
            failText: "คนขับดึงคันเบรกฉุกเฉินจนประกายไฟแลบทั้งราง!",
          },
          {
            prompt: "อุโมงค์ชั้นลึกมีคบไฟเวทสีเขียวที่จับความเคลื่อนไหวของคนที่ไม่ใช่ก็อบลิน!",
            choices: [
              { label: "🕯️ ใช้ตัวดับแสง (Deluminator) ดูดเปลวไฟชั่วคราวแล้วย่องผ่าน", correct: true },
              { label: "💧 ร่ายคาถาสาดน้ำดับคบไฟเวทมนตร์ทีละดวง", correct: false },
              { label: "🛡️ กางเกราะ Protego เดินฝ่าแสงสีเขียวไปตรงๆ", correct: false },
              { label: "🕶️ สวมผ้าคลุมสีดำทึบแล้วคลานต่ำใต้คบไฟ", correct: false },
            ],
            passText: "แสงคบไฟถูกดูดดับวูบ คุณลัดเลาะผ่านโถงตรวจจับไปได้ไร้ร่องรอย!",
            failText: "คบไฟเวทลุกโชนเป็นสีแดงพร้อมเสียงสัญญาณเตือนภัย!",
          },
          {
            prompt: "ประตูลิฟต์หินลงชั้นเซฟก็อบลินต้องวางของมีค่าเพื่อชั่งน้ำหนักให้ตรงมาตรฐาน!",
            choices: [
              { label: "🪙 วางเหรียญเกลเลียนแท้ 3 เหรียญแล้วร่ายคาถาตรวจสมดุล", correct: true },
              { label: "🪨 เสกหินก้อนใหญ่ให้หน้าตาเหมือนทองคำวางแทน", correct: false },
              { label: "🪄 ร่าย Bombarda เป่าตาชั่งให้พังเพื่อเปิดประตูลิฟต์", correct: false },
              { label: "👣 ขึ้นไปยืนบนแท่นตาชั่งแทนเพื่อกดน้ำหนักลง", correct: false },
            ],
            passText: "ตาชั่งเวทรับรองน้ำหนักผ่านฉลุย ประตูลิฟต์เปิดลงสู่ชั้นเซฟทันที!",
            failText: "ตาชั่งจับได้ว่าของปลอม ลิฟต์สั่นและส่งสัญญาณแจ้งยาม!",
          },
          {
            prompt: "ปลายทางรถรางมีสุนัขเวทมนตร์เฝ้าประตูทางเข้าโซนตู้เซฟชั้นลึกนอนขวางอยู่!",
            choices: [
              { label: "🎵 ร่ายคาถาเสกเสียงพิณกล่อมเบาๆ ให้มันหลับสนิทแล้วค่อยย่องข้าม", correct: true },
              { label: "🥩 โยนขนมหวานรสเผ็ดให้มันวิ่งไล่งับไปทางอื่น", correct: false },
              { label: "⚡ ยิงคาถาสะกดนิ่งใส่มันตรงๆ หน้าประตู", correct: false },
              { label: "🔥 เสกประกายไฟไล่ให้มันถอยหนีเข้ามุม", correct: false },
            ],
            passText: "เสียงพิณกล่อมให้มันกรนหลับปุ๋ย คุณก้าวข้ามเข้าโซนตู้เซฟได้สบาย!",
            failText: "มันตื่นขึ้นมาเห่าก้องอุโมงค์จนยามชั้นลึกได้ยินกันหมด!",
          },
        ],
      },
      {
        title: "🔐 ด่าน 2/2: ถอดกลอนตู้เซฟก็อบลิน (+โบนัสทอง 15%!)",
        lootBonus: true,
        scenarios: [
          {
            prompt: "หน้าตู้เซฟชั้นลึกมีรูนเวท 3 วงหมุนสลับกันอยู่ หากกดพลาดประตูจะล็อกตาย!",
            choices: [
              { label: "🪄 ใช้คาถาตรึงเวลาชะลอวงรูนแล้วหมุนเรียงตามสัญลักษณ์มังกร", correct: true },
              { label: "🔓 ร่าย Alohomora ใส่วงรูนทีละวงตามเข็มนาฬิกา", correct: false },
              { label: "💥 ร่ายระเบิดกัมปนาทใส่ขอบประตูให้รูนหลุด", correct: false },
              { label: "🔧 ใช้ชะแลงเหล็กงัดแผ่นรูนออกตรงๆ", correct: false },
            ],
            passText: "วงรูนเรียงครบเปิดเซฟกว้าง! เจอหีบทองโบนัส (+15% ทอง)!",
            failText: "วงรูนดีดกลับพร้อมเสียงหวอดังลั่น พลาดหีบโบนัสไป!",
          },
          {
            prompt: "ในตู้เซฟมีลูกแก้วเตือนภัยวางอยู่บนกองเหรียญทองก้อนใหญ่!",
            choices: [
              { label: "🪶 ร่ายวิงการ์เดียม เลวิโอซ่าค่อยๆ ยกลูกแก้ววางบนเบาะผ้าก่อนหยิบทอง", correct: true },
              { label: "🧊 แช่แข็งลูกแก้วติดไว้กับกองเหรียญแล้วค่อยแงะเหรียญข้างล่าง", correct: false },
              { label: "👜 รีบกระชากถุงทองออกมาให้ไวก่อนลูกแก้วจะทันกลิ้ง", correct: false },
              { label: "🔥 ยิงคาถาทำลายลูกแก้วให้แตกก่อนมันจะส่งเสียง", correct: false },
            ],
            passText: "ยกลูกแก้วออกได้เงียบกริบ กวาดทองก้อนใหญ่ได้ครบ (+15% ทอง)!",
            failText: "ลูกแก้วตกแตกส่งแสงสีแดงวาบทั่วห้องเซฟ!",
          },
          {
            prompt: "ตู้เซฟก็อบลินมีรูกุญแจ 2 รูต้องไขพร้อมกัน แต่คุณมีมืออยู่คนเดียว!",
            choices: [
              { label: "🪄 ไขรูกุญแจแรกด้วยมือแล้วใช้คาถาควบคุมกุญแจสำรองไขอีกรูพร้อมกัน", correct: true },
              { label: "🔑 รีบไขรูซ้ายให้สุดแล้วสลับไปไขรูขวาให้เร็วที่สุด", correct: false },
              { label: "🔥 หลอมรูกุญแจรูที่สองให้ละลายก่อนไขรูแรก", correct: false },
              { label: "🧊 อุดรูที่สองด้วยน้ำแข็งเพื่อหลอกกลไกให้คิดว่าไขแล้ว", correct: false },
            ],
            passText: "กุญแจทั้งสองหมุนลงล็อกพร้อมกันเป๊ะ! เปิดเจอหีบทองเสริม (+15% ทอง)!",
            failText: "จังหวะไม่พร้อมกัน กลอนล็อกสำรองดีดดังปังจนพลาดหีบโบนัส!",
          },
          {
            prompt: "พื้นด้านในตู้เซฟมีเส้นใยเวทมนตร์สีทองขึงไขว้กันดักคนเอื้อมมือหยิบหีบ!",
            choices: [
              { label: "👓 ร่ายคาถาเปิดเผยเวท (Specialis Revelio) แล้วลอดช่องว่างคีบหีบออก", correct: true },
              { label: "✂️ ใช้คาถา Diffindo ตัดเส้นใยเวททั้งหมดให้ขาดรวดเดียว", correct: false },
              { label: "🧲 ยืนหน้าประตูแล้วร่าย Accio ดึงหีบทองฝ่าเส้นใยออกมา", correct: false },
              { label: "🧤 สวมถุงมือธรรมดาแล้วค่อยๆ แหวกเส้นใยเข้าไปหยิบ", correct: false },
            ],
            passText: "เห็นแนวเส้นใยชัดเจนทุกเส้น ลอดมือคีบหีบทองออกมาได้ครบ (+15% ทอง)!",
            failText: "เส้นใยเวทขาดส่งประกายไฟเตือนภัยดังทั่วชั้นลึก!",
          },
          {
            prompt: "หีบทองด้านในมีมนตร์เพิ่มน้ำหนัก ถ้ายกมือเปล่าจะหนักเท่าหินผา!",
            choices: [
              { label: "🪶 ร่ายคาถาลดน้ำหนัก (Feather-Light Charm) ใส่หีบก่อนเก็บลงกระเป๋า", correct: true },
              { label: "💪 ซดน้ำยาเพิ่มพละกำลังแล้วแบกหีบเดินลากพื้นออกมา", correct: false },
              { label: "🔨 ทุบหีบให้แตกแล้วค่อยๆ กอบเหรียญใส่กระเป๋าเสื้อทีละกำ", correct: false },
              { label: "🌀 ร่ายคาถาหดขนาดใส่ตัวเองแล้วมุดเข้าไปขนทีละเหรียญ", correct: false },
            ],
            passText: "หีบทองเบาหวิวเหมือนขนนก กวาดใส่กระเป๋าขยายพื้นที่ได้เกลี้ยง (+15% ทอง)!",
            failText: "หีบหนักอึ้งลากครูดพื้นหินเสียงดังสนั่น พลาดหีบโบนัสไป!",
          },
          () => makeVaultSumPuzzle("+15% ทอง"),
          () => makeRuneSequencePuzzle("+15% ทอง"),
        ],
      },
    ],
  },
};

// ===== มินิเกมล้วงกระเป๋าเพื่อน (1 ด่าน) =====
const ROB_MINIGAME_SCENARIOS = [
  {
    prompt: "เป้าหมายกำลังเดินเลือกซื้อไม้กายสิทธิ์อยู่ในตรอกไดแอกอน! จังหวะไหนเนียนที่สุด?",
    choices: [
      { label: "🧥 แกล้งทำของตกข้างๆ แล้วอาศัยจังหวะก้มเก็บฉกถุงเหรียญ", correct: true },
      { label: "🪄 แอบร่าย Accio ดึงถุงเหรียญลอยข้ามร้านกลางอากาศ", correct: false },
      { label: "🗣️ ชวนเป้าหมายคุยเรื่องไม้กายสิทธิ์แล้วเอื้อมมือล้วงตรงหน้า", correct: false },
      { label: "🏃 วิ่งเฉียดชนไหล่แรงๆ แล้วกระชากกระเป๋าเสื้อด้านหน้า", correct: false },
    ],
    passText: "อาศัยจังหวะทีเผลอได้เนียนกริบระดับมืออาชีพ!",
    failText: "มือสั่นไปหน่อยจนไปสะกิดแขนเป้าหมายให้หันมามอง!",
  },
  {
    prompt: "ถุงเหรียญของเป้าหมายผูกเชือกเวทมนตร์ติดกับเข็มขัดไว้แน่นมาก!",
    choices: [
      { label: "✂️ แอบร่ายคาถาตัดเชือกเงียบๆ (Diffindo เบาๆ) แล้วรับถุงเหรียญ", correct: true },
      { label: "🔓 ร่าย Alohomora ใส่ปมเชือกให้คลายออกเอง", correct: false },
      { label: "🔥 จุดประกายไฟเล็กๆ เผาเชือกตรงเอวเป้าหมาย", correct: false },
      { label: "💪 ดึงกระชากถุงเหรียญแรงๆ ให้เชือกหลุดจากเข็มขัด", correct: false },
    ],
    passText: "ตัดเชือกเงียบกริบไม่ให้เป้าหมายรู้ตัวสักนิด!",
    failText: "ทำพิรุธแรงไปหน่อยจนเป้าหมายสะดุ้งคว้าเอวรู้ตัวทันที!",
  },
  {
    prompt: "มีคนเดินผ่านแถวนั้นพอดีตอนคุณกำลังจะย่องเข้าประชิดเป้าหมาย!",
    choices: [
      { label: "🌫️ ใช้คาถาพรางตัวกลมกลืนไปกับฝูงชนแล้วค่อยลงมือตอนคนเบียด", correct: true },
      { label: "💨 ร่ายคาถาผลักคนเดินผ่านให้ล้มเพื่อเปิดทาง", correct: false },
      { label: "💡 ยิงแสงวาบให้คนแถวนั้นแสบตาแล้วค่อยล้วง", correct: false },
      { label: "👀 ยืนจ้องกระเป๋าเป้าหมายรอจนคนเดินผ่านหมด", correct: false },
    ],
    passText: "อาศัยจังหวะฝูงชนบังสายตาลงมือได้แนบเนียนสุดๆ!",
    failText: "ทำท่าทางมีพิรุธเกินไปจนคนรอบข้างและเป้าหมายหันมามองกันหมด!",
  },
  {
    prompt: "เป้าหมายกำลังนั่งดื่มบัตเตอร์เบียร์ที่ร้านหม้อใหญ่รั่วและวางถุงเงินไว้ข้างแก้ว!",
    choices: [
      { label: "🔄 สลับถุงเงินจริงกับถุงเหรียญปลอมน้ำหนักเท่ากันตอนเป้าหมายหันสั่งอาหาร", correct: true },
      { label: "🧊 แช่แข็งแก้วบัตเตอร์เบียร์ให้เป้าหมายตกใจแล้วคว้าถุงวิ่งหนี", correct: false },
      { label: "🪶 ลอยถุงเงินขึ้นเพดานร้านแล้วค่อยไปรับตรงประตู", correct: false },
      { label: "🍺 แกล้งทำบัตเตอร์เบียร์หกใส่ตักเป้าหมายแล้วแย่งถุงเงิน", correct: false },
    ],
    passText: "สลับถุงเนียนจนเป้าหมายไม่เอะใจแม้แต่น้อย!",
    failText: "เสียงเหรียญกระทบโต๊ะดังกรุ๊งกริ๊งจนเป้าหมายหันขวับมาจับมือไว้!",
  },
  {
    prompt: "กระเป๋าเสื้อคลุมของเป้าหมายติดกระดิ่งจิ๋วกันขโมยไว้ที่ปากกระเป๋า!",
    choices: [
      { label: "🔕 ร่ายคาถาเก็บเสียง (Silencio) ใส่กระดิ่งก่อนค่อยๆ ล้วงถุงเหรียญ", correct: true },
      { label: "🧲 ใช้แม่เหล็กดึงเหรียญผ่านเนื้อผ้าเสื้อคลุมออกมา", correct: false },
      { label: "🧤 รีบเอานิ้วอุดกระดิ่งข้างหนึ่งแล้วกระชากถุงออกแรงๆ", correct: false },
      { label: "✂️ กรีดก้นกระเป๋าเสื้อคลุมให้เหรียญร่วงลงพื้นแล้วค่อยเก็บ", correct: false },
    ],
    passText: "กระดิ่งเงียบกริบเหมือนไม่มีอยู่จริง ฉกถุงเหรียญออกมาได้สบาย!",
    failText: "กระดิ่งสั่นกรุ๊งกริ๊งลั่นถนนจนเป้าหมายรีบหันมาจับโป๊ะ!",
  },
  {
    prompt: "นกฮูกของเป้าหมายเกาะอยู่บนไหล่และจ้องมองรอบตัวตลอดเวลา!",
    choices: [
      { label: "🥜 โยนเมล็ดธัญพืชหอมๆ ไปอีกฝั่งให้นกฮูกหันไปจิก แล้วลงมือจากมุมอับ", correct: true },
      { label: "🔦 ส่องไฟฉายใส่ตานกฮูกให้มันบินหนีไป", correct: false },
      { label: "🪄 ร่ายคาถาสะกดนิ่งใส่นกฮูกบนไหล่เป้าหมาย", correct: false },
      { label: "💨 เป่าลมใส่นกฮูกให้ขนฟูแล้วค่อยล้วงกระเป๋า", correct: false },
    ],
    passText: "นกฮูกเพลินกับขนมจนไม่ทันมอง คุณฉกถุงเหรียญได้เนียนกริบ!",
    failText: "นกฮูกร้องฮูกๆ พร้อมกระพือปีกจิกมือคุณจนเป้าหมายรู้ตัว!",
  },
  {
    prompt: "เป้าหมายกำลังก้มอ่านป้ายประกาศหางานหน้ากระทรวงเวทมนตร์ คนยืนมุงกันแน่น!",
    choices: [
      { label: "🕵️ ทำทีเข้าไปเบียดอ่านป้ายด้วยแล้วใช้สองนิ้วคีบถุงเงินจากกระเป๋าข้าง", correct: true },
      { label: "📢 ตะโกนว่ามีมังกรหลุดเพื่อให้ทุกคนแตกตื่นแล้ววิ่งตามล้วง", correct: false },
      { label: "🪄 ร่ายคาถาเปิดกระเป๋าเป้าหมายให้ของร่วงกระจายลงพื้น", correct: false },
      { label: "🏃 แทรกตัวตัดหน้าป้ายประกาศแล้วคว้าถุงจากอกเสื้อ", correct: false },
    ],
    passText: "เนียนไปกับฝูงชนหน้าป้ายประกาศ ฉกถุงเงินออกมาได้ไร้รอยขีดข่วน!",
    failText: "ศอกไปชนสีข้างเป้าหมายเต็มๆ จนมันรีบตบกระเป๋าตัวเองเช็กทันที!",
  },
  {
    prompt: "เป้าหมายเพิ่งเบิกเงินออกมาและเก็บไว้ในกระเป๋าด้านในเสื้อคลุมที่มีกระดุมเวท!",
    choices: [
      { label: "🌀 กระซิบคาถาสับสนเบาๆ ตอนเดินสวนกันแล้วปลดกระดุมฉกถุงในเสี้ยววิ", correct: true },
      { label: "🔨 ร่าย Reducto เป่ากระดุมเวทให้หลุดออก", correct: false },
      { label: "🤝 แกล้งเข้าไปกอดทักทายแรงๆ แล้วกระชากเสื้อคลุมออก", correct: false },
      { label: "💧 เสกน้ำราดใส่เสื้อคลุมให้เป้าหมายถอดเสื้อออกก่อน", correct: false },
    ],
    passText: "เป้าหมายมึนไปชั่วครู่ คุณปลดกระดุมและฉกถุงเงินได้ในพริบตา!",
    failText: "คาถาพลาดจังหวะ เป้าหมายไหวตัวทันรีบจับข้อมือคุณไว้แน่น!",
  },
];

function buildSoloStagePayload(session) {
  const heist = SOLO_HEISTS[session.modeKey];
  const stage = heist.stages[session.stageIndex];
  const curChance = Math.max(
    15,
    Math.min(95, heist.baseChancePct + session.bonusPct)
  );
  const logBlock =
    session.logs.length > 0
      ? `📋 **ผลงานที่ผ่านมา:**\n${session.logs.join("\n")}\n\n`
      : "";
  const lootTag = session.lootBonus ? " • 💰 **โบนัสทอง +15%!**" : "";

  const embed = new EmbedBuilder()
    .setTitle(`${heist.title} — ${stage.title}`)
    .setDescription(
      `${logBlock}` +
        `🎯 **โอกาสสำเร็จตอนนี้:** **${curChance}%**${lootTag}\n` +
        `⚡ **สถานการณ์:** ${session.scenario.prompt}\n\n` +
        `*(เลือกถูก **+${heist.passBonusPct}%** • เลือกผิด **-${heist.failPenaltyPct}%**)*`
    )
    .setColor(0xe67e22);

  const rows = session.choices.map((ch, idx) =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`heist:soloact:${session.stageIndex}:${idx}`)
        .setLabel(ch.label)
        .setStyle(ButtonStyle.Primary)
    )
  );
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("heist:cancel_solo")
        .setLabel("ยกเลิกแผน (ไม่ติดคูลดาวน์)")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { content: "", embeds: [embed], components: rows };
}

function buildRobMinigamePayload(session) {
  const embed = new EmbedBuilder()
    .setTitle("🥷 มินิเกมล้วงกระเป๋าเพื่อน — เลือกจังหวะลงมือ!")
    .setDescription(
      `🎯 **เป้าหมาย:** <@${session.targetId}>\n` +
        `🎲 **โอกาสพื้นฐาน:** **40%** *(เลือกถูก **+25% → 65%** • เลือกผิด **-15% → 25%**)*\n` +
        `💥 **พิเศษ:** หากล้วงสำเร็จมีโอกาส **${Math.round(ROB_WIPEOUT_CHANCE * 100)}%** กวาดเงินติดตัวเหยื่อหายหมด **100%!** *(เงินฝากธนาคารปลอดภัย 100%)*\n\n` +
        `⚡ **สถานการณ์:** ${session.scenario.prompt}`
    )
    .setColor(0xe67e22);

  const rows = session.choices.map((ch, idx) =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`heist:robact:${idx}`)
        .setLabel(ch.label)
        .setStyle(ButtonStyle.Primary)
    )
  );
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("heist:cancel_solo")
        .setLabel("เปลี่ยนใจยกเลิก")
        .setEmoji("❌")
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return { content: "", embeds: [embed], components: rows };
}

const DRAGON_HEIST = {
  title: "🐉 ปล้นห้องนิรภัยมังกร (แก๊ง 2–4 คน)",
  minLootPerPerson: 1200,
  maxLootPerPerson: 2500,
  finePerPerson: 500,
  jailMinutes: 120, // จำคุก 2 ชั่วโมง
  bailCost: 5000,
  reason: "ร่วมแก๊งบุกปล้นห้องนิรภัยมังกรกริงกอตส์",
  // โอกาสพื้นฐานตามจำนวนคน (เล่นมินิเกม 3 ด่านบวกเพิ่มได้ถึง +45% สูงสุด 95%!)
  chanceBySize: { 2: 0.35, 3: 0.45, 4: 0.55 },
};

// ===== มินิเกมปฏิบัติการปล้นห้องนิรภัยมังกร 3 ด่าน (สลับคิวรับหน้าที่ทีละคน!) =====
const GANG_HEIST_STAGES = [
  {
    stageNum: 1,
    title: "🚪 ด่านที่ 1/3: ฝ่ายามก็อบลินหน้าประตูนิรภัย",
    passBonusPct: 15,
    failPenaltyPct: 10,
    lootBonus: false,
    scenarios: [
      {
        prompt: "ก็อบลินหัวหน้าเวรถือโคมเดินตรงมาตรวจรายชื่อหน้าทางลงชั้นลึก! ต้องรับมือยังไง?",
        choices: [
          { label: "🧥 สาดผงมืดเปรูแล้วคลุมผ้าคลุมล่องหนย่องผ่าน", correct: true },
          { label: "🪄 ร่ายคาถาปลดอาวุธใส่หัวหน้าเวรพร้อมกันทั้งแก๊ง", correct: false },
          { label: "🗣️ ชวนคุยถ่วงเวลาให้เพื่อนอีกคนแอบเปิดประตูหลัง", correct: false },
          { label: "💰 โยนถุงเหรียญล่อให้หัวหน้าเวรก้มเก็บแล้ววิ่งผ่าน", correct: false },
        ],
        passText: "ย่องผ่านสายตาก็อบลินไปได้แบบไร้ร่องรอย!",
        failText: "ทำเสียงดังจนก็อบลินเริ่มสงสัย รีบกดปุ่มเตือนภัยเบื้องต้น!",
      },
      {
        prompt: "รถรางนิรภัยกำลังพุ่งเข้าโค้ง 'น้ำตกหัวขโมย' ที่จะล้างมนตร์ปลอมตัวออกหมด!",
        choices: [
          { label: "🛡️ ร่ายม่านกันน้ำและคาถาเบรกชะลอรถราง", correct: true },
          { label: "🔥 เสกกำแพงไฟหน้ารถรางเพื่อระเหยน้ำตกให้แห้ง", correct: false },
          { label: "🚀 เร่งคันเร่งเต็มสปีดพุ่งทะลุน้ำตกให้โดนน้ำน้อยที่สุด", correct: false },
          { label: "🧥 กางผ้าคลุมล่องหนคลุมรถรางทั้งคันกันน้ำสาด", correct: false },
        ],
        passText: "เบรกรถรางและกันน้ำตกไว้ได้เนียนกริบ ทั้งแก๊งไม่เปียกสักหยด!",
        failText: "น้ำตกสาดเปียกโชกจนมนตร์ปลอมตัวหลุด ยามด้านล่างเห็นเงาแวบๆ!",
      },
      {
        prompt: "หน้าประตูหินชั้นลึกมียามก็อบลิน 2 ตัวเฝ้าปุ่มสัญญาณเตือนภัยอยู่!",
        choices: [
          { label: "😴 เป่าผงนิทราพร้อมร่ายคาถาเก็บเสียงรอบห้อง", correct: true },
          { label: "⚡ ยิงคาถา Stupefy ใส่ยามทีละตัวจากหลังเสา", correct: false },
          { label: "💥 ร่ายคาถาระเบิดปุ่มสัญญาณเตือนภัยก่อนบุกเข้า", correct: false },
          { label: "🌫️ ปล่อยควันพิษอ่อนๆ ให้ยามไอแล้วรีบวิ่งฝ่าเข้าไป", correct: false },
        ],
        passText: "ยามหลับปุ๋ยทั้งคู่แบบเงียบกริบ ทางสะดวก!",
        failText: "ยามสะดุ้งไหวตัวทันกดออดเตือนภัยดังลั่นโถง!",
      },
      {
        prompt: "ทางเข้าอุโมงค์มังกรมีประตูตรวจจับเวทมนตร์สแกนไม้กายสิทธิ์ที่ไม่ได้ลงทะเบียน!",
        choices: [
          { label: "🧳 เก็บไม้ในกระเป๋าหนังมังกรกันสแกนแล้วปลดล็อกด้วยกุญแจก็อบลินจำลอง", correct: true },
          { label: "🪄 ร่ายไฟไนต์ใส่กรอบประตูสแกนให้ระบบดับลง", correct: false },
          { label: "⚡ โยนไม้กายสิทธิ์ข้ามกรอบประตูไปก่อนแล้วค่อยเดินตาม", correct: false },
          { label: "🛡️ กางเกราะ Protego เดินเรียงแถวผ่านกรอบประตู", correct: false },
        ],
        passText: "ผ่านเครื่องสแกนไม้กายสิทธิ์มาได้แบบไม่ขึ้นไฟแดงแม้แต่ดวงเดียว!",
        failText: "กรอบประตูสแกนส่งเสียงเตือนภัยดังกึกก้อง!",
      },
      {
        prompt: "มีรถรางลาดตระเวนของยามก็อบลินกำลังสวนรางมาจากด้านหน้า!",
        choices: [
          { label: "🔀 สับคันโยกเบี่ยงเข้ารางพักข้างทางแล้วดับตะเกียงรถรางทันที", correct: true },
          { label: "💨 เร่งความเร็วพุ่งชนรถรางยามให้ตกรางไปก่อน", correct: false },
          { label: "🪄 ร่ายคาถาลอยรถรางทั้งคันขึ้นเพดานถ้ำให้ยามลอดผ่าน", correct: false },
          { label: "📣 ตะโกนอ้างว่าเป็นรถรางด่วนของผู้อำนวยการธนาคาร", correct: false },
        ],
        passText: "หลบเข้าซอกรางพักเงียบกริบ รถรางยามแล่นผ่านไปโดยไม่ทันสังเกต!",
        failText: "ยามเห็นประกายไฟจากล้อรถรางจึงรีบแจ้งศูนย์เฝ้าระวัง!",
      },
      {
        prompt: "สะพานหินก่อนถึงห้องมังกรมีตาเวทมนตร์หมุนส่องแสงสีฟ้าตรวจจับผู้บุกรุก!",
        choices: [
          { label: "🪞 ใช้กระจกเวทสะท้อนลำแสงเบี่ยงมุมแล้วให้ทั้งแก๊งย่องชิดราวสะพาน", correct: true },
          { label: "🏹 ยิงคาถาทำลายดวงตาเวทมนตร์ให้แตกกระจาย", correct: false },
          { label: "🏃 รอจังหวะแสงผ่านแล้ววิ่งกรูข้ามสะพานพร้อมกัน", correct: false },
          { label: "🌫️ เสกหมอกหนาทึบคลุมทั่วสะพานแล้วเดินฝ่าไป", correct: false },
        ],
        passText: "เบี่ยงลำแสงได้แม่นยำ ทั้งแก๊งข้ามสะพานเข้าหน้าห้องมังกรสำเร็จ!",
        failText: "ดวงตาเวทจับการรบกวนได้แล้วเปลี่ยนลำแสงเป็นสีแดงแจ้งเตือน!",
      },
      {
        prompt: "หัวหน้ายามก็อบลินตั้งรหัสผ่านเสียงพูดหน้าประตูชั้นในเป็นภาษา 'ก็อบลิ๊ดกุก'!",
        choices: [
          { label: "🎙️ เปิดเสียงที่แอบอัดไว้ด้วยขนนกบันทึกเสียงพร้อมเลียนสำเนียงก็อบลิน", correct: true },
          { label: "🗣️ พูดภาษาพาร์เซลใส่ประตูเผื่อเปิดกลอนโบราณได้", correct: false },
          { label: "🔓 ร่าย Alohomora ขั้นสูงใส่แผ่นหินรับเสียงตรงๆ", correct: false },
          { label: "💥 ใช้คาถาสั่นสะเทือนกระแทกกลอนประตูให้หลุด", correct: false },
        ],
        passText: "ประตูหินยอมรับเสียงรหัสผ่านแล้วเลื่อนเปิดออกอย่างเงียบเชียบ!",
        failText: "ประตูปฏิเสธเสียงรหัสพร้อมส่งสัญญาณแจ้งยามด้านใน!",
      },
    ],
  },
  {
    stageNum: 2,
    title: "🔐 ด่านที่ 2/3: เจาะกลอนตู้นิรภัยมังกร (+โบนัสทอง 20%!)",
    passBonusPct: 15,
    failPenaltyPct: 10,
    lootBonus: true,
    scenarios: [
      {
        prompt: "ประตูตู้นิรภัยมังกรต้องปลดรหัสอักษรรูนและสัมผัสก็อบลินพร้อมกัน!",
        choices: [
          { label: "🔑 ใช้นิ้วก็อบลินจำลองทาบ + ร่าย Alohomora ขั้นสูง", correct: true },
          { label: "🧪 ทาน้ำยาสรรพรสใส่ฝ่ามือเปล่าแล้วกดประทับประตู", correct: false },
          { label: "💣 แปะระเบิดกัมปนาทที่ขอบบานพับประตูเซฟ", correct: false },
          { label: "🔥 ใช้ไฟมังกรจำลองเผากลอนรูนให้ละลาย", correct: false },
        ],
        passText: "กลอนนิรภัยคลายล็อกเปิดกว้าง! เจอหีบทองคำโบนัสซ่อนอยู่ด้านใน (+20% ทอง)!",
        failText: "ปลดกลอนพลาดจนประกายไฟแลบ เสียเวลาเก็บหีบโบนัสไป!",
      },
      {
        prompt: "สมบัติในห้องติดคำสาปเจมินิโอ้ ถ้าแตะผิดชิ้นมันจะแตกลูกหลานร้อนจัดท่วมห้อง!",
        choices: [
          { label: "🧤 ใช้ถุงมือหนังมังกรคีบเฉพาะถุงทองหลักอย่างใจเย็น", correct: true },
          { label: "🧊 ร่ายคาถาแช่แข็งกองสมบัติทั้งหมดก่อนกอบใส่ถุง", correct: false },
          { label: "🪄 ร่าย Accio ดึงถ้วยทองและเหรียญทั้งหมดพุ่งมาพร้อมกัน", correct: false },
          { label: "💧 สาดน้ำเย็นรดสมบัติเพื่อดับความร้อนคำสาป", correct: false },
        ],
        passText: "กวาดทองหลักและหีบลับออกมาได้โดยไม่กระตุ้นคำสาป (+20% ทอง)!",
        failText: "ทองแตกลูกหลานร้อนจี๋กลิ้งเสียงดังสนั่นห้องนิรภัย!",
      },
      {
        prompt: "พื้นห้องนิรภัยเริ่มสั่น กลไกกับดักกำลังจะปิดประตูหินขังแก๊งไว้ข้างใน!",
        choices: [
          { label: "🪄 เสกหินถ่วงกลไกพื้นแล้วค้ำประตูด้วยคาถาตรึง", correct: true },
          { label: "💥 ยิงคาถาระเบิดใส่บานประตูหินให้ค้างอยู่กลางทาง", correct: false },
          { label: "💃 ช่วยกันดันบานประตูหินด้วยมือเปล่าขณะเพื่อนเก็บของ", correct: false },
          { label: "🏃 รีบวิ่งลอดประตูออกมาโดยทิ้งหีบโบนัสไว้ข้างใน", correct: false },
        ],
        passText: "หยุดกลไกทันเวลาพอดี แถมหยิบหีบทองคำติดมือมาได้เพิ่ม (+20% ทอง)!",
        failText: "เกือบโดนประตูหนีบ ต้องทิ้งถุงทองบางส่วนเพื่อมุดออกมา!",
      },
      {
        prompt: "กลางห้องเซฟมีหีบเพชรวางบนแท่นชั่งน้ำหนัก ถ้าหยิบออกตรงๆ ประตูจะล็อกทันที!",
        choices: [
          { label: "⚖️ ชั่งทรายเวทให้หนักเท่าหีบแล้วสลับวางในเสี้ยววินาทีเดียวกัน", correct: true },
          { label: "🪄 ใช้คาถาตรึงแท่นชั่งไว้กับพื้นก่อนยกหีบออก", correct: false },
          { label: "✂️ ตัดสายโซ่ใต้แท่นชั่งน้ำหนักให้ขาดก่อนหยิบ", correct: false },
          { label: "🪶 ลดน้ำหนักหีบให้เบาเป็นศูนย์แล้วค่อยๆ ยกขึ้น", correct: false },
        ],
        passText: "แท่นชั่งไม่ขยับแม้แต่มิลเดียว! คว้าหีบเพชรโบนัสมาได้ครบ (+20% ทอง)!",
        failText: "แท่นชั่งดีดขึ้นจนเสียงหวอเตือนภัยดังสนั่น!",
      },
      {
        prompt: "ในห้องเซฟมีเงาผู้พิทักษ์กริงกอตส์กำลังตื่นขึ้นจากรูปปั้นอัศวินเหล็ก!",
        choices: [
          { label: "✨ ร่ายคาถาตรึงร่าง (Petrificus Totalus) ที่แกนรูนหลังรูปปั้นแล้วรีบขนหีบ", correct: true },
          { label: "🔥 ระดมยิงคาถาเพลิงใส่เกราะเหล็กด้านหน้าให้ละลาย", correct: false },
          { label: "🌫️ โยนผงควันบังตารูปปั้นแล้ววิ่งวนรอบห้อง", correct: false },
          { label: "⚔️ ดวลคาถาปะทะตรงๆ กับอัศวินเหล็กหน้าประตู", correct: false },
        ],
        passText: "รูปปั้นอัศวินหยุดนิ่งเป็นหิน ทั้งแก๊งกวาดหีบโบนัสได้เต็มมือ (+20% ทอง)!",
        failText: "อัศวินเหล็กฟาดดาบกระทบพื้นเสียงดังสนั่น พลาดหีบโบนัสไป!",
      },
      () => makeVaultSumPuzzle("+20% ทอง"),
      () => makeRuneSequencePuzzle("+20% ทอง"),
    ],
  },
  {
    stageNum: 3,
    title: "🐉 ด่านที่ 3/3: หนีมังกรขาวแหกหลังคาธนาคาร!",
    passBonusPct: 15,
    failPenaltyPct: 10,
    lootBonus: false,
    scenarios: [
      {
        prompt: "มังกรขาวเฝ้าตู้นิรภัยตื่นแล้วกำลังอ้าปากพ่นไฟใส่ทั้งแก๊ง! ทำไงดี?!",
        choices: [
          { label: "🔔 เขย่ากระดิ่งเหล็กคลังให้มังกรถอยแล้วกระโดดขึ้นขี่หลัง!", correct: true },
          { label: "💧 ร่ายคาถาสาดน้ำแรงดันสูงดับเปลวไฟมังกรตรงๆ", correct: false },
          { label: "🔦 ยิงแสง Lumos Maxima เข้าตามังกรให้แสบตา", correct: false },
          { label: "🛡️ กางเกราะ Protego ธรรมดารับเปลวไฟมังกร", correct: false },
        ],
        passText: "มังกรยอมถอยและให้ทั้งแก๊งปีนขึ้นหลังได้สำเร็จ!",
        failText: "มังกรโกรธพ่นไฟเฉียดหัวจนทั้งแก๊งวิ่งกระเจิง!",
      },
      {
        prompt: "โซ่ตรวนเหล็กที่ขาหลังมังกรยังล่ามกับเสาหิน ทำให้บินหนีขึ้นฟ้าไม่ได้!",
        choices: [
          { label: "⚡ ร่ายคาถาตัดโซ่ (Diffindo) พร้อมกันแล้วปล่อยมังกรทะยาน!", correct: true },
          { label: "🔓 ร่าย Alohomora ใส่ห่วงโซ่ขนาดยักษ์ทีละข้อ", correct: false },
          { label: "🔥 เผาโซ่เหล็กด้วยคาถาไฟให้อ่อนตัวแล้วดึงออก", correct: false },
          { label: "🧊 เสกน้ำแข็งแช่ขาหลังมังกรให้หดหลุดจากโซ่", correct: false },
        ],
        passText: "โซ่ขาดสะบั้น! มังกรขาวกระพือปีกพุ่งทะยานขึ้นเพดานโถง!",
        failText: "เสียเวลาปลดโซ่นานเกินไปจนมือปราบมารวิ่งกรูเข้ามาใกล้!",
      },
      {
        prompt: "มือปราบมารตั้งแถวปิดประตูหน้าธนาคารกริงกอตส์ไว้หมดแล้ว!",
        choices: [
          { label: "🐉 บังคับมังกรพุ่งทะลุหลังคากระจกโถงใหญ่หนีขึ้นฟ้า!", correct: true },
          { label: "💨 ร่ายหมอกควันแล้วควบมังกรพุ่งฝ่าแถวมือปราบมารออกประตูหน้า", correct: false },
          { label: "🌀 หายตัว (Apparate) ออกจากกลางโถงนิรภัยที่มีเขตกันหายตัว", correct: false },
          { label: "🚪 ปล่อยมังกรล่อไว้แล้วเดินปะปนออกประตูหน้าเป็นลูกค้า", correct: false },
        ],
        passText: "มังกรขาวพังหลังคากระจกบินหนีขึ้นท้องฟ้าไปอย่างสุดเท่!",
        failText: "โดนมือปราบมารดักล้อมและยิงคาถาสกัดจนเกือบหนีไม่พ้น!",
      },
      {
        prompt: "มังกรบินพุ่งขึ้นปล่องหินแคบๆ แต่หินย้อยเวทมนตร์กำลังจะร่วงลงมาขวางทาง!",
        choices: [
          { label: "💥 ร่วมกันร่าย Reducto เป่าหินย้อยให้แหลกเป็นฝุ่นเปิดทางบิน!", correct: true },
          { label: "🪶 ร่ายคาถาลอยตัวใส่หินย้อยทีละก้อนให้ลอยค้างไว้", correct: false },
          { label: "🔔 เขย่ากระดิ่งเหล็กให้มังกรหยุดบินกลางปล่องแคบ", correct: false },
          { label: "🛡️ ร่ายเกราะคลุมหัวตัวเองแล้วปล่อยมังกรชนหินย้อยตรงๆ", correct: false },
        ],
        passText: "หินย้อยแตกเป็นผงเปิดฟ้าสว่าง! มังกรทะยานหลุดจากอุโมงค์สำเร็จ!",
        failText: "หินร่วงเฉียดปีกมังกรจนเสียจังหวะ เกือบโดนจับทัน!",
      },
      {
        prompt: "กลุ่มผู้คุมวิญญาณและมือปราบมารขี่ไม้กวาดไล่ตามหลังมังกรเหนือกรุงลอนดอน!",
        choices: [
          { label: "🦌 ร่ายผู้พิทักษ์ (Expecto Patronum) ขับไล่แล้วบินดำดิ่งลงเมฆหมอกหนี!", correct: true },
          { label: "🪙 โปรยเหรียญทองที่ปล้นมาทิ้งกลางอากาศให้ผู้ไล่ล่าหยุดเก็บ", correct: false },
          { label: "⚡ หันหลังยิงคาถาสะกดนิ่งสวนใส่ไม้กวาดทีละคนกลางอากาศ", correct: false },
          { label: "🔥 บังคับมังกรบินวนกลับมาพ่นไฟใส่อาคารกระทรวง", correct: false },
        ],
        passText: "แสงผู้พิทักษ์สว่างวาบสกัดผู้ไล่ล่า ก่อนทั้งแก๊งจะหายลับเข้ากลีบเมฆ!",
        failText: "โดนคาถาติดตามยิงเฉียดหางมังกรจนต้องบินหลบจ้าละหวั่น!",
      },
      {
        prompt: "มังกรเริ่มหมดแรงเหนือทะเลสาบ ต้องลงจอดสละหลังมังกรโดยไม่ให้ถุงทองจมน้ำ!",
        choices: [
          { label: "🪶 ร่าย Arresto Momentum ชะลอแรงตกพร้อมผูกถุงทองกันน้ำแล้วโดดลงทะเลสาบ!", correct: true },
          { label: "🧊 แช่แข็งผิวทะเลสาบให้เป็นลานน้ำแข็งก่อนกระโดดลง", correct: false },
          { label: "🏃 กระโดดลงน้ำไปก่อนแล้วค่อยร่าย Accio ดึงถุงทองจากหลังมังกร", correct: false },
          { label: "🐉 บังคับมังกรบินต่อไปจนถึงตรอกไดแอกอนทั้งที่หมดแรง", correct: false },
        ],
        passText: "ร่อนลงทะเลสาบอย่างนุ่มนวลพร้อมถุงทองครบทุกใบ หนีรอดสมบูรณ์แบบ!",
        failText: "กระแทกผิวน้ำเสียงดังสนั่นจนมือปราบมารตามรอยมาเจอ!",
      },
    ],
  },
];

function clearGangTimers(lobby) {
  if (lobby.timeout) {
    clearTimeout(lobby.timeout);
    lobby.timeout = null;
  }
  if (lobby.stageTimeout) {
    clearTimeout(lobby.stageTimeout);
    lobby.stageTimeout = null;
  }
}

function getGangCurrentChancePct(lobby) {
  const base = Math.round(
    (DRAGON_HEIST.chanceBySize[Math.max(2, lobby.members.length)] || 0.35) * 100
  );
  return Math.max(15, Math.min(95, base + (lobby.bonusPct || 0)));
}

function buildGangStagePayload(lobby) {
  const stageDef = GANG_HEIST_STAGES[lobby.stageIndex];
  const actor = lobby.turnOrder[lobby.stageIndex % lobby.turnOrder.length];
  const curChance = getGangCurrentChancePct(lobby);
  const logBlock =
    lobby.stageLogs.length > 0
      ? `📋 **ความคืบหน้าที่ผ่านมา:**\n${lobby.stageLogs.join("\n")}\n\n`
      : "";
  const lootNote = lobby.lootBonus ? " • 💰 **โบนัสทอง +20%!**" : "";

  const embed = new EmbedBuilder()
    .setTitle(`🐉 ปฏิบัติการปล้นนิรภัยมังกร — ${stageDef.title}`)
    .setDescription(
      `${logBlock}` +
        `🎯 **โอกาสสำเร็จตอนนี้:** **${curChance}%**${lootNote}\n` +
        `👉 **คิวรับหน้าที่ด่านนี้:** <@${actor.id}> *(มีเวลาเลือก **15 วินาที** — ไม่กดสุ่มเลือกให้!)*\n\n` +
        `⚡ **สถานการณ์:** ${lobby.currentScenario.prompt}`
    )
    .setColor(0xe67e22)
    .setFooter({
      text: `ด่าน ${stageDef.stageNum}/3 • ผ่าน +${stageDef.passBonusPct}% / พลาด -${stageDef.failPenaltyPct}%`,
    });

  const rows = lobby.currentChoices.map((ch, idx) =>
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`heist:gang:act:${lobby.id}:${lobby.stageIndex}:${idx}`)
        .setLabel(ch.label)
        .setStyle(ButtonStyle.Primary)
    )
  );

  return {
    content: `👉 ด่านที่ ${stageDef.stageNum}/3 — ตาของ <@${actor.id}> เลือกแผนด่วนใน 15 วิ!`,
    embeds: [embed],
    components: rows,
  };
}

function prepareGangStage(lobby, stageIndex) {
  const stageDef = GANG_HEIST_STAGES[stageIndex];
  const { scenario, choices } = pickScenarioAndChoices(
    stageDef.scenarios,
    `gang:${lobby.hostId}:s${stageIndex}`
  );
  lobby.stageIndex = stageIndex;
  lobby.currentScenario = scenario;
  lobby.currentChoices = choices;
}

function scheduleGangStageTimeout(lobby) {
  if (lobby.stageTimeout) clearTimeout(lobby.stageTimeout);
  const expectedStage = lobby.stageIndex;
  lobby.stageTimeout = setTimeout(async () => {
    const live = gangLobbies.get(lobby.id);
    if (!live || live.status !== "playing" || live.stageIndex !== expectedStage) {
      return;
    }
    const autoIdx = randInt(0, live.currentChoices.length - 1);
    await resolveGangStagePick(live, autoIdx, null, true);
  }, GANG_STAGE_TIMEOUT_MS);
  lobby.stageTimeout.unref?.();
}

async function finishGangHeist(lobby, interaction = null) {
  clearGangTimers(lobby);
  gangLobbies.delete(lobby.id);
  lobby.status = "finished";

  const crimeStats = loadCrimeStats();
  const now = Date.now();
  const memberIds = lobby.members.map((m) => m.id);
  const targetPct = getGangCurrentChancePct(lobby);
  const gangRollPct = randInt(1, 100);
  const success = gangRollPct <= targetPct;
  const lootMult = lobby.lootBonus ? 1.2 : 1.0;

  for (const uid of memberIds) {
    const u = getCrimeUser(crimeStats, uid);
    u.lastHeist = now;
    u.heistsTotal += 1;
  }

  const stageSummary = lobby.stageLogs.join("\n");

  if (success) {
    const eco = loadEconomy();
    const lootLines = [];
    for (const uid of memberIds) {
      const baseLoot = randInt(
        DRAGON_HEIST.minLootPerPerson,
        DRAGON_HEIST.maxLootPerPerson
      );
      const loot = Math.round(baseLoot * lootMult);
      const uEco = getEconomyUser(eco, uid);
      uEco.galleons += loot;
      const uCrime = getCrimeUser(crimeStats, uid);
      uCrime.heistsWon += 1;
      uCrime.totalStolen += loot;
      lootLines.push(
        `• <@${uid}> รับส่วนแบ่ง **+${fmt(loot)} G** *(รวม ${fmt(uEco.galleons)} G)*`
      );
    }
    saveEconomy(eco);
    saveCrimeStats(crimeStats);

    const payload = {
      content: "",
      embeds: [
        new EmbedBuilder()
          .setTitle("🐉💰 ปล้นห้องนิรภัยมังกรสำเร็จระดับตำนาน!!")
          .setDescription(
            `📋 **สรุปปฏิบัติการ 3 ด่าน:**\n${stageSummary}\n\n` +
              `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${gangRollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*${lobby.lootBonus ? " • 💰 **โบนัสทองด่าน 2 (+20%)!**" : ""}\n` +
              `แก๊ง ${memberIds.length} คนขี่มังกรขาวแหกหลังคาธนาคารกริงกอตส์หนีออกมาได้พร้อมทองเต็มกระเป๋า!!\n\n` +
              `${lootLines.join("\n")}\n\n` +
              "⏱️ *คูลดาวน์ปล้นธนาคาร: **10 นาที***"
          )
          .setColor(0x2ecc71),
      ],
      components: [],
    };
    if (interaction && !interaction.replied && !interaction.deferred) {
      await interaction.update(payload).catch(async () => {
        await lobby.message?.edit(payload).catch(() => {});
      });
    } else {
      await lobby.message?.edit(payload).catch(() => {});
    }
  } else {
    saveCrimeStats(crimeStats);
    const eco = loadEconomy();
    const fineLines = [];
    for (const uid of memberIds) {
      const uEco = getEconomyUser(eco, uid);
      const removed = Math.min(uEco.galleons, DRAGON_HEIST.finePerPerson);
      uEco.galleons -= removed;
      fineLines.push(
        `• <@${uid}> โดนปรับ **-${fmt(removed)} G** *(คงเหลือ ${fmt(uEco.galleons)} G)*`
      );
    }
    saveEconomy(eco);

    const payload = {
      content: "",
      embeds: [
        new EmbedBuilder()
          .setTitle("🐉⛓️ ปล้นนิรภัยมังกรล้มเหลว! โดนรวบเข้าอัซคาบันยกแก๊ง!!")
          .setDescription(
            `📋 **สรุปปฏิบัติการ 3 ด่าน:**\n${stageSummary}\n\n` +
              `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${gangRollPct}%** *(ต้อง ≤ ${targetPct}% — ไม่ผ่าน!)*\n` +
              `มังกรพ่นไฟดักทางหนีจนมือปราบมารบุกจับได้ครบทั้ง ${memberIds.length} คน!\n\n` +
              `${fineLines.join("\n")}\n\n` +
              `⛓️ **ทุกคนถูกส่งเข้าคุกอัซคาบัน ${formatMinutesLabel(DRAGON_HEIST.jailMinutes)}** *(ค่าประกันตัวคนละ **${fmt(DRAGON_HEIST.bailCost)} G**)*`
          )
          .setColor(0xe74c3c),
      ],
      components: [],
    };
    // ตอบ interaction ก่อนทันที (กันหมดเวลา 3 วิของ Discord) แล้วค่อยส่งหมายจับเข้าห้องคุก
    if (interaction && !interaction.replied && !interaction.deferred) {
      await interaction.update(payload).catch(async () => {
        await lobby.message?.edit(payload).catch(() => {});
      });
    } else {
      await lobby.message?.edit(payload).catch(() => {});
    }

    await sendGroupToJail(lobby.client, memberIds, {
      minutes: DRAGON_HEIST.jailMinutes,
      bailCost: DRAGON_HEIST.bailCost,
      reason: DRAGON_HEIST.reason,
      guildId: lobby.message?.guildId || null,
    });
  }

  if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
}

async function resolveGangStagePick(lobby, choiceIdx, interaction = null, timedOut = false) {
  if (lobby.stageTimeout) {
    clearTimeout(lobby.stageTimeout);
    lobby.stageTimeout = null;
  }
  const stageDef = GANG_HEIST_STAGES[lobby.stageIndex];
  const actor = lobby.turnOrder[lobby.stageIndex % lobby.turnOrder.length];
  const picked = lobby.currentChoices[choiceIdx] || lobby.currentChoices[0];
  const timeoutTag = timedOut ? " *(หมดเวลา 15 วิ สุ่มเลือกให้)*" : "";

  if (picked.correct) {
    lobby.bonusPct = (lobby.bonusPct || 0) + stageDef.passBonusPct;
    if (stageDef.lootBonus) lobby.lootBonus = true;
    lobby.stageLogs.push(
      `✅ **ด่าน ${stageDef.stageNum}** (<@${actor.id}>${timeoutTag}): ${lobby.currentScenario.passText} *(+${stageDef.passBonusPct}%${stageDef.lootBonus ? ", ทอง +20%" : ""})*`
    );
  } else {
    lobby.bonusPct = (lobby.bonusPct || 0) - stageDef.failPenaltyPct;
    lobby.stageLogs.push(
      `❌ **ด่าน ${stageDef.stageNum}** (<@${actor.id}>${timeoutTag}): ${lobby.currentScenario.failText} *(-${stageDef.failPenaltyPct}%)*`
    );
  }

  if (lobby.stageIndex + 1 >= GANG_HEIST_STAGES.length) {
    await finishGangHeist(lobby, interaction);
    return;
  }

  prepareGangStage(lobby, lobby.stageIndex + 1);
  const nextPayload = buildGangStagePayload(lobby);
  if (interaction && !interaction.replied && !interaction.deferred) {
    await interaction.update(nextPayload).catch(async () => {
      await lobby.message?.edit(nextPayload).catch(() => {});
    });
  } else {
    await lobby.message?.edit(nextPayload).catch(() => {});
  }
  scheduleGangStageTimeout(lobby);
}

// ===== แผงหลักห้อง #ปล้น =====
function buildHeistPanelPayload() {
  const banner = buildHeistBannerAttachment();

  const embed = new EmbedBuilder()
    .setTitle("🏦 แหล่งซ่องสุมแก๊งปล้นกริงกอตส์ | Gringotts Heist")
    .setDescription(
      "อยากรวยทางลัดก็เลือกแผนปล้นด้านล่างได้เลย! *(ถ้าพลาดโดนมือปราบมารรวบส่งเข้า **⛓️ คุกอัซคาบัน** ทันที!)*\n\n" +
        "• ⚡ **ฉกหน้าเคาน์เตอร์ (ด่วน • ไม่ต้องเล่นมินิเกม!)** — โอกาส **70%** • ได้ `100–220 G` *(พลาดปรับ `100 G` + คุก `1 ชม.` • ประกัน `500 G`)*\n" +
        "• 🔦 **ตู้นิรภัยชั้นตื้น (เดี่ยว • มินิเกม 1 ด่าน)** — โอกาส **35–75%** • ได้ `300–600 G` *(พลาดปรับ `200 G` + คุก `1 ชม.` • ประกัน `1,000 G`)*\n" +
        "• 💣 **เจาะเซฟก็อบลิน (เดี่ยว • มินิเกม 2 ด่าน)** — โอกาส **15–75%** • ได้ `800–1,500 G` *(+โบนัสทอง 15%! / พลาดปรับ `400 G` + คุก `1 ชม. 30 นาที` • ประกัน `2,000 G`)*\n" +
        "• 🐉 **นิรภัยมังกร (แก๊ง 2–4 คน • มินิเกม 3 ด่าน)** — โอกาสสูงสุด **80–95%** • รับคนละ `1,200–2,500 G` *(+โบนัสทอง 20%! / พลาดปรับ `500 G` + คุกยกแก๊ง `2 ชม.` • ประกันคนละ `5,000 G`)*\n" +
        `• 🥷 **ล้วงกระเป๋าเพื่อน (มินิเกม 1 ด่าน)** — โอกาส **25–65%** • ฉก \`10–20%\` (สูงสุด \`600 G\`) **+ โอกาส ${Math.round(ROB_WIPEOUT_CHANCE * 100)}% 💥 กวาดเงินติดตัวหมดเกลี้ยง 100%!** *(พลาดจ่ายเหยื่อ \`250 G\` + คุก \`1 ชม.\`)*\n\n` +
        "🔐 *คำเตือน: เงินสดที่ไม่ได้ฝากมีโอกาสโดนล้วงหายหมด! ฝากเก็บไว้ใน **#ธนาคารกริงกอตส์** ปลอดภัย 100% ไม่หายแน่นอน*\n" +
        "⏱️ *คูลดาวน์ปล้นธนาคาร **10 นาที** • คูลดาวน์ล้วงกระเป๋าเพื่อน **15 นาที** (มีโล่กันโดนปล้นซ้ำ 30 นาที)*"
    )
    .setColor(0xc0392b);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:solo:quick")
      .setLabel("ฉกด่วน (ไม่ต้องเล่นเกม)")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("heist:solo:shallow")
      .setLabel("นิรภัยตื้น (1 ด่าน)")
      .setEmoji("🔦")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("heist:solo:goblin")
      .setLabel("เซฟก็อบลิน (2 ด่าน)")
      .setEmoji("💣")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:gang:create")
      .setLabel("นิรภัยมังกร (แก๊ง)")
      .setEmoji("🐉")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:rob:menu")
      .setLabel("ล้วงกระเป๋า (1 ด่าน)")
      .setEmoji("🥷")
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:stats")
      .setLabel("ประวัติอาชญากร")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("heist:leaderboard")
      .setLabel("อันดับโจรตัวพ่อ")
      .setEmoji("🏆")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("bank:menu:bal")
      .setLabel("เช็กบัญชีธนาคาร")
      .setEmoji("🏦")
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2],
    files: banner ? [banner.attachment] : [],
  };
}

// ===== มุมมอง Lobby แก๊งปล้นห้องนิรภัยมังกร =====
function buildGangLobbyPayload(lobby) {
  const count = lobby.members.length;
  const chancePct = Math.round(
    (DRAGON_HEIST.chanceBySize[Math.max(2, count)] || 0.45) * 100
  );
  const memberLines = lobby.members.map(
    (m, i) => `${i + 1}. <@${m.id}>${m.id === lobby.hostId ? " *(หัวหน้าแก๊ง)*" : ""}`
  );

  const embed = new EmbedBuilder()
    .setTitle(`🐉 รวมพลแก๊งปล้นห้องนิรภัยมังกร (${count}/${GANG_MAX_MEMBERS} คน)`)
    .setDescription(
      `💰 **เป้าหมาย:** กวาดทองคนละ **${fmt(DRAGON_HEIST.minLootPerPerson)}–${fmt(DRAGON_HEIST.maxLootPerPerson)} G** *(+โบนัสทอง **20%** ถ้าผ่านด่าน 2!)*\n` +
        `🎮 **มินิเกมแก๊ง 3 ด่าน:** สลับคิวรับหน้าที่ทีละคน (ด่านละ 15 วิ) — ผ่านแต่ละด่าน **+15%** / พลาด **-10%**\n` +
        `🎯 **โอกาสเริ่มต้นตอนนี้:** **${count >= 2 ? `${chancePct}%` : "รอสมาชิกอย่างน้อย 2 คน"}** *(ผ่านครบ 3 ด่านพุ่งเป็น **${Math.min(95, chancePct + 45)}%**!)*\n` +
        `⛓️ **ถ้าพลาด:** เสียค่าปรับคนละ **${fmt(DRAGON_HEIST.finePerPerson)} G** + เข้าคุกอัซคาบันยกแก๊ง **${formatMinutesLabel(DRAGON_HEIST.jailMinutes)}**!\n\n` +
        `🎭 **สมาชิกในแก๊ง:**\n${memberLines.join("\n")}\n\n` +
        "⏱️ *Lobby หมดอายุใน 2 นาที*"
    )
    .setColor(0xc0392b);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`heist:gang:join:${lobby.id}`)
      .setLabel("เข้าร่วมแก๊ง")
      .setEmoji("🎭")
      .setStyle(ButtonStyle.Success)
      .setDisabled(count >= GANG_MAX_MEMBERS),
    new ButtonBuilder()
      .setCustomId(`heist:gang:start:${lobby.id}`)
      .setLabel("ลุยปล้นเลย!")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(count < 2),
    new ButtonBuilder()
      .setCustomId(`heist:gang:leave:${lobby.id}`)
      .setLabel("ถอนตัว")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`heist:gang:cancel:${lobby.id}`)
      .setLabel("ยกเลิกแผน")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  return { content: "", embeds: [embed], components: [row] };
}

function buildCrimeProfileEmbed(userId, displayName) {
  const stats = loadCrimeStats();
  const u = getCrimeUser(stats, userId);
  const now = Date.now();
  const heistCd = Math.max(0, HEIST_COOLDOWN_MS - (now - u.lastHeist));
  const robCd = Math.max(0, ROB_COOLDOWN_MS - (now - u.lastRob));

  return new EmbedBuilder()
    .setTitle(`📜 แฟ้มอาชญากรของ ${displayName}`)
    .setDescription(
      `💰 **เงินที่ปล้นมาได้ทั้งหมด:** **${fmt(u.totalStolen)} G**\n` +
        `🏦 ปล้นธนาคาร: **${u.heistsTotal}** ครั้ง (สำเร็จ **${u.heistsWon}** ครั้ง)\n` +
        `🥷 ล้วงกระเป๋าเพื่อน: **${u.robsTotal}** ครั้ง (สำเร็จ **${u.robsWon}** ครั้ง)\n` +
        `⛓️ เคยติดคุกอัซคาบัน: **${u.timesJailed}** ครั้ง • 🔓 แหกคุกสำเร็จ: **${u.escapesWon}** ครั้ง\n\n` +
        `⏱️ คูลดาวน์ปล้นธนาคาร: ${heistCd > 0 ? `⏳ เหลือ **${formatDuration(heistCd)}**` : "✅ **พร้อมลุย**"}\n` +
        `⏱️ คูลดาวน์ล้วงกระเป๋าเพื่อน: ${robCd > 0 ? `⏳ เหลือ **${formatDuration(robCd)}**` : "✅ **พร้อมลุย**"}`
    )
    .setColor(0xc0392b);
}

function buildCrimeLeaderboardEmbed() {
  const stats = loadCrimeStats();
  const entries = Object.entries(stats)
    .filter(([, u]) => u && (u.totalStolen || 0) > 0)
    .sort((a, b) => (b[1].totalStolen || 0) - (a[1].totalStolen || 0));

  if (entries.length === 0) {
    return new EmbedBuilder()
      .setTitle("🏆 อันดับโจรตัวพ่อแห่งโลกเวทมนตร์")
      .setDescription("ยังไม่มีใครปล้นสำเร็จเลยเพื่อน ลองประเดิมสักตู้ดิ๊!")
      .setColor(0xc0392b);
  }

  const medals = ["🥇", "🥈", "🥉"];
  const lines = entries.slice(0, 10).map(([uid, u], idx) => {
    const icon = medals[idx] || `**${idx + 1}.**`;
    return `${icon} <@${uid}> — ปล้นรวม **${fmt(u.totalStolen)} G** *(ติดคุก ${u.timesJailed} • แหกคุก ${u.escapesWon})*`;
  });

  return new EmbedBuilder()
    .setTitle("🏆 อันดับโจรตัวพ่อแห่งโลกเวทมนตร์ (Top 10)")
    .setDescription(lines.join("\n"))
    .setColor(0xf1c40f);
}

// ===== คำสั่งพิมพ์ !heist / !ปล้น / !rob =====
async function handleHeistCommand(message) {
  return message.reply(buildHeistPanelPayload());
}

// ===== จัดการปุ่มกด & เมนูทั้งหมดของระบบปล้น =====
async function handleHeistInteraction(interaction) {
  if (!interaction.customId?.startsWith("heist:")) return false;

  const userId = interaction.user.id;
  const displayName =
    interaction.member?.displayName ||
    interaction.user.displayName ||
    interaction.user.username;

  // ===== User Select Menu: เลือกเหยื่อล้วงกระเป๋า =====
  if (interaction.isUserSelectMenu()) {
    if (interaction.customId !== "heist:rob:select") return false;
    const targetUser = interaction.users.first();
    if (!targetUser || targetUser.bot) {
      await interaction.update({
        content: "❌ ล้วงกระเป๋าบอทไม่ได้นะเพื่อน บอทไม่มีกระเป๋า!",
        embeds: [],
        components: [],
      });
      return true;
    }
    if (targetUser.id === userId) {
      await interaction.update({
        content: "❌ ล้วงกระเป๋าตัวเองทำไมวะเพื่อน 555",
        embeds: [],
        components: [],
      });
      return true;
    }

    const crimeStats = loadCrimeStats();
    const thief = getCrimeUser(crimeStats, userId);
    const victimCrime = getCrimeUser(crimeStats, targetUser.id);
    const now = Date.now();

    const robCd = ROB_COOLDOWN_MS - (now - thief.lastRob);
    if (robCd > 0) {
      await interaction.update({
        content: `⏳ มึงเพิ่งไปล้วงกระเป๋าเพื่อนมาหยกๆ รออีก **${formatDuration(robCd)}**`,
        embeds: [],
        components: [],
      });
      return true;
    }

    if (getJailStatus(targetUser.id).jailed) {
      await interaction.update({
        content: `⛓️ <@${targetUser.id}> อยู่ในคุกอัซคาบันตอนนี้ เข้าไปล้วงกระเป๋าไม่ได้นะเพื่อน!`,
        embeds: [],
        components: [],
      });
      return true;
    }

    if (victimCrime.robShieldUntil > now) {
      await interaction.update({
        content: `🛡️ <@${targetUser.id}> เพิ่งโดนปล้นไปและมีโล่คุ้มครองอยู่ (เหลืออีก **${formatDuration(victimCrime.robShieldUntil - now)}**) เปลี่ยนเป้าหมายเถอะเพื่อน`,
        embeds: [],
        components: [],
      });
      return true;
    }

    const eco = loadEconomy();
    const victimEco = getEconomyUser(eco, targetUser.id);
    if (victimEco.galleons < ROB_MIN_TARGET_GOLD) {
      const bankNote =
        victimEco.bankBalance > 0
          ? `🏦 <@${targetUser.id}> ฝากเงินเก็บในตู้นิรภัยธนาคารไว้ปลอดภัยแล้ว! เหลือเงินติดตัวแค่ **${fmt(victimEco.galleons)} G** (ต่ำกว่า ${fmt(ROB_MIN_TARGET_GOLD)} G) ล้วงไม่ได้เพื่อน!`
          : `💸 <@${targetUser.id}> มีเงินติดตัวแค่ **${fmt(victimEco.galleons)} G** (ต่ำกว่า ${fmt(ROB_MIN_TARGET_GOLD)} G) สงสารเพื่อนเถอะอย่าไปปล้นคนจนเลย!`;
      await interaction.update({
        content: bankNote,
        embeds: [],
        components: [],
      });
      return true;
    }

    // เริ่มมินิเกมล้วงกระเป๋าเพื่อน 1 ด่าน!
    const { scenario, choices: shuffled } = pickScenarioAndChoices(
      ROB_MINIGAME_SCENARIOS,
      `rob:${userId}`
    );
    const session = {
      kind: "rob",
      targetId: targetUser.id,
      scenario,
      choices: shuffled,
      createdAt: Date.now(),
    };
    soloHeistSessions.set(userId, session);
    await interaction.update(buildRobMinigamePayload(session));
    return true;
  }

  if (!interaction.isButton()) return false;

  const parts = interaction.customId.split(":");
  const action = parts[1];

  // ===== สถิติ & อันดับ =====
  if (action === "stats") {
    await interaction.reply({
      embeds: [buildCrimeProfileEmbed(userId, displayName)],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === "leaderboard") {
    await interaction.reply({
      embeds: [buildCrimeLeaderboardEmbed()],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ===== ยกเลิกมินิเกมปล้นเดี่ยว/ล้วงกระเป๋า =====
  if (action === "cancel_solo") {
    soloHeistSessions.delete(userId);
    await interaction.update({
      content: "❌ ยกเลิกแผนปล้นเรียบร้อยแล้ว (ไม่ติดคูลดาวน์)",
      embeds: [],
      components: [],
    });
    return true;
  }

  // ===== ตัดสินผลมินิเกมล้วงกระเป๋าเพื่อน =====
  if (action === "robact") {
    const pickIdx = parseInt(parts[2], 10);
    const session = soloHeistSessions.get(userId);
    if (
      !session ||
      session.kind !== "rob" ||
      Date.now() - session.createdAt > SOLO_SESSION_TTL_MS
    ) {
      soloHeistSessions.delete(userId);
      await interaction.update({
        content: "⌛ มินิเกมล้วงกระเป๋าหมดเวลาแล้วเพื่อน กดเลือกเป้าหมายใหม่จากแผงได้เลย",
        embeds: [],
        components: [],
      });
      return true;
    }
    soloHeistSessions.delete(userId);

    const targetId = session.targetId;
    const picked = session.choices[pickIdx] || session.choices[0];

    const crimeStats = loadCrimeStats();
    const thief = getCrimeUser(crimeStats, userId);
    const victimCrime = getCrimeUser(crimeStats, targetId);
    const now = Date.now();

    if (ROB_COOLDOWN_MS - (now - thief.lastRob) > 0) {
      await interaction.update({
        content: "⏳ ยังติดคูลดาวน์ล้วงกระเป๋าอยู่เพื่อน!",
        embeds: [],
        components: [],
      });
      return true;
    }
    if (getJailStatus(targetId).jailed || victimCrime.robShieldUntil > now) {
      await interaction.update({
        content: `🛡️ <@${targetId}> ติดโล่คุ้มครองหรือเข้าคุกไปแล้ว เปลี่ยนเป้าหมายเถอะเพื่อน`,
        embeds: [],
        components: [],
      });
      return true;
    }

    const eco = loadEconomy();
    const victimEco = getEconomyUser(eco, targetId);
    if (victimEco.galleons < ROB_MIN_TARGET_GOLD) {
      await interaction.update({
        content: `💸 <@${targetId}> มีเงินเหลือต่ำกว่า ${fmt(ROB_MIN_TARGET_GOLD)} G แล้ว ปล้นไม่ได้!`,
        embeds: [],
        components: [],
      });
      return true;
    }

    const targetPct = picked.correct ? 65 : 25;
    const stageLine = picked.correct
      ? `✅ **มินิเกมผ่าน (+25%):** ${session.scenario.passText}`
      : `❌ **มินิเกมพลาด (-15%):** ${session.scenario.failText}`;

    thief.lastRob = now;
    thief.robsTotal += 1;
    const robRollPct = randInt(1, 100);
    const success = robRollPct <= targetPct;

    if (success) {
      const isWipeout = Math.random() < ROB_WIPEOUT_CHANCE;
      let actualStolen;
      if (isWipeout) {
        // 💥 กวาดเงินติดตัวทั้งหมด 100%! (เงินที่ฝากไว้ใน bankBalance ปลอดภัย 100% ไม่ถูกแตะ!)
        actualStolen = victimEco.galleons;
      } else {
        const pct = randInt(10, 20) / 100;
        const stolen = Math.max(
          80,
          Math.min(600, Math.floor(victimEco.galleons * pct))
        );
        actualStolen = Math.min(victimEco.galleons, stolen);
      }

      const thiefEco = getEconomyUser(eco, userId);
      victimEco.galleons -= actualStolen;
      thiefEco.galleons += actualStolen;
      saveEconomy(eco);

      thief.robsWon += 1;
      thief.totalStolen += actualStolen;
      victimCrime.robShieldUntil = now + ROB_SHIELD_MS;
      saveCrimeStats(crimeStats);

      if (isWipeout) {
        await interaction.update({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setTitle("💥🥷 JACKPOT!! กวาดเงินติดตัวเหยื่อหมดเกลี้ยง 100%!!")
              .setDescription(
                `${stageLine}\n` +
                  `🎲 **ผลสุ่ม:** ทอยได้ **${robRollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*\n` +
                  `🔥 **คริติคอลโจร (${Math.round(ROB_WIPEOUT_CHANCE * 100)}%):** เหยื่อไม่ได้ฝากเงินเข้าธนาคาร คุณกวาดเงินติดตัวทั้งหมดของ <@${targetId}> มาเกลี้ยง **+${fmt(actualStolen)} G**!! *(เหยื่อเหลือติดตัว 0 G!)*\n\n` +
                  `💰 เงินคงเหลือของคุณ: **${fmt(thiefEco.galleons)} G**\n` +
                  `🔐 *(เงินฝากในตู้นิรภัยธนาคารของเหยื่อยังคงปลอดภัย 100%)*\n` +
                  `⏱️ คูลดาวน์ล้วงกระเป๋าเพื่อน: **15 นาที**`
              )
              .setColor(0xf1c40f),
          ],
          components: [],
        });

        await interaction.channel
          ?.send(
            `🚨💀 **กวาดเรียบหมดกระเป๋า 100%!!** <@${userId}> แอบล้วงกระเป๋า <@${targetId}> ติดคริติคอลโจร *(สุ่มได้ ${robRollPct}%/${targetPct}%)* กวาดเงินติดตัวไปเกลี้ยง **${fmt(actualStolen)} G** *(เหลือติดตัว 0 G! — ไม่อยากเงินหายหมด รีบเอาเงินไปฝากที่ **#ธนาคารกริงกอตส์** นะเพื่อน!)*`
          )
          .catch(() => {});
      } else {
        await interaction.update({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setTitle("🥷 ล้วงกระเป๋าสำเร็จแบบเนียนกริบ!")
              .setDescription(
                `${stageLine}\n` +
                  `🎲 **ผลสุ่ม:** ทอยได้ **${robRollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*\n\n` +
                  `คุณแอบย่องเข้าไปฉกเงินติดตัวจาก <@${targetId}> มาได้ **+${fmt(actualStolen)} G**!\n` +
                  `💰 เงินคงเหลือของคุณ: **${fmt(thiefEco.galleons)} G**\n` +
                  `⏱️ คูลดาวน์ล้วงกระเป๋าเพื่อน: **15 นาที**`
              )
              .setColor(0x2ecc71),
          ],
          components: [],
        });

        await interaction.channel
          ?.send(
            `🥷💸 **จับขโมยเร็ว!!** <@${userId}> แอบล้วงกระเป๋า <@${targetId}> สำเร็จ *(สุ่มได้ ${robRollPct}%/${targetPct}%)* ฉกเงินติดตัวไป **${fmt(actualStolen)} G**!`
          )
          .catch(() => {});
      }
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    } else {
      const compPay = 250;
      const thiefEco = getEconomyUser(eco, userId);
      const paid = Math.min(thiefEco.galleons, compPay);
      thiefEco.galleons -= paid;
      victimEco.galleons += paid;
      saveEconomy(eco);
      saveCrimeStats(crimeStats);

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🚨 ล้วงกระเป๋าพลาด! โดนจับคาหนังคาเขา!")
            .setDescription(
              `${stageLine}\n` +
                `🎲 **ผลสุ่ม:** ทอยได้ **${robRollPct}%** *(ต้อง ≤ ${targetPct}% — ไม่ผ่าน!)*\n\n` +
                `<@${targetId}> รู้ตัวทันและร่ายคาถาจับมัดส่งมือปราบมาร!\n` +
                `💸 โดนยึดค่าทำขวัญให้เหยื่อ: **-${fmt(paid)} G** *(คงเหลือ **${fmt(thiefEco.galleons)} G**)*\n` +
                `⛓️ ถูกส่งเข้า **คุกอัซคาบัน 1 ชั่วโมง** *(ค่าประกันตัว **350 G**)*`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await sendToJail(interaction.client, userId, {
        minutes: 60,
        bailCost: 350,
        reason: `พยายามล้วงกระเป๋าเพื่อนแล้วโดนจับได้คาหนังคาเขา`,
        guildId: interaction.guildId || null,
      });

      await interaction.channel
        ?.send(
          `🚨⛓️ <@${userId}> แอบล้วงกระเป๋า <@${targetId}> แต่พลาดโดนจับได้ *(สุ่มได้ ${robRollPct}%/${targetPct}%)*! โดนปรับจ่ายค่าทำขวัญ **${fmt(paid)} G** และโดนส่งเข้าคุกอัซคาบัน **1 ชั่วโมง**!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    }
    return true;
  }

  // ===== ตัดสินผลมินิเกมปล้นธนาคารเดี่ยว (shallow 1 ด่าน / goblin 2 ด่าน) =====
  if (action === "soloact") {
    const stageIdx = parseInt(parts[2], 10);
    const pickIdx = parseInt(parts[3], 10);
    const session = soloHeistSessions.get(userId);
    if (
      !session ||
      session.kind !== "solo" ||
      session.stageIndex !== stageIdx ||
      Date.now() - session.createdAt > SOLO_SESSION_TTL_MS
    ) {
      soloHeistSessions.delete(userId);
      await interaction.update({
        content: "⌛ มินิเกมปล้นหมดเวลาแล้วเพื่อน กดเริ่มใหม่จากแผงได้เลย",
        embeds: [],
        components: [],
      });
      return true;
    }

    const heist = SOLO_HEISTS[session.modeKey];
    const stageDef = heist.stages[session.stageIndex];
    const picked = session.choices[pickIdx] || session.choices[0];

    if (picked.correct) {
      session.bonusPct += heist.passBonusPct;
      if (stageDef.lootBonus) session.lootBonus = true;
      session.logs.push(
        `✅ **ด่าน ${session.stageIndex + 1}:** ${session.scenario.passText} *(+${heist.passBonusPct}%${stageDef.lootBonus ? ", ทอง +15%" : ""})*`
      );
    } else {
      session.bonusPct -= heist.failPenaltyPct;
      session.logs.push(
        `❌ **ด่าน ${session.stageIndex + 1}:** ${session.scenario.failText} *(-${heist.failPenaltyPct}%)*`
      );
    }

    // ถ้ายังมีด่านต่อไป -> ไปด่านถัดไปเลย!
    if (session.stageIndex + 1 < heist.stages.length) {
      session.stageIndex += 1;
      const nextStage = heist.stages[session.stageIndex];
      const { scenario: nextScenario, choices: nextChoices } =
        pickScenarioAndChoices(
          nextStage.scenarios,
          `solo:${userId}:${session.modeKey}:s${session.stageIndex}`
        );
      session.scenario = nextScenario;
      session.choices = nextChoices;
      session.createdAt = Date.now();
      await interaction.update(buildSoloStagePayload(session));
      return true;
    }

    // จบทุกด่านแล้ว -> ทอย % ตัดสิน!
    soloHeistSessions.delete(userId);
    const crimeStats = loadCrimeStats();
    const u = getCrimeUser(crimeStats, userId);
    const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
    if (cd > 0) {
      await interaction.update({
        content: `⏳ ยังติดคูลดาวน์ปล้นธนาคารอยู่อีก **${formatDuration(cd)}**`,
        embeds: [],
        components: [],
      });
      return true;
    }

    const targetPct = Math.max(
      15,
      Math.min(95, heist.baseChancePct + session.bonusPct)
    );
    const rollPct = randInt(1, 100);
    const success = rollPct <= targetPct;

    u.lastHeist = Date.now();
    u.heistsTotal += 1;

    if (success) {
      const baseLoot = randInt(heist.minLoot, heist.maxLoot);
      const loot = Math.round(baseLoot * (session.lootBonus ? 1.15 : 1.0));
      const eco = loadEconomy();
      const userEco = getEconomyUser(eco, userId);
      userEco.galleons += loot;
      saveEconomy(eco);

      u.heistsWon += 1;
      u.totalStolen += loot;
      saveCrimeStats(crimeStats);

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(`💰 ปล้นสำเร็จ!! ${heist.title}`)
            .setDescription(
              `📋 **สรุปมินิเกม:**\n${session.logs.join("\n")}\n\n` +
                `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${rollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*${session.lootBonus ? " • 💰 **โบนัสทอง +15%!**" : ""}\n\n` +
                `💰 กวาดเหรียญมาได้: **+${fmt(loot)} G** *(ยอดรวม **${fmt(userEco.galleons)} G**)*\n` +
                `⏱️ คูลดาวน์ปล้นธนาคาร: **10 นาที**`
            )
            .setColor(0x2ecc71),
        ],
        components: [],
      });

      await interaction.channel
        ?.send(
          `🚨💰 **ข่าวด่วนกริงกอตส์!** <@${userId}> บุก **${heist.title}** สำเร็จ *(สุ่มได้ ${rollPct}%/${targetPct}%)* กวาดทองหนีไป **+${fmt(loot)} G**!!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    } else {
      saveCrimeStats(crimeStats);
      const fineRes = removeMoney(userId, heist.fine);

      await interaction.update({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle(`⛓️ ปล้นพลาด! โดนมือปราบมารรวบเข้าอัซคาบัน!`)
            .setDescription(
              `📋 **สรุปมินิเกม:**\n${session.logs.join("\n")}\n\n` +
                `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${rollPct}%** *(ต้อง ≤ ${targetPct}% — ไม่ผ่าน!)*\n` +
                `ก็อบลินล้อมจับส่งกระทรวงเวทมนตร์ทันที!\n\n` +
                `💸 โดนปรับ: **-${fmt(fineRes.removed)} G** *(คงเหลือ **${fmt(fineRes.galleons)} G**)*\n` +
                `⛓️ โทษจำคุก: **${formatMinutesLabel(heist.jailMinutes)}** *(ค่าประกันตัว **${fmt(heist.bailCost)} G**)*`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await sendToJail(interaction.client, userId, {
        minutes: heist.jailMinutes,
        bailCost: heist.bailCost,
        reason: heist.reason,
        guildId: interaction.guildId || null,
      });

      await interaction.channel
        ?.send(
          `🚨⛓️ <@${userId}> บุก **${heist.title}** ไม่สำเร็จ *(สุ่มได้ ${rollPct}%/${targetPct}%)*! โดนปรับ **${fmt(fineRes.removed)} G** และโดนส่งเข้าคุกอัซคาบัน **${formatMinutesLabel(heist.jailMinutes)}**!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    }
    return true;
  }

  // ===== เปิดเมนูเลือกเหยื่อล้วงกระเป๋า =====
  if (action === "rob" && parts[2] === "menu") {
    const crimeStats = loadCrimeStats();
    const thief = getCrimeUser(crimeStats, userId);
    const cd = ROB_COOLDOWN_MS - (Date.now() - thief.lastRob);
    if (cd > 0) {
      await interaction.reply({
        content: `⏳ เพิ่งล้วงกระเป๋าเพื่อนไปหยกๆ รออีก **${formatDuration(cd)}**`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🥷 ล้วงกระเป๋าเพื่อน — เลือกเป้าหมาย")
          .setDescription(
            "เลือกเพื่อนที่ต้องการแอบล้วงกระเป๋าด้านล่าง *(จากนั้นเข้าสู่มินิเกม 1 ด่าน!)*:\n" +
              `• เลือกถูกในมินิเกม: โอกาส **65%** | เลือกผิด: โอกาส **25%**\n` +
              `• สำเร็จ: ฉกเงินติดตัว **10–20%** *(สูงสุด **600 G**)* **+ โอกาส ${Math.round(ROB_WIPEOUT_CHANCE * 100)}% 💥 กวาดเงินติดตัวเหยื่อหายหมด 100%!**\n` +
              `• พลาด: เสียค่าทำขวัญให้เหยื่อ **250 G** + เข้าคุกอัซคาบัน **1 ชั่วโมง**\n` +
              `• 🔐 เงินที่เป้าหมายฝากไว้ในธนาคารปลอดภัย **100%** (ปล้นได้เฉพาะเงินติดตัวตั้งแต่ **${fmt(ROB_MIN_TARGET_GOLD)} G** ขึ้นไป)`
          )
          .setColor(0xe67e22),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder()
            .setCustomId("heist:rob:select")
            .setPlaceholder("เลือกเพื่อนที่จะล้วงกระเป๋า...")
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // ===== ปล้นธนาคารเดี่ยว: quick (วัดดวงทันที ไม่ต้องเล่นเกม) หรือ shallow/goblin (เริ่มมินิเกม!) =====
  if (action === "solo" || action === "exec") {
    const modeKey = parts[2];
    const heist = SOLO_HEISTS[modeKey];
    if (!heist) return false;

    const crimeStats = loadCrimeStats();
    const u = getCrimeUser(crimeStats, userId);
    const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
    if (cd > 0) {
      await interaction.reply({
        content: `⏳ มือปราบมารยังเฝ้าธนาคารเข้มอยู่! รออีก **${formatDuration(cd)}** ค่อยกลับไปปล้นใหม่`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // ถ้ามีมินิเกม (shallow 1 ด่าน / goblin 2 ด่าน) -> เด้งมินิเกมด่านแรกเลย!
    if (!heist.noMinigame) {
      const firstStage = heist.stages[0];
      const { scenario, choices } = pickScenarioAndChoices(
        firstStage.scenarios,
        `solo:${userId}:${modeKey}:s0`
      );
      const session = {
        kind: "solo",
        modeKey,
        stageIndex: 0,
        bonusPct: 0,
        lootBonus: false,
        logs: [],
        scenario,
        choices,
        createdAt: Date.now(),
      };
      soloHeistSessions.set(userId, session);
      await interaction.reply({
        ...buildSoloStagePayload(session),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // โหมดฉกด่วน (quick): ไม่ต้องเล่นมินิเกม กดแล้วทอย % จบทันที!
    const plan = heist.plans[randInt(0, heist.plans.length - 1)];
    const targetPct = Math.round(heist.successChance * 100);
    const rollPct = randInt(1, 100);
    const success = rollPct <= targetPct;

    u.lastHeist = Date.now();
    u.heistsTotal += 1;

    if (success) {
      const loot = randInt(heist.minLoot, heist.maxLoot);
      const eco = loadEconomy();
      const userEco = getEconomyUser(eco, userId);
      userEco.galleons += loot;
      saveEconomy(eco);

      u.heistsWon += 1;
      u.totalStolen += loot;
      saveCrimeStats(crimeStats);

      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(`💰 ปล้นสำเร็จ!! ${heist.title}`)
            .setDescription(
              `🎲 **ผลสุ่ม:** ทอยได้ **${rollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*\n` +
                `แผนที่ใช้: **${plan.label}** ฉกเหรียญหนีออกมาไวมาก!\n\n` +
                `💰 กวาดเหรียญมาได้: **+${fmt(loot)} G** *(ยอดรวม **${fmt(userEco.galleons)} G**)*\n` +
                `⏱️ คูลดาวน์ปล้นธนาคาร: **10 นาที**`
            )
            .setColor(0x2ecc71),
        ],
        flags: MessageFlags.Ephemeral,
      });

      await interaction.channel
        ?.send(
          `🚨💰 **ข่าวด่วนกริงกอตส์!** <@${userId}> บุก **${heist.title}** สำเร็จ *(สุ่มได้ ${rollPct}%/${targetPct}%)* ฉกเหรียญหนีไป **+${fmt(loot)} G**!!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    } else {
      saveCrimeStats(crimeStats);
      const fineRes = removeMoney(userId, heist.fine);

      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(`⛓️ ปล้นพลาด! โดนมือปราบมารรวบเข้าอัซคาบัน!`)
            .setDescription(
              `🎲 **ผลสุ่ม:** ทอยได้ **${rollPct}%** *(ต้อง ≤ ${targetPct}% — ไม่ผ่าน!)*\n` +
                `สัญญาณเตือนภัยดังลั่นระหว่าง **${plan.label}** ก็อบลินล้อมจับส่งกระทรวงเวทมนตร์ทันที!\n\n` +
                `💸 โดนปรับ: **-${fmt(fineRes.removed)} G** *(คงเหลือ **${fmt(fineRes.galleons)} G**)*\n` +
                `⛓️ โทษจำคุก: **${formatMinutesLabel(heist.jailMinutes)}** *(ค่าประกันตัว **${fmt(heist.bailCost)} G**)*`
            )
            .setColor(0xe74c3c),
        ],
        flags: MessageFlags.Ephemeral,
      });

      await sendToJail(interaction.client, userId, {
        minutes: heist.jailMinutes,
        bailCost: heist.bailCost,
        reason: heist.reason,
        guildId: interaction.guildId || null,
      });

      await interaction.channel
        ?.send(
          `🚨⛓️ <@${userId}> บุก **${heist.title}** ไม่สำเร็จ *(สุ่มได้ ${rollPct}%/${targetPct}%)*! โดนปรับ **${fmt(fineRes.removed)} G** และโดนส่งเข้าคุกอัซคาบัน **${formatMinutesLabel(heist.jailMinutes)}**!`
        )
        .catch(() => {});
      if (onHeistPublicEvent) onHeistPublicEvent(interaction.channelId);
    }
    return true;
  }

  // ===== แก๊งปล้นห้องนิรภัยมังกร (Lobby 2-4 คน) =====
  if (action === "gang") {
    const sub = parts[2];

    if (sub === "create") {
      if (isUserInAnyGangLobby(userId)) {
        await interaction.reply({
          content: "⚠️ มึงอยู่ในแก๊งปล้นอื่นอยู่แล้วเพื่อน ลุยหรือกดถอนตัวก่อนนะ",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const crimeStats = loadCrimeStats();
      const u = getCrimeUser(crimeStats, userId);
      const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
      if (cd > 0) {
        await interaction.reply({
          content: `⏳ ยังติดคูลดาวน์ปล้นธนาคารอยู่อีก **${formatDuration(cd)}**`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      const lobbyId = `${Date.now()}_${gangSeq++}`;
      const lobby = {
        id: lobbyId,
        hostId: userId,
        status: "lobby",
        members: [{ id: userId, name: displayName }],
        channelId: interaction.channelId,
        message: null,
        timeout: null,
        stageTimeout: null,
      };

      await interaction.reply({
        content: "✅ เปิดโต๊ะรวมพลแก๊งปล้นห้องนิรภัยมังกรในห้องแล้ว!",
        flags: MessageFlags.Ephemeral,
      });

      const sent = await interaction.channel?.send(buildGangLobbyPayload(lobby));
      if (!sent) return true;
      lobby.message = sent;
      lobby.channelId = sent.channelId;

      lobby.timeout = setTimeout(async () => {
        const live = gangLobbies.get(lobbyId);
        if (!live || live.status !== "lobby") return;
        gangLobbies.delete(lobbyId);
        await sent
          .edit({
            embeds: [
              new EmbedBuilder()
                .setTitle("⌛ ยกเลิกแผนปล้นนิรภัยมังกร (หมดเวลา)")
                .setDescription(`ไม่มีใครเริ่มบุกภายใน 2 นาที แก๊งของ <@${live.hostId}> แยกย้ายแล้ว`)
                .setColor(0x95a5a6),
            ],
            components: [],
          })
          .catch(() => {});
        if (onHeistPublicEvent) onHeistPublicEvent(sent.channelId);
      }, GANG_LOBBY_TTL_MS);
      lobby.timeout.unref?.();

      gangLobbies.set(lobbyId, lobby);
      return true;
    }

    const lobbyId = parts[3];
    const lobby = gangLobbies.get(lobbyId);
    if (!lobby) {
      await interaction.reply({
        content: "⌛ แก๊งปล้นนี้ลุยไปแล้วหรือยกเลิกไปแล้วเพื่อน",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (sub === "join" || sub === "leave" || sub === "cancel") {
      if (lobby.status !== "lobby") {
        await interaction.reply({
          content: "🐉 ปฏิบัติการปล้นเริ่มไปแล้วเพื่อน เปลี่ยนคนเข้า/ออกไม่ได้แล้ว!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
    }

    if (sub === "join") {
      if (lobby.members.some((m) => m.id === userId)) {
        await interaction.reply({
          content: "🎭 มึงอยู่ในแก๊งนี้อยู่แล้วเพื่อน รอหัวหน้าแก๊งกดลุยได้เลย",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (isUserInAnyGangLobby(userId)) {
        await interaction.reply({
          content: "⚠️ มึงอยู่ในแก๊งปล้นอื่นอยู่แล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (lobby.members.length >= GANG_MAX_MEMBERS) {
        await interaction.reply({
          content: `❌ แก๊งเต็มแล้ว (${GANG_MAX_MEMBERS}/${GANG_MAX_MEMBERS} คน)`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      const crimeStats = loadCrimeStats();
      const u = getCrimeUser(crimeStats, userId);
      const cd = HEIST_COOLDOWN_MS - (Date.now() - u.lastHeist);
      if (cd > 0) {
        await interaction.reply({
          content: `⏳ มึงยังติดคูลดาวน์ปล้นธนาคารอีก **${formatDuration(cd)}** เข้าแก๊งรอบนี้ไม่ได้นะ`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      lobby.members.push({ id: userId, name: displayName });
      await interaction.update(buildGangLobbyPayload(lobby));
      return true;
    }

    if (sub === "leave") {
      const idx = lobby.members.findIndex((m) => m.id === userId);
      if (idx === -1) {
        await interaction.reply({
          content: "❓ มึงไม่ได้อยู่ในแก๊งนี้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      lobby.members.splice(idx, 1);
      if (lobby.members.length === 0) {
        clearTimeout(lobby.timeout);
        gangLobbies.delete(lobbyId);
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle("❌ ยุบแก๊งปล้นแล้ว")
              .setDescription("สมาชิกถอนตัวออกหมดแล้ว")
              .setColor(0x95a5a6),
          ],
          components: [],
        });
        if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
        return true;
      }
      if (lobby.hostId === userId) {
        lobby.hostId = lobby.members[0].id;
      }
      await interaction.update(buildGangLobbyPayload(lobby));
      return true;
    }

    if (sub === "cancel") {
      if (lobby.hostId !== userId) {
        await interaction.reply({
          content: "❌ เฉพาะหัวหน้าแก๊งเท่านั้นที่กดยกเลิกแผนได้นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      clearTimeout(lobby.timeout);
      gangLobbies.delete(lobbyId);
      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle("❌ ยกเลิกแผนปล้นนิรภัยมังกรแล้ว")
            .setDescription(`ยกเลิกโดยหัวหน้าแก๊ง <@${userId}>`)
            .setColor(0x95a5a6),
        ],
        components: [],
      });
      if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
      return true;
    }

    if (sub === "act") {
      const stageIdx = parseInt(parts[4], 10);
      const choiceIdx = parseInt(parts[5], 10);
      if (lobby.status !== "playing" || lobby.stageIndex !== stageIdx) {
        await interaction.reply({
          content: "⌛ ด่านนี้ผ่านไปแล้วหรือปฏิบัติการจบลงแล้วเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      const actor = lobby.turnOrder[lobby.stageIndex % lobby.turnOrder.length];
      if (!actor || actor.id !== userId) {
        await interaction.reply({
          content: `⏳ ด่านนี้เป็นหน้าที่ของ <@${actor?.id}> นะเพื่อน รอลุ้นเพื่อนตัดสินใจก่อน!`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      await resolveGangStagePick(lobby, choiceIdx, interaction, false);
      return true;
    }

    if (sub === "start") {
      if (lobby.status === "playing") {
        await interaction.reply({
          content: "🐉 ปฏิบัติการปล้นเริ่มไปแล้วเพื่อน!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (lobby.hostId !== userId) {
        await interaction.reply({
          content: "❌ ให้หัวหน้าแก๊งเป็นคนกด **🚀 ลุยปล้นเลย!** นะเพื่อน",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }
      if (lobby.members.length < 2) {
        await interaction.reply({
          content: "⚠️ แก๊งปล้นห้องนิรภัยมังกรต้องมีสมาชิกอย่างน้อย **2 คน** ขึ้นไป!",
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      // ตรวจทุกคนว่าไม่มีใครติดคุกหรือติดคูลดาวน์
      const crimeStats = loadCrimeStats();
      const now = Date.now();
      const invalidIds = [];
      for (const m of lobby.members) {
        const u = getCrimeUser(crimeStats, m.id);
        if (
          getJailStatus(m.id).jailed ||
          HEIST_COOLDOWN_MS - (now - u.lastHeist) > 0
        ) {
          invalidIds.push(m.id);
        }
      }
      if (invalidIds.length > 0) {
        lobby.members = lobby.members.filter((m) => !invalidIds.includes(m.id));
        if (lobby.members.length > 0 && !lobby.members.some((m) => m.id === lobby.hostId)) {
          lobby.hostId = lobby.members[0].id;
        }
        await interaction.reply({
          content: `⚠️ มีสมาชิกติดคุกหรือติดคูลดาวน์ (${invalidIds.map((id) => `<@${id}>`).join(", ")}) ระบบคัดชื่อออกจากแก๊งให้แล้ว`,
          flags: MessageFlags.Ephemeral,
        });
        if (lobby.members.length === 0) {
          clearGangTimers(lobby);
          gangLobbies.delete(lobbyId);
          await lobby.message?.edit({ components: [] }).catch(() => {});
          if (onHeistPublicEvent) onHeistPublicEvent(lobby.channelId);
        } else {
          await lobby.message?.edit(buildGangLobbyPayload(lobby)).catch(() => {});
        }
        return true;
      }

      // เริ่มมินิเกม 3 ด่าน! (สลับลำดับสมาชิกในแก๊งมารับหน้าที่ด่านละ 1 คน)
      clearGangTimers(lobby);
      lobby.status = "playing";
      lobby.client = interaction.client;
      lobby.turnOrder = [...lobby.members].sort(() => Math.random() - 0.5);
      lobby.bonusPct = 0;
      lobby.lootBonus = false;
      lobby.stageLogs = [];
      prepareGangStage(lobby, 0);

      await interaction.update(buildGangStagePayload(lobby));
      scheduleGangStageTimeout(lobby);
      return true;
    }
  }

  return false;
}

async function cleanupHeistOnShutdown() {
  for (const lobby of gangLobbies.values()) {
    clearGangTimers(lobby);
    await lobby.message
      ?.edit({
        content: "",
        embeds: [
          new EmbedBuilder()
            .setTitle("🔄 ปิดโต๊ะรวมพลแก๊งปล้นชั่วคราว")
            .setDescription("บอทกำลังรีสตาร์ทอัปเดตระบบ เปิดแผนปล้นใหม่ได้เลยหลังบอทออนไลน์!")
            .setColor(0x95a5a6),
        ],
        components: [],
      })
      .catch(() => {});
  }
  gangLobbies.clear();
  soloHeistSessions.clear();
}

module.exports = {
  isHeistCommand,
  buildHeistPanelPayload,
  handleHeistCommand,
  handleHeistInteraction,
  setOnHeistPublicEvent,
  hasActiveHeistLobbyInChannel,
  cleanupHeistOnShutdown,
};
