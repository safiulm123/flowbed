// The only place that knows which planted bugs are switched on.
import fs from 'node:fs';
import path from 'node:path';

export const SPEC = path.join(process.cwd(), '..', 'spec');
export const spec = (file: string) => JSON.parse(fs.readFileSync(path.join(SPEC, file), 'utf8'));

const all: string[] = spec('bugs.json').map((b: any) => b.id);
const raw = (process.env.FLOWBED_BUGS || '').trim();
const wanted = raw.split(',').map((x) => x.trim().toUpperCase());
export const ACTIVE: string[] = (raw.toLowerCase() === 'all' ? all : all.filter((id) => wanted.includes(id))).sort();

export const bugOn = (id: string) => ACTIVE.includes(id);
