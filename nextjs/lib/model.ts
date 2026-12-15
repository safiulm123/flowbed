export type Action = { label: string; url: string };
export type Row = { id: number; href: string | null; cells: string[]; actions: Action[] };
export type Field = { name: string; label: string; type: string; value: string; options: [string, string][] };
export type Block =
  | { t: 'text'; text: string }
  | { t: 'stat'; label: string; value: string }
  | { t: 'links'; links: [string, string][] }
  | { t: 'details'; items: [string, string][] }
  | { t: 'actions'; actions: Action[] }
  | { t: 'table'; caption: string; columns: string[]; rows: Row[] }
  | { t: 'form'; heading: string; url: string; submit: string; fields: Field[] };
export type Model = { title: string; blocks: Block[] };
