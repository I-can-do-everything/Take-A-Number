#!/usr/bin/env node
// Draws the app icons from the same rules the screens use: ink, paper, and one
// green bar for the number being called. Nothing is downloaded, and running it
// twice produces the same bytes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const INK = [0x12, 0x16, 0x1a, 0xff];
const PAPER = [0xf2, 0xf1, 0xec, 0xff];
const SIGNAL = [0x3e, 0xc2, 0x7c, 0xff];

// The design space is 512 by 512 whatever size is written, and every mark stays
// inside the middle 80 percent so a maskable icon can crop it.
const DESIGN = 512;
const BAR_HEIGHT = 44;
const LEFT = 112;
const BARS = [
  { y: 168, width: 288, color: SIGNAL },
  { y: 234, width: 192, color: PAPER },
  { y: 300, width: 96, color: PAPER },
];

function paint(size, factor) {
  const pixels = new Uint8Array(size * size * 4);
  for (let index = 0; index < size * size; index += 1) pixels.set(INK, index * 4);

  for (const bar of BARS) {
    const top = Math.round(bar.y * factor);
    const bottom = Math.round((bar.y + BAR_HEIGHT) * factor);
    const start = Math.round(LEFT * factor);
    const end = Math.round((LEFT + bar.width) * factor);

    for (let y = top; y < bottom; y += 1) {
      for (let x = start; x < end; x += 1) pixels.set(bar.color, (y * size + x) * 4);
    }
  }

  return pixels;
}

/** Four times larger and averaged down, which is all the antialiasing these shapes need. */
function render(size) {
  const big = size * 4;
  const factor = big / DESIGN;
  const pixels = paint(big, factor);
  const out = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sums = [0, 0, 0, 0];
      for (let dy = 0; dy < 4; dy += 1) {
        for (let dx = 0; dx < 4; dx += 1) {
          const at = ((y * 4 + dy) * big + (x * 4 + dx)) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            sums[channel] += pixels[at + channel];
          }
        }
      }
      const to = (y * size + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        out[to + channel] = Math.round(sums[channel] / 16);
      }
    }
  }

  return out;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function png(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync('public/icons', { recursive: true });
for (const [name, size] of [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
]) {
  writeFileSync(`public/icons/${name}`, png(size, render(size)));
  console.log(`public/icons/${name}`);
}
