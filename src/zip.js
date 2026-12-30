import zlib from 'node:zlib';

// A small zip file, for the add-on that Kodi installs. files = [[name, contents (Buffer or text)]]. Every entry has the same fixed date, so
// the same contents always give the same file.
const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

export function zip(files) {
  const parts = [];
  const index = [];
  let at = 0;
  for (const [name, contents] of files) {
    const data = Buffer.from(contents);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const n = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0); // version needed
    head.writeUInt16LE(0x0800, 2); // names in UTF-8
    head.writeUInt16LE(8, 4); // deflate
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(DATE, 8);
    head.writeUInt32LE(zlib.crc32(data), 10);
    head.writeUInt32LE(packed.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(n.length, 22);
    const local = Buffer.concat([Buffer.from('504b0304', 'hex'), head, n, packed]);
    const tail = Buffer.alloc(14); // no comment, disk 0, no attributes
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.from('504b01021400', 'hex'), head, tail, n);
    parts.push(local);
    at += local.length;
  }
  const dir = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('504b0506', 0, 'hex');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
