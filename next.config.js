/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // 保持原生 require，避免 Next.js bundle 後路徑失效
    serverComponentsExternalPackages: ['ffmpeg-static', 'yt-dlp-wrap'],
  },
  // 不要把金鑰放進 env：那會在建置時寫死進程式碼。伺服器端執行時由 .env.production 讀取。
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        source: '/api/:path*',
        headers: [
          {
            key: 'Access-Control-Allow-Credentials',
            value: 'true',
          },
          {
            key: 'Access-Control-Allow-Origin',
            // 使用主要網域環境變數，預設改為 .org；若需要多來源請在各 API route 動態處理 CORS
            value: process.env.NEXT_PUBLIC_PRIMARY_DOMAIN || 'https://ai4kingdom.org',
          },
        ],
      },
    ]
  },
}

module.exports = nextConfig