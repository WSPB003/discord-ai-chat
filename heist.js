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
const { GEMS } = require("./mining");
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
const GANG_STAGE_TIMEOUT_MS = 20 * 1000; // เวลาตัดสินใจแต่ละด่านของแก๊ง 20 วิ
const SOLO_SESSION_TTL_MS = 3 * 60 * 1000; // มินิเกมปล้นเดี่ยว/ล้วงกระเป๋าหมดอายุใน 3 นาที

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

const CHOICE_LETTERS = ["A", "B", "C", "D", "E", "F"];

const EXTRA_DECOY_POOLS = {
  solo: [
    "🔮 เสกควันสีม่วงลอยเต็มโถงแล้วแอบวิ่งผ่ากลางฝูงยาม",
    "🧹 เรียกไม้กวาดพุ่งชนประตูนิรภัยให้เปิดออกด้วยแรงกระแทก",
    "🧪 เทน้ำยาฟองฟู่ราดพื้นหินเพื่อกลบเสียงฝีเท้า",
    "🎭 แกล้งตะโกนว่าพบงูยักษ์แล้ววิ่งสวนทางยามเข้าไป",
    "🪄 ร่ายคาถาขยายเสียงใส่ตัวเองเพื่อให้ยามตกใจหนี",
    "🪙 โยนเหรียญปลอมเกลื่อนพื้นแล้วก้มคลานผ่านหน้าตู้ยาม",
  ],
  rob: [
    "💨 ร่ายคาถาเสกลมกรรโชกพัดผ้าคลุมเป้าหมายปลิวแล้วค่อยคว้าถุง",
    "🍬 แอบยัดลูกอมระเบิดใส่รองเท้าเป้าหมายให้กระโดดหนี",
    "🪄 ยิงคาถาทำให้รองเท้าเป้าหมายลื่นแล้วรีบเข้าไปพยุงพร้อมล้วง",
    "🎭 แกล้งทักว่าเสื้อคลุมเป้าหมายไฟไหม้แล้วตีมือปัดกระเป๋า",
    "🔮 เสกภาพลวงตาเหรียญทองตกพื้นข้างหลังเป้าหมายแล้ววิ่งตัดหน้า",
  ],
  gang: [
    "🔥 สั่งทุกคนร่าย Incendio พร้อมกันเพื่อเผามนตร์ป้องกันของกริงกอตส์",
    "🪄 ใช้คาถา Expelliarmus ปลดอาวุธยามทั้งหมดจากกลางโถงเปิดโล่ง",
    "🧪 ดื่มน้ำยาเฟลิกซ์ เฟลิซิส ปลอมที่ซื้อจากตรอกน็อกเทิร์นแล้ววิ่งลุย",
    "🦉 ปล่อยฝูงนกฮูกปลอมบินว่อนทั่วถ้ำเพื่อบังกล้องเวทมนตร์",
    "🌀 ลองร่ายคาถาหายตัวหมู่ (Side-Along Apparition) ฝ่าเขตต้านทานเวท",
    "💣 วางลูกระเบิดเหม็นดักไว้หน้าทางเดินแล้วรอให้ก็อบลินเดินหนีไปเอง",
  ],
};

function ensureChoiceCount(choices, minCount, decoyPoolKey = "solo") {
  const arr = choices.map((c) => ({ ...c }));
  if (arr.length >= minCount) return arr;
  const pool = shuffleArray(
    (EXTRA_DECOY_POOLS[decoyPoolKey] || EXTRA_DECOY_POOLS.solo).map((label) => ({
      label,
      correct: false,
    }))
  );
  const existing = new Set(arr.map((c) => c.label));
  for (const item of pool) {
    if (arr.length >= minCount) break;
    if (!existing.has(item.label)) {
      existing.add(item.label);
      arr.push(item);
    }
  }
  return arr;
}

function pickScenarioAndChoices(
  scenarios,
  poolKey = "",
  minChoices = 5,
  decoyPoolKey = "solo"
) {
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
  const padded = ensureChoiceCount(scenario.choices, minChoices, decoyPoolKey);
  return {
    scenario,
    choices: shuffleArray(padded),
  };
}

function formatChoicesList(choices) {
  return choices
    .map((ch, idx) => `**${CHOICE_LETTERS[idx] || idx + 1}.** ${ch.label}`)
    .join("\n");
}

function buildLetterChoiceRows(choices, customIdBuilder, extraRow = null) {
  const rows = [];
  const perRow = choices.length <= 4 ? 2 : 3;
  for (let i = 0; i < choices.length; i += perRow) {
    const chunk = choices.slice(i, i + perRow);
    const row = new ActionRowBuilder();
    chunk.forEach((ch, offset) => {
      const idx = i + offset;
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(customIdBuilder(idx))
          .setLabel(`เลือก ${CHOICE_LETTERS[idx] || idx + 1}`)
          .setStyle(ButtonStyle.Primary)
      );
    });
    rows.push(row);
  }
  if (extraRow) rows.push(extraRow);
  return rows;
}

function makeUniqueWrongNumbers(correct, offsets, count = 3) {
  const used = new Set([correct]);
  const wrongs = [];
  for (const off of offsets) {
    const cand = correct + off;
    if (cand > 0 && !used.has(cand)) {
      used.add(cand);
      wrongs.push(cand);
      if (wrongs.length === count) break;
    }
  }
  let bump = 1;
  while (wrongs.length < count) {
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
function makeVaultSumPuzzle(bonusLabel = "+25% ทอง", numChoices = 5) {
  const a = randInt(15, 48);
  const b = randInt(13, 39);
  const c = randInt(5, 19);
  const ans = a + b - c;
  const wrongCount = Math.max(2, numChoices - 1);
  const wrongs = makeUniqueWrongNumbers(ans, [2, -2, 10, -10, 4, -4, 1, -1, 6], wrongCount);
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

function makeRuneSequencePuzzle(bonusLabel = "+25% ทอง", numChoices = 5) {
  const start = randInt(4, 21);
  const step = randInt(3, 11);
  const n1 = start;
  const n2 = start + step;
  const n3 = start + step * 2;
  const n4 = start + step * 3;
  const ans = start + step * 4;
  const wrongCount = Math.max(2, numChoices - 1);
  const wrongs = makeUniqueWrongNumbers(ans, [step, -1, 2, -2, 3, -3, 5, -5, 4], wrongCount);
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

function makeVaultMultiplyPuzzle(bonusLabel = "+25% ทอง", numChoices = 5) {
  const a = randInt(4, 12);
  const b = randInt(3, 9);
  const c = randInt(2, 11);
  const ans = a * b + c;
  const wrongCount = Math.max(2, numChoices - 1);
  const wrongs = makeUniqueWrongNumbers(ans, [a, -a, b, -b, 2, -2, 4, -4], wrongCount);
  return {
    prompt: `รหัสล็อกสองชั้นของก็อบลิน! จงคำนวณ **(${a} × ${b}) + ${c}** ให้ถูกต้องเพื่อเปิดหีบ!`,
    choices: [
      { label: `🔐 ใส่รหัสลับเลข ${ans}`, correct: true },
      ...wrongs.map((w) => ({ label: `🔐 ใส่รหัสลับเลข ${w}`, correct: false })),
    ],
    passText: `ไขรหัสลับ ${ans} ถูกต้องเป๊ะ! หีบทองคำเปิดออกกว้าง (${bonusLabel})!`,
    failText: `ใส่รหัสผิด (คำตอบคือ ${ans}) กลอนดีดล็อกจนพลาดโบนัส!`,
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
    successChance: 0.55,
    minLoot: 350,
    maxLoot: 750,
    fine: 150,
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
    baseChancePct: 25, // มินิเกม 3 ด่าน × 5 ตัวเลือก: ถูก +15% / ผิด -15% (สูงสุด 70%!)
    passBonusPct: 15,
    failPenaltyPct: 15,
    minLoot: 1200,
    maxLoot: 2400,
    fine: 350,
    jailMinutes: 60, // จำคุก 1 ชั่วโมง
    bailCost: 1000,
    reason: "แอบบุกตู้นิรภัยชั้นตื้นของธนาคารกริงกอตส์",
    stages: [
      {
        title: "🔦 ด่าน 1/3: ลอบผ่านยามโถงชั้นตื้น",
        scenarios: [
          {
            prompt: "ก็อบลินยามถือตะเกียงกำลังเดินตรวจหน้าตู้ชั้นตื้นพอดี! คุณจะผ่านไปยังไง?",
            choices: [
              { label: "🧥 คลุมผ้าคลุมล่องหนแล้วยืนนิ่งชิดกำแพง", correct: true },
              { label: "💡 ร่ายลูมอสส่องหน้าตะเกียงให้แสงกลบเงา", correct: false },
              { label: "🪄 ร่ายสะกดนิ่งใส่ยามจากระยะไกลกลางโถง", correct: false },
              { label: "🏃 วิ่งสับขาผ่านหน้ามันไปให้ไวที่สุด", correct: false },
              { label: "🔔 โยนเหรียญใส่โคมไฟให้แตกเพื่อเบี่ยงความสนใจ", correct: false },
            ],
            passText: "ย่องผ่านยามมาหน้าตู้เซฟได้แบบเนียนกริบ!",
            failText: "ทำเสียงและแสงผิดสังเกตจนก็อบลินหันขวับมาเป่านกหวีด!",
          },
          {
            prompt: "รูปภาพพ่อมดเฝ้าทางเดินหน้าตู้ชั้นตื้นกำลังจะหันมาเห็นเงาของคุณ!",
            choices: [
              { label: "🌫️ โยนผงมืดเปรูบังกรอบรูปชั่วคราวแล้วรีบย่องหลบมุม", correct: true },
              { label: "🖼️ พูดจาติดสินบนรูปภาพด้วยเหรียญเกลเลียนปลอม", correct: false },
              { label: "✂️ ร่ายคาถาตัดผ้าใบกรอบรูปให้ขาดครึ่ง", correct: false },
              { label: "🔦 ส่องไฟใส่ตาในกรอบรูปให้มันหลับตา", correct: false },
              { label: "🎭 แกล้งปลอมเสียงเป็นผู้อำนวยการธนาคารสั่งให้หันหลัง", correct: false },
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
              { label: "💧 สาดน้ำเย็นใส่หน้าตัวเองแล้ววิ่งพุ่งผ่านหมอก", correct: false },
            ],
            passText: "หมอกตรวจจับไม่ทำงาน! คุณประชิดหน้าตู้นิรภัยได้สำเร็จ!",
            failText: "หมอกเปลี่ยนเป็นสีแดงฉานส่งสัญญาณเตือนถึงห้องยาม!",
          },
        ],
      },
      {
        title: "🔑 ด่าน 2/3: สะเดาะกลอน & ปลดกับดักเซฟ",
        scenarios: [
          {
            prompt: "แม่กุญแจเวทหน้าตู้นิรภัยชั้นตื้นมีสายฟ้าแลบอ่อนๆ กันคนสะเดาะ!",
            choices: [
              { label: "🔑 ร่ายไฟไนต์ถอนมนตร์ก่อนแล้วค่อยสะเดาะด้วย Alohomora", correct: true },
              { label: "🔓 ร่าย Alohomora ซ้ำรัวๆ ทับสายฟ้าโดยตรง", correct: false },
              { label: "💧 เสกน้ำราดแม่กุญแจเพื่อดับประจุสายฟ้า", correct: false },
              { label: "🧊 เสกน้ำแข็งคลุมแม่กุญแจแล้วทุบให้แตก", correct: false },
              { label: "💥 ยิงคาถา Reducto ใส่แม่กุญแจให้หลุดทั้งบาน", correct: false },
            ],
            passText: "ถอนมนตร์แล้วเปิดประตูเซฟออกได้ไร้เสียงเตือนภัย!",
            failText: "โดนไฟฟ้าเวทดีดสะดุ้งจนเสียงเตือนภัยเบาๆ เริ่มดัง!",
          },
          {
            prompt: "ลูกบิดตู้เซฟมีผงสีเรืองแสงเคลือบไว้ ถ้าแตะตรงๆ มือจะติดสีฟ้องยาม!",
            choices: [
              { label: "🪄 ใช้คาถาวิงการ์เดียม เลวิโอซ่าหมุนลูกบิดและดึงถุงทองออก", correct: true },
              { label: "💦 ล้างผงสีออกด้วยคาถาเสกน้ำ Aguamenti", correct: false },
              { label: "🧥 ใช้ชายเสื้อคลุมจับลูกบิดแล้วรีบซุกเข้ากระเป๋า", correct: false },
              { label: "🔥 เป่าไฟไล่ผงเรืองแสงออกจากลูกบิด", correct: false },
              { label: "🧲 ใช้แม่เหล็กดูดลูกบิดประตูให้หมุนเอง", correct: false },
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
              { label: "🧊 แช่แข็งทั้งบานประตูแล้วทุบกริ่งทิ้ง", correct: false },
            ],
            passText: "กริ่งเงียบสนิทแม้ประตูจะแง้มเปิด กวาดทองออกมาได้ชิลๆ!",
            failText: "กริ่งสั่นกราวเสียงดังก้องทั่วชั้นตื้น!",
          },
          () => makeVaultSumPuzzle("+15% โอกาส", 5),
        ],
      },
      {
        title: "🏃 ด่าน 3/3: ชิ่งหนีออกจากโถงชั้นตื้นพร้อมทอง!",
        scenarios: [
          {
            prompt: "คว้าถุงเหรียญได้แล้ว แต่พื้นหน้าทางออกมีแผ่นกระดานส่งเสียงร้อง!",
            choices: [
              { label: "🪶 ร่ายคาถาตัวเบาแล้วก้าวเหยียบเฉพาะขอบหิน", correct: true },
              { label: "🔇 ร่ายคาถาปิดเสียงใส่หูตัวเองแล้ววิ่งข้าม", correct: false },
              { label: "🔥 เผาแผ่นกระดานให้ไหม้ก่อนเดินผ่าน", correct: false },
              { label: "🦘 กระโดดตึงตังข้ามแผ่นกระดานไปเลย", correct: false },
              { label: "🪄 เสกพรมมาปูทับแผ่นกระดานแล้ววิ่งสับตีนแตก", correct: false },
            ],
            passText: "ย่องผ่านแผ่นกับดักออกมาได้อย่างเงียบเชียบ!",
            failText: "กระดานกับดักร้องลั่นโถง ยามชั้นตื้นเริ่มวิ่งกรูมาดู!",
          },
          {
            prompt: "ได้ถุงเหรียญแล้ว แต่เสียงฝีเท้ายามก็อบลินดังใกล้เข้ามาจากทางบันไดหลัก!",
            choices: [
              { label: "🪙 ดีดเหรียญปลอมไปทางโถงฝั่งตรงข้ามล่อยาม แล้วมุดช่องส่งเอกสารออก", correct: true },
              { label: "🎭 แกล้งนอนหมดสติอยู่กลางโถงรอให้ยามเดินข้ามไป", correct: false },
              { label: "🧪 ซดน้ำยาเพิ่มความเร็วแล้ววิ่งสวนยามขึ้นบันไดหลัก", correct: false },
              { label: "📦 มุดเข้าไปซ่อนในตู้เซฟที่เพิ่งงัดจนถึงเช้า", correct: false },
              { label: "💡 ยิงแสงใส่บันไดแล้ววิ่งชนยามให้ล้ม", correct: false },
            ],
            passText: "ยามหลงกลวิ่งไปอีกฝั่ง คุณมุดช่องลับหนีพร้อมถุงเหรียญสำเร็จ!",
            failText: "ยามไม่หลงกลแถมหันมาเจอตัวคุณจังๆ กลางทางออก!",
          },
          {
            prompt: "ประตูลับด้านหลังธนาคารมีอักษรรูนสแกนถุงทองที่ไม่ได้ลงทะเบียน!",
            choices: [
              { label: "👜 ยัดถุงทองเข้ากระเป๋าลูกปัดขยายพื้นที่ไร้ก้นที่กันมนตร์ตรวจจับ", correct: true },
              { label: "🧥 เอาผ้าคลุมล่องหนห่อถุงทองแล้วเดินชูผ่านประตู", correct: false },
              { label: "🔥 หลอมเหรียญทองเป็นก้อนกลมให้รูนจำไม่ได้", correct: false },
              { label: "⚡ ยิงคาถาใส่เครื่องสแกนให้ช็อตดับกลางทางออก", correct: false },
              { label: "🏃 โยนถุงทองข้ามประตูไปก่อนแล้วค่อยวิ่งตามออกไป", correct: false },
            ],
            passText: "ผ่านรูนสแกนออกไปสู่ตรอกไดแอกอนได้แบบไร้ร่องรอย!",
            failText: "รูนสแกนร้องเตือนไฟสีแดงวาบหน้าประตูหลังธนาคาร!",
          },
        ],
      },
    ],
  },
  goblin: {
    key: "goblin",
    title: "💣 เจาะตู้เซฟก็อบลินชั้นลึก",
    noMinigame: false,
    baseChancePct: 15, // มินิเกม 4 ด่าน × 5 ตัวเลือก: ถูก +14% / ผิด -15% (สูงสุด 71% + โบนัสทอง 25%!)
    passBonusPct: 14,
    failPenaltyPct: 15,
    lootBonusMult: 1.25,
    lootBonusLabel: "+25% ทอง",
    gemChance: 0.25,
    minLoot: 3000,
    maxLoot: 5500,
    fine: 700,
    jailMinutes: 90, // จำคุก 1 ชั่วโมง 30 นาที
    bailCost: 2000,
    reason: "เจาะตู้เซฟก็อบลินชั้นลึกของธนาคารกริงกอตส์",
    stages: [
      {
        title: "🚪 ด่าน 1/4: ลอบลงรถรางชั้นลึกกริงกอตส์",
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
        ],
      },
      {
        title: "🕳️ ด่าน 2/4: ฝ่ากับดักอุโมงค์ชั้นลึก",
        scenarios: [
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
        title: "🔐 ด่าน 3/4: ถอดกลอนตู้เซฟก็อบลิน (+โบนัสทอง 25%!)",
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
            passText: "วงรูนเรียงครบเปิดเซฟกว้าง! เจอหีบทองโบนัส (+25% ทอง)!",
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
            passText: "ยกลูกแก้วออกได้เงียบกริบ กวาดทองก้อนใหญ่ได้ครบ (+25% ทอง)!",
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
            passText: "กุญแจทั้งสองหมุนลงล็อกพร้อมกันเป๊ะ! เปิดเจอหีบทองเสริม (+25% ทอง)!",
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
            passText: "เห็นแนวเส้นใยชัดเจนทุกเส้น ลอดมือคีบหีบทองออกมาได้ครบ (+25% ทอง)!",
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
            passText: "หีบทองเบาหวิวเหมือนขนนก กวาดใส่กระเป๋าขยายพื้นที่ได้เกลี้ยง (+25% ทอง)!",
            failText: "หีบหนักอึ้งลากครูดพื้นหินเสียงดังสนั่น พลาดหีบโบนัสไป!",
          },
          () => makeVaultSumPuzzle("+25% ทอง", 5),
          () => makeRuneSequencePuzzle("+25% ทอง", 5),
          () => makeVaultMultiplyPuzzle("+25% ทอง", 5),
        ],
      },
      {
        title: "🛤️ ด่าน 4/4: ซิ่งรถรางแหกวงล้อมชั้นลึกหนี!",
        scenarios: [
          {
            prompt: "สัญญาณชั้นลึกเริ่มทำงาน! ก็อบลินสับประตูลูกกรงเหล็กลงมาขวางรางรถรางข้างหน้า!",
            choices: [
              { label: "💥 ร่าย Reducto เป่าข้อต่อกลไกด้านข้างประตูแล้วซิ่งลอดช่องเปิด!", correct: true },
              { label: "🛑 เหยียบเบรกสุดแรงแล้วทิ้งรถรางเดินย้อนกลับขึ้นบันได", correct: false },
              { label: "🔓 ร่าย Alohomora ใส่ลูกกรงเหล็กขณะรถรางวิ่ง 100 กม./ชม.", correct: false },
              { label: "🧊 เสกน้ำแข็งเคลือบรางเพื่อให้รถรางไถลชนลูกกรงแรงขึ้น", correct: false },
              { label: "🪄 เสกปีกให้รถรางบินข้ามเพดานอุโมงค์หิน", correct: false },
            ],
            passText: "ลูกกรงเหล็กค้างกลางอากาศ! รถรางพุ่งทะยานขึ้นสู่ชั้นบนสุดมันส์!",
            failText: "รถรางเฉี่ยวลูกกรงจนเสียหลัก โดนยามชั้นบนไล่ตามประชิด!",
          },
          {
            prompt: "รถรางของยามก็อบลิน 2 คันไล่กวดมาจากด้านหลังพร้อมยิงคาถาสกัด!",
            choices: [
              { label: "🌫️ โยนผงมืดเปรูใส่ด้านหลัง + สับรางสับหลอกด้วยคาถา Depulso!", correct: true },
              { label: "🪙 โปรยทองคำที่เพิ่งปล้นมาทิ้งทั้งถุงเพื่อล่อยามหยุดเก็บ", correct: false },
              { label: "🔥 หยุดรถรางกลางรางแล้วลงไปดวลคาถาตัวต่อตัวกับยามทั้ง 2 คัน", correct: false },
              { label: "💧 เสกน้ำท่วมอุโมงค์หวังให้รถรางยามจมน้ำ", correct: false },
              { label: "🎭 ตะโกนหลอกว่าธนาคารไฟไหม้เพื่อให้ยามกลับรถไปดับไฟ", correct: false },
            ],
            passText: "รถรางยามหลงเข้ารางตันท่ามกลางความมืด คุณพุ่งออกปากอุโมงค์พร้อมทองครบ!",
            failText: "รถรางยามยังไล่จี้ท้ายติดๆ จนเกือบหนีไม่พ้น!",
          },
          {
            prompt: "ถึงโถงหน้าธนาคารแล้ว แต่มือปราบมารตั้งจุดตรวจตรงประตูใหญ่ด้านหน้า!",
            choices: [
              { label: "🔥 โยนผงฟลูเข้าเตาผิงรับรองแขก VIP แล้วตะโกนจุดหมายหนีหายวับ!", correct: true },
              { label: "🏃 วิ่งแบกหีบทองฝ่าด่านตรวจมือปราบมารออกไปตรงๆ", correct: false },
              { label: "🌀 พยายามหายตัว (Apparate) ออกจากกลางโถงที่ติดเขตกันวาร์ป", correct: false },
              { label: "🧥 แกล้งยืนเนียนต่อแถวแลกเงินทั้งที่ถือหีบทองของเซฟชั้นลึก", correct: false },
              { label: "💥 โยนระเบิดควันใส่เจ้าหน้าที่แล้วปีนหน้าต่างกระจกที่ล็อกเวท", correct: false },
            ],
            passText: "เปลวไฟสีเขียวพุ่งวาบ! คุณวาร์ปหนีผ่านเครือข่ายฟลูพร้อมหีบทองสำเร็จ!",
            failText: "มือปราบมารเห็นพิรุธทันและรีบยิงคาถาปิดเตาผิงสกัดไว้!",
          },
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
    10,
    Math.min(85, heist.baseChancePct + session.bonusPct)
  );
  const logBlock =
    session.logs.length > 0
      ? `📋 **ผลงานที่ผ่านมา:**\n${session.logs.join("\n")}\n\n`
      : "";
  const bonusLabel = heist.lootBonusLabel || "+25% ทอง";
  const lootTag = session.lootBonus ? ` • 💰 **โบนัส ${bonusLabel}!**` : "";

  const embed = new EmbedBuilder()
    .setTitle(`${heist.title} — ${stage.title}`)
    .setDescription(
      `${logBlock}` +
        `🎯 **โอกาสสำเร็จตอนนี้:** **${curChance}%**${lootTag}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `# ❓ ${session.scenario.prompt}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `${formatChoicesList(session.choices)}\n\n` +
        `*(เลือกถูก **+${heist.passBonusPct}%** • เลือกผิด **-${heist.failPenaltyPct}%**)*`
    )
    .setColor(0xe67e22);

  const cancelRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:cancel_solo")
      .setLabel("ยกเลิกแผน (ไม่ติดคูลดาวน์)")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  const rows = buildLetterChoiceRows(
    session.choices,
    (idx) => `heist:soloact:${session.stageIndex}:${idx}`,
    cancelRow
  );

  return { content: "", embeds: [embed], components: rows };
}

const ROB_TOTAL_STAGES = 2;
const ROB_BASE_CHANCE_PCT = 20;
const ROB_PASS_BONUS_PCT = 20;
const ROB_FAIL_PENALTY_PCT = 15;

function buildRobMinigamePayload(session) {
  const curChance = Math.max(
    10,
    Math.min(75, ROB_BASE_CHANCE_PCT + (session.bonusPct || 0))
  );
  const logBlock =
    session.logs?.length > 0
      ? `📋 **ผลงานที่ผ่านมา:**\n${session.logs.join("\n")}\n\n`
      : "";
  const stageNum = (session.stageIndex || 0) + 1;

  const embed = new EmbedBuilder()
    .setTitle(`🥷 ล้วงกระเป๋าเพื่อน — ด่านที่ ${stageNum}/${ROB_TOTAL_STAGES}`)
    .setDescription(
      `${logBlock}` +
        `🎯 **เป้าหมาย:** <@${session.targetId}> | **โอกาสตอนนี้:** **${curChance}%** *(ถูก +${ROB_PASS_BONUS_PCT}% / ผิด -${ROB_FAIL_PENALTY_PCT}%)*\n` +
        `💥 **พิเศษ:** สำเร็จฉก **15–25%** *(สูงสุด **2,000 G**)* + โอกาส **${Math.round(ROB_WIPEOUT_CHANCE * 100)}% กวาดหมดตัว 100%!**\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `# ❓ ${session.scenario.prompt}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `${formatChoicesList(session.choices)}`
    )
    .setColor(0xe67e22);

  const cancelRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:cancel_solo")
      .setLabel("เปลี่ยนใจยกเลิก")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Secondary)
  );

  const rows = buildLetterChoiceRows(
    session.choices,
    (idx) => `heist:robact:${session.stageIndex || 0}:${idx}`,
    cancelRow
  );

  return { content: "", embeds: [embed], components: rows };
}

const DRAGON_HEIST = {
  title: "🐉 ปล้นห้องนิรภัยมังกร (แก๊ง 2–4 คน • โหมดตำนาน 6 ด่าน!)",
  minLootPerPerson: 5000,
  maxLootPerPerson: 10000,
  lootBonusMult: 1.3,
  gemChance: 0.4,
  finePerPerson: 1000,
  jailMinutes: 120, // จำคุก 2 ชั่วโมง
  bailCost: 5000,
  reason: "ร่วมแก๊งบุกปล้นห้องนิรภัยมังกรกริงกอตส์",
  // โอกาสพื้นฐานโหมดโคตรยากตามจำนวนคน (6 ด่าน × 6 ตัวเลือก • ผ่าน +9% / พลาด -15% • สูงสุด 66–78%!)
  chanceBySize: { 2: 0.12, 3: 0.18, 4: 0.24 },
};

// ===== มินิเกมปฏิบัติการปล้นห้องนิรภัยมังกร 6 ด่าน × 6 ตัวเลือก (ธีมแฮร์รี่ พอตเตอร์ ล้วนๆ!) =====
const GANG_HEIST_STAGES = [
  {
    stageNum: 1,
    title: "🚪 ด่านที่ 1/6: ลอบเข้ากริงกอตส์ & ฝ่าเคาน์เตอร์ก็อบลิน",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: false,
    scenarios: [
      {
        prompt: "แก๊งปลอมตัวเป็น 'เบลลาทริกซ์ เลสแตรงจ์' แต่ก็อบลินหน้าเคาน์เตอร์สงสัยว่าไม้กายสิทธิ์ถูกขโมยไปแล้ว!",
        choices: [
          { label: "🌀 กระซิบคำสาปสะกดใจ (Imperio) ใส่ก็อบลินบ็อกร็อดให้ยอมพาลงไป", correct: true },
          { label: "🗣️ ยื่นไม้กายสิทธิ์เบลลาทริกซ์ให้ก็อบลินตรวจสอบตรงๆ", correct: false },
          { label: "🪄 ร่ายคาถาปลดอาวุธใส่เคาน์เตอร์กลางโถงธนาคาร", correct: false },
          { label: "🧪 ซดน้ำยาเฟลิกซ์ เฟลิซิส เพิ่มต่อหน้าเจ้าหน้าที่กริงกอตส์", correct: false },
          { label: "💰 วางถุงเหรียญเกลเลียนติดสินบนหัวหน้าก็อบลิน", correct: false },
        ],
        passText: "บ็อกร็อดตกอยู่ใต้มนตร์สะกดใจ ยอมพาทั้งแก๊งลงรถรางนิรภัยโดยดี!",
        failText: "ก็อบลินหน้าเคาน์เตอร์รู้ทันว่าปลอมตัว รีบส่งสัญญาณแจ้งยามชั้นลึก!",
      },
      {
        prompt: "รถรางนิรภัยกำลังพุ่งเข้าโค้ง 'น้ำตกหัวขโมย (Thief's Downfall)' ที่ล้างมนตร์ปลอมตัวออกหมด!",
        choices: [
          { label: "🛡️ ร่ายม่านกันน้ำและคาถาชะลอรถรางก่อนพุ่งผ่านม่านน้ำตก", correct: true },
          { label: "🔥 เสกกำแพงเพลิงปีศาจหน้ารถรางเพื่อระเหยน้ำตกให้แห้ง", correct: false },
          { label: "🚀 เร่งคันเร่งเต็มสปีดพุ่งทะลุน้ำตกให้โดนน้ำน้อยที่สุด", correct: false },
          { label: "🧥 กางผ้าคลุมล่องหนคลุมรถรางทั้งคันกันน้ำตกสาด", correct: false },
          { label: "🌀 หายตัว (Apparate) ออกจากรถรางกลางอุโมงค์กริงกอตส์", correct: false },
        ],
        passText: "กันม่านน้ำตกหัวขโมยไว้ได้ทัน! น้ำยาสรรพรสและมนตร์สะกดใจไม่เสื่อม!",
        failText: "น้ำตกหัวขโมยสาดเปียกโชกจนร่างปลอมเสื่อมกลางอากาศ!",
      },
      {
        prompt: "ก็อบลิน 'กริ๊ปฮุก (Griphook)' ยื่นเงื่อนไขขอสิ่งใดเป็นค่าตอบแทนในการนำทางเข้าตู้เลสแตรงจ์?",
        choices: [
          { label: "⚔️ ดาบแห่งก็อดดริก กริฟฟินดอร์ ที่ก็อบลินถือว่าตนเป็นเจ้าของแท้จริง", correct: true },
          { label: "👑 รัดเกล้าแห่งโรเวนา เรเวนคลอ ที่ซ่อนในห้องต้องประสงค์", correct: false },
          { label: "🧥 ผ้าคลุมล่องหนของตระกูลเพฟเวอเรลล์", correct: false },
          { label: "🪄 ไม้กายสิทธิ์เอลเดอร์จากสุสานดัมเบิลดอร์", correct: false },
          { label: "🔮 ศิลาอาถรรพ์จากตู้นิรภัยหมายเลข 713", correct: false },
        ],
        passText: "เจรจาตกลงกับกริ๊ปฮุกตรงจุด! มันยอมนำทางสู่ตู้นิรภัยชั้นลึกทันที!",
        failText: "กริ๊ปฮุกไม่พอใจข้อเสนอและแอบส่งสัญญาณลับให้พวกก็อบลิน!",
      },
      {
        prompt: "ยามก็อบลินถือตะเกียงตรวจจับผู้บุกรุกหน้าประตูชั้นลึก — ของจากร้าน 'เกมกลวิเศษวีสลีย์' ชิ้นไหนช่วยผ่านได้?",
        choices: [
          { label: "🌫️ ผงมืดทันใจจากเปรู (Peruvian Instant Darkness Powder) ปิดแสงทั้งหมด", correct: true },
          { label: "🍬 ลูกอมอ้วกแตก (Puking Pastilles) ปาใส่หมวกยามก็อบลิน", correct: false },
          { label: "👂 หูยืดได้ (Extendable Ears) เอาไปอุดรูกุญแจประตูหิน", correct: false },
          { label: "🎆 ดอกไม้ไฟไวลด์ไฟร์วิซแบง จุดล่อความสนใจหน้าประตู", correct: false },
          { label: "💕 น้ำยาลุ่มหลงอะมอร์เทนเทีย ฉีดพรมใส่รถรางนิรภัย", correct: false },
        ],
        passText: "ผงมืดเปรูดับแสงทั้งโถงสนิท แม้แต่ตะเกียงเวทก็ส่องไม่ทะลุ ผ่านฉลุย!",
        failText: "ของเล่นร้านวีสลีย์สร้างความปั่นป่วนจนยามกดออดเตือนภัยลั่นโถง!",
      },
      {
        prompt: "บนประตูเงินหน้าธนาคารกริงกอตส์มีคำกลอนเตือนผู้บุกรุกว่าความผิดใดที่จะต้องชดใช้อย่างสาสม?",
        choices: [
          { label: "⚖️ บาปแห่งความโลภ — ผู้ที่หยิบฉวยสิ่งที่ไม่ใช่ของตนจะต้องชดใช้หนักที่สุด", correct: true },
          { label: "🐍 บาปแห่งสายเลือด — ผู้ที่ไม่ใช่เลือดบริสุทธิ์ห้ามย่างกรายเข้าโถง", correct: false },
          { label: "🔥 บาปแห่งเพลิงมังกร — ห้ามจุดไฟทุกชนิดภายในธนาคาร", correct: false },
          { label: "⏳ บาปแห่งกาลเวลา — ห้ามใช้นาฬิกาย้อนเวลาในเขตตู้นิรภัย", correct: false },
          { label: "🦉 บาปแห่งความเงียบ — ห้ามส่งเสียงพูดคุยหน้าเคาน์เตอร์ก็อบลิน", correct: false },
        ],
        passText: "เข้าใจกลอนเตือนหน้าประตูกริงกอตส์อย่างทะลุปรุโปร่ง หลบกับดักคำสาปได้!",
        failText: "อ่านกลอนเตือนพลาดจนไปเหยียบอักษรรูนดักขโมยหน้าประตู!",
      },
      {
        prompt: "ยามก็อบลิน 2 ตัวเฝ้าปุ่มสัญญาณเตือนภัยและถือ 'เครื่องสืบหาความจริง (Probity Probe)' ตรวจคนเข้าออก!",
        choices: [
          { label: "😴 เป่าผงนิทราพร้อมร่าย Silencio เก็บเสียงรอบห้องแล้วย่องผ่าน", correct: true },
          { label: "⚡ ยิงคาถา Stupefy ใส่ยามทีละตัวจากหลังเสาหิน", correct: false },
          { label: "💥 ร่าย Bombarda ระเบิดปุ่มเตือนภัยทิ้งก่อนวิ่งเข้า", correct: false },
          { label: "🛡️ กางเกราะ Protego เดินเรียงแถวผ่านเครื่องสืบหาความจริง", correct: false },
          { label: "💡 ยิงแสง Lumos Maxima ใส่หน้ายามแล้ววิ่งชนทะลุประตู", correct: false },
        ],
        passText: "ยามหลับปุ๋ยทั้งคู่แบบไร้เสียง ผ่านเครื่องสืบหาความจริงได้เนียนกริบ!",
        failText: "เครื่องสืบหาความจริงร้องลั่นพร้อมยามสะดุ้งกดสัญญาณเตือนภัย!",
      },
      {
        prompt: "มีรถรางลาดตระเวนของก็อบลินวิ่งสวนรางมาในอุโมงค์มืดก่อนถึงโถงมังกร!",
        choices: [
          { label: "🔀 สับคันโยกเบี่ยงเข้ารางพักข้างทางแล้วดับตะเกียงรถรางทันที", correct: true },
          { label: "💨 เร่งความเร็วรถรางพุ่งชนรถรางยามให้ตกรางไปก่อน", correct: false },
          { label: "🪄 ร่ายวิงการ์เดียม เลวิโอซ่ายกรถรางทั้งคันลอยติดเพดานถ้ำ", correct: false },
          { label: "📣 ตะโกนอ้างว่าเป็นรถรางด่วนของรัฐมนตรีกระทรวงเวทมนตร์", correct: false },
          { label: "🧊 เสกน้ำแข็งกั้นรางรถรางยามให้ลื่นไถลหยุดกลางทาง", correct: false },
        ],
        passText: "เบี่ยงเข้าซอกรางพักเงียบสนิท รถรางยามแล่นผ่านไปโดยไม่เอะใจ!",
        failText: "ล้อรถรางเสียดสีจนประกายไฟแลบ ยามเห็นเงาแล้วรีบแจ้งศูนย์!",
      },
      {
        prompt: "หัวหน้ายามตั้งประตูลับชั้นในให้พูดรหัสผ่านเป็นภาษาของเผ่าก็อบลินเท่านั้น!",
        choices: [
          { label: "🎙️ เปิดเสียงภาษา 'ก็อบลิ๊ดกุก (Gobbledegook)' ที่อัดไว้หน้าประตู", correct: true },
          { label: "🐍 ขู่ฟ่อเป็นภาษาพาร์เซล (Parseltongue) ใส่กลอนประตูหิน", correct: false },
          { label: "🧜 ร้องเพลงภาษาชาวเงือก (Mermish) เพื่อให้ประตูเปิดออก", correct: false },
          { label: "🔓 ร่าย Alohomora ขั้นสูงใส่แผ่นหินรับเสียงโดยตรง", correct: false },
          { label: "🦅 ตอบคำถามปริศนาเหมือนประตูหอคอยบ้านเรเวนคลอ", correct: false },
        ],
        passText: "ประตูหินยอมรับเสียงภาษาก็อบลิ๊ดกุกแล้วเลื่อนเปิดออกอย่างเงียบเชียบ!",
        failText: "พูดผิดภาษา! ประตูหินสั่นสะเทือนพร้อมส่งเสียงแจ้งยามชั้นลึก!",
      },
    ],
  },
  {
    stageNum: 2,
    title: "🌊 ด่านที่ 2/6: ฝ่าอุโมงค์ชั้นลึก & กลไกน้ำตกหัวขโมย",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: false,
    scenarios: [
      {
        prompt: "รถรางดิ่งลงเหวชั้นลึกและกลไกน้ำตกหัวขโมยเปิดปล่อยน้ำมนตร์ชะล้างมนตร์ปลอมตัว!",
        choices: [
          { label: "🛡️ ร่วมกันร่ายม่าน Protego Maxima เหนือรถรางพร้อมชะลอความเร็วด้วย Arresto Momentum", correct: true },
          { label: "🔥 ยิงคาถาเพลิงปีศาจ Fiendfyre ขึ้นเพดานเพื่อระเหยม่านน้ำตก", correct: false },
          { label: "🚀 ดันคันเร่งจนมิดเพื่อให้รถรางพุ่งทะลุม่านน้ำตกเร็วที่สุด", correct: false },
          { label: "🧥 ใช้ผ้าคลุมล่องหนผืนเดียวคลุมทั้งแก๊งหวังกันน้ำตกหัวขโมย", correct: false },
          { label: "🌀 ร่ายคาถาหายตัวข้ามโค้งน้ำตกไปลงอีกฝั่งของราง", correct: false },
          { label: "❄️ ร่าย Glacius แช่แข็งรถรางให้ไถลข้ามรางไปเอง", correct: false },
        ],
        passText: "ม่านพลังกันน้ำตกหัวขโมยได้อยู่หมัด! ทั้งแก๊งรอดลงสู่ชั้นลึกสุด!",
        failText: "น้ำตกหัวขโมยสาดเปียกโชกจนร่างปลอมเสื่อมและรถรางเกือบตกราง!",
      },
      {
        prompt: "ประตูกั้นอุโมงค์ชั้นลึกมี 'เครื่องสืบหาความจริง (Probity Probe)' 4 อันกวาดสแกนรางรถราง!",
        choices: [
          { label: "🌫️ โยนผงมืดเปรูดับเซ็นเซอร์แสง + ร่าย Silencio ปิดเสียงล้อรถรางแล่นผ่าน", correct: true },
          { label: "⚡ ระดมยิง Stupefy ใส่เครื่องสืบหาความจริงทั้ง 4 อันพร้อมกัน", correct: false },
          { label: "🪙 โปรยเหรียญเกลเลียนปลอมให้เครื่องสแกนสับสน", correct: false },
          { label: "💥 ร่าย Bombarda ระเบิดเสาหินที่ติดเครื่องสแกนทิ้ง", correct: false },
          { label: "🧪 พ่นน้ำยาสรรพรสใส่เครื่องสแกนให้มองเห็นเป็นก็อบลิน", correct: false },
          { label: "🏃 กระโดดลงจากรถรางแล้วเดินเท้าเปล่าลอดใต้ราง", correct: false },
        ],
        passText: "ผ่านด่านเครื่องสืบหาความจริงไปได้ไร้เสียงเตือนแม้แต่นิดเดียว!",
        failText: "เครื่องสืบหาความจริงส่งเสียงหวอสีแดงลั่นอุโมงค์ชั้นลึก!",
      },
      {
        prompt: "ทางแยกอุโมงค์ใต้ดินมืดสนิท ไม่มีป้ายบอกทางไปห้องนิรภัยเลสแตรงจ์!",
        choices: [
          { label: "🧭 ร่าย Point Me ร่วมกับสังเกตกลิ่นกำมะถันและไอความร้อนของมังกรเฝ้าตู้นิรภัย", correct: true },
          { label: "💡 จุด Lumos Maxima สว่างจ้าทั่วอุโมงค์เพื่อมองหาราง", correct: false },
          { label: "🎲 โยนเหรียญเสี่ยงทายแล้วเลือกรางซ้ายสุด", correct: false },
          { label: "📣 ตะโกนถามก็อบลินยามที่อยู่ด้านบนว่าตู้อยู่ทางไหน", correct: false },
          { label: "🔥 ยิงลูกไฟนำทางเข้าไปในอุโมงค์ทั้ง 3 สายพร้อมกัน", correct: false },
          { label: "🦉 ปล่อยนกฮูกบินลงไปสำรวจทางในอุโมงค์ใต้ดิน", correct: false },
        ],
        passText: "ตามรอยไอความร้อนมังกรมาถึงหน้าประตูชั้นลึกได้อย่างแม่นยำ!",
        failText: "เลี้ยวผิดรางไปชนแผงกั้นหินจนยามชั้นลึกไหวตัว!",
      },
      () => makeVaultSumPuzzle("+9% โอกาส", 6),
    ],
  },
  {
    stageNum: 3,
    title: "📜 ด่านที่ 3/6: บททดสอบศาสตร์เวท & โลกแฮร์รี่ พอตเตอร์",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: false,
    scenarios: [
      {
        prompt: "ประตูรูนถามว่า: ตู้นิรภัยหมายเลข **713** ของกริงกอตส์ที่แฮกริดพาแฮร์รี่ไปรับของในภาค 1 เก็บสิ่งใดไว้?",
        choices: [
          { label: "💎 ศิลาอาถรรพ์ (Philosopher's Stone)", correct: true },
          { label: "🏆 ถ้วยของเฮลก้า ฮัฟเฟิลพัฟ", correct: false },
          { label: "⚔️ ดาบแห่งก็อดดริก กริฟฟินดอร์", correct: false },
          { label: "📿 ล็อกเก็ตของซัลลาซาร์ สลิธีริน", correct: false },
          { label: "⏳ นาฬิกาย้อนเวลาของกระทรวงเวทมนตร์", correct: false },
        ],
        passText: "ตอบถูก! ศิลาอาถรรพ์จากตู้ 713 — อักษรรูนเรืองแสงสีทองเปิดทาง!",
        failText: "ตอบผิด! (เฉลย: ศิลาอาถรรพ์) ประตูรูนพ่นประกายไฟแจ้งเตือน!",
      },
      {
        prompt: "กลอนคำสาปถามว่า: **ฮอร์ครักซ์** ชิ้นใดที่ซ่อนอยู่ในตู้นิรภัยตระกูลเลสแตรงจ์แห่งกริงกอตส์?",
        choices: [
          { label: "🏆 ถ้วยทองคำของเฮลก้า ฮัฟเฟิลพัฟ", correct: true },
          { label: "👑 รัดเกล้าแห่งโรเวนา เรเวนคลอ", correct: false },
          { label: "💍 แหวนของมาร์โวโล ก๊อนท์", correct: false },
          { label: "📓 สมุดบันทึกของทอม ริดเดิ้ล", correct: false },
          { label: "📿 ล็อกเก็ตของซัลลาซาร์ สลิธีริน", correct: false },
        ],
        passText: "ถูกต้อง! ถ้วยของเฮลก้า ฮัฟเฟิลพัฟ — กลอนคำสาปคลายออกทันที!",
        failText: "ตอบผิด! (เฉลย: ถ้วยฮัฟเฟิลพัฟ) สัญญาณคำสาปดังเตือนทั้งโถง!",
      },
      {
        prompt: "รูนมังกรถามว่า: มังกรเผือกตาบอดที่ถูกล่ามเฝ้าตู้นิรภัยชั้นลึกของกริงกอตส์คือสายพันธุ์ใด?",
        choices: [
          { label: "🐉 มังกรท้องเหล็กยูเครน (Ukrainian Ironbelly)", correct: true },
          { label: "🔥 มังกรฮังการีหางหนาม (Hungarian Horntail)", correct: false },
          { label: "🟢 มังกรเวลส์สีเขียวธรรมดา (Common Welsh Green)", correct: false },
          { label: "☄️ มังกรจีนลูกไฟ (Chinese Fireball)", correct: false },
          { label: "⛰️ มังกรนอร์เวย์หลังเป็นสัน (Norwegian Ridgeback)", correct: false },
        ],
        passText: "แม่นยำ! มังกรท้องเหล็กยูเครน — รูนมังกรเปิดทางให้ทั้งแก๊งผ่าน!",
        failText: "ผิดสายพันธุ์! (เฉลย: มังกรท้องเหล็กยูเครน) เสียงคำรามดังก้องถ้ำ!",
      },
      {
        prompt: "ประตูนิรภัยถามว่า: อุปกรณ์ที่ก็อบลินใช้เขย่าส่งเสียงเพื่อให้มังกรเฝ้าตู้นิรภัยหวาดกลัวและถอยหนีเรียกว่าอะไร?",
        choices: [
          { label: "🔔 แคล็งเกอร์ (Clankers / เครื่องเขย่าโลหะ)", correct: true },
          { label: "🎵 พิณกล่อมมนตรา (Enchanted Harp)", correct: false },
          { label: "🪈 ขลุ่ยไม้ของแฮกริด (Hagrid's Flute)", correct: false },
          { label: "💡 ตัวดับแสงเดลูมิเนเตอร์ (Deluminator)", correct: false },
          { label: "🔮 ลูกแก้วเตือนความจำ (Remembrall)", correct: false },
        ],
        passText: "เป๊ะมาก! แคล็งเกอร์ (Clankers) — ประตูนิรภัยยอมปลดล็อกชั้นแรก!",
        failText: "ตอบผิด! (เฉลย: แคล็งเกอร์) กลไกแจ้งเตือนเริ่มทำงาน!",
      },
      {
        prompt: "อักษรรูนถามว่า: คาถาใดที่ใช้ **ถอนมนตร์หรือยุติผลคำสาป** ที่กำลังทำงานอยู่?",
        choices: [
          { label: "✨ ไฟไนต์ อินแคนทาเท็ม (Finite Incantatem)", correct: true },
          { label: "😂 ริดดิคูลัส (Riddikulus)", correct: false },
          { label: "🔧 เรพารอ (Reparo)", correct: false },
          { label: "🪄 เอ็กซ์เปลลิอาร์มัส (Expelliarmus)", correct: false },
          { label: "🗿 เพตริฟิคัส โททาลัส (Petrificus Totalus)", correct: false },
        ],
        passText: "ร่ายไฟไนต์ อินแคนทาเท็มถูกเป๊ะ! ม่านคำสาปหน้าประตูสลายหายวับ!",
        failText: "ร่ายผิดคาถา! (เฉลย: Finite Incantatem) ม่านคำสาปดีดกลับเสียงดัง!",
      },
      {
        prompt: "แท่นปรุงยาถามว่า: ส่วนผสมสุดท้ายที่ขาดไม่ได้ในการปรุง **น้ำยาสรรพรส (Polyjuice Potion)** คืออะไร?",
        choices: [
          { label: "💇 ชิ้นส่วนร่างกายของคนที่ต้องการปลอมตัว (เช่น เส้นผม)", correct: true },
          { label: "💧 น้ำตาของนกฟีนิกซ์บริสุทธิ์ 3 หยด", correct: false },
          { label: "🦄 เส้นขนหางยูนิคอร์นสีเงิน", correct: false },
          { label: "🪨 หินบีซัวร์จากกระเพาะแพะ", correct: false },
          { label: "🐉 ผงเกล็ดมังกรท้องเหล็กยูเครน", correct: false },
        ],
        passText: "ถูกต้อง! ใส่เส้นผมเป้าหมาย — น้ำยาเดือดสีทองเปิดกลอนลับทันที!",
        failText: "ใส่ส่วนผสมผิด! (เฉลย: ชิ้นส่วนร่างกายเป้าหมาย) หม้อยาระเบิดควันโขมง!",
      },
      {
        prompt: "รูนโบราณถามว่า: ผู้สร้าง **แผนที่ตัวกวน (Marauder's Map)** ทั้ง 4 คนมีฉายาว่าอะไรบ้าง?",
        choices: [
          { label: "🐾 จันทร์เจ้า • หางหนอน • เท้าปุย • เขาแหลม", correct: true },
          { label: "🏰 ก็อดดริก • ซัลลาซาร์ • โรเวนา • เฮลก้า", correct: false },
          { label: "🦉 แฮร์รี่ • รอน • เฮอร์ไมโอนี่ • เนวิลล์", correct: false },
          { label: "🎆 เฟร็ด • จอร์จ • ลี จอร์แดน • จินนี่", correct: false },
          { label: "⚡ อัลบัส • เซเวอรัส • มิเนอร์วา • รูเบอัส", correct: false },
        ],
        passText: "แฟนพันธุ์แท้ตัวจริง! รูนแผนที่ตัวกวนเรืองแสงเปิดทางลับให้ผ่าน!",
        failText: "ตอบผิด! (เฉลย: จันทร์เจ้า หางหนอน เท้าปุย เขาแหลม) กับดักทำงาน!",
      },
      {
        prompt: "กลอนลับถามว่า: ประโยคใดที่ใช้ **เปิดเผยเส้นทาง** บนแผนที่ตัวกวน (Marauder's Map)?",
        choices: [
          { label: "📜 ข้าขอสาบานอย่างจริงจังว่าข้านั้นหาความดีไม่ได้", correct: true },
          { label: "🗺️ แผนลวงสำเร็จแล้ว (Mischief Managed)", correct: false },
          { label: "🚪 แผนที่เอ๋ยจงเผยความลับแห่งฮอกวอตส์", correct: false },
          { label: "✨ สัญญาแห่งสี่สหายจงเบิกทางให้ข้า", correct: false },
          { label: "🐍 ทายาทแห่งสลิธีรินขอสั่งให้จงเปิดออก", correct: false },
        ],
        passText: "เส้นหมึกแผนที่ปรากฏขึ้นชี้ทางหลบกับดักทุกจุดอย่างแม่นยำ!",
        failText: "พูดผิดประโยค! (เฉลย: ข้าขอสาบานอย่างจริงจังว่าข้านั้นหาความดีไม่ได้)",
      },
      {
        prompt: "ประตูศาสตร์มืดถามว่า: พิษของสัตว์วิเศษชนิดใดที่สามารถทำลาย **ฮอร์ครักซ์** ได้อย่างเด็ดขาด?",
        choices: [
          { label: "🐍 พิษเขี้ยวบาซิลิสก์ (Basilisk Venom)", correct: true },
          { label: "🕷️ พิษแมงมุมยักษ์อะโครแมนทูลา", correct: false },
          { label: "🦅 ขนปีกฮิปโปกริฟฟ์ชุบเลือดมังกร", correct: false },
          { label: "👻 จุมพิตของผู้คุมวิญญาณ (Dementor's Kiss)", correct: false },
          { label: "🦂 พิษสกรู๊ตปะทุไฟ (Blast-Ended Skrewt)", correct: false },
        ],
        passText: "ถูกต้อง! พิษเขี้ยวบาซิลิสก์ (ที่ซึมอยู่ในดาบกริฟฟินดอร์) — ผ่านฉลุย!",
        failText: "ตอบผิด! (เฉลย: พิษเขี้ยวบาซิลิสก์) ประตูศาสตร์มืดส่งเสียงเตือน!",
      },
      {
        prompt: "รูนแห่งความตายถามว่า: **เครื่องรางยมทูต (Deathly Hallows)** ทั้ง 3 ชิ้นมีอะไรบ้าง?",
        choices: [
          { label: "🔺 ไม้กายสิทธิ์เอลเดอร์ • หินชุบวิญญาณ • ผ้าคลุมล่องหน", correct: true },
          { label: "💎 ไม้กายสิทธิ์เอลเดอร์ • ศิลาอาถรรพ์ • ผ้าคลุมล่องหน", correct: false },
          { label: "⚔️ ดาบกริฟฟินดอร์ • หมวกคัดสรร • ไม้กายสิทธิ์เอลเดอร์", correct: false },
          { label: "🪞 กระจกเงาแอริเซด • หินชุบวิญญาณ • ผ้าคลุมล่องหน", correct: false },
          { label: "⏳ นาฬิกาย้อนเวลา • ศิลาอาถรรพ์ • หินชุบวิญญาณ", correct: false },
        ],
        passText: "สัญลักษณ์เครื่องรางยมทูตเรืองแสงสีเงินเปิดประตูชั้นในให้ทันที!",
        failText: "ตอบผิด! (เฉลย: ไม้เอลเดอร์ หินชุบวิญญาณ ผ้าคลุมล่องหน)",
      },
      {
        prompt: "คำถามคาถาต้องห้าม: ในบรรดา **3 คำสาปโทษผิดสถานเดียว** คำสาปใดที่ใช้ **ทรมาน** เป้าหมาย?",
        choices: [
          { label: "⚡ คำสาปกรีดแทง — ครูซิโอ (Crucio)", correct: true },
          { label: "🌀 คำสาปสะกดใจ — อิมเปริโอ (Imperio)", correct: false },
          { label: "💀 คำสาปพิฆาต — อะวาดา เคดาฟรา (Avada Kedavra)", correct: false },
          { label: "🩸 คำสาปกรีดเฉือน — เซกตัมเซมปรา (Sectumsempra)", correct: false },
          { label: "🧠 คำสาปลบความทรงจำ — ออบลิวิอาเต้ (Obliviate)", correct: false },
        ],
        passText: "ตอบถูกเป๊ะ! ครูซิโอ (Crucio) — ผนึกศาสตร์มืดปลดล็อกให้ผ่าน!",
        failText: "ตอบผิด! (เฉลย: ครูซิโอ) ผนึกศาสตร์มืดยิงประกายไฟเตือนภัย!",
      },
      {
        prompt: "ประตูรูนถามว่า: คาถา **เอ็กซ์เปกโต พาโตรนุม (Expecto Patronum)** ใช้ขับไล่สิ่งมีชีวิตใด?",
        choices: [
          { label: "👻 ผู้คุมวิญญาณ (Dementor) และเลธิโฟลด์", correct: true },
          { label: "🪞 บ็อกการ์ต (Boggart) ที่เปลี่ยนร่างเป็นความกลัว", correct: false },
          { label: "🐺 มนุษย์หมาป่าในคืนพระจันทร์เต็มดวง", correct: false },
          { label: "🐍 บาซิลิสก์แห่งห้องแห่งความลับ", correct: false },
          { label: "🧟 อินเฟอไร (Inferi) ศพเดินได้ในถ้ำฮอร์ครักซ์", correct: false },
        ],
        passText: "ผู้พิทักษ์สีเงินพุ่งเปิดประตูรูนออกกว้าง ทางสู่ห้องนิรภัยเปิดแล้ว!",
        failText: "ตอบผิด! (เฉลย: ผู้คุมวิญญาณ) เสียงหวอดังสะท้อนทั่วอุโมงค์!",
      },
    ],
  },
  {
    stageNum: 4,
    title: "🔐 ด่านที่ 4/6: เจาะตู้นิรภัยเลสแตรงจ์ & คำสาปสมบัติ (+โบนัสทอง 30%!)",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: true,
    scenarios: [
      {
        prompt: "ประตูตู้นิรภัยชั้นลึกของตระกูลเลสแตรงจ์ไม่มีรูกุญแจ — ถ้าคนที่ไม่ใช่ก็อบลินเอามือแตะ ประตูจะดูดเข้าไปข้างใน!",
        choices: [
          { label: "🔑 ให้กริ๊ปฮุก (หรือนิ้วก็อบลินจำลอง) ลูบผ่านบานประตูเพื่อละลายกลอน", correct: true },
          { label: "🔓 ร่าย Alohomora ขั้นสูงสุดจ่อที่กลางบานประตูเหล็ก", correct: false },
          { label: "🧪 ทาน้ำยาสรรพรสใส่ฝ่ามือเปล่าแล้วกดประทับประตู", correct: false },
          { label: "💥 แปะระเบิดกัมปนาท Bombarda Maxima ที่บานพับประตู", correct: false },
          { label: "🔥 ใช้เพลิงปีศาจ Fiendfyre หลอมบานประตูให้เปิดออก", correct: false },
        ],
        passText: "ประตูนิรภัยละลายเปิดกว้าง! เจอหีบทองคำโบนัสซ่อนอยู่ด้านใน (+30% ทอง)!",
        failText: "ปลดกลอนพลาดจนประกายไฟแลบ เสียจังหวะเก็บหีบโบนัสไป!",
      },
      {
        prompt: "สมบัติในตู้เลสแตรงจ์ติดคำสาป **เจมินิโอ้ (Gemino)** + **แฟลแกรนเต้ (Flagrante)** แตะปุ๊บจะแตกตัวร้อนเผามือ!",
        choices: [
          { label: "🧤 ใช้ถุงมือหนังมังกรและดาบกริฟฟินดอร์คีบเฉพาะของจริงไม่ให้แตะกองสมบัติ", correct: true },
          { label: "🪄 ร่าย Accio เรียกถ้วยทองและถุงเกลเลียนทั้งหมดพุ่งออกมาพร้อมกัน", correct: false },
          { label: "💧 ร่าย Aguamenti สาดน้ำเย็นรดกองสมบัติเพื่อดับความร้อนคำสาป", correct: false },
          { label: "🧊 เสกน้ำแข็งคลุมกองสมบัติแล้วใช้มือเปล่ากอบใส่กระเป๋า", correct: false },
          { label: "🔥 เผาคำสาปทิ้งด้วยคาถา Incendio ก่อนค่อยเข้าไปขนทอง", correct: false },
        ],
        passText: "หลบคำสาปเจมินิโอ้-แฟลแกรนเต้ได้เนียนกริบ! กวาดทองโบนัสครบ (+30% ทอง)!",
        failText: "สมบัติแตกลูกหลานร้อนจี๋ท่วมห้องจนต้องรีบถอย พลาดหีบโบนัส!",
      },
      {
        prompt: "ถ้วยทองและหีบโบนัสอยู่บนชั้นสูง แต่ร่าย **Accio** ไม่ได้ผลเพราะมีมนตร์ป้องกันการเรียกของ!",
        choices: [
          { label: "🧗 ใช้คาถาขยายพื้นที่ + ต่อตัวปีนชั้นสมบัติอย่างระวังโดยใช้ดาบเกี่ยวหีบลงมา", correct: true },
          { label: "💥 ร่าย Reducto เป่าชั้นวางสมบัติให้พังลงมาทั้งแถบ", correct: false },
          { label: "🪄 ร่าย Accio ซ้ำพร้อมกันทั้งแก๊งเพื่อเจาะมนตร์ป้องกัน", correct: false },
          { label: "💨 ร่าย Depulso ผลักชั้นสมบัติให้ล้มลงมากองที่พื้น", correct: false },
          { label: "⚡ ยิงคาถา Confringo ใส่ถ้วยทองให้กระเด็นตกลงมา", correct: false },
        ],
        passText: "เกี่ยวหีบสมบัติและถ้วยทองลงมาได้อย่างปลอดภัย รับโบนัสเต็มๆ (+30% ทอง)!",
        failText: "ชั้นสมบัติสั่นสะเทือนจนของร่วงแตกลูกหลานเต็มห้อง!",
      },
      {
        prompt: "พื้นห้องนิรภัยเริ่มสั่น กลไกกับดักกริงกอตส์กำลังจะปิดประตูหินขังทั้งแก๊งไว้ตลอดกาล!",
        choices: [
          { label: "🪄 เสกหินถ่วงกลไกพื้นแล้วค้ำบานประตูด้วยคาถาตรึง Immobulus", correct: true },
          { label: "💥 ยิงคาถาระเบิดใส่บานประตูหินให้ค้างอยู่กลางทาง", correct: false },
          { label: "💪 ช่วยกันดันบานประตูหินด้วยมือเปล่าขณะเพื่อนขนทอง", correct: false },
          { label: "🏃 รีบมุดออกมาก่อนโดยทิ้งหีบโบนัสไว้ข้างใน", correct: false },
          { label: "🌀 ร่ายคาถาหายตัวพาทั้งแก๊งวาร์ปออกจากห้องนิรภัย", correct: false },
        ],
        passText: "หยุดกลไกประตูทันเสี้ยววิ! แถมขนหีบโบนัสออกมาได้ครบ (+30% ทอง)!",
        failText: "เกือบโดนประตูหินปิดขัง ต้องทิ้งหีบทองโบนัสเพื่อมุดออกมา!",
      },
      {
        prompt: "กลางห้องเซฟมีหีบเกลเลียนวางบนแท่นชั่งน้ำหนักก็อบลิน ถ้ายกออกตรงๆ ห้องจะล็อกตายทันที!",
        choices: [
          { label: "⚖️ ชั่งทรายเวทให้หนักเท่าหีบแล้วสลับวางลงแท่นในเสี้ยววินาทีเดียวกัน", correct: true },
          { label: "🪄 ร่ายคาถาตรึงแท่นชั่งติดกับพื้นก่อนค่อยยกหีบออก", correct: false },
          { label: "✂️ ใช้ Diffindo ตัดสายโซ่ใต้แท่นชั่งน้ำหนักให้ขาด", correct: false },
          { label: "🪶 ลดน้ำหนักหีบให้เบาเป็นศูนย์แล้วค่อยๆ ยกขึ้นช้าๆ", correct: false },
          { label: "🧊 แช่แข็งแท่นชั่งทั้งแท่นให้แข็งทื่อแล้วคว้าหีบวิ่ง", correct: false },
        ],
        passText: "แท่นชั่งนิ่งสนิทเหมือนเดิม! คว้าหีบเกลเลียนโบนัสมาได้ครบ (+30% ทอง)!",
        failText: "แท่นชั่งดีดตัวขึ้นส่งเสียงหวอดังลั่น พลาดหีบโบนัส!",
      },
      {
        prompt: "รูปปั้นอัศวินเหล็กผู้พิทักษ์กริงกอตส์ตื่นขึ้นมาขวางหน้าหีบทองโบนัส!",
        choices: [
          { label: "🗿 ร่าย Petrificus Totalus เล็งที่แกนรูนหลังเกราะแล้วรีบกวาดหีบทอง", correct: true },
          { label: "🔥 ระดมยิง Incendio ใส่เกราะเหล็กด้านหน้าให้ละลาย", correct: false },
          { label: "🌫️ โยนควันบังตาแล้ววิ่งวนหลอกอัศวินไปรอบห้อง", correct: false },
          { label: "⚡ ดวลคาถาปะทะตรงๆ กับดาบเหล็กของรูปปั้นผู้พิทักษ์", correct: false },
          { label: "🗣️ ตะโกนคำสั่ง Piertotum Locomotor ให้รูปปั้นหยุดเดิน", correct: false },
        ],
        passText: "อัศวินเหล็กแข็งทื่อหยุดนิ่ง! ทั้งแก๊งกวาดหีบโบนัสได้เต็มกระเป๋า (+30% ทอง)!",
        failText: "อัศวินเหล็กฟาดดาบใส่พื้นเสียงดังสนั่น พลาดหีบโบนัสไป!",
      },
      () => makeVaultSumPuzzle("+30% ทอง", 6),
      () => makeRuneSequencePuzzle("+30% ทอง", 6),
      () => makeVaultMultiplyPuzzle("+30% ทอง", 6),
    ],
  },
  {
    stageNum: 5,
    title: "⛓️ ด่านที่ 5/6: สยบมังกรขาวท้องเหล็กยูเครน & ปลดโซ่ตรวน!",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: false,
    scenarios: [
      {
        prompt: "มังกรขาวท้องเหล็กยูเครนตื่นแล้วและกำลังอ้าปากพ่นไฟใส่ทั้งแก๊งหน้าตู้นิรภัย!",
        choices: [
          { label: "🔔 เขย่ากระดิ่งเหล็ก Clankers ให้มังกรถอยแล้วกระโดดขึ้นขี่หลัง!", correct: true },
          { label: "💧 ร่าย Aguamenti ฉีดน้ำดับเปลวไฟมังกรตรงๆ", correct: false },
          { label: "🔦 ยิงแสง Lumos Maxima เข้าตามังกรที่เกือบมองไม่เห็น", correct: false },
          { label: "🛡️ กางเกราะ Protego ธรรมดารับเปลวไฟมังกร", correct: false },
          { label: "😴 ร่ายคาถานิทราใส่เกล็ดมังกรที่ต้านทานเวทมนตร์สูง", correct: false },
          { label: "🥩 โยนเนื้อย่างล่อให้มังกรเดินหลีกทางออกไปเอง", correct: false },
        ],
        passText: "เสียงแคล็งเกอร์ทำให้มังกรชะงัก ทั้งแก๊งกระโดดขึ้นขี่หลังมังกรสำเร็จ!",
        failText: "มังกรโกรธพ่นไฟเฉียดหัวจนทั้งแก๊งต้องวิ่งหนีกระเจิง!",
      },
      {
        prompt: "โซ่ตรวนเหล็กหนาที่ล่ามขามังกรขาวไว้กับเสาหินยังขวางไม่ให้มันบินขึ้นฟ้า!",
        choices: [
          { label: "💥 ร่วมกันร่าย Reducto / Diffindo ตัดโซ่ตรวนพร้อมกันแล้วปล่อยมังกรทะยาน!", correct: true },
          { label: "🔓 ร่าย Alohomora ใส่ห่วงโซ่เหล็กยักษ์ทีละข้อ", correct: false },
          { label: "🔥 เผาโซ่เหล็กด้วยคาถาไฟให้อ่อนตัวแล้วช่วยกันดึง", correct: false },
          { label: "🧊 แช่แข็งขาหลังมังกรให้หดเล็กลงเพื่อหลุดจากโซ่", correct: false },
          { label: "🔑 วิ่งไปแย่งกุญแจโซ่จากก็อบลินที่กำลังวิ่งหนี", correct: false },
          { label: "🪄 ร่าย Wingardium Leviosa ยกเสาหินทั้งต้นบินตามมังกรไปด้วย", correct: false },
        ],
        passText: "โซ่ตรวนขาดสะบั้น! มังกรขาวกระพือปีกมหึมาทะยานขึ้นสู่โถงใหญ่!",
        failText: "ปลดโซ่ช้าเกินไปจนกองกำลังมือปราบมารและก็อบลินวิ่งกรูเข้ามาล้อม!",
      },
      {
        prompt: "มังกรกำลังปีนไต่ขึ้นปล่องหินแคบๆ แต่หินย้อยเวทมนตร์ด้านบนกำลังถล่มลงมาขวางทาง!",
        choices: [
          { label: "💥 ร่วมกันร่าย Reducto เป่าหินย้อยให้แหลกเป็นฝุ่นเปิดทางบิน!", correct: true },
          { label: "🪶 ร่ายวิงการ์เดียม เลวิโอซ่าจับหินย้อยทีละก้อนให้ลอยค้างไว้", correct: false },
          { label: "🔔 เขย่ากระดิ่งเหล็กให้มังกรหยุดบินกลางปล่องหินแคบ", correct: false },
          { label: "🛡️ กางเกราะคลุมหัวตัวเองแล้วปล่อยมังกรชนหินย้อยตรงๆ", correct: false },
          { label: "🪄 ร่าย Reparo ซ่อมเพดานหินย้อยให้ติดกลับขึ้นไปใหม่", correct: false },
          { label: "🧊 แช่แข็งหินย้อยให้ใหญ่ขึ้นแล้วค่อยผลักออกข้างทาง", correct: false },
        ],
        passText: "หินย้อยแตกเป็นฝุ่นเปิดฟ้าสว่าง! มังกรพุ่งหลุดจากปล่องอุโมงค์สำเร็จ!",
        failText: "หินถล่มเฉียดปีกมังกรจนเสียจังหวะ เกือบโดนจับทัน!",
      },
    ],
  },
  {
    stageNum: 6,
    title: "🐉 ด่านที่ 6/6: แหกหลังคากริงกอตส์ & หนีมือปราบมาร!",
    passBonusPct: 9,
    failPenaltyPct: 15,
    lootBonus: false,
    scenarios: [
      {
        prompt: "มือปราบมารและก็อบลินตั้งแถวปิดประตูหน้าโถงใหญ่กริงกอตส์ไว้ทุกทิศ!",
        choices: [
          { label: "🐉 บังคับมังกรขาวพุ่งทะลุหลังคากระจกโถงใหญ่หนีขึ้นสู่ท้องฟ้า!", correct: true },
          { label: "💨 เสกหมอกควันแล้วควบมังกรพุ่งฝ่าแถวมือปราบมารออกประตูหน้า", correct: false },
          { label: "🌀 พาทั้งแก๊งหายตัว (Apparate) ออกจากกลางโถงธนาคาร", correct: false },
          { label: "🚪 กระโดดลงจากหลังมังกรแล้วเดินเนียนปะปนกับลูกค้าออกประตูหน้า", correct: false },
          { label: "🔥 สั่งให้มังกรพ่นไฟปะทะกับมือปราบมารกลางโถงใหญ่", correct: false },
          { label: "💰 โยนหีบทองให้มือปราบมารช่วยกันถือแล้วค่อยวิ่งหนี", correct: false },
        ],
        passText: "มังกรขาวพังหลังคากระจกโถงใหญ่บินทะยานขึ้นฟ้ากลางตรอกไดแอกอนสุดอลังการ!",
        failText: "โดนมือปราบมารยิงคาถาสกัดล้อมกรอบจนเกือบหนีไม่รอด!",
      },
      {
        prompt: "กลุ่มผู้คุมวิญญาณและมือปราบมารขี่ไม้กวาดไล่ตามหลังมังกรเหนือท้องฟ้าอังกฤษ!",
        choices: [
          { label: "🦌 ร่าย Expecto Patronum ขับไล่ผู้คุมวิญญาณแล้วบินดำดิ่งลงเมฆหมอกหนี!", correct: true },
          { label: "🪙 โปรยเหรียญเกลเลียนที่ปล้นมาทิ้งกลางอากาศให้ผู้ไล่ล่าหยุดเก็บ", correct: false },
          { label: "⚡ หันหลังยิง Stupefy ใส่ผู้คุมวิญญาณทีละตัวกลางอากาศ", correct: false },
          { label: "😂 ร่าย Riddikulus ใส่ผู้คุมวิญญาณเพื่อให้มันกลายเป็นตัวตลก", correct: false },
          { label: "🔥 บังคับมังกรบินวนกลับมาพ่นไฟใส่อาคารกระทรวงเวทมนตร์", correct: false },
          { label: "🔦 ยิงแสง Lumos ใส่หน้าผู้คุมวิญญาณหวังให้มันแสบตา", correct: false },
        ],
        passText: "แสงผู้พิทักษ์สว่างจ้าสกัดผู้ไล่ล่า ก่อนทั้งแก๊งจะหายลับเข้ากลีบเมฆ!",
        failText: "คาถาไม่ได้ผลกับผู้คุมวิญญาณ โดนไล่ประชิดจนเกือบโดนรวบ!",
      },
      {
        prompt: "มังกรบินเหนื่อยล้าลดระดับลงเหนือทะเลสาบ ต้องสละหลังมังกรหนีพร้อมถุงทอง (เหมือนฉากภาค 7.2)!",
        choices: [
          { label: "🌊 กระโดดลงทะเลสาบพร้อมร่าย Arresto Momentum ชะลอแรงตกและเก็บทองครบ!", correct: true },
          { label: "🧊 แช่แข็งผิวน้ำทะเลสาบให้เป็นลานน้ำแข็งก่อนกระโดดลง", correct: false },
          { label: "🏃 กระโดดลงน้ำตัวเปล่าแล้วค่อยร่าย Accio ดึงถุงทองจากหลังมังกร", correct: false },
          { label: "🐉 บังคับมังกรที่หมดแรงบินต่อไปจนถึงหน้าโรงเรียนฮอกวอตส์", correct: false },
          { label: "🧹 ร่าย Accio เรียกไม้กวาดจากหอพักฮอกวอตส์มารับกลางอากาศ", correct: false },
          { label: "🪶 เสกปีกนกติดหลังทุกคนแล้วบินหนีลงหมู่บ้านฮอกส์มี้ด", correct: false },
        ],
        passText: "ร่อนลงทะเลสาบอย่างปลอดภัยพร้อมหีบทองครบทุกใบ หนีรอดระดับตำนาน!",
        failText: "กระแทกผิวน้ำแรงจนเสียหลักและถูกมือปราบมารตามรอยมาเจอ!",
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
    (DRAGON_HEIST.chanceBySize[Math.max(2, lobby.members.length)] || 0.18) * 100
  );
  return Math.max(10, Math.min(80, base + (lobby.bonusPct || 0)));
}

function buildGangStagePayload(lobby) {
  const stageDef = GANG_HEIST_STAGES[lobby.stageIndex];
  const totalStages = GANG_HEIST_STAGES.length;
  const stageSec = Math.round(GANG_STAGE_TIMEOUT_MS / 1000);
  const actor = lobby.turnOrder[lobby.stageIndex % lobby.turnOrder.length];
  const curChance = getGangCurrentChancePct(lobby);
  const logBlock =
    lobby.stageLogs.length > 0
      ? `📋 **ความคืบหน้าที่ผ่านมา:**\n${lobby.stageLogs.join("\n")}\n\n`
      : "";
  const lootNote = lobby.lootBonus ? " • 💰 **โบนัสทอง +30%!**" : "";

  const embed = new EmbedBuilder()
    .setTitle(`🐉 ปฏิบัติการปล้นนิรภัยมังกร — ${stageDef.title}`)
    .setDescription(
      `${logBlock}` +
        `🎯 **โอกาสสำเร็จตอนนี้:** **${curChance}%** *(สูงสุด 80%)*${lootNote}\n` +
        `### 🎯 คิวรับหน้าที่ด่านนี้: <@${actor.id}> ⏳ (${stageSec} วิ!)\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `# ❓ ${lobby.currentScenario.prompt}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `${formatChoicesList(lobby.currentChoices)}`
    )
    .setColor(0xc0392b)
    .setFooter({
      text: `ด่าน ${stageDef.stageNum}/${totalStages} • ${lobby.currentChoices.length} ตัวเลือก • ผ่าน +${stageDef.passBonusPct}% / พลาด -${stageDef.failPenaltyPct}% • หมดเวลา ${stageSec} วิสุ่มเลือกให้`,
    });

  const rows = buildLetterChoiceRows(
    lobby.currentChoices,
    (idx) => `heist:gang:act:${lobby.id}:${lobby.stageIndex}:${idx}`
  );

  return {
    content: `# 🎯 ด่านที่ ${stageDef.stageNum}/${totalStages} — ตาของ <@${actor.id}> !!\n⏳ *เลือกแผนด่วนภายใน ${stageSec} วินาที!*`,
    embeds: [embed],
    components: rows,
  };
}

function prepareGangStage(lobby, stageIndex) {
  const stageDef = GANG_HEIST_STAGES[stageIndex];
  const { scenario, choices } = pickScenarioAndChoices(
    stageDef.scenarios,
    `gang:${lobby.hostId}:s${stageIndex}`,
    6,
    "gang"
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
  const lootMult = lobby.lootBonus ? DRAGON_HEIST.lootBonusMult || 1.3 : 1.0;
  const totalStages = GANG_HEIST_STAGES.length;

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
      let gemTag = "";
      if (Math.random() < (DRAGON_HEIST.gemChance || 0.4)) {
        if (!uEco.gems || typeof uEco.gems !== "object") uEco.gems = {};
        uEco.gems.ruby = (uEco.gems.ruby || 0) + 1;
        gemTag = ` + ${GEMS.ruby.emoji} **${GEMS.ruby.name} ×1!**`;
      }
      const uCrime = getCrimeUser(crimeStats, uid);
      uCrime.heistsWon += 1;
      uCrime.totalStolen += loot;
      lootLines.push(
        `• <@${uid}> รับส่วนแบ่ง **+${fmt(loot)} G**${gemTag} *(รวม ${fmt(uEco.galleons)} G)*`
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
            `📋 **สรุปปฏิบัติการ ${totalStages} ด่าน:**\n${stageSummary}\n\n` +
              `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${gangRollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*${lobby.lootBonus ? " • 💰 **โบนัสทองด่าน 4 (+30%)!**" : ""}\n` +
              `แก๊ง ${memberIds.length} คนขี่มังกรขาวแหกหลังคาธนาคารกริงกอตส์หนีออกมาได้พร้อมสมบัติมหาศาล!!\n\n` +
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
            `📋 **สรุปปฏิบัติการ ${totalStages} ด่าน:**\n${stageSummary}\n\n` +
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
      `✅ **ด่าน ${stageDef.stageNum}** (<@${actor.id}>${timeoutTag}): ${lobby.currentScenario.passText} *(+${stageDef.passBonusPct}%${stageDef.lootBonus ? ", ทอง +30%" : ""})*`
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
      "อยากรวยทางลัดก็เลือกแผนปล้นด้านล่างได้เลย! *(โหมดยากพิเศษ หลายด่าน • ตัวเลือกเยอะ • รางวัลโคตรคุ้ม!)*\n\n" +
        "• ⚡ **ฉกหน้าเคาน์เตอร์ (ด่วน • วัดดวงทันที)** — โอกาส **55%** • ได้ `350–750 G` *(พลาดปรับ `150 G` + คุก `1 ชม.` • ประกัน `500 G`)*\n" +
        "• 🔦 **ตู้นิรภัยชั้นตื้น (เดี่ยว • 3 ด่าน × 5 ตัวเลือก)** — โอกาสสูงสุด **70%** • ได้ `1,200–2,400 G` *(พลาดปรับ `350 G` + คุก `1 ชม.` • ประกัน `1,000 G`)*\n" +
        "• 💣 **เจาะเซฟก็อบลิน (เดี่ยว • 4 ด่าน × 5 ตัวเลือก)** — โอกาสสูงสุด **71%** • ได้ `3,000–5,500 G` *(+โบนัสทอง **25%** + ลุ้น 🟣/🔴 อัญมณี! / พลาดปรับ `700 G` + คุก `1 ชม. 30 นาที` • ประกัน `2,000 G`)*\n" +
        `• 🐉 **นิรภัยมังกร (แก๊ง 2–4 คน • โคตรยาก 6 ด่าน × 6 ตัวเลือก!)** — โอกาสสูงสุด **66–78%** *(ด่านละ ${Math.round(GANG_STAGE_TIMEOUT_MS / 1000)} วิ!)* • รับคนละ \`5,000–10,000 G\` *(+โบนัส **30%** สูงสุด \`13,000 G/คน\` + ลุ้น 🔴 ทับทิม 40%! / พลาดปรับ \`1,000 G\` + คุก \`2 ชม.\` • ประกัน \`5,000 G\`)*\n` +
        `• 🥷 **ล้วงกระเป๋าเพื่อน (2 ด่าน × 5 ตัวเลือก)** — โอกาสสูงสุด **60%** • ฉก \`15–25%\` (สูงสุด \`2,000 G\`) **+ โอกาส ${Math.round(ROB_WIPEOUT_CHANCE * 100)}% 💥 กวาดหมดตัว 100%!** *(พลาดจ่ายเหยื่อ \`350 G\` + คุก \`1 ชม.\`)*\n\n` +
        "🔐 *คำเตือน: เงินสดที่ไม่ได้ฝากมีโอกาสโดนล้วงหายหมด! ฝากเก็บไว้ใน **#ธนาคารกริงกอตส์** ปลอดภัย 100%*\n" +
        "⏱️ *คูลดาวน์ปล้นธนาคาร **10 นาที** • คูลดาวน์ล้วงกระเป๋าเพื่อน **15 นาที** (โล่กันซ้ำ 30 นาที)*"
    )
    .setColor(0xc0392b);

  if (banner) {
    embed.setImage(banner.url);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("heist:solo:quick")
      .setLabel("ฉกด่วน (วัดดวง)")
      .setEmoji("⚡")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("heist:solo:shallow")
      .setLabel("นิรภัยตื้น (3 ด่าน)")
      .setEmoji("🔦")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("heist:solo:goblin")
      .setLabel("เซฟก็อบลิน (4 ด่าน)")
      .setEmoji("💣")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:gang:create")
      .setLabel("นิรภัยมังกร (6 ด่าน)")
      .setEmoji("🐉")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("heist:rob:menu")
      .setLabel("ล้วงกระเป๋า (2 ด่าน)")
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
    (DRAGON_HEIST.chanceBySize[Math.max(2, count)] || 0.12) * 100
  );
  const perStageBonus = GANG_HEIST_STAGES[0]?.passBonusPct || 9;
  const maxChance = Math.min(80, chancePct + GANG_HEIST_STAGES.length * perStageBonus);
  const stageSec = Math.round(GANG_STAGE_TIMEOUT_MS / 1000);
  const memberLines = lobby.members.map(
    (m, i) => `${i + 1}. <@${m.id}>${m.id === lobby.hostId ? " *(หัวหน้าแก๊ง)*" : ""}`
  );

  const embed = new EmbedBuilder()
    .setTitle(`🐉 รวมพลแก๊งปล้นห้องนิรภัยมังกร (${count}/${GANG_MAX_MEMBERS} คน • โหมดโคตรยาก!)`)
    .setDescription(
      `💰 **เป้าหมาย:** กวาดทองคนละ **${fmt(DRAGON_HEIST.minLootPerPerson)}–${fmt(DRAGON_HEIST.maxLootPerPerson)} G** *(+โบนัสทอง **30%** ถ้าผ่านด่าน 4 + ลุ้น 🔴 ทับทิม 40%!)*\n` +
        `🎮 **มินิเกมแฮร์รี่ พอตเตอร์ ${GANG_HEIST_STAGES.length} ด่าน × 6 ตัวเลือก:** สลับคิวรับหน้าที่ทีละคน *(ด่านละ **${stageSec} วิ**)* — ผ่าน **+${perStageBonus}%** / พลาด **-15%**\n` +
        `🎯 **โอกาสเริ่มต้นตอนนี้:** **${count >= 2 ? `${chancePct}%` : "รอสมาชิกอย่างน้อย 2 คน"}** *(ผ่านครบ ${GANG_HEIST_STAGES.length} ด่านพุ่งเป็น **${maxChance}%**!)*\n` +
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

    // เริ่มมินิเกมล้วงกระเป๋าเพื่อน 2 ด่าน × 5 ตัวเลือก!
    const { scenario, choices: shuffled } = pickScenarioAndChoices(
      ROB_MINIGAME_SCENARIOS,
      `rob:${userId}:s0`,
      5,
      "rob"
    );
    const session = {
      kind: "rob",
      targetId: targetUser.id,
      stageIndex: 0,
      bonusPct: 0,
      logs: [],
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

  // ===== ตัดสินผลมินิเกมล้วงกระเป๋าเพื่อน (2 ด่าน × 5 ตัวเลือก) =====
  if (action === "robact") {
    const hasStagePart = parts.length >= 4;
    const expectedStage = hasStagePart ? parseInt(parts[2], 10) : 0;
    const pickIdx = parseInt(hasStagePart ? parts[3] : parts[2], 10);
    const session = soloHeistSessions.get(userId);
    if (
      !session ||
      session.kind !== "rob" ||
      (session.stageIndex || 0) !== expectedStage ||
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

    const picked = session.choices[pickIdx] || session.choices[0];
    if (picked.correct) {
      session.bonusPct = (session.bonusPct || 0) + ROB_PASS_BONUS_PCT;
      session.logs.push(
        `✅ **ด่าน ${(session.stageIndex || 0) + 1}:** ${session.scenario.passText} *(+${ROB_PASS_BONUS_PCT}%)*`
      );
    } else {
      session.bonusPct = (session.bonusPct || 0) - ROB_FAIL_PENALTY_PCT;
      session.logs.push(
        `❌ **ด่าน ${(session.stageIndex || 0) + 1}:** ${session.scenario.failText} *(-${ROB_FAIL_PENALTY_PCT}%)*`
      );
    }

    // ถ้ายังมีด่านต่อไป -> ไปด่านที่ 2!
    if ((session.stageIndex || 0) + 1 < ROB_TOTAL_STAGES) {
      session.stageIndex = (session.stageIndex || 0) + 1;
      const { scenario: nextSc, choices: nextCh } = pickScenarioAndChoices(
        ROB_MINIGAME_SCENARIOS,
        `rob:${userId}:s${session.stageIndex}`,
        5,
        "rob"
      );
      session.scenario = nextSc;
      session.choices = nextCh;
      session.createdAt = Date.now();
      await interaction.update(buildRobMinigamePayload(session));
      return true;
    }

    soloHeistSessions.delete(userId);
    const targetId = session.targetId;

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

    const targetPct = Math.max(
      10,
      Math.min(75, ROB_BASE_CHANCE_PCT + (session.bonusPct || 0))
    );
    const stageLine = session.logs.join("\n");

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
        const pct = randInt(15, 25) / 100;
        const stolen = Math.max(
          150,
          Math.min(2000, Math.floor(victimEco.galleons * pct))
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
      const compPay = 350;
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
                `⛓️ ถูกส่งเข้า **คุกอัซคาบัน 1 ชั่วโมง** *(ค่าประกันตัว **500 G**)*`
            )
            .setColor(0xe74c3c),
        ],
        components: [],
      });

      await sendToJail(interaction.client, userId, {
        minutes: 60,
        bailCost: 500,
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
      const bonusNote = stageDef.lootBonus
        ? `, ${heist.lootBonusLabel || "ทอง +25%"}`
        : "";
      session.logs.push(
        `✅ **ด่าน ${session.stageIndex + 1}:** ${session.scenario.passText} *(+${heist.passBonusPct}%${bonusNote})*`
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
          `solo:${userId}:${session.modeKey}:s${session.stageIndex}`,
          5,
          "solo"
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
      10,
      Math.min(85, heist.baseChancePct + session.bonusPct)
    );
    const rollPct = randInt(1, 100);
    const success = rollPct <= targetPct;

    u.lastHeist = Date.now();
    u.heistsTotal += 1;

    if (success) {
      const baseLoot = randInt(heist.minLoot, heist.maxLoot);
      const mult = session.lootBonus ? heist.lootBonusMult || 1.25 : 1.0;
      const loot = Math.round(baseLoot * mult);
      const eco = loadEconomy();
      const userEco = getEconomyUser(eco, userId);
      userEco.galleons += loot;
      let gemBonusText = "";
      if (heist.gemChance && Math.random() < heist.gemChance) {
        const gKey = Math.random() < 0.35 ? "ruby" : "amethyst";
        if (!userEco.gems || typeof userEco.gems !== "object") userEco.gems = {};
        userEco.gems[gKey] = (userEco.gems[gKey] || 0) + 1;
        gemBonusText = `\n💎 **ของแถมจากตู้นิรภัย:** ${GEMS[gKey].emoji} **${GEMS[gKey].name} ×1!!**`;
      }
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
              `📋 **สรุปมินิเกม (${heist.stages.length} ด่าน):**\n${session.logs.join("\n")}\n\n` +
                `🎲 **ผลสุ่มตัดสิน:** ทอยได้ **${rollPct}%** *(ต้อง ≤ ${targetPct}% — ผ่าน!)*${session.lootBonus ? ` • 💰 **โบนัส ${heist.lootBonusLabel || "+25% ทอง"}!**` : ""}\n\n` +
                `💰 กวาดเหรียญมาได้: **+${fmt(loot)} G** *(ยอดรวม **${fmt(userEco.galleons)} G**)*${gemBonusText}\n` +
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
            "เลือกเพื่อนที่ต้องการแอบล้วงกระเป๋าด้านล่าง *(จากนั้นเข้าสู่มินิเกม 2 ด่าน × 5 ตัวเลือก!)*:\n" +
              `• โอกาสเริ่มต้น **20%** • ตอบถูก **+20%** / ตอบผิด **-15%** *(สูงสุด **60%**)*\n` +
              `• สำเร็จ: ฉกเงินติดตัว **15–25%** *(สูงสุด **2,000 G**)* **+ โอกาส ${Math.round(ROB_WIPEOUT_CHANCE * 100)}% 💥 กวาดเงินติดตัวเหยื่อหายหมด 100%!**\n` +
              `• พลาด: เสียค่าทำขวัญให้เหยื่อ **350 G** + เข้าคุกอัซคาบัน **1 ชั่วโมง** *(ประกัน 500 G)*\n` +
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

    // ถ้ามีมินิเกม (shallow 3 ด่าน / goblin 4 ด่าน) -> เด้งมินิเกมด่านแรกเลย!
    if (!heist.noMinigame) {
      const firstStage = heist.stages[0];
      const { scenario, choices } = pickScenarioAndChoices(
        firstStage.scenarios,
        `solo:${userId}:${modeKey}:s0`,
        5,
        "solo"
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
