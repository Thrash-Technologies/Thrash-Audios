/**
 * metadata-handler.js — read/write audio metadata.
 * Native parsing: ID3v2 (MP3), Vorbis comments (OGG/FLAC), MP4 atoms (basic).
 * Writing: ID3v2.3 rewrite for MP3 (audio preserved); other formats read-only.
 */

const FRAME_MAP = {
  title: 'TIT2', artist: 'TPE1', album: 'TALB', 'album-artist': 'TPE2',
  genre: 'TCON', 'track-number': 'TRCK', 'disc-number': 'TPOS',
  'release-year': 'TDRC', composer: 'TCOM', comment: 'COMM',
};
const REV_FRAME = {};
Object.entries(FRAME_MAP).forEach(([k, v]) => { REV_FRAME[v] = k; });
REV_FRAME.TYER = 'release-year'; // ID3v2.3

// ID3v2.2 uses three-letter frame names.
const V22_IDS = {
  TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TP2: 'TPE2', TCO: 'TCON', TRK: 'TRCK',
  TPA: 'TPOS', TYE: 'TYER', TCM: 'TCOM', COM: 'COMM', PIC: 'APIC',
};

export const canWriteTags = (ext) => ext === '.mp3';

export class MetadataHandler {
  emptyFields() {
    return {
      title: '', artist: '', album: '', 'album-artist': '', genre: '',
      'track-number': '', 'disc-number': '', 'release-year': '', composer: '', comment: '',
    };
  }

  constructor() {
    this.fields = this.emptyFields();
    this.artwork = null; // { data, type }
    this.item = null;    // the file the fields belong to
  }

  clear() {
    this.fields = this.emptyFields();
    this.artwork = null;
    this.item = null;
  }

  async read(fileItem) {
    const ab = await fileItem.file.arrayBuffer();
    const ext = fileItem.ext.toLowerCase();
    const meta = {};
    let artwork = null;

    if (ext === '.mp3') {
      const r = this.readID3(ab);
      Object.assign(meta, r.tags);
      artwork = r.artwork;
    } else if (ext === '.ogg' || ext === '.opus') {
      Object.assign(meta, this.readVorbis(ab));
    } else if (ext === '.flac') {
      Object.assign(meta, this.readVorbis(ab));
      artwork = this.readFlacPicture(ab);
    } else if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') {
      Object.assign(meta, this.readMP4(ab));
    } else if (ext === '.wav') {
      Object.assign(meta, this.readWAV(ab));
    }

    this.fields = { ...this.emptyFields(), ...meta };
    this.artwork = artwork;
    this.item = fileItem;
    return { tags: this.fields, artwork };
  }

  setField(key, value) { this.fields[key] = value; }
  async setArtwork(file) {
    if (!file) {
      this.artwork = null;
      return;
    }
    const ab = await file.arrayBuffer();
    const bytes = new Uint8Array(ab);
    this.artwork = { data: bytes, type: file.type || this.sniffImageMime(bytes) };
  }

  // ---------- writers ----------

  async write(fileItem) {
    const ext = fileItem.ext.toLowerCase();
    const ab = await fileItem.file.arrayBuffer();
    let out;

    if (canWriteTags(ext)) {
      out = this.writeID3(ab, this.fields, this.artwork);
    } else {
      throw new Error(`Metadata writing not supported for ${ext.toUpperCase()} (audio preserved).`);
    }

    return new Blob([out], { type: 'audio/mpeg' });
  }

  // ---------- ID3v2 ----------

  // Split the tag into frames, normalised to four-letter names and plain data.
  // `raw` marks data that is compressed or encrypted and cannot be interpreted here.
  parseID3Frames(ab) {
    const bytes = new Uint8Array(ab);
    if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return [];
    const major = bytes[3];
    const flags = bytes[5];
    const size = this.synchsafe(new DataView(ab).getUint32(6, false));
    let tag = bytes.slice(10, 10 + size);
    if (major < 4 && flags & 0x80) tag = this.removeUnsync(tag);
    const view = new DataView(tag.buffer, tag.byteOffset, tag.byteLength);
    const v22 = major === 2;
    const headerLen = v22 ? 6 : 10;
    let pos = 0;
    if (!v22 && flags & 0x40 && tag.length >= 4) { // extended header
      pos = major === 3 ? 4 + view.getUint32(0, false) : this.synchsafe(view.getUint32(0, false));
    }
    const frames = [];
    while (pos + headerLen <= tag.length && tag[pos] !== 0) {
      let id = String.fromCharCode(...tag.subarray(pos, pos + (v22 ? 3 : 4)));
      let length;
      let format = 0;
      if (v22) length = (tag[pos + 3] << 16) | (tag[pos + 4] << 8) | tag[pos + 5];
      else {
        length = view.getUint32(pos + 4, false);
        if (major === 4) length = this.synchsafe(length);
        format = tag[pos + 9];
      }
      const start = pos + headerLen;
      if (start + length > tag.length) break;
      let data = tag.slice(start, start + length);
      let raw = false;
      if (major === 4) {
        raw = (format & 0x0c) !== 0;
        if (!raw && format & 0x01) data = data.slice(4); // data length indicator
        if (!raw && format & 0x02) data = this.removeUnsync(data);
      } else if (major === 3) {
        raw = (format & 0xc0) !== 0;
        if (!raw && format & 0x20) data = data.slice(1); // group id
      } else {
        id = V22_IDS[id] || id;
        if (id === 'APIC' && data.length > 5) data = this.upgradeV22Picture(data);
      }
      if (length) frames.push({ id, data, raw });
      pos = start + length;
    }
    return frames;
  }

  removeUnsync(bytes) {
    const out = new Uint8Array(bytes.length);
    let n = 0;
    for (let i = 0; i < bytes.length; i++) {
      out[n++] = bytes[i];
      if (bytes[i] === 0xff && bytes[i + 1] === 0) i++;
    }
    return out.slice(0, n);
  }

  // v2.2 stores a three-letter image format where later versions store a MIME type.
  upgradeV22Picture(data) {
    const mime = new TextEncoder().encode(this.sniffImageMime(data.subarray(5)) + '\0');
    const out = new Uint8Array(1 + mime.length + data.length - 4);
    out[0] = data[0];
    out.set(mime, 1);
    out.set(data.subarray(4), 1 + mime.length);
    return out;
  }

  isPlainComment(frame) {
    if (frame.id !== 'COMM' || frame.data.length < 5) return false;
    // A comment with a description (iTunNORM, for example) belongs to another program.
    const { data } = frame;
    if (data[0] === 1 || data[0] === 2) {
      const at = data[4] === 0xff || data[4] === 0xfe ? 6 : 4;
      return data[at] === 0 && data[at + 1] === 0;
    }
    return data[4] === 0;
  }

  readID3(ab) {
    const tag = { tags: {}, artwork: null };
    for (const frame of this.parseID3Frames(ab)) {
      if (frame.raw) continue;
      const view = new DataView(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
      const key = REV_FRAME[frame.id];
      if (frame.id === 'COMM') {
        if (this.isPlainComment(frame) && !tag.tags.comment) tag.tags.comment = this.readID3Comment(view);
      } else if (frame.id === 'APIC') {
        tag.artwork = tag.artwork || this.readID3Apic(view);
      } else if (key) {
        tag.tags[key] = this.readID3Text(view);
      }
    }
    return tag;
  }

  readID3Text(view) {
    const enc = view.getUint8(0);
    const bytes = new Uint8Array(view.buffer, view.byteOffset + 1, view.byteLength - 1);
    return this.decodeText(bytes, enc).split('\u0000')[0];
  }

  readID3Comment(view) {
    const enc = view.getUint8(0);
    let offset = 4; // encoding + 3-byte language (v2.3 and v2.4)
    if (enc === 1 || enc === 2) {
      while (offset + 1 < view.byteLength && !(view.getUint8(offset) === 0 && view.getUint8(offset + 1) === 0)) offset += 2;
      offset += 2;
    } else {
      while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
      offset += 1;
    }
    if (offset >= view.byteLength) return '';
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, view.byteLength - offset);
    return this.decodeText(bytes, enc);
  }

  readID3Apic(view) {
    const enc = view.getUint8(0);
    let offset = 1;
    while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
    offset += 1; // mime null
    offset += 1; // picture type
    if (enc === 1 || enc === 2) {
      while (offset + 1 < view.byteLength && !(view.getUint8(offset) === 0 && view.getUint8(offset + 1) === 0)) offset += 2;
      offset += 2;
    } else {
      while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
      offset += 1; // desc null
    }
    if (offset >= view.byteLength) return null;
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, view.byteLength - offset);
    // guess mime
    const mime = this.sniffImageMime(bytes);
    return { data: bytes, type: mime };
  }

  decodeText(bytes, enc) {
    try {
      let text;
      if (enc === 1) text = new TextDecoder('utf-16').decode(bytes);
      else if (enc === 2) text = new TextDecoder('utf-16be').decode(bytes);
      else if (enc === 3) text = new TextDecoder('utf-8').decode(bytes);
      else text = new TextDecoder('iso-8859-1').decode(bytes);
      return text.replace(/\u0000+$/g, '');
    } catch (e) { return ''; }
  }

  synchsafe(v) {
    return (((v >>> 24) & 0x7f) << 21) |
      (((v >>> 16) & 0x7f) << 14) |
      (((v >>> 8) & 0x7f) << 7) |
      (v & 0x7f);
  }
  sniffImageMime(bytes) {
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
    if (bytes[0] === 0x52 && bytes[8] === 0x57) return 'image/webp';
    return 'image/jpeg';
  }

  writeID3(ab, fields, artwork) {
    const view = new DataView(ab);
    const headerSize = view.byteLength >= 10 && String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2)) === 'ID3'
      ? 10 + this.synchsafe(view.getUint32(6, false)) : 0;
    const audio = new Uint8Array(ab, headerSize);

    const frames = [];
    const add = (fid, text) => {
      if (text == null || text === '') return;
      frames.push(fid === 'COMM' ? this.makeCommentFrame(text) : this.makeTextFrame(fid, text));
    };
    add('TIT2', fields.title);
    add('TPE1', fields.artist);
    add('TALB', fields.album);
    add('TPE2', fields['album-artist']);
    add('TCON', fields.genre);
    add('TRCK', fields['track-number']);
    add('TPOS', fields['disc-number']);
    add('TDRC', fields['release-year']);
    add('TCOM', fields.composer);
    add('COMM', fields.comment);

    if (artwork && artwork.data) {
      frames.push(this.makeApicFrame(artwork.data, artwork.type));
    }

    // Keep every frame this editor does not manage (lyrics, ReplayGain, extra pictures, ...).
    const edited = new Set([...Object.values(FRAME_MAP), 'TYER', 'TDAT', 'TIME']);
    let coverSeen = false;
    for (const frame of this.parseID3Frames(ab)) {
      if (frame.raw || frame.id.length !== 4) continue;
      if (frame.id === 'COMM') { if (this.isPlainComment(frame)) continue; }
      else if (frame.id === 'APIC') { if (!coverSeen) { coverSeen = true; continue; } }
      else if (edited.has(frame.id)) continue;
      frames.push(this.makeFrame(frame.id, frame.data));
    }

    const frameBytes = frames.length ? new Uint8Array(frames.reduce((s, f) => s + f.length, 0)) : new Uint8Array(0);
    let o = 0;
    frames.forEach(f => { frameBytes.set(f, o); o += f.length; });

    const tagSize = frameBytes.length;
    const header = new Uint8Array(10);
    header[0] = 0x49; header[1] = 0x44; header[2] = 0x33; // ID3
    header[3] = 4; // major v2.4 (UTF-8 text frames, TDRC, synchsafe frame sizes)
    header[4] = 0;
    header[5] = 0;
    this.writeSynchsafe(header, 6, tagSize);

    const out = new Uint8Array(10 + tagSize + audio.length);
    out.set(header, 0);
    out.set(frameBytes, 10);
    out.set(audio, 10 + tagSize);
    return out;
  }

  makeFrame(fid, data) {
    const frame = new Uint8Array(10 + data.length);
    frame.set(new TextEncoder().encode(fid), 0);
    this.writeSynchsafe(frame, 4, data.length);
    frame.set(data, 10);
    return frame;
  }

  makeTextFrame(fid, text) {
    const body = new TextEncoder().encode(text);
    const frame = new Uint8Array(10 + 1 + body.length);
    const idBytes = new TextEncoder().encode(fid);
    frame.set(idBytes, 0);
    this.writeSynchsafe(frame, 4, 1 + body.length);
    frame[8] = 0; frame[9] = 0; // flags
    frame[10] = 3; // encoding: UTF-8
    frame.set(body, 11);
    return frame;
  }

  makeCommentFrame(text) {
    const body = new TextEncoder().encode(text);
    const lang = new TextEncoder().encode('eng');
    // encoding (UTF-8) + language + empty short-description terminator + comment
    const frame = new Uint8Array(10 + 5 + body.length);
    const idBytes = new TextEncoder().encode('COMM');
    frame.set(idBytes, 0);
    this.writeSynchsafe(frame, 4, 5 + body.length);
    frame[8] = 0; frame[9] = 0; // flags
    frame[10] = 3;
    frame.set(lang, 11);
    frame[14] = 0;
    frame.set(body, 15);
    return frame;
  }

  makeApicFrame(data, mime) {
    const mimeBytes = new TextEncoder().encode(mime);
    const desc = new TextEncoder().encode('Cover');
    const body = new Uint8Array(1 + mimeBytes.length + 1 + 1 + desc.length + 1 + data.length);
    let o = 0;
    body[o++] = 3; // encoding: UTF-8
    body.set(mimeBytes, o); o += mimeBytes.length; body[o++] = 0;
    body[o++] = 3; // picture type: cover front
    body.set(desc, o); o += desc.length; body[o++] = 0;
    body.set(data, o);
    const frame = new Uint8Array(10 + body.length);
    const fid = new TextEncoder().encode('APIC');
    frame.set(fid, 0);
    this.writeSynchsafe(frame, 4, body.length);
    frame[8] = 0; frame[9] = 0;
    frame.set(body, 10);
    return frame;
  }

  writeSynchsafe(view, offset, value) {
    view[offset + 3] = value & 0x7f;
    view[offset + 2] = (value >> 7) & 0x7f;
    view[offset + 1] = (value >> 14) & 0x7f;
    view[offset + 0] = (value >> 21) & 0x7f;
  }

  // ---------- Vorbis (OGG/FLAC) read ----------

  parseVorbisCommentBlock(ab, byteOffset, byteLength) {
    const tags = {};
    if (byteLength < 8) return tags;
    const vb = new DataView(ab, byteOffset, byteLength);
    const vendorLen = vb.getUint32(0, true);
    let p = 4 + vendorLen;
    if (p + 4 > byteLength) return tags;
    const count = vb.getUint32(p, true);
    p += 4;
    const map = {
      title: 'title', artist: 'artist', album: 'album', albumartist: 'album-artist',
      genre: 'genre', date: 'release-year', year: 'release-year',
      tracknumber: 'track-number', discnumber: 'disc-number',
      composer: 'composer', comment: 'comment', description: 'comment',
    };
    for (let i = 0; i < count && p + 4 <= byteLength; i++) {
      const entryLen = vb.getUint32(p, true);
      p += 4;
      if (p + entryLen > byteLength) break;
      const entry = this.decodeText(new Uint8Array(ab, byteOffset + p, entryLen), 3); // always UTF-8
      p += entryLen;
      const eq = entry.indexOf('=');
      if (eq > 0) {
        const k = entry.slice(0, eq).toLowerCase();
        if (map[k]) tags[map[k]] = entry.slice(eq + 1);
      }
    }
    return tags;
  }

  readVorbis(ab) {
    const tags = {};
    const view = new DataView(ab);
    if (view.byteLength < 4) return tags;
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));

    if (magic === 'fLaC') {
      let pos = 4;
      while (pos + 4 <= view.byteLength) {
        const last = view.getUint8(pos) & 0x80;
        const type = view.getUint8(pos) & 0x7f;
        const len = ((view.getUint8(pos + 1) << 16) | (view.getUint8(pos + 2) << 8) | view.getUint8(pos + 3)) >>> 0;
        if (type === 4 && pos + 4 + len <= view.byteLength) {
          Object.assign(tags, this.parseVorbisCommentBlock(ab, pos + 4, len));
        }
        pos += 4 + len;
        if (last) break;
      }
      return tags;
    }

    if (magic === 'OggS') {
      const packet = this.oggPacket(new Uint8Array(ab), 1); // the second packet holds the comments
      if (packet) {
        const starts = (text) => String.fromCharCode(...packet.subarray(0, text.length)) === text;
        const skip = starts('\x03vorbis') ? 7 : starts('OpusTags') ? 8 : 0;
        if (skip) Object.assign(tags, this.parseVorbisCommentBlock(packet.buffer, skip, packet.length - skip));
      }
    }
    return tags;
  }

  // Collect the n-th packet, which can span several pages (long comments, embedded covers).
  oggPacket(bytes, n) {
    const parts = [];
    let index = 0;
    let pos = 0;
    while (pos + 27 <= bytes.length && String.fromCharCode(...bytes.subarray(pos, pos + 4)) === 'OggS') {
      const segments = bytes[pos + 26];
      let data = pos + 27 + segments;
      for (let i = 0; i < segments; i++) {
        const size = bytes[pos + 27 + i];
        if (index === n) parts.push(bytes.subarray(data, data + size));
        data += size;
        if (size < 255) { // end of a packet
          if (index === n) {
            const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
            let o = 0;
            parts.forEach((p) => { out.set(p, o); o += p.length; });
            return out;
          }
          index++;
        }
      }
      pos = data;
    }
    return null;
  }

  readFlacPicture(ab) {
    const view = new DataView(ab);
    const bytes = new Uint8Array(ab);
    let pos = 4;
    while (pos + 4 <= bytes.length) {
      const type = bytes[pos] & 0x7f;
      const len = (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (type === 6 && pos + 4 + len <= bytes.length) {
        let p = pos + 8;                       // picture type
        p += 4 + view.getUint32(p, false);     // MIME type
        p += 4 + view.getUint32(p, false);     // description
        p += 16;                               // width, height, depth, colours
        const size = view.getUint32(p, false);
        const data = bytes.slice(p + 4, p + 4 + size);
        return { data, type: this.sniffImageMime(data) };
      }
      if (bytes[pos] & 0x80) break;
      pos += 4 + len;
    }
    return null;
  }

  readMP4(ab) {
    const tags = {};
    const view = new DataView(ab);
    const len = view.byteLength;
    const readType = (o) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));

    const findAtom = (start, end, target) => {
      let p = start;
      while (p + 8 <= end) {
        let size = view.getUint32(p, false);
        const type = readType(p + 4);
        if (size === 0) size = end - p;
        else if (size === 1 && p + 16 <= end) size = Number(view.getBigUint64(p + 8, false));
        if (size < 8 || p + size > end) break;
        if (type === target) return { start: p, end: p + size, dataStart: p + 8 };
        p += size;
      }
      return null;
    };

    const moov = findAtom(0, len, 'moov');
    if (!moov) return tags;
    const udta = findAtom(moov.dataStart, moov.end, 'udta');
    if (!udta) return tags;
    const meta = findAtom(udta.dataStart, udta.end, 'meta');
    if (!meta || meta.dataStart + 4 > meta.end) return tags;
    // meta atom is a FullBox (4 bytes version+flags before child atoms)
    const ilst = findAtom(meta.dataStart + 4, meta.end, 'ilst');
    if (!ilst) return tags;

    const map = {
      '\u00A9nam': 'title', '\u00A9ART': 'artist', '\u00A9alb': 'album',
      'aART': 'album-artist', '\u00A9gen': 'genre', '\u00A9day': 'release-year',
      '\u00A9wrt': 'composer', '\u00A9cmt': 'comment',
    };

    let p = ilst.dataStart;
    while (p + 8 <= ilst.end) {
      let size = view.getUint32(p, false);
      if (size < 8 || p + size > ilst.end) break;
      const type = String.fromCharCode(view.getUint8(p + 4), view.getUint8(p + 5), view.getUint8(p + 6), view.getUint8(p + 7));
      const dataAtom = findAtom(p + 8, p + size, 'data');
      if (dataAtom && dataAtom.dataStart + 8 <= dataAtom.end) {
        const valStart = dataAtom.dataStart + 8;
        const valLen = dataAtom.end - valStart;
        if (map[type]) {
          tags[map[type]] = new TextDecoder('utf-8').decode(new Uint8Array(ab, valStart, valLen)).replace(/\0+$/, '');
        } else if (type === 'trkn' && valLen >= 4) {
          const track = view.getUint16(valStart + 2, false);
          if (track) tags['track-number'] = String(track);
        } else if (type === 'disk' && valLen >= 4) {
          const disc = view.getUint16(valStart + 2, false);
          if (disc) tags['disc-number'] = String(disc);
        }
      }
      p += size;
    }
    return tags;
  }

  readWAV(ab) {
    const tags = {};
    const view = new DataView(ab);
    if (view.byteLength < 12) return tags;
    const readStr = (o, n) => {
      let s = '';
      for (let i = 0; i < n; i++) s += String.fromCharCode(view.getUint8(o + i));
      return s;
    };
    if (readStr(0, 4) !== 'RIFF' || readStr(8, 4) !== 'WAVE') return tags;

    const map = {
      INAM: 'title', IART: 'artist', IPRD: 'album', IGNR: 'genre',
      ICRD: 'release-year', ICMT: 'comment', ITRK: 'track-number',
    };

    let pos = 12;
    while (pos + 8 <= view.byteLength) {
      const id = readStr(pos, 4);
      const size = view.getUint32(pos + 4, true);
      const dataStart = pos + 8;
      if (dataStart + size > view.byteLength) break;

      if (id === 'LIST' && size >= 4 && readStr(dataStart, 4) === 'INFO') {
        let sp = dataStart + 4;
        const listEnd = dataStart + size;
        while (sp + 8 <= listEnd) {
          const subId = readStr(sp, 4);
          const subSize = view.getUint32(sp + 4, true);
          const subStart = sp + 8;
          if (subStart + subSize > listEnd) break;
          if (map[subId]) {
            const raw = new Uint8Array(ab, subStart, subSize);
            tags[map[subId]] = new TextDecoder('utf-8').decode(raw).replace(/\0+$/, '');
          }
          sp = subStart + subSize + (subSize % 2);
        }
      }
      pos = dataStart + size + (size % 2);
    }
    return tags;
  }
}
