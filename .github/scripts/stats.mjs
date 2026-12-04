// Generates assets/stats.svg with GitHub stats for the profile README.
// Runs in a GitHub Action (see .github/workflows/stats.yml); no dependencies.
// Usage: GITHUB_TOKEN=... node .github/scripts/stats.mjs [username]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER = process.argv[2] || process.env.STATS_USER || 'RubenMRDev';
const TOKEN = process.env.GH_STATS_TOKEN || process.env.GITHUB_TOKEN;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = resolve(ROOT, 'assets/stats.svg');
const MAX_LANGS = 6;

if (!TOKEN) {
  console.error('Missing GITHUB_TOKEN (or GH_STATS_TOKEN).');
  process.exit(1);
}

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-stats' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
  return json.data;
}

// ---------- data ----------

const profile = await gql(
  `query($login: String!) {
    user(login: $login) {
      name
      followers { totalCount }
      pullRequests { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { contributionCount date } }
        }
      }
    }
  }`,
  { login: USER },
);
const user = profile.user;

// Contributions and commits, year by year.
let totalContributions = 0;
let commitsThisYear = 0;
const thisYear = new Date().getUTCFullYear();
for (const year of user.contributionsCollection.contributionYears) {
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          restrictedContributionsCount
          contributionCalendar { totalContributions }
        }
      }
    }`,
    { login: USER, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  const c = data.user.contributionsCollection;
  totalContributions += c.contributionCalendar.totalContributions;
  if (year === thisYear) commitsThisYear = c.totalCommitContributions + c.restrictedContributionsCount;
}

// Owned, non-fork repositories: stars and languages.
let stars = 0;
let repoCount = 0;
const langs = new Map();
let cursor = null;
do {
  const data = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name color } }
            }
          }
        }
      }
    }`,
    { login: USER, cursor },
  );
  const repos = data.user.repositories;
  repoCount = repos.totalCount;
  for (const repo of repos.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) {
      const prev = langs.get(node.name) || { size: 0, repos: 0, color: node.color || '#888' };
      prev.size += size;
      prev.repos += 1;
      langs.set(node.name, prev);
    }
  }
  cursor = repos.pageInfo.hasNextPage ? repos.pageInfo.endCursor : null;
} while (cursor);

// Streaks from the last year of the calendar.
const days = user.contributionsCollection.contributionCalendar.weeks.flatMap((w) => w.contributionDays);
let longest = 0;
let run = 0;
for (const d of days) {
  run = d.contributionCount > 0 ? run + 1 : 0;
  longest = Math.max(longest, run);
}
let current = 0;
for (let i = days.length - 1; i >= 0; i--) {
  if (days[i].contributionCount > 0) current++;
  else if (i === days.length - 1) continue; // today may still be empty
  else break;
}

// Weekly totals for the sparkline.
const weekly = user.contributionsCollection.contributionCalendar.weeks.map((w) =>
  w.contributionDays.reduce((s, d) => s + d.contributionCount, 0),
);

// Lighten language colours that would vanish on the dark background (e.g. Lua's navy).
function readable(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#888888';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (lum >= 0.25) return `#${m[1]}`;
  const mix = (c) => Math.round(c + (255 - c) * 0.45).toString(16).padStart(2, '0');
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

// Weight by bytes and by how many repos use the language, so one huge repo
// does not drown everything else.
for (const l of langs.values()) l.score = Math.sqrt(l.size) * Math.sqrt(l.repos);
const langTotal = [...langs.values()].reduce((s, l) => s + l.score, 0) || 1;
const topLangs = [...langs.entries()]
  .sort((a, b) => b[1].score - a[1].score)
  .slice(0, MAX_LANGS)
  .map(([name, l]) => ({ name, color: readable(l.color), pct: (l.score / langTotal) * 100 }));

// ---------- svg ----------

const C = {
  bg: '#1a1b27',
  border: '#2a2e45',
  title: '#70a5fd',
  text: '#c0caf5',
  muted: '#7a83a8',
  icon: '#bf91f3',
  accent: '#38bdae',
};

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

const ICONS = {
  contrib: 'M4.75 0a.75.75 0 0 1 .75.75V2h5V.75a.75.75 0 0 1 1.5 0V2h1.25c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25V3.75C1 2.784 1.784 2 2.75 2H4V.75A.75.75 0 0 1 4.75 0ZM2.5 7.5v6.75c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V7.5Zm10.75-4H2.75a.25.25 0 0 0-.25.25V6h11V3.75a.25.25 0 0 0-.25-.25Z',
  commit: 'M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z',
  pr: 'M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z',
  star: 'M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z',
  flame: 'M9.533.753V.752c.217 2.385 1.463 3.626 2.653 4.81C13.37 6.74 14.498 7.863 14.498 10c0 3.5-3 6-6.5 6S1.5 13.512 1.5 10c0-1.298.536-2.56 1.425-3.286.376-.308.862 0 1.035.454C4.46 8.487 5.18 9 5.5 9c.5 0 .5-1 .5-1.5 0-1.75-.25-3.5 1.5-5.75C8.358.634 9.476.2 9.533.753Z',
  repo: 'M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8Z',
  person: 'M10.561 8.073a6.005 6.005 0 0 1 3.432 5.142.75.75 0 1 1-1.498.07 4.5 4.5 0 0 0-8.99 0 .75.75 0 0 1-1.498-.07 6.004 6.004 0 0 1 3.431-5.142 3.999 3.999 0 1 1 5.123 0ZM10.5 5a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z',
};

const stats = [
  ['contrib', 'Total contributions', fmt(totalContributions)],
  ['commit', `Commits in ${thisYear}`, fmt(commitsThisYear)],
  ['pr', 'Pull requests', fmt(user.pullRequests.totalCount)],
  ['flame', 'Current / best streak', `${current} / ${longest} days`],
  ['star', 'Stars earned', fmt(stars)],
  ['repo', 'Repositories', fmt(repoCount)],
  ['person', 'Followers', fmt(user.followers.totalCount)],
];

const W = 840;
const H = 300;
const PAD = 28;
const ROW = 30;
const STATS_Y = 78;

const statRows = stats
  .map(([icon, label, value], i) => {
    const y = STATS_Y + i * ROW;
    return `<g class="fade" style="animation-delay:${150 + i * 90}ms" transform="translate(${PAD}, ${y})">
      <path transform="translate(0,-12)" fill="${C.icon}" d="${ICONS[icon]}"/>
      <text x="26" y="0" class="label">${esc(label)}</text>
      <text x="350" y="0" class="value" text-anchor="end">${esc(value)}</text>
    </g>`;
  })
  .join('\n');

// Languages: one stacked bar and a two-column legend.
const LX = 430;
const LW = W - LX - PAD;
let barX = 0;
const barSegs = topLangs
  .map((l) => {
    const w = (l.pct / topLangs.reduce((s, x) => s + x.pct, 0)) * LW;
    const seg = `<rect x="${barX.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="10" fill="${l.color}"/>`;
    barX += w;
    return seg;
  })
  .join('');
const legend = topLangs
  .map((l, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    return `<g class="fade" style="animation-delay:${300 + i * 90}ms" transform="translate(${col * (LW / 2)}, ${row * ROW})">
      <circle cx="5" cy="-5" r="5" fill="${l.color}"/>
      <text x="18" y="0" class="label">${esc(l.name)}</text>
      <text x="${LW / 2 - 16}" y="0" class="pct" text-anchor="end">${l.pct.toFixed(1)}%</text>
    </g>`;
  })
  .join('\n');

// Sparkline of weekly contributions over the last year.
const SX = LX;
const SY = 198;
const SW = LW;
const SH = 62;
const maxWeek = Math.max(1, ...weekly);
const pts = weekly.map((v, i) => [
  SX + (i / Math.max(1, weekly.length - 1)) * SW,
  SY + SH - (v / maxWeek) * SH,
]);
const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
const area = `${line} L${SX + SW},${SY + SH} L${SX},${SY + SH} Z`;

const updated = new Date().toISOString().slice(0, 10);
const title = `${user.name || USER}'s GitHub stats`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="t">
  <title id="t">${esc(title)}</title>
  <defs>
    <linearGradient id="spark" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${C.accent}" stop-opacity="0.35"/>
      <stop offset="100%" stop-color="${C.accent}" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="bar"><rect width="${LW}" height="10" rx="5"/></clipPath>
  </defs>
  <style>
    text { font-family: 'Segoe UI', Ubuntu, 'Helvetica Neue', Sans-Serif; }
    .title { font-size: 20px; font-weight: 600; fill: ${C.title}; }
    .h { font-size: 13px; font-weight: 600; fill: ${C.muted}; letter-spacing: .08em; text-transform: uppercase; }
    .label { font-size: 14px; fill: ${C.text}; }
    .value { font-size: 14px; font-weight: 700; fill: ${C.text}; }
    .pct { font-size: 13px; fill: ${C.muted}; }
    .foot { font-size: 11px; fill: ${C.muted}; }
    .fade { opacity: 0; animation: fade .5s ease-out forwards; }
    @keyframes fade { to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } }
  </style>
  <rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10" fill="${C.bg}" stroke="${C.border}"/>

  <text x="${PAD}" y="44" class="title">${esc(title)}</text>
  ${statRows}

  <line x1="${LX - 30}" y1="64" x2="${LX - 30}" y2="${H - 28}" stroke="${C.border}"/>

  <text x="${LX}" y="44" class="h">Most used languages</text>
  <g transform="translate(${LX}, 60)" clip-path="url(#bar)">${barSegs}</g>
  <g transform="translate(${LX}, 100)">${legend}</g>

  <text x="${LX}" y="${SY - 8}" class="h">Contributions · last 12 months</text>
  <path d="${area}" fill="url(#spark)"/>
  <path d="${line}" fill="none" stroke="${C.accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>

  <text x="${W - PAD}" y="${H - 12}" class="foot" text-anchor="end">Updated ${updated}</text>
</svg>
`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, svg);
console.log(`Wrote ${OUT}`);
console.log({ totalContributions, commitsThisYear, prs: user.pullRequests.totalCount, stars, repoCount, current, longest, topLangs: topLangs.map((l) => `${l.name} ${l.pct.toFixed(1)}%`) });
