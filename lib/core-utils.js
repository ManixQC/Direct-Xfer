'use strict';

const crypto = require('crypto');
const net = require('net');

function int(value, def) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : def;
}
function bool(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

function parseTrustProxy(v) {
  const raw = String(v || '').trim();
  const s = raw.toLowerCase();
  if (!s || ['false', '0', 'no', 'off'].includes(s)) return false;
  if (['true', 'yes', 'on'].includes(s)) return 1;
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    return Number.isFinite(n) && n > 0 ? n : false;
  }
  // Express/proxy-addr accepts explicit IP/CIDR trust lists. Preserve only
  // literal IPv4/IPv6/CIDR tokens; named presets and arbitrary strings are
  // rejected so L3 deployments can bind intermediary trust to concrete peers.
  const tokens = raw.split(/[\s,;]+/).filter(Boolean);
  const validLiteral = (token) => {
    const slash = token.lastIndexOf('/');
    const host = slash >= 0 ? token.slice(0, slash) : token;
    const family = net.isIP(host);
    if (!family) return false;
    if (slash < 0) return true;
    const prefixText = token.slice(slash + 1);
    if (!/^\d+$/.test(prefixText)) return false;
    const prefix = Number(prefixText);
    return Number.isInteger(prefix) && prefix >= 0 && prefix <= (family === 4 ? 32 : 128);
  };
  if (tokens.length && tokens.every(validLiteral)) return tokens.join(', ');
  return false;
}
const TRUST_PROXY = parseTrustProxy(process.env.TRUST_PROXY);

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, '').split('.');
  const pb = String(b).replace(/^v/, '').split('.');
  for (let i = 0; i < 3; i++) {
    const d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

function isPrivateIp(ip) {
  const v = String(ip || '').replace(/^::ffff:/i, '');
  if (!v || v === '127.0.0.1' || v === '::1') return true;
  if (/^10\./.test(v)) return true;
  if (/^192\.168\./.test(v)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(v)) return true;
  if (/^169\.254\./.test(v)) return true;
  if (/^f[cd]/i.test(v)) return true;
  return false;
}

function ipToInt(ip) {
  const p = String(ip).split('.');
  if (p.length !== 4) return null;
  const n = ((parseInt(p[0], 10) << 24) | (parseInt(p[1], 10) << 16) | (parseInt(p[2], 10) << 8) | parseInt(p[3], 10)) >>> 0;
  return Number.isFinite(n) ? n : null;
}
function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}
function maskToPrefix(mask) {
  const m = ipToInt(mask);
  if (m == null) return null;
  let count = 0, x = m >>> 0;
  for (let i = 0; i < 32; i++) { if ((x >>> 31) & 1) count++; x = (x << 1) >>> 0; }
  return count;
}

function parseIpList(str) {
  const out = [];
  for (const raw of String(str || '').split(/[\s,]+/)) {
    const item = raw.trim();
    if (!item) continue;
    const slash = item.indexOf('/');
    const base = ipToInt(slash === -1 ? item : item.slice(0, slash));
    if (base == null) continue;
    let prefix = slash === -1 ? 32 : parseInt(item.slice(slash + 1), 10);
    if (!Number.isFinite(prefix) || prefix < 0 || prefix > 32) prefix = 32;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    out.push({ base: (base & mask) >>> 0, mask });
  }
  return out;
}
function ipInList(ip, list) {
  const n = ipToInt(String(ip || '').replace(/^::ffff:/i, ''));
  if (n == null) return false;
  for (const net of list) if (((n & net.mask) >>> 0) === net.base) return true;
  return false;
}
function isLoopback(ip) {
  const v = String(ip || '').replace(/^::ffff:/i, '');
  return v === '::1' || v.startsWith('127.');
}

function flagFromCode(cc) {
  const c = String(cc || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (c.length !== 2) return '🌐';
  const base = 0x1f1e6;
  return c.split('').map((ch) => String.fromCodePoint(base + ch.charCodeAt(0) - 65)).join('');
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) {
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function csvField(v) {
  let s = v == null ? '' : String(v);
  // Spreadsheet engines may treat any of these leading bytes as formula/control
  // syntax. Prefix with a single quote before RFC 4180 quoting so exported audit
  // and statistics CSV files cannot execute attacker-controlled formulas.
  if (/^[=+\-@\t\r\0]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function formatBytes(bytes) {
  if (bytes == null || isNaN(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = Number(bytes);
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n.toFixed(u === 0 ? 0 : 1)} ${units[u]}`;
}

function encodePath(p) {
  return String(p).split('/').map(encodeURIComponent).join('/');
}

// Runs `fn` with at most `limit` concurrent executions while preserving order.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const workers = new Array(size).fill(0).map(async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

// Half-open byte-range interval helpers ([start, end)) for parallel positioned
// chunk uploads and gap-aware resume status.
function mergeByteRanges(ranges, start = null, end = null, cap = Number.MAX_SAFE_INTEGER) {
  const limit = Number.isSafeInteger(cap) && cap >= 0 ? cap : Number.MAX_SAFE_INTEGER;
  const all = [];
  if (Array.isArray(ranges)) {
    for (const row of ranges) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const a = Number(row[0]), b = Number(row[1]);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) continue;
      const from = Math.max(0, Math.min(limit, a));
      const to = Math.max(0, Math.min(limit, b));
      if (to > from) all.push([from, to]);
    }
  }
  if (start != null && end != null) {
    const a = Number(start), b = Number(end);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) {
      const from = Math.max(0, Math.min(limit, a));
      const to = Math.max(0, Math.min(limit, b));
      if (to > from) all.push([from, to]);
    }
  }
  all.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const row of all) {
    const last = merged[merged.length - 1];
    if (last && row[0] <= last[1]) last[1] = Math.max(last[1], row[1]);
    else merged.push([row[0], row[1]]);
  }
  return merged.slice(0, 2048);
}

function byteRangesTotal(ranges, cap = Number.MAX_SAFE_INTEGER) {
  const merged = mergeByteRanges(ranges, null, null, cap);
  let sum = 0;
  for (const [a, b] of merged) sum += (b - a);
  return sum;
}

function byteRangesContiguousOffset(ranges, cap = Number.MAX_SAFE_INTEGER) {
  const merged = mergeByteRanges(ranges, null, null, cap);
  return merged.length && merged[0][0] === 0 ? merged[0][1] : 0;
}

function byteRangesComplete(ranges, total) {
  const cap = Number(total);
  if (!Number.isSafeInteger(cap) || cap < 0) return false;
  if (cap === 0) return true;
  const merged = mergeByteRanges(ranges, null, null, cap);
  return merged.length === 1 && merged[0][0] === 0 && merged[0][1] >= cap;
}

function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return Number(aStart) < Number(bEnd) && Number(bStart) < Number(aEnd);
}

function missingByteRanges(ranges, total) {
  const cap = Number(total);
  if (!Number.isSafeInteger(cap) || cap <= 0) return [];
  const merged = mergeByteRanges(ranges, null, null, cap);
  const gaps = [];
  let cursor = 0;
  for (const [a, b] of merged) {
    if (a > cursor) gaps.push([cursor, a]);
    if (b > cursor) cursor = b;
  }
  if (cursor < cap) gaps.push([cursor, cap]);
  return gaps;
}

module.exports = {
  int, bool, parseTrustProxy, compareSemver,
  isPrivateIp, ipToInt, intToIp, maskToPrefix, parseIpList, ipInList, isLoopback, flagFromCode,
  timingSafeEqualStr, esc, jsonForScript, csvField, formatBytes, encodePath, mapLimit,
  mergeByteRanges, byteRangesTotal, byteRangesContiguousOffset, byteRangesComplete, rangesOverlap, missingByteRanges,
};
