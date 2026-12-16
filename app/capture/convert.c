// BGRX -> I420 (BT.601, limited range), for the rows that changed.
// Build: npm run build:native. Needs only a C compiler, no X11 headers.
#include <stdint.h>

#if defined(__x86_64__)
#define FAST __attribute__((target_clones("avx2", "default")))
#else
#define FAST
#endif

FAST static void luma(const uint32_t *restrict s, uint8_t *restrict y, int w) {
  for (int x = 0; x < w; x++) {
    uint32_t p = s[x];
    y[x] = (uint8_t)(((66 * ((p >> 16) & 255) + 129 * ((p >> 8) & 255) + 25 * (p & 255) + 128) >> 8) + 16);
  }
}

FAST static void chroma(const uint32_t *restrict a, const uint32_t *restrict b, uint8_t *restrict u, uint8_t *restrict v, int half) {
  for (int x = 0; x < half; x++) {
    uint32_t p = a[2 * x], q = a[2 * x + 1], r = b[2 * x], t = b[2 * x + 1];
    // Two channels are added at a time; sums of four bytes fit in 16 bits.
    uint32_t rb = (p & 0xff00ff) + (q & 0xff00ff) + (r & 0xff00ff) + (t & 0xff00ff);
    int32_t g = (int32_t)(((p >> 8) & 255) + ((q >> 8) & 255) + ((r >> 8) & 255) + ((t >> 8) & 255));
    int32_t red = (int32_t)(rb >> 16), blue = (int32_t)(rb & 0xffff);
    u[x] = (uint8_t)(((-38 * red - 74 * g + 112 * blue + 512) >> 10) + 128);
    v[x] = (uint8_t)(((112 * red - 94 * g - 18 * blue + 512) >> 10) + 128);
  }
}

// src points at row y0 of the picture; y0, rows, w and h are even.
void beamdesk_i420(const uint8_t *src, int stride, uint8_t *dst, int w, int h, int y0, int rows) {
  uint8_t *u = dst + (long)w * h, *v = u + (long)w * h / 4;
  for (int i = 0; i < rows; i += 2) {
    const uint32_t *a = (const uint32_t *)(src + (long)i * stride), *b = (const uint32_t *)(src + (long)(i + 1) * stride);
    int y = y0 + i;
    luma(a, dst + (long)y * w, w);
    luma(b, dst + (long)(y + 1) * w, w);
    chroma(a, b, u + (long)(y / 2) * (w / 2), v + (long)(y / 2) * (w / 2), w / 2);
  }
}
