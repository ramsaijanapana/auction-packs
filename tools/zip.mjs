// Writes a zip without compression: pictures are compressed already, and the same files always give the same bytes,
// so that `check --verify` can tell whether a zip in the repository is up to date.
import { crc32 } from 'node:zlib';

/** entries: [name with forward slashes, Buffer][] */
export function zipOf(entries) {
  const local = [];
  const central = [];
  let at = 0;
  for (const [name, data] of entries) {
    const title = Buffer.from(name, 'utf8');
    const sum = crc32(data);
    // Version 2.0, names in UTF-8, stored, 1 January 1980.
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(33, 12);
    head.writeUInt32LE(sum, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(at, 42);
    local.push(head, title, data);
    central.push(entry, title);
    at += 30 + title.length + data.length;
  }
  const list = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, list, end]);
}
