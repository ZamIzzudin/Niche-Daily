import { NextRequest, NextResponse } from 'next/server';

/**
 * Pintu masuk dashboard: Basic Auth dengan password = API_TOKEN (username bebas).
 * Token diteruskan ke API dari sisi server, jadi tidak pernah dikirim ke kode browser.
 */
export function middleware(req: NextRequest) {
  const token = process.env.API_TOKEN;
  if (!token) {
    return new NextResponse('API_TOKEN belum diisi. Jalankan: npm run setup', { status: 503 });
  }

  let password = '';
  try {
    const [scheme, encoded] = (req.headers.get('authorization') || '').split(' ');
    if (scheme === 'Basic') password = atob(encoded).split(':').slice(1).join(':');
  } catch {
    // header rusak → dianggap belum login
  }
  if (password !== token && req.headers.get('x-api-token') !== token) {
    return new NextResponse('Butuh password dashboard', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="Niche Daily"' },
    });
  }

  // Browser mengirim Basic Auth otomatis, jadi tolak aksi yang dipicu dari situs lain.
  if (req.method !== 'GET' && req.headers.get('sec-fetch-site') === 'cross-site') {
    return new NextResponse('Forbidden', { status: 403 });
  }

  const headers = new Headers(req.headers);
  headers.set('x-api-token', token);
  headers.delete('authorization');
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/((?!_next/static|favicon.ico).*)'] };
