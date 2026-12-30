'use strict';

const fs = require('fs');
const { openFd, closeFd, statFd, readFd } = require('./fd-utils');

async function readZipEntries(absPath, maxEntries = 2000) {
  let fd = null;
  try {
    fd = await openFd(absPath, 'r');
    const st = await statFd(fd);
    const size = st.size;
    if (size < 22) return null;
    // EOCD is in the last 64KB (comment can push it up, but never beyond 65557 B).
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await readFd(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    let total = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64 End of Central Directory Locator (20 bytes) immediately precedes EOCD.
      const locOff = eocd - 20;
      if (locOff < 0 || tail.readUInt32LE(locOff) !== 0x07064b50) return null;
      const z64EocdOffBig = tail.readBigUInt64LE(locOff + 8);
      if (z64EocdOffBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      const z64EocdOff = Number(z64EocdOffBig);
      if (z64EocdOff < 0 || z64EocdOff + 56 > size) return null;
      const z64 = Buffer.alloc(56);
      const { bytesRead } = await readFd(fd, z64, 0, 56, z64EocdOff);
      if (bytesRead < 56 || z64.readUInt32LE(0) !== 0x06064b50) return null;
      const totalBig = z64.readBigUInt64LE(32);
      const cdSizeBig = z64.readBigUInt64LE(40);
      const cdOffsetBig = z64.readBigUInt64LE(48);
      if (totalBig > BigInt(Number.MAX_SAFE_INTEGER)
        || cdSizeBig > BigInt(Number.MAX_SAFE_INTEGER)
        || cdOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      total = Number(totalBig);
      cdSize = Number(cdSizeBig);
      cdOffset = Number(cdOffsetBig);
    }
    // Cap the central-directory read: a crafted/corrupt EOCD can declare a bogus
    // 4 GB cdSize, and Buffer.alloc(cdSize) would try to grab it all. 16 MB holds
    // tens of thousands of entries — far past the maxEntries we actually list.
    const allocSize = Math.min(cdSize, Math.max(0, size - cdOffset), 16 * 1024 * 1024);
    if (allocSize <= 0) return null;
    const cd = Buffer.alloc(allocSize);
    await readFd(fd, cd, 0, allocSize, cdOffset);
    const entries = [];
    let p = 0, truncated = false;
    for (let n = 0; n < total && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      let uncomp = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (uncomp === 0xffffffff && extraLen >= 4) {
        const extraStart = p + 46 + nameLen;
        const extraEnd = Math.min(cd.length, extraStart + extraLen);
        let ep = extraStart;
        while (ep + 4 <= extraEnd) {
          const headerId = cd.readUInt16LE(ep);
          const dataSize = cd.readUInt16LE(ep + 2);
          if (headerId === 0x0001 && dataSize >= 8 && ep + 4 + 8 <= extraEnd) {
            const val = cd.readBigUInt64LE(ep + 4);
            if (val <= BigInt(Number.MAX_SAFE_INTEGER)) uncomp = Number(val);
            break;
          }
          ep += 4 + dataSize;
        }
      }
      const dir = name.endsWith('/');
      if (entries.length < maxEntries) entries.push({ name, size: dir ? 0 : uncomp, dir });
      else { truncated = true; }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { entries, truncated, count: total };
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) try { await closeFd(fd); } catch (_) {}
  }
}

// Reads at most maxBytes from a file WITHOUT loading the whole thing into memory.
// Shared host files can be arbitrarily large, so the text-preview features must
// never `readFile()` them whole. Returns { buf, truncated }.
async function readFileCapped(abs, maxBytes) {
  let fd = null;
  try {
    fd = await openFd(abs, 'r');
    const size = (await statFd(fd)).size;
    const want = Math.min(size, maxBytes);
    const buf = Buffer.alloc(want);
    let off = 0;
    while (off < want) {
      const { bytesRead } = await readFd(fd, buf, off, want - off, off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    return { buf: off === want ? buf : buf.subarray(0, off), truncated: size > maxBytes };
  } finally {
    if (fd !== null) try { await closeFd(fd); } catch (_) {}
  }
}


module.exports = { readZipEntries, readFileCapped };
