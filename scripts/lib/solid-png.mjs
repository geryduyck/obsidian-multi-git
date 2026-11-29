/**
 * A tiny valid PNG picture in one flat colour, for the test vault (an image that two people change differently).
 * Node only: `zlib` compresses the pixels and checksums the chunks, so no image library is needed.
 */
import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One PNG chunk: length, type, data and the checksum of type and data. */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/**
 * @param {number} width in pixels
 * @param {number} height in pixels
 * @param {[number, number, number]} colour red, green and blue, 0 to 255
 * @returns {Buffer} the bytes of the PNG file
 */
export function solidPng(width, height, [red, green, blue]) {
  // Every row starts with a filter byte (0 = none), followed by one RGB triple per pixel.
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([red, green, blue], 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // colour type 2: RGB; compression, filter and interlace stay 0

  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
