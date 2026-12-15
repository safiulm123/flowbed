// App Router cannot put a page and a POST handler on one URL, so POSTs (and the /__ endpoints,
// because folders starting with "_" are private) are rewritten to internal route handlers.
import { NextRequest, NextResponse } from 'next/server';

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const to = req.nextUrl.clone();
  if (pathname === '/__reset' && req.method === 'POST') to.pathname = '/api/internal/reset';
  else if (pathname.startsWith('/__truth/') && req.method === 'GET') to.pathname = '/api/internal/truth/' + pathname.slice('/__truth/'.length);
  else if (req.method === 'POST' && !pathname.startsWith('/api/')) to.pathname = '/api/act' + pathname;
  else return NextResponse.next();
  return NextResponse.rewrite(to);
}

export const config = { matcher: ['/((?!_next/).*)'] };
