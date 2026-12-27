export const avatarMaxBytes = 60 * 1024;
export const avatarMaxBase64 = 4 * Math.ceil(avatarMaxBytes / 3);

// Restrict persisted uploads to bounded baseline JPEGs with a valid frame header.
export function validAvatar(data: Buffer) {
  if (
    data.length < 20 ||
    data.length > avatarMaxBytes ||
    data.readUInt16BE(0) !== 0xffd8 ||
    data.readUInt16BE(data.length - 2) !== 0xffd9
  )
    return false;
  let frame = false;
  for (let offset = 2; offset + 4 < data.length;) {
    if (data[offset++] !== 0xff) return false;
    while (data[offset] === 0xff) offset++;
    if (offset + 3 >= data.length - 2) return false;
    const marker = data[offset++]!;
    const size = data.readUInt16BE(offset);
    if (size < 2 || offset + size >= data.length - 2) return false;
    if (marker === 0xc0) {
      if (frame || size < 11 || data[offset + 2] !== 8) return false;
      const h = data.readUInt16BE(offset + 3),
        w = data.readUInt16BE(offset + 5);
      const n = data[offset + 7];
      if (!w || !h || w > 256 || h > 256 || ![1, 3].includes(n!) || size !== 8 + n! * 3)
        return false;
      frame = true;
    } else if (marker === 0xda) {
      return frame && size >= 8 && offset + size < data.length - 2;
    } else if (![0xc4, 0xdb, 0xdd, 0xfe].includes(marker) && !(marker >= 0xe0 && marker <= 0xef)) {
      return false;
    }
    offset += size;
  }
  return false;
}
