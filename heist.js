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
              { label: "🏃 วิ่งสับขาผ่านหน้ามันไปให้ไวที่สุด", correct: false },
              { label: "🗣️ ชวนก็อบลินคุยเรื่องดินฟ้าอากาศ", correct: false },
            ],
            passText: "ย่องผ่านยามมาหน้าตู้เซฟได้แบบเนียนกริบ!",
            failText: "ทำเสียงรองเท้าดังจนก็อบลินหันขวับมาเพ่งมอง!",
          },
          {
            prompt: "แม่กุญแจเวทหน้าตู้นิรภัยชั้นตื้นมีสายฟ้าแลบอ่อนๆ กันคนสะเดาะ!",
            choices: [
              { label: "🔑 ร่ายไฟไนต์ถอนมนตร์ก่อนแล้วค่อยสะเดาะด้วย Alohomora", correct: true },
              { label: "🔨 เอาค้อนเหล็กทุบแม่กุญแจตรงๆ", correct: false },
              { label: "💦 สาดน้ำใส่สายฟ้าให้ดับ", correct: false },
            ],
            passText: "ถอนมนตร์แล้วเปิดประตูเซฟออกได้ไร้เสียงเตือนภัย!",
            failText: "โดนไฟฟ้าช็อตสะดุ้งจนเสียงเตือนภัยเบาๆ เริ่มดัง!",
          },
          {
            prompt: "คว้าถุงเหรียญได้แล้ว แต่พื้นหน้าทางออกมีแผ่นกระดานส่งเสียงร้อง!",
            choices: [
              { label: "🪶 ร่ายคาถาตัวเบาแล้วก้าวเหยียบเฉพาะขอบหิน", correct: true },
              { label: "🦘 กระโดดตึงตังข้ามแผ่นกระดานไปเลย", correct: false },
              { label: "💣 เป่ากระดานทิ้งให้เป็นรู", correct: false },
            ],
            passText: "ย่องผ่านแผ่นกับดักออกมาได้อย่างเงียบเชียบ!",
            failText: "เหยียบพลาดจนกระดานร้องลั่นโถง ยามเริ่มวิ่งมาดู!",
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
              { label: "😎 เดินเชิดหน้าเบ่งว่าตัวเองเป็นรัฐมนตรี", correct: false },
              { label: "🥊 ชกก็อบลินแล้ววิ่งขึ้นรถรางเอง", correct: false },
            ],
            passText: "ผ่านด่านตรวจลงรถรางมาได้แบบไม่เป็นที่สงสัย!",
            failText: "ก็อบลินจับพิรุธได้บางส่วน รีบส่งสัญญาณให้ยามชั้นล่าง!",
          },
          {
            prompt: "ทางแยกรางรถไฟใต้ดินมี 3 ราง ต้องเลือกทางไหนไปห้องเซฟชั้นลึก?",
            choices: [
              { label: "🧭 ร่ายคาถาชี้ทิศและสังเกตรอยคบเพลิงสีทองของก็อบลิน", correct: true },
              { label: "🎲 หลับตาสับคันโยกรางมั่วๆ เอาดวงเข้าว่า", correct: false },
              { label: "🛑 หยุดรถรางกลางทางแล้วเดินเท้าเปล่าลงเหว", correct: false },
            ],
            passText: "เลี้ยวเข้ารางลับถึงหน้าห้องเซฟชั้นลึกอย่างแม่นยำ!",
            failText: "รถรางวิ่งผิดโค้งชนไม้กั้นเสียงดังสนั่น!",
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
              { label: "💥 ร่ายระเบิดกัมปนาทใส่หน้าตู้เซฟเต็มแรง", correct: false },
              { label: "🔧 ใช้ชะแลงงัดแผ่นรูนออกตรงๆ", correct: false },
            ],
            passText: "วงรูนเรียงครบเปิดเซฟกว้าง! เจอหีบทองโบนัส (+15% ทอง)!",
            failText: "วงรูนดีดกลับพร้อมเสียงหวอดังลั่น พลาดหีบโบนัสไป!",
          },
          {
            prompt: "ในตู้เซฟมีลูกแก้วเตือนภัยวางอยู่บนกองเหรียญทองก้อนใหญ่!",
            choices: [
              { label: "🪶 ร่ายวิงการ์เดียม เลวิโอซ่าค่อยๆ ยกลูกแก้ววางบนเบาะผ้าก่อนหยิบทอง", correct: true },
              { label: "👜 รีบกระชากถุงทองออกมาให้ลูกแก้วกลิ้งตกพื้น", correct: false },
              { label: "🔥 เผาลูกแก้วทิ้งให้แตกคามือ", correct: false },
            ],
            passText: "ยกลูกแก้วออกได้เงียบกริบ กวาดทองก้อนใหญ่ได้ครบ (+15% ทอง)!",
            failText: "ลูกแก้วตกแตกส่งแสงสีแดงวาบทั่วห้องเซฟ!",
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
      { label: "🏃 วิ่งพุ่งเข้าไปล้วงกระเป๋าเสื้อด้านหน้าตรงๆ", correct: false },
      { label: "📣 ตะโกนเรียกชื่อเพื่อนแล้วล้วงตอนมันหันมามอง", correct: false },
    ],
    passText: "อาศัยจังหวะทีเผลอได้เนียนกริบระดับมืออาชีพ!",
    failText: "มือสั่นไปหน่อยจนไปสะกิดแขนเป้าหมายให้หันมามอง!",
  },
  {
    prompt: "ถุงเหรียญของเป้าหมายผูกเชือกเวทมนตร์ติดกับเข็มขัดไว้แน่นมาก!",
    choices: [
      { label: "✂️ แอบร่ายคาถาตัดเชือกเงียบๆ (Diffindo เบาๆ) แล้วรับถุงเหรียญ", correct: true },
      { label: "💪 กระชากถุงเหรียญสุดแรงเกิดจนเข็มขัดแทบขาด", correct: false },
      { label: "🔥 จุดไฟเผาเชือกตรงเอวเป้าหมาย", correct: false },
    ],
    passText: "ตัดเชือกเงียบกริบไม่ให้เป้าหมายรู้ตัวสักนิด!",
    failText: "ดึงแรงไปหน่อยจนเป้าหมายสะดุ้งรู้ตัวทันที!",
  },
  {
    prompt: "มีคนเดินผ่านแถวนั้นพอดีตอนคุณกำลังจะย่องเข้าประชิดเป้าหมาย!",
    choices: [
      { label: "🌫️ ใช้คาถาพรางตัวกลมกลืนไปกับฝูงชนแล้วค่อยลงมือตอนคนเบียด", correct: true },
      { label: "👀 ยืนจ้องกระเป๋าเป้าหมายตาไม่กะพริบกลางถนน", correct: false },
      { label: "💨 ผลักคนเดินผ่านล้มระเนระนาดแล้ววิ่งไปฉก", correct: false },
    ],
    passText: "อาศัยจังหวะฝูงชนบังสายตาลงมือได้แนบเนียนสุดๆ!",
    failText: "ทำท่าทางมีพิรุธเกินไปจนคนรอบข้างหันมามองกันหมด!",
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
          { label: "🗣️ ตะโกนทักทายเสียงดังให้มันตกใจ", correct: false },
          { label: "💰 โยนเหรียญทองปาหัวมันให้สลบ", correct: false },
        ],
        passText: "ย่องผ่านสายตาก็อบลินไปได้แบบไร้ร่องรอย!",
        failText: "ทำเสียงดังจนก็อบลินเริ่มสงสัย รีบกดปุ่มเตือนภัยเบื้องต้น!",
      },
      {
        prompt: "รถรางนิรภัยกำลังพุ่งเข้าโค้ง 'น้ำตกหัวขโมย' ที่จะล้างมนตร์ปลอมตัวออกหมด!",
        choices: [
          { label: "🛡️ ร่ายม่านกันน้ำและคาถาเบรกชะลอรถราง", correct: true },
          { label: "🚀 เร่งความเร็วพุ่งทะลุน้ำตกไปตรงๆ", correct: false },
          { label: "🤸 กระโดดลงจากรถรางกลางเหวมืด", correct: false },
        ],
        passText: "เบรกรถรางและกันน้ำตกไว้ได้เนียนกริบ ทั้งแก๊งไม่เปียกสักหยด!",
        failText: "น้ำตกสาดเปียกโชกจนมนตร์ปลอมตัวหลุด ยามด้านล่างเห็นเงาแวบๆ!",
      },
      {
        prompt: "หน้าประตูหินชั้นลึกมียามก็อบลิน 2 ตัวเฝ้าปุ่มสัญญาณเตือนภัยอยู่!",
        choices: [
          { label: "😴 เป่าผงนิทราพร้อมร่ายคาถาเก็บเสียงรอบห้อง", correct: true },
          { label: "💥 ยิงคาถาระเบิดประตูให้พังคามือ", correct: false },
          { label: "🏃 วิ่งชนทะลุยามเข้าไปดื้อๆ", correct: false },
        ],
        passText: "ยามหลับปุ๋ยทั้งคู่แบบเงียบกริบ ทางสะดวก!",
        failText: "ยามสะดุ้งตื่นกดออดเตือนภัยดังลั่นโถง!",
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
          { label: "💣 แปะระเบิดกัมปนาทหน้าประตูเซฟ", correct: false },
          { label: "🔨 เอาอีเต้องัดบานประตูเหล็ก", correct: false },
        ],
        passText: "กลอนนิรภัยคลายล็อกเปิดกว้าง! เจอหีบทองคำโบนัสซ่อนอยู่ด้านใน (+20% ทอง)!",
        failText: "ปลดกลอนพลาดจนประกายไฟแลบ เสียเวลาเก็บหีบโบนัสไป!",
      },
      {
        prompt: "สมบัติในห้องติดคำสาปเจมินิโอ้ ถ้าแตะผิดชิ้นมันจะแตกลูกหลานร้อนจัดท่วมห้อง!",
        choices: [
          { label: "🧤 ใช้ถุงมือหนังมังกรคีบเฉพาะถุงทองหลักอย่างใจเย็น", correct: true },
          { label: "🤲 กอบทองด้วยมือเปล่าให้เร็วที่สุด", correct: false },
          { label: "🔥 พ่นไฟเผาคำสาปทิ้งให้หมด", correct: false },
        ],
        passText: "กวาดทองหลักและหีบลับออกมาได้โดยไม่กระตุ้นคำสาป (+20% ทอง)!",
        failText: "ทองแตกลูกหลานร้อนจี๋กลิ้งเสียงดังสนั่นห้องนิรภัย!",
      },
      {
        prompt: "พื้นห้องนิรภัยเริ่มสั่น กลไกกับดักกำลังจะปิดประตูหินขังแก๊งไว้ข้างใน!",
        choices: [
          { label: "🪄 เสกหินถ่วงกลไกพื้นแล้วค้ำประตูด้วยคาถาตรึง", correct: true },
          { label: "💃 วิ่งหลบแผ่นกับดักมั่วๆ ไปเรื่อยๆ", correct: false },
          { label: "🏃 ปล่อยประตูปิดแล้วค่อยหาทางออกทีหลัง", correct: false },
        ],
        passText: "หยุดกลไกทันเวลาพอดี แถมหยิบหีบทองคำติดมือมาได้เพิ่ม (+20% ทอง)!",
        failText: "เกือบโดนประตูหนีบ ต้องทิ้งถุงทองบางส่วนเพื่อมุดออกมา!",
      },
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
          { label: "🔦 ส่องไฟฉายเข้าตามังกรให้แสบตา", correct: false },
          { label: "🗣️ ตะโกนด่าให้มันกลับไปนอน", correct: false },
        ],
        passText: "มังกรยอมถอยและให้ทั้งแก๊งปีนขึ้นหลังได้สำเร็จ!",
        failText: "มังกรโกรธพ่นไฟเฉียดหัวจนทั้งแก๊งวิ่งกระเจิง!",
      },
      {
        prompt: "โซ่ตรวนเหล็กที่ขาหลังมังกรยังล่ามกับเสาหิน ทำให้บินหนีขึ้นฟ้าไม่ได้!",
        choices: [
          { label: "⚡ ร่ายคาถาตัดโซ่ (Diffindo) พร้อมกันแล้วปล่อยมังกรทะยาน!", correct: true },
          { label: "💪 ช่วยกันดึงโซ่เหล็กหนาด้วยมือเปล่า", correct: false },
          { label: "🧊 เสกน้ำแข็งแช่ปีกมังกรไว้ก่อน", correct: false },
        ],
        passText: "โซ่ขาดสะบั้น! มังกรขาวกระพือปีกพุ่งทะยานขึ้นเพดานโถง!",
        failText: "เสียเวลาปลดโซ่นานเกินไปจนมือปราบมารวิ่งกรูเข้ามาใกล้!",
      },
      {
        prompt: "มือปราบมารตั้งแถวปิดประตูหน้าธนาคารกริงกอตส์ไว้หมดแล้ว!",
        choices: [
          { label: "🐉 บังคับมังกรพุ่งทะลุหลังคากระจกโถงใหญ่หนีขึ้นฟ้า!", correct: true },
          { label: "🚪 เดินออกประตูหน้าทำเนียนเป็นลูกค้าปกติ", correct: false },
          { label: "🕳️ มุดซ่อนในถังขยะข้างเคาน์เตอร์", correct: false },
        ],
        passText: "มังกรขาวพังหลังคากระจกบินหนีขึ้นท้องฟ้าไปอย่างสุดเท่!",
        failText: "โดนมือปราบมารดักล้อมหน้าประตูจนเกือบหนีไม่พ้น!",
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
  const scenario = stageDef.scenarios[randInt(0, stageDef.scenarios.length - 1)];
  const shuffled = scenario.choices
    .map((c) => ({ ...c }))
    .sort(() => Math.random() - 0.5);
  lobby.stageIndex = stageIndex;
  lobby.currentScenario = scenario;
  lobby.currentChoices = shuffled;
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
    const scenario =
      ROB_MINIGAME_SCENARIOS[randInt(0, ROB_MINIGAME_SCENARIOS.length - 1)];
    const shuffled = scenario.choices
      .map((c) => ({ ...c }))
      .sort(() => Math.random() - 0.5);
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
      const nextScenario =
        nextStage.scenarios[randInt(0, nextStage.scenarios.length - 1)];
      session.scenario = nextScenario;
      session.choices = nextScenario.choices
        .map((c) => ({ ...c }))
        .sort(() => Math.random() - 0.5);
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
      const scenario =
        firstStage.scenarios[randInt(0, firstStage.scenarios.length - 1)];
      const session = {
        kind: "solo",
        modeKey,
        stageIndex: 0,
        bonusPct: 0,
        lootBonus: false,
        logs: [],
        scenario,
        choices: scenario.choices
          .map((c) => ({ ...c }))
          .sort(() => Math.random() - 0.5),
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
