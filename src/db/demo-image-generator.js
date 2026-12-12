import zlib from 'node:zlib'

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

const PALETTES = {
  'solar-panels': [
    [16, 24, 32],
    [36, 55, 70],
    [236, 167, 44],
  ],
  inverters: [
    [36, 55, 70],
    [247, 246, 242],
    [236, 167, 44],
  ],
  batteries: [
    [16, 24, 32],
    [8, 118, 90],
    [236, 167, 44],
  ],
  accessories: [
    [51, 65, 85],
    [247, 246, 242],
    [236, 167, 44],
  ],
}

export function generateDemoProductPng({ categorySlug, variantIndex = 0 }) {
  const width = 480
  const height = 360
  const [bg, primary, accent] = PALETTES[categorySlug] || PALETTES['solar-panels']

  // Slight deterministic tint variation per product so each PNG is visually and binary-unique
  const tint = (variantIndex * 11) % 36
  const bgR = Math.min(255, bg[0] + tint)
  const bgG = Math.min(255, bg[1] + Math.floor(tint / 2))
  const bgB = Math.min(255, bg[2] + (tint % 18))

  const raw = Buffer.alloc((width * 3 + 1) * height)

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1)
    raw[rowStart] = 0 // filter type 0

    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3
      // Soft gradient background
      let r = Math.min(255, bgR + Math.floor((y / height) * 24))
      let g = Math.min(255, bgG + Math.floor((y / height) * 22))
      let b = Math.min(255, bgB + Math.floor((y / height) * 18))

      // Warm horizon glow band
      if (y > 270 && y < 278) {
        r = accent[0]
        g = accent[1]
        b = accent[2]
      }

      // Category-specific geometric illustration
      if (categorySlug === 'solar-panels') {
        // Tilted/framed PV module with cell grid
        if (x >= 90 && x <= 390 && y >= 70 && y <= 245) {
          const isBorder = x < 98 || x > 382 || y < 78 || y > 237
          const isGridLine = (x - 98) % 48 < 3 || (y - 78) % 40 < 3
          if (isBorder) {
            r = 226
            g = 229
            b = 233
          } else if (isGridLine) {
            r = 180
            g = 195
            b = 210
          } else {
            r = primary[0]
            g = primary[1] + ((variantIndex * 5) % 25)
            b = primary[2] + 35
          }
        }
        // Sun circle top-right
        const dx = x - (395 - (variantIndex % 4) * 12)
        const dy = y - 55
        if (dx * dx + dy * dy <= 24 * 24) {
          r = accent[0]
          g = accent[1]
          b = accent[2]
        }
      } else if (categorySlug === 'inverters') {
        // Inverter chassis with amber status bar
        if (x >= 145 && x <= 335 && y >= 65 && y <= 250) {
          const isEdge = x < 151 || x > 329 || y < 71 || y > 244
          const isScreen = x >= 175 && x <= 305 && y >= 95 && y <= 145
          const isVent = y >= 180 && y <= 225 && (y % 10 < 4) && x >= 175 && x <= 305
          if (isEdge) {
            r = 200
            g = 208
            b = 216
          } else if (isScreen) {
            r = 16
            g = 24
            b = 32
          } else if (isVent) {
            r = accent[0]
            g = accent[1]
            b = accent[2]
          } else {
            r = primary[0]
            g = primary[1]
            b = primary[2]
          }
        }
      } else if (categorySlug === 'batteries') {
        // Battery pack with charge indicator bars
        if (x >= 130 && x <= 350 && y >= 80 && y <= 245) {
          const isBorder = x < 136 || x > 344 || y < 86 || y > 239
          const barIndex = Math.floor((x - 155) / 44)
          const inBar = x >= 155 && x <= 325 && ((x - 155) % 44 < 30) && y >= 125 && y <= 205
          if (isBorder) {
            r = 220
            g = 225
            b = 230
          } else if (inBar && barIndex <= (variantIndex % 4)) {
            r = primary[0]
            g = primary[1]
            b = primary[2]
          } else if (inBar) {
            r = accent[0]
            g = accent[1]
            b = accent[2]
          } else {
            r = 36
            g = 55
            b = 70
          }
        }
        // Top terminals
        if ((x >= 165 && x <= 195 || x >= 285 && x <= 315) && y >= 66 && y <= 80) {
          r = accent[0]
          g = accent[1]
          b = accent[2]
        }
      } else {
        // Accessories: junction box & conduit bars
        if (x >= 140 && x <= 340 && y >= 85 && y <= 235) {
          const isRim = x < 148 || x > 332 || y < 93 || y > 227
          const isSwitch = x >= 200 && x <= 280 && y >= 135 && y <= 185
          if (isRim) {
            r = 100
            g = 116
            b = 139
          } else if (isSwitch) {
            r = accent[0]
            g = accent[1]
            b = accent[2]
          } else {
            r = primary[0]
            g = primary[1]
            b = primary[2]
          }
        }
      }

      raw[px] = r
      raw[px + 1] = g
      raw[px + 2] = b
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const idat = zlib.deflateSync(raw, { level: 6 })
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
