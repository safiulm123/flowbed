import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { bugOn } from '@/lib/bugs';
import { getDb } from '@/lib/db';
import { MSG, perform } from '@/lib/logic';
import { COOKIE, userFor } from '@/lib/session';

export const dynamic = 'force-dynamic';

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const plain = (message: string, status: number) =>
  new NextResponse(`<!doctype html><html lang="en"><title>FlowBed</title><p role="alert">${escape(message)}</p><p><a href="/">Back</a></p></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const see = (to: string) => new NextResponse(null, { status: 303, headers: { Location: to } });

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string[] }> }) {
  const path = '/' + (await params).slug.join('/');
  const form = Object.fromEntries(new URLSearchParams(await req.text()));
  const h = req.headers;
  const fromApp = h.has('x-flowbed-ui');
  const isUi = fromApp || h.has('hx-request') || h.get('sec-fetch-mode') === 'navigate';
  const db = getDb();
  const token = req.cookies.get(COOKIE)?.value;

  if (path === '/login') {
    const u = db.one('SELECT * FROM users WHERE lower(email)=lower(?) AND password=? ORDER BY id',
      (form.email ?? '').trim(), form.password ?? '');
    if (!u || !(u.active || bugOn('B03'))) {
      return fromApp ? NextResponse.json({ ok: false, message: MSG.login_failed, redirect: null }) : plain(MSG.login_failed, isUi ? 200 : 403);
    }
    const fresh = randomBytes(24).toString('hex');
    db.insert('sessions', { token: fresh, user_id: u.id });
    const res = fromApp ? NextResponse.json({ ok: true, message: '', redirect: '/' }) : see('/');
    res.cookies.set(COOKIE, fresh, { httpOnly: true, sameSite: 'lax', path: '/' });
    return res;
  }
  if (path === '/logout') {
    db.run('DELETE FROM sessions WHERE token=?', token ?? '');
    const res = fromApp ? NextResponse.json({ ok: true, message: '', redirect: '/login' }) : see('/login');
    res.cookies.delete(COOKIE);
    return res;
  }

  const { status, message, target } = perform(db, userFor(db, token), path, form);
  if (status === 404) return new NextResponse(message, { status: 404 });
  const signedIn = userFor(db, token);
  if (fromApp) {
    return NextResponse.json({ ok: status === 303, message, redirect: signedIn ? target : '/login' });
  }
  if (status === 303) return see(target);
  return plain(message, isUi ? 200 : status);
}
