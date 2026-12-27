import { describe, expect, it } from 'vitest';
import { avatarMaxBytes, validAvatar } from './avatar.js';

function frame(width: number, height: number) {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x0b,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0xbf,
    0xff,
    0xd9,
  ]);
}

describe('avatar JPEG boundaries', () => {
  it('accepts a bounded baseline JPEG frame', () => {
    expect(validAvatar(frame(256, 256))).toBe(true);
  });
  it('rejects invalid signatures, dimensions and payload sizes', () => {
    expect(validAvatar(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(false);
    expect(validAvatar(frame(257, 256))).toBe(false);
    expect(validAvatar(frame(0, 1))).toBe(false);
    expect(validAvatar(Buffer.alloc(avatarMaxBytes + 1))).toBe(false);
  });
  it('rejects corrupted lengths, excessive fill bytes and truncated data without throwing', () => {
    const badLength = frame(5, 5);
    badLength.writeUInt16BE(0xffff, 4);
    expect(validAvatar(badLength)).toBe(false);
    expect(validAvatar(Buffer.from([0xff, 0xd8, ...Array(25).fill(0xff), 0xd9]))).toBe(false);
    expect(validAvatar(frame(5, 5).subarray(0, -3))).toBe(false);
  });
});
