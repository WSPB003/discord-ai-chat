// ===== ตัวช่วยจัดการหลาย Channel ID (คั่นด้วยลูกน้ำ ,) สำหรับรองรับหลาย Discord Server แชร์ข้อมูลเดียวกัน =====

function parseChannelIds(rawValue = "") {
  if (!rawValue) return [];
  const list = Array.isArray(rawValue) ? rawValue : String(rawValue).split(/[,\s]+/);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = String(item || "").trim();
    if (/^\d{15,22}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function hasChannelId(rawValue, channelId) {
  if (!channelId) return false;
  return parseChannelIds(rawValue).includes(String(channelId).trim());
}

// หา Channel ID ที่อยู่ใน Guild เดียวกับที่เกิดเหตุการณ์ (ใช้ cache ก่อน ไม่ยิง API เกินจำเป็น)
function findCachedChannelIdForGuild(client, rawValue, guildId) {
  const ids = parseChannelIds(rawValue);
  if (ids.length === 0) return "";
  if (!guildId || !client?.channels?.cache) return ids[0];
  for (const id of ids) {
    const ch = client.channels.cache.get(id);
    if (ch && ch.guildId === guildId) return id;
  }
  return "";
}

// Fetch ช่องที่ตรงกับ Guild เป้าหมาย (ถ้าส่ง guildId มาแต่ Guild นั้นไม่ได้ตั้งช่องนี้ไว้ -> คืน null กันประกาศรั่วข้ามเซิร์ฟ!)
async function resolveChannelForGuild(client, rawValue, guildId = null) {
  const ids = parseChannelIds(rawValue);
  if (ids.length === 0 || !client?.channels) return null;

  // ถ้าไม่ได้ระบุ guildId -> ใช้ช่องแรกเหมือนเดิม
  if (!guildId) {
    const first =
      client.channels.cache?.get(ids[0]) ||
      (await client.channels.fetch?.(ids[0]).catch(() => null));
    return first && (first.isTextBased?.() || typeof first.send === "function")
      ? first
      : null;
  }

  // 1) เช็กจาก cache ก่อน (เร็ว 0ms)
  for (const id of ids) {
    const cached = client.channels.cache?.get(id);
    if (cached && cached.guildId === guildId) {
      return cached.isTextBased?.() || typeof cached.send === "function"
        ? cached
        : null;
    }
  }

  // 2) ถ้ายังไม่อยู่ใน cache ค่อย fetch ทีละช่อง
  for (const id of ids) {
    const fetched = await client.channels.fetch?.(id).catch(() => null);
    if (fetched && fetched.guildId === guildId) {
      return fetched.isTextBased?.() || typeof fetched.send === "function"
        ? fetched
        : null;
    }
  }

  // Guild นี้ไม่ได้เปิดห้องประเภทนี้ไว้ -> ไม่ส่งข้ามไปรกอีกเซิร์ฟ!
  return null;
}

// ตรวจว่า Guild นี้มีห้องประเภทนี้อยู่หรือไม่ (ใช้ตัดสินใจว่าจะพ่วงปุ่มธนาคารในร้านค้า / ปุ่มตีบวกในเหมือง หรือแยกห้อง)
function guildHasChannel(client, rawValue, guildId) {
  return Boolean(findCachedChannelIdForGuild(client, rawValue, guildId));
}

// คืน `<#channelId>` ของ Guild นั้น หรือข้อความ fallback ถ้า Guild นั้นไม่มีห้องแยก
function formatChannelRefForGuild(client, rawValue, guildId, fallbackText) {
  const id = findCachedChannelIdForGuild(client, rawValue, guildId);
  return id ? `<#${id}>` : fallbackText;
}

module.exports = {
  parseChannelIds,
  hasChannelId,
  findCachedChannelIdForGuild,
  resolveChannelForGuild,
  guildHasChannel,
  formatChannelRefForGuild,
};
