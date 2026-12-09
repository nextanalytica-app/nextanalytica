/** The idea cards' small pictures, one per kind of result (prototype `ideas.js`, IDEAS.md Thumbnails), drawn in CSS. */
export const THUMB_ART: Record<string, { bg: string; h: string }> = {
  bars:    { bg: '#f7efe8', h: `<i class="t-bars"><b style="height:90%" class="hot"></b><b style="height:62%" class="hot"></b><b style="height:38%"></b><b style="height:22%"></b></i>` },
  doc:     { bg: '#eef1f6', h: `<i class="t-lines"><b style="width:80%"></b><b style="width:56%"></b><b style="width:68%"></b></i>` },
  dip:     { bg: '#edf5ee', h: `<svg class="t-line" viewBox="0 0 40 24"><path d="M2 9 L10 7 L17 9 L23 19 L30 15 L38 8"/><circle cx="23" cy="19" r="2.4"/></svg>` },
  rise:    { bg: '#edf5ee', h: `<svg class="t-line" viewBox="0 0 40 24"><path d="M2 20 L10 17 L17 18 L24 11 L31 9 L38 4"/><circle cx="38" cy="4" r="2.4"/></svg>` },
  phone:   { bg: '#f1edf8', h: `<i class="t-phone"><b style="width:80%"></b><b style="width:52%"></b><b style="width:30%"></b></i>` },
  funnel:  { bg: '#eaf3f7', h: `<i class="t-funnel"><b style="width:100%"></b><b style="width:70%"></b><b style="width:44%"></b><b style="width:22%"></b></i>` },
  compare: { bg: '#f7efe8', h: `<i class="t-compare"><b><s style="height:80%"></s><s style="height:45%"></s></b><b><s style="height:55%"></s><s style="height:90%"></s></b></i>` },
  pr:      { bg: '#f1f3f5', h: `<i class="t-pr"><b class="add" style="width:70%"></b><b class="del" style="width:50%"></b><b class="add" style="width:84%"></b><b style="width:40%"></b></i>` },
  task:    { bg: '#eef1f6', h: `<i class="t-task"><b class="on"></b><b class="on"></b><b></b></i>` },
  ai:      { bg: '#f3eefa', h: `<svg class="t-ai" viewBox="0 0 24 24"><path d="M12 3.5c.6 3.9 2.6 5.9 6.5 6.5-3.9.6-5.9 2.6-6.5 6.5-.6-3.9-2.6-5.9-6.5-6.5 3.9-.6 5.9-2.6 6.5-6.5Z"/><path class="sm" d="M19 15.5c.25 1.5 1 2.25 2.5 2.5-1.5.25-2.25 1-2.5 2.5-.25-1.5-1-2.25-2.5-2.5 1.5-.25 2.25-1 2.5-2.5Z"/></svg>` },
  search:  { bg: '#eaf3f7', h: `<i class="t-search"><b style="width:86%"></b><b style="width:64%"></b><b style="width:44%"></b><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg></i>` },
  money:   { bg: '#edf5ee', h: `<i class="t-money">$</i>` },
  chat:    { bg: '#eef1f6', h: `<i class="t-chat"><b style="width:76%"></b><b style="width:50%"></b></i>` },
  cal:     { bg: '#f6eeee', h: `<i class="t-cal"><u></u><b></b><b></b><b class="on"></b><b></b><b></b><b></b><b></b><b class="on"></b></i>` },
  people:  { bg: '#f1edf8', h: `<i class="t-people"><b></b><b></b><b></b></i>` },
  mail:    { bg: '#f7efe8', h: `<svg class="t-mail" viewBox="0 0 40 28"><rect x="2" y="3" width="36" height="22" rx="4"/><path d="m3 5 17 12L37 5"/></svg>` },
};
