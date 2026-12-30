#!/usr/bin/env node
const fs = require("fs");
const http = require("http");
const { BRIDGE_STATE_FILE } = require("./adminBridge");

function printUsage() {
  console.log(`
Usage (run inside the Railway Console / Shell where bot.js is running):
  node cli.js add <userId> <amount>              Add wallet Galleons
  node cli.js addbank <userId> <amount>          Add directly to Gringotts bank vault
  node cli.js remove <userId> <amount>           Remove wallet Galleons
  node cli.js set <userId> <amount>              Set exact wallet Galleons
  node cli.js tobank <userId> <amount|all>       Move wallet cash into Gringotts bank vault
  node cli.js towallet <userId> <amount|all>     Move Gringotts bank vault back to wallet cash
  node cli.js bal <userId>                       Check user's wallet, bank, debt, level & floor
  node cli.js setlv <userId> <level>             Set adventurer level (1-999)
  node cli.js addlv <userId> <amount>            Add adventurer levels
  node cli.js setfloor <userId> <1-30>           Unlock dungeon floor (1-30)
  node cli.js additem <userId> <itemKey> [qty]   Give item/wand/armor/egg/gem to user (default qty 1)
  node cli.js removeitem <userId> <itemKey> [qty|all] Remove item/gem from user
  node cli.js pets [userId]                      Inspect all pets (or a specific user's pets)
  node cli.js resetpets [--dry-run]              Reset ALL pets/barns/pet foods/eggs for everyone & refund purchase cost
  node cli.js rollbackgacha [--dry-run] [rate]   Reclaim ALL Gacha items/eggs/rare pets & refund (default 2500 G/pull)
  node cli.js gachaclose                         Lock/close Mystery Box system
  node cli.js gachaopen                          Unlock/open Mystery Box system
  node cli.js petsclose                          Lock/close Magical Creatures Pet system
  node cli.js petsopen                           Unlock/open Magical Creatures Pet system

Examples:
  node cli.js add 534383658908385281 10000
  node cli.js rollbackgacha --dry-run
  node cli.js rollbackgacha 2500
`);
}

const args = process.argv.slice(2);
const action = (args[0] || "").toLowerCase();
const validActions = new Set([
  "add",
  "addbank",
  "remove",
  "set",
  "tobank",
  "towallet",
  "bal",
  "setlv",
  "addlv",
  "setfloor",
  "additem",
  "removeitem",
  "pets",
  "resetpets",
  "rollbackgacha",
  "gachaclose",
  "gachaopen",
  "petsclose",
  "petsopen",
]);

if (!action || !validActions.has(action)) {
  printUsage();
  process.exit(1);
}

let reqPayload;
if (
  action === "gachaclose" ||
  action === "gachaopen" ||
  action === "petsclose" ||
  action === "petsopen"
) {
  reqPayload = { action };
} else if (action === "pets") {
  reqPayload = {
    action: "pets",
    userId: args[1] ? String(args[1]).trim() : "",
  };
} else if (action === "resetpets") {
  const dryRun = args.includes("--dry-run") || args.includes("--preview");
  reqPayload = { action: "resetpets", dryRun };
} else if (action === "additem" || action === "removeitem") {
  const userId = args[1];
  const itemKey = args[2];
  const qtyArg = args[3];
  if (!userId || !itemKey) {
    printUsage();
    process.exit(1);
  }
  reqPayload = {
    action,
    userId: String(userId).trim(),
    itemKey: String(itemKey).trim(),
    qty:
      qtyArg === undefined
        ? 1
        : String(qtyArg).trim().toLowerCase() === "all"
          ? "all"
          : Number(qtyArg),
  };
} else if (action === "rollbackgacha") {
  const dryRun = args.includes("--dry-run") || args.includes("--preview");
  const numArg = args.slice(1).find((a) => /^\d+$/.test(a));
  reqPayload = {
    action: "rollbackgacha",
    dryRun,
    refundPerPull: numArg !== undefined ? Number(numArg) : 2500,
  };
} else {
  const userId = args[1];
  const amountArg = args[2];
  if (!userId || (action !== "bal" && amountArg === undefined)) {
    printUsage();
    process.exit(1);
  }
  const normalizedAmount =
    amountArg === undefined
      ? undefined
      : String(amountArg).trim().toLowerCase() === "all"
        ? "all"
        : Number(amountArg);
  reqPayload = {
    action,
    userId: String(userId).trim(),
    amount: normalizedAmount,
  };
}

if (!fs.existsSync(BRIDGE_STATE_FILE)) {
  console.error(
    "❌ ไม่พบโปรเซสบอทที่กำลังรันอยู่ในเครื่องนี้ (ไม่พบ data/.admin-cli.json)\n" +
      "   กรุณารันคำสั่งนี้ใน Railway Console/Shell ของ service ที่รัน bot.js อยู่ครับ"
  );
  process.exit(1);
}

let state;
try {
  state = JSON.parse(fs.readFileSync(BRIDGE_STATE_FILE, "utf8"));
} catch (err) {
  console.error("❌ อ่านไฟล์ bridge state ไม่ได้:", err.message);
  process.exit(1);
}

const body = JSON.stringify(reqPayload);

const req = http.request(
  {
    hostname: "127.0.0.1",
    port: state.port,
    path: "/admin",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      Authorization: `Bearer ${state.token}`,
    },
    timeout: 5000,
  },
  (res) => {
    let raw = "";
    res.on("data", (chunk) => (raw += chunk));
    res.on("end", () => {
      try {
        const data = JSON.parse(raw || "{}");
        if (!data.ok) {
          console.error(`❌ Error: ${data.error || raw}`);
          process.exit(1);
        }
        const fmt = (n) => Math.floor(Number(n) || 0).toLocaleString();
        if (data.action === "gachaclose" || data.action === "gachaopen") {
          console.log(
            data.locked
              ? "🔒 ปิดระบบกล่องสุ่มเวทมนตร์ชั่วคราวเรียบร้อยแล้ว!"
              : "🔓 เปิดระบบกล่องสุ่มเวทมนตร์ให้ผู้เล่นเปิดได้ตามปกติแล้ว!"
          );
        } else if (data.action === "petsclose" || data.action === "petsopen") {
          console.log(
            data.locked
              ? "🔒 ปิดระบบสัตว์เลี้ยงวิเศษชั่วคราวเรียบร้อยแล้ว!"
              : "🔓 เปิดระบบสัตว์เลี้ยงวิเศษให้ผู้เล่นใช้งานได้ตามปกติแล้ว!"
          );
        } else if (data.action === "pets") {
          const list = data.users || [];
          if (list.length === 0) {
            console.log("🐾 ยังไม่มีผู้เล่นคนไหนมีสัตว์เลี้ยงในคอกเลย");
          } else {
            const totalPets = list.reduce((s, u) => s + (u.count || 0), 0);
            console.log(`🐾 รายการสัตว์เลี้ยง (${list.length} คน • รวม ${totalPets} ตัว):`);
            for (const u of list) {
              console.log(`   - User ${u.userId} (คอก ${u.count}/${u.barnSlots} ช่อง):`);
              if (!u.pets.length) {
                console.log("       (ยังไม่มีสัตว์ในคอก)");
              }
              for (const p of u.pets) {
                const modeTag =
                  p.mode === "dead" ? "💀ตาย" : p.mode === "companion" ? "🐾พาออกศึก" : "🏡อยู่คอก";
                console.log(
                  `       • ${p.name} [${p.rarity}] Lv.${p.level} | พลัง ${p.power} | อิ่ม ${p.hunger}% | ${modeTag}`
                );
              }
            }
          }
        } else if (data.action === "resetpets") {
          const modeLabel = data.dryRun
            ? "🔍 [DRY-RUN PREVIEW — ยังไม่ได้ลบจริง]"
            : "🧹 [RESET สัตว์เลี้ยงทั้งหมดทุกคน สำเร็จ!!]";
          console.log(
            `${modeLabel}\n` +
              `   ผู้เล่นที่ได้รับผลกระทบ: ${data.usersCount} คน\n` +
              `   สัตว์เลี้ยงที่ลบทั้งหมด: ${data.totalPetsRemoved} ตัว\n` +
              `   อาหารสัตว์ที่ดึงคืน: ${data.totalFoodsRemoved} ชิ้น\n` +
              `   ไข่สัตว์ที่ดึงคืน: ${data.totalEggsRemoved} ฟอง\n` +
              `   คอกสัตว์ที่รีเซ็ตกลับ 3 ช่อง: ${data.totalBarnsReset} คน\n` +
              `   ยอดเงินคืนรวม (ค่าซื้อสัตว์ + อาหาร + ขยายคอก): +${fmt(data.totalRefunded)} G`
          );
          for (const row of data.affected || []) {
            const parts = [];
            if (row.petsRemoved.length) parts.push(`สัตว์: ${row.petsRemoved.join(", ")} (+${fmt(row.petRefund)} G)`);
            if (row.prevBarnSlots > 3) parts.push(`คอก ${row.prevBarnSlots}->3 (+${fmt(row.barnRefund)} G)`);
            if (row.foodsRemoved.length) parts.push(`อาหาร: ${row.foodsRemoved.join(", ")} (+${fmt(row.foodRefund)} G)`);
            if (row.eggsRemoved.length) parts.push(`ไข่: ${row.eggsRemoved.join(", ")}`);
            console.log(
              `   - User ${row.userId}: คืนรวม +${fmt(row.refund)} G (ยอดใหม่ ${fmt(row.newWallet)} G) | ${parts.join(" | ")}`
            );
          }
        } else if (data.action === "rollbackgacha") {
          const modeLabel = data.dryRun ? "🔍 [DRY-RUN PREVIEW — ยังไม่ได้ลบจริง]" : "🧹 [ROLLBACK GACHA + คอกสัตว์ สำเร็จ!!]";
          console.log(
            `${modeLabel}\n` +
              `   ผู้เล่นที่ได้รับผลกระทบ: ${data.usersCount} คน\n` +
              `   ไอเทมกล่องสุ่มที่ดึงคืน: ${data.totalItemsRemoved} ชิ้น\n` +
              `   สัตว์หายาก/ตำนานที่ดึงคืน: ${data.totalPetsRemoved} ตัว\n` +
              `   คอกสัตว์ที่รีเซ็ตกลับ 3 ช่อง: ${data.totalBarnsReset || 0} คน\n` +
              `   ยอดเงินคืนรวม (กล่อง ${fmt(data.refundPerPull)} G/ครั้ง + ค่าขยายคอก): +${fmt(data.totalRefunded)} G`
          );
          for (const row of data.affected || []) {
            const barnNote =
              row.prevBarnSlots > 3
                ? ` | คอก ${row.prevBarnSlots}->3 (+${fmt(row.barnRefund)} G)`
                : "";
            console.log(
              `   - User ${row.userId}: เปิด ${row.pulls} ครั้ง | คืนรวม +${fmt(row.refund)} G (ยอดใหม่ ${fmt(row.newWallet)} G)${barnNote} | ของ: ${row.itemNames.join(", ") || "-"}${row.petsRemoved.length ? ` | สัตว์: ${row.petsRemoved.join(", ")}` : ""}`
            );
          }
        } else if (data.action === "tobank" || data.action === "towallet") {
          const dir = data.action === "tobank" ? "Wallet → Bank" : "Bank → Wallet";
          console.log(
            `🏦 [${data.action.toUpperCase()}] User ${data.userId} ย้ายเงิน (${dir}) จำนวน ${fmt(data.moved)} G สำเร็จ!\n` +
              `   Wallet: ${fmt(data.galleons)} G | Bank: ${fmt(data.bankBalance)} G`
          );
        } else if (data.action === "setlv" || data.action === "addlv") {
          console.log(
            `⭐ [${data.action.toUpperCase()}] User ${data.userId} สำเร็จ!\n` +
              `   Adventurer Level: Lv.${data.prevLevel} → Lv.${data.level} (Max Floor: ${data.maxFloor})`
          );
        } else if (data.action === "setfloor") {
          console.log(
            `🏰 [SETFLOOR] User ${data.userId} สำเร็จ!\n` +
              `   ปลดล็อกดันเจี้ยนถึงชั้น: ${data.maxFloor} (เคลียร์แล้วชั้น ${data.highestCleared} • Lv.${data.level})`
          );
        } else if (data.action === "additem") {
          console.log(
            `🎁 [ADDITEM] เสก ${data.itemName} ×${fmt(data.delta)} ให้ User ${data.userId} สำเร็จ! (รวมในคลัง ×${fmt(data.newQty)})`
          );
        } else if (data.action === "removeitem") {
          console.log(
            `🗑️ [REMOVEITEM] ลบ ${data.itemName} ×${fmt(data.delta)} จาก User ${data.userId} สำเร็จ! (เหลือในคลัง ×${fmt(data.newQty)})`
          );
        } else if (data.action === "bal") {
          console.log(
            `💰 User ${data.userId}:\n` +
              `   Wallet: ${fmt(data.galleons)} G\n` +
              `   Bank:   ${fmt(data.bankBalance)} G\n` +
              `   Debt:   ${fmt(data.debt)} G\n` +
              `   Total:  ${fmt(data.total)} G\n` +
              `   RPG:    Lv.${data.level || 1} | Max Floor: ${data.maxFloor || 1}`
          );
        } else {
          console.log(
            `✅ [${data.action.toUpperCase()}] User ${data.userId} สำเร็จ!\n` +
              `   Wallet: ${fmt(data.galleons)} G | Bank: ${fmt(data.bankBalance)} G`
          );
        }
      } catch (err) {
        console.error("❌ Invalid response:", raw);
        process.exit(1);
      }
    });
  }
);

req.on("error", (err) => {
  console.error(
    `❌ เชื่อมต่อโปรเซสบอทไม่สำเร็จ (${err.code || err.message}) — ตรวจสอบว่าบอทกำลังรันอยู่ใน container เดียวกัน`
  );
  process.exit(1);
});

req.write(body);
req.end();
