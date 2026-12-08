// Workerd-safe QR code PNG generation.
//
// The `qrcode` package cannot run in the Workers runtime: its PNG path
// needs a DOM canvas ("You need to specify a canvas element"), and its
// pngjs dependency crashes module evaluation in the Nitro bundle. So the
// server renders QR codes with the dependency-free `qrcode-generator`
// plus a minimal PNG encoder written here (RGB, zlib via
// CompressionStream, CRC32 by hand). No Node APIs, no DOM —
// it runs in workerd and in Node alike.
import QRCode from 'qrcode-generator'

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

// PNG IDAT uses the zlib format, which is exactly what
// CompressionStream('deflate') produces.
async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as unknown as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function qrToPngDataUrl(text: string, targetSize = 260): Promise<string> {
  const qr = QRCode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  const quiet = 4
  const scale = Math.max(1, Math.floor(targetSize / (count + quiet * 2)))
  const size = (count + quiet * 2) * scale
  // RGB scanlines, one filter byte (0 = none) per row.
  const raw = new Uint8Array(size * (1 + size * 3))
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 3)] = 0
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - quiet
      const my = Math.floor(y / scale) - quiet
      const dark = mx >= 0 && mx < count && my >= 0 && my < count && qr.isDark(my, mx)
      const v = dark ? 0 : 255
      const off = y * (1 + size * 3) + 1 + x * 3
      raw[off] = v
      raw[off + 1] = v
      raw[off + 2] = v
    }
  }
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, size)
  iv.setUint32(4, size)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // colour type RGB
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace
  const idat = await zlibDeflate(raw)
  const png = concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0))
  ])
  let binary = ''
  for (const b of png) binary += String.fromCharCode(b)
  return 'data:image/png;base64,' + btoa(binary)
}

export async function qrToPngBase64(text: string, targetSize = 260): Promise<string> {
  const url = await qrToPngDataUrl(text, targetSize)
  return url.split(',')[1] || ''
}
