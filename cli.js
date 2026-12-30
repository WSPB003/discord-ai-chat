#!/usr/bin/env node
const fs = require("fs");
const http = require("http");
const { BRIDGE_STATE_FILE } = require("./adminBridge");

function printUsage() {
  console.log(`
Usage (run inside the Railway Console / Shell where bot.js is running):
  node cli.js add <userId> <amount>       Add wallet Galleons
  node cli.js addbank <userId> <amount>   Add directly to Gringotts bank vault
  node cli.js remove <userId> <amount>    Remove wallet Galleons
  node cli.js set <userId> <amount>       Set exact wallet Galleons
  node cli.js bal <userId>                Check user's wallet, bank & debt

Example:
  node cli.js add 534383658908385281 10000
`);
}

const [, , action, userId, amountArg] = process.argv;
const validActions = new Set(["add", "addbank", "remove", "set", "bal"]);

if (!action || !validActions.has(action.toLowerCase()) || !userId) {
  printUsage();
  process.exit(1);
}

if (action.toLowerCase() !== "bal" && amountArg === undefined) {
  printUsage();
  process.exit(1);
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

const body = JSON.stringify({
  action: action.toLowerCase(),
  userId: String(userId).trim(),
  amount: amountArg !== undefined ? Number(amountArg) : undefined,
});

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
        if (data.action === "bal") {
          console.log(
            `💰 User ${data.userId}:\n` +
              `   Wallet: ${fmt(data.galleons)} G\n` +
              `   Bank:   ${fmt(data.bankBalance)} G\n` +
              `   Debt:   ${fmt(data.debt)} G\n` +
              `   Total:  ${fmt(data.total)} G`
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
