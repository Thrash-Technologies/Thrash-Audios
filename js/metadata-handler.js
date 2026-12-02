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

export class MetadataHandler {
  constructor() {
    this.fields = {
      title: '', artist: '', album: '', 'album-artist': '', genre: '',
      'track-number': '', 'disc-number': '', 'release-year': '', composer: '', comment: '',
    };
    this.artwork = null; // { data, type }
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
    } else if (ext === '.ogg' || ext === '.oga') {
      Object.assign(meta, this.readVorbis(ab));
    } else if (ext === '.flac') {
      Object.assign(meta, this.readVorbis(ab));
    } else if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') {
      Object.assign(meta, this.readMP4(ab));
    } else if (ext === '.wav') {
      Object.assign(meta, this.readWAV(ab));
    }

    this.fields = { ...this.fields, ...meta };
    this.artwork = artwork;
    return { tags: this.fields, artwork };
  }

  setField(key, value) { this.fields[key] = value; }
  setArtwork(file) { this.artwork = { data: null, type: file.type }; }

  // ---------- writers ----------

  async write(fileItem) {
    const ext = fileItem.ext.toLowerCase();
    const ab = await fileItem.file.arrayBuffer();
    let out;

    if (ext === '.mp3') {
      out = this.writeID3(ab, this.fields, this.artwork);
    } else {
      throw new Error(`Metadata writing not supported for ${ext.toUpperCase()} (audio preserved).`);
    }

    return new Blob([out], { type: 'audio/mpeg' });
  }

  // ---------- ID3v2 ----------

  readID3(ab) {
    const view = new DataView(ab);
    const tag = { tags: {}, artwork: null };
    if (view.byteLength < 10) return tag;
    const id = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2));
    if (id !== 'ID3') return tag;
    const major = view.getUint8(3);
    const size = this.synchsafe(view.getUint32(6, false));
    const end = Math.min(10 + size, view.byteLength);
    let pos = 10;
    while (pos + 10 <= end) {
      const fid = String.fromCharCode(view.getUint8(pos), view.getUint8(pos+1), view.getUint8(pos+2), view.getUint8(pos+3));
      const fsize = major === 2 ? view.getUint8(pos+4) | (view.getUint8(pos+5) << 8) | (view.getUint8(pos+6) << 16)
        : this.synchsafe(view.getUint32(pos+4, false));
      const pos2 = pos + 10;
      if (pos2 + fsize > end) break;
      const frameView = new DataView(ab, pos2, fsize);
      if (fid.startsWith('T') && fid !== 'TXXX') {
        const text = this.readID3Text(frameView, major);
        const key = REV_FRAME[fid];
        if (key) tag.tags[key] = text;
      } else if (fid === 'COMM') {
        tag.tags.comment = this.readID3Comment(frameView, major);
      } else if (fid === 'APIC') {
        tag.artwork = this.readID3Apic(frameView);
      }
      pos = pos2 + fsize;
    }
    return tag;
  }

  readID3Text(view, major) {
    const enc = view.getUint8(0);
    let offset = 1;
    if (major === 4) offset += 3; // skip language
    // skip content descriptor until 0x00 (encoding 1/2) or 0x0000 (encoding 0/3)
    if (enc === 0 || enc === 3) {
      while (offset < view.byteLength && !(view.getUint8(offset) === 0 && view.getUint8(offset+1) === 0)) offset += 2;
      offset += 2;
    } else {
      while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
      offset += 1;
    }
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, view.byteLength - offset);
    return this.decodeText(bytes, enc);
  }

  readID3Comment(view, major) {
    const enc = view.getUint8(0);
    let offset = 1;
    if (major === 4) offset += 3;
    while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
    offset += 1;
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, view.byteLength - offset);
    return this.decodeText(bytes, enc);
  }

  readID3Apic(view) {
    const enc = view.getUint8(0);
    let offset = 1;
    while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
    offset += 1; // mime null
    offset += 1; // picture type
    while (offset < view.byteLength && view.getUint8(offset) !== 0) offset++;
    offset += 1; // desc null
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, view.byteLength - offset);
    // guess mime
    const mime = this.sniffImageMime(bytes);
    return { data: bytes, type: mime };
  }

  decodeText(bytes, enc) {
    try {
      if (enc === 1 || enc === 2) return new TextDecoder('utf-16', { ignoreBOM: true }).decode(bytes);
      if (enc === 3) return new TextDecoder('utf-8').decode(bytes);
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    } catch (e) { return ''; }
  }

  synchsafe(v) { return (v & 0x7f) | ((v >> 1) & 0x7f00) | ((v >> 2) & 0x7f0000) | ((v >> 3) & 0x7f000000); }
  sniffImageMime(bytes) {
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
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
      frames.push(this.makeTextFrame(fid, text));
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

    const frameBytes = frames.length ? new Uint8Array(frames.reduce((s, f) => s + f.length, 0)) : new Uint8Array(0);
    let o = 0;
    frames.forEach(f => { frameBytes.set(f, o); o += f.length; });

    const tagSize = frameBytes.length;
    const header = new Uint8Array(10);
    header[0] = 0x49; header[1] = 0x44; header[2] = 0x33; // ID3
    header[3] = 3; // major v2.3
    header[4] = 0;
    header[5] = 0;
    this.writeSynchsafe(header, 6, tagSize);

    const out = new Uint8Array(10 + tagSize + audio.length);
    out.set(header, 0);
    out.set(frameBytes, 10);
    out.set(audio, 10 + tagSize);
    return out;
  }

  makeTextFrame(fid, text) {
    const encBytes = new TextEncoder().encode(text);
    const frame = new Uint8Array(10 + encBytes.length + 1);
    const enc = new TextEncoder().encode(fid);
    frame.set(enc, 0);
    this.writeSynchsafe(frame, 4, encBytes.length + 1);
    frame[8] = 0; frame[9] = 0; // flags
    frame[10] = 0; // encoding utf-8
    frame.set(encBytes, 11);
    return frame;
  }

  makeApicFrame(data, mime) {
    const mimeBytes = new TextEncoder().encode(mime);
    const desc = new TextEncoder().encode('Cover');
    const body = new Uint8Array(1 + mimeBytes.length + 1 + 1 + desc.length + 1 + data.length);
    let o = 0;
    body[o++] = 0; // encoding utf-8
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

  readVorbis(ab) {
    const tags = {};
    const view = new DataView(ab);
    // OGGS page
    if (view.byteLength < 4 || String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) !== 'OggS') return tags;
    // FLAC
    if (view.byteLength >= 4 && String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) === 'fLaC') {
      let pos = 4;
      while (pos + 4 <= view.byteLength) {
        const last = view.getUint8(pos) & 0x80;
        const type = view.getUint8(pos) & 0x7f;
        const len = view.getUint32(pos + 1, false) & 0xffffff;
        if (type === 4 && pos + 4 + len <= view.byteLength) {
          const vb = new DataView(ab, pos + 4, len);
          const vendorLen = vb.getUint32(0, true);
          let p = 4 + vendorLen;
          const count = vb.getUint32(p, true); p += 4;
          const map = { title: 'title', artist: 'artist', album: 'album', genre: 'genre', date: 'release-year', tracknumber: 'track-number', composer: 'composer', comment: 'comment' };
          for (let i = 0; i < count && p + 1 <= len; i++) {
            const entryLen = vb.getUint32(p, true); p += 4;
            const entry = this.decodeText(new Uint8Array(ab, pos + 4 + p, entryLen), 0);
            p += entryLen;
            const eq = entry.indexOf('=');
            if (eq > 0) {
              const k = entry.slice(0, eq).toLowerCase();
              if (map[k]) tags[map[k]] = entry.slice(eq + 1);
            }
          }
        }
        pos += 4 + len;
        if (last) break;
      }
    }
    return tags;
  }

  readMP4(ab) {
    // minimal: not implemented, return empty
    return {};
  }
  readWAV(ab) {
    // minimal: not implemented
    return {};
  }
}

export const STATUS = { IDLE: 'Idle', PROCESSING: 'Processing', COMPLETED: 'Completed', FAILED: 'Failed' };
