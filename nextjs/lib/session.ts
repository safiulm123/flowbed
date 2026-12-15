import { bugOn } from './bugs';
import { Db } from './db';

export const COOKIE = 'fb_next';

export function userFor(db: Db, token: string | undefined) {
  const u = db.one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', token ?? '');
  return u && (u.active || bugOn('B03')) ? u : null;
}
