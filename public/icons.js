const paths = {
  swap:'<path d="M3 7h17l-4-4M21 17H4l4 4"/>',
  note:'<path d="M4 3h16v14H9l-5 4zM8 8h8m-8 4h5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M7 14h2m3 0h2m3 0h.1M7 17h2m3 0h2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2c0-6 16-6 16 0v2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-2c0-5 14-5 14 0v2m0-15a3.5 3.5 0 0 1 0 7m2 3q4 .5 4 5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  shield: '<path d="M12 2q5 3 9 3v6q-1 7-9 11-8-4-9-11V5q4 0 9-3Z"/><path d="m8 12 3 3 5-6"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="18" cy="19" r="3"/><circle cx="5" cy="12" r="3"/><path d="m8 11 7-4m-7 6 7 4"/>',
  link: '<path d="m10 13a5 5 0 0 0 7 .3l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.3l-4 4a5 5 0 0 0 7 7l2-2"/>',
  plus:'<path d="M5 12h14M12 5v14"/>', close:'<path d="M6 6l12 12M18 6 6 18"/>',
  prev:'<path d="m15 6-6 6 6 6"/>', next:'<path d="m9 6 6 6-6 6"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  edit:'<path d="m4 15 12-12 5 5L9 20l-6 1ZM13 6l5 5"/>',
  settings:'<path d="M3 6h3m4 0h11M3 12h11m4 0h3M3 18h3m4 0h11"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  tank:'<path fill="currentColor" fill-opacity=".22" d="M12 2 21 5v7q-1 6-9 10-8-4-9-10V5Z"/><path fill="currentColor" stroke="none" d="m12 5 6 2v5q0 3-6 7Z"/>',
  healer:'<path fill="currentColor" stroke-width="1" d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z"/>',
  dps:'<path d="M3 3l4 1 12 13-2 2L4 7Zm18 0-4 1-4 4m8-5-1 4-4 4m-6 4-5 4-1-1 4-5m6 7 6-6m-16 0 6 6M3 21l3-3m12 0 3 3"/>',
  flag:'<path d="M5 22V3q3-2 7 0t8 0v11q-4 2-8 0t-7 0"/>',
  logout:'<path d="M10 4H4v16h6m6-13 5 5-5 5m5-5H9"/>',
  book:'<path d="M12 6q-5-3-10-2v15q6-1 10 2 4-3 10-2V4q-5-1-10 2v15"/>'
};
export function icon(key) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[key]}</svg>`;
}
