const icons = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  tickets: 'M4 5h16v5a2 2 0 0 0 0 4v5H4v-5a2 2 0 0 0 0-4zM13 8v1m0 3v1m0 3v1',
  organization: 'M3 21h18M5 21V5h10v16m0-12h4v12M8 9h4m-4 4h4m-4 4h4',
  tariffs: 'M3 6h18v12H3zM3 10h18m-14 4h3',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  person: 'M20 21v-2a7 7 0 0 0-7-7h-2a7 7 0 0 0-7 7v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  support: 'M4 13v-2a8 8 0 0 1 16 0v2M4 12H2v7h4v-7zM20 12h2v7h-4v-7zM20 19c0 3-4 3-7 3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  gear: 'm9 3-1 3-3 1-2 5 2 5 3 1 1 3h6l1-3 3-1 2-5-2-5-3-1-1-3zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  paperclip: 'm8 12 6-6a4 4 0 0 1 6 6l-9 9a6 6 0 0 1-8-8l9-9m-6 12 9-9',
  send: 'm3 3 19 9-19 9 4-9zm4 9h15',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  close: 'm6 6 12 12M18 6 6 18',
} as const;

export type IconName = keyof typeof icons;
export function WorkspaceIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 4.5 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
